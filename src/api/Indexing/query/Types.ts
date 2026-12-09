/**
 * @packageDocumentation
 *
 * Logical indexed-query contracts. Expressions describe requested semantics;
 * physical backend capabilities decide how each leaf is executed.
 */
import type {
  ListItemsConfig,
  SearchCriteria,
} from "../../../common/SearchTypes";
import type { DocId, TextIndexBackend } from "../Types";
import type { StructuredWriter } from "../structured/Handlers";
import type { StructuredSearchDependencies } from "../structured/SearchStructured";
import type { StructuredOccupancyFieldMap } from "../structured/StructuredOccupancy";
import type { StructuredStringTokenizerConfig } from "../structured/StructuredStringLike";

/** Canonical scalar value supported by exact and range indexes. */
export type IndexQueryValue = string | number | boolean | null;

/** Semantic text operations understood by the query compiler. */
export type TextMatchMode =
  | "caseInsensitiveEquals"
  | "caseInsensitiveContains"
  | "exact"
  | "phrase"
  | "prefix"
  | "lossy";

/** Exact scalar equality or collection-membership expression. */
export type IndexTermExpression = {
  type: "term";
  field: string;
  mode: "eq" | "contains";
  value: IndexQueryValue;
};

/** Inclusive scalar range expression. */
export type IndexRangeExpression =
  | {
      type: "between";
      field: string;
      lower: IndexQueryValue;
      upper: IndexQueryValue;
    }
  | {
      type: "gte" | "lte";
      field: string;
      value: IndexQueryValue;
    };

/** Text expression independent of its physical posting implementation. */
export type IndexTextExpression = {
  type: "text";
  field: string;
  mode: TextMatchMode;
  query: string;
};

/** Boolean conjunction. */
export type IndexAndExpression = { and: IndexExpression[] };

/** Boolean disjunction. */
export type IndexOrExpression = { or: IndexExpression[] };

/** Complete logical expression accepted by {@link searchIndex}. */
export type IndexExpression =
  | IndexTermExpression
  | IndexRangeExpression
  | IndexTextExpression
  | IndexAndExpression
  | IndexOrExpression
  | { type: "canonical"; criteria: SearchCriteria }
  | { type: "all" };

/** Text capabilities enabled for one field. */
export type IndexedTextCapabilities = Partial<Record<TextMatchMode, true>>;

/** TypeInfo-derived physical capabilities for one logical field. */
export type IndexedFieldCapabilities = {
  /** Physical field name before type qualification. */
  field?: string;
  /** Field is canonically a collection rather than a scalar value. */
  collection?: true;
  exact?: true;
  membership?: true;
  range?: {
    valueType: "string" | "number";
    decimal?: true;
  };
  text?: IndexedTextCapabilities;
  optional?: true;
};

/** Type and field capability registry used by planning and mutation. */
export type IndexedFieldsByType = Record<
  string,
  Record<string, IndexedFieldCapabilities>
>;

/**
 * Unified backend made from specialized physical capabilities.
 *
 * The term/range/occupancy surface is supplied by `values`; text postings and
 * positions are supplied by `text`. They are composed by one logical engine.
 */
export type IndexBackend = {
  values: StructuredSearchDependencies;
  valueWriter?: StructuredWriter;
  text?: TextIndexBackend;
};

/** Create a structurally typed unified backend without coupling implementations. */
export const createIndexBackend = (backend: IndexBackend): IndexBackend =>
  backend;

/** Globally ordered candidate traversal requested by the ORM. */
export type IndexOrderBy = {
  field: string;
  /** Schema proof for native scalar ordering; mixed/unknown types use bounded exact ordering. */
  valueType?: "string" | "number" | "boolean";
  reverse?: boolean;
  optional?: boolean;
};

/** Explicit execution budgets; exceeding one throws rather than truncating. */
export type IndexSearchLimits = {
  maxExpressionDepth: number;
  maxLeafCount: number;
  maxOrBranches: number;
  maxTextTokens: number;
  maxBackendPages: number;
  maxCandidates: number;
  maxCursorBytes: number;
  /** Maximum independent candidate domain eligible for exact tuple sorting. */
  maxSortCandidates: number;
  /** Request-local physical/verification batch size. */
  sourcePageSize: number;
  /** Maximum caller page size. */
  maxPageSize: number;
};

/** Conservative defaults suitable for request-scoped serverless execution. */
export const DEFAULT_INDEX_SEARCH_LIMITS: IndexSearchLimits = {
  maxExpressionDepth: 16,
  maxLeafCount: 64,
  maxOrBranches: 32,
  maxTextTokens: 6,
  maxBackendPages: 256,
  maxCandidates: 10_000,
  maxCursorBytes: 4_096,
  maxSortCandidates: 512,
  sourcePageSize: 32,
  maxPageSize: 1_000,
};

/** Typed indexed-query failure codes. */
export enum IndexQueryErrorCode {
  INVALID_CURSOR = "INDEX_QUERY_INVALID_CURSOR",
  STALE_CURSOR = "INDEX_QUERY_STALE_CURSOR",
  BUDGET_EXCEEDED = "INDEX_QUERY_BUDGET_EXCEEDED",
  UNSUPPORTED_EXPRESSION = "INDEX_QUERY_UNSUPPORTED_EXPRESSION",
  UNSUPPORTED_ORDER = "INDEX_QUERY_UNSUPPORTED_ORDER",
  NON_ADVANCING_SOURCE = "INDEX_QUERY_NON_ADVANCING_SOURCE",
  STALE_ORDER = "INDEX_QUERY_STALE_ORDER",
}

