import { SourceProgress } from "./SourceProgress";
import {
  conjunctiveLeaves,
  leafSource,
  orderedFieldSource,
  unionSource,
} from "./candidateSources";
import { stableStringify } from "./Cursor";
import {
  QUERY_SOURCE_PAGE_SIZE,
  IndexQueryError,
  IndexQueryErrorCode,
  type CandidateExecutionContext,
  type CandidateSource,
  type CandidateSourcePage,
  type IndexBackend,
  type IndexCandidate,
  type IndexExpression,
  type IndexSearchOptions,
} from "./Types";

/** One traversal capable of proving the requested page. */
export type SetTraversal = {
  source: CandidateSource;
  strategy: "stream" | "exact";
  native: boolean;
  executionStrategy:
    | "membershipFirst"
    | "orderedIndexFirst"
    | "boundedExact"
    | "driverStream";
};
/** An incomplete sample can leave both exact and ordered traversal viable. */
export type SetExecutionPlan = SetTraversal & {
  orderedAlternative?: SetTraversal;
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

/** Replay only the bounded prefix already read during planning. Receipts never leave this request. */
const replayProbe = (
  source: CandidateSource,
  page: CandidateSourcePage,
): CandidateSource => {
  let ready: IndexCandidate[] | undefined = page.candidates;
  let receipt: string | undefined;
  let revision = 0;
  return {
    ...source,
    read: async (paging, execution) => {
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
      return source.read(paging, execution);
    },
  };
};

/** Reconstruct a source using bounded request-local probes; never trust client plan state. */
export const buildCandidateDomain = async (
  backend: IndexBackend,
  expression: IndexExpression,
  options: IndexSearchOptions,
  execution: CandidateExecutionContext,
  insideUnion = false,
): Promise<CandidateSource> => {
  if ("or" in expression) {
    await Promise.resolve();
    const sources: CandidateSource[] = [];
    for (const child of expression.or)
      sources.push(
        await buildCandidateDomain(backend, child, options, execution, true),
      );
    return unionSource(sources);
  }
  if ("and" in expression) {
    await Promise.resolve();
    const sources: CandidateSource[] = [];
    for (const child of expression.and)
      sources.push(
        await buildCandidateDomain(
          backend,
          child,
          options,
          execution,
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
      // Sample only for plan selection. A partial sample never establishes exhaustion.
      for (const candidate of probeSources) {
        const sample = await probeSource(
          candidate,
          execution,
          candidate.probeForSelectivity ? 8 : 1,
          Math.min(options.sourcePageSize ?? QUERY_SOURCE_PAGE_SIZE, 8),
        );
        const { candidates, cursor } = sample;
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
  return leafSource(backend, expression, options, execution);
};

/** Select sparse exact sorting or native ordered traversal, never page-local sorting. */
export const planSetExecution = async (
  backend: IndexBackend,
  expression: IndexExpression,
  options: IndexSearchOptions,
  execution: CandidateExecutionContext,
  generation: string | undefined,
): Promise<SetExecutionPlan> => {
  const domain = await buildCandidateDomain(
    backend,
    expression,
    options,
    execution,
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
      ? await leafSource(backend, { type: "all" }, options, execution)
      : undefined;
  const ordered =
    rawOrdered ??
    (identityOrder?.ordering?.length === 0 ? identityOrder : undefined);
  const sameOrder =
    domain.ordering !== undefined &&
    stableStringify(domain.ordering) === stableStringify(order);
  const occupancy =
    !!(generation && backend.values.occupancy) &&
    conjunctiveLeaves(expression).some(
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
  // A complete small sample can be replayed directly. An incomplete sample
  // leaves both paths viable: completion, rather than a threshold, chooses the page.
  const sample = ordered
    ? await probeSource(
        domain,
        execution,
        8,
        Math.min(options.sourcePageSize ?? QUERY_SOURCE_PAGE_SIZE, 8),
      )
    : undefined;
  return {
    source: sample ? replayProbe(domain, sample) : domain,
    strategy: "exact",
    native: false,
    executionStrategy: "boundedExact",
    ...(ordered && sample?.cursor !== undefined
      ? {
          orderedAlternative: {
            source: ordered,
            strategy: "stream",
            native: order.length > 0,
            executionStrategy: order.length
              ? "orderedIndexFirst"
              : "driverStream",
          },
        }
      : {}),
  };
};

const probeSource = async (
  source: CandidateSource,
  execution: CandidateExecutionContext,
  pages: number,
  limit: number,
): Promise<CandidateSourcePage> => {
  let cursor: string | undefined;
  const candidates: IndexCandidate[] = [];
  const progress = new SourceProgress(() => {
    throw new IndexQueryError(
      IndexQueryErrorCode.NON_ADVANCING_SOURCE,
      "Selectivity probe did not advance.",
    );
  });
  const startReads = execution.backendPagesRead;
  const startCandidates = execution.candidatesExamined;
  for (let index = 0; index < pages; index++) {
    const page = await source.read({ limit, cursor }, execution);
    if (page.candidates.length > limit)
      throw new IndexQueryError(
        IndexQueryErrorCode.INVALID_SOURCE_PAGE,
        "Selectivity probe exceeded its requested batch.",
      );
    progress.advance(cursor, page.cursor);
    candidates.push(...page.candidates);
    cursor = page.cursor;
    if (
      cursor === undefined ||
      execution.backendPagesRead - startReads >= 24 ||
      execution.candidatesExamined - startCandidates >= 48
    )
      break;
  }
  return { candidates, cursor };
};
