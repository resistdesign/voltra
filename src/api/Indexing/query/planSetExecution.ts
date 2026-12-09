import {
  conjunctiveLeaves,
  leafSource,
  orderedFieldSource,
  unionSource,
} from "./candidateSources";
import { stableStringify } from "./Cursor";
import {
  IndexQueryError,
  IndexQueryErrorCode,
  type CandidateExecutionBudget,
  type CandidateSource,
  type CandidateSourcePage,
  type IndexBackend,
  type IndexCandidate,
  type IndexExpression,
  type IndexSearchOptions,
} from "./Types";

/** Selected source and bounded planning probe, all charged to the request. */
export type SetExecutionPlan = {
  source: CandidateSource;
  strategy: "stream" | "exact";
  native: boolean;
  probe?: IndexCandidate[];
  executionStrategy:
    | "membershipFirst"
    | "orderedIndexFirst"
    | "boundedExact"
    | "driverStream";
};
// Keep cheap native drivers first; bounded expansions compete through probes.
const priority = (source: CandidateSource): number =>
  source.probeForSelectivity
    ? 2
    : source.kind === "boolean"
      ? source.ordering !== undefined
        ? 1
        : 3
      : { term: 0, text: 1, range: 2, all: 4 }[source.kind];

/** Replay only the bounded prefix already charged during planning. Receipts never leave this request. */
const replayProbe = (
  source: CandidateSource,
  page: CandidateSourcePage,
): CandidateSource => {
  let ready: IndexCandidate[] | undefined = page.candidates;
  let receipt: string | undefined;
  let revision = 0;
  return {
    ...source,
    read: async (paging, budget) => {
      if (ready && !paging.after && paging.cursor === receipt) {
        const candidates = ready.splice(0, paging.limit);
        if (ready.length) {
          receipt = `selection-read-${++revision}`;
          return { candidates, cursor: receipt };
        }
        ready = undefined;
        return { candidates, cursor: page.cursor };
      }
      // A logical seek reconstructs the stream instead of replaying an earlier prefix.
      ready = undefined;
      return source.read(paging, budget);
    },
  };
};

/** Reconstruct a source using bounded request-local probes; never trust client plan state. */
export const buildCandidateDomain = async (
  backend: IndexBackend,
  expression: IndexExpression,
  options: IndexSearchOptions,
  budget: CandidateExecutionBudget,
  insideUnion = false,
): Promise<CandidateSource> => {
  if ("or" in expression) {
    const sources: CandidateSource[] = [];
    for (const child of expression.or)
      sources.push(
        await buildCandidateDomain(backend, child, options, budget, true),
      );
    return unionSource(sources);
  }
  if ("and" in expression) {
    const sources: CandidateSource[] = [];
    for (const child of expression.and)
      sources.push(
        await buildCandidateDomain(
          backend,
          child,
          options,
          budget,
          insideUnion,
        ),
      );
    sources.sort(
      (a, b) =>
        priority(a) - priority(b) ||
        (a.estimate?.expected ?? Infinity) -
          (b.estimate?.expected ?? Infinity) ||
        Number(!!a.probeForSelectivity) - Number(!!b.probeForSelectivity) ||
        (a.key < b.key ? -1 : 1),
    );
    let source = sources[0];
    let pending: Awaited<ReturnType<CandidateSource["read"]>> | undefined;
    let best = Infinity;
    const probeSources = sources.filter(
      (child) =>
        priority(child) === priority(source) || child.probeForSelectivity,
    );
    if (
      probeSources.length > 1 &&
      (priority(source) <= 1 ||
        probeSources.some((child) => child.probeForSelectivity))
    ) {
      const probeStart = budget.backendPagesRead;
      const probeReadLimit = Math.max(
        1,
        Math.floor((budget.limits.maxBackendPages - probeStart) / 4),
      );
      let probePages = 0;
      for (const candidate of probeSources) {
        if (
          pending &&
          (budget.backendPagesRead - probeStart >= probeReadLimit ||
            probePages >= probeReadLimit)
        )
          break;
        const candidates: IndexCandidate[] = [];
        const positions = new Set<string>();
        let cursor: string | undefined;
        do {
          const limit = Math.min(
            budget.limits.sourcePageSize,
            budget.limits.maxSortCandidates + 1 - candidates.length,
          );
          const page = await candidate.read({ limit, cursor }, budget);
          probePages++;
          if (page.candidates.length > limit)
            throw new IndexQueryError(
              IndexQueryErrorCode.BUDGET_EXCEEDED,
              "Selectivity probe exceeded its bounded page.",
            );
          if (
            page.cursor !== undefined &&
            (page.cursor === cursor || positions.has(page.cursor))
          )
            throw new IndexQueryError(
              IndexQueryErrorCode.NON_ADVANCING_SOURCE,
              "Selectivity probe did not advance.",
            );
          if (page.cursor !== undefined) positions.add(page.cursor);
          candidates.push(...page.candidates);
          cursor = page.cursor;
          // Expansion pages may be empty or contain only one anchor's roots.
          // Completion, rather than a single small page, establishes a small domain.
          if (
            !candidate.probeForSelectivity ||
            candidates.length > budget.limits.maxSortCandidates ||
            budget.backendPagesRead - probeStart >= probeReadLimit ||
            probePages >= probeReadLimit
          )
            break;
        } while (cursor !== undefined);
        const size = cursor === undefined ? candidates.length : Infinity;
        if (!pending || size < best) {
          source = candidate;
          pending = { candidates, cursor };
          best = size;
        }
        // An exact singleton already bounds verification; do not expand a broad child.
        if (best <= 1) break;
      }
    }
    if (!pending || insideUnion) return source;
    return replayProbe(source, pending);
  }
  return leafSource(backend, expression, options, budget);
};

