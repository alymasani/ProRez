# M16E: deterministic repository intelligence and sync lane

Status: **IMPLEMENTED, unit-tested (in-memory and fixtures). DB execution and live GitHub: BLOCKED.** No external AI is called anywhere in this lane. Code: `lib/repo-index/`, GitHub reads in `lib/github/client.ts`.

## Pipeline
tree (one commit) -> inventory + classify (path only) -> fetch/analyse allowed files within budget -> subsystems + edges -> immutable snapshot (`repository_snapshots`: `inventory` = files, `index` = per-file analyses + subsystems + edges, `manifests` = dependency/build observations, `limitations`, `stats`, `status` complete|partial, `branch`, pinned 40-hex `commit_sha`, `pipeline_version`).
Files from different commits are never mixed; reuse is by git blob sha (identical bytes by definition).

## Classification (path based, so excluded files are never fetched)
source, firmware, test, build, dependencies, infrastructure, ci, docs, benchmark, generated, vendored, sensitive, binary, other. `generated`, `vendored`, `sensitive`, `binary` and owner `excludeGlobs` are inventoried by path only: content is never fetched, stored or analysed. Remaining text goes through `redactSecrets` (line level) before any extraction, so secrets and `evil` script bodies cannot reach the index.

## Extraction capability matrix
| Area | Supported (regex, no execution) | Not supported |
|---|---|---|
| TypeScript/JavaScript | imports/requires, functions, classes, interfaces, types, enums, exported arrow consts, Express-style and Next route files, describe/it/test | path aliases (`@/x`) are not resolved to edges; JSX semantics; dynamic import with variables |
| Python | imports (absolute/relative), def/class/method, test_ functions, FastAPI/Flask routes | decorators other than routes, notebooks (`.ipynb`) |
| C/C++ | includes, function/struct/enum/class heuristics (column-0 definitions), ISR handlers, task functions, GoogleTest, Unity | macros that generate functions, templates, multi-line declarations |
| Embedded | `HAL_*_Init`/`MX_*_Init` peripherals, FreeRTOS/CMSIS-RTOS create calls, `FreeRTOSConfig.h` values, CubeMX `.ioc` MCU/IP/FreeRTOS flags, `platformio.ini` | linker script and assembly contents (inventoried only), DMA/clock topology |
| C# | using, class/interface/record/struct/enum, public methods, ASP.NET Http attributes, xUnit/NUnit/MSTest attributes, `.csproj` PackageReference | partial-class merging, Roslyn semantics |
| Go | imports (single/block), funcs/methods/types, `Test*`, net/http and gin-style routes, `go.mod` requires | build tags, generics detail |
| SQL / Prisma | CREATE TABLE/VIEW/INDEX/FUNCTION/TRIGGER/TYPE, ALTER TABLE, Prisma models/enums | dialect-specific procedural bodies |
| Infra/CI | GitHub Actions workflow name/triggers/jobs/`uses`/tool names in `run`, Dockerfile FROM/EXPOSE, compose services/images, Terraform resources/providers/modules, k8s `kind`, OpenAPI paths, proto services/rpcs, GitLab/Azure/Circle section names | Helm templating, run-script contents (deliberately not stored) |
| Manifests | package.json (deps + script NAMES only), requirements, pyproject, go.mod, csproj, Cargo, CMake targets/find_package, Makefile target names | lockfile contents (excluded as generated) |
Other languages (Java, Kotlin, Rust, Ruby, PHP, shell...) are inventoried and listed in `limitations`; no symbols extracted.

## What an observation means
Each observation has `kind`, short `name`, `evidence` (declared | present | referenced), a standing `caveat`, and a `ref` (path, blob sha, line) under the snapshot commit. Dependency = declared, not used. Test = present, not run or passing. Doc heading = documented, not implemented. CI step = configured, not run. No observation carries ownership or an accomplishment; the index never contains the words/fields of contributions. Ownership and accomplishments are M16F/M16G, after owner-confirmed identity and review.

