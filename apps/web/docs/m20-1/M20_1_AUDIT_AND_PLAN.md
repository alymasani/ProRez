# M20.1 — Source-Level Egress Audit (M20.1A), Technology Evaluation (M20.1B), and Local-First Architecture Plan

**Date:** 2026-12-14  
**Branch / Worktree:** `feat/m20.1-egress-optimization` (branched from local `main` at `267398d` in `D:/Side Projects/ProRez/ProRez-m20-1`; primary `main` working tree left untouched for concurrent M20 work)  
**Production Changes Made:** None (read-only production telemetry inspection only; no production migrations, no live AI calls, no live Telegram sends)

---

## Executive Summary

A read-only audit of the live codebase and Supabase PostgreSQL (`pg_stat_statements`, `pg_stat_database`, `pg_stat_user_tables`, and numeric row-size aggregates) accounts for **~97% of the reported 39.197 GB Supabase egress** and explains every entry on the Supabase query performance dashboard `[V]`.

**Core finding:** The entire active working set of ProRez is **under 7 MB** (192 jobs, 174 recommendations, 62 document checks, 136 workflow runs, 21 experiences, 68 accomplishments, 84 contributions, 129 claims) out of a 67 MB database (`board_sync_runs` alone is 21.9 MB / 33% of total DB size) `[V]`. The 39.197 GB egress spike was **not** caused by normal user browsing or data scale; it was caused by **two tight background worker polling bugs** repeatedly re-downloading the same unchanged ~600 KB–2 MB working set thousands of times per day:

1. **Quick Apply Idle Package Coordinator (`~29.2 GB`, ~74.5% of total egress — burned in just 2.58 days at `~11.3 GB/day`) `[V]`:**
   - `claimPackages()` (`apps/web/lib/quick-apply/service.ts:583`) claims all `review_ready` and `approved` packages every **5 seconds** (`apps/web/lib/telegram/worker.ts:61-69`), and `releasePackage()` used Prisma `updateMany` (`@updatedAt`), resetting `updated_at = NOW()` every 5s so idle packages never aged out of the 30-day window.
   - `runPackageCoordinator()` (`apps/web/lib/quick-apply/telegram.ts:326-341`) unconditionally called `notify()` → `packageView()` even when `advancePackage()` made zero changes.
   - For the 2 Telegram-linked `with_letter` packages (created 2026-12-12 05:32–05:42 UTC), every 5-second tick downloaded **`~258 KB` of `document_checks.result` JSONB** (`review_check_bytes` = 225 KB and 212 KB!), **`~245 KB` across 13 queries in `loadEvidence()`**, and **`~74 KB` of `workflow_runs`** — **53,659 times in 2.58 days**.
   - Additionally, `notifyV2()` (`apps/web/lib/quick-apply/telegram.ts:292-293`, added in `267398d`) called `packageView()` **twice** per pass, which would double this rate when `PROREZ_TELEGRAM_PANEL=v2` is enabled.
2. **30-Second Career Automation Loop (`~8.8 GB`, ~22.4% of total egress — `~1.07 GB/day` across ~8.25 active worker days) `[V]`:**
   - `refreshRecommendations()` (`apps/web/lib/recommend/service.ts:49-65`) hydrated `recommendationProfile()` (all `user_skills` + `skill_evidence` inside a `RepeatableRead` transaction) every 30s **before** checking whether any jobs were pending (`23,758` idle calls).
   - `enqueueJobNotifications()` (`apps/web/lib/telegram/alerts.ts:61-190`) called `listRecommendations()` (fetching full `job_recommendations.requirements` JSONB and full `job_postings.description` text) and `technicalInternshipCandidates()` (fetching up to 500 full `job_postings` rows with descriptions) every 30s — including jobs already recorded in `notification_outbox`.
3. **ATS Sync No-Op `source_observations` Updates (`787,246` calls, `0` rows affected) `[V]`:**
   - `syncBoard()` (`apps/web/lib/ats/sync.ts:337-344, 451-453`) called `touchIfKnown()` (`UPDATE source_observations`) individually for every filtered-out non-Canadian / non-eligible posting (`606,975` skipped of `625,645` fetched in the last 7 days = 97.0%).
4. **Idle Multi-Lane Polling Churn (`>1.35M` no-op queries) & PgBouncer Auth Churn (`71,562` `pgbouncer.get_auth` calls) `[V]`:**
   - Six concurrent worker loops poll every 3s–30s with no idle backoff, executing unconditional stale-cleanup `UPDATE`s inside transactions.
   - `lib/db/client.ts` used implicit `max: 10`, `idleTimeoutMillis: 60_000`, and `maxLifetimeSeconds: 300`, retiring pooled sockets through Supavisor port `6543` every 1–5 minutes.

**Immediate mitigations implemented and verified locally on this branch (zero migrations, zero AI calls):**
Fixing Root Causes #1, #2, #3, duplicate `OverviewPage`/`StudioWorker` queries, pool lifetime tuning, and adding opt-in bounded DB diagnostics (`PROREZ_DB_DIAGNOSTICS=true`, default off) is projected to cut idle/steady-state egress by **~96–98%** immediately (before introducing any sync infrastructure), with all **58 targeted unit tests**, **76/76 existing DB integration tests**, and **3/3 new M20.1A DB regression tests** passing (`tsc=0`, `eslint=0`).

---

## 1. Confirmed Root Causes and Exact Code Locations

| Rank | Root Cause | Source File & Function | Triggering Process & Cadence | Fields / Relations Fetched | Unchanged Re-fetch? | Cacheable vs Authoritative |
|---:|---|---|---|---|---|---|
| 1 | **Quick Apply idle coordinator re-hydrating settled packages** `[V]` | `lib/telegram/worker.ts:61-69` → `lib/quick-apply/telegram.ts:326-346` (`runPackageCoordinator`, `notify`, `notifyV2`) → `lib/quick-apply/service.ts:330-394, 583-597` (`claimPackages`, `advancePackage`, `packageView`, `releasePackage`) → `lib/studio/master.ts:57` (`loadEvidence`) → `lib/profile/load.ts:18` (`loadProfileRows`) | `worker:cloud`, every **5s** (`~8.3s` actual cycle time with 3 packages) | `application_packages`, 4× `workflow_runs` (full `payload`+`result`), 3× `document_checks` (`result` = 225 KB / 212 KB + 12 KB + 27 KB), full `loadEvidence` (13 queries: `master_resumes`, `experiences`, `resume_accomplishments`, `user_skills`, `skills`, `contributions`, `repositories`, `contribution_skills`, `contribution_competencies`, `evidence_claims`, `evidence_metrics`, `claim_sources`, `evidence_sources`), `job_postings` (full `description`), `cover_letter_artifacts` (full `content`) | **Yes — 100% unchanged** across 53,659 ticks in 2.58 days | Lease/claim/approval are **authoritative cloud-only**; `loadEvidence` & immutable `document_checks` are **local-first cacheable**; idle settled packages should not be claimed at all |
| 2 | **30s recommendation & Telegram alert loop re-scanning full jobs & skills** `[V]` | `lib/telegram/worker.ts:29-46` (`automation`) → `lib/recommend/service.ts:24-96, 117-135` (`recommendationProfile`, `refreshRecommendations`, `listRecommendations`) + `lib/telegram/alerts.ts:61-190` (`enqueueJobNotifications`, `technicalInternshipCandidates`) | `worker:cloud`, every **30s** | `user_skills` (73 rows, 31.5 KB), `skill_evidence` (64 rows, 24.6 KB), `job_recommendations` (full `requirements` JSONB, 3.68 KB/row), `job_postings` (full `description`, 5.76 KB/row, up to 500 rows), `job_locations` | **Yes — 99.9% unchanged** across 23,758 ticks (~8.25 active days) | Profile/jobs/recommendations are **local-first read eligible**; alert deduplication & `notification_outbox` enqueueing remain **authoritative** |
| 3 | **Per-skipped-posting no-op `source_observations UPDATE`** `[V]` | `lib/ats/sync.ts:337-344, 451-453` (`syncBoard` → `touchIfKnown`) | `worker:cloud` board sync (`365` enabled boards, every 6h; `8,258` runs in 7d) | `UPDATE source_observations SET ... WHERE ats_provider = $1 AND ats_board_token = $2 AND ats_posting_id = $3` | **Yes — 787,246 calls matching 0 rows** (97% of 625k fetched postings are skipped) | Authoritative write path; filter against 1 board-level known-ID index in memory |
| 4 | **Idle multi-lane polling & unconditional cleanup `UPDATE`s** `[V]` | `lib/studio/worker.ts:74-83, 445` (3s), `lib/projects/runner.ts:42-55, 376, 384` (5s), `lib/projects/tasks.ts:12-26` (5s), `lib/telegram/outbox.ts:44-60` (5s), `lib/repo-index/worker.ts:20` + `prisma-store.ts:29-40` (15s), `lib/repo-ai/worker.ts:33` + `store.ts:20-32` (20s), `lib/ats/worker.ts:283` + `lib/careers/revalidate.ts:231` (30s), `lib/telegram/commands.ts:180-203` (22s long-poll) | `worker:cloud`, 3s–30s continuous | Lease-claim & stale-expiry `UPDATE`s (mostly 0 rows affected) + explicit `BEGIN`/`COMMIT` transactions (`226,892` pairs) | **Yes — >1.35M no-op polls** (~165k/day) | Lease claiming is **authoritative cloud-only**; optimize via adaptive backoff + wake-up signals + combining cleanup passes |
| 5 | **PgBouncer connection / authentication churn** `[V]` | `lib/db/client.ts:10-26` (`createPrismaClient`) + `lib/studio/singleton.ts:28-103` (`startSingletonLane`, `select 1` every 15s on `DIRECT_URL`) | `worker:cloud` + `web:cloud` (`next dev`) + CLI scripts | `SELECT * FROM pgbouncer.get_auth($1)` (`71,562` calls) | Frequent socket retirement (`idleTimeoutMillis: 60_000`, `maxLifetimeSeconds: 300`, implicit `max: 10`) | Pool tuning (cap `max`, lengthen lifetime/idle timeout safely) |
| 6 | **Duplicate & over-wide web / worker reads** `[V]` | `app/page.tsx:94-100` (calls both `getJobsWithMatches()` and `getJobIndex()` → full `job_postings` + `observations` twice, plus all `workflow_runs` with full JSONB); `app/applications/page.tsx:36-45` (`getJobs()` + `getApplicationRuns()` full rows); `lib/studio/load.ts:69, 76` (40 `resume_artifacts.content` + 25 full `workflow_runs`); `app/jobs/[jobId]/apply/page.tsx:59, 76` (`loadWorkspace` + `QuickApplyPanel` both call `loadEvidence`); `lib/studio/worker.ts:158-169` (loads `loadEvidence` twice when `geminiPseudonymize` is enabled) | `web:cloud` page loads & `worker:cloud` Studio tasks | Full `job_postings.description`, `source_observations.payload`, `resume_artifacts.content`, `workflow_runs.result`, full `loadEvidence` | Yes on every page load / task start | Read models are **local-first read eligible** + selective column projection |

