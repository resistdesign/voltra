# Issue #433 — Live cloud E2E confirmation

Source: https://github.com/resistdesign/voltra/issues/433
Start: 2026-12-08 from main aa229585b. Branch: feat/433-live-cloud-e2e.
Current status (2026-12-09): **PR #437 review corrections implemented and locally verified; real cloud confirmation pending**. The planner and token-scope corrections remain intact. Review 6265826363 is addressed by the inventory/guarded cleanup, execution/capacity/cost and adversarial verification work below. No deployment, live mutation, release, formal review or merge has occurred. Keep this plan active through real cloud acceptance and owner acceptance/archival.

## Goal and acceptance

One focused suite covers shipped #428–#431 through generated persisted TypeInfo, existing canonical/IaC/driver infrastructure, independent expectations, isolated bounded fixtures, readable reports and post-deployment execution. Preserve storage isolation, stateless position-only cursors, application-owned authorization, typed canonical relationships and bounded lifecycle/Health behavior. No DAC, cursor/result buffers across requests, cursor secrets, new indexing infrastructure, release gates or shared-data rebuild. Local evidence is never cloud evidence.

## Ordered checklist

- [x] 1. Inspect shipped contracts, completed initiative/#430/#431 records, query guide, demo routes, provisioning, diagnostics and workflows; define coverage, isolation and budgets.
- [x] 2. Add generated community/member/post/comment/catalog/restricted collections and numeric index-free receipts; preserve Person/Car, persisted scope and existing resources.
- [x] 3. Implement exact conditional fixtures, IAM-only support, bounded client/revision readiness, grouped reports, recovery manifests, independent cleanup and explicit failures.
- [x] 4. Implement schema/CRUD/field/text/Boolean/set/scalar/pagination/relationship/restriction/MCP/S3 scenarios with independent exact results, typed zero/self endpoints, strict scalars and live position behavior.
- [x] 5. Implement native selectivity/controlled growth/Health preview+apply/identity/text/structured/mirror/locator/orphan/schema/CAS scenarios through existing services/drivers. Correct the discovered selectivity defect under explicit owner authorization; all unchanged assertions pass locally.
- [x] 6. Integrate post-deploy/manual workflow, API/app revision markers, local PR checks, job summary/artifacts, coverage/cost/limits/recovery docs. release-npm.yml unchanged.
- [x] 7. Verify implementation and reconcile acceptance: core/native/DBX/types/build/export/consumer/app/API/IaC plus unchanged local confirmation checks pass. This is engineering verification, not live confirmation.
- [~] 8. Deliver one focused PR and real cloud report through normal owner-approved paths. The scoped token now correctly requests the App’s existing workflow-write grant and the push succeeds. Draft PR and authorized real cloud acceptance are recorded below. Never bypass credentials or strip required workflow changes.

## Owner-authorized planner correction — 2026-12-09

The owner explicitly authorized fixing the underlying defect in this branch without weakening tests, increasing budgets or adding infrastructure; consult before a substantial architectural change. The correction fits the existing CandidateSource/set planner and needs no new architecture.

- [x] Diagnose/correct generic source selection: broad exact scopes previously excluded unordered lazy expansions from competing selectivity probes.
- [x] Preserve shared-budget bounded probes, prefix replay/seek semantics, selective ordinary drivers and storage-neutral execution. Add adversarial and native regressions.
- [x] Run unchanged confirmation plus core/native/DBX/types/package/export/consumer/API/app/IaC checks; refresh the actual offline report and reconcile the historical failure record.
- [x] Commit the correction and complete the owner handoff, recording the scoped delivery result. External workflow permission and authorized real deployment remain blockers; never claim live confirmation or archive prematurely.

The generic bounded expansion source advertises an optional selectivity-probe hint. Conjunction planning admits it as a challenger to ordinary sources, requires terminal completion to establish a small domain, and bounds probes by existing candidate/read/page limits. The already charged prefix is replayed only within the request, respecting requested batch sizes and logical seeks. A singleton/cheap text source still avoids broad expansion. No source receipt, candidate list, anchor or execution state enters public v3 cursors. No query limits, storage driver contracts, persisted formats, permissions or infrastructure were changed by the correction.

