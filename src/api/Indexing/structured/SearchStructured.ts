import type { DocId } from "../Types";
import type {
  StructuredDocFieldsRecord,
  StructuredTermIndexItem,
  StructuredRangeIndexItem,
} from "./StructuredIndexRecords";
import type { StructuredOccupancyPage } from "./StructuredOccupancy";
import { searchIndex } from "../query/SearchIndex";
import { normalizeOrderValue } from "../query/ordering";
import { mapTree } from "../../../common/mapTree";
import {
  buildStructuredStringContainsTokens,
  type StructuredStringTokenizerConfig,
} from "./StructuredStringLike";
import type {
  CandidatePage,
  StructuredQueryOptions,
  StructuredRangeWhere,
  StructuredSearchOptions,
  StructuredTermWhere,
  Where,
  WhereValue,
} from "./Types";

export type BackendCandidatePage = {
  candidateIds: DocId[];
  lastEvaluatedKey?: string;
  /** Physical range values aligned with candidateIds, used as ordering evidence. */
  orderValues?: WhereValue[];
};

/** One structured document mirror exposed to maintenance tooling. */
export type StructuredDocumentSnapshot = {
  /** TypeInfo namespace of this mirror, when typed. */
  typeName?: string;
  /** Indexed document identifier. */
  docId: DocId;
  /** Current structured fields mirror. */
  fields: StructuredDocFieldsRecord;
  /** Monotonic structured mirror version. */
  version?: number;
};

/** Bounded page of structured document mirrors. */
export type StructuredDocumentPage = {
  /** Raw maintenance rows examined, including filtered ordinary term rows. */
  evaluatedCount?: number;
  /** Structured document snapshots in this page. */
  documents: StructuredDocumentSnapshot[];
  /** Opaque continuation token when more physical records remain. */
  cursor?: string;
};

/** Options for bounded structured document mirror enumeration. */
export type StructuredDocumentListOptions = {
  /** Maximum physical records to evaluate in this page. */
  limit?: number;
  /** Opaque continuation token from a prior page. */
  cursor?: string;
  /**
   * Optional normalized keyspace probe position in the range [0, 1).
   *
   * Backends may use this as a best-effort starting hint when no cursor is
   * supplied. Correctness must never depend on probe uniformity because the
   * deterministic maintenance sweep remains the coverage guarantee.
   */
  probe?: number;
};

type StructuredTermIndex = {
  /** Bounded ordinary-term maintenance enumeration for orphan membership audits. */
  list?(options?: StructuredDocumentListOptions): Promise<{
    items: Array<{ field: string; docId: DocId }>;
    cursor?: string;
    evaluatedCount?: number;
  }>;
  /** Point-check ordinary term membership for integrity validation. */
  has?(
    field: string,
    mode: StructuredTermWhere["mode"],
    value: WhereValue,
    id: DocId,
  ): Promise<boolean>;
  query(
    field: string,
    mode: StructuredTermWhere["mode"],
    value: WhereValue,
    options?: StructuredQueryOptions,
  ): Promise<BackendCandidatePage>;
};

type StructuredRangeIndex = {
  /** Point-check a document’s ordered value row. */
  has?(field: string, value: WhereValue, id: DocId): Promise<boolean>;
  between(
    field: string,
    lower: WhereValue,
    upper: WhereValue,
    options?: StructuredQueryOptions,
  ): Promise<BackendCandidatePage>;
  gte(
    field: string,
    lower: WhereValue,
    options?: StructuredQueryOptions,
  ): Promise<BackendCandidatePage>;
  lte(
    field: string,
    upper: WhereValue,
    options?: StructuredQueryOptions,
  ): Promise<BackendCandidatePage>;
  all(
    field: string,
    options?: StructuredQueryOptions,
  ): Promise<BackendCandidatePage>;
};

type StructuredOccupancyIndex = {
  getActiveGeneration(): Promise<string | undefined>;
  query(
    generation: string,
    criterionField: string,
    sortField: string,
    lowerChunk: string,
    upperChunk: string,
    options?: StructuredQueryOptions,
  ): Promise<StructuredOccupancyPage>;
};

type StructuredMissingIndex = {
  all(
    generation: string,
    sortField: string,
    options?: StructuredQueryOptions,
  ): Promise<BackendCandidatePage>;
};

/** Dependencies required to run structured searches. */
export type StructuredSearchDependencies = {
  /** All field/term/missing readers implement logical seek, not offset replay. */
  supportsSeek?: true;
  /** Term query dependency for equality/contains lookups. */
  terms: StructuredTermIndex;
  /** Batch-check known physical postings without enumerating a query partition. */
  hasPostings?(
    postings: readonly (StructuredTermIndexItem | StructuredRangeIndexItem)[],
  ): Promise<boolean>;
  /** Range and globally ordered field traversal dependency. */
  ranges: StructuredRangeIndex;
  /** Canonical structured fields used for exact candidate verification. */
  documents?: {
    get(
      docId: DocId,
      typeName?: string,
    ): Promise<StructuredDocFieldsRecord | undefined>;
    /** Batch-load canonical fields when the storage backend supports it. */
    getMany?(
      docIds: DocId[],
      typeName?: string,
    ): Promise<ReadonlyMap<DocId, StructuredDocFieldsRecord>>;
    /** Enumerate bounded structured document mirrors for maintenance. */
    list?(
      options?: StructuredDocumentListOptions,
    ): Promise<StructuredDocumentPage>;
  };
  /** Tokenizer used by string contains/LIKE verification. */
  tokenizer?: Partial<StructuredStringTokenizerConfig>;
  /** Sparse Link & Lock occupancy metadata, when supported by the backend. */
  occupancy?: StructuredOccupancyIndex;
  /** Deterministic missing-sort stream, when supported by the backend. */
  missing?: StructuredMissingIndex;
};

