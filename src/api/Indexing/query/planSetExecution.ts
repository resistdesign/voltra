import {
  conjunctiveLeaves,
  documentUniverseSource,
  leafSource,
  orderedFieldSource,
  unionSource,
} from "./candidateSources";
import { queryDigest, stableStringify } from "./Cursor";
import {
  IndexQueryError,
  IndexQueryErrorCode,
  type CandidateExecutionBudget,
  type CandidateSource,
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
  selection: Record<string, number>;
  executionStrategy:
    | "membershipFirst"
    | "orderedIndexFirst"
    | "boundedExact"
    | "driverStream";
};
const priority = (source: CandidateSource): number =>
  source.kind === "boolean"
    ? source.ordering !== undefined
      ? 1
      : 3
    : { term: 0, text: 1, range: 2, all: 4 }[source.kind];

/**
 * Choose a candidate domain using bounded probes when several unknown selective
 * leaves compete. Store only the chosen child numbers in continuation state;
 * resumed pages never repeat these selection probes.
 */
export const buildCandidateDomain = async (
  backend: IndexBackend,
  expression: IndexExpression,
  options: IndexSearchOptions,
  budget: CandidateExecutionBudget,
  selection: Record<string, number> = {},
  resuming = false,
  path = "root",
): Promise<CandidateSource> => {
  if ("or" in expression) {
    const children: CandidateSource[] = [];
    for (let index = 0; index < expression.or.length; index++)
      children.push(
        await buildCandidateDomain(
          backend,
          expression.or[index],
          options,
          budget,
          selection,
          resuming,
          `${path}.o${index}`,
        ),
      );
    return unionSource(children);
  }
  if ("and" in expression) {
    if (resuming && selection[path] !== undefined) {
      const child = expression.and[selection[path]];
      if (!child)
        throw new IndexQueryError(
          IndexQueryErrorCode.STALE_CURSOR,
          "Invalid chosen conjunction source.",
        );
      return buildCandidateDomain(
        backend,
        child,
        options,
        budget,
        selection,
        true,
        `${path}.a${selection[path]}`,
      );
    }
    const choices: Array<{ source: CandidateSource; index: number }> = [];
    for (let index = 0; index < expression.and.length; index++)
      choices.push({
        source: await buildCandidateDomain(
          backend,
          expression.and[index],
          options,
          budget,
          selection,
          resuming,
          `${path}.a${index}`,
        ),
        index,
      });
    choices.sort(
      (a, b) =>
        priority(a.source) - priority(b.source) ||
        (a.source.estimate?.expected ?? Infinity) -
          (b.source.estimate?.expected ?? Infinity) ||
        (a.source.key < b.source.key
          ? -1
          : a.source.key > b.source.key
            ? 1
            : 0),
    );
    let chosen = choices[0];
    let chosenPage: Awaited<ReturnType<CandidateSource["read"]>> | undefined;
    if (
      !resuming &&
      choices.length > 1 &&
      priority(chosen.source) <= 1 &&
      priority(choices[1].source) === priority(chosen.source)
    ) {
      let best = Infinity;
      for (const choice of choices.filter(
        (choice) => priority(choice.source) === priority(choices[0].source),
      )) {
        const page = await choice.source.read(
          {
            limit: Math.min(
              budget.limits.sourcePageSize,
              budget.limits.maxSortCandidates + 1,
            ),
          },
          budget,
        );
        const estimate =
          page.cursor === undefined ? page.candidates.length : Infinity;
        if (!chosenPage || estimate < best) {
          chosen = choice;
          chosenPage = page;
          best = estimate;
        }
        if (best === 0) break;
      }
    }
    selection[path] = chosen.index;
    if (!chosenPage || path.includes(".o")) return chosen.source;
    let pending: Awaited<ReturnType<CandidateSource["read"]>> | undefined =
      chosenPage;
    return {
      ...chosen.source,
      estimate:
        pending.cursor === undefined
          ? { upperBound: pending.candidates.length }
          : chosen.source.estimate,
      read: async (paging, scope) => {
        if (paging.cursor === undefined && pending) {
          const page = pending;
          pending = undefined;
          return page;
        }
        return chosen.source.read(paging, scope);
      },
    };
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
  resume?: {
    sourceKey: string;
    strategy: "stream" | "exact";
    selection?: Record<string, number>;
  },
): Promise<SetExecutionPlan> => {
  const selection = { ...resume?.selection };
  const rawDomain = await buildCandidateDomain(
    backend,
    expression,
    options,
    budget,
    selection,
    !!resume,
  );
  const domain = { ...rawDomain, key: await queryDigest(rawDomain.key) };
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
  const ordered = rawOrdered
    ? { ...rawOrdered, key: await queryDigest(rawOrdered.key) }
    : undefined;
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
  if (resume) {
    if (resume.strategy === "exact" && resume.sourceKey === domain.key)
      return {
        selection,
        source: domain,
        strategy: "exact",
        native: false,
        executionStrategy: "boundedExact",
      };
    if (resume.sourceKey === ordered?.key)
      return {
        selection,
        source: ordered,
        strategy: "stream",
        native: true,
        executionStrategy: "orderedIndexFirst",
      };
    if (resume.sourceKey === domain.key)
      return {
        selection,
        source: domain,
        strategy: "stream",
        native: order.length > 0,
        executionStrategy:
          domain.kind === "all" ? "driverStream" : "membershipFirst",
      };
    const universe =
      options.allItems ?? documentUniverseSource(backend, options);
    if (universe && resume.sourceKey === (await queryDigest(universe.key)))
      return {
        selection,
        source: { ...universe, key: resume.sourceKey },
        strategy: "stream",
        native: false,
        executionStrategy: "driverStream",
      };
    throw new IndexQueryError(
      IndexQueryErrorCode.STALE_CURSOR,
      "Query source plan changed; restart pagination.",
    );
  }
  if (
    ordered &&
    ((domain.kind === "all" &&
      "type" in expression &&
      expression.type === "all") ||
      (domain.kind === "range" &&
        domain.ordering?.[0]?.field === order[0].field) ||
      occupancy)
  )
    return {
      selection,
      source: ordered,
      strategy: "stream",
      native: true,
      executionStrategy: "orderedIndexFirst",
    };
  if (sameOrder || (!order.length && domain.kind === "all"))
    return {
      selection,
      source: domain,
      strategy: "stream",
      native: order.length > 0,
      executionStrategy:
        domain.kind === "all" ? "driverStream" : "membershipFirst",
    };
  const probe: IndexCandidate[] = [];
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
    if (probe.length > budget.limits.maxSortCandidates) break;
  } while (cursor);
  if (!cursor && probe.length <= budget.limits.maxSortCandidates)
    return {
      selection,
      source: domain,
      strategy: "exact",
      native: false,
      probe,
      executionStrategy: "boundedExact",
    };
  if (ordered)
    return {
      selection,
      source: ordered,
      strategy: "stream",
      native: true,
      executionStrategy: "orderedIndexFirst",
    };
  const universe = options.allItems ?? documentUniverseSource(backend, options);
  if (!order.length && universe)
    return {
      selection,
      source: { ...universe, key: await queryDigest(universe.key) },
      strategy: "stream",
      native: false,
      executionStrategy: "driverStream",
    };
  throw new IndexQueryError(
    IndexQueryErrorCode.UNSUPPORTED_ORDER,
    "No source guarantees this complete sort tuple. Its independent candidate domain exceeds maxSortCandidates; narrow criteria, increase that explicit exact-sort bound, or provide a source with the required ordering.",
  );
};
