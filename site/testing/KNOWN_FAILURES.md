# Blocking planner selectivity reproduction

Issue #433's new live confirmation intentionally fails this required performance assertion. This is **local native-driver evidence using an offline SDK double**, not a claim about a completed AWS run. Keep the failure visible; do not remove the run-scope predicate, raise query limits, accept page-local ordering, or weaken the expectation to obtain a green suite.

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

The probe uses native identity order (`sortFields: []`), `maxBackendPages: 100`, `maxSortCandidates: 16`, and page size 10. No production query limits are increased. The independently expected IDs are p0,p2,p4; those IDs are returned correctly. However, the native diagnostics observe **565 rows/candidates**, **53 SDK read commands/backend pages**, zero writes and zero DynamoDB Scan commands. The chosen strategy is `membershipFirst` / `candidateIntersection`, buffering 32 candidates. A lack of DynamoDB Scan commands does not mean the root domain was avoided: the Query-based walk still examines unrelated roots.

The controlled before/after probe grows the unrelated root set from 3 to 520. Reads increase **21 → 53**, exceeding the allowed growth of five. The large probe also exceeds its independent 100-row ceiling. The complete local runner therefore reports **61 PASS / 3 FAIL / 0 SKIP**: the row bound, the controlled work-growth bound, and the enclosing required-native-scenarios assertion. Cleanup completes. The standalone native harness has 14 PASS / 1 FAIL and verifies that a foreign ambient post and foreign numeric-zero conflict are preserved during teardown.

Other scenarios establish correct scalar membership, empty/duplicate/Boolean/numeric projections, mapped fields, root-first fallback, recursive relationships and cursor behavior. They do not compensate for this failure. The general core/native/DBX suites remain green, demonstrating why the new cost assertion matters.

Likely investigation boundary: conjunction driver selection in `src/api/Indexing/query/planSetExecution.ts` and the source-first scalar candidate source under `src/api/ORM/TypeInfoORMService/querySets.ts`. This handoff records behavior and measurements; it does not assert a completed root-cause fix. The issue explicitly requires framework defects to be recorded for owner review and prohibits silently expanding the confirmation initiative into another major framework refactor. No planner workaround/refactor is included here. Owner direction is required to assign the framework correction; this PR/scope is not merge-ready while this required assertion fails.

The readable offline sample is [LOCAL_REPORT.md](./LOCAL_REPORT.md). A real cloud confirmation remains pending an owner-approved deployment and the same required assertions must run there unchanged.
