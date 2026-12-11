# PR #441 review corrections

- [x] Fix the hosted demo and documentation TypeScript build without weakening checks.
- [x] Restore standalone structured-search missing-order semantics across native and exact plans.
- [x] Batch exact text positions across documents in the current physical candidate batch.
- [x] Preserve selective relationship and term traversal when a planning sample is incomplete, with representative cost coverage.
- [x] Run the build and specs, record results, and update PR #441.

## Review evidence

- The standalone structured regression checks omitted, false, and true `optional` in both occupancy and exact plans, including absent and explicit null values.
- The dense text fixture batches 96 exact-position keys for 32 documents and splits 128 keys into batches of 100 and 28.
- The same sparse relationship and term fixture read 3,040 globally ordered rows before the review changes and 224 after them on both the indexed and canonical relationship paths. It has 100 qualifying rows and 1,500 unrelated rows. Exact selection wins the first sparse pages; a native seek wins on resume. Compound order uses exact selection, and the dense term uses native order.

## Verification

- All 1,081 core and 58 native specs passed.
- The package build and rehearsal type check passed. The demo TypeInfo, API, app, TypeDoc, and IaC builds passed without changes to compiler checks or generated demo TypeInfo.