/** Select sparse exact sorting or native ordered traversal, never page-local sorting. */
export const planSetExecution = async (
  backend: IndexBackend,
  expression: IndexExpression,
  options: IndexSearchOptions,
  budget: CandidateExecutionBudget,
  generation: string | undefined,
): Promise<SetExecutionPlan> => {
  const domain = await buildCandidateDomain(
    backend,
    expression,
    options,
    budget,
  );
  const order = options.orderBy ?? [];
  const orderLeaf =
    order.length === 1
      ? conjunctiveLeaves(expression).find(
          (leaf) =>
            "field" in leaf &&
            leaf.field === order[0].field &&
            ["term", "between", "gte", "lte"].includes(leaf.type),
        )
      : undefined;
  const inferred =
    orderLeaf &&
    ("value" in orderLeaf
      ? typeof orderLeaf.value
      : "lower" in orderLeaf
        ? typeof orderLeaf.lower
        : undefined);
  const nativeType =
    order[0]?.valueType ??
    (inferred === "string" || inferred === "number" ? inferred : undefined);
  const canNative =
    backend.values.supportsSeek === true &&
    (nativeType === "string" || nativeType === "number") &&
    order.length === 1 &&
    (options.nativeOrderFields === undefined ||
      options.nativeOrderFields.includes(order[0].field)) &&
    (!order[0].optional || !!(generation && backend.values.missing));
  const rawOrdered = canNative
    ? orderedFieldSource(
        backend,
        expression,
        { ...order[0], valueType: nativeType },
        options,
        generation,
      )
    : undefined;
  const identityOrder =
    !order.length &&
    domain.ordering === undefined &&
    ((options.typeName && options.identityIndex) ||
      options.allItems ||
      backend.values.documents?.list)
      ? await leafSource(backend, { type: "all" }, options, budget)
      : undefined;
  const ordered =
    rawOrdered ??
    (identityOrder?.ordering?.length === 0 ? identityOrder : undefined);
  const sameOrder =
    domain.ordering !== undefined &&
    stableStringify(domain.ordering) === stableStringify(order);
  const occupancy = conjunctiveLeaves(expression).some(
    (leaf) =>
      "field" in leaf &&
      ((leaf.type === "term" && leaf.mode === "eq") ||
        leaf.type === "between") &&
      leaf.field !== order[0]?.field &&
      options.occupancyFields?.[leaf.field],
  );
  if (
    rawOrdered &&
    (domain.kind === "all" ||
      (domain.kind === "range" &&
        domain.ordering?.[0]?.field === order[0].field) ||
      occupancy)
  )
    return {
      source: rawOrdered,
      strategy: "stream",
      native: true,
      executionStrategy: "orderedIndexFirst",
    };
  if (sameOrder)
    return {
      source: domain,
      strategy: "stream",
      native: order.length > 0,
      executionStrategy:
        domain.kind === "all" ? "driverStream" : "membershipFirst",
    };
  const probe: IndexCandidate[] = [];
  const probeStart = budget.backendPagesRead;
  const probeReadLimit = Math.max(
    1,
    Math.floor(budget.limits.maxBackendPages / 4),
  );
  let cursor: string | undefined;
  const seen = new Set<string>();
  do {
    const page = await domain.read(
      {
        limit: Math.min(
          budget.limits.sourcePageSize,
          budget.limits.maxSortCandidates + 1 - probe.length,
        ),
        cursor,
      },
      budget,
    );
    if (
      page.cursor !== undefined &&
      (page.cursor === cursor || seen.has(page.cursor))
    )
      throw new IndexQueryError(
        IndexQueryErrorCode.NON_ADVANCING_SOURCE,
        "Planning probe did not advance.",
      );
    if (page.cursor !== undefined) seen.add(page.cursor);
    probe.push(...page.candidates);
    cursor = page.cursor;
    if (
      probe.length > budget.limits.maxSortCandidates ||
      (cursor &&
        ordered &&
        budget.backendPagesRead - probeStart >= probeReadLimit)
    )
      break;
  } while (cursor);
  if (!cursor && probe.length <= budget.limits.maxSortCandidates)
    return {
      source: domain,
      strategy: "exact",
      native: false,
      probe,
      executionStrategy: "boundedExact",
    };
  if (ordered)
    return {
      source: ordered,
      strategy: "stream",
      native: order.length > 0,
      executionStrategy: order.length ? "orderedIndexFirst" : "driverStream",
    };
  throw new IndexQueryError(
    IndexQueryErrorCode.UNSUPPORTED_ORDER,
    "No source guarantees this complete sort tuple. Its independent candidate domain exceeds maxSortCandidates; narrow criteria, increase that explicit exact-sort bound, or provide a source with the required ordering.",
  );
};
