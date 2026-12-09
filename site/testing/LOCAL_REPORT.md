This is an offline rehearsal with SDK/HTTP doubles. It is not live AWS confirmation.

# Voltra cloud confirmation

- **evidence:** 'LOCAL RUNNER/ROUTER/SDK DOUBLES — no cloud requests'
- **revision:** 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'
- **api:** 'https://api.example.invalid'
- **app:** 'https://app.example.invalid'
- **backend:** 'DynamoDB + API Gateway + Lambda'
- **run:** 'e2e-2123456789abcdef01234567'
- **fixtures:** 542
- **edges:** 66
- **httpRequests:** 145
- **privateInvocations:** 305
- **nativeWork:** { requests: 31072, attempts: 31072, reads: 20562, writes: 10510, scans: 0, rows: 19468, elapsedMs: 8154 }
- **workByAction:** { seed: { requests: 12370, attempts: 12370, reads: 7536, writes: 4834, scans: 0, rows: 5764, elapsedMs: 2192 }, diagnostics: { requests: 1251, attempts: 1251, reads: 979, writes: 272, scans: 0, rows: 3957, elapsedMs: 1666 }, edges: { requests: 1386, attempts: 1386, reads: 1056, writes: 330, scans: 0, rows: 792, elapsedMs: 194 }, cleanup: { requests: 16065, attempts: 16065, reads: 10991, writes: 5074, scans: 0, rows: 8955, elapsedMs: 4102 } }
- **nativeWorkScope:** 'IAM support only; public RPC backend IO is not observable'
- **limits:** { fixtures: 560, edges: 96, requests: 1400, nativeRequests: 60000, cleanupNativeRequests: 20000, cleanupRequests: 350, pages: 96, requestMs: 20000, runtimeMs: 720000, cleanupMs: 180000, readinessAttempts: 12, concurrency: 1 }
- **cleanup:** 'complete'
- **Duration:** 21768 ms
- **Totals:** 61 PASS, 3 FAIL, 0 SKIP

## Readiness