## Current verification results

All Yarn checks used `NODE_AUTH_TOKEN=''` solely for existing config expansion; no credentials were read or persisted.

- `yarn test`: **1,077 core + 58 native pass** (includes five new generic probe regressions and one native conjunction regression across memory/DynamoDB/S3/canonical adapters).
- `yarn test:dbx:med`: **6 pass**.
- Focused planner + cross-type review JSON specs: **15 pass**. Cover sparse/multi-page/empty probes, replay sizing and continuation, selective singleton/text drivers, broad fallback, non-advancement/oversized pages/hard budget errors, 1,000 unrelated scoped roots, foreign isolation, compound order, overlap/deduplication and fresh/deleted-boundary positions.
- `yarn test:live:local`: **41 memory**, **15 native SDK-double**, **64 full client/router normal-run scenarios pass**. The deliberate transport-failure run retains its expected single FAIL/nonzero result and proves complete finally cleanup; its enclosing failure-path harness passes. Required scenarios were not skipped, weakened or retried to obtain success.
- The original native cost assertion remains **100 rows/reads**, with the original fixture and bounds unchanged. Native rehearsal with a foreign ambient row observes **45 rows / 16 reads**, versus historical 565 / 53. The full runner observes **44 rows / 16 reads**; controlled growth from 3 to 520 unrelated roots stays **16 → 16 reads** (allowed growth +5). Zero scans/writes during the query. The correct p0,p2,p4 result remains unchanged.
- `yarn tsc --noEmit -p tsconfig.json`, `yarn test:live:types`, `yarn build` (package/declarations), `yarn test:exports`, `yarn test:consumer`, `yarn site:build:demo-types`, `yarn site:build:api`, `yarn site:build:app` (Astro/TypeDoc), `yarn site:build:iac` pass. Regenerated TypeInfo matches the committed schema.
- Generated IaC comparison preserves **all 27 existing resources** and adds exactly seven approved PAY_PER_REQUEST canonical tables, one numeric receipt primary; no new index/GSI/bucket/queue/service/scheduler. Correction adds no resource changes. API function changes relative to main are only collection environment refs; timeout, memory and IAM resources unchanged. The main baseline comparison uses scripts/live-e2e/check-iac.mjs.
- Workflow YAML parses; whitespace and release-workflow preservation checks pass. Startup without full deployed SHA/function fails visibly before mutations.
- Exact fixture scope: **542 rows / 66 edges**, original limits unchanged. The corrected sample records 145 HTTP / 305 private invocations, 30,963 support SDK commands and ~17 seconds **with doubles**, complete cleanup. This is not measured AWS timing, capacity, cost or billing. Existing 20,000-command / three-minute cleanup reserve stays within 60,000 support commands / 12-minute total bounds; production query budgets are untouched.

## Historical discovery and delivery context

Before owner-authorized correction, the native rehearsal had 14 PASS/1 FAIL and full runner 61 PASS/3 FAIL: correct IDs but 565 examined rows and read growth 21→53. The prior failed evidence was recorded for owner review rather than weakening isolation or limits. site/testing/KNOWN_FAILURES.md now records the resolved cause and regression history; LOCAL_REPORT.md is the corrected actual offline sample.

The suite also found narrowly corrected diagnostic propagation bugs: scalar validation reasons were discarded, denied field operation reasons were lost, and the demo filter hid typed cursor/order codes. Nearby JSON specs cover them; they do not change permissions or query strategies.

Initial implementation commits: 7dacee7e7 (suite) and f95ff84dc (handoff), authored by resistdesign-agents[bot]. No #433 PR was found in either delivery audit. The original scoped push was rejected:

> refusing to allow a GitHub App to create or update workflow `.github/workflows/site-iac.yml` without `workflows` permission

No alternate credentials or workflow-stripping workaround was used. Current correction delivery is recorded after the final scoped attempt below.

## External acceptance requirements

