# Analytics and usage telemetry

**Source (apps/web):** `lib/metrics.ts`, `lib/telemetry/ai-usage.ts` (provider usage events, sinks), `lib/projects/usage.ts` (`recordAiUsage` writes the base columns of `project_ai_usage`).

**Status**
- `[V]` Telemetry code merged (`73bfd09`) and persistence implemented (`dcda600`).
- `[V]` **2026-12-14: Production migration `20270125000000_ai_usage_telemetry` applied and verified.** `project_ai_usage` now has all 37 columns + 2 partial indexes (`project_ai_usage_benchmark_idx`, `project_ai_usage_operation_created_idx`), RLS enabled with `anon`/`authenticated` revoked, and all 82 historical rows intact.
- `[V]` The 27 nullable telemetry columns have been restored in `schema.prisma` (with Prisma Client regenerated and the temporary drift allowance removed from `tests/db/migrations.db.test.ts`). `checkSchemaCompat` reports `ok=true` (essential + optional) on production, and `telemetryColumnsPresent` returns `true`.
- `[V]` Essential persistence vs optional telemetry stays strictly separated: `recordAiUsage` writes the base row (`select: { id: true }`) and persists telemetry best-effort via parameterized raw SQL (`persistTelemetry`), mapping unknown values to `NULL` and catching any error without failing the task or base row.

**Verified post-migration details (2026-12-14)**
- **History:** production is up to date across all 23 migrations (`20270120000000_m20_autofill` and `20270125000000_ai_usage_telemetry` applied in order).
- **Content:** additive only, 27 nullable columns + 2 partial indexes; zero data change; RLS unchanged.
- **Rehearsal & verification** `[V]`: `scripts/telemetry-migration-rehearsal.mts` (throwaway loopback DB), `lib/projects/usage.test.ts` (4), `tests/db/ai-usage-telemetry.db.test.ts` (3), and live production `postcheck` verification.
- **Rollback SQL:** `DROP INDEX` ×2, `ALTER TABLE project_ai_usage DROP COLUMN …` ×27, then delete the `_prisma_migrations` row.
- **Benchmark compatibility:** `AiUsageEvent` fields map 1:1 onto the 27 columns (model, reasoning effort, operation type, cached/uncached input tokens, output/reasoning tokens, latency, retries/failures, document/job associations).

**Docs:** `benchmarks/astra-vs-sol/BENCHMARK_REPORT.md`, `docs/context-audit/08_ANALYTICS_AND_MASTER_SKILLS.md`.

**Tests:** `lib/telemetry/ai-usage.test.ts`.
