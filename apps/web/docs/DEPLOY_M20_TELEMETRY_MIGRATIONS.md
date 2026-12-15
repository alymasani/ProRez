# Deployment plan: `20270120000000_m20_autofill` and `20270125000000_ai_usage_telemetry`

Status 2026-12-14: **APPLIED & VERIFIED IN PRODUCTION** `[V]`. Both `20270120000000_m20_autofill` and `20270125000000_ai_usage_telemetry` were deployed to Supabase after taking and verifying a full logical backup (`D:/Side Projects/ProRez/backups/prorez-pre-m20-telemetry-20261214.dump`, 10,747,386 bytes, 670 TOC entries). `prisma migrate status` reports all 23 migrations up to date; `sync_revisions` was **not** applied; RLS is enabled with `anon`/`authenticated` revoked on all 4 new M20 tables and `project_ai_usage`; `project_ai_usage` has 37 columns and 2 partial indexes; all existing Studio/Quick Apply row counts are intact (`resume_artifacts: 34`, `cover_letter_artifacts: 18`, `application_packages: 4`, `project_ai_usage: 82`, `applications: 18`, `job_postings: 199`); the 27 deferred Prisma declarations were restored in `schema.prisma` and `checkSchemaCompat` reports `ok=true (essential=ok, optional=ok)` on production.

## What each migration does

| | `20270120000000_m20_autofill` | `20270125000000_ai_usage_telemetry` |
|---|---|---|
| Kind | Additive | Additive |
| Changes | 4 new tables (`extension_devices`, `autofill_sessions`, `answer_bank_entries`, `answer_bank_revisions`). 4 `application_event_type` values. Composite owner FKs and lineage FKs to `applications`/`job_postings`. Unique index `application_packages(id, user_id)` on an existing table. CHECK constraints | 27 nullable columns on `project_ai_usage`, plus 2 indexes |
| Row security | RLS enabled on the 4 new tables; `anon`/`authenticated` revoked | `project_ai_usage` already has RLS enabled with no policies (server-only access) `[V]`; unchanged |
| Rehearsal | `scripts/m20/migration-rehearsal.mts`: deploy, integrity, rollback, re-deploy `[V]` | `scripts/telemetry-migration-rehearsal.mts`: 10 → 37 → 10 → 37 columns, Prisma round trip on both schemas `[V]` |
| Rollback | Documented SQL. Enum values cannot be removed (harmless) | Drop the 27 columns and 2 indexes (rehearsed) |
| Runtime effect when applied | None until Autofill is enabled (`PROREZ_AUTOFILL_ENABLED`, off) | `recordAiUsage` starts filling the 27 columns once its cached column check sees them (within 10 minutes, or at worker restart) |

## Ordering and coupling

- `prisma migrate deploy` applies every pending migration in name order: **M20 first, then telemetry**. Approving only telemetry means applying its SQL by hand and recording it with `migrate resolve --applied`. Not recommended.
- Neither migration depends on the other.
- The deployed code is already compatible with both the current and the migrated schema:
  - `schema.prisma` declares the M20 models, and the M20 code paths are disabled.
  - The 27 telemetry columns are deliberately **not** declared (`17ea538`), so Prisma never selects them.

## Steps (owner-approved window)

1. **Backup:** a Supabase point-in-time or logical dump of the production database to `D:/Side Projects/ProRez/backups/` (outside Git). Record the backup id.
2. **Quiesce AI work:** check that no Studio task is running (`workflow_runs` with status running) and no Quick Apply package is preparing.
3. **Deploy:** from `apps/web`:
   `PROREZ_ALLOW_REMOTE_MIGRATIONS=true node --env-file=.env.supabase.local node_modules/prisma/build/index.js migrate deploy`
4. **Verify:**
   - `migrate status` reports "up to date".
   - RLS is on for the 4 new tables: `select relname, relrowsecurity from pg_class where relname in (...)`.
   - `project_ai_usage` has 37 columns.
   - The schema-compatibility check (below) reports `ok` for essential and optional tables.
5. **Restart:** the single worker, and the web server. The worker logs `schema_compat` at start-up.
6. **Smoke test (no model calls):** open the Studio and a package page. Quick Apply status reads still work.

## Telemetry persistence (implemented 2026-12-14) `[V]`

- `lib/projects/usage.ts`:
  - `recordAiUsage` inserts the base row through Prisma, as before.
  - When a `telemetry` event is given and the live `project_ai_usage` table has all 27 columns, it fills them with one parameterized raw-SQL `UPDATE`. The column check is cached for 10 minutes, or 60 s when columns are missing.
- **Compatible with both schemas:**
  - The columns stay **undeclared** in `schema.prisma`, so Prisma reads and inserts work before and after the migration.
  - No code change is needed after the migration.
  - Declaring the columns later is optional cleanup.
- **Optional:** a failed check or update is logged as `ai_usage_telemetry_skipped` and never fails the task or the base row. Unknown values are stored as NULL, never 0.
- **Tests:**
  - `lib/projects/usage.test.ts` (4): unmigrated schema, failures, skipped providers, NULL mapping.
  - `tests/db/ai-usage-telemetry.db.test.ts` (3): migrated schema, values written, NULLs when absent.

## Database compatibility check (implemented 2026-12-13)

`lib/db/schema-compat.ts` compares the columns the generated Prisma client expects with `information_schema`.
- **Model calls:** each Studio AI task checks before any model call.
- **Cost:** one query, cached for 10 minutes (60 s after a failure).
- **Worker start-up:** the result is logged as `schema_compat`.

| Tables | Policy when incompatible |
|---|---|
| Essential: `workflow_runs`, `resume_artifacts`, `cover_letter_artifacts`, `document_checks` | The task fails **before** the model call: "Nothing was sent to the model. Apply the pending migrations (prisma migrate deploy), then restart the worker." |
| Optional: `project_ai_usage` | Logged. The task runs, and usage recording stays best-effort (every recording site catches errors) |
| The check itself fails (e.g. permissions) | Logged as unknown. Not blocking: essential writes still fail loudly on their own |

- **Verified on production** (read-only, 2026-12-13): essential ok, optional ok.
- **Tests:** `lib/db/schema-compat.test.ts` (6).
- **Limits:** it checks columns and tables only, not types, constraints or enum values.
- **Not covered:** the Milestone 5 project-builder lane (`lib/projects/*`) and repository-analysis lane are not gated. Quick Apply needs no gate: its coordinator is model-free and queues Studio tasks, which are gated.
