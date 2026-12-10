# ORM Indexed Query Integration

`TypeInfoORMService.list` has three routes:

1. No criteria: canonical driver listing.
2. Fully indexable criteria: `criteriaToIndexExpression` → `searchIndex`.
3. Genuinely unsupported criteria: canonical scan-and-compare, only when
   `allowFullScanFallback` is enabled.

There is no text-versus-value routing decision.

## Reads

The compiler checks each criterion against `fieldsByType`. Mixed text, exact,
membership, and range leaves retain their `AND`/`OR` structure. The query
engine returns candidate identifiers and a verification flag.

The ORM loads candidates in engine order, verifies approximate plans against
the original criteria, enforces TypeInfo restrictions, cleans/projects fields, and refills the
page after every excluded or stale candidate.

## Writes

Create, update, delete, manual reindex, and rebuild operations use one
capability-driven mutation plan:

- value fields are written once through `valueWriter`;
- text-capable fields update postings, positions, statistics, membership, and
  mirrors through `text`;
- all physical writes share the configured mutation coordinator.

Text updates normally diff against the stored field mirror. When an older or
newly indexed field has no mirror, the DynamoDB writer performs one strongly
consistent batch read of the relevant membership and position records, repairs
the actual persisted state, and writes the mirror. Later updates use the normal
single-mirror-read path again.

Manual maintenance accepts `indexFields`, `previousIndexFields`, and
`nextIndexFields`. A previous field override may name a field removed from the
current TypeInfo so stale text records can still be cleaned during migration.

## Observability

`onListRoutingDecision` receives the logical route and, for indexed queries,
the unified plan diagnostics. `onIndexWrite` receives one event per logical
document mutation with the field count. Hooks never alter ORM behavior.

## Relationship lifecycle

TypeInfo defines the full canonical origin/field name, destination type and
cardinality. `canonicalRelationName` preserves ordinary `Contact.manager` names
and escapes semantic components without collisions. Typed endpoint identity is
mandatory; there is no consumer naming/encoding resolver. Every candidate must
match the exact requested definition, direction, anchor and member type.

Normal deletion discovers incident authority through native bounded endpoint
seeks, independently of query mirrors and current field definitions. State is
origin-keyed across definitions; the only additional durable index record is a
reverse target locator in the existing unified storage. Publication reserves
state and publishes that locator before active commit. Strong hydration and
exact snapshot/CAS guards preserve concurrent replacements. Physical storage
operations stay inside drivers.

The canonical collection alternative uses one `getRelationshipDriver()` for all
definitions, with native incident lookup and guarded strong cleanup. The supplied
memory driver maintains endpoint maps atomically with canonical writes. Custom
collections without these capabilities fail explicitly before item deletion.

Successful ordinary deletion permits sequential primary ID reuse. Incomplete
cleanup must be retried, including after canonical data is already absent;
concurrent reuse across stores requires application lifecycle serialization.
Health repairs exceptional discovery-index damage from surviving authority.
See the [complete relationship contract](../Indexing/rel/README.md) for batching,
capabilities, write ordering and the alpha clean rebuild using existing storage.

Cross-type item criteria use the same planner through request-local canonical set
sources and passive execution diagnostics. See [cross-TypeInfo queries](CROSS_TYPE_QUERIES.md)
for `related`, explicit `inQuery` projections, nested examples, security and adoption.
`listRelatedItems` delegates to ordinary `list`; edge listing remains distinct.

Canonical inverse queries use scoped opposite-ID seeks rather than authority-record
order. Scalar semijoins support selective source-first exact/primary expansion
and root-first fallback through the same planner in bounded batches.
Neither strategy changes public criteria, v3 positions or cloud index formats.
