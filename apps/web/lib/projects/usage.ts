/** AI usage ledger and budget gate (Milestone 5 cost controls; extended for provider-level telemetry). */
import type { PrismaClient } from "../generated/prisma/client";
import type { AiUsageEvent } from "../telemetry/ai-usage";
import type { ProjectConfig } from "./config";

export interface RecordAiUsageInput {
  userId: string;
  buildId?: string | null;
  purpose: string;
  provider: string;
  model?: string | null;
  inputTokens?: number;
  outputTokens?: number;
  costUsd?: number;
  /** Optional structured provider telemetry (persisted when extended columns exist). */
  telemetry?: Partial<AiUsageEvent> | null;
}

export async function recordAiUsage(db: PrismaClient, row: RecordAiUsageInput) {
  if (row.provider === "local" || row.provider === "fixture") return;
  const base = {
    userId: row.userId,
    buildId: row.buildId ?? null,
    purpose: row.purpose,
    provider: row.provider,
    model: row.model ?? null,
    inputTokens: Math.round(row.inputTokens ?? 0),
    outputTokens: Math.round(row.outputTokens ?? 0),
    costUsd: Number((row.costUsd ?? 0).toFixed(4)),
  };
  const created = await db.projectAiUsage.create({ data: base, select: { id: true } });
  if (row.telemetry) await persistTelemetry(db, created.id, row.telemetry);
}

/**
 * Telemetry columns (migration 20270125000000_ai_usage_telemetry). They are written with raw SQL only when the live table
 * has them: they are not declared in schema.prisma until production applies the migration (see the comment on
 * ProjectAiUsage). Optional persistence: a failure is logged and never fails the AI task or the base usage row.
 */
export const TELEMETRY_COLUMNS = [
  "run_id", "benchmark_id", "requested_model", "reported_model", "reasoning_effort", "operation_type", "job_id",
  "document_version_id", "pipeline_version", "prompt_version", "session_id", "cached_input_tokens", "uncached_input_tokens",
  "cache_write_input_tokens", "reasoning_output_tokens", "total_reported_tokens", "usage_source", "started_at", "completed_at",
  "wall_clock_duration_ms", "provider_duration_ms", "model_calls", "retry_count", "cache_hits", "completion_status",
  "error_category", "subscription_limits",
] as const;

const OK_TTL_MS = 10 * 60_000, MISSING_TTL_MS = 60_000;
const columnCache = new WeakMap<object, { present: boolean; at: number }>();

export async function telemetryColumnsPresent(db: PrismaClient, now = Date.now()): Promise<boolean> {
  const hit = columnCache.get(db);
  if (hit && now - hit.at < (hit.present ? OK_TTL_MS : MISSING_TTL_MS)) return hit.present;
  let present = false;
  try {
    const rows = await db.$queryRaw<{ column_name: string }[]>`
      SELECT column_name FROM information_schema.columns
      WHERE table_schema = current_schema() AND table_name = 'project_ai_usage' AND column_name = ANY(${[...TELEMETRY_COLUMNS]})`;
    present = rows.length === TELEMETRY_COLUMNS.length;
  } catch { present = false; }
  columnCache.set(db, { present, at: now });
  return present;
}

export function resetTelemetryColumnCache(db: PrismaClient) { columnCache.delete(db); }

const text = (v: unknown, max = 200) => (typeof v === "string" && v ? v.slice(0, max) : null);
const int = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? Math.round(v) : null);
const time = (v: unknown) => { if (typeof v !== "string") return null; const d = new Date(v); return Number.isNaN(d.getTime()) ? null : d; };

/** Column values from an AiUsageEvent: bounded, typed, unknown values become NULL (never fabricated as 0). */
export function telemetryValues(t: Partial<AiUsageEvent>) {
  return {
    run_id: text(t.runId), benchmark_id: text(t.benchmarkId), requested_model: text(t.requestedModel), reported_model: text(t.reportedModel),
    reasoning_effort: text(t.reasoningEffort, 40), operation_type: text(t.operationType, 80), job_id: text(t.jobId),
    document_version_id: text(t.documentVersionId), pipeline_version: text(t.pipelineVersion, 80), prompt_version: text(t.promptVersion, 80),
    session_id: text(t.sessionId), cached_input_tokens: int(t.cachedInputTokens), uncached_input_tokens: int(t.uncachedInputTokens),
    cache_write_input_tokens: int(t.cacheWriteInputTokens), reasoning_output_tokens: int(t.reasoningOutputTokens),
    total_reported_tokens: int(t.totalReportedTokens), usage_source: text(t.usageSource, 40), started_at: time(t.startedAt),
    completed_at: time(t.completedAt), wall_clock_duration_ms: int(t.wallClockDurationMs), provider_duration_ms: int(t.providerDurationMs),
    model_calls: int(t.modelCalls), retry_count: int(t.retryCount), cache_hits: int(t.cacheHits),
    completion_status: text(t.completionStatus, 20), error_category: text(t.errorCategory, 80),
    subscription_limits: t.subscriptionLimits ? JSON.stringify(t.subscriptionLimits).slice(0, 8000) : null,
  };
}

