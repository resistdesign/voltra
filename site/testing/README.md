# Live cloud confirmation (#433)

`yarn test:live` verifies an explicitly identified **already deployed** demo. It never deploys, migrates shared data, publishes a package or makes a release decision. A passing local rehearsal is not cloud evidence. Read `live-e2e-results/report.md` (also printed and appended to the Actions summary); required failures, skips and blocked scenarios give a nonzero exit. The JSON report retains individual expectations/observations and measured work.

**Planner regression resolved:** the unchanged isolated semijoin probe now uses 16 reads with 45 rows in the native rehearsal, and small/large work stays 16→16 reads. The complete offline runner passes all original 64 scenarios plus an independent negative-target absence check. See [regression history and correction](../../planning/complete/issue-433-live-cloud-e2e.md#historical-planner-selectivity-regression). The first deployed confirmation found a DynamoDB decrement defect. Successful cloud acceptance remains pending.

## Execution

The owner chooses when to run live confirmation, for example after material changes to ORM, indexing, drivers or Health, or for a release-readiness check. Ordinary main pushes and regular manual deployments deploy the demo without running confirmation. A skipped confirmation job on these runs is expected and supplies no live verification. Pull-request CI runs the offline suite with intercepted transports.

After the API and app have deployed the same revision:

1. Open **Actions → Demo Site Deployment → Run workflow** and select the branch containing the manual confirmation workflow, normally `main`.
2. Establish the Health quiet window below. Set **confirmation_only** to true, enter the full deployed SHA in **deployed_revision** and the confirmed pause timestamp in **health_paused_at**, then select **Run workflow**.
3. Open **Confirm deployed cloud behavior** and inspect its summary and `voltra-cloud-confirmation` artifact. Deployment jobs should be skipped. Both deployed revision markers must match the checkout. A missing, invalid or mismatched SHA prevents fixture mutation.
4. Require a successful run with all 65 scenarios passing and complete cleanup. **FAIL** identifies a failed assertion or operation. **BLOCKED** identifies work prevented by a safety stop, and **SKIP** identifies missing required evidence. Investigate the original failure and check the recovery positions before considering another run.

The shared `voltra-demo-production` concurrency group serializes this dispatch with ordinary deployments. For local invocation or recovery, wait until any deployment or confirmation has finished.

Manual execution requires Yarn, Node.js 24 LTS, the AWS CLI, and authorized IAM credentials. The runner reads stack outputs, EventBridge rule state and worker concurrency. It invokes the demo API function through IAM. Do not put credentials in arguments, output or repository files. Use the full SHA of the deployed code and a checkout of that SHA:

```sh
VOLTRA_REVISION=<full-deployed-sha> \
AWS_STACK_NAME=<deployed-stack-name> \
VOLTRA_HEALTH_PAUSED_AT=<confirmed-UTC-timestamp> \
AWS_REGION=us-east-1 yarn test:live
```

The optional origins are `DEMO_API_ORIGIN` (default `https://api.voltra.app`) and `DEMO_APP_ORIGIN` (default `https://docs.voltra.app`). Both deployed revision markers must match the requested SHA. Readiness has twelve attempts, five seconds apart; only readiness reads are retried. Failed assertions and mutations are never retried by the runner. The AWS CLI has one attempt; the existing DynamoDB SDK has its bounded default retry policy (normally three total attempts); S3 uses two total attempts. Actual successful DynamoDB response attempts are counted. The runner never replays a failed assertion. Errors/timeouts can make native counts lower bounds; they never become a pass.

For confirmation without redeployment, manually dispatch `site-iac.yml`, set `confirmation_only=true`, and supply `deployed_revision=<full-sha>` and `health_paused_at=<confirmed-UTC-timestamp>`. The workflow verifies the quiet window and checkout before launching the harness at that revision. This still uses the existing deployment concurrency group. Do not invoke the deployment path merely to run tests.

`yarn test:live:local` rehearses consumer scenarios and the scoped Health/mapping/planner paths using actual Voltra memory adapters, an offline SDK double and the actual router/client with intercepted service transports. It also verifies a foreign ambient post and foreign numeric-zero conflict survive teardown, plus nonzero failure reporting and finally cleanup after an injected transport error. `yarn test:live:types` checks the runner as well as its imported code. Neither command supplies AWS evidence. Public routes use the normal `TypeInfoORMClient` RPC contract with request deadlines. Private support uses direct IAM-authenticated Lambda invocation and real deployed services/drivers; it is not an HTTP route. HTTP request bodies, bearer strings and knowledge of a namespace cannot authorize it.

The Tests workflow uploads the normal offline rehearsal report as `voltra-offline-confirmation` for seven days. It includes the scenario results, measured local workload, cleanup evidence, and cost estimates. The demo deployment workflow publishes the separate `voltra-cloud-confirmation` artifact after explicitly dispatched confirmation runs.

## Fixture and infrastructure design

> **VOLTRA TESTING ONE-OFFS ONLY — NOT RECOMMENDED DRIVER USAGE:** [`DemoDataItemDriver`](../api/drivers/DemoDataItemDriver.ts) and [`MeasuredDemoDriver`](./drivers/fixtureStorage.ts) are demo-specific subclasses used solely for Voltra's own confirmation tests. They share a measured SDK client; the former also configures deterministic fixture identities. They are **not application examples and must not be treated as recommended ways to use or extend a Driver**. Applications should instantiate the standard `DynamoDBDataItemDBDriver` with its supported configuration. Do not copy their protected-client replacement pattern.

The generated persisted domain adds CommunityMember, Community, CommunityPost, CommunityComment, CommunityCatalog, CommunityReceipt and CommunityRestricted. Two schema-valid synthetic Person/Car rows exercise the existing MCP contract without touching ambient demo records. It reuses ordinary canonical tables, the existing unified index and existing Health table/bucket. The numeric receipt table uses an `N` primary key; existing table key schemas remain `S`. All new tables use on-demand billing. The existing index and Health tables are reused by the scheduled Health worker. The shared persisted map still excludes request/response DTOs and retains the existing projection collections and Person/Car examples.

There are 542 canonical rows and 66 relationships per run, including 520 preceding unrelated posts, and 40 unrelated editor edges sharing an endpoint with a small author set. Fixtures include duplicate scalar codes, false/zero/empty/absent values, tied timestamps, optional arrays, mixed literal/broad-string metadata, self edges, multiple fields to one target, same-named fields on different origins, identical raw IDs across types, and prefix/escaped/Unicode IDs. Numeric receipt zero and string member `"0"` are reserved conditionally: a pre-existing foreign zero blocks preparation; it is never overwritten or deleted. Their ownership is verified separately, and numeric endpoint cleanup must preserve the string member self-edge. Required mutable primary fields accept caller IDs; optional readonly Person/Car IDs keep UUID generation.

A cryptographically random **namespace only** identifies an exact deterministic manifest (not an authorization token, cursor secret, query session or result cache). The support entrypoint accepts only fixed actions and positions in that manifest. Seed uses conditional create; every edge's two endpoints must belong to the manifest and carry the current run or the exact schema-valid synthetic make/email marker for Person/Car. Privileged faults read and verify exact owned canonical rows. The helper exposes no arbitrary table, key, item, query, repair or reset parameters.

Preview/apply Health uses the actual monitor and persistent Health store. Only enumeration is scoped to the selected canonical fixture; inspection, strong verification and repair use real Voltra code. Its maximum four preview/four apply passes consume ordinary bounded checkpoints. Health keys have a run-specific namespace and a bounded durable recovery manifest written before record creation. Preview may write Health findings/progress; it must not change canonical/index evidence. This tests the scoped monitor, not a full shared-table sweep.

A partial invocation-local TypeInfo map demonstrates that Health preserves existing authority outside its relationship scope. Mirror and locator faults are conditional on the observed version. The ordinary relationship lifecycle tests tombstone non-resurrection independently.

## Coverage matrix

Names below match report scenarios. All deployed assertions have independent exact IDs/order, values, codes or bounds; the production evaluator is not the expected-results oracle.

| Capability / failure                           | Fixture and independent expectation                                                                                                                                                 | Evidence surface                                       |
| ---------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------ |
| Generated defaults/constraints/literals/arrays | score default metadata 0; optional omission stays absent; missing fields, invalid format, numeric array item, negative score reject with specific codes                             | Generated TypeInfo + RPC create/read                   |
| CRUD/projection/update/delete/reuse            | exact three-field response; increment 1+2=3 then decrement=2; old title absent/new title p5; deleted p0 reused without old edges                                                    | RPC                                                    |
| Index-free typed primary                       | receipt 0 returns `{id:0,value:0}`; string `"0"` rejected as NOT_A_NUMBER                                                                                                           | RPC + real numeric table                               |
| Exact/range/membership/text                    | green p0,p2; range p2..p5; garden p0,p3; phrase p0,p3; prefix p0,p1,p3; café p4                                                                                                     | RPC                                                    |
| Boolean/negative/absent/duplicates             | nested p0,p2,p3; missing subtitle p1,p3,p4,p5; IN/complement disjoint complete sets                                                                                                 | RPC                                                    |
| Direct/inverse/recursive set queries           | community union p0..p3/intersection p1; comment→Chloé p0; authors vs editors differ                                                                                                 | RPC                                                    |
| Scalar joins/empty/duplicates                  | active green/empty codes p0,p2,p4 once; primary projection p0,p1,p2; empty source []                                                                                                | RPC                                                    |
| Source-first/root-first/mappings               | same p0,p2,p4; mapped catalog_code/sku; no root exact capability with selective outer AND                                                                                           | IAM support, real services/indexes; local rehearsal    |
| Convenience vs edges                           | list/listRelatedItems p0,p1,p2; listRelationships retains explicit definition/endpoint shape                                                                                        | RPC                                                    |
| Logical pagination/global order                | size 1 and 3 across ties, forward/reverse; all 526 roots in size-64 identity pages and broad primary semijoin; emitted-only v3 shape/last emitted ID                                | RPC, fresh requests                                    |
| Invalid/changed/deleted boundary               | malformed → INVALID_CURSOR; changed criteria → STALE_CURSOR; removed p0 edge/item resumes p1..p5 as appropriate                                                                     | RPC                                                    |
| Large valid queries                            | Broad compound ordering, a seven-token phrase, and native relationship/refill checks complete in physical batches. | RPC + private support |
| Relationship identity/lifecycle                | self/prefix friends; same-name author definitions isolated; single replace/idempotency/delete; incoming receipt edge removed on post deletion; origin deletion/reuse                | RPC + IAM                                              |
| Contention/retry                               | two concurrent single replacements; committed result or documented CAS contention; sequential retry leaves exactly chosen member                                                    | IAM, low concurrency 2 only here                       |
| Selectivity                                    | selective scalar p0,p2,p4 ≤100 native reads, 0 scans/writes with 520 preceding roots; author p1,p3 ≤50 reads despite 40 other-definition edges                                      | Actual SDK requests/returned rows + planner counts     |
| Stale false-positive postings                  | phantom title posting yields []; finally restore canonical title indexes                                                                                                            | IAM fault + normal ORM list                            |
| Structured/text/identity Health                | missing indexes independently detected; preview non-destructive; protected monitor apply restores no issues and no unsupported capabilities                                         | Exact owned fixture + real Health store                |
| Relationship Health                            | missing incoming mirror/locator repaired from authority; preview leaves missing entry absent; invalidated authority not revived                                                     | Conditional exact driver fault + ORM Health primitives |
| Orphans and unscoped relationships | Strong canonical absence and guarded cleanup, preserved unscoped authority and tombstone non-resurrection | IAM and invocation-local model projection |
| Static restrictions                            | denied type CRUD; hidden field filter/OR/NOT/order/projection/subquery; denied update; incompatible scalar types; request-only type rejected; implicit primary denial before any IO | RPC + private static TypeInfo variation                |
| Public/protected routing                       | hello public; protected diagnostic read route rejects anonymous/forged bearer with 401; private helper has no HTTP route; successful support invocation proves existing IAM path    | Actual HTTP/Lambda boundaries                          |
| MCP and file integration                       | only read-only application tools; no public Health repair tool; one conditional S3 upload/exact download/finally delete through existing file driver                                | HTTP MCP discovery + IAM S3 driver                     |

The demo has no configured real-user identity provider or protected application MCP tool; the suite does not invent one or claim a successful end-user JWT flow. MCP discovery and a known synthetic Person read verify the deployed read-only surface; a named Health apply request must return 404. The public preview tool is discovered but not invoked against shared evidence: its monitor writes shared Health progress/findings. Actual preview/apply runs through the privately scoped real monitor instead. The local SDK and router rehearsals cover private diagnostics, cleanup ownership conflicts and an injected transport failure, but only a deployed run supplies AWS/IAM evidence. A controlled before/after comparison grows the unrelated root set from 3 to 520 and allows at most five additional selective native reads. Native authority corruption is not inferred from query mirrors. Shared Person/Car legacy migration/rebuild readiness is **not certified**: all proving data is freshly prepared under current contracts; existing shared records are never rebuilt.

## Finite limits, cost proxies and recovery

Defaults are fixed in `fixtures.ts`: 560 possible canonical targets (542 seed rows and two additional negative targets currently used), 96 edges, 1,400 HTTP/private requests, 60,000 accounted private DynamoDB commands and 96 pages per full-set assertion. The suite has **45 minutes total, with 20 minutes and 30,000 commands / 350 invocations isolated for cleanup**. Test work stops at 25 minutes or the remaining command/request allowance. HTTP requests have 20-second deadlines; private CLI invocations have a 40-second client limit and require that much remaining phase time. The workflow allows 55 minutes for setup, the suite and artifact upload. Readiness remains bounded, deployments unchanged, and the report artifact expires after seven days.

Seed batches have at most **20 rows**, edge batches eight edges, cleanup batches 12 targets. After an operation completes, the helper stops its batch at 18 seconds or 1,600 commands and returns the exact next manifest position. A private fixture action has a hard 2,000-command ceiling; individual diagnostics retain their 12,000-command ceiling. Middleware refuses new commands after 24 seconds. These are cooperative boundaries: an in-flight network call, SDK retries, cold start or Lambda termination can still lose a response. The existing Lambda timeout/memory remain **30 seconds / 512 MB**. No new dependency, SDK client, concurrency pool or service was added. Reusing the existing CLI/IAM path is reasonable after reducing the normal invocation count from 305 to about 106; the measured phase durations below include CLI and transport overhead.

The [archived verification summary](../../planning/complete/issue-433-live-cloud-e2e.md#final-review-verification--2026-12-09) records the offline workload. The first AWS run completed 46 cleanup invocations in 191.570 seconds. The 20-minute reserve leaves room for slower requests, retries and recovery work. Time-aware batches can return fewer rows and add invocations. Injected clocks exercise slow work, exhausted deadlines, reserve isolation and recovery without waiting on cloud latency.

`nativeWork` and each action's work retain command counts, returned/evaluated row proxies, response attempt counts, failed requests, unknown attempt counts, elapsed time and actual **returned** read/write capacity. Private measurement alone requests `ReturnConsumedCapacity: TOTAL` on supported Get/Put/Update/Delete/Query/Scan/Batch/Transaction commands. Capacity arrays are summed by top-level table totals; table/GSI/LSI detail is not counted again. Missing capacity is counted by command name; public RPC IO remains unobserved. Failed commands without capacity and invocations without responses remain unknown. Lost responses reserve their full permitted command ceiling separately from measured commands; they do not fabricate attempts, capacity or billing. Client phase elapsed time is a proxy, **not Lambda billed duration**. Per-phase invocations, consumer HTTP count, finite limits, fixture count, cleanup status and recovery positions are included in JSON and Markdown. Earlier diagnostic observations are retained immediately if a later transport/budget failure occurs.

### Mutation inventory and recovery guarantees

`fixtureManifest(run)` is the single reconstructible inventory: seed rows/edges, **544 possible typed canonical mutation destinations**, possible relation changes (including denied sealedFriends), fixed alternate mappings, known written value variants, exact S3 object and bounded Health evidence manifest. Negative rows begin **absent**. Their markers use allowed fields: CommunityPost.run and CommunityRestricted.value (`<run>/restricted`); static restrictions are unchanged. All consumer creates use predetermined IDs, require a private reserved-target absence check and compare the returned identity. A wrong/unidentifiable identity fails the run **and cleanup certification**, even if the intended inventory is removed; arbitrary unknown destinations cannot be safely recovered by a prefix scan.

Before any seed or negative-target mutation, strong canonical absence is checked and an exact conditional reservation is written in the **existing Health table**, recording revision, typed identity and expected stored ownership marker. Reservations are mutation-lifecycle evidence, not query/session state; successful cleanup removes them. A failed conditional seed can therefore be distinguished from an unvisited target. An absent unreserved row is skipped without touching derived evidence; a present unreserved/foreign row is a visible conflict. Fixed numeric/string zero follow these same rules. A prefix is never proof of ownership. Saved `run.json` records inventory version/count and exact revision before preparation; `progress.json` checkpoints ambiguous/residual/unvisited positions and a recovery command. Recovery reconstructs everything from that run and revision, independently of scenario success or in-memory state.

Ordinary authorized rows still use normal ORM delete, native incident discovery and index lifecycle. The test-only canonical driver uses a conditional comparison against the strong-read snapshot to refuse a changed/replaced record. CommunityRestricted has no relationship fields and denies public deletion, so the **private** path conditionally deletes its proven-owned canonical snapshot and uses existing explicit index maintenance; it does not bypass or modify public TypeInfo restrictions. Recovery removes both normal and alternate physical mapping artifacts, verifies structured/text mirrors and exact known relation states/mirrors/locators, and conditionally reconciles deterministic owned document postings left after interrupted metadata/derived writes. No authority/document version records or shared occupancy/statistic cells are forcibly purged. Missing locator faults can be recovered from exact independently inventoried authority slots using existing version-checked invalidation, never by treating mirrors as authority. Unprocessed reads, unsupported verification, unknown artifacts and changed authority produce precise residual failures instead of success.

Scoped Health records and their recovery manifest carry independent stored ownership markers, use strong reads and conditional writes/deletes, preserve foreign records and attempt other safe keys after a conflict. S3 uses an exact conditional create and body ownership check before deletion, followed by an absence check. Health/file cleanup is independent of canonical batches. A lost cleanup response is not blindly replayed: other exact batches continue where budgets allow, and the uncertain interval stays failed for explicit recovery. No public repair endpoint or arbitrary privileged resource parameters exist.

**Concurrency assumption:** do not overlap confirmation/recovery/deployment or let other writers modify the exact fixture identities. Snapshot conditions protect canonical replacement where supported; there is no atomic transaction across canonical/index/relationship/Health/S3 stores. A public consumer deliberately racing a fixture, loss of ownership evidence, unknown generated identities or arbitrary unidentifiable corruption cannot be certified safely. Preserve ambiguous evidence and investigate rather than deleting by namespace. Cancellation, machine/infrastructure loss and Lambda termination can prevent finally cleanup or report upload; download the original run artifact and invoke explicit recovery. There is no perpetual janitor.

### Incremental AWS estimate

List prices checked **2026-12-09**, US East (N. Virginia), before credits/free tier:

| Service | Rate used | Source |
|---|---:|---|
| DynamoDB Standard on demand | $0.125 / million read units; $0.625 / million write units | [AWS DynamoDB](https://aws.amazon.com/dynamodb/pricing/) |
| Lambda x86 first tier | $0.20 / million requests; $0.0000166667 / GB-second | [AWS Lambda](https://aws.amazon.com/lambda/pricing/) |
| API Gateway REST first tier | $3.50 / million small calls | [AWS API Gateway](https://aws.amazon.com/api-gateway/pricing/) |

The report prices returned private capacity as `(readCapacity × 0.125 + writeCapacity × 0.625) / 1,000,000`. When the offline SDK double supplies no capacity, this dollar field is unavailable. The original one-unit-per-command illustration produced **$0.010424** against **$0.2437000625** in returned capacity in the same run, so the report now uses command counts for workload and returned units for DynamoDB pricing.

The [first AWS confirmation log](https://github.com/resistdesign/voltra/actions/runs/48383284509/job/148588780463) covers deployed revision `9d2cacde09b94cf1f8dc4a509017560a40d118a7`. It reported **52 PASS / 13 FAIL / 0 SKIP** under the old reporting format. The decrement error was independently reproduced and the safety stop blocked the other twelve entries. Exact teardown completed across all 544 possible canonical targets with empty recovery positions.

| Phase | SDK commands | Returned read units | Returned write units | Priced capacity | Client elapsed |
|---|---:|---:|---:|---:|---:|
| Seed | 13,470 | 5,127.5 | 180,018 | $0.11315 | 113.009 s |
| Edges, diagnostics and absence checks | 2,577 | 2,362 | 6,947 | $0.00464 | 42.661 s |
| Cleanup | 20,681 | 108,601 | 179,737 | $0.12591 | 191.570 s |
| Entire run | 36,728 | 116,090.5 | 366,702 | $0.24370 | 388.909 s |

The total includes 25,062 read and 11,666 write commands, zero DynamoDB scans, 110 HTTP calls, and 104 private Lambda invocations. Seed and cleanup cost about **$0.239 combined**, roughly 98% of the measured DynamoDB subtotal. Each canonical mutation can write multiple structured, text and relationship records. One batch write can carry many separately billed items, with charges based on item size. Cleanup removes derived records and checks deterministic posting keys with strongly consistent batch reads, including absence after interrupted writes. This explains why cleanup consumed about 94% of returned read units despite accounting for about 60% of read commands. The phase totals do not isolate individual record families or prove which verification reads are redundant. Changes to index write amplification or teardown verification require separate measurement and review.

For planning, allow roughly **$0.30–$0.50 per full run** and on the order of **ten minutes** under similar conditions. These are provisional allowances based on the partial run's $0.244 private DynamoDB subtotal and 6m29s elapsed, with room for the remaining consumer scenarios, runtime variation, retries and other AWS usage. The report does not observe public RPC capacity, actual Lambda billed duration, logs, storage or transfer charges. At 512 MB, 300–600 aggregate billed Lambda seconds would illustrate $0.0025–$0.005, while the report's client elapsed times include transport and cannot establish billed seconds. Credits and free tier may reduce charges. Failed runs and recovery can add work. Recalibrate using the next owner-selected successful report. Existing deployment and unrelated demo usage are outside this estimate. Standard GitHub-hosted runners for public repositories are covered under [GitHub's Actions billing policy](https://docs.github.com/en/actions/concepts/billing-and-usage).

Versioned structured/text and relationship authority evidence remains after canonical cleanup to prevent ABA/resurrection. Shared occupancy/statistics and ordinary Health telemetry follow existing bounded maintenance/retention, not guaranteed immediate deletion or TTL. Scoped Health evidence/reservations and the exact S3 object are removed on successful cleanup; unresolved reservations intentionally survive for recovery. Repeated distinct runs accumulate durable index version evidence. The offline harness prints retained record counts and serialized JSON bytes by kind for a concrete storage proxy; JSON bytes are not DynamoDB billed bytes and the sample includes shared aggregate rows. The current normal rehearsal retains **544 structured document version records (145,053 JSON bytes), 270 relationship version records (155,744 bytes), 18 occupancy records (5,446 bytes) and 28 ordinary Health records (11,578 bytes)**: 317,821 bytes total, about 310 KiB. Its raw SDK-double snapshot contains no structured term/range or full-text posting/membership/position rows, and no active/pending relationship records. The harness asserts those absences independently of the helper's cleanup-success result. Thirty such serialized snapshots would be about 9.1 MiB and **$0.0022/month** at $0.25/GB-month, before record overhead and before any shared-record reuse or Health retention. This is a local storage proxy, not measured AWS storage or a bound. At the official DynamoDB Standard storage illustration of **$0.25/GB-month**, even 1 MiB/run retained for thirty runs is roughly **$0.0073/month**, excluding credits, service overhead and unrelated data. Do not delete consistency evidence to save that storage. Actual long-term accumulation must be revisited from real measured runs; no paid idle test service or extra resource is added.

After cancellation, timeout or interruption, download `run.json` and use the exact original run with the original deployed SHA/function. Ensure there are no writers or overlapping deployment/confirmation jobs:

```sh
VOLTRA_TEST_RUN=e2e-<original-24-hex> \
VOLTRA_REVISION=<original-deployed-sha> \
VOLTRA_API_FUNCTION=<original-function> \
AWS_STACK_NAME=<deployed-stack-name> \
VOLTRA_HEALTH_PAUSED_AT=<confirmed-UTC-timestamp> \
AWS_REGION=us-east-1 yarn test:live --cleanup
```

This visits only the reconstructed complete mutation inventory, exact reservations and durable Health manifest, plus the exact synthetic S3 object after verifying its body. It never searches/deletes broad prefixes. If the original revision is no longer deployed, stop and arrange an owner-approved compatible recovery; revision mismatch blocks mutations. Preserve failed reports until residuals are resolved. Recovery of arbitrarily lost run manifests, full authority loss, or uncertain concurrent reincarnation is not promised; no perpetual janitor is installed.

## Validation defects discovered by this suite

Local rehearsal initially produced 34 PASS/2 FAIL: numeric-primary comparison with a string returned `{valid:false,error:{code:"NONE"},errorMap:{}}`, and an update of `CommunityMember.immutableLabel` returned INVALID_TYPE after losing the denial reason. The focused fixes preserve scalar validation descriptors in `validateSearchFields` and propagate the first denied field operation in `validateTypeOperationAllowed`. They do not allow previously denied requests or change query strategies. Nearby JSON regressions retain these reproductions for owner review. The runner/router rehearsal additionally found that the demo error filter hid typed cursor/order codes; it now exposes only known IndexQueryErrorCode values. These are diagnostic corrections, not an authorization or query-planning refactor. Final local results are recorded in the completed implementation plan. No cloud execution is implied by this record.

The owner-authorized planner correction admits bounded lazy expansions to conjunction selectivity probes instead of automatically letting a broad exact scope win. It preserves selective singleton/text drivers, passive diagnostics, bounded replay and logical positions. The regression assertions and fixture size were not changed; the [archived regression findings](../../planning/complete/issue-433-live-cloud-e2e.md#historical-planner-selectivity-regression) record the original evidence and added native and generic coverage.


## Owner-managed Health quiet window

The fault-injection confirmation observes deliberately missing postings before
its scoped repair. Before dispatching it, the owner disables the
`DemoHealthSchedule` EventBridge rule and sets `DemoHealthFunction` reserved
concurrency to **0**. Confirm both settings, record the UTC time in ISO 8601
with a `Z` suffix, and wait at least 12 minutes from that time. The drain
allows 300 seconds for each of the two event queues plus the worker's 120-second
timeout. Keep both settings in effect during confirmation. The runner checks
the actual rule and concurrency before fixture work and again before diagnostics.
The workflow checks the window from its own checkout before invoking a selected
revision's harness.

After success, failure, cancellation or timeout, the owner checks the report and
completes any exact-manifest recovery before restoring reserved concurrency to
one and enabling the rule. If recovery is needed, keep or re-establish the quiet
window for the original run. The workflow never changes the schedule or
concurrency and leaves resumption with the owner.

## Scheduled Health and deployment readiness

The deployment installs one IAM-only worker with concurrency set to one. It
uses the demo API bundle and authoritative persisted map, then runs one apply
pass every five minutes. Each invocation budgets 250 canonical items, 5,000
deterministic index records and 64 repair attempts, with 64-item index pages and
100-record retention pages. The worker has a 120-second timeout and resumes
from its last checkpoint. These are configured limits, not a guaranteed sweep
duration. It uses the existing index
and Health tables and grants canonical read access only. The public MCP Health
preview has its own checkpoint and caps of 10 canonical items, 40 deterministic index records and zero probes per pass.

`yarn test:live:local` invokes the same worker handler with isolated in-memory
drivers. It removes existing Person and Car index entries and the indexes for
64 CommunityPost fixtures, proves 64 repairs in the first pass, then exercises
bounded resume, interleaved preview, independent sample counts, RPC-shaped
listing, filtered cursors, canonical snapshots and the valid Person–Car edge.

The deployment builds and validates the app, API archive and IaC before AWS
changes or Pages publication. The shared archive runs on Node.js 24 during
preflight. Activation compares Lambda's read-only archive digest for both
functions to the packaged digest before publishing the app.

After publication, the deploy job invokes the read-only sampler against the
activated API. It scans up to eight canonical records per type and checks each
sampled membership. The readiness job receives the counts and revision, uses
no AWS credentials, and checks the public API/app revisions and up to two
ordinary RPC list pages per type. It rejects duplicate IDs on any page and requires exact row
counts when the complete canonical sample fits within two RPC pages. A zero-row canonical sample is recorded separately. A nonempty
sample with missing memberships fails the job even if the list itself is
nonempty. The sample covers only the records it checked. The manual `#433`
cloud confirmation retains its own dispatch and fixture lifecycle.

After an authorized deployment, verify the EventBridge target and inspect the
worker's CloudWatch logs for scheduled apply passes and advancing run IDs or
pass numbers. Use the readiness report and consumer pages to confirm existing
data is visible. Live damage injection and live repair verification require
separate owner authorization.
