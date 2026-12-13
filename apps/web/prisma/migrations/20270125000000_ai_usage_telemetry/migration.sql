-- Additive provider-level usage telemetry columns on existing `project_ai_usage` table.
-- No duplicate telemetry tables; all new columns are nullable or have safe defaults so
-- existing readers and writers remain 100% backwards-compatible.

ALTER TABLE "project_ai_usage"
  ADD COLUMN IF NOT EXISTS "run_id" TEXT,
  ADD COLUMN IF NOT EXISTS "benchmark_id" TEXT,
  ADD COLUMN IF NOT EXISTS "requested_model" TEXT,
  ADD COLUMN IF NOT EXISTS "reported_model" TEXT,
  ADD COLUMN IF NOT EXISTS "reasoning_effort" TEXT,
  ADD COLUMN IF NOT EXISTS "operation_type" TEXT,
  ADD COLUMN IF NOT EXISTS "job_id" TEXT,
  ADD COLUMN IF NOT EXISTS "document_version_id" TEXT,
  ADD COLUMN IF NOT EXISTS "pipeline_version" TEXT,
  ADD COLUMN IF NOT EXISTS "prompt_version" TEXT,
  ADD COLUMN IF NOT EXISTS "session_id" TEXT,
  ADD COLUMN IF NOT EXISTS "cached_input_tokens" INTEGER,
  ADD COLUMN IF NOT EXISTS "uncached_input_tokens" INTEGER,
  ADD COLUMN IF NOT EXISTS "cache_write_input_tokens" INTEGER,
  ADD COLUMN IF NOT EXISTS "reasoning_output_tokens" INTEGER,
  ADD COLUMN IF NOT EXISTS "total_reported_tokens" INTEGER,
  ADD COLUMN IF NOT EXISTS "usage_source" TEXT,
  ADD COLUMN IF NOT EXISTS "started_at" TIMESTAMPTZ(3),
  ADD COLUMN IF NOT EXISTS "completed_at" TIMESTAMPTZ(3),
  ADD COLUMN IF NOT EXISTS "wall_clock_duration_ms" INTEGER,
  ADD COLUMN IF NOT EXISTS "provider_duration_ms" INTEGER,
  ADD COLUMN IF NOT EXISTS "model_calls" INTEGER,
  ADD COLUMN IF NOT EXISTS "retry_count" INTEGER,
  ADD COLUMN IF NOT EXISTS "cache_hits" INTEGER,
  ADD COLUMN IF NOT EXISTS "completion_status" TEXT,
  ADD COLUMN IF NOT EXISTS "error_category" TEXT,
  ADD COLUMN IF NOT EXISTS "subscription_limits" JSONB;

CREATE INDEX IF NOT EXISTS "project_ai_usage_benchmark_idx"
  ON "project_ai_usage" ("benchmark_id")
  WHERE "benchmark_id" IS NOT NULL;

CREATE INDEX IF NOT EXISTS "project_ai_usage_operation_created_idx"
  ON "project_ai_usage" ("operation_type", "created_at")
  WHERE "operation_type" IS NOT NULL;
