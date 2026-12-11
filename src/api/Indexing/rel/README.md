# Native relationship membership

Relationships use the same generic set planner as field, text and typed-universe
sources. The ORM exposes direct/inverse/nested `related` criteria and typed scalar
`inQuery` subqueries through the same planner; see [cross-TypeInfo queries](../../ORM/CROSS_TYPE_QUERIES.md). Voltra enforces TypeInfo and data integrity;
trusted application handlers authorize callers and response disclosure. Raw
relational backends/handlers do not independently enforce canonical endpoint
existence or TypeInfo. Use the ORM integration for those checks.

## Authority and directional mirrors

A relationship is identified by its declared origin type/field, typed origin
identity and typed target identity. `encodeRelationEntityId(typeName, id)` keeps
string and numeric IDs distinct and escapes the type namespace. The ORM uses this
mandatory codec; the former custom entity encoder/decoder configuration is
removed. `canonicalRelationName(fullOriginTypeName, fieldPath)` is the shared
storage-neutral definition identity: ordinary names are `Contact.manager`;
components escape separators, punctuation and Unicode without collisions. TypeInfo
alone defines target type and cardinality. There is no application naming override.
Every source verifies its exact definition, direction, anchor and typed member
before decoding or admitting a candidate.

The existing unified relationship record family contains four logical records per
active edge, with a shared state slot for single-valued replacements:

| Record | Native lookup | Contents |
| --- | --- | --- |
| State authority | Typed origin, across all definitions | Canonical definition + slot; committed intent revision, current target and optional bounded publication reservation |
| Reverse authority locator | Typed target, across all definitions | Typed origin + exact authority slot + referenced intent revision |
| Outgoing query mirror | Typed origin + canonical definition | Typed target + committed intent revision |
| Incoming query mirror | Typed target + canonical definition | Typed origin + committed intent revision |

Multiple-valued fields use one state slot per complete edge; single fields use one slot
per origin/definition. State is directly origin-seekable; no redundant outbound
locator is needed. Locators identify state, never establish intent.

Create/replacement first CAS-reserves state, preserving any committed target. It
then CAS-refreshes the destination locator, even if identical, **before** committing
active intent with the exact reservation version. Finally it repairs query mirrors.
A failed reservation/locator write cannot publish new active intent. A failed
post-commit mirror write leaves discoverable authority. Retrying the same intent
resumes its reservation or repairs derived records without duplicating edges.
Pending publication stays visible to Health; neither a locator nor a mirror may
activate it. A replacement superseding a reservation fences the delayed writer.

Delete tombstones authority before derived cleanup. Derived writes/reclamation
use the exact observed local version and referenced intent revision; locator-first
observation, strong state reads and mandatory publisher refresh prevent an older
reclaimer from removing a newly needed locator. An old-target single locator can
only resolve the current slot; it cannot invalidate its replacement. Failed
post-create endpoint checks compensate only their exact committed snapshot.
Conflicting CAS fails with `RELATIONSHIP_CONCURRENT_MUTATION`; retry from current
state. There is no cross-store snapshot/transaction promise.

State, locator and mirror tombstones retain versions to prevent ABA. They are durable
relationship lifecycle records, not query sessions. Do not purge them during
normal concurrent operation; compaction requires a separately controlled clean
rebuild. Health audit batches account for physical tombstones and stale rows.

Memory implements atomic version checks. DynamoDB uses strong base-table reads,
strong batched authority membership, conditional PutItem and the existing
maintenance GSI. S3 uses strong object reads and ETag/If-None-Match conditional
puts; ascending objects are authority, not reverse copies. Relationship CAS writes
execute immediately rather than joining the unordered derived-write batch
coordinator. All strategy is in the generic relational backend; physical IO stays
under `drivers/`.

## Primitive and planner usage

```ts
const key = {
  from: encodeRelationEntityId("Person", "person-1"),
  to: encodeRelationEntityId("Car", "car-1"),
  relation: "Person.car",
};
await backend.putEdge({ key }, { single: true });
const present = await backend.hasEdge(key, { single: true });
const members = await backend.hasEdges?.([key], { single: true });
const outgoing = await backend.getOutgoing(key.from, key.relation, {
  limit: 20,
});
const incoming = await backend.getIncoming(key.to, key.relation, { limit: 20 });
await backend.removeEdge(key);
```

`hasEdge`/`hasEdges` check authoritative intent directly, even if a mirror is
missing. Directional enumeration rejects stale mirrors and uses strict typed-ID
seek. Damage can therefore make enumeration incomplete until repaired; it never
makes a stale mirror authoritative. `evaluatedCount` includes rejected rows;
`readCount` accounts for native reads (conservatively for unbatched IO).

`relationalCandidateSource` adapts either direction to the existing `CandidateSource`
contract: native complete identity order, bounded `read`, exact batch `contains`
and a mandatory canonical verifier. The ORM-bound factory additionally validates
TypeInfo source/target/field/primary access and current endpoint/schema identity.
Sources are reconstructed every request. Their `logicalIdentity` binds public set
scope in the existing query fingerprint, so a cursor cannot accidentally resume a
different origin or direction. No physical plan, policy or execution state is
part of that identity.

