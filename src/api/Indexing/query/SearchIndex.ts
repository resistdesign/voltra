import { normalizeDocId } from "../docId";
import type { DocId } from "../Types";
import { validateSearchCriteria } from "../../../common/SearchValidation";
import { SourceProgress } from "./SourceProgress";
import { OrderedPageSelection } from "./OrderedPageSelection";
import { createIndexMembership } from "./candidateMembership";
import {
  decodeIndexSearchCursor,
  encodeIndexSearchCursor,
  fingerprintIndexQuery,
  INDEX_SEARCH_CURSOR_VERSION,
  type IndexSearchCursorEnvelope,
} from "./Cursor";
import {
  collectKinds,
  normalizeQueryExpression,
  validateExpression,
} from "./expressionUtils";
import {
  compareOrderedCandidates,
  normalizeOrderValue,
  sameOrderTuple,
} from "./ordering";
import { planSetExecution, type SetTraversal } from "./planSetExecution";
import { QueryExecutionContext } from "./QueryExecutionContext";
import {
  QUERY_SOURCE_PAGE_SIZE,
  IndexQueryError,
  IndexQueryErrorCode,
  type CandidateSource,
  type IndexBackend,
  type IndexCandidatePage,
  type IndexExpression,
  type IndexSearchOptions,
  type VerifiedIndexCandidate,
} from "./Types";

/**
 * Incrementally execute a typed set plan with passive request accounting.
 * Native streams seek by logical position and exact selection retains one page.
 * Unchanged data resumes without skips/duplicates. Concurrent inserts/updates
 * are live, not snapshot isolated; entries moved behind consumed progress may
 * be missed, and changed physical/canonical sort evidence fails explicitly.
 */
