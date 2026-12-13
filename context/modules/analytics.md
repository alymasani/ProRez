# Analytics and usage telemetry

**Source (apps/web):** `lib/metrics.ts`, `lib/telemetry/ai-usage.ts` (provider usage events, sinks), `lib/projects/usage.ts` (`recordAiUsage` writes the base columns of `project_ai_usage`).

**Status**
- `[V]` Telemetry code merged (`73bfd09`). The benchmark script uses the JSONL sink.
- `[B]` Migration `20270125000000_ai_usage_telemetry` (additive nullable columns) is not applied to production.
  - Runtime writes don't need it: `recordAiUsage` still writes only the base columns.
  - Apply it with owner approval before persisting the extended fields.

**Docs:** `benchmarks/astra-vs-sol/BENCHMARK_REPORT.md`, `docs/context-audit/08_ANALYTICS_AND_MASTER_SKILLS.md`.

**Tests:** `lib/telemetry/ai-usage.test.ts`.
