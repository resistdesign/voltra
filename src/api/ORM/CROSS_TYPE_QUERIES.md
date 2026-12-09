# Queries across TypeInfo collections

`list(typeName, { criteria, sortFields, itemsPerPage, cursor }, selectedFields)`
returns canonical items of exactly `typeName`. Ordinary field predicates,
`{ and: [...] }`, `{ or: [...] }`, `{ not: ... }`, `related` and `inQuery` belong to
one recursive criteria language. There is no Domain/View registry or SQL layer.
A reusable named query is an ordinary TypeScript function.

## Relationship membership

Assume TypeInfo declares `FeedPost.comments -> FeedPostComment[]`. List a post's
comments in global target order, without enumerating IDs:

```ts
const page = await orm.list("FeedPostComment", {
  criteria: {
    and: [
      { related: {
        fromTypeName: "FeedPost", fieldName: "comments", direction: "in",
        item: postId,
      } },
      { fieldName: "published", operator: ComparisonOperators.EQUALS, value: true },
    ],
  },
  sortFields: [{ field: "createdAt", reverse: true }],
  itemsPerPage: 20,
  cursor,
}, ["id", "body", "createdAt"]);
```

`fromTypeName` and `fieldName` identify the exact declared relationship, including
qualified type/field names. `direction: "out"` means the current root type is the
declared origin and the operand addresses its targets. `direction: "in"` means
the root type is the declared target and the operand addresses its origins.
`item` is the opposite endpoint's typed primary ID. Alternatively `criteria`
recursively filters the opposite TypeInfo collection. The operands are mutually
exclusive; omitting both means an existing related endpoint. String and number
IDs remain distinct; numeric zero is valid. Relations are never inferred from
matching scalar properties or unqualified field names.

If `Community.posts -> FeedPost[]`, find posts in filtered communities:

```ts
const publicCommunityPosts = {
  related: {
    fromTypeName: "Community", fieldName: "posts", direction: "in",
    criteria: { fieldName: "visibility", operator: ComparisonOperators.EQUALS, value: "public" },
  },
} satisfies SearchCriteria;

await orm.list("FeedPost", {
  criteria: publicCommunityPosts,
  sortFields: [{ field: "createdAt", reverse: true }],
});

// Nested traversal: comments of posts in those communities.
await orm.list("FeedPostComment", {
  criteria: { related: {
    fromTypeName: "FeedPost", fieldName: "comments", direction: "in",
    criteria: publicCommunityPosts,
  } },
  sortFields: [{ field: "createdAt" }],
});
```

Multiple groups compose normally. The following selects posts belonging to both
specified communities, or posts whose related author matches a name predicate:

```ts
const inCommunity = (id: string): SearchCriteria => ({ related: {
  fromTypeName: "Community", fieldName: "posts", direction: "in", item: id,
} });
const criteria: SearchCriteria = { or: [
  { and: [inCommunity("community-a"), inCommunity("community-b")] },
  { related: { fromTypeName: "FeedPost", fieldName: "author", direction: "out",
    criteria: { fieldName: "displayName", operator: ComparisonOperators.TEXT_PREFIX, value: "Alex" },
  } },
] };
```

Every example assumes the named fields/relationships exist and the relevant
field indexes are enabled. Shared endpoints and repeated paths yield one root
item, not duplicate rows. NOT complements membership within the current root
collection, including items with no matching relationships. Missing canonical
endpoints and stale relationship artifacts cannot establish membership.

## Explicit scalar membership subqueries

For a legitimate scalar correspondence, explicitly select the source type and
field. This matches `ExternalRecord.catalogCode` against matching `Catalog.code`
values without constructing an IN array:

```ts
await orm.list("ExternalRecord", {
  criteria: { inQuery: {
    fieldName: "catalogCode",
    query: {
      typeName: "Catalog", select: "code",
      criteria: { fieldName: "active", operator: ComparisonOperators.EQUALS, value: true },
    },
  } },
  sortFields: [{ field: "createdAt" }],
});
```

Both explicitly selected fields must be readable, non-relational scalar fields
of the same string/number/boolean type. Missing/null values do not join. The
source projection requires an exact index, or its native primary key. Primary
projection uses bounded canonical point membership; it does not infer a join.
Each source value is canonically checked against its complete recursive criteria,
including text verification. Duplicate projected values and empty source sets
retain set/existence semantics. Arrays, arbitrary join expressions, aggregates,
computed projections and query-result storage are unsupported.

## One execution and pagination contract

The existing set planner combines field/text/universe and relationship sources.
A known opposite item uses native adjacency in the reverse direction to produce
root candidates. A filtered opposite set can stream matching endpoints and lazily
expand adjacency. Scalar `inQuery` can likewise start with verified source rows,
read each projection from that same canonical snapshot, and seek the root's exact
field/primary source for its value. This selective strategy requires a root exact
scalar index or native primary key; it is an optimization, not a new requirement
for the public predicate. Logical-to-physical field mappings apply on both sides.
Null/missing, wrong-schema and non-finite scalar values cannot provide witnesses;
non-primary empty strings, numeric zero and false retain strict scalar equality.

