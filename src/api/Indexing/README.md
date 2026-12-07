# Indexed Query Architecture

Voltra exposes one logical indexed-query engine. A query may combine exact
terms, collection membership, ranges, normalized text, exact phrases, prefixes,
and lossy text in the same `AND`/`OR` expression.

The indexing semantics are storage-neutral:

- Value indexing provides exact terms, membership, ranges, ordered traversal,
  optional-value handling, and Link & Lock occupancy.
- Text indexing provides lossy postings, exact token positions, per-document
  membership, statistics, and document mirrors.
- Relational indexing provides directional edge semantics and paging.
- The query engine combines candidate sets, owns logical pagination and
  ordering, and tells the ORM when canonical verification is required.
- Storage drivers implement only the IO primitives needed to execute those
  contracts efficiently.

A driver may translate those primitives into DynamoDB queries, SQL statements,
S3 object operations, in-memory maps, or another storage mechanism. That
translation must not redefine Voltra's indexing semantics.

## TypeInfo capabilities

Indexing is declared semantically:

```ts
type Article = {
  /** @primaryField */
  id: string;

  /** @indexed.exact @indexed.range */
  state: string;

  /** @indexed.exact @indexed.range @indexed.decimal */
  score: number;

  /** @indexed.text */
  title: string;

  /** @indexed.exact @indexed.membership */
  tags: string[];
};
```

`getTypeInfoORMIndexingConfigFromTypeInfoMap` derives one `fieldsByType`
capability registry. It is the source of truth for compilation, mutation,
ordering, and occupancy.

Text fields enable these semantic modes:

- `caseInsensitiveEquals`
- `caseInsensitiveContains`
- `exact`
- `phrase`
- `prefix`
- `lossy`

Unicode text is normalized consistently for canonical comparison. Case is
folded, diacritics are removed, and punctuation/separator runs are treated as
spaces.

## Backend composition

Compose specialized implementations structurally:

```ts
const backend = createIndexBackend({
  values: valueBackend,
  valueWriter: valueBackend,
  text: textBackend,
});

const indexing = getTypeInfoORMIndexingConfigFromTypeInfoMap(typeInfoMap, {
  backend,
  tokenizer,
  limits: {
    maxTextTokens: 12,
    maxCandidates: 5_000,
  },
  allowFullScanFallback: true,
});
```

`values`, `text`, and relational capabilities are generic contracts.
DynamoDB, S3, in-memory, SQL, or future drivers may implement those contracts.
Query composition, mutation strategy, cursor semantics, budgets, verification,
maintenance, and repair remain shared Voltra behavior.

## Semantic criteria

Public criteria describe behavior rather than selecting a backend:

```ts
const criteria = {
  and: [
    {
      fieldName: "state",
      operator: ComparisonOperators.IN,
      valueOptions: ["published", "reviewed"],
    },
    {
      fieldName: "score",
      operator: ComparisonOperators.GREATER_THAN_OR_EQUAL,
      value: 80,
    },
    {
      fieldName: "title",
      operator: ComparisonOperators.TEXT_PHRASE,
      value: "distributed runtime",
    },
  ],
};
```

Important operator contracts:

- `EQUALS` is canonical scalar equality.
- `CONTAINS` is collection membership only.
- `LIKE` and `CASE_INSENSITIVE_CONTAINS` are normalized substring matching.
- `CASE_INSENSITIVE_EQUALS` is normalized full-value equality.
- `TEXT_EXACT`, `TEXT_PHRASE`, `TEXT_PREFIX`, and `TEXT_LOSSY` make text intent
  explicit.
- `IN` is an equality disjunction.
- `BETWEEN`, `GREATER_THAN_OR_EQUAL`, and `LESS_THAN_OR_EQUAL` use ordered
  range capabilities.

Unindexed or unsupported criteria use canonical scan-and-compare only when
`allowFullScanFallback` is enabled.

## Canonical verification and page refill

Text, normalized, tokenized, and lossy indexes can produce supersets; exact
postings can also be stale. The ORM supplies authoritative canonical membership
and access checks to `searchIndex` before it sorts or paginates candidates.
`requiresCanonicalVerification` also describes approximate plans for direct
engine consumers.

The ORM continues consuming indexed pages after:

- a stale index entry,
- a deleted canonical record,
- an approximate candidate mismatch, or
- DAC rejection.

It stops when the requested page is full, the plan is exhausted, or a declared
budget is exceeded.

## Cursors

The public cursor is a versioned envelope for the complete logical query. It
contains query and plan fingerprints plus a bounded continuation offset.
Fingerprint identity includes:

