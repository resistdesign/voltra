# Relationship integrity in native Health

`TypeInfoORMHealthMonitor` audits structured, text, canonical and relationship
state through the existing Health store/checkpoint/run/finding/repair lifecycle.
Relationship audit positions contain only the last enumerated record/definition,
not pending records or result collections. Maintenance cursor contract version 3
restarts incompatible persisted passes. A changed schema restarts the relationship
sweep as well as canonical/schema work.

The bounded relationship-family sweep inspects authoritative state, directional
mirrors and tombstones. It detects missing/stale counterparts, malformed or
unversioned records, missing/invalid canonical endpoints, removed/retyped fields,
cardinality changes and relation identity drift. Schema baselines retain
relationship definitions so removed fields can still be recognized. Canonical
relationship-driver collections are inspected as independent authority, using
native keyset enumeration and exact observed snapshots.

Preview writes Health findings/progress only. Apply uses the same explicit repair
mode/cap, strong canonical checks and observed-version/snapshot guards. It can
repair missing mirrors from committed state, tombstone stale mirrors, invalidate
confirmed invalid authority, and remove invalid canonical relationships only with
an atomic snapshot guard. Unscoped records cannot be deleted merely because an
unrelated schema change was confirmed. Ambiguous missing authority or untyped
canonical records are reported rather than reconstructed. Concurrent changed
observations are skipped and revisited in normal cycles.

Every physical record, including tombstones/filtered work, consumes the bounded
sweep budget. Repair caps preserve page progress for deferred work. Non-advancing
sources produce a persisted finding; exceptions preserve failed run state. Existing
retention, structured/text repair, operation recording and schema confirmation
remain in place. `progress().relationshipComplete` exposes the new phase, including
through `healthProgress` MCP output. Findings use `relationshipIntegrity`; repair
records use `relationshipIntegrityRepair`. Findings store concise issue categories
and observed versions, not canonical payloads. Healthy later observations dismiss
old open findings; repaired records retain their lifecycle status.

The existing protected `healthRepair` tool controls the new repairs too. No new
unprotected mutation tool or route is added. The public synthetic demo Health/MCP
scope remains read-only/preview; applications must explicitly protect apply and
maintenance methods. Authentication alone is not row/tenant authorization.

See [the relational authority/driver contract](../api/Indexing/rel/README.md) for
native primitives, canonical-driver capabilities, clean rebuild requirements and
unrecoverable/ambiguous data-loss cases. Tests use the real memory/DynamoDB/S3
adapters with storage doubles; they are not live cloud confirmation (#433).
