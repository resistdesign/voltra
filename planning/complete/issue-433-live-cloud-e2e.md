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

## Planner and delivery corrections

The owner-authorized generic planner correction (3807dd22e) admits bounded lazy expansions as conjunction selectivity challengers to a broad exact scope. Terminal completion establishes small domains; shared candidate/read/page budgets bound probing and request-local prefix replay. Selective singleton/text sources remain preferred when appropriate. No execution state enters public v3 cursors, and no production query limits, storage contracts or infrastructure changed. Five generic regressions and native cross-adapter conformance preserve the original reproduction and corrected 16→16 read growth. Historical discovery is recorded in site/testing/KNOWN_FAILURES.md.

Scoped GitHub App delivery initially failed because the host token request omitted the App's existing workflows-write grant. The owner-authorized host-only profile correction, repository-scoped refresh and 14 auth regressions resolved delivery without changing the allowlist or using human credentials. No private credential/config material is in the repository. Existing PR #437 was preserved; no formal review, merge or deployment was performed by the agent.

## PR #437 changes-requested review 6265826363 — 2026-12-09

The previous local-completion statement is superseded by this review. Preserve all 64 scenarios, 542 seed rows, 66 edges, production budgets and architectural boundaries. Deployment remains an owner-controlled operational action.

- [x] R1. Complete deterministic mutation inventory, pre-mutation exact reservations, owned/absent/conflict handling, trusted denied-type cleanup, alternate mapping/fault recovery, guarded canonical deletion and focused derived verification. Add accepted-negative, committed-error, interrupted/retried cleanup and foreign-zero regressions.
- [x] R2. Time/work-aware phase batches, realistic isolated teardown reserve, ambiguous-work accounting, incremental observations/recovery positions, per-phase timing/capacity and documented AWS estimates. Add injected-clock/slow/failed-transport tests.
- [x] R3. Rehearse normal and failure paths, run relevant core/native/DBX/types/package/consumer/demo/IaC checks, refresh reports/docs and update this existing draft PR. Real cloud calibration remains pending owner-approved deployment.


### Review implementation evidence

R1 now inventories 542 seeded + two absent negative canonical targets, 68 possible relationship destinations, fixed mapping/value variants, exact reservations, one file and bounded Health evidence. Strong absence precedes conditional reservations in the existing Health table. Ordinary delete remains the authorized lifecycle; a conditional snapshot driver protects canonical replacement. Denied-type recovery is private and uses guarded native canonical deletion plus existing maintenance. Alternate mappings and interrupted derived writes are reconciled by exact known keys; authority/document versions and shared cells are retained. Namespace alone never permits deletion. Foreign or unreserved evidence is preserved and reported.

Targeted native SDK-double tests exercise interrupted seed at a time-aware boundary, lost canonical/locator and mapped state without finally, a dangling exact posting after metadata deletion, conditional snapshot replacement refusal, foreign denied/Health artifacts, and pre-existing numeric/string-zero conflicts with unchanged derived state. Targeted runner/router modes accept invalid and denied creates into actual canonical/index storage, lose a response after a committed update, lose later diagnostic/cleanup responses, simulate successful slow work and exhausted test/cleanup deadlines, and return an unidentifiable create identity. Original failures remain nonzero; unknown targets prevent cleanup certification. Earlier diagnostic results survive later transport failure. Explicit original-revision recovery visits reservations/inventory rather than success memory.

R2 keeps 60,000 private commands total and production budgets unchanged, with 30,000 / 350 invocations reserved for cleanup. Suite duration is 45 minutes including 20-minute cleanup; workflow ceiling is 55 minutes. Batches are at most 20 seed rows / eight edges / 12 cleanup rows, return exact progress at soft 18 seconds / 1,600 commands, and retain existing 2,000/12,000 invocation command ceilings and 30-second Lambda timeout. No dependency, service, resource, cloud memory or production timeout was added or enlarged; no required fixture cardinality or meaningful assertion was reduced. Private capacity requests/aggregation, failures/retries/unknown allowance, per-phase duration/invocations, consumer requests, progress and cost arithmetic are reported without inventing billed duration. README links official 2026-12-09 pricing and explains the provisional $0.02–$0.10 envelope, public-runner policy, retention and cross-store concurrency/recovery limitations.

R3 verification completed locally: core 1,077 + native 58, DBX six; source and runner TypeScript; package/declarations/exports/consumer; generated TypeInfo/API/app/IaC all pass. Resource comparison again preserves 27 old resources + exactly seven approved canonical tables. The full local suite passes after the additional denied-evidence assertion; the scoped push and existing PR update are recorded below. Required real AWS deployment/calibration remains in the post-deployment handoff; implementation verification is complete.


