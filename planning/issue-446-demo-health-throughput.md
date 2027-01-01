# Issue #446 — Increase automatic demo Health sweep throughput

Issue: https://github.com/resistdesign/voltra/issues/446
Baseline: `52896ec3ad7b032704736179275959d62d36d08c`

## Goal

Use the existing demo Health worker much more effectively. Its first live scheduled pass on 2027-01-01 repaired eight records in 3.756 seconds and reached the repair limit; approximately 406 canonical Person/Car items and 33,600 physical index rows make the initial caps unnecessarily restrictive.

## Checklist

- [x] Inspect deployed handler, IaC, logs, table counts and existing offline coverage.
- [x] Increase demo apply budgets to 250 canonical items, 5,000 index records, 64 repairs, 64-item pages and 100 retention records; schedule every five minutes. Preserve 120-second timeout, single concurrency, existing event age/retries, IAM and preview.
- [x] Update the existing scheduled-worker and IaC rehearsals to prove 64 first-pass repairs, resumption and preservation of canonical data and valid relationships. Update the demo guide.
- [~] Verify the scoped diff and existing CI checks. Node 24 syntax checks passed on all four changed TypeScript files; full Tests workflow pending.

Post-merge live confirmation: inspect scheduled CloudWatch pass timing, continuation and the isolated missing identity membership. No deployment or live mutation is performed by this PR. The configured throughput is a tuning target, not a live latency guarantee.
