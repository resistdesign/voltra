# Restore demo identity indexes (2026-12-31)

Owner authorized one-time reindexing of the existing Voltra public demo Person and Car data. No changes to main, live Lambda, CloudFormation, source records, relationships, or public permissions. No reseeding. Use the deployed revision e4928a6344f6e24ca11e63cdcb44500c0d2529c5 and existing trusted ORM methods only.

- [x] Verify the live issue and canonical storage: consistent raw reads found 302 Person and 103 Car IDs; the corresponding identity term partitions each contained zero entries. Direct MCP getPerson succeeds.
- [x] Identify the existing maintenance contract: TypeInfoORMService.reindexStoredType, which lists canonical records through the driver and rebuilds their indexes without canonical mutations. Public Health repair is deliberately not enabled.
- [~] Run isolated, deployment-serialized maintenance using the deployed revision and live table mapping; canary first, then reindex Person and Car.
- [ ] Verify canonical IDs/counts and derived identity membership independently in AWS, plus live People list and Car search.
- [ ] Record actual execution results and retain a recovery checkpoint if blocked. No main merge or permanent deployment.

Next: run the isolated maintenance workflow and verify its result.
