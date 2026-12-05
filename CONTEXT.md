# ProRez: current context for AI agents

Read this first. Keep it short (~5 KB): current state only. Detailed milestone, deployment and acceptance history lives in `apps/web/docs/HISTORY.md`; append history there, and update this file when status, commands, env, architecture or rules change.

Last updated: 2026-12-04. `main` (pushed to GitHub, public repo) contains the frontend redesign (design system in `DESIGN.md`) and Resume Intelligence 2.0, both merged from `feat/resume-intelligence-2`. Next: frontend overhaul in Figma.

## What it is
Personal career platform for one owner: discovers Canadian entry-level software jobs, matches them to the owner's skills, prepares tailored résumés/cover letters, tracks applications, alerts via Telegram. App in `apps/web` (run all commands there). Stack: Next.js 16 (App Router, Cache Components, `proxy.ts`), React 19, TS, Prisma 7 + `pg`, PostgreSQL 17, Vitest, Playwright. Next 16 notes: `apps/web/AGENTS.md`.

## Status
- M1–M4 (jobs, ATS sync, worker, discovery, auth, documents, skills, recommendations, Telegram): done, live on Supabase.
- M5 Project Builder: live-accepted; scanner build awaits publication approval (review found security defects; repair before publishing).
- M6 Application Studio (`lib/studio`, `components/studio`, `app/jobs/[jobId]/apply`): live. AI: Gemini free tier (`gemini-3.8-flash` → `gemini-3.5-flash-lite`) via `lib/studio/router.ts`, GPT-6 Luna (Codex CLI) as fallback; résumé default `plan` = Luna plans, Gemini writes; Luna writes Recommended Fixes. Gemini needs owner consent; names pseudonymized.
- **Resume Intelligence 2.0 (2026-12-04, on `main`; runs locally against Supabase via `web:cloud`/`worker:cloud`, no hosted deploy):** `lib/intelligence/` + `components/studio/intelligence-panel.tsx` / `letter-intelligence-panel.tsx`; contracts in `apps/web/docs/RESUME_INTELLIGENCE.md`. Quality modes: Quick (Gemini router), Professional (`gpt-6.2-sol` medium via Codex CLI, default), Deep (Sol high). Scores: ATS Compatibility (deterministic), Hiring Manager Review (1 call; model gives anchored levels, code aggregates), Overall = 0.4·ATS + 0.6·HM (only when both current), Cover Letter Score, separate Readiness. Edits are id-based recommendations applied as new versions. Results reuse `document_checks` (kind `alignment`, provider `intel:<kind>:<key>`); no migration. Sol verified live on synthetic data; benchmark (`docs/benchmarks/intel-2026-12-04/`) shows no measured writing-quality gain over legacy yet. Worker restarted with this code 2026-12-04.
- **Do not use résumé v3 or cover letter v6** (approved before guard fixes).
- **Frontend visual overhaul (2026-12-04, on `main`):** Complete **Precision Editorial Studio** redesign (`DESIGN.md` at repo root). Centralized OKLCH tokens in `apps/web/app/globals.css` (Warm Alabaster light canvas, Obsidian Slate dark canvas, Northstar Teal `--primary`, `--surface-subtle`, `--canvas`, `.studio-canvas` drafting grid, `.surface-card`). Redesigned global shell (`Brand` SVG monogram, `DesktopSidebar`, `NavLinks` active rail bar, `AppShell` mode card), shared UI primitives (`Button`, `Card`, `Badge`, `Input`, `Table`, `Tabs`, `PageHeader`, `FitScore`, `StatusBadge`, `Pager`, `EmptyState`), Resume Studio (`PagePreview` drafting canvas, `TemplatePicker`, `AtsDonut`, `ResumeStudio`, `AtsAssistantPanel`), Cover Letter Builder (`LetterPanel`), Dashboard telemetry strip, Job Portal, Job Detail, Application Tracker CRM, Employer Boards, Document Libraries, Projects, Master Resume, Skills, Recommendations, Documents, Notifications, Settings, and Login. **Zero changes** to backend, Prisma schema, server actions, `lib/*`, ATS engine, AI router, or PDF/DOCX renderers; zero new npm dependencies.
  - **Verified:** `npm run lint` (0 errors), `npx tsc --noEmit` (0 errors), `npm test` (637/637 passing; 636/637 sandboxed + 6/6 on `lib/careers/security.test.ts` unsandboxed, including PDF/DOCX export benchmark tests), isolated `npm run build` (25/25 routes), Playwright fixture E2E (`124/124` passing across desktop 1440px, tablet 768px, and mobile 390px, including new `e2e/redesign-visual.spec.ts`).
  - **Latest checks (2026-12-04, after Resume Intelligence 2.0):** unit 663/663, DB 202/202, fixture e2e 124 passed / 94 skipped, DB e2e `application-studio.spec.ts` (desktop) pass, lint 0, tsc 0, isolated build pass. Not run: full `test:e2e:db`, `test:e2e:render`, live visual pass on real records; demo-data removal still open.
  - **Conventions for future agents:** Follow `DESIGN.md`; always use semantic CSS tokens (`bg-background`, `bg-card`, `bg-surface-subtle`, `text-primary`, `studio-canvas`, `surface-card`) rather than ad-hoc hex colors or generic purple gradients.

