# Issue #433 — Live cloud E2E confirmation

Source: https://github.com/resistdesign/voltra/issues/433
Start: 2026-12-08, current main aa229585b. Dedicated branch: feat/433-live-cloud-e2e.
Status: implementation prepared; **blocked acceptance / not merge-ready**. Preserve the required failing selectivity assertion. No deployment, live mutation, release, review or merge has been performed.

## Goal and acceptance

One focused confirmation suite covers the complete shipped #428–#431 initiative using generated persisted TypeInfo, existing canonical/IaC/driver infrastructure, independent expectations, bounded isolated fixtures, readable reports and post-deployment execution. No DAC, cursor buffers/secrets, new indexing infrastructure, release gates, unauthorized deployment or shared-data rebuild. A local report is never cloud evidence. Close/archive only after all requirements are met and owner acceptance, per AGENTS.md.

## Ordered checklist

- [x] 1. Inspect shipped contracts, completed initiative/#430/#431 records, query guide, demo routes, provisioning, diagnostics and workflows; define coverage, isolation and finite budgets.
- [x] 2. Add generated community/member/post/comment/catalog/restricted collections and numeric index-free receipts; preserve Person/Car, persisted scope and existing resources.
- [x] 3. Implement exact conditional fixtures, IAM-only support, bounded client/revision readiness, report collection/grouping, recovery manifests, independent cleanup and explicit failures.
- [x] 4. Implement core/schema/CRUD/field/text/Boolean/set/scalar/pagination/relationship/restriction/MCP/S3 scenarios with independent exact results, including string/numeric zero, self/typed endpoints, strict scalars and live position behavior.
- [x] 5. Implement protected native selectivity/controlled growth/Health preview+apply/identity/text/structured/mirror/locator/orphan/schema/CAS scenarios through existing services/drivers. Required selectivity assertions intentionally expose a framework failure; do not count them as passing.
- [x] 6. Integrate post-deploy/manual workflow, API/app revision markers, local-only PR checks, grouped job summary/artifacts, documented coverage/cost/limits/recovery. release-npm.yml unchanged.
- [~] 7. Verify implementation and reconcile acceptance. Existing core/native/DBX/types/build/export/consumer/app/API/IaC checks pass; new local runner fails the required planner cost assertion. No acceptance claim until owner-directed correction is implemented and verified.
- [~] 8. Commit/deliver one focused PR, retain explicit framework/live/delivery blockers and exact confirmation command. No owner-authorized deployment or real cloud report exists. Configured App lacks workflow-write capability; do not bypass it with human credentials. Delivery result follows below.

## Actual engineering evidence

- `NODE_AUTH_TOKEN='' yarn test`: **1,071 core + 58 native**, no failures.
- `yarn test:dbx:med`: **6 pass**.
- Full-source TypeScript, runner TypeScript, package/declarations build, export validation, consumer smoke, generated demo TypeInfo, demo API, Astro/TypeDoc app and IaC builds pass at checkpoints. Final reconciliation reruns are recorded below.
- Consumer/scoped Health/mapped/root-first/plan-change memory rehearsal: **41 pass**. This is local evidence only.
- Native SDK rehearsal: required isolated semijoin performance probe returns correct p0,p2,p4 but examines **565 rows/candidates, 53 reads**, versus the 100-row expectation. Controlled small/large reads grow **21 → 53** (allowed +5). Standalone native: **14 PASS / 1 FAIL**. Full router/client runner: **61 PASS / 3 FAIL** including the growth assertion and required-native wrapper. All owned fixtures clean up; a foreign ambient post and foreign numeric-zero conflict survive the offline ownership/recovery rehearsal.
- Before adding the stronger isolation guard, the full offline runner had 64 passing scenarios and an injected transport-failure rehearsal demonstrated nonzero failure plus complete finally cleanup. Those historical passes do not supersede the final blocking selectivity evidence.
- Exact fixture scope: **542 canonical rows / 66 edges**. Native actions run sequentially except one two-write contention scenario. Counts and duration in the sample report are local SDK/HTTP-double measurements, not actual AWS requests, capacity or dollar costs.
- Generated IaC comparison: **all 27 existing resources preserved**, only seven PAY_PER_REQUEST canonical tables added, receipt primary key N, other keys S; no new index/GSI/bucket/queue/service/scheduler. API function changes are only generated collection environment refs. Lambda timeout/memory/IAM resources unchanged. Comparison script: scripts/live-e2e/check-iac.mjs with a generated main baseline.
- Focused diagnostic defects discovered and corrected with nearby JSON specs: scalar validation reasons were discarded; denied field operation reason was lost; demo RPC error filtering hid typed cursor/order codes. These narrow diagnostics corrections do not change permissions or query strategies.
- Startup without full deployed SHA/function fails visibly before mutations. Workflow YAML parses and diff whitespace checks pass. No release workflow changes.

