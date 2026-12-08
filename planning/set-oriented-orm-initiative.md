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

## #429 — Ordered set execution and stateless pagination (review corrections complete)

PR: https://github.com/resistdesign/voltra/pull/434. Owner CHANGES_REQUESTED review of 6111548a3 on 2026-12-07 supersedes the previous encrypted continuation design. The earlier encrypted design and its completion claim were rejected; this section records the replacement and its independent verification. #430, #431 and then #433 remain future phases outside this review scope.

- [x] Record owner-required permanent position-only pagination and plan completion rules in AGENTS.md; reopen this phase.
- [x] Replace suspended execution cursors with strictly validated, inspectable logical positions; reconstruct plans and seek after the last authorized emitted tuple/typed identity. No nested buffers, offsets, selections or cross-request state.
- [x] Implement generic native seek for field/tie/missing, postings, occupancy and deterministic default identity order across supported capabilities. Explicit bounded exact fallback for nonseekable/independent orders; prove deep-page costs.
- [x] Remove cursor codec/secret API, crypto/error codes, env/IaC provisioning, examples and crypto-only fixtures throughout repository.
- [x] Enforce disclosure authorization for implicit primary identity and all boundary components; current access per request, adversarial cursor checks and narrowed sound DAC optimization proof, including owner/restricted scopes.
- [x] Add regressions for recursively position-only tokens/fresh instances, tiny pages/large batches, OR fan-out, sparse/dense/compound/default/native parity, ties/descending/nulls/occupancy, live mutation/revocation, adversarial boundaries and bounded deep-page reads. Retain text/operator, S3 repair/Health and DBX coverage.
- [x] Reconcile docs/examples/public exports/PR description with corrected contract and actual remaining restrictions. Run build, core/native, DBX medium, TypeScript, export/consumer, demo API/IaC/app and diff checks; finish every review item in this PR and record handoff.

Retained prerequisites: DynamoDB missing traversal must honor reverse direction. S3 writer must supply initial g1 generation consistently with its reader; existing affected indexes require ordinary ORM reindex + occupancy rebuild/activation. No new record format or live/cloud operation. Native verification must retain repair coverage.

Next: finish final checks and publish the corrected implementation in #434.

Review implementation decisions: v3 public tokens are exact-shape plain JSON `{version, query, after:{id,order}}`. The unsigned query ID contains only normalized public request criteria/type/order; ORM compilation, roles, schema, generations, physical fields and plan choices do not participate. No codec/config/secret/infrastructure is needed. Unknown keys, malformed tuples/IDs, excess bytes, wrong scalar types and query mismatches fail before traversal. Tokens grant no membership or authorization.

Each request rebuilds its planner. Native field/missing readers construct driver-local physical seek keys from the logical tuple/identity; text postings seek by typed ID. OR seeks every compatible child to the same boundary. Occupancy seeks inclusively to one criterion chunk's boundary sort cell and exclusively by typed ID within that tie. Merge heads and cell buffers are request-local closure values and are not serialized even into private source read receipts. Sources never survive a request. Memory canonical item/file and structured partition indexes maintain sorted keys with ordinary data mutations and binary seek; no corpus-sized sort is needed for a native memory seek.

Without a native identity/order capability, canonical DynamoDB scans and S3 file enumeration use bounded exact identity sorting, with no scan position crossing requests. Independent sparse/compound order also rereads its explicit bounded domain (512 default). Above the bound fail explicitly. Public positions default to at most 4,096 bytes; source/page/read/candidate limits remain shared and bounded. Deep-page cost tests cover memory/DynamoDB/S3 ties, ascending/descending/missing and occupancy, plus 16-child overlapping OR, independent fresh instances and tiny pages/large batches.

Disclosure policy: implicit primary identity is a required READ field, including TypeInfo and item/field/value DAC, regardless of projection. All predicate/order/identity access precedes Boolean evaluation and comparisons. The ORM rechecks the boundary's current canonical eligibility and tuple; missing, revoked or moved boundaries fail uniformly and require restart. Different roles receive only their current authorized set; no private role/scope metadata is exposed. Live rows moved behind progress can be missed and rows moved ahead can reappear; unchanged data resumes without skips/duplicates.

Optimization proof now considers actual referenced resources, so unrelated denials do not disable selective indexes. Independent native order is also permitted for sound prefix item grants in owner/restricted scopes when boundary fields cannot be denied; it never uses protected predicate pruning and verifies every candidate. A 640-record restricted and 320-record owner regression passes under maxSortCandidates=4/maxCandidates=96 with fresh services each page. Unknown/field-only grants or possible boundary-field denials conservatively require canonical authorized enumeration and bounded exact sorting; large independent sorts may be unsupported.

Native regressions currently pass for the corrected contracts, adversarial/revoked/denied primary/sort boundaries, actual memory/file/DynamoDB/S3 canonical paths, S3 rebuild/Health and scoped pruning. DBX fixtures now assert decoded position objects instead of hiding contents behind a constant. Final suite: 1,062 core + 58 native specs and all 6 DBX medium specs pass. Package/declaration build, full-source TypeScript, exports, consumer install/type/import smoke, Astro/TypeDoc, demo API/IaC and diff checks pass. The leftover consumer fixture reference was removed and the smoke rerun successfully against the final package.

Next: run final repository checks, audit all review items, and update the existing #434 PR.

Final affected-surface audit found that finite S3 file enumeration tested `files.length` before that array was populated, potentially reading beyond its requested page. It now stops on collected object contents, guards repeated/cycling continuations and bounds empty-page reads. The canonical driver conformance test now runs the actual S3 file adapter down to mocked SDK sends, checks a finite request uses one list page, and checks empty-page budget exhaustion; shuffled physical scans and exact-bound failures are retained. A sparse non-indexed compound regression scans 640 canonical records but sorts only four eligible matches within the exact bound.

Review implementation, verification and publication are complete in #434. No #430/#431/#433 work has started.

## #434 review correction delivery

Implementation commit: d121b9d54, pushed to the existing bot-authored #434 branch. The PR title and description now describe the actual position-only architecture, checked disclosure rules, driver seeks, concrete bounds/costs and all final checks. Every task assigned to this PR/review is checked and verified. The initiative remains active for later independent issues; owner acceptance and merge are external. No formal review, approval, merge, release, deployment or live-data operation was performed by the agent.

Final validation: 1,062 core + 58 native specs; 6 DBX medium specs; package/declaration build; full-source TypeScript; package exports and consumer install/type/import smoke; Astro/TypeDoc; demo API/IaC builds; git diff --check. All pass. Cursor snapshots are actual decoded positions, and the demo IaC has no change relative to main. Local Yarn used an empty NODE_AUTH_TOKEN only for configuration expansion; no credentials were read or persisted.

The owner can now re-review the corrected #434. After acceptance and merge, start #430 from updated main using this plan and #434, then #431 and the scheduled independent #433. No release between initiative phases. The full #434 checklist is complete; these later phases remain unchecked and out of this PR's scope.

Next: owner re-review/acceptance and merge of #434, then #430 from updated main.
