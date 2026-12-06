# ProRez: current context for AI agents

Read this first; keep it ~5 KB, current state only. History: `apps/web/docs/HISTORY.md`. Resume Intelligence contracts: `apps/web/docs/RESUME_INTELLIGENCE.md`. Design system: `DESIGN.md`. Update this file when status, commands, env, architecture or rules change.

Last updated: 2026-12-05. `main` has Resume Intelligence 2.0, M12–M13 and **M14A/M14B (committed `4ec462b`, `c4f2455`)**. **M15 Resume Composition Intelligence (`lib/composition/`) is committed (`478cb6a`) behind `PROREZ_INTEL_COMPOSER` (default `m14` = unchanged behaviour).** Restart `worker:cloud` (one worker) to pick it up. **M16 (Master Profile and GitHub Evidence) in progress, uncommitted. Infrastructure verification run 2026-12-05: the M16C migration (14 tables) is EXECUTED and VERIFIED on a disposable local PostgreSQL 19 on 5433 (runbook in `docs/m16/DB_TEST_SETUP.md`). M16H pilot preparation (same day) added the owner subsystem map (explicit globs, per-repository, regroups an existing snapshot), explicit subsystem selection for analysis, per-file transmission caps, a real browser + DB e2e of the whole repository/evidence workflow (fake GitHub reader and scripted model only), and a labelled pilot gold set. Current results: unit 994, `npm run test:db` 29 files / 277 passed / 5 skipped / 0 failed, e2e fixtures 124 passed, e2e DB 155 passed (incl. `e2e/m16-master-profile.spec.ts`), tsc and eslint clean; the build ran inside the DB e2e. Live read-only GitHub and deterministic indexing of `alymasani/ProRez` are VERIFIED. Production role probe (`scripts/db/prod-role-probe.cjs`, verified TLS only) is NOT run: needs the Supabase CA file. Flags unchanged (`PROREZ_INTEL_EVIDENCE=legacy`, composer `m14`); no commit, push, production migration, repository write or AI call. **The live pilot (amended: existing `codex` provider with `gpt-6.2-sol`, Medium effort, ChatGPT-plan billing, 2 subsystems, 3 planned calls, 6 attempts, 80,000 input / 30,000 output+reasoning tokens, isolated local DB `prorez_pilot`) has PASSED preflight (`scripts/m16-pilot-preflight.ts`, 25/25, no model call) but is NOT run: it awaits the owner's go (`docs/m16/PILOT.md`). On Windows set `PROREZ_CODEX_BIN` to the native `codex.exe`: the PATH shim is not spawnable.** Do not start M16I/M16J before that. Start at `apps/web/docs/m16/HANDOFF.md`.**

## Roadmap (owner priorities)
1. Reliable résumé and cover-letter generation, editing and critique (M12 + M13 done; awaiting owner review, human blind comparison and the deferred Luna/Sol benchmark).
2. GitHub Evidence & Skills Intelligence (evidence from repositories into the master record); optional LinkedIn integration.
3. Auto Apply and application tracking.
4. Dashboard, recommendations and projects.
5. Frontend overhaul (not started; no broad visual redesign before it).
6. Deployment on the owner's PC.

## What it is
Personal career platform for one owner: discovers Canadian entry-level software jobs, matches them to the owner's skills, prepares tailored résumés/cover letters, tracks applications, Telegram alerts. App in `apps/web`. Next.js 16 (App Router, Cache Components, `proxy.ts`), React 19, TS, Prisma 7 + `pg`, PostgreSQL 17, Vitest, Playwright. Next 16 notes: `apps/web/AGENTS.md`.