/** Error with a stable machine-readable code. */
export class IndexQueryError extends Error {
  constructor(
    readonly code: IndexQueryErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "IndexQueryError";
  }
}

/** Plan diagnostics emitted separately from top-level route selection. */
export type IndexSearchDiagnostics = {
  expressionKinds: Array<
    | "term"
    | "between"
    | "gte"
    | "lte"
    | "text"
    | "canonical"
    | "all"
    | "and"
    | "or"
  >;
  driverKind: "term" | "range" | "text";
  mixed: boolean;
  requiresCanonicalVerification: boolean;
  strategy: "candidateIntersection" | "candidateUnion" | "singleLeaf";
  candidatesExamined: number;
  backendPagesRead: number;
  /** Actual execution strategy, separate from logical Boolean shape. */
  executionStrategy:
    | "membershipFirst"
    | "orderedIndexFirst"
    | "boundedExact"
    | "driverStream";
  /** Maximum top-level candidate buffer; composed source heads are bounded within the request. */
  bufferedCandidates: number;
};

/** Candidate page returned by the logical query engine. */
export type IndexCandidatePage = {
  candidateIds: DocId[];
  cursor?: string;
  requiresCanonicalVerification: boolean;
  diagnostics: IndexSearchDiagnostics;
};

/** Scalar tuple values; undefined and null occupy the same final missing bucket. */
export type IndexOrderTuple = Array<IndexQueryValue | undefined>;

/** One typed candidate, with optional physical ordering evidence. */
export type IndexCandidate = { id: DocId; order?: IndexOrderTuple };

/** One bounded request-local source page. Never serialize this page into a public cursor. */
export type CandidateSourcePage = {
  candidates: IndexCandidate[];
  /** Private read receipt, valid only for this source instance within this request. */
  cursor?: string;
};

/** Shared request accounting supplied to every source and membership operation. */
export interface CandidateExecutionBudget {
  readonly limits: IndexSearchLimits;
  readonly backendPagesRead: number;
  readonly candidatesExamined: number;
  read(count?: number): void;
  examine(count: number): void;
}

/**
 * Extensible typed source contract for field, text, universe and composed sets.
 * Ordering is advertised only when the source guarantees the complete tuple and
 * typed identity tie-break and logical `after` seeking. Estimates are hints; unknown never means empty.
 * Sources are reconstructed each request. Their private read receipts and merge
 * buffers must never leave the execution scope or be reused across requests.
 */
export type CandidateSource = {
  /** Public logical set scope for cursor mismatch detection; never physical plan, policy or execution state. */
  logicalIdentity?: unknown;
  key: string;
  kind: "term" | "range" | "text" | "all" | "boolean";
  ordering?: IndexOrderBy[];
  estimate?: { upperBound?: number; expected?: number };
  /** Admit a bounded lazy source to selectivity probes alongside exact sources.
   * This is a planning hint, never a cardinality or ordering guarantee. */
  probeForSelectivity?: true;
  read(
    options: { limit: number; cursor?: string; after?: VerifiedIndexCandidate },
    budget: CandidateExecutionBudget,
  ): Promise<CandidateSourcePage>;
  /** Return verified typed members and canonical tuples using bounded/batched checks. */
  contains?(
    ids: DocId[],
    budget: CandidateExecutionBudget,
  ): Promise<VerifiedIndexCandidate[]>;
};

/** Canonically authorized matches and their complete authoritative sort tuples. */
export type VerifiedIndexCandidate = { id: DocId; order: IndexOrderTuple };

/** Options participating in planning, ordering and logical query identity. */
export type IndexSearchOptions = {
  typeName?: string;
  /** Static primary-field scalar type when declared by TypeInfo. */
  idType?: "string" | "number";
  /** Ordinary complete per-type membership maintained by the structured writer. */
  identityIndex?: boolean;
  /** Public ORM request identity before physical compilation; excludes roles/plans/schema. */
  logicalQuery?: Pick<ListItemsConfig, "criteria" | "sortFields">;
  limit?: number;
  cursor?: string;
  orderBy?: IndexOrderBy[];
  /** Explicit native-order capability registry; omitted for direct index readers. */
  nativeOrderFields?: string[];
  occupancyFields?: StructuredOccupancyFieldMap;
  tokenizer?: Partial<StructuredStringTokenizerConfig>;
  limits?: Partial<IndexSearchLimits>;
  /** Optional outer request scope, including pre-query authorization reads. */
  budget?: CandidateExecutionBudget;
  /** Request-local typed set compilation for predicates requiring canonical or cross-collection evidence. */
  canonicalSource?: (criteria: SearchCriteria) => Promise<CandidateSource>;
  /** Canonical typed universe, also used by NOT and unindexed/all-item queries. */
  allItems?: CandidateSource;
  /** Batched authoritative predicate check before order or page boundaries. */
  verifyCandidates?: (
    ids: DocId[],
    budget: CandidateExecutionBudget,
  ) => Promise<VerifiedIndexCandidate[]>;
  /** Consume emitted verified identities, e.g. to shape canonical ORM responses. */
  onEmit?: (candidate: VerifiedIndexCandidate) => void;
};
