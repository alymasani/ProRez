# Database

**Source (apps/web):** `prisma/schema.prisma`, `prisma/migrations/` (the generated client is `lib/generated/prisma`; never edit it), `lib/db/`, `lib/repositories/`.

**Rules**
- Migrations are additive.
- Composite owner foreign keys `(id, user_id)` are used.
- New tables get RLS (ENABLE, plus REVOKE from `anon` and `authenticated`).
- Remote migrations need `PROREZ_ALLOW_REMOTE_MIGRATIONS=true` and owner approval.
- Back up before any production migration (`D:/Side Projects/ProRez/backups/`).

**Production migrations `[V]` (2026-12-14):** `20270120000000_m20_autofill` and `20270125000000_ai_usage_telemetry` applied to production Supabase after verified `pg_dump` backup (`D:/Side Projects/ProRez/backups/prorez-pre-m20-telemetry-20261214.dump`, 10.75 MB, 670 TOC entries). `prisma migrate status` reports all 23 migrations up to date. All 27 telemetry columns restored in `schema.prisma`; `migrations.db.test.ts` passes with zero drift apart from the 4 known M16 column-list SET NULL FKs. `sync_revisions` was **not** applied. Deployment record: `apps/web/docs/DEPLOY_M20_TELEMETRY_MIGRATIONS.md`.

**Schema compatibility gate `[V]`** (`lib/db/schema-compat.ts`, 2026-12-13): the generated client's columns vs `information_schema`, cached. Essential AI tables incompatible → Studio task refused before the model call; telemetry incompatible → logged only.
- Never declare a pending migration's columns in `schema.prisma` before production has them: Prisma selects every declared column (see `modules/analytics.md`).

**Known `[V]`:**
- `migrate diff` reports drift on the M16 composite FKs (`contributions`, `evidence_sources`, `repositories`).
- The drift exists at `68b24e8` without M20, so it predates M20.

**Local databases:** port 5433 holds `prorez_dev`, `prorez_test`, `prorez_e2e` and `prorez_shadow`. Test databases must end in `_test` or `_e2e`.

**Windows:** run the prisma CLI as `node --env-file=<env> node_modules/prisma/build/index.js` (`.bin` shims can't be spawned).

**M20.1 Egress & Local-First Cache (`[V]` implementation complete; 7-day operational monitoring active):**
- Phase 0 (`6948b14`) + Phase 1 (`beaa561`) + event-driven 60s fallback & egress monitor (`b60700e`) live on `main` (verified over 2.63h continuous production run: `66.5` DB rows/min `-99.25%`, `83.0` stmts/min `-88.5%`, `0` idle evidence/document_checks/workflow_runs/recommendation-profile calls, `29/29` heartbeats with `pgWakeupConnected=true`).
- Production monitoring enabled in `.env.worker.local` (`PROREZ_DB_DIAGNOSTICS=true`, `PROREZ_EGRESS_ALERTS_ENABLED=true`, deduplicated daily tiers `67 / 100 / 167 MB`; 7-day observation period active and non-blocking for M20/M21).
- Optional single-writer SQLite Evidence cache (`sync_revisions`-driven) and PDF cache remain **disabled by default** (`PROREZ_LOCAL_CACHE_ENABLED=false`, `PROREZ_PDF_CACHE_ENABLED=false`) and deferred unless measured production egress requires them.
- Row-level `sync_change_journal` and timestamp-based fingerprint designs were **superseded and removed** in favor of authoritative `sync_revisions(user_id, domain, rev)` (`apps/web/docs/m20-1/SYNC_REVISIONS_MIGRATION_PROPOSAL.sql`, **deferred / NOT applied to production**) + strictly read-only consumer SQLite handles (`openLocalSqliteReadOnly`).
- Live Supabase cross-pooler `LISTEN/NOTIFY` (`DATABASE_URL` port `6543` → `DIRECT_URL` port `5432`) verified `[V]` at `62.48 ms` RTT; `worker:cloud` listens on `prorez_wake` via `DIRECT_URL`.
- `board_sync_runs` retention policy quantified (21.9 MB disk / 33% of DB); **deferred** (no production rows deleted without owner approval).

**Docs:** `apps/web/docs/database.md`, `SUPABASE_SETUP.md`, `apps/web/docs/m16/DB_ROLES_AND_RLS.md`, `DB_TEST_SETUP.md`, `apps/web/docs/m20-1/M20_1_AUDIT_AND_PLAN.md` (M20.1A/B/C/D/F audit, benchmarks, corrected sync protocol, and rollout plan).
- `[V]` 2026-12-21: 5 M22 migrations applied after backup `prorez-pre-m22-20261221.dump` (restore + rehearsal verified); 28/28. `20270203000000_rls_new_tables` (RLS on `source_health`, `repository_skill_scans`, `skill_inventories`) prepared, not applied.
- `[V]` 2026-12-21 evening: `20270203000000_rls_new_tables` applied after backup `prorez-pre-rls-20261221.dump` (restore-verified); 29/29.
