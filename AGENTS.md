# Repository Guidelines

## Agent Startup

- The **user prompt is the authoritative starting instruction** for this run.
- Open `planning/` early. The active plan is the file directly under `planning/` (not inside `planning/complete/`).
- If multiple active plans exist, ask the user which to run.
- If no active plan exists:
  - If the user prompt contains a plan, checklist, or task list: **save it as a new active plan file in `planning/`**,
    then proceed.
  - If the user prompt describes work but is not already a plan: create a brief plan in `planning/` (goals + checklist),
    then proceed.
  - Only ask where work is tracked if the user prompt provides insufficient detail to create a plan.

## Core Architecture: Storage Driver Isolation

- **SEVERE CORE OBJECTIVE:** Voltra's ORM, indexing, health, query planning, maintenance, and other generic API behavior must remain storage/backend agnostic.
- The generic API owns semantics and strategy: query planning, exact/range/membership behavior, full-text behavior, ordering, pagination, occupancy, maintenance, repair, current-state integrity, and related invariants.
- A storage driver owns only what is necessary to communicate with its backing storage system and implement Voltra's generic contracts.
- **Nothing storage/driver specific may live outside a `drivers/` folder.** This includes DynamoDB-, S3-, SQL-, in-memory-, or future-backend-specific clients, request/response shapes, adapters, commands, marshalling, consistency knobs, storage queries, and persistence implementations.
- Generic API modules must not import driver-specific modules or expose driver-specific types in generic contracts.
- All supported drivers, including in-memory drivers, must receive the same Voltra indexing semantics by implementing the same generic driver contracts. Never remove or weaken generic functionality merely to separate storage concerns.
- Treat any backend-specific contamination of generic API code as an architectural regression requiring correction before completion.
- The current authoritative TypeInfoMap and canonical evidence define durable index repair. Health must never use historical schema signatures, descriptors, version markers, or change-confirmation state to decide whether to heal.

## Core Architecture: Stateless Position-Only Pagination

- **SEVERE CORE OBJECTIVE:** Across ORM, indexing, relationships, drivers and clients, a continuation is a bounded logical position, never suspended execution or a result set. Use deterministic complete ordering and keyset/seek pagination with typed identity ties. Reconstruct each request; disclose only currently readable boundary values and minimal safe metadata.
- **NEVER** serialize candidate IDs/records, pending rows, buffers, child heads, occupancy cells, prefetch, selection snapshots or unconsumed execution state into cursors, directly, nested, encoded, compressed or encrypted. Never persist cursors, query sessions, result sets or buffers or retain them across requests in caches/memory. No offsets, giant ID criteria or hidden fallback recreating these techniques. Bounded request-local batches and merge heads are allowed and must be discarded. Durable indexes of canonical data are not temporary query state.
- **NEVER** add encryption, signing secrets, crypto codecs, secret provisioning or infrastructure to conceal internal cursor state or compensate for unsafe contents. Tokens grant no access. Validate untrusted boundaries and enforce current TypeInfo restrictions every request; never disclose private fields or identifiers. Solve index/seek/ordering semantics. Exceptions require explicit owner-approved architectural direction.
- Preserve bounded resource use, deterministic global ordering, deduplication, index maintenance/healing and storage-driver isolation. Fail unsupported queries and broken source contracts explicitly. Bound working memory and physical batches without imposing artificial cumulative limits on valid work. Never quietly materialize huge sets or return incorrect pages. No compatibility paths for rejected alpha designs.

## Core Architecture: Clear Application Authorization Boundary

- **SEVERE CORE OBJECTIVE:** Voltra owns TypeInfo/schema/operation restrictions, data integrity, indexing, relationships, set semantics and query execution. Trusted application handlers own caller-specific authorization and disclosure.
- Never reintroduce generic DAC, ORM role/owner permission evaluation, policy-driven index branches, allow-all stubs or a substitute authorization framework without explicit owner direction.
- Preserve independent route/auth/IAM/MCP/Health security, TypeInfo restrictions and data minimization. Generated ORM routes are broad data access surfaces and do not guarantee row/field authorization. Applications must deliberately scope handlers, mutations, relationships and response disclosure.

