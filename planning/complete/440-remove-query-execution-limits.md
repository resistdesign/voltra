# Remove artificial query execution limits (#440)

Valid native and text queries and endpoint cleanup can run to completion with bounded working memory and position-only continuations.

- [x] Remove public and runtime query execution policy, retaining passive diagnostics and request validation.
- [x] Preserve native seek and lazy verification, and select exact ordered pages with bounded memory.
- [x] Page native relationship cleanup to authoritative exhaustion while retaining integrity safeguards.
- [x] Update repository guidance, active docs, demo configuration, and regression specs.
- [x] Run the build and specs, and record verification for the PR against main.

## Verification

- `yarn build`, `yarn test:exports`, `yarn test:consumer`, and `yarn test:live:types` passed.
- `yarn test` passed 1,078 core specs and 58 native specs. Targeted recursive criteria and relationship integrity specs passed after the final validation checks.
- `yarn test:live:local` passed the offline end-to-end and fault-injection scenarios.
- Regression coverage includes a 10,560-candidate exact scan, a 1,025-result request, a position larger than 4,096 bytes, 12,000 nested predicates, standalone text refill, large raw relationship pages and membership, and indexed and canonical endpoint cleanup beyond 256 authoritative reads.