### Final review verification — 2026-12-09

- `yarn test`: **1,077 core + 58 native pass**, zero failures/errors; `yarn test:dbx:med`: **six pass**.
- `yarn test:live:local`: **41 memory + 15 native + 65 normal runner/router scenarios pass**, all eight additional runner safety/latency/failure modes and the targeted native safety harness pass. Full final command exits zero in **176 seconds**. Expected injected failures retain nonzero inner runs; no assertion is retried to obtain a pass. Original scalar limits remain unchanged; controlled small/large reads remain **16→16**.
- Final normal rehearsal: **542 seed rows / 66 edges / 544 possible canonical destinations; 146 HTTP / 106 private invocations; 36,622 support SDK commands (25,005 reads, 11,617 writes, zero scans)**. Preparation 28 invocations, edges nine, diagnostics 16, create-absence six, negative evidence one, cleanup **46**. Cleanup measures **20,590 commands**; all reservations/scoped Health/file artifacts and known owned postings are removed. Empty structured and relationship version evidence and shared cells remain intentionally. The final example is an actual offline rehearsal, with **65 PASS / 0 FAIL / 0 SKIP**, not cloud evidence.
- Native safety explicitly verifies real synthetic canonical/derived writes, committed response loss, partial seed/mapping/locator/canonical/index states, snapshot CAS refusal, exact foreign denied/Health/numeric/string-zero preservation, original-revision recovery/retry, time-aware returned progress, and capacity aggregation/attempt failures. A separate raw snapshot asserts zero structured term/range/full-text posting/membership/position rows and zero active/pending relationship evidence after the normal run; it does not trust a cleanup boolean.
- Retained offline storage proxy: **544 structured version rows / 145,053 JSON bytes; 270 relationship version rows / 155,744 bytes; 18 occupancy rows / 5,446 bytes; 28 ordinary Health rows / 11,578 bytes**. Total **317,821 serialized bytes**, about 310 KiB. Thirty such snapshots at the documented $0.25/GB-month rate illustrate **$0.0022/month**, before overhead/retention/reuse; not AWS measurement. README records pricing, command/capacity distinction, $0.02–$0.10 provisional per-run envelope and unsupported/unknown paths. LOCAL_REPORT.md is about 22 KB.
- Source/runner TypeScript, package build/declarations, exports, consumer smoke, generated TypeInfo/API/app/IaC all pass. Resource comparison preserves **27 old + exactly seven approved canonical tables**. Generated TypeInfo, production planner, IaC and release workflow are unchanged by this review correction. Workflow YAML parses and `git diff --check` passes. The only workflow correction is confirmation-job duration (18→55 minutes); no deployment behavior or release gate was added.


## Post-deployment operational handoff — required, not yet run

The owner performs review and merge. The existing site workflow then deploys the merged revision and runs one standard confirmation after both API and app deployments under the existing concurrency group. Review that run's actual scenario/cleanup results, returned capacity, phase durations and cost assumptions; preserve its report and exact recovery manifest. Failure requires investigation and, when needed, the documented exact original-revision cleanup. Manual confirmation-only execution uses the same explicitly deployed revision and performs no redeployment.

The authoritative execution/recovery instructions and pending-live status remain in site/testing/README.md. LOCAL_REPORT.md is explicitly offline evidence. No additional active implementation plan or pre-merge deployment gate is created for this operational handoff.


## Owner-requested documentation follow-up — driver testing one-offs

- [x] Clearly label DemoDataItemDriver and MeasuredDemoDriver as Voltra-specific testing one-offs, explicitly not recommended driver usage; add the same warning to the testing README.
- [x] Verify comments/docs only, record the result, and return this plan to complete under the owner's existing plan-closure direction.

Verification: both class JSDoc blocks and the README prominently state testing-only one-offs and explicitly reject this subclass/protected-client pattern as recommended driver usage. Source comparison excluding JSDoc and empty lines confirms executable TypeScript is unchanged; documentation links and whitespace checks pass. No behavior or test expectations changed.


## Owner-requested identifier typing follow-up

- [x] Widen only generateUniqueIdentifier's return type to string | number.
- [x] Check source and runner TypeScript, then retain this plan as complete under the owner's existing closure direction.

Verification: `yarn tsc --noEmit -p tsconfig.json` and `yarn test:live:types` both pass. The only source change is the callback return union; runtime behavior is unchanged.
