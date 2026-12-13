/**
 * Provider-boundary AI usage telemetry (reusable across Résumé generation, Cover letter
 * generation, Hiring manager critique, Cover letter critique, Document revisions, Job
 * requirement extraction, GitHub evidence extraction, Master Skills analysis, Interview prep
 * and Project Builder).
 *
 * Design rules:
 * - Captures provider-reported token usage separately from local estimates.
 * - Never double-counts cached input tokens or reasoning output tokens.
 * - Unavailable fields remain `null`, never fabricated as `0`.
 * - Never stores raw prompts, credentials, auth tokens or sensitive personal information.
 * - Persists to the existing `project_ai_usage` table (via `recordAiUsage`) or to JSONL files
 *   for offline/isolated benchmarks without introducing duplicate telemetry tables.
 */
import { appendFile, mkdir } from "node:fs/promises";
import path from "node:path";
import type { PrismaClient } from "../generated/prisma/client";
import { recordAiUsage } from "../projects/usage";
import type { CodexRateLimitsSnapshot, GenerateRequest, GenerateResult, StudioProvider, Usage, UsageSource } from "../studio/providers";

export type AiOperationType =
  | "resume_generation"
  | "cover_letter_generation"
  | "hiring_manager_critique"
  | "cover_letter_critique"
  | "document_revision"
  | "job_requirement_extraction"
  | "github_evidence_extraction"
  | "master_skills_analysis"
  | "interview_prep"
  | "project_builder"
  | "benchmark_evaluation"
  | "other";

export interface SubscriptionAllowanceObservation {
  before: CodexRateLimitsSnapshot | null;
  after: CodexRateLimitsSnapshot | null;
}

export interface AiUsageEvent {
  // Identification
  runId: string | null;
  benchmarkId: string | null;
  provider: string;
  requestedModel: string | null;
  reportedModel: string | null;
  modelVerified: boolean;
  reasoningEffort: string | null;
  operationType: AiOperationType;
  jobId: string | null;
  documentVersionId: string | null;
  pipelineVersion: string | null;
  promptVersion: string | null;
  sessionId: string | null;
  timestamp: string;

  // Token usage (null = unavailable, never fabricated as 0)
  inputTokens: number | null;
  cachedInputTokens: number | null;
  uncachedInputTokens: number | null;
  cacheWriteInputTokens: number | null;
  outputTokens: number | null;
  reasoningOutputTokens: number | null;
  totalReportedTokens: number | null;
  usageSource: UsageSource;

  // Performance
  startedAt: string;
  completedAt: string;
  wallClockDurationMs: number;
  providerDurationMs: number | null;
  modelCalls: number;
  retryCount: number;
  cacheHits: number;
  completionStatus: "succeeded" | "failed" | "cancelled";
  errorCategory: string | null;

  // Subscription limits (null when unavailable)
  subscriptionLimits: SubscriptionAllowanceObservation | null;
}

export interface UsageContext {
  runId?: string | null;
  benchmarkId?: string | null;
  operationType: AiOperationType;
  jobId?: string | null;
  documentVersionId?: string | null;
  pipelineVersion?: string | null;
  promptVersion?: string | null;
  rateLimitsBefore?: CodexRateLimitsSnapshot | null;
}

export type UsageSink = (event: AiUsageEvent) => Promise<void> | void;

