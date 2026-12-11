import { encodeSortableIndexValue } from "../IndexTable";
import { SourceProgress } from "./SourceProgress";
import { compareDocId } from "../docId";
import type { BackendCandidatePage } from "../structured/SearchStructured";
import {
  buildStructuredChunkBounds,
  encodeStructuredCriterionChunk,
} from "../structured/StructuredOccupancy";
import { tokenizeLossyTrigrams } from "../tokenize";
import { typeIdentityField } from "../typeIdentity";
import type { DocId, LossyPagingReader } from "../Types";
import { fingerprintIndexQuery, stableStringify } from "./Cursor";
import { compareOrderedCandidates } from "./ordering";
import {
  IndexQueryError,
  IndexQueryErrorCode,
  type CandidateExecutionContext,
  type CandidateSource,
  type IndexBackend,
  type IndexCandidate,
  type IndexExpression,
  type IndexOrderBy,
  type IndexSearchOptions,
} from "./Types";

type Leaf = Exclude<
  IndexExpression,
  { and: IndexExpression[] } | { or: IndexExpression[] }
>;
const fail = (message: string): never => {
  throw new IndexQueryError(
    IndexQueryErrorCode.UNSUPPORTED_EXPRESSION,
    message,
  );
};

/** A typed all-item adapter over existing document enumeration, not an index family. */
export const documentUniverseSource = (
  backend: IndexBackend,
  options: IndexSearchOptions,
): CandidateSource | undefined => {
  const list = backend.values.documents?.list;
  if (!list) return undefined;
  return {
    key: "documents",
    kind: "all",
    read: async ({ limit, cursor }, execution) => {
      execution.read();
      const page = await list({ limit, cursor });
      execution.examine(page.documents.length);
      return {
        candidates: page.documents
          .filter((document) =>
            options.typeName === undefined
              ? document.typeName === undefined
              : document.typeName === options.typeName,
          )
          .map((document) => ({ id: document.docId })),
        cursor: page.cursor,
      };
    },
  };
};

