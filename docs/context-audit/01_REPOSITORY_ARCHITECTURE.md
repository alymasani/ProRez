# 01 — Repository & Application Architecture

## 1. Repository Map `[V]`

| Path | Purpose | Key Modules | Status | User-Facing Features |
|---|---|---|---|---|
| `apps/web/app/` | Next.js 16 App Router pages & Server Actions | `jobs/[jobId]/apply/actions.ts`, `applications/`, `boards/`, `recommendations/`, `skills/`, `resumes/master/`, `projects/builder/`, `notifications/`, `settings/`, `login/` | **Active** | All web UI routes |
| `apps/web/components/` | React 19 UI components | `studio/` (`resume-studio.tsx`, `intelligence-v3.tsx`, `letter-panel.tsx`, `page-preview.tsx`), `ui/`, `layout/` | **Active** | Studio 3-panel workbench, dashboards |
| `apps/web/lib/intelligence/` | Resume & Cover Letter AI intelligence (M12–M17, CL) | `config.ts`, `tasks.ts`, `fresh-generation.ts`, `ats-context.ts`, `qualification.ts`, `coverage.ts`, `review.ts`, `scoring.ts`, `eligibility.ts`, `letter.ts`, `letter-style.ts`, `prompts.ts`, `cache.ts` | **Active** (`direct-v2.1` + `v3` in prod) | Resume & cover letter generation, ATS/HM critique, reassessment |
| `apps/web/lib/studio/` | Studio core: worker, providers, renderer, guard, format | `worker.ts`, `singleton.ts`, `providers.ts`, `gemini.ts`, `router.ts`, `facts.ts`, `render.ts`, `format.ts`, `pdf.ts`, `docx.ts`, `letter-claims.ts`, `package-readiness.ts`, `voice-profile.ts` | **Active** | Studio execution, PDF/DOCX export, fact guard, formatting |
| `apps/web/lib/composition/` | M15 Resume Composition Intelligence (~2,600 LOC) | `bank.ts`, `compose.ts`, `scoring.ts`, `writer.ts`, `studio.ts` | **[D] Frozen / Retired** | Kept behind `PROREZ_INTEL_COMPOSER` (unused in prod) |
| `apps/web/lib/profile/` | M16 structured evidence projection & attribution | `load.ts`, `projection.ts`, `prompt.ts`, `attribution.ts`, `provenance.ts` | **Active** (`PROREZ_INTEL_EVIDENCE=structured`) | Master evidence loading, attribution guard |
| `apps/web/lib/github/`, `lib/repo-index/`, `lib/repo-ai/` | M16 GitHub read-only client, deterministic indexer, AI extractor | `credentials.ts`, `sync.ts`, `subsystems.ts`, `analyze.ts`, `validate.ts`, `lifecycle.ts` | **Implemented / Opt-in** | `/resumes/master/repositories` & `/evidence` |
| `apps/web/lib/ats/`, `lib/boards/`, `lib/careers/`, `lib/discovery/` | Multi-ATS board sync, career scraping, Tavily discovery | `providers/*` (11+ ATS), `worker.ts`, `overlaps.ts`, `careers/render.ts`, `discovery/search.ts` | **Active** (discovery off in cloud `.env`) | `/boards`, `/jobs` |
| `apps/web/lib/matching/`, `lib/recommend/`, `lib/skills/` | Search profile matching (`2c.1`), recommendations (`v4`), Master Skills | `recommend/engine.ts`, `skills/catalog.ts`, `skills/service.ts` | **Active** | `/recommendations`, `/profiles`, `/skills` |
| `apps/web/lib/telegram/` | Long-polling bot, durable outbox, technical internship filter | `worker.ts`, `commands.ts`, `alerts.ts`, `outbox.ts`, `job-actions.ts`, `technical.ts` | **Active** (`technical.ts` uncommitted) | `/notifications`, `@ProR3zbot` |
| `apps/web/lib/applications/` | Application tracker state machine & interviews | `transitions.ts`, `service.ts`, `rows.ts` | **Active** | `/applications` |
| `apps/web/lib/projects/` | M5 Autonomous Project Builder | `runner.ts`, `sandbox.ts`, `github.ts`, `publish.ts`, `qa.ts`, `review.ts`, `providers/claude-cli.ts` | **Implemented / Live-accepted** | `/projects/builder` |
| `apps/web/lib/auth/`, `lib/db/`, `lib/repositories/`, `lib/supabase/` | Auth boundary, Prisma 7 + `pg` pool, fixture/DB repos | `session.ts`, `db/client.ts`, `data.ts` | **Active** | All pages & actions |
| `apps/web/lib/benchmark/` | Offline/live experiment harnesses & response journals | `cross-role.ts`, `fixtures/` | **Dev/Eval Tooling** | Benchmarks & replays |
| `apps/web/scripts/` | Worker entrypoint, dev orchestration, backfill & eval scripts | `sync-worker.ts`, `dev-all.mjs`, `production-evidence.ts`, `studio-acceptance.ts` | **Active** | Operations & testing |
| `apps/web/prisma/` | Schema (55 models) & 20 SQL migrations | `schema.prisma`, `migrations/*` | **Active** | PostgreSQL 17 / Supabase |
| `infra/postgres/` & `compose.yaml` | Local PostgreSQL 17 Docker setup (`127.0.0.1:5433`) | `01-create-test-database.sh` | **Local Dev/Test** | Disposable test/e2e DBs |