async function persistTelemetry(db: PrismaClient, id: string, t: Partial<AiUsageEvent>) {
  try {
    if (!(await telemetryColumnsPresent(db))) return;
    const v = telemetryValues(t);
    await db.$executeRaw`UPDATE project_ai_usage SET
      run_id = ${v.run_id}, benchmark_id = ${v.benchmark_id}, requested_model = ${v.requested_model}, reported_model = ${v.reported_model},
      reasoning_effort = ${v.reasoning_effort}, operation_type = ${v.operation_type}, job_id = ${v.job_id},
      document_version_id = ${v.document_version_id}, pipeline_version = ${v.pipeline_version}, prompt_version = ${v.prompt_version},
      session_id = ${v.session_id}, cached_input_tokens = ${v.cached_input_tokens}, uncached_input_tokens = ${v.uncached_input_tokens},
      cache_write_input_tokens = ${v.cache_write_input_tokens}, reasoning_output_tokens = ${v.reasoning_output_tokens},
      total_reported_tokens = ${v.total_reported_tokens}, usage_source = ${v.usage_source}, started_at = ${v.started_at},
      completed_at = ${v.completed_at}, wall_clock_duration_ms = ${v.wall_clock_duration_ms}, provider_duration_ms = ${v.provider_duration_ms},
      model_calls = ${v.model_calls}, retry_count = ${v.retry_count}, cache_hits = ${v.cache_hits},
      completion_status = ${v.completion_status}, error_category = ${v.error_category},
      subscription_limits = ${v.subscription_limits}::jsonb
      WHERE id = ${id}::uuid`;
  } catch (error) {
    resetTelemetryColumnCache(db);
    console.warn(JSON.stringify({ event: "ai_usage_telemetry_skipped", reason: error instanceof Error ? error.message.slice(0, 200) : "unknown" }));
  }
}

export async function aiSpend(db: PrismaClient, userId: string, now = new Date()) {
  const day = new Date(now.getTime() - 86_400_000);
  const month = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
  const [d, m] = await Promise.all([
    db.projectAiUsage.aggregate({ where: { userId, createdAt: { gte: day } }, _sum: { costUsd: true, inputTokens: true, outputTokens: true } }),
    db.projectAiUsage.aggregate({ where: { userId, createdAt: { gte: month } }, _sum: { costUsd: true } }),
  ]);
  return {
    last24h: Number(d._sum.costUsd ?? 0),
    month: Number(m._sum.costUsd ?? 0),
    tokens24h: Number(d._sum.inputTokens ?? 0) + Number(d._sum.outputTokens ?? 0),
  };
}

/** Refuses a call whose worst-case cost or daily token budget would be exceeded. */
export async function checkBudget(db: PrismaClient, userId: string, config: ProjectConfig, worstCaseUsd: number): Promise<string | null> {
  const s = await aiSpend(db, userId);
  const tokenBudget = Number(process.env.PROREZ_AI_DAILY_TOKEN_BUDGET ?? 0);
  if (Number.isFinite(tokenBudget) && tokenBudget > 0 && s.tokens24h >= tokenBudget) {
    return `AI token budget: ${s.tokens24h.toLocaleString()} tokens used in the last 24 h (limit ${tokenBudget.toLocaleString()}, PROREZ_AI_DAILY_TOKEN_BUDGET).`;
  }
  if (s.last24h + worstCaseUsd > config.dailyBudgetUsd) return `AI budget: $${s.last24h.toFixed(2)} used in the last 24 h; this call could exceed the $${config.dailyBudgetUsd} daily limit (PROREZ_AI_DAILY_BUDGET_USD).`;
  if (s.month + worstCaseUsd > config.monthlyBudgetUsd) return `AI budget: $${s.month.toFixed(2)} used this month; this call could exceed the $${config.monthlyBudgetUsd} monthly limit (PROREZ_AI_MONTHLY_BUDGET_USD).`;
  return null;
}
