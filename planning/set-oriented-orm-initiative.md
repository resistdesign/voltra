# Set-oriented ORM initiative

Authoritative scope: #428 → #429 → #430 → #431. No release until all four are complete and the owner approves. #426 is complete and its plan moved to planning/complete/ with owner permission on 2026-12-07.

## #428 — Recursive criteria and authorization

- [x] Define and implement one recursive common criteria contract, validation and evaluation.
- [x] Integrate recursive compilation/execution and authorized canonical universe semantics.
- [x] Enforce TypeInfo/configured restrictions and DAC on every predicate, order and projection.
- [x] Update all callers, drivers, examples, exports and native JSON regressions.
- [x] Run build, specs, export/consumer and demo checks; review, commit, push and open focused PR.

Syntax: ordinary `{ fieldName: "age", operator: ComparisonOperators.GREATER_THAN, value: 18 }`; groups `{ and: [leaf, { or: [leaf, leaf] }] }`; unary `{ not: leaf }`. No relationship predicates until #431. Empty groups are rejected. Maximum depth 16, 64 leaves and 32 OR branches; malformed/unsupported operands fail explicitly. No parallel legacy syntax.

Access design: the visible universe contains only canonical items of the requested readable type with item READ access and readable values for every referenced predicate/order field. Unknown/denied field values exclude the item before Boolean evaluation, including OR/NOT. Static TypeInfo denials reject requests, including explicit projections. DAC uses existing role resolution, operation groups, owner prefixes and field/value paths. Selected fields never control predicate authority. Candidate indexes never grant access.

## Subsequent ordered phases

- [x] #429 — Native ordered set execution and stateless pagination: https://github.com/resistdesign/voltra/issues/429
- [ ] #430 — Native relational set primitives and Health integrity: https://github.com/resistdesign/voltra/issues/430
- [ ] #431 — Cross-TypeInfo criteria and ORM integration: https://github.com/resistdesign/voltra/issues/431

No production/cloud operations, new physical indexes, compatibility aliases, persisted queries, temporary tables or query sessions. Backend details remain exclusively in drivers/. After owner merge begin #429 from main using this plan and the preceding PR.

## #428 implementation decisions and verification

Touched entrypoints: common SearchTypes/SearchValidation/SearchUtils; ORM list/compiler/DACUtils; unified query Types/SearchIndex; DynamoDB scan/GSI adapter; ORM relationship callers; app/site/demo, DBX, health and consumer fixtures. Public barrels already re-export SearchCriteria through common/TypeInfoORM and need no additional surface.

Inspection found no `restrictedItemTypes`/`availableItemTypes` configuration in the current service or route-map contracts. Available types are the configured TypeInfo map and driver resolver. Existing TypeInfo READ denials are enforced; no parallel restriction configuration or Domain API was added. Route factories already bind list context from authenticated event data and ignore caller-supplied context arguments.

NOT is compiled to a canonical expression handled by the existing unified engine via a typed-universe evaluator, with no physical index changes. Positive unsupported leaves retain the configured scan fallback. Canonical enumeration is bounded by maxCandidates/maxBackendPages and errors on overflow/stalled cursors; it never returns a truncated complement. Index candidates undergo canonical predicate and DAC checks before sorting/pagination. Sort values are taken from the authorized canonical records, not potentially stale index mirrors. Canonical cursors bind type/query/order/role; indexed plan fingerprints also bind role identity. No storage implementations were added outside drivers/.

Operator rules: strict equality (null differs from missing); EXISTS excludes null/missing; IS_EMPTY includes null/missing/empty string and empty collections; positive array comparisons are existential, negative comparisons complement positive membership; inclusive same-type ranges reject reversed endpoints. Unknown/custom operators, malformed shapes/operands and relationships fail explicitly. See src/api/Indexing/README.md for examples and full access semantics.

Validation so far: 1,038 core and 58 native specs passed; package build, exports/consumer smoke, Astro/TypeDoc, demo API and IaC builds passed. A test-fixture TypeDoc field-type error was corrected and the site build rerun successfully. Final regressions cover stale sort mirrors, missing/unknown field access, mixed operation-group array grants, malformed falsy input, and scan/tree budget overflow. DBX medium (6 specs), full-source TypeScript checking and diff review are included in the final verification. Implementation committed and pushed; PR #432 is open for owner review. #429–#431 remain unimplemented, sequential and mandatory after owner merge.

The existing DAC helper now takes the operation-path list together so per-value grants are combined across READ/operation groups before requiring access to every collection value. All in-repository callers and native fixtures use that contract. A request shares one bounded canonical universe across its negated branches; cursors store no result collection or server-side state.