| Scenario | Result | Expected | Observed | ms |
|---|---|---|---|---:|
| actual deployed API and app revision | PASS | aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa; API contract set-orm-v3-authority-locator | { revision: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', contract: 'set-orm-v3-authority-locator', attempts: 1 } | 23 |

## Performance

| Scenario | Result | Expected | Observed | ms |
|---|---|---|---|---:|
| selective source-first native scalar expansion (small baseline with three unrelated roots) | PASS | p0,p2,p4 under 100 reads/rows, no scans or writes, despite 520 preceding roots | { ids: [ 'e2e-2123456789abcdef01234567/p0', 'e2e-2123456789abcdef01234567/p2', 'e2e-2123456789abcdef01234567/p4' ], plan: { expressionKinds: [ 'and', 'canonical', 'term' ], driverKind: 'term', mixed: false, requiresCanonicalVerification: false, strategy: 'candidateIntersection', executionStrategy: 'membershipFirst', candidatesExamined: 48, backendPagesRead: 21, bufferedCandidates: 9 }, observed: { reads: 21, writes: 0, scans: 0, rows: 48 } } | 34 |
| controlled small/large native work comparison | FAIL | Growing from 3 to 520 unrelated roots changes selective read count by at most 5, no writes/scans | { name: 'Error', message: 'UNRELATED_ROOT_WORK_GROWTH:21->53' } | 0 |
| selective source-first native scalar expansion | FAIL | p0,p2,p4 under 100 reads/rows, no scans or writes, despite 520 preceding roots | { name: 'Error', message: 'SELECTIVE_NATIVE_ROWS:{"observed":{"reads":53,"writes":0,"scans":0,"rows":565},"plan":{"expressionKinds":["and","canonical","term"],"driverKind":"term","mixed":false,"requiresCanonicalVerification":false,"strategy":"candidateIntersection","executionStrategy":"membershipFirst","candidatesExamined":565,"backendPagesRead":53,"bufferedCandidates":32},"ids":["e2e-2123456789abcdef01234567/p0","e2e-2123456789abcdef01234567/p2","e2e-2123456789abcdef01234567/p4"]}' } | 278 |
| inverse definition isolation at a shared endpoint | PASS | Only author p1,p3; no scan, &lt;=50 reads despite 40 unrelated editor edges | { ids: [ 'e2e-2123456789abcdef01234567/p1', 'e2e-2123456789abcdef01234567/p3' ], reads: 14, rows: 42 } | 28 |

## Fixtures

| Scenario | Result | Expected | Observed | ms |
|---|---|---|---|---:|
| conditional canonical seed and native relationships | PASS | 542 records and 66 edges, exact manifest only | { records: 542, edges: 66 } | 2716 |

## Health

| Scenario | Result | Expected | Observed | ms |
|---|---|---|---|---:|
| damaged mirror and endpoint locator repair | PASS | Independent authority repairs exact owned mirror/locator; previews are non-destructive | { findings: [ [ 'inMirrorMissing' ], [ 'authorityLocatorMissing' ] ], authorityVersion: 2 } | 11 |
| structured/text/identity missing evidence and guarded repair | PASS | Preview detects faults without writes; reindex restores all independently known fields | { preview: [ { kind: 'structuredMissing' }, { kind: 'structuredMismatch' }, { kind: 'textMissing', indexField: 'f1#CommunityPost#title' } ], health: { preview: { missingIndexFindingCount: 1, reindexedItemCount: 0 }, apply: { reindexedItemCount: 1 } }, repaired: [] } | 37 |
| orphan preview/apply and sequential ID reuse | PASS | Strong canonical absence; safe index cleanup; no relationship resurrection on reuse | { cleanup: 'cleaned', deletionWork: { reads: 42, scans: 0, rows: 40 }, reused: 'e2e-2123456789abcdef01234567/c1', relationships: [] } | 42 |
| authority preview, invalidation and non-resurrection | PASS | Exact authority inspection; tombstone cannot be revived by old observed evidence | { staleRepair: false, membership: false, tombstoneRetained: true } | 25 |
| guarded old/new relationship schema evidence | PASS | Preview reports drift; no apply without schema permission; guarded invalidation never revives old authority | { issues: [ 'relationshipSchemaDrift' ], explicitSchemaApplyRequired: true, obsoleteAuthorityRevived: false } | 13 |

## Queries

| Scenario | Result | Expected | Observed | ms |
|---|---|---|---|---:|
| canonical rejection of stale text/structured candidates | PASS | Injected phantom posting produces no canonical result; restoration preserves p3 | { stalePosting: 'Phantom witness', actual: [] } | 205 |

## Native sets

| Scenario | Result | Expected | Observed | ms |
|---|---|---|---|---:|
| mapped scalar projection and root expansion | PASS | Mapped exact fields return p0,p2,p4; temporary derived fields removed afterward | { mapped: [ 'catalog_code', 'sku' ], ids: [ 'e2e-2123456789abcdef01234567/p0', 'e2e-2123456789abcdef01234567/p2', 'e2e-2123456789abcdef01234567/p4' ] } | 299 |
| root-first scalar fallback and selective outer AND | PASS | No root exact capability; same p0,p2,p4 with native ordered selective roots | [ 'e2e-2123456789abcdef01234567/p0', 'e2e-2123456789abcdef01234567/p2', 'e2e-2123456789abcdef01234567/p4' ] | 359 |
| inverse overlap and deduplication | PASS | union p0,p1,p2,p3; intersection p1; negative p3,p4,p5 | [ 'e2e-2123456789abcdef01234567/p3', 'e2e-2123456789abcdef01234567/p4', 'e2e-2123456789abcdef01234567/p5' ] | 620 |
| recursive two-hop comment author | PASS | Only p0 has comment by Chloé | [ 'e2e-2123456789abcdef01234567/p0' ] | 245 |
| filtered opposite set and mixed Boolean | PASS | Active author p0,p2; inactive editor p0; existing author p0..p3 | [ 'e2e-2123456789abcdef01234567/p0', 'e2e-2123456789abcdef01234567/p1', 'e2e-2123456789abcdef01234567/p2', 'e2e-2123456789abcdef01234567/p3' ] | 789 |
| scalar exact projection duplicates/empty | PASS | Active codes green,empty give p0,p2,p4 exactly once | [ 'e2e-2123456789abcdef01234567/p0', 'e2e-2123456789abcdef01234567/p2', 'e2e-2123456789abcdef01234567/p4' ] | 373 |
| Boolean and numeric scalar correspondence including zero | PASS | True witnesses yield p0,p1,p3,p5; numeric zero and one match both owned receipts | [ 0, 2277210749082 ] | 410 |
| valid negative scalar query and unsupported array projection | PASS | Complement p1,p3,p5; arrays reject as incompatible scalar fields | 'QUERY_SUBQUERY_INCOMPATIBLE_FIELDS' | 393 |
| primary projection and empty source | PASS | p0..p3 with primary author IDs; empty subquery yields [] | [] | 620 |
| ordinary list / convenience / edge operation | PASS | Same p0,p1,p2; edges carry full declared origin identity | [ 'e2e-2123456789abcdef01234567/p0', 'e2e-2123456789abcdef01234567/p1', 'e2e-2123456789abcdef01234567/p2' ] | 49 |

## Pagination

| Scenario | Result | Expected | Observed | ms |
|---|---|---|---|---:|
| logical resume across supported plan changes | PASS | p0,p2 then p4 with the same query and a smaller exact-sort bound | { before: [ 'e2e-2123456789abcdef01234567/p0', 'e2e-2123456789abcdef01234567/p2' ], after: [ 'e2e-2123456789abcdef01234567/p4' ], positionVersion: 3 } | 268 |
| large identity pages and broad scalar source | PASS | All 526 owned posts, exact identity order, 64 per page, no duplicate/omitted IDs | { count: 526, first: [ 'e2e-2123456789abcdef01234567/000-000', 'e2e-2123456789abcdef01234567/000-001' ], last: [ 'e2e-2123456789abcdef01234567/p4', 'e2e-2123456789abcdef01234567/p5' ] } | 4569 |
| page size one and reverse tied global order | PASS | Six fresh forward pages; reverse p5,p4,p3,p2,p1,p0 | [ 'e2e-2123456789abcdef01234567/p5', 'e2e-2123456789abcdef01234567/p4', 'e2e-2123456789abcdef01234567/p3', 'e2e-2123456789abcdef01234567/p2', 'e2e-2123456789abcdef01234567/p1', 'e2e-2123456789abcdef01234567/p0' ] | 960 |
| malformed and changed-scope cursors | PASS | INVALID_CURSOR and STALE_CURSOR, no generic failure acceptance | 'Matched expectation' | 116 |
| deleted boundary relationship | PASS | Resume after p0 even when its community edge is deleted: p1,p2 | 'Matched expectation' | 28 |
| deleted boundary item and live insertion | PASS | Deleted p0 boundary resumes p1..p5; no snapshot claim | 'Matched expectation' | 307 |

## Relationships

| Scenario | Result | Expected | Observed | ms |
|---|---|---|---|---:|
| controlled concurrent single replacement and retry | PASS | One final authority; only documented CAS contention failures; sequential retry restores chosen endpoint | [ 'documented CAS contention', 'committed' ] | 20 |
| numeric zero vs string zero endpoint isolation | PASS | String member 0 self edge survives deletion/cleanup of numeric receipt 0's post | 'Matched expectation' | 12 |
| self/typed IDs and same-name fields | PASS | Self and prefix ordered friends; same raw Community/Member IDs do not collide | 'Matched expectation' | 57 |
| single replacement/idempotency/explicit deletion | PASS | p0 author changes Alex→Bea; editor unaffected; delete removes author | [ 'e2e-2123456789abcdef01234567/p0' ] | 88 |

## Restrictions

| Scenario | Result | Expected | Observed | ms |
|---|---|---|---|---:|
| implicit identity and relationship denial before native IO | PASS | Nested NOT/OR and relationship fields fail with QUERY_FIELD_ACCESS_DENIED and zero IO | { nativeRequests: 0 } | 1 |
| denied field filter | PASS | QUERY_FIELD_ACCESS_DENIED before query execution | 'QUERY_FIELD_ACCESS_DENIED' | 1 |
| denied field nested OR | PASS | QUERY_FIELD_ACCESS_DENIED before query execution | 'QUERY_FIELD_ACCESS_DENIED' | 0 |
| denied field nested NOT | PASS | QUERY_FIELD_ACCESS_DENIED before query execution | 'QUERY_FIELD_ACCESS_DENIED' | 1 |
| denied field ordering | PASS | QUERY_FIELD_ACCESS_DENIED before query execution | 'QUERY_FIELD_ACCESS_DENIED' | 1 |
| denied field projection | PASS | QUERY_FIELD_ACCESS_DENIED before query execution | 'QUERY_FIELD_ACCESS_DENIED' | 0 |
| denied field scalar source | PASS | QUERY_FIELD_ACCESS_DENIED before query execution | 'QUERY_FIELD_ACCESS_DENIED' | 1 |
| direct read and canonical relationship restrictions | PASS | Relationship mutations require field UPDATE; direct reads require READ | 'Matched expectation' | 2 |
| type operations and unknown type | PASS | CREATE/READ/UPDATE/DELETE denied; request-only type rejected | 'Matched expectation' | 3 |
| forbidden update and incompatible scalar types | PASS | DENIED_TYPE_OPERATION_UPDATE and QUERY_SUBQUERY_INCOMPATIBLE_FIELDS | 'Matched expectation' | 1 |

## Budgets

| Scenario | Result | Expected | Observed | ms |
|---|---|---|---|---:|
| live shared native read cap | PASS | Explicit INDEX_QUERY_BUDGET_EXCEEDED; never a partial successful page | 'INDEX_QUERY_BUDGET_EXCEEDED' | 2 |
| unsupported broad compound ordering | PASS | INDEX_QUERY_UNSUPPORTED_ORDER instead of page-local or truncated sorting | 'INDEX_QUERY_UNSUPPORTED_ORDER' | 87 |
| shared expression/text limits | PASS | INDEX_QUERY_BUDGET_EXCEEDED explicitly | 'INDEX_QUERY_BUDGET_EXCEEDED' | 0 |

## Integration

| Scenario | Result | Expected | Observed | ms |
|---|---|---|---|---:|
| existing S3 file driver upload/download/delete | PASS | Exact synthetic body, conditional upload, finally cleanup in existing bucket | { object: 'e2e-2123456789abcdef01234567/files/confirmation.txt', bytes: 58, work: '1 conditional PUT, 3 GET including cleanup/absence verification, 1 DELETE; at most 2 SDK attempts' } | 43 |
| public hello and HTTP cannot invoke private helper | PASS | hello response; missing public helper route returns 404 | { privateRouteHTTP: 404 } | 0 |
| mcp tool discovery | PASS | Exactly three read-only tools | [ 'listPeople', 'getPerson', 'searchCars' ] | 66 |
| health-mcp tool discovery | PASS | Public preview tools; no apply repair tool | [ 'healthStatus', 'healthProgress', 'healthFindings', 'healthPreview' ] | 21 |
| read-only MCP known synthetic Person | PASS | Exact safe Person projection; no email/phone or undeclared values | { id: 'e2e-2123456789abcdef01234567/mcp-person', fields: [ 'age', 'dietaryRestrictions', 'firstName', 'id', 'lastName', 'likesCheese' ] } | 9 |

## Native support

| Scenario | Result | Expected | Observed | ms |
|---|---|---|---|---:|
| IAM-protected deployed diagnostics | FAIL | Actual DynamoDB/Health lifecycle diagnostics return independent PASS results | { name: 'Error', message: 'REQUIRED_NATIVE_SCENARIO_FAILURE' } | 1696 |

## Schema/CRUD

| Scenario | Result | Expected | Observed | ms |
|---|---|---|---|---:|
| exact projection and persisted values | PASS | Only id/title/active, Unicode text and strict booleans | 'Matched expectation' | 7 |
| missing required and invalid literal/array/range | PASS | Specific validation codes; invalid payloads must not persist | 'Matched expectation' | 4 |
| index-free numeric primary membership | PASS | Numeric zero; second numeric ID; string zero is not numeric membership | 'Matched expectation' | 5 |
| ordinary create, default metadata and sequential reuse | PASS | Same p0 ID, generated default metadata 0; omitted optional score stays absent; no old edges revived | { reinsertedConsumedBoundaryRevisited: false, id: 'e2e-2123456789abcdef01234567/p0', defaultMetadata: 0, persistedOptionalScore: 'absent' } | 480 |

## Fields

| Scenario | Result | Expected | Observed | ms |
|---|---|---|---|---:|
| exact and range | PASS | p0,p2 exact duplicate code; p2,p3,p4,p5 inclusive range | [ 'e2e-2123456789abcdef01234567/p2', 'e2e-2123456789abcdef01234567/p3', 'e2e-2123456789abcdef01234567/p4', 'e2e-2123456789abcdef01234567/p5' ] | 313 |
| array membership and negative | PASS | p0,p3 contain garden; p1,p2,p4,p5 do not | [ 'e2e-2123456789abcdef01234567/p1', 'e2e-2123456789abcdef01234567/p2', 'e2e-2123456789abcdef01234567/p4', 'e2e-2123456789abcdef01234567/p5' ] | 340 |
| text phrase/prefix/Unicode | PASS | Phrase p0,p3; prefix p0,p1,p3; café p4 | [ 'e2e-2123456789abcdef01234567/p4' ] | 753 |
| nested AND/OR/NOT and missing | PASS | Nested set p0,p2,p3; absent subtitle p1,p3,p4,p5 | [ 'e2e-2123456789abcdef01234567/p1', 'e2e-2123456789abcdef01234567/p3', 'e2e-2123456789abcdef01234567/p4', 'e2e-2123456789abcdef01234567/p5' ] | 566 |
| IN and complement | PASS | p0,p1,p2; p3,p4,p5 in complement | [ 'e2e-2123456789abcdef01234567/p3', 'e2e-2123456789abcdef01234567/p4', 'e2e-2123456789abcdef01234567/p5' ] | 571 |

## Mutations

| Scenario | Result | Expected | Observed | ms |
|---|---|---|---|---:|
| update operators and index replacement | PASS | score 3 then 2; old title disappears, new title finds only p5 | [ 'e2e-2123456789abcdef01234567/p5' ] | 215 |

## Security

| Scenario | Result | Expected | Observed | ms |
|---|---|---|---|---:|
| protected route rejects anonymous/forged identity | PASS | 401 for no token and forged bearer token | { anonymous: 401, forgedBearer: 401 } | 0 |
| public Health cannot invoke apply tool | PASS | Named healthRepair tool is unavailable (404); discovery exposes preview only | { status: 404, tool: 'healthRepair unavailable' } | 3 |

## Cleanup

| Scenario | Result | Expected | Observed | ms |
|---|---|---|---|---:|
| exact manifest teardown | PASS | All owned canonical rows removed; native incident/index cleanup; tombstones retained | { recordsChecked: 542, retained: 'versioned authority tombstones; ordinary Health telemetry retention' } | 4220 |