/** Incremental exact/range/text source backed by existing neutral primitives. */
export const leafSource = async (
  backend: IndexBackend,
  leaf: Leaf,
  options: IndexSearchOptions,
  execution: CandidateExecutionContext,
): Promise<CandidateSource> => {
  if (leaf.type === "canonical" && options.canonicalSource)
    return options.canonicalSource(leaf.criteria);
  if (leaf.type === "all" || leaf.type === "canonical") {
    if (options.typeName && options.identityIndex)
      return {
        key: `universe:${options.typeName}`,
        kind: "all",
        ordering: backend.values.supportsSeek ? [] : undefined,
        read: async ({ limit, cursor, after }, scope) => {
          scope.read();
          const page = await backend.values.terms.query(
            typeIdentityField(options.typeName!),
            "eq",
            true,
            { limit, cursor, after: after ? { id: after.id } : undefined },
          );
          scope.examine(page.candidateIds.length);
          return {
            candidates: page.candidateIds.map((id) => ({ id })),
            cursor: page.lastEvaluatedKey,
          };
        },
      };
    return (
      options.allItems ??
      documentUniverseSource(backend, options) ??
      fail("This expression requires a typed item universe.")
    );
  }
  if (leaf.type === "text") {
    const text = backend.text as typeof backend.text &
      Partial<LossyPagingReader>;
    if (!text?.queryLossyPostingsPage)
      return fail("Incremental text queries require a paged posting reader.");
    const tokens = tokenizeLossyTrigrams(leaf.query).tokens;
    const grams = tokens.filter((token) => !token.endsWith("*"));
    // Prefix-only postings cannot cover an arbitrary one/two-letter substring.
    if (
      !grams.length &&
      ["caseInsensitiveContains", "lossy", "phrase"].includes(leaf.mode)
    )
      return (
        options.allItems ??
        documentUniverseSource(backend, options) ??
        fail("Short substring queries require a complete canonical source.")
      );
    const choices = grams.length ? grams : tokens;
    if (!choices.length)
      return (
        options.allItems ??
        fail("Normalized empty text requires a complete canonical source.")
      );
    const stats: Array<{ token: string; estimate: number }> = [];
    for (const token of choices) {
      execution.read();
      const value = await text.loadTokenStats(token, leaf.field);
      stats.push({ token, estimate: value?.df ?? Number.POSITIVE_INFINITY });
    }
    stats.sort(
      (a, b) =>
        a.estimate - b.estimate ||
        (a.token < b.token ? -1 : a.token > b.token ? 1 : 0),
    );
    const selected = stats[0];
    return {
      key: `text:${stableStringify(leaf)}:${selected.token}`,
      kind: "text",
      ordering: [],
      estimate: Number.isFinite(selected.estimate)
        ? { expected: selected.estimate }
        : undefined,
      read: async ({ limit, cursor, after }, scope) => {
        scope.read();
        const page = await text.queryLossyPostingsPage!(
          selected.token,
          leaf.field,
          {
            limit,
            exclusiveStartDocId: cursor
              ? (JSON.parse(cursor) as DocId)
              : after?.id,
          },
        );
        scope.examine(page.docIds.length);
        return {
          candidates: page.docIds.map((id) => ({ id })),
          cursor:
            page.lastEvaluatedDocId === undefined
              ? undefined
              : JSON.stringify(page.lastEvaluatedDocId),
        };
      },
    };
  }
  const ordering: IndexOrderBy[] =
    leaf.type === "term" ? [] : [{ field: leaf.field }];
  return {
    key: `leaf:${stableStringify(leaf)}`,
    kind: leaf.type === "term" ? "term" : "range",
    ordering: backend.values.supportsSeek ? ordering : undefined,
    read: async ({ limit, cursor, after }, scope) => {
      scope.read();
      let page: BackendCandidatePage;
      const paging = {
        limit,
        cursor,
        after: after
          ? { id: after.id, value: after.order[0] ?? null }
          : undefined,
      };
      if (leaf.type === "term")
        page = await backend.values.terms.query(
          leaf.field,
          leaf.mode,
          leaf.value,
          paging,
        );
      else if (leaf.type === "between")
        page = await backend.values.ranges.between(
          leaf.field,
          leaf.lower,
          leaf.upper,
          paging,
        );
      else if (leaf.type === "gte")
        page = await backend.values.ranges.gte(leaf.field, leaf.value, paging);
      else
        page = await backend.values.ranges.lte(leaf.field, leaf.value, paging);
      scope.examine(page.candidateIds.length);
      return {
        candidates: page.candidateIds.map((id, index) => ({
          id,
          ...(page.orderValues ? { order: [page.orderValues[index]] } : {}),
        })),
        cursor: page.lastEvaluatedKey,
      };
    },
  };
};

const sourceProgress = (message: string) =>
  new SourceProgress(() => {
    throw new IndexQueryError(
      IndexQueryErrorCode.NON_ADVANCING_SOURCE,
      message,
    );
  });

