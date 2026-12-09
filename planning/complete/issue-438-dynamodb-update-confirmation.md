# Issue #438 — DynamoDB update and manual live confirmation

Source: https://github.com/resistdesign/voltra/issues/438

- [x] Reproduce the invalid UpdateItem command and correct placeholder binding in the DynamoDB driver. Validate bindings in the offline SDK double.
- [x] Gate live confirmation on explicit confirmation-only dispatch, preserve all scenarios, and distinguish blocked work from assertion failures.
- [x] Calibrate cost and duration from the first real run and document the manual workflow and result interpretation.
- [x] Verify locally, archive this implementation plan, and deliver a corrective PR. Live acceptance stays with the owner after deployment.


The focused SDK command regression failed on the original builder with unused decrement operands and a duplicated field-derived operand, then passed after the fix (37 driver checks). Each included field now receives one positional name/value pair. The offline SDK double checks both missing and unused bindings. The original consumer scenario and fixtures stay in the suite.

The workflow condition was evaluated for main pushes, PRs, ordinary manual deployments and explicit confirmation-only dispatch. Only the last case enables confirmation, including with skipped deployment dependencies. The actual revision-check script rejected missing, malformed and checkout-mismatched SHAs before dependency installation or AWS credential setup. The unchanged deployment job definitions, concurrency group, revision markers and cleanup controls remain in place.

The first AWS log priced 116,090.5 read and 366,702 write units at $0.2437000625 in returned private capacity. Seed and exact cleanup account for roughly 98% of that subtotal. The README records per-phase capacity, elapsed time, cost assumptions and the manual handoff. No single redundant cost was established by the phase-level data, so fixture cardinality and exact cleanup checks remain intact. No live run was dispatched.

## Verification and handoff

- Core/native: 1,078 core and 58 native passed. DBX MED: six passed.
- Full offline confirmation: 41 memory, 15 native and 65 normal runner scenarios passed. The original score and title index replacement check passed through the actual router, driver and validated SDK double. The deliberate transport failure, native safety harness and eight added runner modes completed with their expected failure, blocked and recovery evidence. The committed-response-loss run recorded one failure and 15 blocked scenarios while cleanup passed.
- Full source and runner TypeScript, package build, package exports and consumer smoke passed. Demo TypeInfo generation and API/app/IaC builds passed. The resource comparison found all 27 original resources and exactly the seven approved canonical tables. Workflow validation preserved all deployment job definitions, trigger and concurrency settings. Whitespace check passed.
- The first deployed run failed operational acceptance. After owner review, merge and ordinary deployment, follow the testing README to dispatch confirmation against the full deployed SHA only if the owner chooses. Successful cloud acceptance remains pending. This implementation plan is complete.
