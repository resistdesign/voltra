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
- **mutationTargets:** 544
- **phase:** { seed: { invocations: 28, elapsedMs: 1632, unknownInvocations: 0 }, diagnostics: { invocations: 16, elapsedMs: 807, unknownInvocations: 0 }, edges: { invocations: 9, elapsedMs: 132, unknownInvocations: 0 }, absence: { invocations: 6, elapsedMs: 14, unknownInvocations: 0 }, negativeEvidence: { invocations: 1, elapsedMs: 2, unknownInvocations: 0 }, cleanup: { invocations: 46, elapsedMs: 5653, unknownInvocations: 0 } }
- **consumerElapsedMs:** 9005
- **consumerHttpRequests:** 136
- **capacityMissingByCommand:** { GetItemCommand: 22641, PutItemCommand: 2859, BatchWriteItemCommand: 7660, QueryCommand: 1214, BatchGetItemCommand: 1150, DeleteItemCommand: 1098 }
- **pessimisticUnknownNativeAllowance:** 0
- **clientElapsedMs:** 17473
- **durationScope:** 'client elapsed proxies, not Lambda billed duration'
- **recoveryPositions:** []
- **positions:** { seed: { start: 540, next: undefined, complete: true }, diagnostics: { start: 14, next: undefined, complete: true }, edges: { start: 64, next: undefined, complete: true }, absence: { start: 5, next: undefined, complete: true }, negativeEvidence: { start: 0, next: undefined, complete: true }, cleanup: { start: 540, next: undefined, complete: true } }
- **httpRequests:** 146
- **privateInvocations:** 106
- **nativeWork:** { requests: 36622, attempts: 36622, reads: 25005, writes: 11617, scans: 0, rows: 19693, elapsedMs: 8162, failedRequests: 0, unknownAttempts: 0, capacityResponses: 0, capacityUnavailable: 36622, readCapacity: 0, writeCapacity: 0 }
- **workByAction:** { seed: { requests: 13458, attempts: 13458, reads: 8080, writes: 5378, scans: 0, rows: 5764, elapsedMs: 1609, failedRequests: 0, unknownAttempts: 0, capacityResponses: 0, capacityUnavailable: 13458, readCapacity: 0, writeCapacity: 0 }, diagnostics: { requests: 1171, attempts: 1171, reads: 899, writes: 272, scans: 0, rows: 2410, elapsedMs: 800, failedRequests: 0, unknownAttempts: 0, capacityResponses: 0, capacityUnavailable: 1171, readCapacity: 0, writeCapacity: 0 }, edges: { requests: 1386, attempts: 1386, reads: 1056, writes: 330, scans: 0, rows: 792, elapsedMs: 128, failedRequests: 0, unknownAttempts: 0, capacityResponses: 0, capacityUnavailable: 1386, readCapacity: 0, writeCapacity: 0 }, absence: { requests: 12, attempts: 12, reads: 12, writes: 0, scans: 0, rows: 6, elapsedMs: 1, failedRequests: 0, unknownAttempts: 0, capacityResponses: 0, capacityUnavailable: 12, readCapacity: 0, writeCapacity: 0 }, negativeEvidence: { requests: 5, attempts: 5, reads: 5, writes: 0, scans: 0, rows: 2, elapsedMs: 0, failedRequests: 0, unknownAttempts: 0, capacityResponses: 0, capacityUnavailable: 5, readCapacity: 0, writeCapacity: 0 }, cleanup: { requests: 20590, attempts: 20590, reads: 14953, writes: 5637, scans: 0, rows: 10719, elapsedMs: 5624, failedRequests: 0, unknownAttempts: 0, capacityResponses: 0, capacityUnavailable: 20590, readCapacity: 0, writeCapacity: 0 } }
- **seedNativeWork:** { requests: 13458, attempts: 13458, reads: 8080, writes: 5378, scans: 0, rows: 5764, elapsedMs: 1609, failedRequests: 0, unknownAttempts: 0, capacityResponses: 0, capacityUnavailable: 13458, readCapacity: 0, writeCapacity: 0 }
- **diagnosticsNativeWork:** { requests: 1171, attempts: 1171, reads: 899, writes: 272, scans: 0, rows: 2410, elapsedMs: 800, failedRequests: 0, unknownAttempts: 0, capacityResponses: 0, capacityUnavailable: 1171, readCapacity: 0, writeCapacity: 0 }
- **edgesNativeWork:** { requests: 1386, attempts: 1386, reads: 1056, writes: 330, scans: 0, rows: 792, elapsedMs: 128, failedRequests: 0, unknownAttempts: 0, capacityResponses: 0, capacityUnavailable: 1386, readCapacity: 0, writeCapacity: 0 }
- **absenceNativeWork:** { requests: 12, attempts: 12, reads: 12, writes: 0, scans: 0, rows: 6, elapsedMs: 1, failedRequests: 0, unknownAttempts: 0, capacityResponses: 0, capacityUnavailable: 12, readCapacity: 0, writeCapacity: 0 }
- **negativeEvidenceNativeWork:** { requests: 5, attempts: 5, reads: 5, writes: 0, scans: 0, rows: 2, elapsedMs: 0, failedRequests: 0, unknownAttempts: 0, capacityResponses: 0, capacityUnavailable: 5, readCapacity: 0, writeCapacity: 0 }
- **cleanupNativeWork:** { requests: 20590, attempts: 20590, reads: 14953, writes: 5637, scans: 0, rows: 10719, elapsedMs: 5624, failedRequests: 0, unknownAttempts: 0, capacityResponses: 0, capacityUnavailable: 20590, readCapacity: 0, writeCapacity: 0 }
- **costEstimate:** { region: 'us-east-1', rateDate: '2026-12-09', rates: { readPerMillion: 0.125, writePerMillion: 0.625, lambdaPerMillion: 0.2, lambdaGBSecond: 0.0000166667, restPerMillion: 3.5 }, returnedPrivateCapacityUSD: null, privateCommandIllustrationUSD: 0.01038625, requestIllustrationUSD: 0.0005614, lambdaComputeIllustrationUSD: { aggregate300Seconds512MB: 0.002500005, aggregate600Seconds512MB: 0.00500001 }, planningEnvelopeUSD: [ 0.02, 0.1 ], caveats: 'Before credits; command counts are not capacity. HTTP counts conservatively include static readiness. No billed duration measured. Public RPC capacity, failed/unknown work, S3/logs/retained tombstones/storage are unpriced; envelope is provisional, not a cap or guarantee. Offline capacity is unavailable, not zero cost.' }
- **nativeWorkScope:** 'IAM support only; public RPC backend IO is not observable'
- **limits:** { fixtures: 560, edges: 96, requests: 1400, nativeRequests: 60000, cleanupNativeRequests: 30000, cleanupRequests: 350, pages: 96, requestMs: 20000, runtimeMs: 2700000, cleanupMs: 1200000, readinessAttempts: 12, concurrency: 1, seedBatch: 20, edgeBatch: 8, cleanupBatch: 12, batchMs: 18000 }
- **cleanup:** 'complete'
- **Duration:** 17474 ms
- **Totals:** 65 PASS, 0 FAIL, 0 SKIP

