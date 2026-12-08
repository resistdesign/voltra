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

## Ordered set planning and position-only pagination

The unified engine reconstructs a request-local `CandidateSource` plan on every
request. Sources advertise complete order and logical seek capabilities, bounded
reads, conservative estimates and batched canonical membership. AND chooses a
selective domain and verifies the complete predicate; compatible OR sources seek
to the same boundary and merge with typed-identity deduplication. NOT checks the
exact authorized universe, never the complement of approximate postings. No DNF
expansion, huge generated ID criteria or separate query session is needed.

Dense queries use native field/tie/missing seeks when a source proves the complete
order. Ordinary field, term, occupancy and text indexes remain the only physical
structures used. Single-chunk occupancy starts at the boundary cell inclusively,
then seeks strictly after its typed identity within that cell. It never replays
all earlier cells. Multi-chunk occupancy cannot claim a global sort order.

Independent sparse/compound domains may be enumerated and exactly sorted within
`maxSortCandidates` (default 512). Each request rereads that bounded domain and
selects strictly after its complete keyset. Its cost is explicitly proportional
to the bounded independent domain, not to page depth. Above the bound, a query
without an adequate source fails; it never returns a page-local sort or truncated
set. Bounded selection probes are recomputed; source choices are not in tokens.

### Complete order and default listing

`sortFields` defines the complete tuple in significance order. Finite numbers
compare numerically (-0 normalizes to 0); strings use exact UTF-8 byte order.
Bounded mixed scalar sorts distinguish booleans, numbers and strings. Null and
missing share the final bucket in either direction. Collision-safe typed primary
identity breaks all ties, in the first field's direction. Without sort fields,
the logical order is ascending typed identity. Collections/objects/relationships
cannot supply scalar ordering. Canonical sort evidence must agree with native
physical order after access checks; stale evidence fails for repair/restart.

The memory item/file drivers maintain an ordinary canonical identity index and
binary-seek it. DynamoDB canonical scans and S3 file enumeration do not promise
this logical order. Their non-indexed/default lists use explicit bounded exact
identity sorting; no physical scan progress crosses requests. A corpus above the
exact bound needs an adequate ordinary order source or narrower criteria and
otherwise fails. Memory, DynamoDB and S3 indexed field/posting/missing sources
implement native seeks. Existing `fullPaging` presentation tags are unchanged;
they do not create totals, snapshots or random-access query sessions.

### Untrusted, disclosure-safe positions

The sole public continuation is small, plain, inspectable JSON:

```json
{"version":3,"query":"1k4v8a","after":{"id":"item-17","order":[42,"Alpha"]}}
```

`query` is an unsigned deterministic identifier of the normalized expression,
root type and complete ordering, used only to detect accidental mismatches. It
contains no role, internal plan/key, index-generation or authorization metadata.
It is not security or authority. Every field is attacker-controlled. The decoder
checks UTF-8 length, exact keys/version, query/type/order identity, finite scalar
and typed-ID values, tuple arity/types and reasonable string lengths. Old cursor
formats and unknown/nested fields are rejected with no compatibility adapter.
A structurally valid fabricated direct-engine boundary can choose another
position; it cannot add members or bypass canonical authorization.

The position is derived only from the last **authorized emitted** result.
There are no candidate lists, pending rows, merge heads, occupancy-cell lists,
prefetch, plan selections, physical scan keys or offsets in public tokens.
Private source read receipts and bounded buffers exist only within one request,
are never public continuations and are discarded on response. There are no
persisted cursors, query sessions, temporary result collections or process caches
of execution. Pagination requires no codec, secret, encryption, signing or
infrastructure provisioning.

ORM queries require current TypeInfo READ permission for the implicit primary
identity and every predicate/order field. Each candidate must also have item and
field/value DAC permission for all those fields **before** Boolean evaluation,
comparison or pagination, including under OR/NOT. Unknown/denied boundary values
exclude the item; a statically denied required field rejects the query. Projection
omission is not a denial and never substitutes for these checks. Ordinary ORM
projection cleanup still includes the primary field as before.

On resume, the ORM reads the boundary's current canonical record and checks its
eligibility, field disclosure and tuple. Revoked/deleted/moved boundaries fail
with the same invalid-position error and require restart. Cross-role replay is
rechecked against current access; the cursor grants no authority. Changed query,
type or order fails mismatch validation. An index generation/plan change simply
reconstructs and seeks using the same logical boundary. There is no snapshot
promise: newly inserted or moved rows behind consumed progress can be missed,
and a row moved ahead may reappear. Unchanged data has no skips or duplicates.

### Authorization and sound optimization

Predicate-index pruning needs a universal item/read-value proof for the actual
query resources. Unrelated type/field denials do not disable it. Otherwise the
engine uses canonical eligibility checks before predicate-dependent work. A
prefix item grant in a restricted/owner scope can still use an independent native
order when boundary fields cannot be denied: the source enumerates by the order,
without predicate probes, and verifies every candidate and current owner access
before accepting it. This supports large owner-scoped/field-restricted ordered
sets without guessing hidden predicate values through selective index work.

Unknown grants, field-only grants, or possible boundary-field/value denials do
not provide that order proof and use canonical authorized enumeration with an
explicit exact-sort bound. Large independent sorts in such scopes can fail;
there is no claim of universally scalable authorized order. Role inheritance is
resolved fresh per request and shared only within that request. Diagnostics are
server-only counts and strategies, not a disclosure of hidden records.

## Budgets and diagnostics

A single request budget covers planning probes, nested streams, canonical
hydration, current role/owner resolution, rejected candidates and visible
lookahead. Defaults: 10,000 examined candidates, 256 logical reads, source batch
32 (hard cap 128), caller page at most 1,000, exact domain 512, public cursor
4,096 bytes. Drivers own bounded physical batching/retries. Memory consists of
the caller page, bounded exact domain and request-local bounded merge heads;
ordinary storage indexes are maintained with data mutations, not query caches.
Errors return no partial page or partially delivered `onEmit` results.

Route observability retains `indexed`, `fullScanCompare` and `canonicalDriverList`.
Index diagnostics describe expression shape, execution strategy, verification,
logical reads, candidates examined and maximum top-level buffer. Responses expose
only authorized items and a disclosable logical position.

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
set with query/type/order-validated logical positions.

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