**Workspace / uncommitted changes check (`main` at `D:/Side Projects/ProRez/ProRez`) `[V]`:**
- Current `main` is 25 local commits ahead of `origin/main` (`267398d`).
- Uncommitted M20E changes in `main` (12 modified + 4 untracked files in `extension/`, `lib/autofill/`, `lib/quick-apply/`, `app/api/extension/sessions/[sessionId]/access/`, `context/DECISIONS.md`) add a `progressHash: null` dirty-panel redraw check in `lib/quick-apply/telegram.ts`. Our `claimPackages` predicate in this branch explicitly preserves `progress_message_id IS NOT NULL AND progress_hash IS NULL` so merging later is compatible.
- Frontend polling check `[V]`: `StudioLiveSyncProvider` (`components/studio/studio-live-sync.tsx`) ONLY polls `/jobs/[jobId]/apply/status` while runs are active and pauses when hidden (0 idle queries). `AutoRefresh` (`components/projects/auto-refresh.tsx`, 5s) is used only on `/projects/builder/[buildId]` while `active === true`. Frontend polling was **not** a significant contributor to the 39.2 GB spike.
- Dev / benchmark scripts `[V]`: One-off scripts under `apps/web/scripts/` do not run continuously; `pg_stat_statements` confirms continuous 5s and 30s worker loops account for ~97% of egress.

---

## 2. Query Patterns Explaining Every Dashboard Statistic

**Measured `pg_stat_statements` collection window `[V]`:**
- `pg_stat_statements_info.stats_reset`: **`2026-11-24T05:07:09.520Z`** (`dealloc = 0`) → **`2026-12-14T19:33Z`** (**20.60 days**).
- `pg_stat_database.stats_reset`: `2026-11-13T21:18:31.602Z` (`5,788,370` commits, `198,525,259` `tup_returned`, `377,057` `tup_updated`).
- Total across `pg_stat_statements`: `3,284` unique normalized statements, `5,388,442` total calls, `39,411,807` total rows.
- Live proof of ongoing burn: between the owner's dashboard snapshot (`53,511` calls on `resume_accomplishments`) and our probe ~12 minutes later (`53,659` calls), `+148` calls accrued (~12.3/min = 2 packages every ~9.7s).

| Dashboard Entry | Dashboard Calls / Rows | Live Probe Calls / Rows (2026-12-14 19:33Z) | Exact SQL & Code Origin `[V]` | Returned vs Affected |
|---|---:|---:|---|---|
| `resume_accomplishments SELECT` | 53,511 / 3,638,748 | 53,659 / 3,648,812 (68.0 rows/call) | `loadEvidence()` (`lib/studio/master.ts:60`) called from `packageView()` (`lib/quick-apply/service.ts:355`) for 2 TG `with_letter` packages since Dec 12 05:32Z (2.58 days) | Returned |
| `evidence_claims SELECT` | 53,511 / 2,836,061 | 53,659 / 2,843,905 (53.0 rows/call) | `loadProfileRows()` (`lib/profile/load.ts:33`) inside same `loadEvidence()` call | Returned |
| `contributions SELECT` | 53,683 / 1,930,717 | 53,831 / 1,936,045 (36.0 rows/call) | `loadProfileRows()` (`lib/profile/load.ts:19`) inside same `loadEvidence()` call (+172 other calls) | Returned |
| `experiences SELECT` | 53,753 / 1,128,571 | 53,901 / 1,131,679 (21.0 rows/call) | `loadEvidence()` (`lib/studio/master.ts:60`) (+242 other calls) | Returned |
| *(Also in `loadEvidence`, not in top-11 excerpt)* | — | `claim_sources`: 53,657 / 7,136,381; `user_skills`: 54,863 / 4,004,999; `skills`: 54,863 / 4,004,999 + 53,659 / 1,395,134; `contribution_skills`: 53,659 / 2,092,701; `evidence_sources`: 53,657 / 1,609,710; `contribution_competencies`: 53,659 / 751,226; `evidence_metrics`: 53,657 / 321,942; `repositories`: 53,659 / 107,318; `master_resumes`: 53,902 / 53,902 | Remaining 9 queries executed on every `loadEvidence()` call (`lib/studio/master.ts:58-62` + `lib/profile/load.ts:19-38`) | Returned |
| `workflow_runs SELECT` | 106,863 / 427,452 | 107,159 / 428,636 (**4.000** rows/call) | `loadRuns()` (`lib/quick-apply/service.ts:303`) called **twice** per TG package tick: once in `advancePackage()` + once in `packageView()` (`53,580 × 2`), fetching the 4 bound run rows | Returned |
| `document_checks SELECT` | 106,862 / 106,862 | 107,158 / 107,158 (**1.000** row/call) + `genCheck`: 53,705 / 53,697 | `checkFor(review)` + `checkFor(letterReview)` (`lib/quick-apply/service.ts:338-339, 401`) + `genCheck` (`line 346`), fetching 225 KB + 12 KB + 27 KB JSONB per tick | Returned |
| `job_recommendations SELECT` | 23,644 / 513,831 | 23,664 / 513,891 (all shapes: 33,782 / 1,127,097) | `listRecommendations()` (`lib/recommend/service.ts:121`) called every 30s by `enqueueJobNotifications()` (`lib/telegram/alerts.ts:69`) (~8.25 active worker days) | Returned |
| `job_postings SELECT` | 9,525 / 611,958 | 9,545 / 612,138 (all 83 shapes: 118,245 / 1,197,558) | `listRecommendations()` (`include: { job }`) + `technicalInternshipCandidates()` (`take: 500`, `lib/telegram/alerts.ts:166`) every 30s (`technical_internships = true` in prod), plus `loadJobContext()` inside `packageView()` (54,983 / 54,983) | Returned |
| `source_observations UPDATE` | 786,659 / 0 | 787,246 / **0** | `touchIfKnown()` (`lib/ats/sync.ts:342, 452`) executed for every skipped posting across 365 boards | **Affected (0 rows)** |
| `application_packages lease UPDATE` | 80,151 / 80,150 | `releasePackage`: 80,373 / 80,372; `claimPackages`: 27,000 / 80,384 (2.98 rows/call) | `claimPackages()` (`lib/quick-apply/service.ts:583`) claims 3 idle packages (`2 review_ready`, `1 approved`) every ~8.3s; `releasePackage()` (`line 596`) releases each one individually (and bumped `updated_at`) | **Affected (~80.4k rows)** |
| `PgBouncer authentication` | 71,482 / 71,482 | 71,562 / 71,562 | `SELECT * FROM pgbouncer.get_auth($1)` triggered by Supavisor on frequent socket recycling (`maxLifetimeSeconds: 300`, `idleTimeoutMillis: 60_000`, implicit `max: 10`) across `worker:cloud` (port `6543`) + `web:cloud` + scripts | Internal auth lookup |

