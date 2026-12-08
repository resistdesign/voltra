# Native relationship membership

Relationships use the same generic set planner as field, text and typed-universe
sources. This phase adds native primitives and integrity maintenance, not public
cross-type criteria syntax (#431). Voltra enforces TypeInfo and data integrity;
trusted application handlers authorize callers and response disclosure. Raw
relational backends/handlers do not independently enforce canonical endpoint
existence or TypeInfo. Use the ORM integration for those checks.

## Authority and directional mirrors

A relationship is identified by its declared origin type/field, typed origin
identity and typed target identity. `encodeRelationEntityId(typeName, id)` keeps
string and numeric IDs distinct and escapes the type namespace. The ORM uses this
mandatory codec; the former custom entity encoder/decoder configuration is
removed. Relation names still come from `relationNameFor`. Two fields of the same
origin type cannot share a relation name. A relation has one declared cardinality;
changing it requires schema reconciliation, not mixing mutation modes.

The old two directional rows could not distinguish an incomplete create from an
incomplete delete. Neither surviving row was independent proof of intent. Native
backends now store an authoritative versioned state slot in the **existing edge
record family**, alongside the outgoing/incoming mirrors:

- Multiple values: one state slot per typed origin/relation/target.
- Single value: one state slot per typed origin/relation, containing its target.
- A conditional state update serializes intent. Each mirror names that exact state
  version. A reader rejects mismatched, inactive or malformed mirrors.
- Create/replacement commits state before repairing mirrors. A failure is surfaced;
  retry or Health can finish mirror materialization from committed intent.
- Delete tombstones state before mirror cleanup. A delayed mirror write cannot
  restore membership. Repeating a mutation is safe; a conflicting CAS fails with
  `RELATIONSHIP_CONCURRENT_MUTATION` and must be retried from current state.
- Repair uses fresh state and observed-version CAS on each changed record. A stale
  repair cannot overwrite a newer mirror or revive deleted authority. Partial
  repairs can be retried. There is no cross-store snapshot/transaction promise.

State and mirror tombstones retain versions to prevent ABA. They are durable
relationship lifecycle records, not query sessions. Do not purge them during
normal concurrent operation; compaction requires a separately controlled clean
rebuild. Physical tombstones and stale rows consume traversal/audit budgets.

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
boundaries remain positions. Live traversal is not a snapshot. Shared budgets
fail atomically instead of returning an incorrect truncated page.

## Canonical relationship collections

The `getRelationshipDriver` path has its own authority in the actual canonical
relationship collection, not two mirrors. ORM writes use a collision-safe typed
key: one origin slot for singles, one target key for each multiple value. Keys
preserve typed target order within a complete origin/type/field prefix. Target
TypeInfo name and cardinality are stored as genuine relationship metadata, so
retyping a field cannot cross-match another type with the same raw ID. Public
results omit those storage metadata fields.

This path also uses the shared set planner. `listItemsByIdentity` must implement
native strict identity seek; scans/offsets are not a replacement. The supplied
memory relationship driver supports this. Custom canonical collections without
that capability fail explicitly (`RELATIONSHIP_IDENTITY_SEEK_UNSUPPORTED`). Use
one of the native indexed relational backends for standard cloud adjacency.
Canonical destructive cleanup additionally requires `deleteItemIfUnchanged`, an
atomic exact-snapshot guard. The memory driver implements it. Health reports
unsupported custom-driver capabilities rather than issuing an unsafe delete.

Normal ORM create checks both endpoints. Reads exclude missing/invalid endpoints
and enforce static TypeInfo restrictions. Endpoint deletion cleans outgoing and
incoming native relationships, and snapshot-guarded canonical relationships, in
bounded pages. If the explicit cleanup budget is exhausted, the operation fails;
Health continues to find invalid residual authority. The existing application
cleanup hook remains available. External canonical deletions are found by Health.

## Alpha cutover and limitations

No new table, bucket, GSI, IAM capability, application property or query-specific
configuration is required. Existing unified-index provisioning is sufficient.
The relationship record/cursor/identity contract is intentionally breaking:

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