/** Union of compatible ordered sources, or a bounded unordered enumeration. */
export const unionSource = (sources: CandidateSource[]): CandidateSource => {
  const ordered = sources.every(
    (source) =>
      source.ordering !== undefined &&
      stableStringify(source.ordering) === stableStringify(sources[0].ordering),
  );
  type State = {
    index: number;
    children: Array<{
      cursor?: string;
      done: boolean;
      ready: IndexCandidate[];
      progress: SourceProgress;
    }>;
  };
  let current: State | undefined;
  let revision = 0;
  return {
    key: `union:${fingerprintIndexQuery(sources.map((source) => source.key))}`,
    kind: "boolean",
    ordering: ordered ? sources[0].ordering : undefined,
    read: async ({ limit, cursor, after }, execution) => {
      await Promise.resolve();
      if (!cursor)
        current = {
          index: 0,
          children: sources.map(() => ({
            done: false,
            ready: [],
            progress: sourceProgress("Candidate union child did not advance."),
          })),
        };
      if (!current || (cursor && cursor !== `union-read-${revision}`))
        throw new Error("Invalid request-local union read receipt.");
      const state = current;
      const candidates: IndexCandidate[] = [];
      const fill = async (index: number) => {
        const child = state.children[index];
        while (!child.ready.length && !child.done) {
          const size = ordered ? Math.min(limit, 8) : limit;
          const page = await sources[index].read(
            {
              limit: size,
              cursor: child.cursor,
              after,
            },
            execution,
          );
          child.progress.advance(child.cursor, page.cursor);
          if (page.candidates.length > size)
            throw new IndexQueryError(
              IndexQueryErrorCode.INVALID_SOURCE_PAGE,
              "Candidate union child exceeded its requested batch.",
            );
          child.cursor = page.cursor;
          child.done = page.cursor === undefined;
          child.ready = page.candidates;
        }
      };
      while (candidates.length < limit) {
        if (!ordered) {
          if (state.index >= sources.length) break;
          await fill(state.index);
          const child = state.children[state.index];
          candidates.push(...child.ready.splice(0, limit - candidates.length));
          if (!child.ready.length && child.done) state.index++;
        } else {
          for (let index = 0; index < sources.length; index++)
            await fill(index);
          const heads = state.children
            .map((child, index) => ({ candidate: child.ready[0], index }))
            .filter((head) => head.candidate);
          if (!heads.length) break;
          heads.sort((a, b) =>
            compareOrderedCandidates(
              { id: a.candidate.id, order: a.candidate.order ?? [] },
              { id: b.candidate.id, order: b.candidate.order ?? [] },
              sources[0].ordering!,
            ),
          );
          const selected = heads[0].candidate;
          candidates.push(selected);
          for (const head of heads)
            if (compareDocId(head.candidate.id, selected.id) === 0)
              state.children[head.index].ready.shift();
        }
      }
      const done = state.children.every(
        (child) => child.done && !child.ready.length,
      );
      return {
        candidates,
        cursor: done ? undefined : `union-read-${++revision}`,
      };
    },
  };
};

/** Flatten only conjunctions; never expand Boolean trees to exponential DNF. */
export const conjunctiveLeaves = (expression: IndexExpression): Leaf[] => {
  const leaves: Leaf[] = [];
  const pending = [expression];
  while (pending.length) {
    const node = pending.pop()!;
    if ("and" in node) {
      for (let index = node.and.length - 1; index >= 0; index--)
        pending.push(node.and[index]);
    } else if (!("or" in node)) leaves.push(node);
  }
  return leaves;
};

/**
 * Native field traversal with optional occupancy pruning and missing-value tail.
 * Physical row values are returned as evidence and checked after authorization.
 */