## Commands (from `apps/web`)
- Run: `npm run web:cloud` + `npm run worker:cloud` (one worker; restart the worker after studio/worker code changes). Never `dev:all` for real work (local DB is rollback-only).
- Checks: `npm run lint`, `npx tsc --noEmit`, `npm test`, `npm run test:db`, `npm run test:e2e` (`:db`, `:render`), `npm run build`. Run DB suites one at a time.
- `npx tsx scripts/intel-benchmark.mts [--postings embedded,backend] [--review] [--stability] [--letter] [--deep]` (live Codex calls on synthetic fixtures; ~2 calls per posting, +2 with `--review`).
- `npm run gemini:smoke` (one synthetic Gemini call), `npm run board-audit`, `npm run discovery -- run|status|import`, `npm run -s db:maintenance -- …` (runbook `docs/SUPABASE_SETUP.md`).

## Environment
- `.env.supabase.local` = cloud settings (authoritative, mode 600). `.env.worker.local` = worker secrets (Telegram token, `GEMINI_API_KEY`; `scripts/with-env.mjs` copies only the Gemini key into the web app). `.env` = frozen local DB. Never merge them, print or commit secrets.
- `PROREZ_DATA_SOURCE` = `fixtures` (tests) or `database`. `PROREZ_AUTH_MODE` = `local` or `supabase`.
- Remote migrations need `PROREZ_ALLOW_REMOTE_MIGRATIONS=true` and owner approval; `migrate dev/reset` and seeds are loopback-only. Test DBs must end in `_test`/`_e2e`.
- Open item: the Supabase DB password was once pasted in chat; rotate it.

## Architecture
- Pages read via `lib/data.ts` → `lib/repositories/` (`requireOwner()`); writes are Server Actions starting with `requireMutationAccess()`.
- Worker `scripts/sync-worker.ts`: lanes for board sync, discovery, revalidation, Telegram, Project Builder, studio AI tasks. Coordination via PostgreSQL leases (`FOR UPDATE SKIP LOCKED`).
- Studio: `workflow_runs` is the task queue (task CHECK: tailor_resume, regenerate_section, cover_letter, regenerate_paragraph, alignment, export); `resume_artifacts`/`cover_letter_artifacts` are immutable versions; `document_checks` caches checks (kind ats|alignment; Intelligence results are tagged `intel:*` in `provider`). Templates in `lib/studio/render.ts` (jakes, modern, classic, minimal, compact); page fit in `lib/studio/fit.ts`.
- Rule: AI runs only on explicit request, never on page load (e2e enforced). Fact guard blocks claims not backed by the master résumé.

## Gotchas
- tsx runs `.ts` as CJS: use `.mts` for top-level `await`. Scratch scripts go in the session scratchpad or `scripts/.tmp/`, then delete.
- Intelligence pipeline functions own the renderer they create: pass a factory (`createChromiumRenderer`), not a shared instance.
- Gemini rejects JSON schemas with size limits; `geminiSchema` strips them.
- DB check constraints limit task and check kinds; reuse existing values (with payload tags) rather than migrating.
- Cutover tooling rejects port 6543; use 5432. Supabase TLS needs `~/.prorez/supabase-ca.crt`.
- A stale `.next/lock` from a killed build stalls builds; delete it when no build runs.

## Working rules (owner)
- Don't commit or push unless asked. Don't reset or delete data; destructive or production steps need explicit approval.
- Don't edit the root `README.md` unless asked; don't disturb running dev processes. Codex may edit this repo concurrently.
- Report results truthfully; only claim tests/live steps that actually ran.
- Live AI tests use synthetic data only.
