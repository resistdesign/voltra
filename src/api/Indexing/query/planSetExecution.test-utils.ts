import { ComparisonOperators as Op } from "../../../common/SearchTypes";
import { boundedExpansionSource } from "./boundedExpansionSource";
import { buildCandidateDomain } from "./planSetExecution";
import { QueryExecutionBudget } from "./QueryExecutionBudget";
import {
  DEFAULT_INDEX_SEARCH_LIMITS,
  type CandidateSource,
  type IndexBackend,
  type IndexExpression,
} from "./Types";

const scope = {
  type: "term",
  field: "scope",
  mode: "eq",
  value: "own",
} as const;
const lazy: IndexExpression = {
  type: "canonical",
  criteria: { not: { fieldName: "unused", operator: Op.EXISTS } },
};
const expression: IndexExpression = { and: [scope, lazy] };
const budget = () =>
  new QueryExecutionBudget({
    ...DEFAULT_INDEX_SEARCH_LIMITS,
    maxBackendPages: 64,
    maxCandidates: 256,
    maxSortCandidates: 4,
    sourcePageSize: 2,
  });

/** Independent strict identity-seek source with observable physical reads. */
const source = (
  key: string,
  ids: string[],
  calls: string[],
): CandidateSource => ({
  key,
  kind: "term",
  ordering: [],
  read: async ({ limit, cursor, after }, work) => {
    calls.push(key);
    work.read();
    const boundary = cursor ?? after?.id;
    const remaining = ids.filter(
      (id) => boundary === undefined || id > boundary,
    );
    const selected = remaining.slice(0, limit);
    work.examine(selected.length);
    return {
      candidates: selected.map((id) => ({ id })),
      cursor: remaining.length > selected.length ? selected.at(-1) : undefined,
    };
  },
});
const backend = (ids: string[], calls: string[]): IndexBackend => ({
  values: {
    supportsSeek: true,
    terms: {
      query: async (_field, _mode, _value, paging) => {
        const page = await source("scope", ids, calls).read(
          {
            limit: paging?.limit ?? 2,
            cursor: paging?.cursor,
            after: paging?.after
              ? { id: paging.after.id, order: [] }
              : undefined,
          },
          { ...budget(), read: () => {}, examine: () => {} },
        );
        return {
          candidateIds: page.candidates.map((c) => c.id),
          lastEvaluatedKey: page.cursor,
        };
      },
    },
    ranges: {} as any,
  },
});
const drain = async (domain: CandidateSource, work: QueryExecutionBudget) => {
  const ids = [];
  let cursor: string | undefined;
  do {
    const page = await domain.read({ limit: 1, cursor }, work);
    if (page.candidates.length > 1)
      throw new Error("Replayed more than requested");
    ids.push(...page.candidates.map((c) => c.id));
    cursor = page.cursor;
  } while (cursor !== undefined);
  return ids;
};

/** A complete sparse expansion wins over a broad exact term, including empty intermediate pages. */
export const runConjunctionExpansionProbe = async () => {
  const calls: string[] = [],
    work = budget();
  const expansion = boundedExpansionSource<string>({
    key: "expansion",
    upstream: async () => source("upstream", ["a", "b", "c"], calls),
    project: async (ids) => ids as string[],
    expand: (anchor) =>
      source(
        `child-${anchor}`,
        anchor === "a" ? ["z-a", "z-b"] : anchor === "c" ? ["z-c"] : [],
        calls,
      ),
  });
  const domain = await buildCandidateDomain(
    backend(
      Array.from(
        { length: 100 },
        (_, n) => `noise-${String(n).padStart(3, "0")}`,
      ),
      calls,
    ),
    expression,
    { canonicalSource: async () => expansion },
    work,
  );
  const charged = work.backendPagesRead;
  return {
    ids: await drain(domain, work),
    selectedExpansion: domain.key === "expansion",
    unordered: domain.ordering === undefined,
    noDuplicateReads: work.backendPagesRead === charged,
    sawEmptyChild: calls.includes("child-b"),
  };
};

