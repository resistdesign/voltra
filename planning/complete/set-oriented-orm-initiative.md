# Set-oriented ORM initiative — completed through #429

**Status: closed.** The owner requested closure for #434 merge. All #428/#429 implementation and review checklists are complete, including the demo collection-scope correction. This file is the completed record for those phases; it does not claim completion of later issues.

**Current owner decision:** Caller-specific authorization belongs in application handlers. The final #434 review removes DAC entirely; older #428 notes are historical and must not be implemented again. #430/#431 retain static TypeInfo validation and integrity; #433 has no release gating.

Authoritative scope: #428 → #429 → #430 → #431. No release until all four are complete and the owner approves. #426 is complete and its plan moved to planning/complete/ with owner permission on 2026-12-07.

## #428 — Recursive criteria and authorization (historical; DAC superseded below)

- [x] Define and implement one recursive common criteria contract, validation and evaluation.
- [x] Integrate recursive compilation/execution and authorized canonical universe semantics.
- [x] Enforce TypeInfo/configured restrictions and DAC on every predicate, order and projection.
- [x] Update all callers, drivers, examples, exports and native JSON regressions.
- [x] Run build, specs, export/consumer and demo checks; review, commit, push and open focused PR.

Syntax: ordinary `{ fieldName: "age", operator: ComparisonOperators.GREATER_THAN, value: 18 }`; groups `{ and: [leaf, { or: [leaf, leaf] }] }`; unary `{ not: leaf }`. No relationship predicates until #431. Empty groups are rejected. Maximum depth 16, 64 leaves and 32 OR branches; malformed/unsupported operands fail explicitly. No parallel legacy syntax.

Access design: the visible universe contains only canonical items of the requested readable type with item READ access and readable values for every referenced predicate/order field. Unknown/denied field values exclude the item before Boolean evaluation, including OR/NOT. Static TypeInfo denials reject requests, including explicit projections. DAC uses existing role resolution, operation groups, owner prefixes and field/value paths. Selected fields never control predicate authority. Candidate indexes never grant access.

## Completed phase and future handoff

- [x] #429 — Native ordered set execution and stateless pagination: https://github.com/resistdesign/voltra/issues/429
Future work, outside the completed #434 scope: [#430 — Native relational set primitives and Health integrity](https://github.com/resistdesign/voltra/issues/430), then [#431 — Cross-TypeInfo criteria and ORM integration](https://github.com/resistdesign/voltra/issues/431). These issues are unimplemented and must be planned when started after owner acceptance/merge. #433 remains later deployed confirmation work with no release gating. They are not open tasks in this closed plan.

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

Historical handoff: after owner merge of #432, start #429 from updated main. Implement native ordered execution/stateless pagination before #430 and #431; do not release between phases. Keep this single active plan and update it with each merged issue's handoff.

## PR #432 owner review — service organization

Owner review: https://github.com/resistdesign/voltra/pull/432#discussion_r4832749056. Refactor the entire TypeInfoORMService file into the API-surface wrapper and utility functions in its component folder, preserving behavior and storage-driver isolation.

- [x] Move service contracts into the component folder and keep the public class as a thin API wrapper.
- [x] Extract implementation by responsibility: access/validation, drivers, observability, queries, indexing/mutation, maintenance, relationships and CRUD; use explicit shared context and typed function dependencies.
- [x] Verify public contracts, bound callbacks, observation behavior and authorization with existing specs, package/consumer checks and site/TypeDoc builds.
- [x] Update the same PR and record verification and review handoff here.

Historical handoff: owner re-review of #432, then #429 from main after owner merge.

Review implementation: TypeInfoORMService.ts now contains constructor/observer wiring and the 24 bound public methods (about 540 lines including public documentation, down from about 4,100). Its component folder holds the 26 unchanged public contracts in Types.ts, per-instance dependencies/state in ServiceContext.ts, and standalone utility modules for access, validation, queries/canonical evaluation, drivers, item shaping, CRUD, relationships, observability, index fields/mutations, descriptors, inspection, cleanup and schema reconciliation. Pure helpers stay context-free; stateful helpers take explicit typed context. Calls between public operations use the bound API reference to preserve nested observations. No implementation inheritance/mixins, runtime binding casts, new package exports, or backend-specific code were introduced.

Refactor audit: all 65 extracted function bodies match the original AST after normalizing explicit context/dependency calls; all 24 public method signatures and 26 public contract type declarations are unchanged. Existing 1,038 core and 58 native specs pass. Package/declaration build, exports and consumer smoke, all 6 DBX medium specs, Astro/TypeDoc, demo API and IaC builds, and diff checks pass.

Review delivery: pushed refactor commit bd097968a to the existing #432 branch and updated its PR description with the component organization and extraction audit. Full-source TypeScript checking also passes. The public wrapper is 539 lines; all prior behavior tests and package/site checks pass. Updated GitHub CI is pending at this handoff. The owner review thread remains available for the owner's re-review; no formal review or merge was submitted by the agent.

