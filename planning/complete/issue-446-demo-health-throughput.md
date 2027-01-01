# Issue #446 — Increase automatic demo Health sweep throughput

Issue: https://github.com/resistdesign/voltra/issues/446
Baseline: `52896ec3ad7b032704736179275959d62d36d08c`

## Goal

Use the existing demo Health worker much more effectively without increasing scheduled invocation frequency. Its first two live scheduled passes on 2027-01-01 each repaired eight records in about 3.75 seconds and reached the repair limit; approximately 406 canonical Person/Car items and 33,600 physical index rows make the initial caps unnecessarily restrictive.

## Completed checklist

- [x] Inspect deployed handler, IaC, logs, table counts and existing offline coverage.
- [x] Increase demo apply budgets to 250 canonical items, 5,000 index records, 64 repairs, 64-item pages and 100 retention records. At owner direction, keep the original 15-minute schedule (96 scheduled invocations/day), 120-second timeout, single concurrency, event age/retries, IAM and preview unchanged.
- [x] Expand the existing scheduled-worker rehearsal to prove 64 first-pass repairs, resumption and preservation of canonical data and valid relationships. Update the demo guide. Restore the original IaC and IaC-check files exactly.
- [x] Verify syntax and run the existing CI checks: [Tests workflow](https://github.com/resistdesign/voltra/actions/runs/53096310504) passed on `ab6d4f374e32b6540a33a2601cd3a925c5bb37fd`, including the enlarged repair/resumption rehearsal. The subsequent owner-directed schedule restoration is byte-for-byte identical to main in IaC and its test; demo worker and rehearsal source are unchanged from passing CI. The final revision has its normal CI rerun.

Post-merge live confirmation: inspect scheduled CloudWatch pass timing, continuation and the isolated missing identity membership. No deployment or live mutation is performed by this PR. The configured throughput is a tuning target, not a live latency guarantee.