const compareValues = (left: WhereValue, right: WhereValue): number => {
  if (typeof left === "number" && typeof right === "number") {
    return left === right ? 0 : left < right ? -1 : 1;
  }
  const leftString = String(left);
  const rightString = String(right);
  return leftString === rightString ? 0 : leftString < rightString ? -1 : 1;
};

const matchesTerm = (
  where: StructuredTermWhere,
  fields: StructuredDocFieldsRecord,
  tokenizer?: Partial<StructuredStringTokenizerConfig>,
): boolean => {
  const value = fields[where.field];

  if (where.mode === "eq") {
    return !Array.isArray(value) && value === where.value;
  }

  if (Array.isArray(value)) {
    return value.includes(where.value);
  }
  if (typeof value === "string") {
    return buildStructuredStringContainsTokens(value, tokenizer).includes(
      String(where.value),
    );
  }
  return false;
};

const matchesRange = (
  where: StructuredRangeWhere,
  fields: StructuredDocFieldsRecord,
): boolean => {
  const value = fields[where.field];
  if (Array.isArray(value) || value === undefined) {
    return false;
  }

  if (where.type === "between") {
    return (
      compareValues(value, where.lower) >= 0 &&
      compareValues(value, where.upper) <= 0
    );
  }
  return where.type === "gte"
    ? compareValues(value, where.value) >= 0
    : compareValues(value, where.value) <= 0;
};

const matchesWhere = (
  where: Where,
  fields: StructuredDocFieldsRecord,
  tokenizer?: Partial<StructuredStringTokenizerConfig>,
): boolean => {
  return mapTree(
    where,
    (node) => ("and" in node ? node.and : "or" in node ? node.or : []),
    (node, children: boolean[]): boolean => {
      if ("and" in node) return children.every(Boolean);
      if ("or" in node) return children.some(Boolean);
      return node.type === "term"
        ? matchesTerm(node, fields, tokenizer)
        : matchesRange(node, fields);
    },
  );
};

const loadDocumentFields = async (
  dependencies: StructuredSearchDependencies,
  docIds: DocId[],
  typeName?: string,
): Promise<ReadonlyMap<DocId, StructuredDocFieldsRecord>> => {
  if (!dependencies.documents) {
    throw new Error(
      "Structured compound and ordered searches require document fields.",
    );
  }
  if (dependencies.documents.getMany) {
    return dependencies.documents.getMany(docIds, typeName);
  }

  const results = await Promise.all(
    docIds.map(async (docId) => ({
      docId,
      fields: await dependencies.documents?.get(docId, typeName),
    })),
  );
  const fieldsById = new Map<DocId, StructuredDocFieldsRecord>();
  for (const result of results) {
    if (result.fields) {
      fieldsById.set(result.docId, result.fields);
    }
  }
  return fieldsById;
};

/** Execute structured predicates through the shared set planner. */
export async function searchStructured(
  dependencies: StructuredSearchDependencies,
  where: Where,
  options: StructuredSearchOptions = {},
): Promise<CandidatePage> {
  const sort = options.orderBy;
  const needsFields = !!sort || "and" in where || "or" in where;
  if (needsFields && !dependencies.documents)
    throw new Error(
      "Structured compound and ordered searches require document fields.",
    );

  let occupancyCellsRead = 0;
  let occupancyPagesRead = 0;
  const occupancy = dependencies.occupancy;
  const values = {
    ...dependencies,
    occupancy: occupancy && {
      getActiveGeneration: () => occupancy.getActiveGeneration(),
      query: async (...args: Parameters<StructuredOccupancyIndex["query"]>) => {
        const page = await occupancy.query(...args);
        occupancyCellsRead += page.cells.length;
        occupancyPagesRead++;
        return page;
      },
    },
  };
  const valueType = sort && options.occupancyFields?.[sort.field]?.type;
  const result = await searchIndex({ values }, where, {
    typeName: options.typeName,
    limit: options.limit,
    cursor: options.cursor,
    sourcePageSize: options.backendPageSize,
    occupancyFields: options.occupancyFields,
    orderBy: sort
      ? [
          {
            ...sort,
            valueType,
            ...(sort.optional ? {} : { includeMissing: false }),
          },
        ]
      : undefined,
    verifyCandidates: async (ids, execution) => {
      if (!needsFields) return ids.map((id) => ({ id, order: [] }));
      execution.read(dependencies.documents?.getMany ? 1 : ids.length);
      const fields = await loadDocumentFields(
        dependencies,
        ids,
        options.typeName,
      );
      return ids.flatMap((id) => {
        const current = fields.get(id);
        return current && matchesWhere(where, current, dependencies.tokenizer)
          ? [
              {
                id,
                order: sort ? [normalizeOrderValue(current[sort.field])] : [],
              },
            ]
          : [];
      });
    },
  });
  const strategy = result.diagnostics.usedOccupancy ? "occupancy" : "baseline";
  return {
    candidateIds: result.candidateIds,
    cursor: result.cursor,
    ...(sort && options.occupancyFields
      ? {
          diagnostics: {
            strategy,
            occupancyCellsRead,
            occupancyPagesRead,
            occupiedSortTokens: occupancyCellsRead,
            ...(strategy === "baseline"
              ? {
                  fallbackReason:
                    occupancy && dependencies.missing
                      ? ("unsupported" as const)
                      : ("unavailable" as const),
                }
              : {}),
          },
        }
      : {}),
  };
}