/** Builds a normalized `AiUsageEvent` from a provider `Usage` record and execution context. */
export function buildAiUsageEvent(
  usage: Usage,
  ctx: UsageContext,
  outcome: { ok: boolean; cancelled?: boolean; startedAt: string; completedAt: string; wallClockDurationMs: number; cacheHit?: boolean },
): AiUsageEvent {
  const attempts = usage.attempts?.length ? usage.attempts : [usage];
  const last = attempts.at(-1) ?? usage;
  const hasUsage = attempts.some((u) => u.inputTokens > 0 || u.outputTokens > 0 || typeof u.totalTokens === "number");
  const inputTokens = hasUsage ? attempts.reduce((s, u) => s + u.inputTokens, 0) : null;
  const outputTokens = hasUsage ? attempts.reduce((s, u) => s + u.outputTokens, 0) : null;

  const sumOpt = (pick: (u: Usage) => number | null | undefined): number | null => {
    const vals = attempts.map(pick).filter((v): v is number => typeof v === "number");
    return vals.length ? vals.reduce((a, b) => a + b, 0) : null;
  };

  const cachedInputTokens = sumOpt((u) => u.cachedInputTokens);
  const uncachedInputTokens = sumOpt((u) => u.uncachedInputTokens)
    ?? (inputTokens !== null && cachedInputTokens !== null ? Math.max(0, inputTokens - cachedInputTokens) : null);
  const cacheWriteInputTokens = sumOpt((u) => u.cacheWriteInputTokens);
  const reasoningOutputTokens = sumOpt((u) => u.reasoningTokens);
  const totalReportedTokens = sumOpt((u) => u.totalTokens)
    ?? (inputTokens !== null && outputTokens !== null ? inputTokens + outputTokens : null);
  const providerDurationMs = sumOpt((u) => u.providerDurationMs ?? u.latencyMs);

  const afterLimits = last.rateLimits ?? null;
  const beforeLimits = ctx.rateLimitsBefore ?? null;
  const subscriptionLimits = beforeLimits || afterLimits ? { before: beforeLimits, after: afterLimits } : null;

  return {
    runId: ctx.runId ?? null,
    benchmarkId: ctx.benchmarkId ?? null,
    provider: last.provider || usage.provider,
    requestedModel: last.requestedModel ?? usage.requestedModel ?? usage.model ?? null,
    reportedModel: last.servedModel ?? usage.servedModel ?? null,
    modelVerified: Boolean(last.modelVerified ?? usage.modelVerified),
    reasoningEffort: last.effort ?? usage.effort ?? null,
    operationType: ctx.operationType,
    jobId: ctx.jobId ?? null,
    documentVersionId: ctx.documentVersionId ?? null,
    pipelineVersion: ctx.pipelineVersion ?? null,
    promptVersion: ctx.promptVersion ?? null,
    sessionId: last.sessionId ?? usage.sessionId ?? null,
    timestamp: outcome.completedAt,
    inputTokens,
    cachedInputTokens,
    uncachedInputTokens,
    cacheWriteInputTokens,
    outputTokens,
    reasoningOutputTokens,
    totalReportedTokens,
    usageSource: outcome.cacheHit ? "replayed" : (last.usageSource ?? "provider_reported"),
    startedAt: usage.startedAt ?? outcome.startedAt,
    completedAt: usage.completedAt ?? outcome.completedAt,
    wallClockDurationMs: outcome.wallClockDurationMs,
    providerDurationMs,
    modelCalls: outcome.cacheHit ? 0 : 1,
    retryCount: Math.max(0, attempts.length - 1),
    cacheHits: outcome.cacheHit ? 1 : 0,
    completionStatus: outcome.ok ? "succeeded" : outcome.cancelled ? "cancelled" : "failed",
    errorCategory: outcome.ok ? null : (last.errorCategory ?? usage.errorCategory ?? (outcome.cancelled ? "cancelled" : "provider_error")),
    subscriptionLimits,
  };
}

/**
 * Wraps any `StudioProvider` at the provider boundary to emit an `AiUsageEvent` for every
 * invocation (success, failure, or cancellation) without altering provider behaviour.
 */
export function withUsageTelemetry(
  inner: StudioProvider,
  sink: UsageSink,
  ctx: UsageContext | (() => UsageContext),
): StudioProvider {
  return {
    name: inner.name,
    model: inner.model,
    internalRetries: inner.internalRetries,
    async generate<T>(req: GenerateRequest<T>): Promise<GenerateResult<T>> {
      const resolvedCtx = typeof ctx === "function" ? ctx() : ctx;
      const t0 = Date.now();
      const startedAt = new Date(t0).toISOString();
      const result = await inner.generate(req);
      const t1 = Date.now();
      const completedAt = new Date(t1).toISOString();
      const event = buildAiUsageEvent(result.usage, resolvedCtx, {
        ok: result.ok,
        cancelled: !result.ok && Boolean(result.cancelled),
        startedAt,
        completedAt,
        wallClockDurationMs: t1 - t0,
        cacheHit: result.usage.usageSource === "replayed",
      });
      await Promise.resolve(sink(event)).catch(() => undefined);
      return result;
    },
  };
}

/** Appends one JSONL line per provider call to a file (creating parent directories automatically). */
export function jsonlUsageSink(filePath: string): UsageSink {
  return async (event) => {
    await mkdir(path.dirname(filePath), { recursive: true });
    await appendFile(filePath, `${JSON.stringify(event)}\n`, "utf8");
  };
}

/** Persists usage events to the existing `project_ai_usage` table through `recordAiUsage`. */
export function dbUsageSink(db: PrismaClient, userId: string, buildId?: string | null): UsageSink {
  return async (event) => {
    await recordAiUsage(db, {
      userId,
      buildId: buildId ?? null,
      purpose: event.operationType,
      provider: event.provider,
      model: event.reportedModel ?? event.requestedModel,
      inputTokens: event.inputTokens ?? 0,
      outputTokens: event.outputTokens ?? 0,
      costUsd: 0,
      telemetry: event,
    });
  };
}

/** Manual recording helper for Codex status display when session telemetry is unavailable. */
export function manualRateLimitsSnapshot(input: {
  fiveHourUsedPercent: number | null;
  fiveHourResetsAt?: string | null;
  weeklyUsedPercent: number | null;
  weeklyResetsAt?: string | null;
  planType?: string | null;
  observedAt?: string;
}): CodexRateLimitsSnapshot {
  return {
    fiveHour: input.fiveHourUsedPercent !== null ? { usedPercent: input.fiveHourUsedPercent, windowMinutes: 300, resetsAt: input.fiveHourResetsAt ?? null } : null,
    weekly: input.weeklyUsedPercent !== null ? { usedPercent: input.weeklyUsedPercent, windowMinutes: 10080, resetsAt: input.weeklyResetsAt ?? null } : null,
    planType: input.planType ?? null,
    observedAt: input.observedAt ?? new Date().toISOString(),
    source: "manual",
  };
}
