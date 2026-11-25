# ProRez web dashboard

Next.js (App Router, Cache Components) dashboard for discovering Canadian software engineering
internships, co-ops, and new grad roles, and managing applications.

> **Status (Milestone 2B):** persistent search profiles, a deterministic matching engine, and an
> employer-board registry (database mode, local-only saving). All demo data is fictional. Nothing is
> scraped, sent, generated, or submitted.

## Scripts

```bash
npm run dev     # development server on http://127.0.0.1:3000 (loopback only)
npm run worker  # background board-sync worker (database mode; run alongside the app)
npm run dev:all # development: web app + worker together ([web]/[worker] output, Ctrl+C stops both)
npm run discovery -- run|import <file>|status   # automatic board discovery (Milestone 3C)
npm run worker -- --revalidate                   # one batch of job-level revalidation checks (Milestone 3E)
PROREZ_LIVE_EVAL=1 npx tsx scripts/compat-eval.ts # opt-in live compatibility evaluation (contacts real sites)
npm run build   # production build
npm run lint    # ESLint
npm test        # Vitest unit tests for pure logic in lib/
npm run test:e2e  # Playwright (desktop + mobile); builds and serves the app on port 3210
```

First-time e2e setup: `npx playwright install chromium`.

## Database (Milestone 2A)

PostgreSQL 17 + Prisma 7, run locally with Docker Compose. Pages read from fixtures by default; set
`PROREZ_DATA_SOURCE=database` to read from Postgres.

```bash
cp .env.example .env
npm run db:up && npm run db:deploy && npm run db:seed   # seed = fictional demo data, dev only
npm run test:db                                         # integration tests (separate _test database)
```

Full guide, including migrations, seeding rules, reset procedures, and the schema overview: [docs/database.md](docs/database.md).

## Automatic board sync (Milestone 3B)

With the app in database mode, run `npm run worker` in a second terminal. It syncs each enabled employer
board at its check interval (default every 6 hours), retries temporary failures, and only marks a posting
inactive after two consecutive complete syncs no longer list it. `npm run worker -- --once` syncs whatever
is due and exits. Details and settings: [docs/ats-sync.md](docs/ats-sync.md#automatic-synchronization-milestone-3b).

## Board discovery (Milestone 3C)

The worker can also find new employer boards: from your saved jobs, Tavily Search (`TAVILY_API_KEY`, the default), optional Brave Search, or imported Common Crawl lists. It verifies each board with the provider, and registers it automatically only when the company's own website links to it; everything else waits for review on the Boards page. Enable scheduled discovery with `PROREZ_DISCOVERY_ENABLED=true`. Guide: [docs/discovery.md](docs/discovery.md).

## Workday and company career sites (Milestone 3D)

Besides the four ATS APIs, ProRez reads Workday career sites (`*.myworkdayjobs.com`) and ordinary company
careers pages (structured `JobPosting` data, sitemaps, page links, and optional sandboxed browser rendering).
On the Boards page, **Import a careers page** accepts any public careers URL, detects what it is, previews the
jobs it can extract and registers it for automatic syncing. Discovery finds Workday sites and careers pages
too. Jobs are never expired from a snapshot that is not provably complete. Guide:
[docs/career-sources.md](docs/career-sources.md).

## Hosted ATS, job freshness and monitoring (Milestone 3E)

Further platforms are supported: BambooHR, Oracle Taleo, SAP SuccessFactors and Avature. iCIMS portals are recognised but disallow crawling, so they are reported as blocked.

Jobs from sources that cannot prove a complete listing are re-checked on their own page, and closed only on confirmed evidence. The Boards page shows source health (providers, completeness, failures, freshness, discovery yield). Guide: [docs/career-sources.md](docs/career-sources.md).

## Milestone 4

Use **Documents** for private resume and cover-letter versions, **Master Skills** for verified experience, **Recommendations** for evidence-based job matching, and **Notifications** to link Telegram. The desktop worker refreshes recommendations and processes Telegram when configured. [Supabase and Telegram setup](docs/SUPABASE_SETUP.md) · [Milestone 4 report](docs/MILESTONE_4_REPORT.md)

## Structure

| Path | Purpose |
| --- | --- |
| `app/` | Routes: `/`, `/jobs`, `/jobs/[jobId]`, `/jobs/new`, `/applications`, `/resumes`, `/cover-letters`, `/projects`, `/profiles`, `/profiles/new`, `/profiles/[profileId]`, `/settings` |
| `components/ui/` | shadcn/ui-style primitives (Radix + Tailwind). `components.json` is set up for the shadcn CLI. |
| `components/<feature>/` | Feature components (jobs, applications, documents, profiles, settings, layout) |
| `lib/types.ts` | Domain models. Discovery, preparation, and submission statuses are separate fields. |
| `lib/fixtures/` | Fictional demo data (`isDemo: true`, `.example` URLs only) |
| `lib/data.ts` | Data boundary for pages; delegates to `lib/repositories/` (fixtures or PostgreSQL) |
| `prisma/` | Schema, migrations, and the dev-only demo seed |
| `lib/db/` | Prisma client, demo seed, and seed safety guard |
| `tests/db/` | Database integration tests (`npm run test:db`) |
| `lib/jobs/filters.ts` | Pure search/filter/sort logic with URL (de)serialization |
| `lib/jobs/manual-submission.ts` | Manual job form validation |
| `lib/profiles/` | Profile form rules (`draft.ts`), strict server parsing (`schema.ts`), persistence (`service.ts`) |
| `lib/matching/` | Deterministic eligibility engine, evaluation persistence, notification planning — see [docs/matching.md](docs/matching.md) |
| `lib/boards/` | Employer board URLs (ATS, Workday, careers pages), validation, health, persistence |
| `lib/careers/` | Generic career-site extraction (JSON-LD, sitemaps, static HTML, rendering), URL importer |
| `lib/auth/mutation-guard.ts` | The single access check every write passes through |

## Conventions

- Controls that need backend support use `<FutureAction>` (visibly disabled, labelled "Soon").
- Job filter state lives in URL search params, so the explorer sits inside `<Suspense>`.
- Dates are formatted with a fixed locale/time zone (`en-CA`, `America/Toronto`) to avoid hydration mismatches.
- The theme (light / dark / system) is applied by an inline `<head>` script before first paint.