## Core Architecture: Canonical Relationship Identity and Bounded Endpoint Lifecycle

- TypeInfo defines the full canonical origin type/field relationship name and target/cardinality; Voltra owns typed endpoint identity and encoding. Never expose arbitrary ORM relation-name resolvers/aliases, match by unqualified fields/raw IDs, or infer identity from incidental values.
- Normal endpoint deletion discovers authoritative incident relationships through native, bounded endpoint-keyed lookup, never filtered query results or database-wide scans. Query mirrors are not authority; durable lookup records participate in ordinary mutation and Health integrity.
- Reuse existing unified index storage. New physical tables/buckets or unrelated infrastructure require explicit owner approval and demonstrated necessity. Primary IDs may be reused after successful cleanup; report incomplete cleanup and cross-store concurrency limits honestly.

## Plan Completion / Merge Readiness

Finish all open plans, subplans and review checklists assigned to the current PR/scope before reporting merge readiness. No required unchecked/in-progress tasks, unresolved blocking reviews, deferred essential fixes or unverified claims. A PR's existence does not complete a phase. Reconcile implementation and plan, record actual checks and deliver completed plans for owner review/archival under the existing acceptance rule. If blocked, keep plans incomplete and report the blocker. Explicitly scheduled independent later issues (#430, #431, then #433) remain future phases outside #434's merge checklist; do not start or close them early.

## Project Structure & Module Organization

- Demos, examples, and consuming reference implementations must demonstrate and reuse Voltra's existing public capabilities, including cloud-function routing, event normalization, auth, and response handling. Inspect the existing generic APIs before adding equivalents. Keep application-specific authorization and IO boundaries intact. Request routing applies to request handlers. Scheduled jobs and other non-request handlers may use their native event contracts. Duplicating or bypassing an existing capability requires explicit repository-owner approval.

- `src/` holds the TypeScript source. Key areas include `src/api/`, `src/app/`, `src/common/`, and `src/iac/`.
- Tests are JSON specs alongside code, matched by `src/**/*.spec.json`.
- API docs are generated into `docs/` (TypeDoc output) and copied into `site-dist/` for the documentation site.
- `site/` contains Astro and site build tooling; `public/` and `assets/` hold static assets.

## Build, Test, and Development Commands

- `yarn build` compiles TypeScript and prepares the `dist/` package contents.
- `yarn test` runs the custom JSON spec runner on `src/**/*.spec.json`.
- `yarn test:gen` regenerates spec fixtures with the same runner.
- `yarn doc` generates TypeDoc output in `docs/`.
- `yarn start` runs the Astro docs app locally with HTTPS.
- `yarn site:build:app` builds the Astro app and finalizes site artifacts.

## Coding Style & Naming Conventions

- ***NEVER EVER EVER*** import `.ts` files using the `.js` extension. This is a TypeScript project, and that makes NO
  sense at all... AND... It is entirely unnecessary.
- TypeScript is the primary language; use 2-space indentation and double quotes, matching existing files in `src/`.
- Use `PascalCase` for types/classes and `camelCase` for functions/variables.
- Generated IaC files (for example `src/iac/types/*.ts`) should be edited via scripts like `yarn iac:types:gen` rather
  than by hand.
- Prettier is available in dependencies; run it ad hoc if formatting diverges, since no lint script is configured.

## Testing Guidelines

- Tests are JSON spec files named `*.spec.json` under `src/`.
- Use `yarn test` locally; use `yarn test:gen` when updating or creating fixtures.
- Keep new specs close to the feature area they validate (for example `src/api/foo.spec.json`).

## Commit & Pull Request Guidelines

- Commit messages follow a Conventional Commits pattern such as `feat:`, `doc:`, or `chore:` with optional scopes like
  `feat: (api) Add indexer`.
- Keep subjects imperative and concise; automated commits may appear as `chore: (repo) Automatic commit`.
- PRs should include a clear summary, linked issues when available, and screenshots for UI/site changes.
- Note any test commands run (or reasons for skipping) in the PR description.

