# Issue #433 — Live cloud E2E confirmation implementation

Source: https://github.com/resistdesign/voltra/issues/433
Start: 2026-12-08 from main aa229585b. Branch: feat/433-live-cloud-e2e.
Completed: 2026-12-09. Delivery: https://github.com/resistdesign/voltra/pull/437, implementation/review corrections through b09e328f8.

## Completion and acceptance boundary

The implementation, local verification, planner correction and requested review corrections are complete. Following the owner's clarification that an open plan prevents merging, this implementation plan is closed and archived. The previous row requiring a real deployed report before closing the implementation plan created a circular dependency: the normal workflow deploys a push to main, then confirms after both API and app deployments. A separate pre-merge deployment is technically possible through an explicitly approved manual deployment, but is not required or authorized by this plan closure.

**Real cloud confirmation has not been performed.** It remains required operational acceptance after the normal owner-approved merge/deployment, documented in site/testing/README.md and PR #437. Closing the implementation plan does not mark that run passed, waive its assertions, close issue #433's live acceptance, authorize deployment/merge, or certify AWS behavior from local/CI checks. Human review and merge remain owner decisions.

## Goal

Implement one focused suite covering shipped #428–#431 through generated persisted TypeInfo, existing canonical/IaC/driver infrastructure, independent expectations, exact bounded fixture lifecycle, readable work/cost reports and the normal post-deployment/manual execution path. Preserve storage isolation, stateless position-only cursors, application-owned authorization, typed canonical relationships and bounded lifecycle/Health behavior. No DAC, cursor/result buffers across requests, new indexing infrastructure, release gates or shared-data rebuild.

## Completed checklist

- [x] 1. Inspect shipped contracts, completed initiative/#430/#431 records, query guide, demo routes, provisioning, diagnostics and workflows; define coverage, isolation and budgets.
- [x] 2. Add generated community/member/post/comment/catalog/restricted collections and numeric index-free receipts; preserve Person/Car, persisted scope and existing resources.
- [x] 3. Implement exact conditional fixtures, IAM-only support, bounded client/revision readiness, grouped reports, recovery manifests, independent cleanup and explicit failures.
- [x] 4. Implement schema/CRUD/field/text/Boolean/set/scalar/pagination/relationship/restriction/MCP/S3 scenarios with independent exact results, typed zero/self endpoints, strict scalars and live position behavior.
- [x] 5. Implement native selectivity/controlled growth/Health preview+apply/identity/text/structured/mirror/locator/orphan/schema/CAS scenarios through existing services/drivers. Correct the discovered selectivity defect under explicit owner authorization; all unchanged assertions pass locally.
- [x] 6. Integrate post-deploy/manual workflow, API/app revision markers, local PR checks, job summary/artifacts, coverage/cost/limits/recovery docs. release-npm.yml unchanged.
- [x] 7. Verify implementation and reconcile acceptance: core/native/DBX/types/build/export/consumer/app/API/IaC plus unchanged local confirmation checks pass. This is engineering verification, not live confirmation.
- [x] 8. Deliver the implementation and review corrections in PR #437, record verified local evidence, and document the required first post-deployment confirmation and recovery handoff. Scoped delivery succeeded; no cloud result is claimed.

## Historical planner selectivity regression

The suite exposed a selectivity defect in a run-scoped scalar semijoin. The owner-authorized correction landed in `3807dd22e` on 2026-12-09.

### Reproduction

Use the local native harness or the full client and router rehearsal. Both commands exercise the original regression assertions against the corrected planner.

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

### Observed failure before the correction

The probe uses native identity order (`sortFields: []`), `maxBackendPages: 100`, `maxSortCandidates: 16`, and page size 10. No production query limits are increased. The independently expected IDs are p0,p2,p4; those IDs are returned correctly. However, the native diagnostics observe **565 rows/candidates**, **53 SDK read commands/backend pages**, zero writes and zero DynamoDB Scan commands. The chosen strategy is `membershipFirst` / `candidateIntersection`, buffering 32 candidates. A lack of DynamoDB Scan commands does not mean the root domain was avoided: the Query-based walk still examines unrelated roots.

The controlled before/after probe grows the unrelated root set from 3 to 520. Reads increase **21 → 53**, exceeding the allowed growth of five. The large probe also exceeds its independent 100-row ceiling. The complete local runner therefore reports **61 PASS / 3 FAIL / 0 SKIP**: the row bound, the controlled work-growth bound, and the enclosing required-native-scenarios assertion. Cleanup completes. The standalone native harness has 14 PASS / 1 FAIL and verifies that a foreign ambient post and foreign numeric-zero conflict are preserved during teardown.

The general core, native and DBX suites passed during the failure. The targeted probe caught excess work even though the query returned the correct IDs.

### Root cause and correction

`buildCandidateDomain` ranked a broad exact term ahead of unordered scalar/relationship expansions and only compared sources in the same priority class. Thus the run-scope term won without the semijoin receiving a selectivity probe. A small first expansion page alone is also insufficient evidence: another anchor or upstream page may still contain roots.

