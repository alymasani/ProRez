# ProRez: current context for AI agents

Read this first. Keep it short (~5 KB): current state only. Detailed milestone, deployment and acceptance history lives in `apps/web/docs/HISTORY.md`; append history there, and update this file when status, commands, env, architecture or rules change.

Last updated: 2026-12-04 (history moved to `docs/HISTORY.md`).

## What it is
Personal career platform for one owner: discovers Canadian entry-level software jobs, matches them to the owner's skills, prepares tailored résumés/cover letters, tracks applications, alerts via Telegram. App in `apps/web` (run all commands there). Stack: Next.js 16 (App Router, Cache Components, `proxy.ts`), React 19, TS, Prisma 7 + `pg`, PostgreSQL 17, Vitest, Playwright. Next 16 notes: `apps/web/AGENTS.md`.

## Status
- M1–M4 (jobs, ATS sync, worker, discovery, auth, documents, skills, recommendations, Telegram): done, live on Supabase.
- M5 Project Builder: live-accepted; scanner build awaits publication approval (review found security defects; repair before publishing).
- M6 Application Studio (`lib/studio`, `components/studio`, `app/jobs/[jobId]/apply`): live. AI: Gemini free tier (`gemini-3.8-flash` → `gemini-3.5-flash-lite`) via `lib/studio/router.ts`, GPT-6 Luna (Codex CLI) as fallback; résumé default `plan` = Luna plans, Gemini writes; Luna writes Recommended Fixes. Gemini needs owner consent; names pseudonymized.
- **Do not use résumé v3 or cover letter v6** (approved before guard fixes).
- In progress (2026-12-04): demo-data removal, résumé editor rebuild (live preview, one-page layout engine, change highlighting), visual overhaul. Being designed with the owner; nothing built yet.

## Commands (from `apps/web`)
- Run: `npm run web:cloud` + `npm run worker:cloud` (one worker; restart the worker after studio/worker code changes). Never `dev:all` for real work (local DB is rollback-only).
- Checks: `npm run lint`, `npx tsc --noEmit`, `npm test`, `npm run test:db`, `npm run test:e2e` (`:db`, `:render`), `npm run build`. Run DB suites one at a time.
- `npm run gemini:smoke` (one synthetic Gemini call), `npm run board-audit`, `npm run discovery -- run|status|import`, `npm run -s db:maintenance -- …` (runbook `docs/SUPABASE_SETUP.md`).

## Environment
- `.env.supabase.local` = cloud settings (authoritative, mode 600). `.env.worker.local` = worker secrets (Telegram token, `GEMINI_API_KEY`; `scripts/with-env.mjs` copies only the Gemini key into the web app). `.env` = frozen local DB. Never merge them, print or commit secrets.
- `PROREZ_DATA_SOURCE` = `fixtures` (tests) or `database`. `PROREZ_AUTH_MODE` = `local` or `supabase`.
- Remote migrations need `PROREZ_ALLOW_REMOTE_MIGRATIONS=true` and owner approval; `migrate dev/reset` and seeds are loopback-only. Test DBs must end in `_test`/`_e2e`.
- Open item: the Supabase DB password was once pasted in chat; rotate it.

## Architecture
- Pages read via `lib/data.ts` → `lib/repositories/` (`requireOwner()`); writes are Server Actions starting with `requireMutationAccess()`.
- Worker `scripts/sync-worker.ts`: lanes for board sync, discovery, revalidation, Telegram, Project Builder, studio AI tasks. Coordination via PostgreSQL leases (`FOR UPDATE SKIP LOCKED`).
- Studio: `workflow_runs` is the task queue (task CHECK: tailor_resume, regenerate_section, cover_letter, regenerate_paragraph, alignment, export); `resume_artifacts`/`cover_letter_artifacts` are immutable versions; `document_checks` caches checks (kind ats|alignment). Templates in `lib/studio/render.ts` (jakes, modern, classic, minimal, compact); page fit in `lib/studio/fit.ts`.
- Rule: AI runs only on explicit request, never on page load (e2e enforced). Fact guard blocks claims not backed by the master résumé.

## Gotchas
- tsx runs `.ts` as CJS: use `.mts` for top-level `await`. Scratch scripts go in the session scratchpad or `scripts/.tmp/`, then delete.
- Gemini rejects JSON schemas with size limits; `geminiSchema` strips them.
- DB check constraints limit task and check kinds; reuse existing values (with payload tags) rather than migrating.
- Cutover tooling rejects port 6543; use 5432. Supabase TLS needs `~/.prorez/supabase-ca.crt`.
- A stale `.next/lock` from a killed build stalls builds; delete it when no build runs.

## Working rules (owner)
- Don't commit or push unless asked. Don't reset or delete data; destructive or production steps need explicit approval.
- Don't edit the root `README.md` unless asked; don't disturb running dev processes. Codex may edit this repo concurrently.
- Report results truthfully; only claim tests/live steps that actually ran.
- Live AI tests use synthetic data only.
