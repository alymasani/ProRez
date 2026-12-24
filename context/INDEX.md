# Context index

Read only what the task needs. The usual load is `STATE.md` plus one module file plus one workflow.

| File | Read it when |
|---|---|
| `STATE.md` | Always. What is live, pending or blocked, the latest test results and the latest commits. |
| `milestones/ACTIVE.md` | You are continuing the active milestone. |
| `milestones/INDEX.md` | You need an older milestone's record. |
| `RESUME_AND_LETTER_RULES.md` | **Always**, before touching résumé or cover letter generation, or judging a generated document. |
| `DECISIONS.md` | Your change touches an owner decision (models, architecture, scoring, safety). |
| `ROADMAP.md` | You are choosing what to do next. |
| `PROJECT.md` | You are new to the project: purpose, stack, architecture rules. |
| `OWNER.md` | You need the owner's preferences for writing, reporting or approvals. |
| `archive/` | Rarely: the old dated log that used to be `CONTEXT.md`. |

## Modules (`modules/`)
| Area | File | Main source (under `apps/web/`) |
|---|---|---|
| Résumé Studio and generation | `resume-studio.md` | `lib/studio/`, `lib/intelligence/`, `components/studio/` |
| Cover letters | `cover-letters.md` | `lib/studio/letter-*`, `lib/intelligence/letter-style.ts` |
| Master skills | `master-skills.md` | `lib/skills/`, `app/skills/` |
| Evidence and master profile | `evidence.md` | `lib/profile/`, `lib/github/`, `lib/repo-ai/`, `lib/repo-index/` |
| Job discovery and boards | `job-discovery.md` | `lib/jobs/`, `lib/boards/`, `lib/discovery/`, `lib/careers/` |
| Job recommendations and Telegram alerts | `job-recommendations.md` | `lib/recommend/`, `lib/matching/`, `lib/telegram/` |
| Telegram Quick Apply (M19) | `quick-apply.md` | `lib/quick-apply/` |
| Autofill extension and Answer Bank (M20) | `autofill.md` | `extension/`, `lib/autofill/`, `app/api/extension/` |
| Application tracking | `application-tracking.md` | `lib/applications/`, `app/applications/` |
| Analytics and telemetry | `analytics.md` | `lib/metrics.ts`, `lib/telemetry/`, `lib/projects/usage.ts` |
| AI providers and model config | `ai-providers.md` | `lib/intelligence/config.ts`, `lib/studio/providers.ts` |
| Database | `database.md` | `prisma/`, `lib/db/`, `lib/repositories/` |
| Running and deployment | `deployment.md` | `scripts/sync-worker.ts`, `scripts/with-env.mjs`, `.env.*` (never print) |

Other code: Project Builder `lib/projects/` (see `apps/web/docs/MILESTONE_5_*.md`), auth `lib/auth/`, page data boundary `lib/data.ts` → `lib/repositories/`, UI primitives `components/ui/`, theme tokens `app/globals.css`, design system `DESIGN.md`.

## Workflows (`workflows/`)
`implement.md` for changes · `audit.md` for read-only reviews · `test.md` for which suites to run and their known failures · `benchmark.md` for anything that calls a model · `handoff.md` for updating project memory.

## Older documents (open only when a module file points to them)
- `apps/web/docs/m16`–`m20`, `apps/web/docs/cl`: milestone plans, results and owner actions.
- `apps/web/docs/benchmarks/`: benchmark reports.
- `docs/context-audit/`: full repository audit as of 2026-12-10 (`[V]`/`[R]` labelled; partly out of date).
- `apps/web/docs/HISTORY.md`: history up to M15.