The existing generic `CandidateSource` contract now has an optional `probeForSelectivity` hint, supplied by `boundedExpansionSource`. Conjunction selection admits these bounded expansions as challengers to ordinary sources, drains only a bounded prefix until completion/overflow/the probe share, and prefers a proven smaller complete domain. A singleton or cheap text driver still avoids a broad expansion. Probe reads/candidates charge the same request budget; both read work and page iterations are bounded. No query budget was increased.

The selected prefix is replayed only within that request, respecting the next requested batch size and abandoning the prefix for a logical seek. No probe receipt, candidate array, anchor or buffer enters a public cursor. Existing v3 emitted-root positions, canonical verification, driver isolation and ordinary broad-source fallback remain in force. The correction changes three storage-neutral query modules; no driver, persisted format, index infrastructure or authorization framework changes are required.

Regressions cover multi-page expansion completion including empty intermediate pages, bounded prefix replay and underlying-source continuation, selective singleton/text drivers, broad-source fallback, invalid/non-advancing sources and hard budget failures. Native memory/DynamoDB/S3/canonical adapter conformance adds a 1,000-unrelated-root conjunction with foreign scope isolation, compound ordering, overlap/deduplication and fresh-instance/deleted-boundary pagination. The original #433 fixture, 100-row bound, +5 read-growth bound and all query limits are unchanged.

### Verified result