## #428 delivery and next session

PR: https://github.com/resistdesign/voltra/pull/432 (bot-authored, against main). Implementation commit: 225569dd0. All #428 implementation/checklist work is complete; the initiative plan stays active for the mandatory later phases. Owner review/merge remains external; no agent review, approval, merge, release or deployment was performed. Initial #428 GitHub checks passed before the owner-requested organization refinement.

Final local verification: 1,038 core + 58 native specs, 6 DBX medium specs, package/declaration build, full-source tsc, package export validation, consumer install/type/import smoke (including recursive types and rejected legacy syntax), Astro/TypeDoc, demo API and IaC builds, and git diff --check all pass. Local Yarn commands used an empty NODE_AUTH_TOKEN for configuration expansion; no registry credentials were read or persisted.

Next: after owner merge of #432, start #429 from updated main. Implement native ordered execution/stateless pagination before #430 and #431; do not release between phases. Keep this single active plan and update it with each merged issue's handoff.

## PR #432 owner review — service organization

Owner review: https://github.com/resistdesign/voltra/pull/432#discussion_r4832749056. Refactor the entire TypeInfoORMService file into the API-surface wrapper and utility functions in its component folder, preserving behavior and storage-driver isolation.

- [x] Move service contracts into the component folder and keep the public class as a thin API wrapper.
- [x] Extract implementation by responsibility: access/validation, drivers, observability, queries, indexing/mutation, maintenance, relationships and CRUD; use explicit shared context and typed function dependencies.
- [x] Verify public contracts, bound callbacks, observation behavior and authorization with existing specs, package/consumer checks and site/TypeDoc builds.
- [x] Update the same PR and record verification and review handoff here.

Next: owner re-review of #432, then #429 from main after owner merge.

Review implementation: TypeInfoORMService.ts now contains constructor/observer wiring and the 24 bound public methods (about 540 lines including public documentation, down from about 4,100). Its component folder holds the 26 unchanged public contracts in Types.ts, per-instance dependencies/state in ServiceContext.ts, and standalone utility modules for access, validation, queries/canonical evaluation, drivers, item shaping, CRUD, relationships, observability, index fields/mutations, descriptors, inspection, cleanup and schema reconciliation. Pure helpers stay context-free; stateful helpers take explicit typed context. Calls between public operations use the bound API reference to preserve nested observations. No implementation inheritance/mixins, runtime binding casts, new package exports, or backend-specific code were introduced.

Refactor audit: all 65 extracted function bodies match the original AST after normalizing explicit context/dependency calls; all 24 public method signatures and 26 public contract type declarations are unchanged. Existing 1,038 core and 58 native specs pass. Package/declaration build, exports and consumer smoke, all 6 DBX medium specs, Astro/TypeDoc, demo API and IaC builds, and diff checks pass.

Review delivery: pushed refactor commit bd097968a to the existing #432 branch and updated its PR description with the component organization and extraction audit. Full-source TypeScript checking also passes. The public wrapper is 539 lines; all prior behavior tests and package/site checks pass. Updated GitHub CI is pending at this handoff. The owner review thread remains available for the owner's re-review; no formal review or merge was submitted by the agent.

## #429 — Ordered set execution and stateless pagination

Starting point: main at 2461db5ed, with #432 merged and checks passing. #428 and its owner-requested organization refinement are complete.

- [x] Define incremental candidate sources, shared request budgets, deterministic full-tuple ordering and protected self-contained continuation.
- [x] Implement selective membership-first, dense ordered traversal and Boolean composition through the unified planner; remove eager/offset execution.
- [x] Integrate canonical authorization/verification, all-item lists, negation, compound ordering and configured non-indexed paths without driver contamination.
- [x] Add native specs for sparse/dense plans, ordering/ties/compound sorts, exact Boolean semantics, continuation/security, rejection refill, budgets and driver parity.
- [x] Update docs/examples/exports; run build, core/native/DBX specs, consumer/export/site checks; commit/push/open the #429 PR and record #430 handoff.

Next: owner review/merge of #434, then begin #430 from updated main.

#429 implementation contract: `CandidateSource` enumerates bounded pages of typed identities, advertises complete ordering/estimates when known, and supplies bounded verified membership with canonical tuples. Conjunction selection probes competing unknown selective sources once and persists only child choices; disjunction merges compatible ordered streams without DNF expansion. A sparse independent domain may be exactly sorted within maxSortCandidates (512 by default); its bounded domain is reread with a tuple keyset on each page, an explicit independent-index cost. Dense adequate single-field order traverses existing range/occupancy/missing primitives. Compound sorts without an adequate source fail if their independent domain exceeds the exact bound. Canonical/all-item/NOT sources use the same engine and streaming driver enumeration.

