# Database

**Source (apps/web):** `prisma/schema.prisma`, `prisma/migrations/` (the generated client is `lib/generated/prisma`; never edit it), `lib/db/`, `lib/repositories/`.

**Rules**
- Migrations are additive.
- Composite owner foreign keys `(id, user_id)` are used.
- New tables get RLS (ENABLE, plus REVOKE from `anon` and `authenticated`).
- Remote migrations need `PROREZ_ALLOW_REMOTE_MIGRATIONS=true` and owner approval.
- Back up before any production migration (`D:/Side Projects/ProRez/backups/`).

**Pending on production `[B]`:** `20270120000000_m20_autofill`, `20270125000000_ai_usage_telemetry` (`migrate deploy` applies them in that order). Deployment plan: `apps/web/docs/DEPLOY_M20_TELEMETRY_MIGRATIONS.md`.

**Schema compatibility gate `[V]`** (`lib/db/schema-compat.ts`, 2026-12-13): the generated client's columns vs `information_schema`, cached. Essential AI tables incompatible → Studio task refused before the model call; telemetry incompatible → logged only.
- Never declare a pending migration's columns in `schema.prisma` before production has them: Prisma selects every declared column (see `modules/analytics.md`).

**Known `[V]`:**
- `migrate diff` reports drift on the M16 composite FKs (`contributions`, `evidence_sources`, `repositories`).
- The drift exists at `68b24e8` without M20, so it predates M20.

**Local databases:** port 5433 holds `prorez_dev`, `prorez_test`, `prorez_e2e` and `prorez_shadow`. Test databases must end in `_test` or `_e2e`.

**Windows:** run the prisma CLI as `node --env-file=<env> node_modules/prisma/build/index.js` (`.bin` shims can't be spawned).

**M20.1 Egress & Local-First Cache:**
- Phase 0 polling mitigations `[V]` live on local `main` (`6948b14`), zero migrations.
- Phase 1 (M20.1F backoff, selective projections, batched ATS observation touches) + Phase 2 (M20.1C/D `node:sqlite` WAL Evidence cache + corrected `(txid, seq)` sync protocol + `DIRECT_URL` `LISTEN/NOTIFY` wake-up) implemented offline on `feat/m20.1-egress-optimization`, behind `PROREZ_LOCAL_CACHE_ENABLED=false` (default off).
- `DIRECT_URL` (port 5432 session pooler) verified `[V]` for `LISTEN/NOTIFY` (`~115 ms` RTT); `DATABASE_URL` (port 6543 transaction pooler) is rejected by `startPgWakeupListener`.
- `board_sync_runs` retention policy quantified (21.9 MB disk / 33% of DB); **no** production rows deleted pending owner approval.

**Docs:** `apps/web/docs/database.md`, `SUPABASE_SETUP.md`, `apps/web/docs/m16/DB_ROLES_AND_RLS.md`, `DB_TEST_SETUP.md`, `apps/web/docs/m20-1/M20_1_AUDIT_AND_PLAN.md` (M20.1A/B/C/D/F audit, benchmarks, corrected sync protocol, and rollout plan).