export const orderedFieldSource = (
  backend: IndexBackend,
  expression: IndexExpression,
  order: IndexOrderBy,
  options: IndexSearchOptions,
  generation?: string,
): CandidateSource => {
  const leaves = conjunctiveLeaves(expression);
  const direct = leaves.find(
    (leaf) =>
      "field" in leaf &&
      leaf.field === order.field &&
      leaf.type !== "text" &&
      (leaf.type !== "term" || leaf.mode === "eq"),
  );
  const occupancyChoice = leaves.flatMap((leaf) => {
    if (
      !("field" in leaf) ||
      leaf.field === order.field ||
      !options.occupancyFields?.[leaf.field]
    )
      return [];
    let lower: string | number, upper: string | number;
    if (
      leaf.type === "term" &&
      leaf.mode === "eq" &&
      (typeof leaf.value === "string" || typeof leaf.value === "number")
    ) {
      lower = leaf.value;
      upper = leaf.value;
    } else if (
      leaf.type === "between" &&
      (typeof leaf.lower === "string" || typeof leaf.lower === "number") &&
      (typeof leaf.upper === "string" || typeof leaf.upper === "number")
    ) {
      lower = leaf.lower;
      upper = leaf.upper;
    } else return [];
    const config = options.occupancyFields![leaf.field];
    const chunk = encodeStructuredCriterionChunk(lower, config);
    const singleChunk = chunk === encodeStructuredCriterionChunk(upper, config);
    return [
      {
        leaf,
        bounds: buildStructuredChunkBounds(lower, upper, config),
        singleChunk,
      },
    ];
  })[0];
  const occupancyLeaf = occupancyChoice?.leaf;
  const useOccupancy = !!(
    occupancyChoice &&
    generation &&
    backend.values.occupancy
  );
  const bounds = occupancyChoice?.bounds;
  type State = {
    phase: "present" | "missing";
    range?: string;
    cells?: string;
    cellsDone: boolean;
    useOccupancy: boolean;
    sampled: boolean;
    ready: Array<{ sortValue: string | number; sortToken: string }>;
    cell?: { sortValue: string | number; sortToken: string };
    rangeProgress: SourceProgress;
    cellProgress: SourceProgress;
  };
  let current: State | undefined;
  let revision = 0;
  const rangeProgress = () =>
    sourceProgress("Ordered physical source did not advance.");
  const checkPage = (page: BackendCandidatePage, limit: number) => {
    if (page.candidateIds.length > limit)
      throw new IndexQueryError(
        IndexQueryErrorCode.INVALID_SOURCE_PAGE,
        "Ordered source exceeded its requested batch.",
      );
  };
  return {
    key: `ordered:${stableStringify(order)}:${useOccupancy ? stableStringify(occupancyLeaf) : stableStringify(direct)}`,
    kind: "range",
    ordering: [order],
    usedOccupancy: () => current?.useOccupancy === true,
    read: async ({ limit, cursor, after }, execution) => {
      if (!cursor)
        current = {
          phase: after?.order[0] === null ? "missing" : "present",
          cellsDone: false,
          useOccupancy,
          sampled: false,
          rangeProgress: rangeProgress(),
          cellProgress: sourceProgress("Occupancy stream did not advance."),
          ready: [],
        };
      if (!current || (cursor && cursor !== `field-read-${revision}`))
        throw new Error("Invalid request-local field read receipt.");
      const state = current;
      let page: BackendCandidatePage = { candidateIds: [] };
      const candidates: IndexCandidate[] = [];
      const missingEligible =
        order.includeMissing !== false &&
        !direct &&
        generation &&
        backend.values.missing;
      if (state.phase === "present") {
        if (
          state.useOccupancy &&
          !occupancyChoice!.singleChunk &&
          !state.sampled
        ) {
          // Multi-chunk receipts follow criterion chunks, so they cannot directly
          // prove global sort order. Use only a complete small sample of cells.
          const cells = new Map<string, State["ready"][number]>();
          let receipt: string | undefined;
          const sampleSize = 16;
          for (let sample = 0; sample < 4; sample++) {
            execution.read();
            const page = await backend.values.occupancy!.query(
              generation!,
              occupancyLeaf!.field,
              order.field,
              bounds!.lower,
              bounds!.upper,
              { limit: sampleSize, cursor: receipt },
            );
            state.cellProgress.advance(receipt, page.cursor);
            if (page.cells.length > sampleSize)
              throw new IndexQueryError(
                IndexQueryErrorCode.INVALID_SOURCE_PAGE,
                "Occupancy stream exceeded its requested batch.",
              );
            execution.examine(page.examinedCount ?? page.cells.length);
            for (const cell of page.cells) cells.set(cell.sortToken, cell);
            receipt = page.cursor;
            if (receipt === undefined) break;
          }
          state.sampled = true;
          state.useOccupancy = receipt === undefined;
          if (state.useOccupancy) {
            state.cellsDone = true;
            const boundary =
              after &&
              encodeSortableIndexValue(after.order[0]! as string | number);
            state.ready = [...cells.values()]
              .filter(
                ({ sortToken }) =>
                  boundary === undefined ||
                  (order.reverse
                    ? sortToken <= boundary
                    : sortToken >= boundary),
              )
              .sort((a, b) =>
                a.sortToken < b.sortToken
                  ? -1
                  : a.sortToken > b.sortToken
                    ? 1
                    : 0,
              );
            if (order.reverse) state.ready.reverse();
          }
        }
        if (state.useOccupancy) {
          while (!state.cell && !state.ready.length && !state.cellsDone) {
            execution.read();
            const cells = await backend.values.occupancy!.query(
              generation!,
              (occupancyLeaf as { field: string }).field,
              order.field,
              bounds!.lower,
              bounds!.upper,
              {
                limit: Math.min(limit, 16),
                cursor: state.cells,
                reverse: order.reverse,
                fromValue: after?.order[0] ?? undefined,
              },
            );
            state.cellProgress.advance(state.cells, cells.cursor);
            if (cells.cells.length > Math.min(limit, 16))
              throw new IndexQueryError(
                IndexQueryErrorCode.INVALID_SOURCE_PAGE,
                "Occupancy stream exceeded its requested batch.",
              );
            execution.examine(cells.examinedCount ?? cells.cells.length);
            state.cells = cells.cursor;
            state.cellsDone = cells.cursor === undefined;
            state.ready = cells.cells;
          }
          state.cell ??= state.ready.shift();
          if (state.cell) {
            execution.read();
            page = await backend.values.ranges.between(
              order.field,
              state.cell.sortValue,
              state.cell.sortValue,
              {
                limit,
                cursor: state.range,
                reverse: order.reverse,
                after:
                  after && state.cell.sortValue === after.order[0]
                    ? { id: after.id, value: after.order[0]! }
                    : undefined,
              },
            );
            state.rangeProgress.advance(state.range, page.lastEvaluatedKey);
            if (page.lastEvaluatedKey === undefined) {
              state.cell = undefined;
              state.rangeProgress = rangeProgress();
              state.range = undefined;
            } else state.range = page.lastEvaluatedKey;
          }
        } else {
          execution.read();
          const paging = {
            limit,
            cursor: state.range,
            reverse: order.reverse,
            after: after ? { id: after.id, value: after.order[0]! } : undefined,
          };
          if (direct?.type === "term")
            page = await backend.values.ranges.between(
              order.field,
              direct.value,
              direct.value,
              paging,
            );
          else if (direct?.type === "between")
            page = await backend.values.ranges.between(
              order.field,
              direct.lower,
              direct.upper,
              paging,
            );
          else if (direct?.type === "gte")
            page = await backend.values.ranges.gte(
              order.field,
              direct.value,
              paging,
            );
          else if (direct?.type === "lte")
            page = await backend.values.ranges.lte(
              order.field,
              direct.value,
              paging,
            );
          else page = await backend.values.ranges.all(order.field, paging);
          state.rangeProgress.advance(state.range, page.lastEvaluatedKey);
          state.range = page.lastEvaluatedKey;
        }
        checkPage(page, limit);
        execution.examine(page.candidateIds.length);
        if (
          page.candidateIds.length &&
          page.orderValues?.length !== page.candidateIds.length
        )
          throw new IndexQueryError(
            IndexQueryErrorCode.UNSUPPORTED_ORDER,
            "Ordered sources must provide physical scalar ordering evidence.",
          );
        candidates.push(
          ...page.candidateIds.flatMap((id, index) =>
            page.orderValues![index] === null &&
            !(direct?.type === "term" && direct.value === null)
              ? []
              : [{ id, order: [page.orderValues![index]] }],
          ),
        );
        const presentDone = state.useOccupancy
          ? !state.cell && !state.ready.length && state.cellsDone
          : state.range === undefined;
        if (presentDone) {
          if (!missingEligible) return { candidates };
          state.phase = "missing";
          state.rangeProgress = rangeProgress();
          state.range = undefined;
        }
        return { candidates, cursor: `field-read-${++revision}` };
      }
      execution.read();
      if (!missingEligible) return { candidates };
      page = await missingEligible.all(generation!, order.field, {
        limit,
        cursor: state.range,
        reverse: order.reverse,
        after: after?.order[0] === null ? { id: after.id } : undefined,
      });
      state.rangeProgress.advance(state.range, page.lastEvaluatedKey);
      checkPage(page, limit);
      execution.examine(page.candidateIds.length);
      candidates.push(
        ...page.candidateIds.map((id) => ({ id, order: [null] })),
      );
      state.range = page.lastEvaluatedKey;
      return {
        candidates,
        cursor:
          page.lastEvaluatedKey === undefined
            ? undefined
            : `field-read-${++revision}`,
      };
    },
  };
};
