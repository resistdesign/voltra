import { compareDocId } from "../docId";
import type { BackendCandidatePage } from "../structured/SearchStructured";
import { encodeStructuredCriterionChunk } from "../structured/StructuredOccupancy";
import { tokenizeLossyTrigrams } from "../tokenize";
import { typeIdentityField } from "../typeIdentity";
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
  let current: State | undefined;
  let revision = 0;
  return {
    key: `union:${sources.map((source) => source.key).join("|")}`,
    kind: "boolean",
    ordering: ordered ? sources[0].ordering : undefined,
    read: async ({ limit, cursor, after }, budget) => {
      if (!cursor)
        current = {
          index: 0,
          children: sources.map(() => ({ done: false, ready: [] })),
        };
      if (!current || (cursor && cursor !== `union-read-${revision}`))
        throw new Error("Invalid request-local union read receipt.");
      const state = current;
      const candidates: IndexCandidate[] = [];
      const fill = async (index: number) => {
        const seen = new Set<string>();
        const child = state.children[index];
        while (!child.ready.length && !child.done) {
          const page = await sources[index].read(
            {
              limit: ordered ? Math.min(limit, 8) : limit,
              cursor: child.cursor,
              after,
            },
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
      return {
        candidates,
        cursor: done ? undefined : `union-read-${++revision}`,
      };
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
    const config = options.occupancyFields![leaf.field];
    const chunk = encodeStructuredCriterionChunk(lower, config);
    if (chunk !== encodeStructuredCriterionChunk(upper, config)) return [];
    return [{ leaf, bounds: { lower: chunk, upper: `${chunk}\uffff` } }];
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
  let current: State | undefined;
  let revision = 0;
  const physicalPositions = new Set<string>();
  const advancing = (page: BackendCandidatePage, partition: string) => {
    if (page.lastEvaluatedKey === undefined) return;
    const key = JSON.stringify([partition, page.lastEvaluatedKey]);
    if (physicalPositions.has(key))
      throw new IndexQueryError(
        IndexQueryErrorCode.NON_ADVANCING_SOURCE,
        "Ordered physical source did not advance.",
      );
    physicalPositions.add(key);
  };
  return {
    key: `ordered:${stableStringify(order)}:${useOccupancy ? stableStringify(occupancyLeaf) : stableStringify(direct)}`,
    kind: "range",
    ordering: [order],
    read: async ({ limit, cursor, after }, budget) => {
      if (!cursor)
        current = {
          phase: after?.order[0] === null ? "missing" : "present",
          cellsDone: false,
          ready: [],
        };
      if (!current || (cursor && cursor !== `field-read-${revision}`))
        throw new Error("Invalid request-local field read receipt.");
      const state = current;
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
                fromValue: after?.order[0] ?? undefined,
              },
            );
            if (cells.cursor !== undefined && cells.cursor === state.cells)
              throw new IndexQueryError(
                IndexQueryErrorCode.NON_ADVANCING_SOURCE,
                "Occupancy stream did not advance.",
              );
            budget.examine(cells.examinedCount ?? cells.cells.length);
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
            advancing(page, state.cell.sortToken);
            if (page.lastEvaluatedKey === undefined) {
              state.cell = undefined;
              state.range = undefined;
            } else state.range = page.lastEvaluatedKey;
          }
        } else {
          budget.read();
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
          advancing(page, "present");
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
        return { candidates, cursor: `field-read-${++revision}` };
      }
      budget.read();
      page = await backend.values.missing!.all(generation!, order.field, {
        limit,
        cursor: state.range,
        reverse: order.reverse,
        after: after?.order[0] === null ? { id: after.id } : undefined,
      });
      advancing(page, "missing");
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
            : `field-read-${++revision}`,
      };
    },
  };
};
