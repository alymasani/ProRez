# ProRez: shared context for AI agents

**Read this first.** It is the fast, current summary so you don't have to scan the repo.
**Keep it updated:** whoever changes something listed here (status, commands, env, architecture, rules) edits this file in the same session. Bump "Last updated". Keep it short; link to detail instead of copying it.

Last updated: 2026-11-25 by Claude (**Milestone 5 final acceptance: 4/4 milestones live, AI planner and independent review live, stopped at the GitHub publication approval checkpoint**; 11 Project Builder defects fixed).

## What ProRez is
A personal career platform: discovers Canadian entry-level software jobs (co-op, intern, new grad), matches them to the owner's skills, tracks applications, and alerts via Telegram. Single owner, run from a desktop. The app lives in `apps/web` (run all commands from there).

Stack: Next.js 16 (App Router, Cache Components, `proxy.ts` instead of middleware), React 19, TypeScript, Prisma 7 + `pg` adapter, PostgreSQL 17, Vitest, Playwright. Next 16 differs from older versions: see `apps/web/AGENTS.md` and `node_modules/next/dist/docs/`.

## Milestones
| Milestone | What | State |
|---|---|---|
| 1-2 | Dashboard, Postgres persistence, search profiles, matching, applications | Done |
| 3A | ATS APIs: Greenhouse, Lever (US/EU), Ashby, SmartRecruiters | Done |
| 3B | Background worker, PostgreSQL leases, safe job expiry | Done |
| 3C | Board discovery (Tavily search), ownership checks, review queue | Done |
| 3D | Workday + generic careers pages (JSON-LD, sitemap, HTML, Playwright fallback), URL importer | Done |
| 3E | BambooHR, Taleo, SuccessFactors, Avature (+iCIMS, mostly robots-blocked); job freshness/revalidation; source-health panel | Done |
| (Codex) | Canadian career-source manifest: `docs/canadian-career-manifest.md`, `lib/discovery/career-manifest.ts`, `scripts/career-manifest.ts` | Done by Codex, uncommitted |
| 4A-4C | Accounts/Supabase Auth, private documents, Master Skills, recommendations, Telegram | **Done and deployed to Supabase (2026-11-24)** |
| 5A-5F | AI Portfolio Project Builder: gap analysis → proposals → blueprint → sandboxed agent build → QA gate → GitHub publication + portfolio + Telegram | **Implemented and live-accepted end to end (4/4 milestones, AI planner, independent review). Stopped at the GitHub publication approval checkpoint (not published).** |

## Milestone 5: AI Project Builder (2026-11-25)
Docs: `apps/web/docs/MILESTONE_5_ARCHITECTURE.md` (design and security), `apps/web/docs/MILESTONE_5_PROGRESS.md` (resume log). Code: `lib/projects/`, `app/projects/builder/`, migration `20261220000000_milestone5_project_builder` (11 additive tables with RLS, an immutable-approved-blueprint trigger, one active execution per build, and an outbox type `project_published`).
- **5A** `gap.ts`: reuses the recommendation engine's deterministic extraction. Evidence classes: direct, strong transfer, partial, missing from evidence (not recorded ≠ gap), confirmed gap, unknown. Non-project-remediable items (degree, years, certification, clearance, authorization, seniority). Gap priorities. Cached by (job hash, profile version, evidence hash, schema version). No model calls.
- **5B** `archetypes.ts` (10 curated substantial projects, no CRUD or to-do apps) plus `ideation.ts`: rubric 25/25/20/15/10/5 (configurable); novelty against your experiences and projects with a near-duplicate flag and an override; feasibility (paid services, hardware, avoided tech); diverse top-N. Planner `local` (default, free) or `claude-code` (headless, zod-validated, queued to the worker).
- **5C** blueprint schema and validation (dependency order and cycles, tests and acceptance criteria per milestone, requirement trace); versions; approval records scope, technologies, network permission and repository destination, then makes the blueprint immutable.
- **5D** `runner.ts` in the desktop worker: leased claim (one execution at a time), heartbeat, cancel and pause, recovery from the last verified commit, per-milestone author → commit → sandbox install/build/test → bounded repairs (`PROREZ_PROJECT_MAX_REPAIRS`=2).
  - **Agent:** Claude Code headless, file tools only (Read/Write/Edit/Glob/Grep), `dontAsk` with a `./**` allowlist, no settings or MCP, stripped environment (HOME/PATH/USER/LANG only), per-call budget and timeout. Verified: a read outside the workspace was denied.
  - **Generated code runs only in Docker:** `--network none` (registry only for an approved install step), no capabilities, no-new-privileges, non-root, read-only root, memory/CPU/PID limits, workspace-only mount, `docker kill` on timeout. Verified empirically. Without Docker it fails closed.
  - Workspaces live in `~/ProRezWorkspaces/<build>/<execution>` (git, hooks off).