After the correction, the native rehearsal with a foreign ambient post observed **45 rows and 16 reads**, down from **565 rows and 53 reads**. Growing from three to 520 unrelated roots leaves reads at **16 → 16**. The latest full offline rehearsal passes **65 scenarios**, including the original 64 and the later negative-target absence check. See [Final review verification](#final-review-verification--2026-12-09) for the recorded results.

## GitHub App delivery correction

Scoped GitHub App delivery initially failed because the host token request omitted the App's existing workflows-write grant. The owner-authorized host-only profile correction, repository-scoped refresh and 14 auth regressions resolved delivery without changing the allowlist or using human credentials. No private credential/config material is in the repository. Existing PR #437 was preserved; no formal review, merge or deployment was performed by the agent.

## PR #437 changes-requested review 6265826363 — 2026-12-09

The review called for preserving all 64 original scenarios, 542 seed rows, 66 edges, production budgets and architectural boundaries.

- [x] R1. Complete deterministic mutation inventory, pre-mutation exact reservations, owned/absent/conflict handling, trusted denied-type cleanup, alternate mapping/fault recovery, guarded canonical deletion and focused derived verification. Add accepted-negative, committed-error, interrupted/retried cleanup and foreign-zero regressions.
- [x] R2. Time/work-aware phase batches, realistic isolated teardown reserve, ambiguous-work accounting, incremental observations/recovery positions, per-phase timing/capacity and documented AWS estimates. Add injected-clock/slow/failed-transport tests.
- [x] R3. Rehearse normal and failure paths, run relevant core/native/DBX/types/package/consumer/demo/IaC checks, refresh reports/docs and update PR #437.


### Review implementation evidence

R1 now inventories 542 seeded + two absent negative canonical targets, 68 possible relationship destinations, fixed mapping/value variants, exact reservations, one file and bounded Health evidence. Strong absence precedes conditional reservations in the existing Health table. Ordinary delete remains the authorized lifecycle; a conditional snapshot driver protects canonical replacement. Denied-type recovery is private and uses guarded native canonical deletion plus existing maintenance. Alternate mappings and interrupted derived writes are reconciled by exact known keys; authority/document versions and shared cells are retained. Namespace alone never permits deletion. Foreign or unreserved evidence is preserved and reported.

Targeted native SDK-double tests exercise interrupted seed at a time-aware boundary, lost canonical/locator and mapped state without finally, a dangling exact posting after metadata deletion, conditional snapshot replacement refusal, foreign denied/Health artifacts, and pre-existing numeric/string-zero conflicts with unchanged derived state. Targeted runner/router modes accept invalid and denied creates into actual canonical/index storage, lose a response after a committed update, lose later diagnostic/cleanup responses, simulate successful slow work and exhausted test/cleanup deadlines, and return an unidentifiable create identity. Original failures remain nonzero; unknown targets prevent cleanup certification. Earlier diagnostic results survive later transport failure. Explicit original-revision recovery visits reservations/inventory rather than success memory.

R2 keeps 60,000 private commands total and production budgets unchanged, with 30,000 / 350 invocations reserved for cleanup. Suite duration is 45 minutes including 20-minute cleanup; workflow ceiling is 55 minutes. Batches are at most 20 seed rows / eight edges / 12 cleanup rows, return exact progress at soft 18 seconds / 1,600 commands, and retain existing 2,000/12,000 invocation command ceilings and 30-second Lambda timeout. No dependency, service, resource, cloud memory or production timeout was added or enlarged; no required fixture cardinality or meaningful assertion was reduced. Private capacity requests/aggregation, failures/retries/unknown allowance, per-phase duration/invocations, consumer requests, progress and cost arithmetic are reported without inventing billed duration. README links official 2026-12-09 pricing and explains the provisional $0.02–$0.10 envelope, public-runner policy, retention and cross-store concurrency/recovery limitations.

R3 verification completed locally: core 1,077 + native 58, DBX six; source and runner TypeScript; package/declarations/exports/consumer; generated TypeInfo/API/app/IaC all pass. Resource comparison again preserves 27 old resources + exactly seven approved canonical tables. The full local suite passes after the additional denied-evidence assertion. The corrections were pushed to PR #437.


### Final review verification — 2026-12-09

- `yarn test`: **1,077 core + 58 native pass**, zero failures/errors; `yarn test:dbx:med`: **six pass**.
- `yarn test:live:local`: **41 memory + 15 native + 65 normal runner/router scenarios pass**, all eight additional runner safety/latency/failure modes and the targeted native safety harness pass. Full final command exits zero in **176 seconds**. Expected injected failures retain nonzero inner runs; no assertion is retried to obtain a pass. Original scalar limits remain unchanged; controlled small/large reads remain **16→16**.
- Final normal rehearsal: **542 seed rows / 66 edges / 544 possible canonical destinations; 146 HTTP / 106 private invocations; 36,622 support SDK commands (25,005 reads, 11,617 writes, zero scans)**. Preparation 28 invocations, edges nine, diagnostics 16, create-absence six, negative evidence one, cleanup **46**. Cleanup measures **20,590 commands**; all reservations/scoped Health/file artifacts and known owned postings are removed. Empty structured and relationship version evidence and shared cells remain intentionally. The final example is an actual offline rehearsal, with **65 PASS / 0 FAIL / 0 SKIP**, not cloud evidence.
- Native safety explicitly verifies real synthetic canonical/derived writes, committed response loss, partial seed/mapping/locator/canonical/index states, snapshot CAS refusal, exact foreign denied/Health/numeric/string-zero preservation, original-revision recovery/retry, time-aware returned progress, and capacity aggregation/attempt failures. A separate raw snapshot asserts zero structured term/range/full-text posting/membership/position rows and zero active/pending relationship evidence after the normal run; it does not trust a cleanup boolean.
- Retained offline storage proxy: **544 structured version rows / 145,053 JSON bytes; 270 relationship version rows / 155,744 bytes; 18 occupancy rows / 5,446 bytes; 28 ordinary Health rows / 11,578 bytes**. Total **317,821 serialized bytes**, about 310 KiB. Thirty such snapshots at the documented $0.25/GB-month rate illustrate **$0.0022/month**, before overhead/retention/reuse; not AWS measurement. README records pricing, command/capacity distinction, $0.02–$0.10 provisional per-run envelope and unsupported/unknown paths.
- Source/runner TypeScript, package build/declarations, exports, consumer smoke, generated TypeInfo/API/app/IaC all pass. Resource comparison preserves **27 old + exactly seven approved canonical tables**. Generated TypeInfo, production planner, IaC and release workflow are unchanged by this review correction. Workflow YAML parses and `git diff --check` passes. The only workflow correction is confirmation-job duration (18→55 minutes); no deployment behavior or release gate was added.


## Post-deployment operational handoff — required, not yet run

The owner performs review and merge. The existing site workflow then deploys the merged revision and runs one standard confirmation after both API and app deployments under the existing concurrency group. Review that run's actual scenario/cleanup results, returned capacity, phase durations and cost assumptions; preserve its report and exact recovery manifest. Failure requires investigation and, when needed, the documented exact original-revision cleanup. Manual confirmation-only execution uses the same explicitly deployed revision and performs no redeployment.

The authoritative execution/recovery instructions and pending-live status remain in site/testing/README.md. The Tests workflow publishes offline rehearsal output as the `voltra-offline-confirmation` artifact. No additional active implementation plan or pre-merge deployment gate is created for this operational handoff.


## Owner-requested documentation follow-up — driver testing one-offs

- [x] Clearly label DemoDataItemDriver and MeasuredDemoDriver as Voltra-specific testing one-offs, explicitly not recommended driver usage; add the same warning to the testing README.
- [x] Verify comments/docs only, record the result, and return this plan to complete under the owner's existing plan-closure direction.

Verification: both class JSDoc blocks and the README prominently state testing-only one-offs and explicitly reject this subclass/protected-client pattern as recommended driver usage. Source comparison excluding JSDoc and empty lines confirms executable TypeScript is unchanged; documentation links and whitespace checks pass. No behavior or test expectations changed.


## Owner-requested identifier typing follow-up

- [x] Widen only generateUniqueIdentifier's return type to string | number.
- [x] Check source and runner TypeScript, then retain this plan as complete under the owner's existing closure direction.

Verification: `yarn tsc --noEmit -p tsconfig.json` and `yarn test:live:types` both pass. The only source change is the callback return union; runtime behavior is unchanged.

## Generated offline reports

The archived verification summary preserves the review evidence. The Tests workflow
writes a fresh report to the runner's temporary directory and publishes it as the
`voltra-offline-confirmation` artifact with seven-day retention. A local run using the
same report export setting produced all 65 passing scenarios and the retained storage
summary.