## Required blockers and remaining work

1. **Framework selectivity:** preserve the run-scoped AND + scalar semijoin assertion; source-first native expansion must avoid a root-domain walk. Exact reproduction, independent expectations, measured evidence and investigation boundary: site/testing/KNOWN_FAILURES.md. Per issue #433, record for owner review rather than silently expanding this suite into a major planner refactor or weakening tests. Owner direction is required for the correction; keep acceptance incomplete.
2. **Real deployment:** none is authorized/performed. After owner-approved deployment of this exact revision (API and app), the normal site workflow automatically runs the suite once after both deploy jobs. Manual equivalent: `VOLTRA_REVISION=<full-deployed-sha> VOLTRA_API_FUNCTION=<deployed-demo-function> AWS_REGION=us-east-1 yarn test:live`. Confirmation-only dispatch of site-iac.yml accepts the same deployed SHA without redeployment. Readiness must match both revision markers; do not certify a stale API/site. Live work/duration/cost calibration remains outstanding. Do not invoke the suite against shared AWS resources without authorization.
3. **PR delivery:** scoped GitHub App only; workflow-file push capability is not granted by the host integration. Never fall back to human credentials, alter protections, merge, or enable auto-merge. Keep this active plan until actual delivery/acceptance resolves the blockers.

## Handoff artifacts

- site/testing/README.md: full coverage matrix, commands, ownership/auth boundary, finite budgets, observation limits, cost assumptions and abandoned-fixture recovery.
- site/testing/LOCAL_REPORT.md: grouped **offline** report with expected/actual outcomes and the required failure.
- site/testing/KNOWN_FAILURES.md: owner-review reproduction and native work evidence.

Next: collect final checks and delivery result, then owner review of the blocking planner reproduction and normal owner-controlled workflow/deployment handoff. Do not mark merge readiness or archive this plan.

## Final delivery and verification record

Implementation commit: `7dacee7e7` (`test: add bounded live cloud confirmation suite`), authored by resistdesign-agents[bot]. No existing #433 PR was found. The scoped push was attempted once with `/home/rose/.local/lib/github-app-contributor/bin/git push --set-upstream origin HEAD` and rejected:

> refusing to allow a GitHub App to create or update workflow `.github/workflows/site-iac.yml` without `workflows` permission

No remote branch/PR was created, no alternate credentials were used, and no workaround stripping required workflow changes was attempted. The whole focused implementation remains on local `feat/433-live-cloud-e2e` for owner review/push. A follow-up local handoff commit records this result and removes a trailing blank line from the sample report; it does not change the required failing assertion.

Final checked results: 1,071 core + 58 native + 6 DBX pass; full-source and runner TypeScript pass; package/declarations, export and consumer checks pass; demo TypeInfo/API/app/IaC builds pass; generated main resource comparison preserves all 27 existing resources and adds only the seven approved canonical tables; workflow YAML parses. The 41-case memory rehearsal passes. The offline native probe remains 14 PASS/1 FAIL and the full router/client rehearsal remains 61 PASS/3 FAIL due to the documented selectivity violation; exact fixture cleanup completes. The local example records 145 HTTP and 305 private invocations, 31,072 support SDK commands and ~22 seconds **with doubles**; these are not AWS usage/timing/cost measurements. Its per-action cleanup proxy is 16,065 commands, so the finite reserve is 20,000 support commands and three minutes, within the 60,000-command / 12-minute total bounds. Production query budgets are unchanged.

Required next action: owner review/direction for the planner correction in site/testing/KNOWN_FAILURES.md. Owner-controlled workflow push and an authorized real deployment/confirmation remain pending. This task is not represented as fully accepted, merge-ready, live-verified or archived.
