import { compareDocId } from "../docId";
import type { BackendCandidatePage } from "../structured/SearchStructured";
import { buildStructuredChunkBounds } from "../structured/StructuredOccupancy";
import { tokenizeLossyTrigrams } from "../tokenize";
import type { DocId, LossyPagingReader } from "../Types";
import { stableStringify } from "./Cursor";
import { compareOrderedCandidates } from "./ordering";
import {
  IndexQueryError,
  IndexQueryErrorCode,
  type CandidateExecutionBudget,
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
const stateOf = <T>(cursor: string | undefined, initial: T): T =>
  cursor ? (JSON.parse(cursor) as T) : initial;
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
    read: async ({ limit, cursor }, budget) => {
      budget.read();
      const page = await list({ limit, cursor });
      budget.examine(page.documents.length);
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
  budget: CandidateExecutionBudget,
): Promise<CandidateSource> => {
  if (leaf.type === "all" || leaf.type === "canonical")
    return (
      options.allItems ??
      documentUniverseSource(backend, options) ??
      fail("This expression requires a canonical typed all-item source.")
    );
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
    const choices = (grams.length ? grams : tokens).slice(
      0,
      budget.limits.maxTextTokens,
    );
    if (!choices.length)
      return (
        options.allItems ??
        fail("Normalized empty text requires a complete canonical source.")
      );
    const stats: Array<{ token: string; estimate: number }> = [];
    for (const token of choices) {
      budget.read();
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
      read: async ({ limit, cursor }, scope) => {
        scope.read();
        const page = await text.queryLossyPostingsPage!(
          selected.token,
          leaf.field,
          {
            limit,
            exclusiveStartDocId: cursor
              ? (JSON.parse(cursor) as DocId)
              : undefined,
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
    ordering,
    read: async ({ limit, cursor }, scope) => {
      scope.read();
      let page: BackendCandidatePage;
      const paging = { limit, cursor };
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
    }>;
  };
  return {
    key: `union:${sources.map((source) => source.key).join("|")}`,
    kind: "boolean",
    ordering: ordered ? sources[0].ordering : undefined,
    read: async ({ limit, cursor }, budget) => {
      const state = stateOf<State>(cursor, {
        index: 0,
        children: sources.map(() => ({ done: false, ready: [] })),
      });
      const candidates: IndexCandidate[] = [];
      const fill = async (index: number) => {
        const seen = new Set<string>();
        const child = state.children[index];
        while (!child.ready.length && !child.done) {
          const page = await sources[index].read(
            { limit: ordered ? 1 : limit, cursor: child.cursor },
            budget,
          );
          if (
            page.cursor !== undefined &&
            (page.cursor === child.cursor || seen.has(page.cursor))
          )
            throw new IndexQueryError(
              IndexQueryErrorCode.NON_ADVANCING_SOURCE,
              "Candidate union child did not advance.",
            );
          if (page.cursor !== undefined) seen.add(page.cursor);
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
      return { candidates, cursor: done ? undefined : JSON.stringify(state) };
    },
  };
};

/** Flatten only conjunctions; never expand Boolean trees to exponential DNF. */
export const conjunctiveLeaves = (expression: IndexExpression): Leaf[] =>
  "and" in expression
    ? expression.and.flatMap(conjunctiveLeaves)
    : "or" in expression
      ? []
      : [expression];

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
    const bounds = buildStructuredChunkBounds(
      lower,
      upper,
      options.occupancyFields![leaf.field],
    );
    // Occupancy keys order criterion chunk before sort token. Only one chunk
    // can advertise global sort order without a separately merged chunk source.
    return bounds.upper === `${bounds.lower}\uffff` ? [{ leaf, bounds }] : [];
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
    ready: Array<{ sortValue: string | number; sortToken: string }>;
    cell?: { sortValue: string | number; sortToken: string };
  };
  return {
    key: `ordered:${stableStringify(order)}:${useOccupancy ? stableStringify(occupancyLeaf) : stableStringify(direct)}`,
    kind: "range",
    ordering: [order],
    read: async ({ limit, cursor }, budget) => {
      const state = stateOf<State>(cursor, {
        phase: "present",
        cellsDone: false,
        ready: [],
      });
      let page: BackendCandidatePage = { candidateIds: [] };
      const candidates: IndexCandidate[] = [];
      const missingEligible = !direct && generation && backend.values.missing;
      if (state.phase === "present") {
        if (useOccupancy) {
          while (!state.cell && !state.ready.length && !state.cellsDone) {
            budget.read();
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
              },
            );
            if (cells.cursor !== undefined && cells.cursor === state.cells)
              throw new IndexQueryError(
                IndexQueryErrorCode.NON_ADVANCING_SOURCE,
                "Occupancy stream did not advance.",
              );
            state.cells = cells.cursor;
            state.cellsDone = cells.cursor === undefined;
            state.ready = cells.cells;
          }
          state.cell ??= state.ready.shift();
          if (state.cell) {
            budget.read();
            page = await backend.values.ranges.between(
              order.field,
              state.cell.sortValue,
              state.cell.sortValue,
              { limit, cursor: state.range, reverse: order.reverse },
            );
            if (page.lastEvaluatedKey === undefined) {
              state.cell = undefined;
              state.range = undefined;
            } else state.range = page.lastEvaluatedKey;
          }
        } else {
          budget.read();
          const paging = { limit, cursor: state.range, reverse: order.reverse };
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
          state.range = page.lastEvaluatedKey;
        }
        budget.examine(page.candidateIds.length);
        if (page.candidateIds.length && !page.orderValues)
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
        const presentDone = useOccupancy
          ? !state.cell && !state.ready.length && state.cellsDone
          : state.range === undefined;
        if (presentDone) {
          if (!missingEligible) return { candidates };
          state.phase = "missing";
          state.range = undefined;
        }
        return { candidates, cursor: JSON.stringify(state) };
      }
      budget.read();
      page = await backend.values.missing!.all(generation!, order.field, {
        limit,
        cursor: state.range,
        reverse: order.reverse,
      });
      budget.examine(page.candidateIds.length);
      candidates.push(
        ...page.candidateIds.map((id) => ({ id, order: [null] })),
      );
      state.range = page.lastEvaluatedKey;
      return {
        candidates,
        cursor:
          page.lastEvaluatedKey === undefined
            ? undefined
            : JSON.stringify(state),
      };
    },
  };
};