- **PR delivery:** the whole focused branch includes required workflow changes. The previous rejection was a narrowed token request, not a missing App/installation grant; the owner-authorized host-profile correction resolves it. Use only the scoped App. Formal review, merge, auto-merge, protections/admin changes and human-credential fallback remain outside agent authority.
- **Authorized cloud confirmation:** after owner-approved deployment of this exact revision (API and app), the site workflow confirms it once after both deploy jobs. Manual equivalent: `VOLTRA_REVISION=<full-deployed-sha> VOLTRA_API_FUNCTION=<deployed-demo-function> AWS_REGION=us-east-1 yarn test:live`. Confirmation-only dispatch of site-iac.yml uses the same deployed SHA without redeployment. Both revision markers must match. Actual cloud duration/work/cost calibration and readable cloud report remain outstanding; do not run privileged fixture/fault actions without authorization.
- **Owner acceptance/archive:** leave this plan active until assigned requirements are met and the owner agrees. No merge readiness or actual AWS behavior is claimed from offline checks.

Handoff artifacts: site/testing/README.md (coverage, commands, bounds, auth/ownership, costs/limits/recovery), LOCAL_REPORT.md (actual corrected offline evidence), KNOWN_FAILURES.md (resolved regression history), and src/api/ORM/CROSS_TYPE_QUERIES.md (planner behavior and preserved contracts).


## Correction delivery result — 2026-12-09

Correction commit: **3807dd22e**, `fix: probe bounded semijoins within scoped conjunctions`, authored through the resistdesign-agents[bot] scoped wrapper. All local engineering checklist requirements are complete, with the historical blocker resolved and the unchanged confirmation assertions passing. A final scoped push was attempted once after the correction and was rejected again:

> refusing to allow a GitHub App to create or update workflow `.github/workflows/site-iac.yml` without `workflows` permission

No remote branch/PR was created. No alternate credentials, workflow-stripping workaround, permission changes, deployment or live fixture/fault operation was used. The full focused branch remains committed locally. The prepared current PR description is `/tmp/voltra-433-pr-body.md`; the repo handoff/report/history artifacts are durable in this branch. Outstanding row 8 is external delivery and real cloud acceptance, not an unimplemented planner fix. Keep this active plan and do not claim merge readiness or live verification.



## Owner-authorized token-scope correction — 2026-12-09

The owner confirms App registration and installation already grant Workflows read/write and explicitly authorizes inspecting/correcting installation-token scope, refreshing the token and retrying the push. Inspection finds the host Voltra project profile omits `workflows`; the generator copies that permission map, while the Git helper correctly requests a single allowlisted repository and clears other helpers. Do not change registration/installation grants, the repository allowlist, human credentials or review/merge boundaries.

- [x] Add the missing host-profile `workflows: write`, preserve private file modes and repository scoping, and add/test explicit cache refresh plus scoped helper regressions.
- [x] Mint/verify a fresh Voltra-only installation token without printing credential material; retry the scoped push.
- [x] Reconcile delivery status and create the one focused PR if the push succeeds; keep real deployment/confirmation pending owner authorization.

Host integration changes belong under `/home/rose/.local/lib/github-app-contributor/` and its private host config, never in repository credential files. Record only non-secret permission/repository metadata and actual check outcomes here.

### Actual token-scope result

The host project profile omitted `workflows`; token generation correctly copied that narrower map. Added only `workflows: write` to the Voltra profile, preserving all configured repository lists and other permissions. The broker now supports explicit `force_refresh=True` without bypassing cache file-mode validation. All **14 host-auth unit tests pass**, including workflow scope/cache invalidation, credential-helper reuse, single-repository requests, forced renewal, insecure cache refusal and existing no-human-fallback/merge-review guards.

GitHub’s fresh token response confirmed `workflows: write` and exactly `resistdesign/voltra`; the private credential helper was checked in memory to use that refreshed token. Config/cache remain private; no key/token material was printed or copied into this repository. App registration/installation grants were not changed. The scoped push succeeded and created remote branch `feat/433-live-cloud-e2e`.

Host-only changed files: `github_app_auth.py`, `test_auth.py` and private `config.json` under the established integration locations. Their credential/config contents are intentionally not repository artifacts. The prepared PR description has been reconciled with the successful push; real deployment/live verification remain pending normal owner approval.