## #429 — Final architectural refinement (complete)

Owner review of 3ed66377f explicitly expands #434 and supersedes ALL earlier DAC instructions in this initiative. Voltra is a trusted server-side ORM: remove the entire DAC subsystem, with no replacement or compatibility layer. Preserve TypeInfo restrictions, independent route/auth/IAM/MCP/Health protection, data integrity, recursive criteria and position-only pagination. Earlier #428/DAC notes above are historical, not active requirements.

- [x] Reopen the plan and add the permanent application authorization boundary rule alongside existing pagination/isolation/readiness rules.
- [x] Add a complete type-qualified native identity universe using ordinary indexing infrastructure, including types without indexed fields; integrate mutations, external indexing, reindex, schema cleanup, inspection and safe Health repair.
- [x] Correct exact S3 inclusive occupancy-cell seeking and chunk termination for prefix strings, both directions, missing/null and absent cells; verify the physical encoding/list adapter.
- [x] Delete DAC modules, config/types/errors/context/operation groups, resource maps, caches and all active callers. Simplify CRUD, relationships, projection, query verification and generated routes; retain TypeInfo and integrity invariants and independent auth.
- [x] Simplify keyset resume to an untrusted logical position independent of prior-record existence, with current-record verification and static TypeInfo restrictions.
- [x] Add independent native regressions for 1,000-item default lists/no-indexed-field types, typed namespace isolation, bounded first/deep seeks, mutations and Health repair; S3 prefix counterexample; retained query/CRUD/relationship/route/Health controls and live boundary deletion/movement.
- [x] Reconcile active docs, examples, consumer exports, PR description and later-phase handoff; document broad generated route access, consumer breaking-change audit and rebuild requirements. Flag stale DAC issue text; do not implement later issues.
- [x] Run core/native, DBX medium, package/declarations, full TypeScript, export/consumer, Astro/TypeDoc, demo API/IaC/app and diff checks; audit removal and code-size simplification; complete every #434 task and return for owner review. All local verification and same-PR publication are complete; owner re-review remains external.

#430/#431 retain native relationship/Health/cross-type TypeInfo goals without DAC. #433 remains a later deployed E2E confirmation suite with clear output and no release gating; replace old DAC coverage with retained TypeInfo and independent API authorization/disclosure tests. Their existing issue text predates this decision and needs owner correction. No live operations, release, deployment, repair or consumer-repository changes in this PR.

Historical handoff: publish the completed final refinement to the existing #434 PR for owner re-review.

Implementation: typed structured writes now maintain a reserved per-type ordinary term membership, including no-user-index types; no canonical property, new record family or app config. Default and complement sources seek that partition through the same planner. Membership is included in mirrors/descriptors/schema fingerprints, retries, delete/cleanup/reindex, strong validation and canonical audit. Bounded ordinary-term maintenance also discovers orphan membership without a mirror. Health audit cursor version is now 2 and charges filtered term work; it drains bounded structured phases while budget permits. Strong-read capability is preserved by wrapped drivers.

S3 occupancy now point-reads the exact encoded boundary cell and continues strictly after its actual ascending/descending object key. There are no synthetic predecessor/high-value sentinels for inclusive cells. Chunk exhaustion terminates the stream and raw examined cells consume request budget. Prefix/empty/Unicode/numeric/tie/missing/absent-cell and fresh-instance regressions pass.

DAC implementation/config/context/errors/operation groups/role maps/caches/routes and dedicated tests are deleted. One service config and one common ORM API replace the former duplicate contracts. CRUD preserves only genuine indexing before/after reads; query verification uses one bounded canonical-match cache plus the last raw enumeration batch. Static TypeInfo query/relationship restrictions and independent route/Health auth remain. Logical positions no longer reread or require the boundary record.

Final verification: 1,026 core and 58 native specs, all 6 DBX medium specs, package/declarations, full-source TypeScript, exports/consumer smoke, Astro/TypeDoc, demo API/IaC and diff checks pass. Obsolete DAC-only cases were deleted; retained behavior has new static-query/relationship, logical live-position, 1,000-item universe/Health/partial-write and S3 prefix regressions. Native default pages assert at most two source reads, one canonical hydration batch, and no document-domain enumeration. Index-free update/delete assert zero redundant reads; indexed update retains two snapshot reads. No later-phase work or live/cloud/consumer operations.

Historical handoff: publish the verified implementation and reconcile the same-PR handoff.

Final boundary audit: live code and rebuilt declarations contain no DAC implementation/config/types/context or former client/base aliases. Generated routes retain explicit authConfig (default anyAuthorized), update-operator options, the same operation map and configured TypeInfo limits. Public synthetic demo and read-only Health/MCP boundaries are unchanged. The authorization migration document requires consumers to remove old configuration and audit raw/generated routes and trusted direct callers; no claim is made that outside applications are migrated.