Ordering: the complete sortFields tuple, numeric finite values/-0 normalization, UTF-8 string ordering, scalar type distinctions for bounded generic sorts, and collision-safe typed item identity as the final tie-break. Tie direction follows the first field direction. Null and missing share the final missing bucket in either direction. A native source needs scalar schema/range proof and complete tie ordering; authorized canonical sort values must agree with physical evidence or execution fails for repair instead of returning incorrect order.

Continuation: AES-256-GCM protected version-2 envelope, SHA-256 normalized query/type/order/schema/generation/plan/authorization fingerprints, bounded per-source progress/overflow and selection, or an exact tuple keyset; no offset/result collections/query sessions. Applications configure a stable server-only cursorSecret (32+ bytes); no process-random or checked-in production fallback. Codec/protection is required whenever a successor is emitted. Recheck current authorization per page with query-local role resolution. Live traversal has no snapshot guarantee: changed/moved rows may require restart or fall behind consumed progress; unchanged inputs resume without skips/duplicates.

Budgets: one request scope covers planning probes, source traversal, membership/hydration, role/owner resolution and lookahead/refill. Logical source/lookup reads are bounded; drivers bound physical batches/retries. sourcePageSize defaults to 32 (hard fan-out cap 128), maxPageSize 1,000, maxSortCandidates 512, maxCandidates 10,000, maxBackendPages 256, maxCursorBytes 16,384. Memory is O(page size + exact bound + bounded Boolean source heads), never corpus-sized for a streamed plan. Native cursor lookahead rechecks eligibility before establishing a visible successor.

Demonstrated prerequisites: DynamoDB missing-order traversal ignored reverse direction; fixed without record changes. S3 reader assumed g1 while writer dependencies returned no generation before initialization, omitting ordinary occupancy/missing mutations. Writer now supplies the same initial-generation contract as the reader/other drivers. No record format changed. Native parity includes null/missing tails across memory/DynamoDB/S3; a regression simulates the old S3 omission and repairs it through existing ORM reindex + occupancy generation rebuild/activation. Existing persisted S3 generations affected by this omission require that maintenance rebuild before relying on complete optional native ordering. No live operations performed.

#429 focused verification: sparse ordered and multi-term conjunctions, 1,000-row dense resume under maxCandidates=96, large OR dedup, full compound/typed ties, tamper/key/type/role/order rejection, budget and non-advancement failures, canonical rejection refill, optional null/missing parity across all three index drivers, current inherited authorization between ORM pages, canonical no-index and NOT/text behavior, S3 maintenance rebuild, and bounded DynamoDB BatchGet retries pass. Final verification: 1,054 core + 58 native specs and all 6 DBX medium specs pass. Package/declaration build, full-source TypeScript checking, export validation, consumer install/type/import smoke, Astro/TypeDoc, demo API/IaC builds and git diff --check pass. The consumer smoke exercises the new source/codec contracts and complete order tuple and rejects the old scalar-order API. No production/cloud operations were performed. Implementation is published in PR #434.

Authorization-planning refinement: an allow-only universal-read proof gates value-dependent index pruning. With item/field/value-denied or unknown access, a canonical source authorizes each row before predicate-dependent planning; only eligible match identities count toward the exact-sort domain. This avoids a hidden-value existence oracle through differing index work or sort-limit errors. Native pruning is conservatively unavailable in those scopes unless a future source can advertise an authorized complete order; bounded exact sorting remains available, with an explicit limit. A new regression compares a hidden predicate value and an absent value: identical canonical work, zero predicate-index reads and identical empty terminal results. Current role inheritance is request-local and refreshed on each page; changing optimization safety may invalidate the previous plan.

## #429 delivery and next session

PR: https://github.com/resistdesign/voltra/pull/434 (bot-authored, against main). Implementation commit: e0a775381. All #429 checklist items are complete. The initiative plan remains active for #430 and #431; owner review/merge is external. No agent formal review, approval, merge, release or deployment was performed. Initial GitHub CI is pending at handoff.

After owner merge of #434, begin #430 immediately from updated main. Read this plan and #434 for the source/order/continuation contract. Reuse `CandidateSource`, `CandidateExecutionBudget`, verified canonical tuple membership and the single planner for subsequent relationship traversal; backend-specific relationship persistence and integrity/repair stay under drivers/. Implement native relational set primitives and Health integrity before cross-TypeInfo criteria in #431. No release between phases.

Next: owner review/merge of #434, then #430 from updated main.