### Focused PR delivery

Draft PR **https://github.com/resistdesign/voltra/pull/437** is created on the existing `feat/433-live-cloud-e2e` branch, authored by resistdesign-agents[bot], against main. No human PR was replaced or duplicated. The PR records the complete local engineering evidence, resolved planner defect, successful token-scope correction and outstanding authorized cloud confirmation. No formal review, merge, auto-merge, protection change or deployment was performed. All token-scope correction checklist items are complete; overall row 8 remains partial solely for real cloud acceptance and subsequent owner acceptance/archive.

Next: owner review of draft PR #437, followed by normal owner-approved deployment and the documented real cloud confirmation.

## PR #437 changes-requested review 6265826363 — 2026-12-09

The previous local-completion statement is superseded by this review. Preserve all 64 scenarios, 542 seed rows, 66 edges, production budgets and architectural boundaries. No deployment is authorized by this implementation request.

- [x] R1. Complete deterministic mutation inventory, pre-mutation exact reservations, owned/absent/conflict handling, trusted denied-type cleanup, alternate mapping/fault recovery, guarded canonical deletion and focused derived verification. Add accepted-negative, committed-error, interrupted/retried cleanup and foreign-zero regressions.
- [x] R2. Time/work-aware phase batches, realistic isolated teardown reserve, ambiguous-work accounting, incremental observations/recovery positions, per-phase timing/capacity and documented AWS estimates. Add injected-clock/slow/failed-transport tests.
- [x] R3. Rehearse normal and failure paths, run relevant core/native/DBX/types/package/consumer/demo/IaC checks, refresh reports/docs and update this existing draft PR. Real cloud calibration remains pending owner-approved deployment.


### Review implementation evidence

R1 now inventories 542 seeded + two absent negative canonical targets, 68 possible relationship destinations, fixed mapping/value variants, exact reservations, one file and bounded Health evidence. Strong absence precedes conditional reservations in the existing Health table. Ordinary delete remains the authorized lifecycle; a conditional snapshot driver protects canonical replacement. Denied-type recovery is private and uses guarded native canonical deletion plus existing maintenance. Alternate mappings and interrupted derived writes are reconciled by exact known keys; authority/document versions and shared cells are retained. Namespace alone never permits deletion. Foreign or unreserved evidence is preserved and reported.

Targeted native SDK-double tests exercise interrupted seed at a time-aware boundary, lost canonical/locator and mapped state without finally, a dangling exact posting after metadata deletion, conditional snapshot replacement refusal, foreign denied/Health artifacts, and pre-existing numeric/string-zero conflicts with unchanged derived state. Targeted runner/router modes accept invalid and denied creates into actual canonical/index storage, lose a response after a committed update, lose later diagnostic/cleanup responses, simulate successful slow work and exhausted test/cleanup deadlines, and return an unidentifiable create identity. Original failures remain nonzero; unknown targets prevent cleanup certification. Earlier diagnostic results survive later transport failure. Explicit original-revision recovery visits reservations/inventory rather than success memory.

R2 keeps 60,000 private commands total and production budgets unchanged, with 30,000 / 350 invocations reserved for cleanup. Suite duration is 45 minutes including 20-minute cleanup; workflow ceiling is 55 minutes. Batches are at most 20 seed rows / eight edges / 12 cleanup rows, return exact progress at soft 18 seconds / 1,600 commands, and retain existing 2,000/12,000 invocation command ceilings and 30-second Lambda timeout. No dependency, service, resource, cloud memory or production timeout was added or enlarged; no required fixture cardinality or meaningful assertion was reduced. Private capacity requests/aggregation, failures/retries/unknown allowance, per-phase duration/invocations, consumer requests, progress and cost arithmetic are reported without inventing billed duration. README links official 2026-12-09 pricing and explains the provisional $0.02–$0.10 envelope, public-runner policy, retention and cross-store concurrency/recovery limitations.

