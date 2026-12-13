# Analytics and usage telemetry

**Source (apps/web):** `lib/metrics.ts`, `lib/telemetry/ai-usage.ts` (provider usage events, sinks), `lib/projects/usage.ts` (`recordAiUsage` writes the base columns of `project_ai_usage`).

**Status**
- `[V]` Telemetry code merged (`73bfd09`). The benchmark script uses the JSONL sink.
- `[V]` 2026-12-13 (`17ea538`): the 27 telemetry columns are **not** declared in `schema.prisma` until production has them.
  - Declaring them earlier (`ffb1df7`) broke every Prisma query on `project_ai_usage` in production (read-only check: "column run_id does not exist").
  - No production run hit it. `migrations.db.test` tolerates exactly that migration's columns.
- `[PEND]` Migration `20270125000000_ai_usage_telemetry`: ready for owner approval, not applied.

**Telemetry migration readiness (2026-12-13)**
- **History:** production's last migration is `20270115000000_m19_quick_apply`.
  - `migrate deploy` applies pending migrations in order, so it would apply `20270120000000_m20_autofill` first.
  - Approving telemetry alone means applying its SQL by hand and recording it.
- **Content:** additive only, all `ADD COLUMN IF NOT EXISTS` nullable, plus 2 partial indexes. No data change. RLS stays as it is (enabled, no policies, the same as today). Ownership stays `user_id` → `app_users` with cascade.
- **Rehearsal** `[V]`: `scripts/telemetry-migration-rehearsal.mts` on a throwaway loopback database. Columns went 10 → 37 → 10 → 37 through apply, rollback and re-apply; `migrate status` reported up to date at the end. Prisma create and read work on both schemas.
- **Rollback SQL:** `DROP INDEX` ×2, `ALTER TABLE project_ai_usage DROP COLUMN …` ×27, then delete the `_prisma_migrations` row.
- **What production persists today** `[V]`:
  - `project_ai_usage` gets only provider, model, tokens and cost (0 on the subscription) per Studio call.
  - The fuller per-call record (effort, served model, cached tokens, duration) lives in each result's `usage` JSON in `document_checks`.
  - The JSONL benchmark files hold the full events.
- **Applying the migration alone changes nothing at runtime.** `recordAiUsage` drops the `telemetry` argument. Writing the columns needs a small code change, plus re-declaring them in `schema.prisma` in the same release.
- **Benchmark compatibility:** the `AiUsageEvent` fields map one-to-one onto the 27 columns. `modelVerified` and `timestamp` have no column; `created_at` covers the timestamp.

**Docs:** `benchmarks/astra-vs-sol/BENCHMARK_REPORT.md`, `docs/context-audit/08_ANALYTICS_AND_MASTER_SKILLS.md`.

**Tests:** `lib/telemetry/ai-usage.test.ts`.
