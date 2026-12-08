import { createIndexMembership } from "./candidateMembership";
import {
  decodeIndexSearchCursor,
  encodeIndexSearchCursor,
  fingerprintIndexQuery,
  INDEX_SEARCH_CURSOR_VERSION,
  stableStringify,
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
import { planSetExecution } from "./planSetExecution";
import { QueryExecutionBudget } from "./QueryExecutionBudget";
import {
  DEFAULT_INDEX_SEARCH_LIMITS,
  IndexQueryError,
  IndexQueryErrorCode,
  type IndexBackend,
  type IndexCandidate,
  type IndexCandidatePage,
  type IndexExpression,
  type IndexSearchOptions,
  type VerifiedIndexCandidate,
} from "./Types";

/**
 * Incrementally execute a typed set plan. All probes, sources, canonical
 * membership and refill share one request budget. Only bounded exact domains
 * are sorted; other plans resume native streams by a logical tuple/identity position.
 * Unchanged data resumes without skips/duplicates. Concurrent inserts/updates
 * are live, not snapshot isolated; entries moved behind consumed progress may
 * be missed, and changed physical/canonical sort evidence fails explicitly.
 */
export const searchIndex = async (
  backend: IndexBackend,
  expression: IndexExpression,
  options: IndexSearchOptions = {},
): Promise<IndexCandidatePage> => {
  const limits = { ...DEFAULT_INDEX_SEARCH_LIMITS, ...options.limits };
  for (const value of Object.values(limits))
    if (!Number.isSafeInteger(value) || value < 1)
      throw new IndexQueryError(
        IndexQueryErrorCode.BUDGET_EXCEEDED,
        "Query limits must be positive finite integers.",
      );
  const limit = options.limit ?? 10;
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > limits.maxPageSize)
    throw new IndexQueryError(
      IndexQueryErrorCode.BUDGET_EXCEEDED,
      "Requested page exceeds maxPageSize or is invalid.",
    );
  if (limits.sourcePageSize > 128)
    throw new IndexQueryError(
      IndexQueryErrorCode.BUDGET_EXCEEDED,
      "sourcePageSize must not exceed the bounded fan-out cap of 128.",
    );
  if (options.orderBy !== undefined && !Array.isArray(options.orderBy))
    throw new IndexQueryError(
      IndexQueryErrorCode.UNSUPPORTED_ORDER,
      "Ordering must be a complete tuple array.",
    );
  if ((options.orderBy?.length ?? 0) > limits.maxLeafCount)
    throw new IndexQueryError(
      IndexQueryErrorCode.UNSUPPORTED_ORDER,
      "Order tuple exceeds the configured field bound.",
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
  validateExpression(expression, limits);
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
  const budget = options.budget ?? new QueryExecutionBudget(limits);
  let generation: string | undefined;
  if (backend.values.occupancy) {
    budget.read();
    generation = await backend.values.occupancy.getActiveGeneration();
  }
  // Public request identity only. No role, physical key, generation or plan metadata.
  const logical = options.logicalQuery;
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
    limits,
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
  const plan = await planSetExecution(
    backend,
    expression,
    options,
    budget,
    generation,
  );
  const membership =
    options.verifyCandidates ??
    createIndexMembership(backend, expression, options);
  plan.source = {
    ...plan.source,
    contains: async (ids, scope) => {
      const allowed = new Set(ids.map((id) => stableStringify(id)));
      const verified = await membership(ids, scope);
      const unique = new Map<string, VerifiedIndexCandidate>();
      for (const candidate of verified) {
        const key = stableStringify(candidate.id);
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
        unique.set(key, { id: candidate.id, order: tuple });
      }
      return [...unique.values()];
    },
  };
  const verify = plan.source.contains!;
  const order = options.orderBy ?? [];
  const emitted: VerifiedIndexCandidate[] = [];
  let next: IndexSearchCursorEnvelope | undefined;
  let bufferedCandidates = 0;
  const position = (
    after: VerifiedIndexCandidate,
  ): IndexSearchCursorEnvelope => ({
    version: INDEX_SEARCH_CURSOR_VERSION,
    query,
    after,
  });
  if (plan.strategy === "exact") {
    let domain = plan.probe;
    if (!domain) {
      domain = [];
      let cursor: string | undefined;
      const seen = new Set<string>();
      do {
        const page = await plan.source.read(
          {
            limit: Math.min(
              limits.sourcePageSize,
              limits.maxSortCandidates + 1 - domain.length,
            ),
            cursor,
          },
          budget,
        );
        domain.push(...page.candidates);
        if (
          page.cursor !== undefined &&
          (page.cursor === cursor || seen.has(page.cursor))
        )
          throw new IndexQueryError(
            IndexQueryErrorCode.NON_ADVANCING_SOURCE,
            "Exact candidate source did not advance.",
          );
        cursor = page.cursor;
        if (cursor) seen.add(cursor);
        if (domain.length > limits.maxSortCandidates)
          throw new IndexQueryError(
            IndexQueryErrorCode.BUDGET_EXCEEDED,
            "The exact candidate domain grew beyond maxSortCandidates; restart with a suitable order source or a narrower query.",
          );
      } while (cursor);
    }
    const unique = Array.from(
      new Map(
        domain.map((candidate) => [stableStringify(candidate.id), candidate]),
      ).values(),
    );
    bufferedCandidates = unique.length;
    const matches: VerifiedIndexCandidate[] = [];
    for (let start = 0; start < unique.length; start += limits.sourcePageSize)
      matches.push(
        ...(await verify(
          unique
            .slice(start, start + limits.sourcePageSize)
            .map((candidate) => candidate.id),
          budget,
        )),
      );
    matches.sort((a, b) => compareOrderedCandidates(a, b, order));
    const available = incoming?.after
      ? matches.filter(
          (candidate) =>
            compareOrderedCandidates(candidate, incoming.after!, order) > 0,
        )
      : matches;
    emitted.push(...available.slice(0, limit));
    // Exact-domain response shaping happens after all verification batches. ORM
    // keeps only this bounded domain, never a persistent result collection.
    if (available.length > limit) next = position(emitted[emitted.length - 1]);
  } else {
    // Batches and source continuations are request-local and discarded on response.
    const progress: {
      cursor?: string;
      done: boolean;
      ready: IndexCandidate[];
    } = { done: false, ready: [] };
    const seen = new Set<string>();
    let after = incoming?.after;
    while (true) {
      if (!progress.ready.length) {
        if (progress.done) break;
        const page = await plan.source.read(
          {
            limit: limits.sourcePageSize,
            cursor: progress.cursor,
            after: incoming?.after,
          },
          budget,
        );
        if (
          page.cursor !== undefined &&
          (page.cursor === progress.cursor || seen.has(page.cursor))
        )
          throw new IndexQueryError(
            IndexQueryErrorCode.NON_ADVANCING_SOURCE,
            "Query source did not advance.",
          );
        progress.cursor = page.cursor;
        progress.done = page.cursor === undefined;
        progress.ready = page.candidates;
        if (page.cursor) seen.add(page.cursor);
        if (progress.ready.length > limits.sourcePageSize)
          throw new IndexQueryError(
            IndexQueryErrorCode.BUDGET_EXCEEDED,
            "Source exceeded its bounded requested batch.",
          );
        bufferedCandidates = Math.max(
          bufferedCandidates,
          progress.ready.length,
        );
        if (!progress.ready.length) continue;
      }
      const batch = progress.ready.slice(0, limits.sourcePageSize);
      const verified = await verify(
        batch.map((candidate) => candidate.id),
        budget,
      );
      const byId = new Map(
        verified.map((candidate) => [stableStringify(candidate.id), candidate]),
      );
      let hasLookahead = false;
      for (const physical of batch) {
        const candidate = byId.get(stableStringify(physical.id));
        if (!candidate) {
          progress.ready.shift();
          continue;
        }
        if (
          plan.native &&
          (!physical.order || !sameOrderTuple(physical.order, candidate.order))
        )
          throw new IndexQueryError(
            IndexQueryErrorCode.STALE_ORDER,
            "Authorized canonical sort values disagree with their physical traversal. Repair/reindex the affected data and restart.",
          );
        if (
          after &&
          plan.source.ordering !== undefined &&
          compareOrderedCandidates(candidate, after, order) <= 0
        )
          throw new IndexQueryError(
            IndexQueryErrorCode.STALE_ORDER,
            "Source failed its strict tuple/identity ordering contract; restart after index repair.",
          );
        if (emitted.length === limit) {
          hasLookahead = true;
          break;
        }
        progress.ready.shift();
        emitted.push(candidate);
        after = candidate;
      }
      if (hasLookahead) {
        next = position(emitted[emitted.length - 1]);
        break;
      }
    }
  }
  const kinds = collectKinds(expression);
  const cursor = next ? encodeIndexSearchCursor(next, limits) : undefined;
  for (const candidate of emitted) options.onEmit?.(candidate);
  return {
    candidateIds: emitted.map((candidate) => candidate.id),
    cursor,
    requiresCanonicalVerification: kinds.includes("text"),
    diagnostics: {
      expressionKinds: kinds,
      driverKind:
        plan.source.kind === "range"
          ? "range"
          : plan.source.kind === "text"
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
      executionStrategy: plan.executionStrategy,
      candidatesExamined: budget.candidatesExamined,
      backendPagesRead: budget.backendPagesRead,
      bufferedCandidates,
    },
  };
};