- the expression,
- requested ordering,
- tokenizer configuration,
- field capabilities,
- occupancy generation,
- trusted role identity in the ORM integration, and
- planner version.

Old value-only, exact-text, and lossy-text cursors are not accepted by the
unified operation. A changed query or plan raises a stale-cursor error.

## Ordering and occupancy

Ordering is global. The engine either produces the complete ordered candidate
set or throws `INDEX_QUERY_UNSUPPORTED_ORDER`; it never sorts only one returned
page and presents that as global order.

Link & Lock occupancy remains a generic value-index optimization. Drivers
provide the persistence/query primitives used by that strategy. In mixed
`AND` plans, an occupancy-aware ordered value stream can drive while text
leaves filter its candidates. Without an explicit order, a selective text leaf may be
the diagnostic driver while value leaves filter its candidates.

## Budgets and diagnostics

Limits cover expression depth, leaf count, `OR` fan-out, text tokens, backend
pages, candidates, and cursor bytes. Exceeding a budget raises
`INDEX_QUERY_BUDGET_EXCEEDED`; partial logical results are never returned.

Routing observability reports only:

- `indexed`
- `fullScanCompare`
- `canonicalDriverList`

Indexed diagnostics separately describe expression kinds, driver kind,
intersection/union strategy, verification, pages, and candidates examined.

## Recursive expressions and access

`SearchCriteria` is a field predicate or exactly one of `{ and: [...] }`,
`{ or: [...] }`, and `{ not: expression }`. Groups may nest arbitrarily within
request limits; a simple query needs no group wrapper:

```ts
await orm.list(
  "Record",
  {
    criteria: {
      not: {
        or: [
          {
            fieldName: "state",
            operator: ComparisonOperators.EQUALS,
            value: "draft",
          },
          { fieldName: "title", operator: ComparisonOperators.IS_EMPTY },
        ],
      },
    },
  },
  ["id", "title"],
  trustedContext,
);
```

Empty AND/OR groups, unknown operators, custom operators, invalid operand
shapes, non-finite numbers, empty IN options, reversed ranges, and relationship
fields fail explicitly. The default expression budget is depth 16, 64 leaves,
and 32 total OR branches. Configured indexing limits also constrain public trees.
Unary NOT always has exactly one child. A missing criteria means an unrestricted
list of visible items. The former flat criteria contract is removed.

Scalar equality is strict; null differs from an omitted value. EXISTS excludes
both null and missing values; NOT_EXISTS includes both. IS_EMPTY includes null,
missing and the empty string; for collections it includes an empty array.
IN and ordinary positive comparisons on arrays mean that some element matches.
Negative array comparisons require that no element matches the corresponding
positive comparison. CONTAINS/NOT_CONTAINS test collection membership. Ranges
are inclusive and compare values of the same scalar type. A missing/null value
fails a positive range and satisfies NOT_BETWEEN. Text operators retain their
normalization and token behavior.

The query's visible universe contains canonical items of the requested TypeInfo
with item READ access and readable values for **every** predicate and sort field.
Denied or unknown field access excludes an item before any Boolean branch is
evaluated. In particular, OR and NOT cannot turn hidden values into matches.
Known missing optional values remain ordinary missing values, subject to their
field/value DAC path. TypeInfo READ denials and invalid fields are rejected for
the whole tree, sorting, and explicit projections. Unconditional DAC denials are
rejected statically; owner/item/value conditions are checked on canonical items
using existing READ, ALL_ITEM_OPERATIONS, and ALL_OPERATIONS paths, inherited
roles and owner prefixes. Projection continues to omit denied values according
to the existing read contract. Route callers cannot supply their own role context;
route factories bind it from trusted authentication information.

Indexed execution verifies canonical membership/access **before** sorting and
pagination. Negation is a canonical expression in the same query engine: it
enumerates the complete authorized type universe, evaluates the original tree,
and fails on record/page budget overflow. It never complements approximate text
postings or a partial candidate set. This bounded request-local work creates no
persistent state or physical indexes. Unsupported positive indexed leaves still
require `allowFullScanFallback`; a service without indexing uses canonical
comparison. Authorized canonical lists and fallbacks paginate the visible result
set with query/type/role-bound self-contained cursors.

Drivers share the common evaluator. The DynamoDB scan adapter retrieves full
records for criteria and evaluates them canonically; its explicitly configured
GSI key-query option accepts scalar key predicates and their conjunctions,
and rejects OR/NOT key criteria instead of flattening them. Backend request construction stays in
`drivers/`.
