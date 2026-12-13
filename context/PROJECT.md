# Project

**Purpose.** ProRez is a personal career platform for one owner, an entry-level software engineer in Canada.
- It discovers jobs from employer ATS boards.
- It ranks the jobs against the owner's verified evidence.
- It generates and critiques tailored résumés and cover letters.
- It prepares approved application packages, sends Telegram alerts and tracks applications.

The owner reviews every document and submits every application by hand.

**Stack.** `apps/web`: Next.js 16 (App Router, Cache Components, `proxy.ts`), React 19, TypeScript, Prisma 7 with `pg`, PostgreSQL 17 (Supabase in production; local test databases on port 5433), Vitest, Playwright. AI runs through the Codex CLI (ChatGPT-plan subscription) and Gemini. Background work runs in one Node worker.

## Architecture rules
- Pages read through `lib/data.ts` → `lib/repositories/` (`requireOwner()`). Writes are Server Actions that start with `requireMutationAccess()`.
- The worker (`scripts/sync-worker.ts`) runs board sync, discovery, Telegram, Project Builder, Studio AI tasks and the Quick Apply coordinator. It uses PostgreSQL leases, and only one worker may hold the Studio lane lock.
- Studio documents are immutable versions (`resume_artifacts`, `cover_letter_artifacts`). `workflow_runs` is the task queue. `document_checks` caches reviews and raw model output.
- AI runs only when the owner asks for it, or as the one automatic review after a requested AI change. It never runs on page load.
- The fact guard blocks claims that the verified evidence doesn't support. Ownership is never inflated: team work stays framed as team work.
- New behaviour ships behind a flag or a version selector and is off by default until it is accepted.

## Repository layout
- `apps/web/` is the app; see `context/INDEX.md` for the module map.
- `apps/web/extension/` is the M20 Chromium extension.
- `infra/postgres` holds local database tooling.
- `benchmarks/` holds the model benchmarks. Its `inputs`, `results` and similar folders are private and ignored by git.
- `docs/context-audit/` holds the 2026-12-10 audit.
- `context/` is the project memory (this folder).