## Subsystems
Signals in order: owner `subsystem_map` (explicit) > nearest manifest directory (package) > directory layout. Fallback `(root)`, mutual-dependency cycles, 3+ languages in one directory and single-file groups are flagged with `ambiguities` and `confidence: low`. Edges come only from imports resolved to a file in the same snapshot (relative TS/JS/Python/C includes, Go module suffix). `contentHash` = own files; `analysisKey` additionally covers the transitive dependency hashes, so dependents are re-analysed when a dependency changes.
Repository content never defines subsystems or limits: only owner-set `subsystem_map`, `exclude_globs` and `budget` are read.

## M16F contract
`RepositoryIndex` (types.ts) plus `selectSources(index, subsystem, {maxFiles,maxBytes})`: returns specific files (path, blob sha, line hints, reason) ranked by manifests/source/symbol density, so M16F fetches only selected blobs and cites `(commit, path, lines)`.

## Incremental analysis
Diff by content: added, modified, deleted, renamed (same blob at new path; observation refs are rewritten), unchanged. Branch change and force push are handled the same way (content cache, new commit). Bounded full rescan when: previous index missing/invalid/other pipeline version, or more than 60% of files changed. Subsystem results: added/removed/changed/affected-by-dependency. Removed code never deletes evidence: subsystem rows become `removed`/`stale`, snapshots are retained, contributions are untouched and receive a `source_changed` event for review.

## Sync lane
`lib/repo-index/{sync,prisma-store,worker}.ts`, started from `scripts/sync-worker.ts` only when `PROREZ_REPO_SYNC_ENABLED=true` (default off). Scheduled polling needs BOTH `PROREZ_REPO_SYNC_SCHEDULE=on` and `repositories.sync_interval_minutes` (null by default). Reuses the existing lease + `FOR UPDATE SKIP LOCKED` pattern; own table `repository_sync_jobs` because `workflow_runs` requires an application.
- Priority: manual before scheduled, then FIFO; one job at a time per worker process; sequential blob reads with an event-loop yield; max 3 attempts; back-off 1 min doubling to 1 h, `Retry-After` honoured; budgets only tighten hard ceilings (1500 files / 25 MB / 20k entries).
- One active job per repository (partial unique index); duplicate requests return the active job; scheduled keys are bucketed per interval.
- Execution-time checks: user is owner, repository `linked`, local-analysis consent, credential configured, cancel flag, and again before commit (excluded/disconnected mid-run => nothing is written).
- Commit is one transaction that verifies the lease. `last_synced_sha` advances only for a complete snapshot. A partial snapshot is stored, the job ends `failed` with `partial: ...`, no automatic retry.
- Health states (`auth_failed`, `access_revoked`, `not_found`, `rate_limited`) are written to the repository; unhealthy repositories are skipped by the scheduler until the owner acts.
- Interrupted jobs: expired leases are requeued, or failed after the maximum attempts.
Env: `PROREZ_REPO_SYNC_ENABLED`, `PROREZ_REPO_SYNC_SCHEDULE`, `PROREZ_REPO_SYNC_POLL_MS`.

## Residual risks
- Regex extraction is heuristic: false positives/negatives in symbols and routes; everything is labelled deterministic observation, never a claim.
- The git blob sha is SHA-1; a deliberate collision could make reuse return stale analysis. Acceptable for owner-selected repositories; a pipeline version bump forces re-analysis.
- GitHub tree truncation and rate limits yield partial snapshots (reported, never advanced).
- Secret filter is pattern-based: novel credential formats may pass; sensitive file names are never fetched, and only identifiers (not source text) are stored.
- Registration of repositories (linking UI, `repositories` rows) is M16H; today rows are created by tests only.
- `PROREZ_REPO_SYNC_ENABLED` on a database without the migration would error on every poll (logged, not fatal).
- Not executed: PostgreSQL adapter, SQL claim/recovery, real GitHub responses (e.g. tree entry shapes, blob encodings, branch names with slashes).

## Addendum (M16F/G)
The sync claimer now ignores `kind = 'analyze'` jobs, and the one-active-job unique index is per `(repository_id, kind)`, so a semantic analysis and a sync can coexist for one repository. Semantic analysis is documented in `M16FG_INTELLIGENCE.md`.