- **5E** `qa.ts`: test-summary parsers (vitest/jest/pytest/go/cargo/node:test); a secret scan, including the literal values of ProRez's own secrets; unsafe-code patterns; hygiene; requirement trace. Gate: passed / with warnings / needs repair / failed / awaiting human review. Failing tests never pass; zero detected tests require a human.
- **5F** `publish.ts` + `github.ts`: `gh` CLI with your OAuth login (no tokens in URLs; `gh auth git-credential` helper). Approval is a typed `owner/name` bound to the reviewed commit; secrets are re-scanned before push; private by default; owner or org-admin checked; pre-existing repositories not created by ProRez are refused; idempotent and resumable. Accepting a project records an `experiences` row (`source=project_builder`) and **unverified** skill evidence; proficiency is never changed. Telegram: `project_*` outbox events (deduped) and a read-only `/projects` command; no approvals from Telegram.
- UI: `/projects/builder` and `/projects/builder/[id]`; "Build project for this job" on job pages.
- Cost: `project_ai_usage` ledger with `PROREZ_AI_DAILY_BUDGET_USD` (5) and `PROREZ_AI_MONTHLY_BUDGET_USD` (40); nothing AI runs on page load.
- **Live acceptance (2026-11-25, Supabase):**
  - Rivianvw "Software Engineering Intern – Embedded Platforms" job; gap: Security engineering; the local planner chose the dependency/secret scanner (Node); standard tier; milestone 1 only.
  - Claude Code (sonnet) wrote 31 files. The first sandbox build failed (U+2028 in a regex), one repair fixed it, and the sandbox ran 34/34 tests passing. Quality gate passed (bounded run noted). Cost $1.13; 6 Telegram updates delivered; 0 permission denials.
  - The build awaits your review: build `bb188a7b-…`, workspace under `~/ProRezWorkspaces/bb188a7b-605b-4ca0-9c67-8865999a1a34/`. **Not published** (repository destination approved as alymasani/prorez-live-acceptance-scanner, private, pending your publication approval).