---

## 3. Measured vs Estimated Bandwidth Contribution

We strictly separate **measured Supabase egress**, **measured database row sizes**, and **estimated wire bandwidth**:

- **Measured Supabase Billing Egress (authoritative platform meter):** **`39.197 GB`** (784% of 5 GB free tier).
- **Measured per-row payload sizes (`octet_length(row_to_json(t)::text)` & exact `octet_length(result::text)` on live production DB, 2026-12-14) `[V]`:**
  - Active Telegram package #1 (`review_ready`): `review_check` = **225,442 B**, `letter_review_check` = **12,386 B**, `gen_check` = **26,924 B**, `4 × workflow_runs` = **37,002 B**, `letter` = **3,830 B**, `job` = **7,169 B**.
  - Active Telegram package #2 (`approved`): `review_check` = **211,512 B**, `letter_review_check` = **11,690 B**, `gen_check` = **27,343 B**, `4 × workflow_runs` = **37,331 B**, `letter` = **4,026 B**, `job` = **5,660 B**.
  - Single `loadEvidence()` call (structured mode, 13 queries): `master_resumes` (4,485 B) + `experiences` (24,570 B) + `resume_accomplishments` (36,226 B) + `user_skills` (31,537 B) + `contributions` (51,829 B, 36 rows) + `evidence_claims` (40,831 B, 53 rows) + `claim_sources` (22,477 B) + `evidence_sources` (18,525 B) + `skills`/`metrics`/`competencies`/`repositories` (~15 KB) ≈ **~245 KB raw JSON** (~192 KB PG wire text format).
  - Average `job_postings` row: **5,761 B** (`description` avg 4,705 B); average `job_recommendations` row: **3,680 B**.

| Contributor | Measured Calls / Rows (`pg_stat_statements`) | Estimated Wire Egress (20.6d window) | Estimated Share of 39.2 GB | Active Burn Rate |
|---|---:|---:|---:|---:|
| **1a. Quick Apply `packageView` → `document_checks`** | 160,863 fetches (53,659 ticks × 3 checks, 2.58d) | **~13.8 GB** *(exact JSONB bytes)* | **35.2%** | ~5.35 GB/day |
| **1b. Quick Apply `packageView` → `loadEvidence` (13 queries)** | 53,659 calls × ~588 rows/call (2.58d) | **~10.3 GB** *(~0.78× JSON wire adj.)* | **26.3%** | ~3.99 GB/day |
| **1c. Quick Apply `workflow_runs` + misc + protocol/TLS framing** | 107,159 `loadRuns` + ~1.5M query round-trips (2.58d) | **~5.1 GB** | **13.0%** | ~1.98 GB/day |
| **Subtotal — Root Cause #1 (Quick Apply Coordinator)** | **~1.7M queries in 2.58 days** | **~29.2 GB** | **74.5%** | **~11.3 GB/day** |
| **2a. Automation 30s `job_postings` (rec + tech internships)** | ~1.14M rows across 83 `IN(...)` shapes (~8.25 active d) | **~6.0 GB** | **15.3%** | ~0.73 GB/day |
| **2b. Automation 30s `job_recommendations`** | 513,891 full + 613k slim rows (~8.25 active d) | **~1.85 GB** | **4.7%** | ~0.22 GB/day |
| **2c. Automation 30s `user_skills` + `skill_evidence` + `job_locations`** | 23,758 profile loads + ~1.2M location rows | **~0.95 GB** | **2.4%** | ~0.12 GB/day |
| **Subtotal — Root Cause #2 (30s Career Automation)** | **~260k queries (~8.25 active worker days)** | **~8.8 GB** | **22.4%** | **~1.07 GB/day** |
| **3. Everything else** (787k `source_observations` no-op UPDATEs, 1.35M idle lane polls, 71.5k PgBouncer auths, web pages, Studio AI runs) | ~3.4M small queries / writes | **~1.2 GB** | **3.1%** | ~0.06–0.15 GB/day |
| **Estimated Total vs Measured Supabase Egress** | **5,388,442 calls / 39,411,807 rows** | **~39.2 GB** *(est.)* vs **39.197 GB** *(measured)* | **100%** | **~12.4 GB/day** *(currently live!)* |

> **Note:** Monthly target compliance (`< 2 GB/month`, `~67 MB/day`) is **not** claimed from estimates alone; it must be validated against the Supabase egress dashboard after deploying Phase 0/1 and observing representative daily workloads over ≥7 days.

---

## 4. M20.1B — Technology Evaluation and Final Architectural Recommendation

### Candidate Comparison

| Criterion | `node:sqlite` (`DatabaseSync`, Node 26 core) | `better-sqlite3` | PowerSync | ElectricSQL | Lightweight Version-Aware In-Memory Cache | Narrowly Scoped Custom Sync Engine on `node:sqlite` |
|---|---|---|---|---|---|---|
| **Runtime & Windows Compatibility** | **Native built-in** on owner's Node `v26.13.1` (verified SQLite `3.54.1` `[V]`). Zero `node-gyp`/MSVC build tools, zero ABI breakage. | Mature, synchronous, fast; requires prebuilt N-API binary or MSVC toolchain on Windows + `serverExternalPackages` in Next.js. | Requires hosted PowerSync Cloud or self-hosted Docker service + Postgres logical replication slot + MongoDB/storage bucket. | Requires always-on Elixir/OTP Docker container + Postgres logical replication slot (`wal_level = logical`). | Pure TypeScript, zero deps, works everywhere. | Uses `node:sqlite` (with a thin driver interface allowing `better-sqlite3` fallback). Zero extra daemons/containers. |
| **Licensing & Cost** | MIT (Node.js) / Public Domain (SQLite) — **\$0** | MIT — **\$0** | FSL / Paid cloud tiers (self-hosting still adds service ops & WAL slot egress) | Apache 2.0 (self-hosted Docker) — **\$0** software, adds infra complexity | Internal — **\$0** | Internal — **\$0** |
| **Bandwidth & Supabase Free Tier Fit** | Local disk reads = **0 remote egress** | Local disk reads = **0 remote egress** | Logical replication slot streams all WAL changes continuously (risks Free-tier slot limits & adds WAL egress). | Logical replication slot streams WAL to Electric proxy; extra hop and Free-tier replication constraints. | Eliminates repeat reads within one process lifetime; lost on restart (Next dev HMR / worker restart). | **Optimal:** pulls only committed journal deltas for eligible read tables; < 5 MB full snapshot; ~KB/day incremental sync. |
| **Multi-Process (`web:cloud` + `worker:cloud`)** | **Yes** via SQLite WAL mode + `busy_timeout` + single-writer sync ownership (`worker:cloud` writes cache; `web:cloud` reads + write-through). | **Yes** (same WAL model). | Yes (via separate sync daemon). | Yes (via HTTP shape proxy). | **No** — separate memory spaces; stale across web/worker unless invalidated. | **Yes** — shared local WAL SQLite file with atomic transactions and immediate write-through invalidation. |
| **Recovery Semantics** | Persistent across restarts; atomic rebuildable file. | Persistent across restarts; atomic rebuildable file. | Complex bidirectional upload queue & conflict resolution (unneeded; ProRez forbids offline writes). | Read-only shapes (no built-in SQLite persistence; still need local ingestion layer). | Cold cache on every restart. | Durable `xid8`-ordered change journal + `pg_snapshot_xmin` cursor + automatic full-resnapshot on expired cursor/corruption. |
| **Operational Complexity** | **Lowest** | Low | **High** | **Medium–High** | **Lowest** | **Low–Medium** (single library module, ~600–900 LOC, zero external services). |

### Final Architectural Recommendation (Evidence-Driven)

**Reject PowerSync and ElectricSQL.** Both are designed for multi-device fleets and require separate always-on sync services plus PostgreSQL logical replication slots — unnecessary operational complexity for a single-PC personal app whose entire active working set is `< 7 MB` and where offline writes are explicitly forbidden.

**Adopt a 3-Phase Pragmatic Plan:**

1. **Phase 0 — Immediate Bug Fixes & Diagnostics (Completed on this branch, zero migrations):**
   - Eliminates the ~12.4 GB/day polling bugs immediately (projected ~96–98% egress reduction on restart once approved/merged).
2. **Phase 1 — Remaining Cloud & Polling Optimizations (M20.1F, zero migrations):**
   - Adaptive idle backoff across all 6 worker lanes (e.g., Studio 3s → 15s when idle, Projects 5s → 30s, Outbox 5s → 20s, Repo Sync/AI 15–20s → 60s; instant wake when local UI or Telegram enqueues work).
   - Selective column projections on `OverviewPage`, `ApplicationsPage`, `JobsPage`, and `loadWorkspace` (stop downloading 40 full `resume_artifacts.content` JSONs and 25 full `workflow_runs.result` JSONBs just for sidebar lists; reuse `loadWorkspace` evidence inside `QuickApplyPanel`).
   - Prune or cap `board_sync_runs.details` (currently 21.9 MB = 33% of DB storage; retain full details for last 7 days or failures only).
   - **Expected outcome of Phase 0 + Phase 1 alone:** **< 20–40 MB/day (~0.6–1.2 GB/month)** — already below the 2 GB/month target with zero new infrastructure!
