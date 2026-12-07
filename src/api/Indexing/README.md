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

## Ordered set planning and continuations

The engine uses one incremental `CandidateSource` contract for field, text,
all-item and Boolean enumeration. Each source declares complete ordering when
known, conservative estimates, bounded reads, verified membership and resumable
progress. AND chooses a selective candidate domain and batch-checks the full
predicate. Competing unknown selective domains receive bounded first-page probes;
only the chosen child numbers are persisted, so later pages do not repeat those
probes. Compatible OR streams merge by typed identity with duplicate removal;
there is no exponential DNF or corpus-sized child-set intersection. Difference
and NOT use canonical eligibility checks, never a complement of approximate
postings. Existing occupancy hints can prune a native ordered traversal within
one criterion chunk; multi-chunk hints cannot claim global sort order.

Dense queries use native range/missing streams when their capability matches the
requested order. Sparse domains may use exact sorting within `maxSortCandidates`
(default 512). This independent-index strategy deliberately rereads that bounded
domain on each page and resumes by its complete tuple keyset. Without a suitable
native source, a compound or independent sort exceeding this bound fails with an
actionable unsupported/budget error. Sorting a returned page is never presented
as global ordering. No application-specific composite index is required or added.

`sortFields` is the complete tuple in significance order. Numbers compare
numerically (finite values only; -0 becomes 0); strings retain their exact UTF-8
byte order without text-search case/diacritic normalization. Bounded mixed scalar
sorts distinguish booleans, numbers and strings. Null and missing share a final
bucket in either direction. The last tie-break is collision-safe typed item
identity, using the first sort field's direction. Collection/relationship/object
sort values are rejected. Unsorted canonical lists retain their driver's stable
traversal capability; index-domain identity streams use typed identity order.
Existing `fullPaging` presentation tags remain unchanged; they do not imply
snapshot totals or a random-access query session.

Native order is accepted only with scalar schema/range proof, physical sort
values and matching tie order. After access checks, canonical sort values must
match that physical evidence. A mismatch raises `INDEX_QUERY_STALE_ORDER` for
repair/restart instead of returning a misleading order. Missing/deleted canonical
records and denied/approximate matches are skipped before visible page boundaries.

### Authorization before value-dependent planning

Predicate-index pruning requires a static proof of universal read access under
an allow-only policy. If item/field/value permissions can deny or leave values
unknown, the canonical source authenticates each row before predicate-based
planning. Hidden values therefore cannot select source probes or make a sort
budget/error reveal a guessed predicate value. Native predicate/order index
pruning is conservatively disabled for such policies; canonical authorized
matches can still use bounded exact tuple sorting. A query needing more than
that exact bound fails explicitly rather than weakening access. Fully readable
scopes retain selective and dense native plans. Role inheritance is resolved
fresh and consistently within every request; policy changes can invalidate a
previous optimization and require restarting its continuation.

### Server cursor protection

Configure a stable server-managed random secret of at least 32 UTF-8 bytes:

```ts
const orm = new TypeInfoORMService({
  ...serverConfig,
  cursorSecret: process.env.VOLTRA_QUERY_CURSOR_SECRET,
  useDAC: true,
  dacConfig,
});
```

Keep this secret out of browser code, repository files and responses; share it
across server instances and cold starts. There is no process-random or development
fallback. A query needing a successor without protection fails with
`INDEX_QUERY_CURSOR_PROTECTION_REQUIRED`. Direct `searchIndex` callers supply
`cursorCodec: createQueryCursorCodec(serverSecret)` (or an equivalent server-bound
codec that provides authenticated encryption).

Version-2 cursors are bounded AES-256-GCM envelopes. They contain SHA-256 identities
for normalized expression, root type, complete order, schema/capabilities,
occupancy generation, plan and authorization scope; plus bounded source progress,
small overflow/child choices, or an exact tuple boundary. Backend positions,
hidden identifiers and sort values are never exposed in plaintext. Offset and
unprotected/obsolete cursor formats are rejected. Tampering/key rotation fails
authentication; a different query/type/order/scope/schema/generation requires a
restart. Callers must treat all cursors as opaque strings.

These are live continuations with no snapshot-isolation promise. Every request
resolves current authorization again. Unchanged data resumes without skips or
duplicates. Inserts/updates moved behind consumed physical/keyset progress may
not appear; records changing indexed sort values can require repair/restart.
There are no stored query sessions, temporary tables, or persistent result sets.

## Budgets and diagnostics

Limits cover expression depth, leaf count, `OR` fan-out, text tokens, backend
logical source/lookup reads, candidates, cursor bytes, exact-sort domain size,
source batch size and caller page size. One request scope covers selection probes,
all nested streams, canonical batch hydration, role/owner resolution and refill.
The source batch defaults to 32 (hard fan-out cap 128), caller pages to at most
1,000, and cursor payloads to 16,384 bytes. Drivers own physical batching and
bounded retries. Memory is bounded by caller page, exact domain and bounded
Boolean source heads/cursor state. Exceeding a budget raises
`INDEX_QUERY_BUDGET_EXCEEDED`; partial logical results are never returned.

Routing observability reports only:

- `indexed`
- `fullScanCompare`
- `canonicalDriverList`

Indexed diagnostics separately describe expression kinds, driver kind,
intersection/union shape, actual execution strategy, verification, logical reads,
candidates examined and top-level buffer size. These are server observability
metadata; list responses expose only authorized items and protected continuation.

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
traverses the typed universe (or a sound positive/ordered candidate superset) and
checks the original tree against canonical authorized values before accepting a
match. It never complements approximate text postings or a partial candidate set. This bounded request-local work creates no
persistent state or physical indexes. Unsupported positive indexed leaves still
require `allowFullScanFallback`; a service without indexing uses canonical
comparison. Authorized canonical lists and fallbacks paginate the visible result
set with query/type/role-bound self-contained cursors.

Drivers share the common evaluator. The DynamoDB scan adapter retrieves full
records for criteria and evaluates them canonically; its explicitly configured
GSI key-query option accepts scalar key predicates and their conjunctions,
and rejects OR/NOT key criteria instead of flattening them. Backend request construction stays in
`drivers/`.

## Optional-order maintenance prerequisite

Ordinary S3 structured writes now use the same initial `g1` generation that its
reader advertised. Previously, writer dependencies could return no generation
before initialization and omit occupancy/missing mutations. Record formats are
unchanged. Existing S3 data affected by that omission needs the existing
`rebuildStructuredOccupancy` workflow over canonical types before relying on
complete optional-field native traversal. That workflow reindexes canonical
items, writes active/building generations and activates only after completion;
Health/reindex and generation maintenance remain the repair path. No live repair
or deployment is performed by this implementation. DynamoDB missing-tail queries
also honor reverse direction, matching the other drivers' identity ties.