---

## 2. Overall Application Architecture `[V]`

```mermaid
flowchart LR
    User["Owner Browser"] --> Proxy["Next.js 16 proxy.ts (Supabase Auth UX)"]
    Proxy --> Pages["App Router Pages (lib/data.ts -> lib/repositories)"]
    Proxy --> Actions["Server Actions (requireMutationAccess)"]
    Pages --> DB[("PostgreSQL 17 / Supabase")]
    Actions --> DB
    Worker["scripts/sync-worker.ts (6 Independent Lanes)"] --> DB
    Worker --> Codex["Codex CLI (gpt-6.2-sol / gpt-6-luna)"]
    Worker --> Gemini["Gemini REST API (Quick / Auto Router)"]
    Worker --> Claude["Claude Code CLI (M5 Builder / Optional Studio)"]
    Worker --> Chromium["Playwright Chromium (Offline PDF & DOM Measure)"]
    Worker --> Docker["Docker Sandbox (M5 --network none)"]
    Worker --> ATS["Public ATS APIs & Career Pages"]
    Worker --> TG["Telegram Bot API (Long-Polling + Outbox)"]
    Worker --> GH["GitHub REST / gh CLI (M16 Read-Only / M5 Publish)"]
```

### Key Architectural Boundaries `[V]`
- **Read/Write Split:** Pages read through `lib/data.ts` → `lib/repositories/` (`requireOwner()`). Mutations run via Server Actions starting with `requireMutationAccess()`.
- **No In-Process AI or Background Jobs:** Next.js never runs AI calls or background polling in-process; it enqueues rows in PostgreSQL (`workflow_runs`, `notification_outbox`, `project_tasks`, `repository_sync_jobs`) and `scripts/sync-worker.ts` executes them out-of-process.
- **No AI on Page Load:** AI runs only on explicit user request or as the single automatic follow-up review of a requested AI change.
- **Startup Guard (`instrumentation.ts`):** Fails fast if build-time and runtime `PROREZ_DATA_SOURCE` disagree.

---

## 3. Background Worker Execution `[V]`

```mermaid
flowchart TD
    Start["scripts/sync-worker.ts"] --> Guard{"PROREZ_WRITE_FREEZE or != database?"}
    Guard -- Yes --> Exit["Refuse to start"]
    Guard -- No --> Lanes["Start 6 Independent Lanes"]
    Lanes --> L1["1. ATS Board Sync, Discovery & Revalidation (FOR UPDATE SKIP LOCKED)"]
    Lanes --> L2["2. Telegram Bot Polling (120s lease) & Durable Outbox"]
    Lanes --> L3["3. M5 Project Builder (10m lease, 30s heartbeat, Docker sandbox)"]
    Lanes --> L4["4. Application Studio (DIRECT_URL pg_try_advisory_lock singleton)"]
    Lanes --> L5["5. M16 Repo Sync (opt-in, 5m lease)"]
    Lanes --> L6["6. M16 Repo AI (opt-in, 5m lease)"]

    L4 --> Claim["Claim workflow_runs (attempts < 3, not cancelled, protocol match)"]
    Claim --> Renew["15m Lease, Renewed Every 2s"]
    Renew --> LeaseCheck{"Lease Lost or cancel_requested?"}
    LeaseCheck -- Yes --> Abort["AbortController -> Kill CLI Child -> Write Nothing"]
    LeaseCheck -- No --> Commit["Atomic Single-Transaction Commit (Artifact + Check + Auto-Review)"]
```

---

## 4. Runtime & Deployment State

- **Local Development:** `npm run web:cloud` (Next.js dev on `127.0.0.1`) + `npm run worker:cloud` (`tsx --env-file=.env.supabase.local --env-file-if-exists=.env.worker.local scripts/sync-worker.ts`). Local `dev:all` uses frozen local Postgres (`127.0.0.1:5433`) and is rollback-only `[V]`.
- **Windows Compatibility:** `lib/studio/providers.ts` (`resolveCodexBinary`) resolves native `codex.exe` because Windows cannot spawn extensionless npm shims without a shell. `dev-all.mjs` uses `taskkill /pid <pid> /T [/F]` on Windows `[V]`.
- **Supabase TLS:** Requires `sslmode=verify-full&sslrootcert=D:/Side%20Projects/ProRez/prod-ca-2021.crt` `[R]`.
- **Singleton Lock:** Studio worker acquires a PostgreSQL session advisory lock on `DIRECT_URL` (port 5432); warns `studio_lane_lock_unreliable` if transaction pooler (port 6543 / `pgbouncer=true`) is detected `[V]`.
- **Active Processes During Audit:** 0 running `node`/`pwsh`/`docker` processes detected `[V]`.
- **Discrepancy Found:** `main` is at `1a2a326`, but the local working tree has uncommitted CL2–CL4 and Telegram technical-internship changes (with the Telegram migration already applied to production `[R]`) `[V]`.