## Status
- M1–M4 (jobs, ATS sync, worker, discovery, auth, documents, skills, recommendations, Telegram): live on Supabase.
- M5 Project Builder: live-accepted; scanner publication awaits approval (repair security defects first).
- M6 Application Studio (`lib/studio`, `components/studio`, `app/jobs/[jobId]/apply`): live.
- Resume Intelligence (`lib/intelligence/`): Quick (Gemini router), Professional (Codex `gpt-6.2-sol` medium, default), Deep (Sol high). Scores: ATS Compatibility (deterministic), Hiring Manager Review (rubric `hiring-review-v2`), Overall = 0.4·ATS + 0.6·HM, Cover Letter Score, Readiness.
- **M12:** one automatic, version-bound review after each requested AI change; before/after comparison with noise bands; single-change revert; rendered-PDF utilization (target 85–97%); one corrective pass (never pad); semantic fact guard; apply-time revalidation. Writer and critic Sol medium; Luna ~2× faster (Quick option); Sol high only for Deep.
- **M13:** contextual ATS (`ats-context.ts`: one validated AI interpretation per job + evidence, cached; rubric `ats-context-v1`, not comparable with v1; credit only for evidence readable in the rendered file); deterministic plan + retention ledger (`plan.ts`); Chromium DOM layout measurement (`layout-tools.ts`); shared template specs and per-application formats with approval snapshots (`lib/studio/format.ts`; no silent tech truncation or compact fallback); predicted impact + batched pre-apply check (`impact.ts`); writing proxies and reference loader (`quality.ts`, none ship). Benchmark (0 calls): `apps/web/docs/benchmarks/intel-m13-2026-12-04/`.
- **M14A/B:** reliable review loop (protocol/contract handshake, newest compatible review), independent job-specific fresh generation (`fresh_generate`, no starter draft). Open M14C–E items: `apps/web/docs/RESUME_GENERATION_AUDIT.md`.
- **M15 (flag-gated):** requirement matrix → protected retrieval → validated candidate bank (one batched writer call, or verified master sentences) → deterministic scoring F = 60C+35A+5B−P → packages + beam search → batched DOM measurement + renderer local search → PDF check. Diagnostics persisted with the version and shown as an internal utility (not a score). Synthetic benchmark: dev E fill 0.926 / essential recall 1.0; sealed holdout fill 0.957, 0 blocking/overflow. Human blind review PENDING; constants are HYPOTHESIS. Summary: `apps/web/docs/benchmarks/intel-m15-2026-12-05/summary.md`.
- **Do not use résumé v3 or cover letter v6** (approved before guard fixes).
- Latest checks (M15, 2026-12-05): unit 788/788, DB 229/229 (+2 new M15G DB tests pass in `m14b-fresh-generation.db.test.ts`), fixture e2e 124 passed / 100 skipped, DB e2e studio specs 4/4 (desktop), lint 0, tsc 0, isolated build pass. M15 live pilot (synthetic): 15 Sol-medium calls, 0 failures, 222k in / 50k out tokens.

## Commands (from `apps/web`)
- Run: `npm run web:cloud` + `npm run worker:cloud` (one worker; restart after studio/worker/intelligence changes). Never `dev:all` for real work (local DB is rollback-only).
- Checks: `npm run lint`, `npx tsc --noEmit`, `npm test`, `npm run test:db`, `npm run test:e2e` (`:db`, `:render`), `npm run build`. DB suites one at a time. Local DB runs need `TEST_DATABASE_URL`/`E2E_DATABASE_URL` pointing at the 5433 instance. Offline pilot preview: `node node_modules/tsx/dist/cli.mjs scripts/m16-pilot-preview.ts <rev> <map.json> <subsystems>`.
- Benchmarks (synthetic only): M15 `npx tsx scripts/intel-benchmark-m15.mts [--holdout]` (0 calls, ~15 min), M15 live pilot `npx tsx --env-file-if-exists=.env.worker.local scripts/intel-live-m15.mts [--budget 20]`; `npx tsx scripts/intel-benchmark-m13.mts` (0 calls); live smoke `npx tsx scripts/intel-smoke-m13.mts [--budget 8]`; M12 live benchmark `scripts/intel-benchmark-m12.mts` (+ `-report.mts`).
- `npm run gemini:smoke`, `npm run board-audit`, `npm run discovery -- run|status|import`, `npm run -s db:maintenance -- …` (`docs/SUPABASE_SETUP.md`).