Both expansions use the same bounded request-local source utility. Conjunction
planning lets these bounded expansions compete with ordinary sources through
shared-budget selectivity probes, so a broad exact outer scope does not
systematically hide a sparse semijoin. A complete small domain can drive;
intermediate empty/small pages do not prove completion. Selective ordinary
singleton/text sources still avoid broader expansions. Only a bounded prefix is
replayed within the request, respecting batch limits and logical seeks; public
positions never include planning receipts or probe buffers. A bounded
recent-projection set avoids repeated scalar expansions; root results deduplicate
through the common planner. Individual child order does not establish a global
root order for a multi-value expansion. Small independent candidate domains use bounded exact sorting;
larger domains use a native root order/identity stream with exact membership.
The planner probes only a bounded portion before switching to root-first native
identity/range ordering when sources/fan-out are broad. A more selective outer
AND may drive directly. Without a root exact index, supported root-first scalar
membership remains available. Its existence checks verify full recursive source
criteria; NOT always complements over the root typed universe, never partial
positive expansion. Whole-tree static validation precedes Boolean short-circuit
verification. Small bounded scalar-decision maps live only within one request.

All traversal, hydration, nested existence, projections, repeats and probes share
one request budget. A source requiring an expensive unsupported scan is not
assumed cheap just because few matches exist. No supported plan/budget means an
explicit error, never a partial successful page. There is no nested public
list-all call, eager ID domain or persistent result cache.

`maxExpressionDepth`, `maxLeafCount`, `maxOrBranches`, `maxTextTokens`,
`maxBackendPages`, `maxCandidates`, `maxSortCandidates` and `sourcePageSize` retain
their existing roles across the complete tree. Fan-out is bounded by the shared
page/work limits; overflow and unsupported order/capabilities throw rather than
silently truncating. No-index local field fallback remains explicitly bounded;
scalar subqueries require a point-seekable exact source projection. Raw
single-collection drivers and synchronous item filters explicitly reject cross-type
predicates; invoke the ORM item-query surface for these semantics. Custom
canonical drivers should implement `listRelationshipMembers` with a native
strict seek by (full definition, direction, typed anchor, opposite typed member),
plus existing canonical identity/snapshot contracts. The standard memory driver
maintains these member-keyed authority references atomically with canonical
mutation. Complete authority-record IDs remain incident-cleanup positions, not
logical query member keys: prefix-related IDs such as `a` and `a!` must follow
`compareDocId` order. The existing endpoint-index Health inspection/repair checks
both incident and scoped member lookups from unchanged canonical snapshots.
Custom drivers with only physical/unordered incident traversal may supply bounded
unordered candidates; the planner uses exact sorting or root-ordered verification
when possible, otherwise reports unsupported order/capability. They cannot claim
native logical member order. No physical key format or public cursor is changed. Standard native
backends reuse #430's directional/authority primitives.

Only the root's emitted sort tuple and typed ID enter a public v3 cursor, together
with its logical query fingerprint. The fingerprint binds root type, nested
criteria, relationship direction/definition, scalar projections and root order.
Every request reconstructs sources and validates access. Private bounded expansion
heads/receipts exist only during that request; none enter cursors or persistent
storage. Resume does not require the prior item or edge to exist. A different
plan on a later page uses the same emitted root boundary and query fingerprint. Pagination is live,
not a cross-store snapshot; concurrent moves behind a consumed boundary can be
missed. Canonical/physical sort disagreement fails explicitly.

`listRelationships` remains the edge-record operation with its own logical scope.
`listRelatedItems({ relationshipItemOrigin, criteria?, sortFields?, itemsPerPage?,
cursor? }, selectedFields)` is a convenience that constructs an incoming `related`
predicate and calls ordinary `list` on the declared target type. Its filtering,
ordering and paging use the same item engine. Edge cursors and item-query cursors
are not interchangeable.

## Security and alpha adoption

The entire tree is validated before storage access: configured types, denied
TypeInfo type/field operations, implicit primary identities, every relationship,
source/target predicate, source projection, root order and response projection.
Forbidden operands under OR/NOT do not become existence or cursor oracles.
Voltra evaluates no caller roles/owners/DAC. Trusted application handlers must
authorize the **whole** query, including nested sources and traversal, allowed
fields/order and disclosure. Filtering a returned page alone is insufficient.
Generated routes remain broad access surfaces; independent auth/MCP/Health
protections are unchanged.

This completes the alpha contract established in #428–#430. Adopt recursive
criteria, canonical TypeInfo relation identity and typed endpoint encoding; remove
obsolete DAC/config/flat criteria/custom relation resolvers and audit trusted
handlers. Existing #429 identity and #430 authority/locator/canonical-r2 rebuild
requirements still apply to data from earlier contracts. This phase adds no
persisted index format or physical resources. Adding an exact scalar projection
index uses the ordinary writer/reindex/schema/Health lifecycle. Existing Health
handles missing/stale authority, mirrors, locators and identity membership;
queries do not create a separate maintenance system or reconstruct intent from
isolated mirrors. No consumer repositories or live data are migrated here.