R3 verification completed locally: core 1,077 + native 58, DBX six; source and runner TypeScript; package/declarations/exports/consumer; generated TypeInfo/API/app/IaC all pass. Resource comparison again preserves 27 old resources + exactly seven approved canonical tables. The full local suite passes after the additional denied-evidence assertion; the scoped push and existing PR update are recorded below. Real AWS deployment/calibration and owner acceptance remain pending; this plan remains active.


### Final review verification — 2026-12-09

- `yarn test`: **1,077 core + 58 native pass**, zero failures/errors; `yarn test:dbx:med`: **six pass**.
- `yarn test:live:local`: **41 memory + 15 native + 65 normal runner/router scenarios pass**, all eight additional runner safety/latency/failure modes and the targeted native safety harness pass. Full final command exits zero in **176 seconds**. Expected injected failures retain nonzero inner runs; no assertion is retried to obtain a pass. Original scalar limits remain unchanged; controlled small/large reads remain **16→16**.
- Final normal rehearsal: **542 seed rows / 66 edges / 544 possible canonical destinations; 146 HTTP / 106 private invocations; 36,622 support SDK commands (25,005 reads, 11,617 writes, zero scans)**. Preparation 28 invocations, edges nine, diagnostics 16, create-absence six, negative evidence one, cleanup **46**. Cleanup measures **20,590 commands**; all reservations/scoped Health/file artifacts and known owned postings are removed. Empty structured and relationship version evidence and shared cells remain intentionally. The final example is an actual offline rehearsal, with **65 PASS / 0 FAIL / 0 SKIP**, not cloud evidence.
- Native safety explicitly verifies real synthetic canonical/derived writes, committed response loss, partial seed/mapping/locator/canonical/index states, snapshot CAS refusal, exact foreign denied/Health/numeric/string-zero preservation, original-revision recovery/retry, time-aware returned progress, and capacity aggregation/attempt failures. A separate raw snapshot asserts zero structured term/range/full-text posting/membership/position rows and zero active/pending relationship evidence after the normal run; it does not trust a cleanup boolean.
- Retained offline storage proxy: **544 structured version rows / 145,053 JSON bytes; 270 relationship version rows / 155,744 bytes; 18 occupancy rows / 5,446 bytes; 28 ordinary Health rows / 11,578 bytes**. Total **317,821 serialized bytes**, about 310 KiB. Thirty such snapshots at the documented $0.25/GB-month rate illustrate **$0.0022/month**, before overhead/retention/reuse; not AWS measurement. README records pricing, command/capacity distinction, $0.02–$0.10 provisional per-run envelope and unsupported/unknown paths. LOCAL_REPORT.md is about 22 KB.
- Source/runner TypeScript, package build/declarations, exports, consumer smoke, generated TypeInfo/API/app/IaC all pass. Resource comparison preserves **27 old + exactly seven approved canonical tables**. Generated TypeInfo, production planner, IaC and release workflow are unchanged by this review correction. Workflow YAML parses and `git diff --check` passes. The only workflow correction is confirmation-job duration (18→55 minutes); no deployment behavior or release gate was added.

Recommendation after owner review: use one normal owner-approved deployment of the reviewed revision, allow its existing single post-deploy confirmation job to run after both deployments, then review the actual capacity/phase-duration/cleanup report before changing any provisional estimate. No cloud confirmation is claimed and no deployment is performed here. Overall plan row 8 remains incomplete for that evidence and owner acceptance. R3 delivery is recorded below after the scoped push/PR update.


### Review correction delivery

Implementation commit **3728e1e41**, `test: make live fixture recovery failure-safe and measurable`, was pushed successfully through the scoped GitHub App to the existing branch and **draft PR #437**. The existing PR description now maps review 6265826363 to the exact corrections, normal/safety evidence, measured local workload/storage, pricing assumptions and pending real cloud acceptance. No competing PR, formal review, merge, deployment or infrastructure change was made. R1–R3 are complete for this review response. Overall row 8 remains incomplete solely for owner-approved live confirmation/calibration and owner acceptance/archive; no merge readiness is claimed.

Next: owner review of PR #437's corrections, then the normal owner-approved deployment and one real confirmation report.