export const searchIndex = async (
  backend: IndexBackend,
  expression: IndexExpression,
  options: IndexSearchOptions = {},
): Promise<IndexCandidatePage> => {
  const limit = options.limit === undefined ? 10 : options.limit;
  if (!Number.isSafeInteger(limit) || limit < 1)
    throw new IndexQueryError(
      IndexQueryErrorCode.INVALID_PAGE_SIZE,
      "Requested page must be a positive safe integer.",
    );
  const requestedBatchSize =
    options.sourcePageSize === undefined
      ? QUERY_SOURCE_PAGE_SIZE
      : options.sourcePageSize;
  if (!Number.isSafeInteger(requestedBatchSize) || requestedBatchSize < 1)
    throw new IndexQueryError(
      IndexQueryErrorCode.INVALID_PAGE_SIZE,
      "Source batch must be a positive safe integer.",
    );
  const batchSize = Math.min(requestedBatchSize, 100);
  if (options.orderBy !== undefined && !Array.isArray(options.orderBy))
    throw new IndexQueryError(
      IndexQueryErrorCode.UNSUPPORTED_ORDER,
      "Ordering must be a complete tuple array.",
    );
  for (const field of options.orderBy ?? [])
    if (
      !field ||
      typeof field.field !== "string" ||
      !field.field ||
      (field.reverse !== undefined && typeof field.reverse !== "boolean")
    )
      throw new IndexQueryError(
        IndexQueryErrorCode.UNSUPPORTED_ORDER,
        "Invalid ordered tuple field/direction.",
      );
  validateExpression(expression);
  expression = normalizeQueryExpression(expression);
  const expressionKinds = collectKinds(expression);
  if (
    expressionKinds.includes("canonical") &&
    (!options.verifyCandidates || !options.allItems)
  )
    throw new IndexQueryError(
      IndexQueryErrorCode.UNSUPPORTED_EXPRESSION,
      "Canonical expressions require a complete typed all-item source and canonical authorized verifier.",
    );
  if (
    expressionKinds.includes("text") &&
    !options.verifyCandidates &&
    !backend.text?.readDocumentIndex
  )
    throw new IndexQueryError(
      IndexQueryErrorCode.UNSUPPORTED_EXPRESSION,
      "Exact text membership requires canonical verification or document mirrors.",
    );
  // Public request identity only. No role, physical key, generation or plan metadata.
  const logical = options.logicalQuery;
  if (logical?.criteria) validateSearchCriteria(logical.criteria);
  const query = fingerprintIndexQuery({
    universe: options.allItems?.logicalIdentity,
    expression: logical
      ? logical.criteria
        ? normalizeQueryExpression({
            type: "canonical",
            criteria: logical.criteria,
          })
        : { type: "all" }
      : expression,
    type: options.typeName,
    order: logical
      ? (logical.sortFields ?? []).map((field) => ({
          field: field.field,
          reverse: !!field.reverse,
        }))
      : (options.orderBy ?? []),
  });
  const incoming = decodeIndexSearchCursor(
    options.cursor,
    query,
    options.orderBy?.length ?? 0,
  );
  if (incoming && options.idType && typeof incoming.after.id !== options.idType)
    throw new IndexQueryError(
      IndexQueryErrorCode.INVALID_CURSOR,
      "Position primary identity has the wrong schema type.",
    );
  for (let index = 0; index < (incoming?.after.order.length ?? 0); index++) {
    const value = incoming!.after.order[index],
      expected = options.orderBy?.[index].valueType;
    if (value !== null && expected && typeof value !== expected)
      throw new IndexQueryError(
        IndexQueryErrorCode.INVALID_CURSOR,
        "Position scalar violates the requested order type.",
      );
  }
  const execution = new QueryExecutionContext();
  let generation: string | undefined;
  if (backend.values.occupancy) {
    execution.read();
    generation = await backend.values.occupancy.getActiveGeneration();
  }
  const plan = await planSetExecution(
    backend,
    expression,
    options,
    execution,
    generation,
  );
  const membership =
    options.verifyCandidates ??
    createIndexMembership(backend, expression, options);
  const verify = async (ids: DocId[]) => {
    const allowed = new Set(ids);
    const verified = await membership(ids, execution);
    const unique = new Map<DocId, VerifiedIndexCandidate>();
    for (const candidate of verified) {
      const key = candidate.id;
      if (
        !allowed.has(key) ||
        candidate.order.length !== (options.orderBy?.length ?? 0)
      )
        throw new IndexQueryError(
          IndexQueryErrorCode.UNSUPPORTED_EXPRESSION,
          "Membership verifier violated its typed candidate/tuple contract.",
        );
      const tuple = candidate.order.map(normalizeOrderValue);
      for (let index = 0; index < tuple.length; index++) {
        const expected = options.orderBy?.[index].valueType;
        if (
          tuple[index] !== null &&
          expected &&
          typeof tuple[index] !== expected
        )
          throw new IndexQueryError(
            IndexQueryErrorCode.STALE_ORDER,
            "Canonical sort value violates its declared scalar schema; reconcile the affected data before paging.",
          );
      }
      unique.set(key, {
        id: candidate.id,
        order: tuple,
        onEmit: candidate.onEmit,
      });
    }
    return [...unique.values()];
  };
  const order = options.orderBy ?? [];
  let bufferedCandidates = 0;
  let exactRetained = 0;
  let orderedRetained = 0;
  const recordBuffer = (batchSize: number) => {
    bufferedCandidates = Math.max(
      bufferedCandidates,
      batchSize + exactRetained + orderedRetained,
    );
  };
  const openingPosition = incoming?.after;
  const includesOrder = (candidate: VerifiedIndexCandidate) =>
    candidate.order.every(
      (value, index) => value !== null || order[index].includeMissing !== false,
    );
  const compare = (a: VerifiedIndexCandidate, b: VerifiedIndexCandidate) =>
    compareOrderedCandidates(a, b, order);

  const batchReader = (
    source: CandidateSource,
    after?: VerifiedIndexCandidate,
  ) => {
    const progress = new SourceProgress(() => {
      throw new IndexQueryError(
        IndexQueryErrorCode.NON_ADVANCING_SOURCE,
        "Query source did not advance.",
      );
    });
    let cursor: string | undefined;
    return async (size: number) => {
      const page = await source.read({ limit: size, cursor, after }, execution);
      progress.advance(cursor, page.cursor);
      cursor = page.cursor;
      if (page.candidates.length > size)
        throw new IndexQueryError(
          IndexQueryErrorCode.INVALID_SOURCE_PAGE,
          "Source exceeded its requested batch.",
        );
      for (const candidate of page.candidates)
        normalizeDocId(candidate.id, "query source");
      return { candidates: page.candidates, hasMore: cursor !== undefined };
    };
  };

  async function* selectExact(traversal: SetTraversal) {
    const read = batchReader(traversal.source);
    const selection = new OrderedPageSelection(limit, compare);
    while (true) {
      const { candidates, hasMore } = await read(batchSize);
      if (candidates.length) {
        for (const candidate of await verify(candidates.map(({ id }) => id))) {
          if (
            includesOrder(candidate) &&
            (!openingPosition || compare(candidate, openingPosition) > 0)
          )
            selection.add(candidate);
        }
      }
      exactRetained = selection.size;
      recordBuffer(candidates.length);
      if (!hasMore) break;
      yield;
    }
    const emitted = selection.sorted();
    const hasLookahead = emitted.length > limit;
    if (hasLookahead) emitted.pop();
    return { emitted, hasLookahead, traversal };
  }

  async function* selectOrdered(traversal: SetTraversal) {
    const read = batchReader(traversal.source, openingPosition);
    const emitted: VerifiedIndexCandidate[] = [];
    let after = openingPosition;
    let size =
      options.sourcePageSize === undefined
        ? Math.min(batchSize, Math.max(8, limit + 1))
        : batchSize;
    while (true) {
      const { candidates, hasMore } = await read(size);
      const verified = candidates.length
        ? await verify(candidates.map((candidate) => candidate.id))
        : [];
      const byId = new Map(
        verified.map((candidate) => [candidate.id, candidate]),
      );
      let hasLookahead = false;
      for (const physical of candidates) {
        const candidate = byId.get(physical.id);
        if (!candidate) continue;
        if (
          traversal.native &&
          (!physical.order || !sameOrderTuple(physical.order, candidate.order))
        )
          throw new IndexQueryError(
            IndexQueryErrorCode.STALE_ORDER,
            "Authorized canonical sort values disagree with their physical traversal. Repair/reindex the affected data and restart.",
          );
        if (!includesOrder(candidate)) continue;
        if (after && compare(candidate, after) <= 0)
          throw new IndexQueryError(
            IndexQueryErrorCode.STALE_ORDER,
            "Source failed its strict tuple/identity ordering contract; restart after index repair.",
          );
        if (emitted.length === limit) {
          hasLookahead = true;
          break;
        }
        emitted.push(candidate);
        after = candidate;
      }
      orderedRetained = emitted.length;
      recordBuffer(candidates.length);
      if (hasLookahead || !hasMore) return { emitted, hasLookahead, traversal };
      if (!verified.length) size = batchSize;
      yield;
    }
  }

  // With both plans available, alternate bounded reads until either path can
  // prove the page. A sparse domain need not walk a huge global order, and a
  // dense ordered page need not exhaust the candidate domain. Only the winner emits.
  const selections = plan.orderedAlternative
    ? [selectOrdered(plan.orderedAlternative), selectExact(plan)]
    : [plan.strategy === "exact" ? selectExact(plan) : selectOrdered(plan)];
  const select = async () => {
    while (true)
      for (const selection of selections) {
        const result = await selection.next();
        if (result.done) return result.value;
      }
  };
  const { emitted, hasLookahead, traversal } = await select();
  const last = emitted.at(-1);
  const next: IndexSearchCursorEnvelope | undefined =
    hasLookahead && last
      ? {
          version: INDEX_SEARCH_CURSOR_VERSION,
          query,
          after: { id: last.id, order: last.order },
        }
      : undefined;
  const kinds = expressionKinds;
  const cursor = next ? encodeIndexSearchCursor(next) : undefined;
  for (const candidate of emitted) {
    candidate.onEmit?.();
    options.onEmit?.(candidate);
  }
  return {
    candidateIds: emitted.map((candidate) => candidate.id),
    cursor,
    requiresCanonicalVerification: kinds.includes("text"),
    diagnostics: {
      expressionKinds: kinds,
      driverKind:
        traversal.source.kind === "range"
          ? "range"
          : traversal.source.kind === "text"
            ? "text"
            : "term",
      mixed:
        kinds.includes("text") &&
        kinds.some((kind) => ["term", "between", "gte", "lte"].includes(kind)),
      requiresCanonicalVerification: kinds.includes("text"),
      strategy:
        "and" in expression
          ? "candidateIntersection"
          : "or" in expression
            ? "candidateUnion"
            : "singleLeaf",
      executionStrategy: traversal.executionStrategy,
      candidatesExamined: execution.candidatesExamined,
      backendPagesRead: execution.backendPagesRead,
      bufferedCandidates,
      ...(traversal.source.usedOccupancy?.() ? { usedOccupancy: true } : {}),
    },
  };
};
