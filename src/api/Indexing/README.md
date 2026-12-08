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
- stale or missing canonical items.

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

Standard indexed ORM configurations maintain a per-type identity membership term
for every item, even without indexed user fields or optional values. The generic
structured writer owns this reserved metadata in its ordinary term/mirror records;
applications add no fake property, primary-field annotation, duplicate ID or query
configuration. Type-qualified partitions isolate identical raw IDs across types,
and member keys distinguish string/number identities. Memory, DynamoDB and S3 use
the same lifecycle and candidate-source planner. Ordinary default listing and
identity-ordered complements seek this complete universe with bounded hydration
and refill; a 1,000-item collection does not hit the independent-sort bound.

Intentionally index-free memory drivers also support native canonical identity
seeking. An index-free DynamoDB scan or S3 file enumeration has no deterministic
identity seek guarantee and remains an explicitly bounded exact path. Use the
normal indexing backend for scalable cloud listing; no scan progress crosses
requests, and no runtime fallback pretends a scan is ordered. Independent compound
sorts still require the exact bound or an adequate native order source. Existing
`fullPaging` presentation tags do not create totals or snapshots.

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

The position is derived only from the last **TypeInfo-readable emitted** result.
There are no candidate lists, pending rows, merge heads, occupancy-cell lists,
prefetch, plan selections, physical scan keys or offsets in public tokens.
Private source read receipts and bounded buffers exist only within one request,
are never public continuations and are discarded on response. There are no
persisted cursors, query sessions, temporary result collections or process caches
of execution. Pagination requires no codec, secret, encryption, signing or
infrastructure provisioning.

ORM queries enforce static TypeInfo READ restrictions on the type, implicit
primary identity, every predicate/order field and explicit projections. Denied
fields cannot influence a filter/order/cursor even when omitted from projection.
Every emitted row is verified against current canonical data before comparison
and page boundaries; stale/deleted candidates and approximate text matches refill
within the shared request budget.

A keyset is a logical position, not proof that a prior record exists or matches.
Deleting or moving the previously emitted item does not invalidate the position.
Structurally valid arbitrary boundaries select a position but never bypass schema
validation or canonical predicate checks. Changed query/type/order is rejected.
There is no snapshot promise: newly inserted/moved rows behind the boundary can
be missed; rows moved ahead can reappear. Unchanged data has no skips/duplicates.

### Application authorization boundary

Voltra is a trusted server-side ORM. Application handlers own caller-specific
access and disclosure; the ORM and planner contain no role/owner permission
system or policy-driven index branches. Independent route authentication,
API Gateway/IAM/Cognito authorizers, MCP authentication and Health preview/apply
protection remain intact. Authentication alone is not ownership or tenant scope.

Generated ORM RPC routes expose broad operations over the configured TypeInfo
map. Mixed-access applications should use purpose-built trusted handlers that
construct query scope from trusted identity, restrict allowed types/fields/order,
authorize mutations/relationships and deliberately shape responses. Filtering a
returned page is not sufficient query authorization or indirect-disclosure
protection. See [the authorization boundary](../ORM/AUTHORIZATION_BOUNDARY.md)
for the intentional alpha breaking change and consumer audit.

## Budgets and diagnostics

A single request budget covers planning probes, nested streams, canonical
hydration, rejected candidates and visible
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

The typed universe contains canonical items subject to static TypeInfo type/field
operation restrictions. The entire recursive tree, sort tuple, implicit primary
identity and projections are validated before execution. Missing optional values
retain ordinary query semantics; projection cannot relax required field rules.

Indexed execution verifies canonical membership **before** sorting and
pagination. Negation is a canonical expression in the same query engine: it
traverses the typed universe (or a sound positive/ordered candidate superset) and
checks the original tree against current canonical values before accepting a
match. It never complements approximate text postings or a partial candidate set. This bounded request-local work creates no
persistent state or physical indexes. Unsupported positive indexed leaves still
require `allowFullScanFallback`; a service without indexing uses canonical
comparison. Canonical lists and fallbacks paginate the visible result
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

## Identity membership lifecycle and rebuilding existing data

All typed structured writes maintain an ordinary membership term and reserved
mirror metadata, including empty user-field maps. Idempotent retries re-put it;
deletes remove it even after a missing mirror or partial derived failure. No new
record family, query collection or infrastructure is added. Index-free configs
are distinct from standard indexed configs and do not gain imaginary seek costs.

Before using this alpha against existing indexes, rebuild/reindex every canonical
TypeInfo type through the existing maintenance APIs, including types with no
indexed user fields. There is no legacy scan fallback for an unbuilt identity
stream. The normal unified index table/bucket provisioning is sufficient.
Maintenance descriptors, schema reconciliation and removed-type cleanup include
membership. Canonical inspection checks the actual term, and bounded ordinary
term maintenance discovers orphan membership without a mirror. Health repairs
only after authoritative canonical validation and retains strong-read, version,
preview/apply and post-cleanup race safeguards. Index maintenance receipts are
bounded physical positions, never pending query results. No live rebuild is run
by this implementation.

### Native relationship sets and Health

TypeInfo relationships use full canonical origin/field names and typed endpoints.
Normal deletion seeks authority by endpoint independently of query mirrors, using
origin state and a write-ahead reverse locator in existing unified storage.
Directional relationship membership uses versioned authoritative intent and
CAS-guarded outgoing/incoming mirrors in the existing record family. Typed
endpoints, exact batched membership and seek sources feed this same set planner;
public relationship pages use emitted-only v3 positions too. Cross-type `related` and explicit scalar `inQuery` predicates compose in this
same recursive language; see [cross-TypeInfo queries](../ORM/CROSS_TYPE_QUERIES.md). See [the relationship contract](rel/README.md)
and [native Health integration](../../health/README.md) for authority, schema and
endpoint lifecycle, protected repairs, ambiguity and required alpha rebuilds.