/** An ordinary singleton bounds canonical verification without probing a broad expansion. */
export const runConjunctionSingletonDriver = async () => {
  const calls: string[] = [],
    work = budget();
  const expansion = boundedExpansionSource({
    key: "aaa-expansion",
    upstream: async () => {
      throw new Error("Expanded a selective singleton");
    },
    project: async () => [],
    expand: () => {
      throw new Error("Expanded a selective singleton");
    },
  });
  const domain = await buildCandidateDomain(
    backend(["z-a"], calls),
    expression,
    { canonicalSource: async () => expansion },
    work,
  );
  const after = await domain.read(
    { limit: 1, after: { id: "z-a", order: [] } },
    work,
  );
  return { ordinary: domain.kind === "term", after: after.candidates, calls };
};

/** Empty fan-out is not assumed empty until upstream completion; probing yields to bounded ordinary traversal. */
export const runConjunctionBroadExpansionFallback = async () => {
  const calls: string[] = [],
    work = budget();
  const roots = Array.from({ length: 8 }, (_, n) => `root-${n}`);
  const expansion = boundedExpansionSource<string>({
    key: "expansion",
    upstream: async () =>
      source(
        "upstream",
        Array.from(
          { length: 1000 },
          (_, n) => `anchor-${String(n).padStart(4, "0")}`,
        ),
        calls,
      ),
    project: async (ids) => ids as string[],
    expand: (anchor) => source(anchor, [], calls),
  });
  const domain = await buildCandidateDomain(
    backend(roots, calls),
    expression,
    { canonicalSource: async () => expansion },
    work,
  );
  const probeReads = work.backendPagesRead;
  return {
    ordinary: domain.kind === "term",
    boundedProbe: probeReads <= 20,
    allRoots: (await drain(domain, work)).join() === roots.join(),
    actualWorkCharged: work.backendPagesRead > probeReads,
  };
};

/** Malformed probe sources fail explicitly, rather than selecting a partial/empty result. */
export const runConjunctionProbeFailures = async () => {
  const codes = [];
  for (const behavior of ["stuck", "oversized", "budget"]) {
    const work = budget();
    try {
      await buildCandidateDomain(
        backend(["a", "b", "c"], []),
        expression,
        {
          canonicalSource: async () => ({
            key: "probe",
            kind: "boolean",
            probeForSelectivity: true,
            read: async ({ limit }, scope) => {
              if (behavior === "budget") scope.read(64);
              else scope.read();
              return {
                candidates:
                  behavior === "oversized"
                    ? Array.from({ length: limit + 1 }, (_, id) => ({ id }))
                    : [],
                cursor: "stuck",
              };
            },
          }),
        },
        work,
      );
      codes.push("MISSING_FAILURE");
    } catch (error: any) {
      codes.push(error.code);
    }
  }
  return codes;
};

/** A cheap text witness remains preferred to a broad lazy expansion. */
export const runConjunctionSelectiveTextDriver = async () => {
  const values = backend([], []);
  values.text = {
    loadTokenStats: async () => ({ df: 1 }),
    queryLossyPostingsPage: async () => ({ docIds: ["z-a"] }),
  } as unknown as IndexBackend["text"];
  const expansion = boundedExpansionSource({
    key: "expansion",
    upstream: async () => {
      throw new Error("Expanded over a selective text source");
    },
    project: async () => [],
    expand: () => {
      throw new Error("Expanded over a selective text source");
    },
  });
  const work = budget();
  const domain = await buildCandidateDomain(
    values,
    {
      and: [
        { type: "text", field: "title", mode: "exact", query: "needle" },
        lazy,
      ],
    },
    { canonicalSource: async () => expansion },
    work,
  );
  return { text: domain.kind === "text", ids: await drain(domain, work) };
};
