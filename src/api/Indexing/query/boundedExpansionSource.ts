/** Bounded lazy expansion of a verified upstream set into candidate sources for the same set planner. */
import type { CandidateSource, CandidateExecutionBudget } from "./Types";
import { IndexQueryError, IndexQueryErrorCode } from "./Types";
import type { DocId } from "../Types";

/** Expansion heads and receipts belong only to this request; no global ordering is implied by child order. */
export const boundedExpansionSource = <Anchor>(config: {
  key: string;
  upstream(budget: CandidateExecutionBudget): Promise<CandidateSource>;
  /** Return at most one verified projection/anchor per input candidate. */
  project(ids: DocId[], budget: CandidateExecutionBudget): Promise<Anchor[]>;
  expand(
    anchor: Anchor,
    budget: CandidateExecutionBudget,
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
  const projected = new Set<string>(),
    upstreamPositions = new Set<string>(),
    downstreamPositions = new Set<string>();
  const fail = (code: IndexQueryErrorCode, message: string): never => {
    throw new IndexQueryError(code, message);
  };
  const advance = (cursor: string | undefined, seen: Set<string>) => {
    if (cursor !== undefined) {
      if (seen.has(cursor))
        fail(
          IndexQueryErrorCode.NON_ADVANCING_SOURCE,
          "Expansion source did not advance.",
        );
      seen.add(cursor);
    }
  };
  return {
    key: config.key,
    kind: "boolean",
    probeForSelectivity: true,
    read: async (paging, budget) => {
      if (!paging.cursor) {
        upstream = await config.upstream(budget);
        upstreamCursor = undefined;
        upstreamDone = false;
        anchors = [];
        downstream = undefined;
        downstreamCursor = undefined;
        projected.clear();
        upstreamPositions.clear();
        downstreamPositions.clear();
      } else if (paging.cursor !== `expansion-read-${revision}`)
        fail(
          IndexQueryErrorCode.INVALID_CURSOR,
          "Invalid request-local expansion receipt.",
        );
      const receipt = () => `expansion-read-${++revision}`;
      if (!anchors.length && !upstreamDone) {
        const page = await upstream!.read(
          { limit: budget.limits.sourcePageSize, cursor: upstreamCursor },
          budget,
        );
        if (page.candidates.length > budget.limits.sourcePageSize)
          fail(
            IndexQueryErrorCode.BUDGET_EXCEEDED,
            "Expansion upstream exceeded its bounded page.",
          );
        advance(page.cursor, upstreamPositions);
        upstreamCursor = page.cursor;
        upstreamDone = page.cursor === undefined;
        const verified = await config.project(
          page.candidates.map((c) => c.id),
          budget,
        );
        if (verified.length > page.candidates.length)
          fail(
            IndexQueryErrorCode.BUDGET_EXCEEDED,
            "Expansion projection exceeded its bounded inputs.",
          );
        budget.examine(verified.length);
        anchors = verified.filter((anchor) => {
          if (!config.deduplicate) return true;
          const key = config.deduplicate(anchor);
          if (projected.has(key)) return false;
          projected.add(key);
          if (projected.size > budget.limits.sourcePageSize)
            projected.delete(projected.values().next().value!);
          return true;
        });
      }
      if (!anchors.length)
        return { candidates: [], cursor: upstreamDone ? undefined : receipt() };
      downstream ??= await config.expand(anchors[0], budget);
      const page = await downstream.read(
        { limit: paging.limit, cursor: downstreamCursor },
        budget,
      );
      if (page.candidates.length > paging.limit)
        fail(
          IndexQueryErrorCode.BUDGET_EXCEEDED,
          "Expansion child exceeded its bounded page.",
        );
      advance(page.cursor, downstreamPositions);
      downstreamCursor = page.cursor;
      if (page.cursor === undefined) {
        anchors.shift();
        downstream = undefined;
        downstreamCursor = undefined;
        downstreamPositions.clear();
      }
      return {
        candidates: page.candidates,
        cursor: anchors.length || !upstreamDone ? receipt() : undefined,
      };
    },
  };
};