## Environment
- `.env.supabase.local` = cloud settings (authoritative). `.env.worker.local` = worker secrets (Telegram, `GEMINI_API_KEY`). `.env` = frozen local DB. Never merge, print or commit secrets.
- `PROREZ_DATA_SOURCE` = `fixtures` | `database`; `PROREZ_AUTH_MODE` = `local` | `supabase`.
- Intelligence: `PROREZ_INTEL_SOL_MODEL`, `_WRITER_MODEL`, `_CRITIC_MODEL`, `_ATS_MODEL`, `_PLANNER_MODEL` (reserved), `_DEFAULT_MODE`, `_AUTO_REVIEW=off`, `_CONTEXTUAL_ATS=0` (v1 only), `_FILL_MIN`/`_FILL_MAX` (0.85/0.97), `_CORRECTIVE_PASSES` (1), `_VISUAL_REVIEW` (off), `_REFERENCES` (path), `PROREZ_INTEL_COMPOSER` = `m14` (default) | `m15` (writer bank) | `m15-master` (no writer call); an owner instruction always uses M14B.
- Remote migrations need `PROREZ_ALLOW_REMOTE_MIGRATIONS=true` + owner approval; test DBs end in `_test`/`_e2e`. Open item: rotate the Supabase DB password.

## Architecture
- Pages read via `lib/data.ts` → `lib/repositories/` (`requireOwner()`); writes are Server Actions starting with `requireMutationAccess()`.
- Worker `scripts/sync-worker.ts`: board sync, discovery, revalidation, Telegram, Project Builder, studio AI tasks; PostgreSQL leases.
- Studio: `workflow_runs` = task queue (open-run dedupe index); `resume_artifacts`/`cover_letter_artifacts` = immutable versions (`approval.format` = format snapshot); `document_checks` caches results (`intel:review|letter-review|applied|ats-context|bank:*`). Formats: global `letterPreferences.template` → `letterPreferences.applicationFormats[appId]` → approval snapshot. Templates `render.ts` + `format.ts`, fit `fit.ts`, layout `pdf-layout.ts`/`layout-tools.ts`, comparison `lib/intelligence/compare.ts`.
- Rules: AI runs only on explicit request or as the one follow-up review of a requested AI change, never on page load. The fact guard blocks claims the master résumé does not support.

## Gotchas
- tsx runs `.ts` as CJS: use `.mts` for top-level `await`. Scratch scripts: scratchpad or `scripts/.tmp/`, then delete.
- Pipeline functions own their renderer: pass a factory (`createChromiumRenderer`).
- Gemini rejects schemas with size limits (`geminiSchema` strips them). DB check constraints limit task/check kinds: reuse values with payload tags.
- Codex calls run in `$TMPDIR/prorez-codex-work`; measured prompt-cache share stayed low (5–7%).
- In a git worktree Turbopack needs a real `node_modules` (not a symlink).
- Cutover tooling rejects port 6543; use 5432. Delete a stale `.next/lock` only when no build runs.

## Working rules (owner)
- Don't commit or push unless asked. Don't reset or delete data; destructive or production steps need explicit approval.
- Don't edit the root `README.md`; don't disturb running dev processes. Codex may edit this repo concurrently.
- Report results truthfully; claim only tests/live steps that ran. Live AI tests use synthetic data only.

- M16 pilot run complete 2026-12-06 (Sol Medium via Codex, 3 calls, 6 proposals pending approval). Results: apps/web/docs/m16/HANDOFF.md.

- M16I complete 2026-12-06 (structured evidence integrated into retrieval/ATS/Studio provenance). See apps/web/docs/m16/M16I_INTEGRATION.md and HANDOFF.md.

- M16J0 offline verification and M16J1 single-job benchmark plan prepared 2026-12-06 (0 model calls, nothing approved, nothing committed). 7 primary attempts planned (ceiling 10), plan hash and owner actions in `apps/web/docs/m16/m16j/M16J1_PLAN.md` and `M16J0_REPORT.md`; no real posting available locally. Commands: `scripts/m16j0-verify.ts`, `scripts/m16j-benchmark.ts plan|rehearse|run` (`run` refuses without approval). Details: `apps/web/docs/m16/HANDOFF.md`.