3. **Phase 2 — Narrowly Scoped Local-First SQLite Read Cache + Durable Journal (M20.1C + M20.1D + M20.1E, behind `PROREZ_LOCAL_CACHE_ENABLED=false` default-off flag):**
   - Built on **`node:sqlite` (`DatabaseSync`)** in WAL mode (zero native addons on Windows!), with a tiny storage adapter so `better-sqlite3` remains a drop-in fallback if needed.
   - Synced one-way from Supabase PostgreSQL via a **durable transactional change journal (`sync_change_journal`)** with **`xid8` + `pg_snapshot_xmin` commit-ordered checkpointing** (never sequence-only or timestamp-only!), plus lightweight wake-up signals (preferring `LISTEN/NOTIFY` over the worker's existing `DIRECT_URL` session connection or Supabase Realtime Broadcast with `{ scope, seq_hint }` — zero PII in broadcasts!).
   - Gives instant `< 2 ms` local reads for Master Résumé, Evidence, Skills, Jobs, Recommendations, Document Checks, and Dashboard views, offline read resilience with explicit freshness indicators, and `< 5–10 MB/day` total Supabase egress even under heavy daily résumé generation (10+ tailored résumés/day).

---

## 5. Immediate Mitigation Changes & Local Verification Results

All changes live on isolated branch `feat/m20.1-egress-optimization` (`D:/Side Projects/ProRez/ProRez-m20-1`). No production processes were restarted or modified, and no production migrations were applied.

### Implemented Mitigations

1. **Quick Apply Coordinator (`apps/web/lib/quick-apply/service.ts`, `apps/web/lib/quick-apply/telegram.ts`):**
   - Narrowed `claimPackages()` so idle `review_ready`/`approved` packages that are already notified and have no newer Studio artifacts, missing review bindings, dirty panels (`progress_hash IS NULL`), or approval mismatches are **not claimed or leased** every 5s.
   - Switched `releasePackage()` to raw SQL (`UPDATE application_packages SET lease_owner = NULL, lease_expires_at = NULL ...`) so releasing a lease never bumps `updated_at`.
   - Added `changed` flag to `AdvanceResult`; `runPackageCoordinator()` skips `notify()` when a package had no change and is settled.
   - Fixed `notifyV2()` to reuse its computed `packageView` via `statusReplyFromView()` instead of calling `packageView()` twice.
2. **30-Second Recommendations & Alerts (`apps/web/lib/recommend/service.ts`, `apps/web/lib/telegram/alerts.ts`):**
   - `refreshRecommendations()` checks `skillsVersion` + pending job IDs **first** and returns `0` immediately when no jobs need re-scoring, skipping `recommendationProfile()` (`user_skills` + `skill_evidence`) completely.
   - Added `listAlertRecommendations()` slim projection (omits `job_recommendations.requirements` JSONB and `job_postings.description` text) and pre-excludes already-handled `notification_outbox` job IDs in both `listAlertRecommendations()` and `technicalInternshipCandidates()` (while keeping the authoritative `FOR UPDATE` deduplication inside the transaction).
3. **ATS Sync No-Op Observation Updates (`apps/web/lib/ats/sync.ts`):**
   - Replaced `enrichedPostingIds()` with `boardObservationIndex()` (one lightweight SQL query returning `(ats_posting_id, has_desc)` for the board) and guarded `touchIfKnown()` with `boardObs.known.has(posting.postingId.toLowerCase())`, eliminating ~99.99% of no-op `source_observations UPDATE` calls.
4. **Duplicate Reads & Pool Tuning (`apps/web/app/page.tsx`, `apps/web/lib/studio/worker.ts`, `apps/web/lib/db/client.ts`):**
   - `OverviewPage` builds `jobIndex` from the already-loaded `getJobsWithMatches()` list instead of fetching the entire `job_postings` table twice in parallel.
   - `lib/studio/worker.ts` caches `loadEvidence()` per task run so `pseudonymsFor` and the task handler never fetch evidence twice.
   - `lib/db/client.ts` caps default `max` pool size at `5` (tunable via `PROREZ_DB_POOL_MAX`), raises default `idleTimeoutMillis` to `120_000` (`PROREZ_DB_IDLE_MS`) and `maxLifetimeSeconds` to `900` (`PROREZ_DB_MAX_LIFETIME_SECONDS`).
5. **Bounded Privacy-Safe DB Diagnostics (`apps/web/lib/db/diagnostics.ts`, `apps/web/lib/db/diagnostics.test.ts`):**
   - Disabled by default (`PROREZ_DB_DIAGNOSTICS=true` to enable).
   - Instruments `pg.Pool` clients once each (no double-counting), records normalized SQL fingerprints (literals and parameter values stripped, max 140 chars, max 200 distinct entries + overflow bucket), call counts, returned vs affected rows, estimated bytes, durations, and connection opens — zero PII, zero résumé prose, zero credentials.

### Local Verification Results (0 AI calls, 0 live Telegram requests)

| Check / Suite | Result `[V]` |
|---|---|
| `tsc --noEmit` | **Clean** (`exit 0`) |
| `eslint` (all 11 touched/added files) | **Clean** (0 errors, 0 warnings) |
| Unit tests (`diagnostics`, `quick-apply`, `telegram`, `technical`, `ats`, `recommend/engine`) | **58 / 58 passed** (6 files) |
| New M20.1A DB regression suite (`tests/db/m20-1-egress-mitigations.db.test.ts`) | **3 / 3 passed** (verifies 0 idle Quick Apply leases/evidence/checks + Studio edit invalidation preserved; 1 vs 41 `source_observations` UPDATEs in ATS sync; 0 idle `user_skills`/`skill_evidence`/`job_postings` fetches in recommendations & alerts) |
| Existing DB suites (`m19-quick-apply`, `studio`, `ats-sync`, `telegram-actions`, `milestone4`, `sync-accounting`, `telegram-technical-internships`) | **76 / 76 passed** (7 files) |

---

## 6. Implemented Local SQLite Foundation (M20.1C) & Corrected Synchronization Protocol (M20.1D)

### Local SQLite Foundation (`M20.1C` — Implemented Offline, Default OFF)

- **Driver & Runtime `[V]`:** Built-in Node.js `node:sqlite` (`DatabaseSync`, SQLite `3.54.1` on Node `v26.13.1`), loaded via `createRequire(import.meta.url)` in `apps/web/lib/cache/sqlite.ts` — zero native build tools or `node-gyp` on Windows.
- **Feature Flags (disabled by default):** `PROREZ_LOCAL_CACHE_ENABLED=false` (default), `PROREZ_LOCAL_CACHE_DIR` (optional override).
- **File location & privacy:** Outside Git in `%LOCALAPPDATA%\ProRez\cache\<workspace-hash>\evidence-cache.sqlite` (`0o700` dir mode; `*.sqlite`, `*.sqlite-wal`, `*.sqlite-shm`, `.prorez-cache/` added to `.gitignore`).
- **Per-workspace isolation:** Keyed by `sha256(normalizedDbHost + port + dbName + userId)` (first 24 hex chars) stored in `_cache_meta.workspace_key`. Workspace mismatch triggers automatic clean rebuild.
- **SQLite PRAGMAs:** `journal_mode = WAL`, `synchronous = NORMAL`, `busy_timeout = 5000`, `foreign_keys = ON`, `temp_store = MEMORY`.
- **Initial Scope (Evidence Domain — `apps/web/lib/cache/evidence-cache.ts`):**
  - `cache_master_resumes`, `cache_experiences`, `cache_accomplishments`, `cache_contributions`, `cache_evidence_claims` (indexed by `user_id`, `experience_id`, `contribution_id`), plus `_cache_meta` and `_cache_metrics` (`hits`, `misses`, `invalidations`, `rebuilds`, `remote_queries`, `sync_failures`, `offline_hits`).
  - Routed centrally through `loadEvidence()` (`apps/web/lib/studio/master.ts`) preserving the exact public `Evidence` interface and `hash` provenance. Immediate post-commit invalidation (`invalidateLocalEvidenceCache`) wired into `importMasterResume`, `saveMasterHeader`, `updateAccomplishment`, and `addAccomplishment`.
  - **Benchmarks (`cache.test.ts`, `m20-1-sqlite-and-sync.db.test.ts`) `[V]`:**
    - 200 full-profile reads (21 experiences, 84 accomplishments): **`0.258 ms` avg**, **`0.360 ms` p95**, **`0.527 ms` max** (sub-millisecond, no event-loop starvation).
    - Parity vs localhost PostgreSQL (`loadEvidenceAuthoritative`): **`0.148 ms` SQLite vs `2.859 ms` local PG (`19.4×` faster locally; >200× vs remote Supabase WAN)**.
    - Warm SQLite hit with domain fingerprint validation: **1 query, 1 row, `< 256 B` wire payload** (vs 13 queries / ~245 KB full hydration).
- **Atomic rebuild & offline fallback:** `atomicRebuildSqlite()` builds into a staging file, verifies `PRAGMA quick_check(1)`, checkpoints WAL (`TRUNCATE`), and atomically swaps into place. Corruption or schema-version mismatch auto-rebuilds. When Supabase is unreachable, eligible cached reads return `{ freshness: { source: "sqlite_offline_fallback", stale: true } }`; independent offline writes remain forbidden.

### Why Naive `seq`-Only + `txid < xmin` Fails (Mandatory §4 Correction)

Neither PostgreSQL `BIGSERIAL` sequence order nor `xid8` transaction-ID order is commit order:
- **Deterministic two-transaction counterexample (proven in `tests/db/m20-1-sqlite-and-sync.db.test.ts` `[V]`):**
  1. `TxA` starts first, acquires lower `txid` (`txid_A < txid_B`), delays journal insert.
  2. `TxB` starts second, acquires higher `txid` (`txid_B > txid_A`), inserts first and gets **lower** sequence (`seq_B < seq_A`).
  3. `TxA` inserts second (`seq_A > seq_B`) and **commits** while `TxB` remains open.
  4. Poll 1 runs with `xmin <= txid_B`: sees `TxA` (`txid_A < xmin`) and advances a naive `seq`-only cursor to `seq_A`.
  5. `TxB` commits. Poll 2 runs `WHERE seq > seq_A AND txid < xmin2`: **`TxB` is permanently skipped** because `seq_B < seq_A`!

### Corrected Two-Tier Synchronization Protocol (`apps/web/lib/cache/sync-protocol.ts`)

1. **Tier 1 (Initial Rollout for Evidence Domain — Domain-Level Revision Invalidation):**
   - For the ~245 KB Evidence domain (mutated only a few times/week), `fetchEvidenceRevisionFingerprint()` computes a single ~140-byte revision fingerprint across `master_resumes`, `app_users.skills_version`, `user_skills`, `experiences`, `resume_accomplishments` (+ `contributions`, `evidence_claims`, `evidence_metrics`, `repositories` in `structured` mode) combined with `evidenceMode` and `eligibility`.
   - Zero schema migrations required; zero partial-FK or reordered-event hazards; atomic snapshot refresh on mismatch; instant post-commit invalidation on local writes; `LISTEN/NOTIFY` wake-up for cross-process invalidations.
2. **Tier 2 (Larger Growing Tables — Corrected `(txid, seq)` Invalidation Journal, Future Additive Migration):**
   - **Cursor & Query (`fetchSafeJournalBatch`):** Lexicographic `(txid, seq)` cursor gated by `txid < pg_snapshot_xmin(pg_current_snapshot())`:
     ```sql
     SELECT seq::text AS seq, txid::text AS txid, table_name, entity_id, op
     FROM public.sync_change_journal
     WHERE txid < $cur_xmin::xid8
       AND (txid > $last_txid::xid8 OR (txid = $last_txid::xid8 AND seq > $last_seq::bigint))
     ORDER BY txid ASC, seq ASC
     LIMIT $limit;
     ```
     Because `txid < cur_xmin` guarantees **every** transaction with `txid < cur_xmin` has already completed (committed or rolled back), ordering by `(txid ASC, seq ASC)` can NEVER skip a late-committing transaction (`TxB` has `txid_B > txid_A`, so Poll 2 delivers `TxB` even though `seq_B < seq_A` `[V]`).
   - **No Stale Overwrites:** Journal rows are treated strictly as **entity invalidation signals** (never replaying stale row snapshots). Coalesced `(table_name, entity_id)` keys are re-fetched authoritatively from PostgreSQL (or deleted locally if absent) so late/reordered events can NEVER overwrite newer committed entity state `[V]`.
   - **Safe Initial Snapshot Transition (`captureSnapshotCursor`):** Inside `BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY`, capture `snap_xmin = pg_snapshot_xmin(pg_current_snapshot())` and seed `cursor = { txid: snap_xmin - 1, seq: MAX_INT64 }`. Every transaction with `txid < snap_xmin` is visible in the snapshot; every concurrent in-flight transaction has `txid >= snap_xmin` and is guaranteed to be delivered on the first incremental poll `[V]`.
   - **Journal Retention & Crash-Safe Advancement:** Maintenance records `min_retained_txid`. If `cursor.txid < min_retained_txid`, `fetchSafeJournalBatch` returns `expired: true` to force an atomic full resnapshot `[V]`. Both entity writes and cursor updates execute inside a single SQLite `BEGIN IMMEDIATE ... COMMIT` transaction so crashes roll back atomically `[V]`.
3. **Wake-Up Channel (`startPgWakeupListener` — Verified on Live Supabase `DIRECT_URL` `[V]`):**
   - Verified `DIRECT_URL` (port `5432`, Supabase session pooler) supports `LISTEN/NOTIFY` reliably (`114.9 ms` round-trip, `receivedCount: 1` on live production DB `[V]`).
   - Enforces refusal of transaction-mode pooler URLs (port `6543` / `pgbouncer=true`).
   - One dedicated persistent connection, zero long-running transactions, non-sensitive scope-only payloads (`{ "scope": "evidence" }`), burst coalescing (`coalesceMs`), exponential-backoff reconnect with automatic catch-up, and bounded periodic reconciliation (`reconcileMs`). Supabase Realtime Broadcast remains the documented fallback if persistent `DIRECT_URL` connections ever prove unstable.

---

## 6B. Phase 0 Live Deployment & Phase 1 (M20.1F) Summary

### Phase 0 — Deployed to Local `main` (`6948b14`) & Verified Live `[V]`
- Reconciled cleanly with Claude's M20E (`0aa2105`), Stage 2 offline (`31d4b9c`), and handoff (`2534ab3`) commits on local `main`.
- Semantic reconciliation verified: M20E `progressHash: null` dirty-panel redraws, `api === null` safety, revoked `telegram_connections` loop prevention, notification retries, changed notification preferences, and concurrent ATS observation safety.
- Production `worker:cloud` and `web:cloud` restarted on local `main` (`6948b14`) with exactly one active worker. Live bounded `pg_stat_statements` verification confirmed **zero** idle `resume_accomplishments`, `evidence_claims`, `contributions`, `experiences`, `document_checks`, `workflow_runs`, and `releasePackage` queries on settled packages, with `application_packages.updated_at` completely unchanged `[V]`.

### Phase 1 (M20.1F) — Implemented Offline on `feat/m20.1-egress-optimization` `[V]`
- **Adaptive idle backoff & cross-lane wake-up (`apps/web/lib/worker/backoff.ts`):**
  - Studio lane: `3s → 15s` idle (`60s` stale-sweep gate); Quick Apply coordinator: `5s → 30s`; Telegram outbox: `5s → 30s` (`60s` stale-sweep gate, skipping empty `BEGIN/COMMIT` tx on non-sweep ticks); Telegram commands: `22s` long-poll preserved (unchanged responsiveness) with local wake-up of coordinator + outbox + studio on incoming commands/callbacks; Projects runner & task lane: `5s → 30s` (`60s` stale-sweep gate); Repo index: `15s → 60s`; Repo AI: `20s → 60s`; ATS worker: `30s → 60s` + wakes career automation immediately when new postings arrive.
- **Selective projections & duplicate read elimination:**
  - Slim job listing projection (`listJobSummaries` / `getJobSummaries` / `getJobSummariesWithMatches`) omits `job_postings.description`, `responsibilities`, and `qualifications` on `OverviewPage`, `JobsPage`, and `ApplicationsPage` (fields verified unused by `JobsExplorer`, `filterJobs`, and `ApplicationsPage`).
  - `loadWorkspace` (`apps/web/lib/studio/load.ts`) omits `resume_artifacts.content` on the 40-version history list (computes entry/bullet counts via SQL `jsonb_array_length` and loads full `content` only for the selected version + immediate parent).
  - `QuickApplyPanel` (`components/studio/quick-apply-panel.tsx`, `app/jobs/[jobId]/apply/page.tsx`) reuses `loadWorkspace`'s already-loaded `evidence` and `job` via `packageView(..., { evidence, job })`, eliminating duplicate `loadEvidence()` + `loadJobContext()` calls per `/apply` page load.
- **Batched unchanged ATS observation touches (`apps/web/lib/ats/sync.ts`):**
  - Unchanged active postings on a board are touched in **1 `updateMany` per board** (instead of `N` sequential `ingestPosting` round-trips), with automatic fallback to `ingestPosting` if row counts diverge under concurrent writes.
- **Quantified `board_sync_runs` Retention Policy (Proposal Only — NO Production Rows Deleted) `[V]`:**
  - Live production measurement (`2026-12-14`): `board_sync_runs` holds **10,636 rows / 58.8 MB** raw JSON (**21.9 MB** TOAST-compressed on disk = **33% of 67 MB DB**), of which **51.97 MB (89.2%)** is `details` JSON:
    - `0–7d succeeded`: 7,553 runs / 33.58 MB `details`
    - `7–14d succeeded`: 1,992 runs / 10.39 MB `details`
    - `14–30d succeeded`: 157 runs / 1.27 MB `details`
    - `>30d succeeded`: 76 runs / 0.74 MB `details`
    - `failed/partial` (all ages): ~858 runs / ~5.99 MB `details`
  - **Recommended policy (pending owner approval):** Keep full `details` for `failed`/`partial` runs for 30 days and `succeeded` runs for 3 days (or cap `details` array at summary counts for clean zero-change runs); NULL out `details` on `succeeded` runs older than 3 days (retaining scalar run metrics `fetched/created/updated/closed/duration` for 90 days). Expected savings: **~42–48 MB raw (~16–18 MB disk, ~25% of total DB size)** and stops ongoing ~5 MB/day uncompressed growth.

---

## 6C. Phase 1 Live Deployment, Local-First Freshness, Authoritative Write/PDF Audit & Shadow Canary `[V]`

### Phase 1 (`beaa561`) & Phase 2 Foundation (`882ac50`, flags OFF) — Deployed Locally to `main`
- **Independently reversible commits:**
  - `6948b14` — Phase 0 (`M20.1A/B` emergency polling mitigations & bounded diagnostics)
  - `beaa561` — Phase 1 (`M20.1F` adaptive worker backoff, cross-process `LISTEN/NOTIFY` wake-up, selective projections, batched ATS touches, opt-in local PDF artifact cache)
  - `882ac50` — Phase 2 (`M20.1C/D/E` offline `node:sqlite` WAL foundation, freshness policies, complete 14-table fingerprint, corrected `(txid, seq)` sync, bounded evidence-only shadow mode — ALL cache flags disabled by default)
- **Measured Live Query Reductions (No `pg_stat_statements` Reset; `stats_reset = 2026-11-24T05:07:09.520Z`) `[V]`:**
  - **Pre-Phase-0** (3.13m): `721.2 calls/min`, `8,865.8 rows/min`
  - **Phase 0 Sustained** (43.44m active `worker:cloud`): `245.4 calls/min`, `97.7 rows/min` (**-98.9% rows/min**, 0 idle evidence/check/workflow reads, `packagesUnchanged: true`)
  - **Phase 1 Live** (1.60m startup+idle window, `PID 22416` with `pg_wakeup_connected channel=prorez_wake`): `95.5 calls/min` (**-61.1% further drop vs Phase 0; -86.8% total vs Pre-Phase-0**); `studio_claim` `19.2 → 4.37/min`, `studio_stale` `19.2 → 1.25/min`, `outbox_claim` `11.5 → 3.12/min`, `outbox_stale` `11.5 → 1.25/min`, `project_tasks_claim` `11.7 → 3.12/min`, `app_packages_claim` `11.7 → 3.12/min` (0 affected rows).
  - **Cross-Process Wake-Up `[V]`:** Live Supabase cross-pooler probe (`DATABASE_URL` port `6543` → `DIRECT_URL` port `5432`) measured **`62.48 ms`** RTT; local DB integration test measured **`54.36 ms`** waking a 30s backed-off `studio` lane.
  - **Dashboard Latency (`http://127.0.0.1:3000`, slim projections):** `/` HTTP 200 (`1493 ms` cold dev compile), `/jobs` HTTP 200 (`79 ms`), `/applications` HTTP 200 (`84 ms`).

### Revised Local-First Freshness Policy (§B) & SQLite Reliability (§D)
- **Freshness Policies (`apps/web/lib/cache/evidence-cache.ts`):**
  1. `routine_display` (default when `PROREZ_LOCAL_CACHE_ENABLED=true`): pure local SQLite (**0 Supabase queries**) when initialized, un-invalidated, and within `PROREZ_LOCAL_CACHE_RECONCILE_MS` (default `120_000` ms, clamped `60_000–300_000` ms).
  2. `authoritative_boundary` (wired into `lib/studio/worker.ts` & `lib/quick-apply/service.ts` generation boundaries): verifies the authoritative revision fingerprint at the operation boundary before serving or refreshing atomically.
  3. `offline_fallback`: returns cached data with `{ source: "sqlite_offline_fallback", stale: true, unverified: true }`; independent offline writes remain forbidden.
  4. Authorization, approvals, submissions, leases, and queue ownership remain 100% authoritative Supabase operations.
- **Complete 14-Table Evidence Fingerprint & Atomicity (§C):**
  - `fetchEvidenceRevisionFingerprint()` uses `count(*)`, `max(updated_at)`, and order-independent `bit_xor(hashtextextended(...))` across `master_resumes`, `app_users.skills_version`, `user_skills`, `skills`, `skill_evidence`, `experiences`, `resume_accomplishments` (+ `contributions`, `evidence_claims`, `evidence_metrics`, `claim_sources`, `evidence_sources`, `contribution_skills`, `contribution_competencies`, `repositories` in `structured` mode) — detecting inserts, updates, deletions, and external raw SQL edits `[V]`.
  - `fetchConsistentEvidenceSnapshot()` captures `pg_snapshot_xmax`, `revisionFingerprint`, and `loadEvidenceAuthoritative()` inside ONE `REPEATABLE READ` transaction; in-process refresh coalescing + SQLite `BEGIN IMMEDIATE` monotonic `snapshot_xmax` guard prevent stale concurrent overwrites `[V]`.
  - All 8 application evidence-writer modules emit post-commit `markEvidenceMutated(db, userId)` (local invalidation + non-sensitive `pg_notify('prorez_sync', '{"scope":"evidence"}')`): `lib/studio/master.ts`, `lib/studio/service.ts`, `lib/skills/service.ts`, `lib/profile/backfill.ts`, `lib/projects/publish.ts`, `lib/repo-ai/service.ts`, `lib/repo-ai/workflow.ts`, `lib/repo-ai/worker.ts`, and `lib/repo-index/worker.ts`. External Supabase SQL edits do **not** emit `pg_notify` (no DB triggers deployed) and are caught by periodic reconciliation (`60–300s`) and boundary checks.
- **Windows SQLite Reliability (`node:sqlite`, bundled SQLite `3.54.1`) (§D):**
  - **Never unlinks or renames an active DB file while open in another process:** normal rebuilds and schema transitions execute transactionally in-place (`BEGIN IMMEDIATE` + nested `SAVEPOINT` support + `PRAGMA wal_checkpoint(PASSIVE)`); genuine corruption rolls forward to generation `N + 1` (`evidence-cache-g<N+1>.sqlite`) via atomic `.gen.json` pointer rename `[V]`.
  - Verified with real multi-process Windows child Node concurrency + mid-transaction `SIGKILL` recovery (`cache.test.ts`, 0 corruption, 0 uncommitted dirty rows) `[V]`.

### Live Read-Only Evidence-Only Shadow Canary Results (§F) `[V]`
Executed against live production Supabase (read-only, zero mutations, production reads unchanged):
- **`legacy` mode (20 experiences, 64 accomplishments, 73 skills):** Authoritative `532.59 ms` (5 queries, 236 rows, `73,938 B`) vs Shadow Warm SQLite `0.84 ms` (**exact hash parity** `a726004a3b410268d7c093a997bdfbc1`), `routine_display` **`0.755 ms` (0 remote queries, 0 B)**, `authoritative_boundary` **`64.34 ms` (1 query, 186 B)**.
- **`structured` mode (21 experiences, 72 accomplishments, 73 skills):** Authoritative `680.96 ms` (14 queries, 575 rows, `185,733 B`) vs Shadow Warm SQLite `1.547 ms` (**exact hash parity** `fa9c6a6db707b32cfa4ecccf666e1cb6`), `routine_display` **`1.062 ms` (0 remote queries, 0 B)**, `authoritative_boundary` **`61.10 ms` (1 query, 427 B)**.
- Sampling throttle (`throttled` within 60s), external raw SQL drift detection + self-heal, and background no-op reconciliation all verified `[V]`.

### Authoritative Write Paths & Local PDF Artifact Cache Audit
- Every Master Skills, repository evidence, master résumé, document version, application, and preference mutation commits authoritatively to Supabase first; failures never mark local caches as saved.
- **PDF storage audit:** Studio exports (`lib/documents/store.ts`) already default to local filesystem storage (`~/.prorez/storage`, `0 GB / 1 GB` Supabase Storage used), with `PROREZ_STORAGE_BACKEND=supabase` available as an optional private-bucket backup (kept OFF by default).
- **Local PDF artifact cache (`apps/web/lib/studio/pdf-cache.ts`, default OFF via `PROREZ_PDF_CACHE_ENABLED=false`):** Keyed by SHA-256 of `(PDF_CACHE_RENDERER_VERSION, kind, artifactId, contentHash, template, formatKey, title)`, wired into `lib/quick-apply/documents.ts` and `lib/studio/worker.ts`. Reuses identical PDFs on delivery retries and Studio exports while enforcing authoritative Supabase ownership/binding/approval checks first; fresh installations regenerate identical PDFs cleanly from Supabase JSON `[V]`.

### Future Cache Domain Evaluation (§G — Post-Evidence Activation)
| Domain | Size / Churn | Recommended Sync Strategy | Rationale |
|---|---|---|---|
| **1. Master Skills & Analytics** | Tiny (~60 KB), rare writes | **Domain-level revision invalidation** (`skills_version` + `bit_xor` hash) | Too small & infrequent to justify journal triggers. |
| **2. Resume & Cover Letter Artifacts** | Immutable version rows (~5–30 KB each) | **Append-only immutable cache by `(id, content_hash)`** + lightweight list fingerprint | Artifacts are immutable once created; approval state always re-checked authoritatively in Supabase. |
| **3. Application History** | Small (~50–200 rows), low write rate | **Domain-level invalidation** (`max(updated_at)` + `count`) for UI lists; authoritative reads for mutations | Fits in < 200 KB; actions always validate against Supabase. |
| **4. Job Postings & Recommendations** | Growing catalog (192 → thousands of rows), periodic ATS batches | **Corrected `(txid, seq)` incremental invalidation journal** (future additive migration, NOT yet deployed) | Only domain large/active enough to benefit from incremental row-level invalidation over full domain refresh. |

---

## 6D. Architecture Simplification — Domain Revision Counters, Single-Writer SQLite, Event-Driven 60s Queues & Egress Monitoring (Superseding Row-Level Journal) `[V]`

Following an independent architecture review, the row-level `sync_change_journal` cursor machinery (`SyncCursor`, `JournalEntry`, `captureSnapshotCursor`, `fetchSafeJournalBatch`) and timestamp/hash-based `fetchEvidenceRevisionFingerprint` were **removed and superseded** by a much simpler, strictly authoritative design proportionate to ProRez's `< 7 MB` active dataset:

1. **Authoritative Domain Revision Counters (`apps/web/docs/m20-1/SYNC_REVISIONS_MIGRATION_PROPOSAL.sql` — Proposal Only, NOT Applied to Production):**
   - Table `public.sync_revisions(user_id UUID, domain TEXT, rev BIGINT, updated_at TIMESTAMPTZ(3))`, RLS enabled, revoked from `anon`/`authenticated` (role-guarded so identical SQL runs cleanly on local Postgres and Supabase).
   - Initial 6 domains: `evidence`, `jobs`, `recommendations`, `settings`, `documents`, `applications` — starting with **`evidence` only**.
   - **Complete 15-table evidence trigger coverage** (verified in `tests/db/m20-1-sqlite-and-sync.db.test.ts` `[V]`): `master_resumes`, `app_users` (`skills_version` only), `user_skills`, `skills` (`name`/`category` only), `skill_evidence`, `experiences`, `resume_accomplishments`, `contributions`, `evidence_claims`, `evidence_metrics`, `claim_sources`, `evidence_sources`, `contribution_skills`, `contribution_competencies`, `repositories` (`disclosure`/`status` only — ignores sync heartbeats like `last_attempt_at`).
   - Uses **`FOR EACH STATEMENT`** transition-table triggers (`REFERENCING NEW/OLD TABLE`) + ascending `ORDER BY user_id ASC` lock ordering: a bulk insert of 10 accomplishments increments `rev` by **1** (not 10), deadlocks are prevented, transaction `ROLLBACK` reverts both `rev` and `pg_notify`, cascading deletes bump `rev`, and raw SQL edits without `updated_at` changes are caught `[V]`.
2. **True Single-Writer SQLite (`apps/web/lib/cache/sqlite.ts`, `apps/web/lib/cache/evidence-cache.ts`, `apps/web/lib/cache/sync-protocol.ts`):**
   - **ONLY `worker:cloud` writes to SQLite** (`openLocalSqlite`, `syncEvidenceDomainToSqlite`).
   - **`web:cloud` and all other consumers open strictly READ-ONLY handles** (`openLocalSqliteReadOnly` → `DatabaseSync(..., { readOnly: true })`; verified SQLite rejects any write attempt with `SQLITE_READONLY` `[V]`).
   - **Immediate Read-After-Write:** `web:cloud` never copies individual writes into SQLite. `markEvidenceMutated(db, userId)` records a short in-process post-write fence and notifies the worker via `pg_notify('prorez_sync')`; web reads fall through to authoritative Supabase until the worker publishes a strictly newer revision in SQLite, then automatically resume 0-query SQLite reads `[V]`.
   - **Authoritative Generation Grounding (§H):** Before résumé/cover-letter generation or approval (`policy: "authoritative_boundary"`), verifies `sync_revisions.rev`, matches cached revision or fetches authoritatively inside one `REPEATABLE READ` transaction, records BOTH `evidenceHash` and `evidenceRevision` in generation/approval provenance (`generation-request.ts`, `studio/service.ts`), and **refuses** stale offline evidence `[V]`.
   - **Removed complexity:** Deleted `SyncCursor`, `JournalEntry`, `JournalBatchResult`, `compareUint64`, `captureSnapshotCursor`, `fetchSafeJournalBatch`, `fetchEvidenceRevisionFingerprint`, `runBoundedEvidenceShadowCheck` (replaced with clean single-writer revision sync), `atomicRebuildSqlite`, and SQLite `_cache_metrics` write table (moved to zero-contention in-process counters).
3. **Event-Driven Worker Queues (`~60s` Slow Fallback Poll when `LISTEN prorez_wake` Connected):**
   - `sync-worker.ts` passes `isEventDriven: () => Boolean(pgWakeup?.connected())` to `studio`, `packages`, and `delivery` lanes (`projects` already 60s; `repoSync`/`repoAi` 120s). When `DIRECT_URL` port `5432` `LISTEN prorez_wake` is healthy, idle fallback stretches to **60s** while cross-process `pg_notify` wakes backed-off lanes in **`31–62 ms`** `[V]`; if `LISTEN` disconnects, lanes automatically tighten back to `20–30s`.
4. **Application-Estimated Egress Monitoring & Persistent Deduplicated Alerts (`apps/web/lib/db/egress-monitor.ts`):**
   - Extends `lib/db/diagnostics.ts` with subsystem breakdown (`evidence`, `studio`, `quick_apply`, `ats_sync`, `recommendations`, `telegram`, `projects`, `repo_sync`, `other`), idle query counts, cache hit rate, sync lag, listener connectivity, daily MB, and projected monthly MB — explicitly tagged `source: "application_estimated"`.
   - Configurable thresholds (**67 MB** Warning, **100 MB** High, **167 MB** Critical), persisted across restarts in `%LOCALAPPDATA%\ProRez\egress-monitor-state.json` to prevent alert spam, with optional Telegram outbox delivery (`PROREZ_EGRESS_ALERTS_ENABLED=false` default off).

---

## 7. Complete Table-by-Table Cache Classification (All 83 Prisma Tables)

**Classes:**
- **Class 1 (Local-first read eligible):** Safe to serve directly from local SQLite for UI, matching, and AI writer evidence hydration (with evidence revision hash retained in generated-document provenance).
- **Class 2 (Cacheable for display; authoritative validation required for actions):** Safe for read-only UI lists/summaries, but every state transition, approval, lease, or submission re-reads/validates against Supabase inside a transaction.
- **Class 3 (Cloud-only):** Never cached locally (locks, leases, auth/security tokens, high-churn queues, audit logs, or write-only/append-only operational streams).

| Class | Count | Tables | Reasoning |
|---|---:|---|---|
| **Class 1: Local-first read eligible** | **40** | **Evidence & Master Profile (20):** `master_resumes`, `experiences`, `resume_accomplishments`, `skills`, `skill_aliases`, `skill_relationships`, `user_skills`, `skill_evidence`, `repositories`, `repository_snapshots`, `repository_subsystems`, `repository_analyses`, `evidence_sources`, `contributions`, `evidence_claims`, `evidence_metrics`, `claim_sources`, `contribution_skills`, `competencies`, `contribution_competencies`<br>**Jobs & Discovery Read Catalog (13):** `job_sources`, `job_postings`, `job_locations`, `job_description_snapshots`, `job_matches`, `search_profiles`, `profile_criteria`, `search_profile_versions`, `job_profile_evaluations`, `job_profile_matches`, `job_recommendations`, `recommendation_feedback`, `recommendation_preferences`<br>**Immutable Artifacts & Checks (5):** `resume_artifacts`, `cover_letter_artifacts`, `document_checks`, `career_documents`, `career_document_versions` *(immutable once created; approval state is re-verified in Supabase on action)*<br>**Settings & Prefs (2):** `user_settings`, `notification_preferences` | Read-heavy, low write rate, immutable or revision-versioned. Caching these locally eliminates >98% of read egress for Studio, Evidence, Skills, Jobs, Recommendations, and Dashboards without weakening any safety boundary. |
| **Class 2: Cacheable for display; authoritative for actions** | **16** | `applications`, `application_interviews`, `application_events`, `application_packages`, `employer_boards`, `companies`, `projects`, `project_jobs`, `project_builds`, `project_gap_analyses`, `project_proposals`, `project_blueprints`, `project_quality_reviews`, `project_publications`, `answer_bank_entries`, `answer_bank_revisions` | Useful for fast dashboard/list display, but every mutation (application status transitions, package approval/revocation, employer handoff, board sync claim, blueprint approval, Answer Bank confirmation) **must** execute authoritatively against Supabase with version/revision checks. |
| **Class 3: Cloud-only** | **27** | **Auth, Security & Extension Sessions (5):** `app_users`, `extension_devices`, `autofill_sessions`, `telegram_connections`, `telegram_link_tokens`<br>**Worker Queues, Leases & Approvals (10):** `workflow_runs`, `approval_requests`, `telegram_state`, `telegram_processed_updates`, `notification_outbox`, `notification_delivery_attempts`, `project_tasks`, `project_executions`, `repository_sync_jobs`, `discovery_schedule`<br>**High-Churn Operational & Audit Logs (12):** `source_observations`, `job_revalidations`, `job_events`, `board_sync_runs`, `discovery_candidates`, `discovery_evidence`, `discovery_runs`, `discovery_queries`, `project_execution_events`, `project_test_results`, `project_ai_usage`, `evidence_events` | Security-critical identity/pairing state, distributed `FOR UPDATE SKIP LOCKED` lease queues, high-frequency worker heartbeats, or append-only telemetry/history tables that must never be served stale or broadcast over Realtime. |

*(Total accounted: `40 + 16 + 27 = 83` Prisma models in `apps/web/prisma/schema.prisma`.)*

---

## 8. Production Migration and Rollback Plan

### Phase 0 (Immediate Deployment — Zero Migrations)
1. Merge `feat/m20.1-egress-optimization` into `main` (after reconciling with Claude's uncommitted M20E changes in `main`; `lib/quick-apply/telegram.ts` is the only overlapping file and both changes are complementary).
2. Restart `worker:cloud` (confirming single `sync-worker.ts` process) and `web:cloud`.
3. Optionally enable `PROREZ_DB_DIAGNOSTICS=true` in `.env.supabase.local` for 24h to log bounded query/byte summaries.
4. Observe Supabase egress delta over 24–48h (expected drop from `~12.4 GB/day` → `< 150 MB/day`).
5. **Rollback:** Revert the commit or disable individual env knobs (`PROREZ_DB_POOL_MAX`, `PROREZ_DB_MAX_LIFETIME_SECONDS`, `PROREZ_DB_DIAGNOSTICS=false`) and restart `worker:cloud`.

### Phase 2 (M20.1C/D/E — Additive Journal Migration, Owner Approval Required)
1. **Prerequisite order:** Coordinate with existing pending production migrations (`20270120000000_m20_autofill`, `20270125000000_ai_usage_telemetry` per `apps/web/docs/DEPLOY_M20_TELEMETRY_MIGRATIONS.md`). New M20.1D migration (`20270130000000_m20_1_sync_journal`) is strictly additive (`CREATE TABLE sync_change_journal`, RLS `ENABLE` + `REVOKE`, and `AFTER` triggers).
2. **Pre-migration backup:** Run `pg_dump` backup into `D:/Side Projects/ProRez/backups/` before `prisma migrate deploy` (with `PROREZ_ALLOW_REMOTE_MIGRATIONS=true` and explicit owner approval).
3. **Feature flags (disabled by default):**
   - `PROREZ_LOCAL_CACHE_ENABLED=false`
   - `PROREZ_LOCAL_CACHE_SYNC_MODE=off` (`off | poll | listen | realtime`)
   - `PROREZ_LOCAL_CACHE_SHADOW_PARITY=false` (enables shadow read-parity comparison during rollout)
4. **Staged rollout:** Enable on local dev DB → enable in shadow mode on production (verify 0 parity diffs) → flip `PROREZ_LOCAL_CACHE_ENABLED=true` for Class 1 reads (starting with `loadEvidence` and `job_postings`/`job_recommendations`).
5. **Instant rollback:** Set `PROREZ_LOCAL_CACHE_ENABLED=false` and restart `web:cloud` + `worker:cloud` — all reads immediately route straight to Prisma/Supabase; local SQLite file can be deleted safely at any time without data loss. Triggers can be dropped with a single additive migration if journal collection itself is ever retired.

---

## 9. Remaining Risks, Blockers, and Owner Decisions

1. **Active Production Burn Right Now (`[B]` Urgency):** Every hour the current production `worker:cloud` stays running without Phase 0 deployed, the 2 idle Telegram-linked packages continue burning **~470–565 MB/hour (~11–13 GB/day)** of Supabase egress. **Immediate owner decision:** approve merging/deploying Phase 0 and restarting `worker:cloud` as soon as Claude's active M20E work in `main` reaches a clean point.
2. **Merge Coordination with Claude's Uncommitted M20E Work (`main`):** Claude has uncommitted edits in `apps/web/lib/quick-apply/telegram.ts` (5 lines adding a `progressHash: null` panel redraw query). Our branch is cleanly isolated in `D:/Side Projects/ProRez/ProRez-m20-1` and already honors `progress_hash IS NULL` in `claimPackages()`.
3. **Database Storage Growth (`board_sync_runs` = 21.9 MB / 33% of DB):** Not an immediate egress threat, but 10,420 rows with up to 200 JSON detail entries per run will steadily grow DB size; recommend adding retention pruning in M20.1F.
4. **Scope Decision for M20.1C/D/E:** Once Phase 0 + Phase 1 (M20.1F) are deployed and verified, actual egress is projected to be **< 1.2 GB/month** (already well below the 2 GB/month target). Owner should confirm whether to proceed directly with the full `node:sqlite` + `sync_change_journal` local-first engine (for `< 2 ms` offline-capable local reads and `< 0.3 GB/month` egress) or prioritize M20.1F first and re-measure live Supabase egress for 7 days before adding the journal migration.
5. **Wake-Up Transport Choice for M20.1D:** Recommend PostgreSQL `LISTEN/NOTIFY` on the worker's existing `DIRECT_URL` session connection (`lib/studio/singleton.ts` already maintains it!) over introducing `@supabase/supabase-js` Realtime WebSockets — zero new dependencies and zero Realtime billing quota usage — with Supabase Realtime Broadcast kept as an optional fallback if `DIRECT_URL` is ever unavailable.

---

## 10. M20.1 Finalization & Live Production Verification (`2026-12-15`, `[V]`)

M20.1 implementation is **complete** and merged to `main` (pushed to `origin/main` after zero-hit security scan of all outgoing commits).

### Verified Production Impact (`pg_stat_statements`, `stats_reset = 2026-11-24T05:07:09.520Z` untouched)

| Metric | Pre-Phase-0 Baseline | Phase 0 (43.4m window) | Phase 1 + 60s Event-Driven (157.93m / 2.63h window) | Delta vs Pre-Phase-0 |
|---|---:|---:|---:|---:|
| Total DB rows/min | `8,865.8/min` | `97.7/min` | **`66.5/min`** | **`-99.25%`** |
| Total DB statements/min | `721.2/min` | `245.4/min` | **`83.0/min`** | **`-88.5%`** |
| Idle evidence (`resume_accomplishments`, `evidence_claims`, `contributions`, `experiences`, `claim_sources`, `evidence_sources`), `document_checks`, `workflow_runs`, `user_skills`, `skill_evidence` | ~12.3 calls/min (~7,200+ rows/min) | `0` | **`0` calls / `0` rows** | **`-100%`** |
| `source_observations UPDATE` | `787,246` calls / `0` rows | `0` no-op calls | **`43` calls / `91` rows (`2.12` rows/call)** | Batched, 0 no-ops |
| Worker `LISTEN prorez_wake` health | N/A | N/A | **`29 / 29` heartbeats `pgWakeupConnected=true`** (`222` ATS syncs, `0` drops) | Verified |

### Active Production Runtime Configuration
- **Enabled:** `PROREZ_DB_DIAGNOSTICS=true` and `PROREZ_EGRESS_ALERTS_ENABLED=true` in gitignored `apps/web/.env.worker.local` (deduplicated daily application-estimated egress tiers: Warning `67 MB`, High `100 MB`, Critical `167 MB`; persisted in `%LOCALAPPDATA%\ProRez\egress-monitor-state.json`).
- **7-Day Observation Period:** Active and **non-blocking** for M20 continuation and M21. Application-estimated egress (`source: "application_estimated"`) is tracked separately from actual Supabase billing egress.
- **Deferred (Disabled by Default):** `PROREZ_LOCAL_CACHE_ENABLED=false`, `PROREZ_PDF_CACHE_ENABLED=false`, `SYNC_REVISIONS_MIGRATION_PROPOSAL.sql` (not applied to production), and `board_sync_runs` historical retention cleanup (not executed). All remain ready for activation only if measured production egress warrants it.
