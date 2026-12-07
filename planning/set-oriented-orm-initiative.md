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

- [ ] #429 — Native ordered set execution and stateless pagination: https://github.com/resistdesign/voltra/issues/429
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
