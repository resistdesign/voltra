# Restore demo identity indexes (2026-12-31)

Owner authorized one-time reindexing of the existing Voltra public demo Person and Car data. No changes to main, live Lambda, CloudFormation, source records, relationships, or public permissions. No reseeding. Use deployed revision e4928a6344f6e24ca11e63cdcb44500c0d2529c5 and existing trusted ORM methods only.

- [x] Verify the live issue and canonical storage: consistent raw reads found 302 Person and 103 Car IDs; the corresponding identity term partitions each contained zero entries. Direct MCP getPerson succeeds.
- [x] Identify the existing maintenance contract: TypeInfoORMService.reindexStoredType, which lists canonical records through the driver and rebuilds their indexes without canonical mutations. Public Health repair is deliberately not enabled.
- [x] Run isolated, deployment-serialized maintenance using the deployed revision and live table mapping; canary first, then reindex Person and Car.
- [x] Verify canonical counts and derived identity membership independently in AWS, plus live People list and Car search.
- [x] Record actual execution results. No main merge or permanent deployment.

## Results

One-time operational branch: ops/reindex-demo-2026-12-31. First workflow definition (run 52910992768) was rejected before any job ran; corrected workflow run 52911027324 completed successfully. Existing demo deployment revision/core source, stack/account and exact physical tables were verified before maintenance. Canary succeeded. The existing ORM reported processedCount=302 for Person and 103 for Car, and both ORM list checks returned five items.

Independent strongly consistent DynamoDB Scan and Query of the canonical and identity partitions after completion: Person 302/302, Car 103/103, zero missing identities, zero orphan identities. No pagination remained in either scan/query. Canonical counts unchanged. Live MCP listPeople and searchCars (make Toyota) each returned five items and a continuation cursor. No canonical write operation, data seed, new infrastructure or public repair route was used.

Execution evidence: https://github.com/resistdesign/voltra/actions/runs/52911027324

Next: owner verification of the restored demo; retain the isolated branch as an operational record, do not merge it into main.
