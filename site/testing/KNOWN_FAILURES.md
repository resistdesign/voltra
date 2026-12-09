# Resolved planner selectivity regression

**Resolved on 2026-12-09 after explicit owner authorization.** The unchanged native assertions now pass: 16 reads and 45 observed rows with the foreign ambient fixture, versus the historical 53 reads / 565 rows. The complete runner passes all 64 normal scenarios, with controlled small/large reads 16 → 16. This is **local native-driver/HTTP-double evidence**, not live AWS confirmation. The historical reproduction below remains as regression context; the commands now pass without removing the run scope, raising limits or weakening expectations.

Reproduce from this checkout:

```sh
NODE_AUTH_TOKEN='' yarn test:live:native:local
# Or exercise the actual client/router and complete runner with intercepted transports:
NODE_AUTH_TOKEN='' yarn tsx scripts/live-e2e/runner-local.ts
```

The manifest has 542 canonical rows, including 520 unrelated CommunityPost roots preceding p0..p5 in identity order. Three owned posts correspond to active catalog codes (p0,p2,p4). Duplicate catalog projections must still yield one copy per post. The root's run scope is required for independence from shared public demo data:

```ts
{
  and: [
    { fieldName: "run", operator: "EQUALS", value: run },
    { inQuery: {
      fieldName: "catalogCode",
      query: {
        typeName: "CommunityCatalog", select: "code",
        criteria: { and: [
          { fieldName: "run", operator: "EQUALS", value: run },
          { fieldName: "active", operator: "EQUALS", value: true }
        ] }
      }
    } }
  ]
}
```

## Historical failure (before the correction)

The probe uses native identity order (`sortFields: []`), `maxBackendPages: 100`, `maxSortCandidates: 16`, and page size 10. No production query limits are increased. The independently expected IDs are p0,p2,p4; those IDs are returned correctly. However, the native diagnostics observe **565 rows/candidates**, **53 SDK read commands/backend pages**, zero writes and zero DynamoDB Scan commands. The chosen strategy is `membershipFirst` / `candidateIntersection`, buffering 32 candidates. A lack of DynamoDB Scan commands does not mean the root domain was avoided: the Query-based walk still examines unrelated roots.

The controlled before/after probe grows the unrelated root set from 3 to 520. Reads increase **21 → 53**, exceeding the allowed growth of five. The large probe also exceeds its independent 100-row ceiling. The complete local runner therefore reports **61 PASS / 3 FAIL / 0 SKIP**: the row bound, the controlled work-growth bound, and the enclosing required-native-scenarios assertion. Cleanup completes. The standalone native harness has 14 PASS / 1 FAIL and verifies that a foreign ambient post and foreign numeric-zero conflict are preserved during teardown.

Other scenarios establish correct scalar membership, empty/duplicate/Boolean/numeric projections, mapped fields, root-first fallback, recursive relationships and cursor behavior. They do not compensate for this failure. The general core/native/DBX suites remain green, demonstrating why the new cost assertion matters.

## Underlying cause and correction

`buildCandidateDomain` ranked a broad exact term ahead of unordered scalar/relationship expansions and only compared sources in the same priority class. Thus the run-scope term won without the semijoin receiving a selectivity probe. A small first expansion page alone is also insufficient evidence: another anchor or upstream page may still contain roots.

The existing generic `CandidateSource` contract now has an optional `probeForSelectivity` hint, supplied by `boundedExpansionSource`. Conjunction selection admits these bounded expansions as challengers to ordinary sources, drains only a bounded prefix until completion/overflow/the probe share, and prefers a proven smaller complete domain. A singleton or cheap text driver still avoids a broad expansion. Probe reads/candidates charge the same request budget; both read work and page iterations are bounded. No query budget was increased.

The selected prefix is replayed only within that request, respecting the next requested batch size and abandoning the prefix for a logical seek. No probe receipt, candidate array, anchor or buffer enters a public cursor. Existing v3 emitted-root positions, canonical verification, driver isolation and ordinary broad-source fallback remain in force. The correction changes three storage-neutral query modules; no driver, persisted format, index infrastructure or authorization framework changes are required.

Regressions cover multi-page expansion completion including empty intermediate pages, bounded prefix replay and underlying-source continuation, selective singleton/text drivers, broad-source fallback, invalid/non-advancing sources and hard budget failures. Native memory/DynamoDB/S3/canonical adapter conformance adds a 1,000-unrelated-root conjunction with foreign scope isolation, compound ordering, overlap/deduplication and fresh-instance/deleted-boundary pagination. The original #433 fixture, 100-row bound, +5 read-growth bound and all query limits are unchanged.

The readable corrected offline sample is [LOCAL_REPORT.md](./LOCAL_REPORT.md). The active plan records actual engineering checks. Real cloud confirmation and workflow-capable owner delivery remain pending; the framework defect is no longer an acceptance blocker.
