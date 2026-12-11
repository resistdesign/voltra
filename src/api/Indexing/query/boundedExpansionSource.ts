import { SourceProgress } from "./SourceProgress";
/** Bounded lazy expansion of a verified upstream set into candidate sources for the same set planner. */
import type { CandidateSource, CandidateExecutionContext } from "./Types";
import {
  QUERY_SOURCE_PAGE_SIZE,
  IndexQueryError,
  IndexQueryErrorCode,
} from "./Types";
import type { DocId } from "../Types";

/** Expansion heads and receipts belong only to this request; no global ordering is implied by child order. */
export const boundedExpansionSource = <Anchor>(config: {
  key: string;
  upstream(execution: CandidateExecutionContext): Promise<CandidateSource>;
  /** Return at most one verified projection/anchor per input candidate. */
  project(
    ids: DocId[],
    execution: CandidateExecutionContext,
  ): Promise<Anchor[]>;
  expand(
    anchor: Anchor,
    execution: CandidateExecutionContext,
  ): CandidateSource | Promise<CandidateSource>;
  /** Optional bounded request-local deduplication of projected values, never a complete projection set. */
  deduplicate?: (anchor: Anchor) => string;
}): CandidateSource => {
  let upstream: CandidateSource | undefined, upstreamCursor: string | undefined;
  let upstreamDone = false,
    anchors: Anchor[] = [],
    downstream: CandidateSource | undefined;
  let downstreamCursor: string | undefined,
    revision = 0;
  const projected = new Set<string>();
  const fail = (code: IndexQueryErrorCode, message: string): never => {
    throw new IndexQueryError(code, message);
  };
  const newProgress = () =>
    new SourceProgress(() =>
      fail(
        IndexQueryErrorCode.NON_ADVANCING_SOURCE,
        "Expansion source did not advance.",
      ),
    );
  let upstreamProgress = newProgress();
  let downstreamProgress = newProgress();
  return {
    key: config.key,
    kind: "boolean",
    probeForSelectivity: true,
    read: async (paging, execution) => {
      if (!paging.cursor) {
        upstream = await config.upstream(execution);
        upstreamCursor = undefined;
        upstreamDone = false;
        anchors = [];
        downstream = undefined;
        downstreamCursor = undefined;
        projected.clear();
        upstreamProgress = newProgress();
        downstreamProgress = newProgress();
      } else if (paging.cursor !== `expansion-read-${revision}`)
        fail(
          IndexQueryErrorCode.INVALID_CURSOR,
          "Invalid request-local expansion receipt.",
        );
      const receipt = () => `expansion-read-${++revision}`;
      if (!anchors.length && !upstreamDone) {
        const upstreamLimit = Math.min(paging.limit, QUERY_SOURCE_PAGE_SIZE);
        const page = await upstream!.read(
          { limit: upstreamLimit, cursor: upstreamCursor },
          execution,
        );
        if (page.candidates.length > upstreamLimit)
          fail(
            IndexQueryErrorCode.INVALID_SOURCE_PAGE,
            "Expansion upstream exceeded its bounded page.",
          );
        upstreamProgress.advance(upstreamCursor, page.cursor);
        upstreamCursor = page.cursor;
        upstreamDone = page.cursor === undefined;
        const verified = await config.project(
          page.candidates.map((c) => c.id),
          execution,
        );
        if (verified.length > page.candidates.length)
          fail(
            IndexQueryErrorCode.INVALID_SOURCE_PAGE,
            "Expansion projection exceeded its bounded inputs.",
          );
        execution.examine(verified.length);
        anchors = verified.filter((anchor) => {
          if (!config.deduplicate) return true;
          const key = config.deduplicate(anchor);
          if (projected.has(key)) return false;
          projected.add(key);
          if (projected.size > QUERY_SOURCE_PAGE_SIZE)
            projected.delete(projected.values().next().value!);
          return true;
        });
      }
      if (!anchors.length)
        return { candidates: [], cursor: upstreamDone ? undefined : receipt() };
      downstream ??= await config.expand(anchors[0], execution);
      const page = await downstream.read(
        { limit: paging.limit, cursor: downstreamCursor },
        execution,
      );
      if (page.candidates.length > paging.limit)
        fail(
          IndexQueryErrorCode.INVALID_SOURCE_PAGE,
          "Expansion child exceeded its bounded page.",
        );
      downstreamProgress.advance(downstreamCursor, page.cursor);
      downstreamCursor = page.cursor;
      if (page.cursor === undefined) {
        anchors.shift();
        downstream = undefined;
        downstreamCursor = undefined;
        downstreamProgress = newProgress();
      }
      return {
        candidates: page.candidates,
        cursor: anchors.length || !upstreamDone ? receipt() : undefined,
      };
    },
  };
};