## Readiness

| Scenario | Result | Expected | Observed | ms |
|---|---|---|---|---:|
| actual deployed API and app revision | PASS | aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa; API contract set-orm-v3-authority-locator | { revision: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', contract: 'set-orm-v3-authority-locator', attempts: 1 } | 19 |

## Performance

| Scenario | Result | Expected | Observed | ms |
|---|---|---|---|---:|
| selective source-first native scalar expansion (small baseline with three unrelated roots) | PASS | p0,p2,p4 under 100 reads/rows, no scans or writes, despite 520 preceding roots | { ids: [ 'e2e-2123456789abcdef01234567/p0', 'e2e-2123456789abcdef01234567/p2', 'e2e-2123456789abcdef01234567/p4' ], plan: { expressionKinds: [ 'and', 'canonical', 'term' ], driverKind: 'term', mixed: false, requiresCanonicalVerification: false, strategy: 'candidateIntersection', executionStrategy: 'boundedExact', candidatesExamined: 39, backendPagesRead: 16, bufferedCandidates: 3 }, observed: { reads: 16, writes: 0, scans: 0, rows: 36 } } | 20 |
| selective source-first native scalar expansion | PASS | p0,p2,p4 under 100 reads/rows, no scans or writes, despite 520 preceding roots | { ids: [ 'e2e-2123456789abcdef01234567/p0', 'e2e-2123456789abcdef01234567/p2', 'e2e-2123456789abcdef01234567/p4' ], plan: { expressionKinds: [ 'and', 'canonical', 'term' ], driverKind: 'term', mixed: false, requiresCanonicalVerification: false, strategy: 'candidateIntersection', executionStrategy: 'boundedExact', candidatesExamined: 47, backendPagesRead: 16, bufferedCandidates: 3 }, observed: { reads: 16, writes: 0, scans: 0, rows: 44 } } | 56 |
| controlled small/large native work comparison | PASS | Growing from 3 to 520 unrelated roots changes selective read count by at most 5, no writes/scans | { small: 16, large: 16, largeUnrelatedRoots: 520 } | 0 |
| inverse definition isolation at a shared endpoint | PASS | Only author p1,p3; no scan, &lt;=50 reads despite 40 unrelated editor edges | { ids: [ 'e2e-2123456789abcdef01234567/p1', 'e2e-2123456789abcdef01234567/p3' ], reads: 14, rows: 42 } | 16 |

## Fixtures

| Scenario | Result | Expected | Observed | ms |
|---|---|---|---|---:|
| conditional canonical seed and native relationships | PASS | 542 records and 66 edges, exact manifest only | { records: 542, edges: 66 } | 1807 |

## Health

| Scenario | Result | Expected | Observed | ms |
|---|---|---|---|---:|
| damaged mirror and endpoint locator repair | PASS | Independent authority repairs exact owned mirror/locator; previews are non-destructive | { findings: [ [ 'inMirrorMissing' ], [ 'authorityLocatorMissing' ] ], authorityVersion: 2 } | 6 |
| structured/text/identity missing evidence and guarded repair | PASS | Preview detects faults without writes; reindex restores all independently known fields | { preview: [ { kind: 'structuredMissing' }, { kind: 'structuredMismatch' }, { kind: 'textMissing', indexField: 'f1#CommunityPost#title' } ], health: { preview: { missingIndexFindingCount: 1, reindexedItemCount: 0 }, apply: { reindexedItemCount: 1 } }, repaired: [] } | 25 |
| orphan preview/apply and sequential ID reuse | PASS | Strong canonical absence; safe index cleanup; no relationship resurrection on reuse | { cleanup: 'cleaned', deletionWork: { reads: 42, scans: 0, rows: 40 }, reused: 'e2e-2123456789abcdef01234567/c1', relationships: [] } | 32 |
| authority preview, invalidation and non-resurrection | PASS | Exact authority inspection; tombstone cannot be revived by old observed evidence | { staleRepair: false, membership: false, tombstoneRetained: true } | 4 |
| guarded old/new relationship schema evidence | PASS | Preview reports drift; no apply without schema permission; guarded invalidation never revives old authority | { issues: [ 'relationshipSchemaDrift' ], explicitSchemaApplyRequired: true, obsoleteAuthorityRevived: false } | 6 |

## Queries

| Scenario | Result | Expected | Observed | ms |
|---|---|---|---|---:|
| canonical rejection of stale text/structured candidates | PASS | Injected phantom posting produces no canonical result; restoration preserves p3 | { stalePosting: 'Phantom witness', actual: [] } | 132 |

## Native sets

| Scenario | Result | Expected | Observed | ms |
|---|---|---|---|---:|
| mapped scalar projection and root expansion | PASS | Mapped exact fields return p0,p2,p4; temporary derived fields removed afterward | { mapped: [ 'catalog_code', 'sku' ], ids: [ 'e2e-2123456789abcdef01234567/p0', 'e2e-2123456789abcdef01234567/p2', 'e2e-2123456789abcdef01234567/p4' ] } | 98 |
| root-first scalar fallback and selective outer AND | PASS | No root exact capability; same p0,p2,p4 with native ordered selective roots | [ 'e2e-2123456789abcdef01234567/p0', 'e2e-2123456789abcdef01234567/p2', 'e2e-2123456789abcdef01234567/p4' ] | 254 |
| inverse overlap and deduplication | PASS | union p0,p1,p2,p3; intersection p1; negative p3,p4,p5 | [ 'e2e-2123456789abcdef01234567/p3', 'e2e-2123456789abcdef01234567/p4', 'e2e-2123456789abcdef01234567/p5' ] | 602 |
| recursive two-hop comment author | PASS | Only p0 has comment by Chloé | [ 'e2e-2123456789abcdef01234567/p0' ] | 42 |
| filtered opposite set and mixed Boolean | PASS | Active author p0,p2; inactive editor p0; existing author p0..p3 | [ 'e2e-2123456789abcdef01234567/p0', 'e2e-2123456789abcdef01234567/p1', 'e2e-2123456789abcdef01234567/p2', 'e2e-2123456789abcdef01234567/p3' ] | 616 |
| scalar exact projection duplicates/empty | PASS | Active codes green,empty give p0,p2,p4 exactly once | [ 'e2e-2123456789abcdef01234567/p0', 'e2e-2123456789abcdef01234567/p2', 'e2e-2123456789abcdef01234567/p4' ] | 105 |
| Boolean and numeric scalar correspondence including zero | PASS | True witnesses yield p0,p1,p3,p5; numeric zero and one match both owned receipts | [ 0, 2277210749082 ] | 106 |
| valid negative scalar query and unsupported array projection | PASS | Complement p1,p3,p5; arrays reject as incompatible scalar fields | 'QUERY_SUBQUERY_INCOMPATIBLE_FIELDS' | 435 |
| primary projection and empty source | PASS | p0..p3 with primary author IDs; empty subquery yields [] | [] | 199 |
| ordinary list / convenience / edge operation | PASS | Same p0,p1,p2; edges carry full declared origin identity | [ 'e2e-2123456789abcdef01234567/p0', 'e2e-2123456789abcdef01234567/p1', 'e2e-2123456789abcdef01234567/p2' ] | 70 |

## Pagination

| Scenario | Result | Expected | Observed | ms |
|---|---|---|---|---:|
| logical resume across supported plan changes | PASS | p0,p2 then p4 with the same query and a smaller exact-sort bound | { before: [ 'e2e-2123456789abcdef01234567/p0', 'e2e-2123456789abcdef01234567/p2' ], after: [ 'e2e-2123456789abcdef01234567/p4' ], positionVersion: 3 } | 116 |
| large identity pages and broad scalar source | PASS | All 526 owned posts, exact identity order, 64 per page, no duplicate/omitted IDs | { count: 526, first: [ 'e2e-2123456789abcdef01234567/000-000', 'e2e-2123456789abcdef01234567/000-001' ], last: [ 'e2e-2123456789abcdef01234567/p4', 'e2e-2123456789abcdef01234567/p5' ] } | 1198 |
| page size one and reverse tied global order | PASS | Six fresh forward pages; reverse p5,p4,p3,p2,p1,p0 | [ 'e2e-2123456789abcdef01234567/p5', 'e2e-2123456789abcdef01234567/p4', 'e2e-2123456789abcdef01234567/p3', 'e2e-2123456789abcdef01234567/p2', 'e2e-2123456789abcdef01234567/p1', 'e2e-2123456789abcdef01234567/p0' ] | 1302 |
| malformed and changed-scope cursors | PASS | INVALID_CURSOR and STALE_CURSOR, no generic failure acceptance | 'Matched expectation' | 202 |
| deleted boundary relationship | PASS | Resume after p0 even when its community edge is deleted: p1,p2 | 'Matched expectation' | 37 |
| deleted boundary item and live insertion | PASS | Deleted p0 boundary resumes p1..p5; no snapshot claim | 'Matched expectation' | 424 |

## Relationships

| Scenario | Result | Expected | Observed | ms |
|---|---|---|---|---:|
| controlled concurrent single replacement and retry | PASS | One final authority; only documented CAS contention failures; sequential retry restores chosen endpoint | [ 'documented CAS contention', 'committed' ] | 13 |
| numeric zero vs string zero endpoint isolation | PASS | String member 0 self edge survives deletion/cleanup of numeric receipt 0's post | 'Matched expectation' | 14 |
| self/typed IDs and same-name fields | PASS | Self and prefix ordered friends; same raw Community/Member IDs do not collide | 'Matched expectation' | 58 |
| single replacement/idempotency/explicit deletion | PASS | p0 author changes Alex→Bea; editor unaffected; delete removes author | [ 'e2e-2123456789abcdef01234567/p0' ] | 126 |

## Restrictions

| Scenario | Result | Expected | Observed | ms |
|---|---|---|---|---:|
| implicit identity and relationship denial before native IO | PASS | Nested NOT/OR and relationship fields fail with QUERY_FIELD_ACCESS_DENIED and zero IO | { nativeRequests: 0 } | 1 |
| denied field filter | PASS | QUERY_FIELD_ACCESS_DENIED before query execution | 'QUERY_FIELD_ACCESS_DENIED' | 0 |
| denied field nested OR | PASS | QUERY_FIELD_ACCESS_DENIED before query execution | 'QUERY_FIELD_ACCESS_DENIED' | 3 |
| denied field nested NOT | PASS | QUERY_FIELD_ACCESS_DENIED before query execution | 'QUERY_FIELD_ACCESS_DENIED' | 1 |
| denied field ordering | PASS | QUERY_FIELD_ACCESS_DENIED before query execution | 'QUERY_FIELD_ACCESS_DENIED' | 0 |
| denied field projection | PASS | QUERY_FIELD_ACCESS_DENIED before query execution | 'QUERY_FIELD_ACCESS_DENIED' | 1 |
| denied field scalar source | PASS | QUERY_FIELD_ACCESS_DENIED before query execution | 'QUERY_FIELD_ACCESS_DENIED' | 1 |
| direct read and canonical relationship restrictions | PASS | Relationship mutations require field UPDATE; direct reads require READ | 'Matched expectation' | 3 |
| type operations and unknown type | PASS | CREATE/READ/UPDATE/DELETE denied; request-only type rejected | 'Matched expectation' | 11 |
| forbidden update and incompatible scalar types | PASS | DENIED_TYPE_OPERATION_UPDATE and QUERY_SUBQUERY_INCOMPATIBLE_FIELDS | 'Matched expectation' | 3 |

## Budgets

| Scenario | Result | Expected | Observed | ms |
|---|---|---|---|---:|
| live shared native read cap | PASS | Explicit INDEX_QUERY_BUDGET_EXCEEDED; never a partial successful page | 'INDEX_QUERY_BUDGET_EXCEEDED' | 1 |
| unsupported broad compound ordering | PASS | INDEX_QUERY_UNSUPPORTED_ORDER instead of page-local or truncated sorting | 'INDEX_QUERY_UNSUPPORTED_ORDER' | 131 |
| shared expression/text limits | PASS | INDEX_QUERY_BUDGET_EXCEEDED explicitly | 'INDEX_QUERY_BUDGET_EXCEEDED' | 1 |

## Integration

| Scenario | Result | Expected | Observed | ms |
|---|---|---|---|---:|
| existing S3 file driver upload/download/delete | PASS | Exact synthetic body, conditional upload, finally cleanup in existing bucket | { object: 'e2e-2123456789abcdef01234567/files/confirmation.txt', bytes: 58, work: '1 conditional PUT, 3 GET including cleanup/absence verification, 1 DELETE; at most 2 SDK attempts' } | 20 |
| public hello and HTTP cannot invoke private helper | PASS | hello response; missing public helper route returns 404 | { privateRouteHTTP: 404 } | 0 |
| mcp tool discovery | PASS | Exactly three read-only tools | [ 'listPeople', 'getPerson', 'searchCars' ] | 108 |
| health-mcp tool discovery | PASS | Public preview tools; no apply repair tool | [ 'healthStatus', 'healthProgress', 'healthFindings', 'healthPreview' ] | 31 |
| read-only MCP known synthetic Person | PASS | Exact safe Person projection; no email/phone or undeclared values | { id: 'e2e-2123456789abcdef01234567/mcp-person', fields: [ 'age', 'dietaryRestrictions', 'firstName', 'id', 'lastName', 'likesCheese' ] } | 11 |

## Native support

| Scenario | Result | Expected | Observed | ms |
|---|---|---|---|---:|
| IAM-protected deployed diagnostics | PASS | Actual DynamoDB/Health lifecycle diagnostics return independent PASS results | { scenarios: 15 } | 790 |

## Schema/CRUD

| Scenario | Result | Expected | Observed | ms |
|---|---|---|---|---:|
| exact projection and persisted values | PASS | Only id/title/active, Unicode text and strict booleans | 'Matched expectation' | 5 |
| missing required and invalid literal/array/range | PASS | Specific validation codes; invalid payloads must not persist | 'Matched expectation' | 13 |
| index-free numeric primary membership | PASS | Numeric zero; second numeric ID; string zero is not numeric membership | 'Matched expectation' | 3 |
| ordinary create, default metadata and sequential reuse | PASS | Same p0 ID, generated default metadata 0; omitted optional score stays absent; no old edges revived | { reinsertedConsumedBoundaryRevisited: false, id: 'e2e-2123456789abcdef01234567/p0', defaultMetadata: 0, persistedOptionalScore: 'absent' } | 592 |

## Fields

| Scenario | Result | Expected | Observed | ms |
|---|---|---|---|---:|
| exact and range | PASS | p0,p2 exact duplicate code; p2,p3,p4,p5 inclusive range | [ 'e2e-2123456789abcdef01234567/p2', 'e2e-2123456789abcdef01234567/p3', 'e2e-2123456789abcdef01234567/p4', 'e2e-2123456789abcdef01234567/p5' ] | 205 |
| array membership and negative | PASS | p0,p3 contain garden; p1,p2,p4,p5 do not | [ 'e2e-2123456789abcdef01234567/p1', 'e2e-2123456789abcdef01234567/p2', 'e2e-2123456789abcdef01234567/p4', 'e2e-2123456789abcdef01234567/p5' ] | 309 |
| text phrase/prefix/Unicode | PASS | Phrase p0,p3; prefix p0,p1,p3; café p4 | [ 'e2e-2123456789abcdef01234567/p4' ] | 684 |
| nested AND/OR/NOT and missing | PASS | Nested set p0,p2,p3; absent subtitle p1,p3,p4,p5 | [ 'e2e-2123456789abcdef01234567/p1', 'e2e-2123456789abcdef01234567/p3', 'e2e-2123456789abcdef01234567/p4', 'e2e-2123456789abcdef01234567/p5' ] | 618 |
| IN and complement | PASS | p0,p1,p2; p3,p4,p5 in complement | [ 'e2e-2123456789abcdef01234567/p3', 'e2e-2123456789abcdef01234567/p4', 'e2e-2123456789abcdef01234567/p5' ] | 584 |

## Mutations

| Scenario | Result | Expected | Observed | ms |
|---|---|---|---|---:|
| update operators and index replacement | PASS | score 3 then 2; old title disappears, new title finds only p5 | [ 'e2e-2123456789abcdef01234567/p5' ] | 300 |

## Cleanup safety

| Scenario | Result | Expected | Observed | ms |
|---|---|---|---|---:|
| negative mutation targets remain absent | PASS | Invalid and denied targets have no canonical record, even after expected error responses | 'Matched expectation' | 4 |

## Security

| Scenario | Result | Expected | Observed | ms |
|---|---|---|---|---:|
| protected route rejects anonymous/forged identity | PASS | 401 for no token and forged bearer token | { anonymous: 401, forgedBearer: 401 } | 1 |
| public Health cannot invoke apply tool | PASS | Named healthRepair tool is unavailable (404); discovery exposes preview only | { status: 404, tool: 'healthRepair unavailable' } | 2 |

## Cleanup

| Scenario | Result | Expected | Observed | ms |
|---|---|---|---|---:|
| exact manifest teardown | PASS | All owned canonical rows removed; native incident/index cleanup; tombstones retained | { recordsChecked: 544, retained: 'versioned authority tombstones; ordinary Health telemetry retention' } | 5677 |

Offline retained storage proxy (serialized JSON bytes, not billed storage):

```json
{
  "indexByKind": {
    "sd": {
      "records": 544,
      "jsonBytes": 145053
    },
    "so": {
      "records": 18,
      "jsonBytes": 5446
    },
    "re": {
      "records": 270,
      "jsonBytes": 155744
    }
  },
  "health": {
    "records": 28,
    "jsonBytes": 11578
  }
}
```
