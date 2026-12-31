# ORM index Health

Configure one trusted apply worker for each authoritative persisted TypeInfo model
universe and its index. Use the same canonical drivers, structured and text
backends, tokenizer, relationship coordinator and TypeInfoMap as the application.
Give the worker its own Health state for that index and environment. A read-only
or partial model projection may share application indexes but must never sweep
them with apply permissions.

```ts
const monitor = new TypeInfoORMHealthMonitor({
  orm,
  store,
  repairMode: "apply",
  maxCanonicalItemsPerRun: 25,
  maxIndexDocumentsPerRun: 40,
  maxRepairsPerRun: 8,
  indexPageSize: 20,
});

// Invoke from a trusted scheduler with concurrency limited to one per index.
const result = await monitor.repair();
```

Give the worker canonical read permissions and access to read and write the
index and Health store. Run at a cadence that lets each invocation finish.
Schedule successive passes with the same store to resume the audit. If protected
operator apply is also enabled, serialize it with scheduled apply for that index.
`preview()` writes diagnostic records and advances a separate checkpoint.
`progress("apply")` and `progress("preview")` select a checkpoint. Calling
`progress()` uses the configured mode.

## Covered evidence

Health compares actual derived state with the current TypeInfoMap and canonical
records. It checks typed identity membership even for types with no indexed
application fields. It can repair absent or stale structured and text mirrors
and missing expected exact, membership, range and text postings. It checks
expected postings using bounded point or batched reads and enumerates typed
identity partitions for orphaned memberships. A structured mirror provides
evidence of obsolete structured fields. A text mirror can be removed when its
qualified field belongs to a maintained type and the current map excludes that
text field. Old canonical fields and incompatible stored values require
application-owned correction when needed. Health writes derived state only.

Repairs require strong canonical evidence. Structured cleanup still uses the
observed mirror version, and Health checks canonical evidence again after repair
where the contract supports it. Concurrent writes across independent stores can
race a repair. A subsequent pass rechecks current evidence. A matching sample or
completed cycle does not certify arbitrary detached postings, occupancy cells
or aggregate token frequencies. Health reports unsupported inspection and
ambiguous records where it can identify them. Deleted or unknown type namespaces
are outside the current worker's repair scope.

## Relationship authority

Health inspects authoritative state, directional mirrors, reverse authority
locators, pending publications and tombstones. It can restore derived records
from valid authority, remove demonstrably stale mirrors or locators, and
invalidate an edge with strongly verified missing endpoints. Independent
canonical relationship collections use snapshot-guarded cleanup and repair of
endpoint lookup records. Unscoped or incompatible definitions and ambiguous
missing authority remain diagnostic. Pending intent is never activated by Health.
Normal endpoint deletion independently uses native endpoint-keyed authority
lookup. See the [relationship driver contract](../api/Indexing/rel/README.md).

## Operations and verification

A continuation means more sweep work remains. Review suspicious counts, findings,
failed runs and repair totals even after traversal completes. The repair cap
limits attempts per invocation. A record whose repair fails stays visible while
later records remain eligible for inspection. Follow a repair through the
affected consumer list, filter, text or relationship queries and their cursor
pages using IDs obtained independently from canonical storage. A bounded sample
establishes only the coverage it tested.

Applications own scheduler and MCP authorization. Expose preview and progress
through the native MCP routes as appropriate. `healthRepair` is opt-in and
requires a trusted operator. The demo uses an IAM-only scheduled Lambda and a
public preview route. Its deployment smoke check samples existing Person and Car
records through the canonical driver, validates their identity memberships, and
checks public RPC pagination. See [the demo verification guide](../../site/testing/README.md).