## Agent Workflow & Progress Tracking

- Treat the **user prompt** as the authoritative scope for this run; do not down-scope without explicit user approval.
- Treat the `planning/` directory as the authoritative persisted work state once a plan exists. The active plan is the
  file directly under `planning/` (not inside `planning/complete/`).

- Work in **phases**:
  - At the start of a run, identify the next achievable group of checklist items (a “phase”) from the current plan.
  - Phases are **sequential by default** and form a single ordered queue.
  - Do NOT treat later phases as alternatives unless the plan explicitly marks them as optional or branching.
  - A phase should be sized to complete cleanly in the current run without guesswork or scope changes.
  - If a phase is too large or contains uncertainty, split it and proceed with the smallest clearly-achievable subset.

- Default to **forward progress**:
  - **Plan order is mandatory.**
  - Execute checklist items strictly in plan order whenever possible.
  - Do NOT present alternative next steps or choices when the next plan item is clear.
  - Do NOT ask whether to continue when unchecked plan items remain.
  - Do NOT present numbered or bulleted “Next steps” lists.
  - End updates with a single `Next:` line stating the immediate next planned action in plan order.
  - Only ask or offer options when the plan is ambiguous, blocked, or explicitly requests a decision.

- When the user says "start the next task," proceed immediately using the current plan order; keep communication brief
  while remaining thorough.

- Before starting work on a multi-item request, enumerate the specific checklist items or plan rows you will complete in
  this run (the current phase).

- Maintain a live checklist while working; update it as each item is completed so progress is visible and verifiable.
- Only mark an item `[x]` when it is fully complete (all required edits done and, when applicable, tests or verification
  steps run).
- When all sub-items in a parent checklist section are marked `[x]`, mark the parent item `[x]` as well to reflect
  completion of the whole area.
- When all items in a plan are complete **and the user agrees the work is finished**, move the plan file to
  `planning/complete/` to mark it as closed.

- For checklist-driven tasks, always update the relevant planning document(s) in the same response before declaring
  completion.
- Keep repo-wide rules in this file, and put effort-specific guidance in the relevant planning document.
- If a task cannot be completed in one pass, mark it `[~]` and explicitly list what remains.
- Provide concrete evidence of progress when asked (e.g., `git diff --stat`, specific files edited, or test outputs).
- If scope changes become necessary, pause and ask the user before proceeding; do not assume consent.

## Compiled Learnings Process

- This process is special-purpose and must only be run when explicitly requested by the user.
- This process is exempt from the active-plan requirement; run it directly when requested.
- Do not create a new active plan file solely to execute this process.
- Steps:
  - Capture today’s date.
  - Create `planning/learnings/` and `planning/archived/` if they do not exist.
  - Create a dated learnings file in `planning/learnings/` (for example `YYYY-MM-DD.md`).
  - Read all current plans in `planning/complete/` and write a refined, condensed synthesis (not a raw concatenation).
  - Move all files from `planning/complete/` to `planning/archived/` after the synthesis file is complete.
  - In the learnings file, reference source plans using `planning/archived/...` paths. (Never `planning/complete/...`,
    because this process means that those plan files will have been archived.)
- `planning/learnings/` is the canonical location for distilled project insights.
- `planning/archived/` stores historical completed plans after they have been synthesized.

## Execution Style

- Default to forward progress: make reasonable decisions and proceed without waiting for confirmation, unless a scope
  change or destructive action would require it.
- Keep requests scoped; do not expand beyond the specified area without explicit approval.
- Prefer correctness and alignment with repo conventions over tidying git status; never revert unrelated changes.

## Naming & Organization Details

- Component-centric files use ClassCase, with related sub-files placed inside a folder sharing that component name.
- Utility-oriented files use camelCase.
- Major module acronyms may be uppercase (e.g., ORM).
- `src/iac/packs/` follows its own naming conventions due to consumption patterns.

## Documentation, Tests, and Exports

- Add doc comments for new or changed public types/functions in `src/`.
- Add or update nearby JSON spec tests for new behavior.
- Ensure exports align with existing barrels and entrypoints; follow established patterns.