- **Final acceptance (2026-11-25):**
  - **Execution:** the scanner project completed all 4 milestones via `continueBuild` (milestone 1 was not regenerated), then a final-gate repair. Every milestone passed in the sandbox on its first attempt. A real sleep crash mid-milestone 4 was recovered from the verified m3 commit. Final repository: 67 files, HEAD `2fb8233` = verified commit, **142/142 tests**.
  - **Independent check (mine):** a fresh `npm install`, clean build and 142/142 tests on a copy; CLI checks with real OSV data (lodash HIGH and django MODERATE found, out-of-range left-pad not flagged, secrets masked, valid SARIF 2.1.0 with no key leak, `--fail-on` thresholds, exit 2 on a bad database).
  - **Independent AI review** (read-only claude-code, $0.64): 5/5 acceptance criteria met; outcome downgraded to *passed with warnings*. It found **security defects in the generated scanner**:
    - an unmasked secret echo via the requirements parser;
    - `--output` and a single-file target follow symlinks;
    - fail-open exit-0 paths;
    - a NUL-byte bypass;
    - the CI allowlist comes from the PR branch, and Actions are tag-pinned.

    It also flagged weak workflow and long-line tests, a hand-written SARIF schema subset, and three inconsistent directory walkers. **Not fixed: recommend a targeted repair before publishing.**
  - **AI planner, live** (Acceldata co-op: Kubernetes/Spark gaps): ideation $0.08 / 41 s; rubric 84.6 / 82.1 / 82.1 versus local 59.4 / 46.6 / 45.4; all three AI proposals target both gaps (5–6 requirements each). Blueprint $0.21 / 117 s: 9 milestones, 9 decisions, 39 test-plan items, a full trace. But the proposals depend on Spark/Kafka/kind/Ollama, and the blueprint mixed Java/Gradle into a `python` runtime, which is unbuildable.
  - **Cost:** agent $4.30 recorded (m1 1.13, m2 0.98, m3 1.02, m4 0.98, final repair 0.20); planner $0.29; review $0.64; total **$5.23 recorded**. Unrecorded: the m4 call interrupted by sleep and the first timed-out review (killed calls report no usage).
  - **Publication checkpoint:** `alymasani/prorez-live-acceptance-scanner`, private, commit `2fb8233`, `awaiting_approval`. The name is free on GitHub, `gh` is logged in as alymasani, there is no LICENSE, and the secret scan is clean. A Telegram notice naming the commit was sent. **Not published.**
  - **Defects fixed this pass:**
    - `continueBuild` (partial builds could not resume), which discards a stale publication review and blocks continuing while a publication is approved;
    - failure paths outside the repair loop now notify Telegram;
    - the CLI JSON Schema (zod's draft-2020-12 header was rejected by Claude Code, so the AI planner never worked);
    - unrelated local proposals (zero matched requirements) are filtered out;
    - a heavy-infrastructure feasibility penalty;
    - `sandboxCompatibility`: multi-runtime blueprints are flagged and approval is blocked; the AI prompt now limits it to one toolchain;
    - a final-gate bounded repair loop;
    - a `preparing_workspace → testing` transition, so final-gate-only runs no longer leave the build stuck;
    - accurate resume and "re-running final gate" messages using the effective milestone count;
    - the publication notice dedupe key now includes the commit;
    - an independent review module, task and UI (`lib/projects/review.ts`);
    - a configurable review timeout.
  - **Remaining limits:**
    - Inaccurate "milestone 5 of 4" message delivered once, before its fix.
    - Usage of killed AI calls is unrecorded.
    - The local archetype library cannot cover JVM/Spark-style jobs.
    - Reviews take 2+ minutes and need a 20-minute timeout on this machine.
- Supabase backup before the M5 migration: `~/ProRezBackups/supabase-pre-m5-2026-11-24/` (restore-verified).
- Fixed this session: the worker DB pool now sets `maxLifetimeSeconds: 300` (`lib/db/client.ts`) after the cloud worker reused dead pooler connections for about 12 h; `turbopackIgnore` hints; lockfile committed into the verified state.
- Known limits:
  - Codex is not installed, so there is no adapter.
  - The AI planner (`claude-code`) was live-run on 2026-11-25 (see Final acceptance); its proposals tend to need heavy infrastructure.
  - GitHub publication is tested with a fake client only.
  - No ProRez link in Telegram while `PROREZ_PUBLIC_URL` is unset.
  - The agent cannot run code itself (by design); all execution is ProRez-side.
  - Docker Desktop must be running on the desktop.
  - A stale `.next/lock` from a killed build stalls later builds: delete it when no build is running.

## Cloud deployment state (2026-11-24, after cutover)
**Supabase is now authoritative.** Cutover approved by the owner and run with the guarded tooling:
- Final backup `~/ProRezBackups/prorez-2026-11-24-final/` (taken with 0 sessions on the source; verified by isolated restore `prorez_final_restore`), Storage backup `~/ProRezBackups/prorez-storage-2026-11-24-final/` (0 documents). Pre-cutover cloud env copy: `~/ProRezBackups/env.supabase.local.pre-cutover.bak`.
- `db:maintenance cutover --confirm` (write freeze) restored `public` and verified it against the inventory; `migrate deploy`: nothing pending (16 migrations); `harden --confirm`: RLS on all tables, no anon/authenticated grants (anon previously had default grants on every table); storage-restore verified.
- Independent reconciliation: 51/51 tables identical (3,036 rows; row counts + per-row content digests, UTC).
- Owner sign-in verified (Playwright Chromium; Safari rejects Secure cookies on http). `PROREZ_ADOPT_LOCAL_OWNER` adopted the local owner UUID `…0001` and is now **false**. Unauthenticated requests redirect to /login. Cross-session persistence verified by the owner.
- **Local `prorez_dev` is frozen/stale (rollback source only)**: do not run `npm run dev:all` against it for real work, or writes will diverge. Rollback = stop web:cloud/worker:cloud, then `npm run dev:all`; reconcile cloud writes made since 09:13 UTC 2026-11-24.
- Run the cloud stack with `npm run web:cloud` + `npm run worker:cloud` (one worker only). `web:cloud` now uses `scripts/with-env.mjs` (Next rejects `--env-file` in NODE_OPTIONS).
- `.env.supabase.local` now sets `PROREZ_TELEGRAM_ENABLED=true` and **`PROREZ_DISCOVERY_ENABLED=false`**: the worker's `dotenv/config` would otherwise inherit discovery + the Tavily key from the local `.env`. Enable deliberately if scheduled discovery is wanted.
- Telegram: chat link carried over; the cloud worker polls; live on Supabase: a real best-match alert + a test alert were delivered and persisted (sent, delivery attempts ok); Dismiss (live tap) persisted as recommendation feedback; Why-this-matches replies delivered; Save verified live earlier and via the same code path on Supabase. `PROREZ_PUBLIC_URL` still unset (View job opens the employer page).
- PolicyMe, PointClickCare, Magnet Forensics registered on Supabase via `registerCandidate` (automatic, ownership-verified; companies linked by verified domain); first syncs succeeded.
- Master Skills imported from the owner's master resume (73 skills: 67 user_confirmed, 6 limited-exposure unverified; `?` skills skipped; 17 experiences; 64 evidence links, 29 confirmed). Catalogue extended 60 → 102 skills (`lib/skills/catalog.ts`, sync now additive), `ANALYSIS_VERSION` 3. Recommendations refreshed: 1 best, 1 transferable, 24 growth. Work authorization / clearance preferences are NOT set (owner to choose in Recommendation preferences).
- Secrets: the DB password was pasted in chat earlier: **rotate it** (then update both URLs in `.env.supabase.local`).

## Board reliability pass (2026-11-24)
Details: `apps/web/docs/BOARD_RELIABILITY_AUDIT.md`. (Superseded: cutover has since run, see above.) Private Storage verified live. Telegram is linked to the owner's chat **on the local DB** (alerts now have Save/Dismiss/Why/View/Apply buttons); the regular worker still has Telegram off (`.env` has no `PROREZ_TELEGRAM_ENABLED`). Boards page: 10-per-page server pagination (`?boardsPage`, `?runsPage`), overlap checker `lib/boards/overlaps.ts`, board editing (name/interval only), `npm run board-audit` (read-only queue classification). Gate: lint, tsc, 436 unit, 182 DB, build, e2e 118 fixture / 140 DB / 3 render all pass.

## Milestone 4 deployment history (pre-cutover notes; cutover now done, see above)
Goal: move data to Supabase, run worker against it, enable the real Telegram bot (`@ProR3zbot`, long polling).

Done and verified (2026-11-24):
- Local DB inventory, backup (`~/ProRezBackups/prorez-2026-11-24/`, mode 700), and an isolated restore (`prorez_20261124_restore`) that matches the inventory exactly. Prisma status on the restored copy: 16 migrations, nothing pending. App-layer reads match the source (77 jobs, 9 applications, 37 boards, 18 companies).
- Storage backup (`~/ProRezBackups/prorez-storage-2026-11-24/`) ok (no documents exist yet). PostgreSQL 17.12 client installed via Homebrew (`/opt/homebrew/opt/postgresql@17/bin`; set `PROREZ_PG_BIN_DIR`).
- Tooling added: `cutover`/`harden` refuse remote URLs without verified TLS; `db:maintenance harden` (Data API hardening); `npm run web:cloud` / `worker:cloud` (load `.env.supabase.local` + worker-only `.env.worker.local`; fail closed if empty). Gate on 2026-11-24: lint, tsc, 423 unit, 164 DB tests pass; e2e not re-run after these script-only changes.
- Supabase network: DNS ok, pooler ports 6543/5432 open, TLS 1.3 works. **TLS needs Supabase's CA file** (system CAs fail with `SELF_SIGNED_CERT_IN_CHAIN`). Use `sslmode=verify-full&sslrootcert=/path/ca.crt` in the URLs (supported by installed `pg-connection-string`).

Live check 2026-11-24: DB URLs filled; verified-TLS connect to Supabase OK (PostgreSQL 17.12, `public` empty, role `postgres`). CA saved at `~/.prorez/supabase-ca.crt`. The DB password was pasted in chat, so rotate it after cutover.

Keys + owner email filled and verified live (publishable 200; secret key admin API ok). Private bucket `prorez-documents` created. Owner Auth user alymohammed.masani@ucalgary.ca exists and is confirmed. Telegram token stored in .env.worker.local (getMe not yet verified; Telegram returned 429).

Still blocked on the owner: `.env.supabase.local` still has `SUPABASE_PUBLISHABLE_KEY`, `SUPABASE_SECRET_KEY`, `PROREZ_OWNER_EMAILS` empty, and `.env.worker.local` has `TELEGRAM_BOT_TOKEN` empty. Also needed: a confirmed Supabase Auth user, a private `prorez-documents` bucket, the Supabase CA cert, rotated (not previously disclosed) secrets.

Next steps, in order: fill the secrets → connectivity + destination checks (empty `public`, PG version vs 17) → Data API hardening (see Gotchas) → **owner approval checkpoint** → cutover (`db:maintenance cutover`, write freeze, storage restore) → worker on Supabase → Telegram link + live test.
Details: `docs/SUPABASE_SETUP.md`, `docs/MILESTONE_4_PROGRESS.md`, `docs/MILESTONE_4_REPORT.md`, `docs/MILESTONE_4_ARCHITECTURE.md`.

## Commands (from `apps/web`)
- `npm run dev:all`: web (127.0.0.1:3000) + worker together. `npm run dev` / `npm run worker` separately. `npm run worker -- --once | --revalidate`.
- Checks: `npm run lint`, `npx tsc --noEmit`, `npm test`, `npm run test:db`, `npm run build`, `npm run test:e2e`, `npm run test:e2e:db`, `npm run test:e2e:render`, `git diff --check`.
- DB: `npm run db:up` (Docker; Docker Desktop must be running), `db:deploy`, `db:status`. Discovery: `npm run discovery -- run|status|import`.
- Ops tooling: `npm run -s db:maintenance -- inventory|backup <dir>|restore-verify <dump>|cutover <dump> --confirm|storage-backup <dir>|storage-restore <dir> --confirm`. Use `npm run -s` (plain `--silent` is passed to the script). With Docker Postgres set `PROREZ_PG_DOCKER_CONTAINER=prorez-postgres-1` (no local `pg_dump`). `restore-verify` needs `RESTORE_DATABASE_URL` pointing to an empty loopback DB whose name **ends in `_restore`**.
- Cloud: `npm run web:cloud`, `npm run worker:cloud` (never `dev:all`, which is local). `npm run -s db:maintenance -- harden DIRECT_URL [--confirm]`. Runbook: `docs/SUPABASE_SETUP.md`.
- `npm run board-audit [-- --rows|--json]`: read-only Needs Attention / duplicate classification.
- Project Builder runs inside `npm run worker:cloud` (disable with `PROREZ_PROJECT_BUILDER_ENABLED=false`). Settings:
  - providers and models: `PROREZ_PLANNER_PROVIDER=local|claude-code`, `PROREZ_AGENT_MODEL` (sonnet), `PROREZ_CLAUDE_BIN` (auto-detected from the VS Code extension);
  - workspace: `PROREZ_WORKSPACE_ROOT`;
  - limits: `PROREZ_PROJECT_MAX_REPAIRS`, `PROREZ_AGENT_CALL_BUDGET_USD`, `PROREZ_SANDBOX_*`.

  Tests never call real AI or GitHub: there is a fixture agent (test databases only) and a fake GitHub client; Docker is required for the DB end-to-end tests.
- Live site evaluation is opt-in: `PROREZ_LIVE_EVAL=1 npx tsx scripts/compat-eval.ts`.

## Environments and config
- `.env.worker.local` holds only `TELEGRAM_BOT_TOKEN` (worker-only, gitignored).
- `.env` = **local** dev DB (`prorez_dev` on 127.0.0.1:5433). `.env.supabase.local` = cloud settings (gitignored, mode 600). Nothing loads the cloud file automatically. `dotenv` never overrides variables already in the environment, so launching with cloud vars set wins over `.env`. Never merge the two files.
- Test DBs must end in `_test`/`_e2e` (guards in `lib/ats/http.ts` `isTestDatabase`). Fixtures transport and live search are blocked on test DBs.
- `PROREZ_AUTH_MODE`: `local` (default; implicit owner, loopback-only writes) or `supabase` (sessions, owner email allow-list `PROREZ_OWNER_EMAILS`, same-origin writes). `PROREZ_WRITE_FREEZE=true` makes all writes read-only (cutover).
- `prisma.config.ts` prefers `DIRECT_URL` over `DATABASE_URL`, and `db:maintenance backup` also prefers `DIRECT_URL`. Setting a cloud `DIRECT_URL` in the shell retargets both. Remote `migrate deploy` needs `PROREZ_ALLOW_REMOTE_MIGRATIONS=true`; `migrate dev/reset` and seeds are loopback-only.
- Never print or commit secrets. Never run reset/seed/`migrate dev` against anything but loopback.

## Architecture in one screen
- Pages read through `lib/data.ts` (`repository()`, which calls `requireOwner()` in supabase mode). Writes are Server Actions that start with `requireMutationAccess()` (`lib/auth/`).
- One table of "career sources": `employer_boards` (provider + canonical token), synced by one pipeline `lib/ats/sync.ts` using adapters in `lib/ats/providers/`. New sources go through discovery (`lib/discovery/`) → verify → register, or the URL importer (`lib/careers/importer.ts`).
- Worker (`scripts/sync-worker.ts`) has independent lanes: board syncs, discovery, job revalidation, Telegram polling/outbox. All coordination is PostgreSQL (`FOR UPDATE SKIP LOCKED`, leases).
- Completeness rule: a source may expire jobs by absence **only** from a provably complete snapshot; otherwise job-level revalidation (two strong closure signals ≥24 h apart) decides.
- Personal Milestone 4 tables carry `user_id`; legacy personal tables belong to the single instance owner.
- Documents: immutable versions (DB trigger), private storage (`local` dir or private Supabase bucket).
- Recommendations: deterministic requirement extraction + explainable heuristic (no probabilities). Telegram: single-use link tokens, durable outbox with dedupe keys.

## Gotchas
- Use `.mts` for throwaway scripts that use top-level `await` (tsx runs `.ts` as CJS). Put scratch scripts in `apps/web/scripts/.tmp/` and delete them.
- `_prisma_migrations` has one `rolled_back` row (the failed first attempt of `20261120000001_career_sources`, re-applied cleanly). Benign.
- Supabase Data API: `public._prisma_migrations` has no RLS and anon/authenticated roles may hold default privileges. Plan: a hardening step after restore (enable RLS there; revoke anon/authenticated grants), then verify with `has_table_privilege`.
- `cutover` rejects port 6543 (transaction pooler); use the 5432 session pooler/direct URL. `pgTool` in `scripts/db/maintenance.ts` uses libpq `sslmode=require` (encrypted, **not verified**) unless the URL says otherwise; pass the CA for verification.
- Four old `prorez_*_restore` scratch DBs exist in local Docker from earlier sessions; harmless, not mine to delete unasked.
- Test suites rebuild their own DBs; run `npm run test:db` and the Playwright DB suites one at a time (they share databases).
- Web search results from Tavily cost credits (1 per query); default budgets are in `.env.example`. Tests never spend them.

## Working rules (set by the owner)
- Do not commit or push unless asked. Do not reset or delete existing data. Destructive or production steps need explicit approval (the Supabase cutover has a mandatory approval checkpoint).
- Don't edit the root `README.md` unless asked. Don't disturb other running dev processes. Codex edits this repo concurrently: don't overwrite its files; `git status` shows uncommitted work from both.
- Report results truthfully: don't claim tests passed or live steps succeeded unless run.
- Update this file when you finish meaningful work.

## Where things are
`apps/web/docs/` has the detail: `career-sources.md`, `discovery.md`, `ats-sync.md`, `matching.md`, `database.md`, `SUPABASE_SETUP.md`, `MILESTONE_4_*.md`, `canadian-career-manifest.md`. Code map: `lib/ats` (sync, adapters), `lib/careers` (generic extraction, revalidation), `lib/discovery`, `lib/auth`, `lib/documents`, `lib/skills`, `lib/recommend`, `lib/telegram`, `lib/supabase`, `lib/monitoring`, `scripts/` (worker, discovery, db tooling), `prisma/migrations/`.