S3 prefix tests exercise actual physical object-key list/StartAfter behavior for both directions, empty strings/Unicode, tied boundaries, absent cells and final missing values. Membership regressions run 1,000 plain records through memory/DynamoDB/S3 index adapters with test doubles (not live cloud), exact independent expected identities, cross-type string/numeric IDs, deletion resume, actual missing-term Health repair, mirror-less orphan detection/strong cleanup and injected derived-write failure/retry. Types with no user fields in the indexing registry are included in maintenance/schema fingerprints. No extra identity range records are written.

Code simplification: deleted the DAC core/helper modules and dedicated tests, configuration union, role caches/maps/proofs/context handlers and duplicate client API contract. The service remains a thin component wrapper; CRUD is 126 lines, query validation 44 lines and queries about 207 lines. One bounded eligible-record cache replaces overlapping clean/verified caches. Ordinary identity maintenance and S3 physical seek remain focused utilities inside the existing architecture. Implementation and same-PR publication are complete.

Final check commands: `NODE_AUTH_TOKEN='' yarn test` (1,026 core + 58 native), `yarn test:dbx:med` (6), `yarn build`, `yarn exec tsc --noEmit -p tsconfig.json`, `yarn test:exports`, `yarn test:consumer`, `yarn site:build:app` (including TypeDoc), `yarn site:build:api`, `yarn site:build:iac`, and `git diff --check` all pass (Yarn used the same empty token environment). The final added upsert lifecycle assertions also pass in the targeted TypeUniverse spec. Staged TypeScript changes include new regressions/helpers: 1,834 lines added, 5,243 removed, net 3,409 fewer lines. No workflow or IaC source edits.

Delivery: implementation commit `a0b42d0b4` is pushed to the existing bot branch and PR https://github.com/resistdesign/voltra/pull/434. The PR title/description now explain the complete final architecture, breaking consumer authorization audit, all-type rebuild, exact local checks and genuine index-free limitation. Every in-scope #429 review item is implemented and verified. Owner re-review/acceptance and merge are external; no formal review, merge, release, deployment or live repair was performed. This completed record hands off #430/#431 after owner acceptance and merge; #433 stays future confirmation work.

Historical handoff: owner re-review of #434.

## #429 — Demo collection-scope integration correction

Owner re-review requests one focused correction: share the existing demo persistence metadata contract across provisioning and ORM/indexing/maintenance/rebuild. Keep the full schema map for MCP, preserve provisioned projection collections, and retain generic ORM identity membership for every configured type regardless of tags.

- [x] Derive one demo persisted collection map and use it in ORM configuration/driver resolution/indexing, provisioning and rebuild; preserve inherited-persisted MCP projections and existing resources.
- [x] Add a focused regression for collection/descriptor/rebuild/provisioning agreement and non-persisted schema exclusion; verify demo API/IaC builds and unchanged generated resources.
- [x] Record checks, push the correction and update the existing PR for owner re-review.

Historical handoff: align demo storage consumers with the shared persisted collection scope.

Implementation/checks: `site/common/DemoCollections.ts` derives the shared map with the exact existing persisted-tag/string-primary provisioning predicate. ORM configuration, driver resolution, indexing, IaC tables/environment and occupancy rebuild consume it. `MCPDemoPerson` and `MCPDemoCar` retain inherited persistence and their provisioned collections; all nine full schemas remain for MCP and other non-storage consumers. Generic ORM behavior is unchanged. The new native JSON integration regression compares the actual generated template, table environment variables, driver acceptance/rejection, indexing fields, maintenance descriptors and rebuild scope against the four independently expected collection names. It constructs configuration only, performing no storage requests.

Verified: `NODE_AUTH_TOKEN='' yarn test` passes 1,027 core + 58 native specs; targeted DemoCollectionScope spec passes; `yarn tsc --noEmit -p tsconfig.json`, `yarn site:build:api`, `yarn site:build:iac`, `yarn site:build:demo-types` and `git diff --check` pass with the same empty token environment. Regenerated full schema JSON is unchanged. `cmp` confirms the entire generated IaC YAML is byte-for-byte identical to the pre-correction build, preserving all existing resources and table environment variables. No live calls, repair, deployment or #430 work.

Historical handoff: push this focused correction and update #434 for owner re-review.

Delivery: correction `06b98a8a0` is pushed to the existing #434 branch; the PR description records the scope alignment, retained projections/resources and regression/build results. All requested integration checklist items are complete. Owner re-review/merge remains external.

Historical handoff: owner re-review of #434.

## Plan closure

Closed at the owner’s explicit request after the final integration correction. All current-PR checklist items are complete and verified. Moved to `planning/complete/set-oriented-orm-initiative.md`; no active plan remains for #434. Later issue links above preserve the ordered future work without marking it implemented or making it a merge requirement for this PR. No product code or test expectations changed in this closure.

Next: owner merge of #434; plan #430 separately when started.
