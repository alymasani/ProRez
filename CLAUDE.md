# ProRez

Read `CONTEXT.md` (repo root) first: it is the current project summary. Update it whenever you change status, commands, env, architecture or rules. App code is in `apps/web`; see also `apps/web/AGENTS.md` for Next.js 16 notes.

## Working rules
- Be concise. No preamble, no recap of what was just done, no filler. Lead with the answer or result.
- Subagents: do the one task you were given, return the result, and stop. Do not idle, poll, wait for more work or start follow-up tasks.

## Where things live (all under `apps/web/`)
| Area | Path |
|---|---|
| Pages and server actions | `app/<route>/` (studio actions: `app/jobs/[jobId]/apply/actions.ts`) |
| Résumé / cover-letter studio UI | `components/studio/` (`resume-studio.tsx`, `ats-assistant-panel.tsx`, `page-preview.tsx`, `template-context.tsx`) |
| Studio logic | `lib/studio/` (`load.ts` workspace, `service.ts` mutations, `worker.ts` AI tasks, `render.ts` templates, `fit.ts` page fit, `proposals.ts` prompts, `providers.ts`/`router.ts`/`gemini.ts` AI providers, `recommendations.ts` Luna fixes) |
| ATS scoring | `lib/ats/` |
| Data boundary for pages | `lib/data.ts` → `lib/repositories/` (`PROREZ_DATA_SOURCE`: fixtures or database) |
| Auth / owner session | `lib/auth/` |
| Jobs, boards, discovery, matching | `lib/jobs/`, `lib/boards/`, `lib/discovery/`, `lib/matching/`, `lib/recommend/` |
| Project Builder | `lib/projects/` |
| Shared UI primitives, layout | `components/ui/`, `components/layout/` |
| Theme tokens | `app/globals.css` |
| DB schema, migrations | `prisma/schema.prisma`, `prisma/migrations/` (generated client: `lib/generated/prisma`, never edit) |
| Background worker | `scripts/sync-worker.ts` |
| Tests | unit `lib/**/*.test.ts` (`npm test`), DB `tests/db/` (`npm run test:db`), e2e `e2e/` (`npm run test:e2e`) |
| Design / milestone docs | `docs/` |

Run the app: `npm run web:cloud` and `npm run worker:cloud` (Supabase env in `.env.supabase.local`, Gemini key in `.env.worker.local`).