Public ORM relationship pages use the same planner's exact-shape v3
`{version, query, after: {id, order}}` position. Raw backend v2 directional receipts
contain only scope and last evaluated opposite ID; they are private source
positions when used by the planner. No buffers, offsets, candidate collections,
selection snapshots, secrets or persisted query state exist. Deleted/moved
boundaries remain positions. Live traversal works against current data. Broken source contracts fail explicitly.

Raw relationship pages examine the caller-requested number of records in
bounded physical batches and may contain fewer live edges after verification.
Raw membership checks batch authority reads independently of the input count.

## Canonical relationship collections

The `getRelationshipDriver` path has its own authority in the actual canonical
relationship collection, not two mirrors. ORM writes use a collision-safe typed
key: one origin slot for singles, one target key for each multiple value. Keys
preserve typed target order within a complete origin/type/field prefix. Target
TypeInfo name and cardinality are stored as genuine relationship metadata, so
retyping a field cannot cross-match another type with the same raw ID. Public
results omit those storage metadata fields.

The zero-argument `getRelationshipDriver()` returns one unified canonical
relationship collection across all definitions. This path uses the shared set
planner; `listItemsByIdentity` must implement native strict identity seeking for
listing and Health. Normal deletion instead uses `listIncidentRelationships` on
the typed endpoint, strong canonical hydration and `deleteItemIfUnchanged` for
atomic exact-snapshot cleanup. `inspectRelationshipEndpointIndex` permits bounded
Health verification/repair from unchanged canonical authority. The supplied memory
driver updates native ordered origin/target maps synchronously with canonical
mutation, deduplicating self edges. It also maintains definition/direction-scoped
`listRelationshipMembers` indexes keyed by the opposite typed primary ID, with
canonical authority IDs as hydration references. Query order is `compareDocId`
member order; complete authority IDs are only incident-cleanup positions. Both
lookup families participate in the same snapshot-guarded Health inspection/repair.
It never scans unrelated relationships during endpoint cleanup or a scoped native
member query. A custom driver exposing only unordered incident discovery must
advertise unordered candidates. The planner can select exact pages from those
candidates in bounded working memory. Custom drivers missing required capabilities fail explicitly;
normal deletion checks cleanup support before deleting the canonical item.
Unsupported audit capabilities remain visible in Health. Standard cloud adjacency
uses the native indexed relational backends.

## Endpoint deletion and identity reuse

ORM deletion seeks origin state and destination locators directly in bounded
pages, even after definitions are removed or either query mirror is damaged.
It strongly resolves exact current slots, invalidates matching committed intent
and cancels matching reservations. Typed identities prevent collateral cleanup
of another type with the same raw ID. Memory uses ordered native maps; DynamoDB
uses bounded strong base-table queries, never the maintenance GSI; S3 uses exact
endpoint prefixes and StartAfter. Physical IO remains under `drivers/`.

Cleanup reads bounded physical batches to authoritative exhaustion, including
pages containing tombstones. Provider errors, failed conditional deletion and
non-advancing sources surface as incomplete cleanup. Retry the deletion before
reusing the identity. When the canonical item is already gone,
relationship cleanup still runs and
residual item indexes are removed. The boolean result describes whether this
attempt deleted canonical data, so a completed retry may return false. The
application cleanup hook remains available after native cleanup.

A **successful** ordinary delete supports sequential reuse of the same typed
primary ID without inheriting old edges. A failed delete is incomplete; finish its
retry first. Applications must serialize overlapping create/delete/recreate of
the same identity across independent stores. Endpoint pre/post checks and exact
compensation limit ordinary races, but do not provide an atomic concurrent
incarnation transaction. No application-visible generation or never-reuse rule
is imposed.

Health recovers exceptional missing/corrupt discovery evidence. Out-of-band loss
of a destination locator can make normal target cleanup incomplete until Health
repairs it from surviving authority; recover such damage before relying on
cleanup/reuse. Total independent evidence loss cannot be solved by adding more
repair indexes. Ordinary deletion requires no global Health pass.

## Alpha cutover and limitations

No new table, bucket, GSI, IAM capability, application property or query-specific
configuration is required. Existing unified-index provisioning is sufficient.
The endpoint-wide state/locator layout, canonical `r2` collection keys and Health
maintenance cursor version 4 are an intentional alpha cutover. Existing public
emitted-only v3 relationship positions remain scope-bound. No legacy alias/key
fallback is provided:


1. Stop old writers before adopting the new graph contract.
2. Recreate relationships through the ORM/new native writer from independently
   authoritative application evidence, against the intended current TypeInfo.
3. Use a clean index/relationship collection rebuild and ordinary Health preview
   then protected apply verification. Do not mix old and new writers or infer
   intended edges from isolated legacy mirrors.

Old unversioned rows are reported as ambiguous; they are not read through a legacy
fallback. Canonical rows without target-type/cardinality evidence, or with keys that
disagree with their stored identity, are likewise ambiguous; Health does not force
a rename that could overwrite another valid relationship. Missing mirror(s) can be recovered from surviving state; missing state
cannot be reconstructed from mirrors. If all copies and authority are gone,
there is nothing enumerable to recover. Applications must supply independent
source evidence; Voltra does not invent relationships.

Unscoped graphs sharing storage are reported without destructive repair. Schema
removal/retyping/identity drift repair requires confirmed schema observations and
unique current or recorded prior ownership evidence. Canonical endpoint checks
must be strong before destructive cleanup; unsupported consistency is reported.
No live rebuild, repair, deployment or release is part of this implementation.
