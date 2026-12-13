import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { cacheKey } from "../intelligence/cache";
import { CODEX_MODEL_CATALOG, intelConfigFromEnv, modelFor } from "../intelligence/config";
import { requestHash } from "../intelligence/raw-journal";
import {
  classifyProviderError,
  codexArgs,
  codexProvider,
  parseCodexJsonlEvents,
  parseCodexRolloutTelemetry,
  studioAiConfigFromEnv,
  type CodexRun,
} from "../studio/providers";
import {
  buildAiUsageEvent,
  jsonlUsageSink,
  manualRateLimitsSnapshot,
  withUsageTelemetry,
  type AiUsageEvent,
} from "./ai-usage";

const schema = z.object({ ok: z.boolean() });

describe("Phase 1: Model compatibility & per-run overrides", () => {
  it("supports gpt-6.2-sol medium, gpt-6.3-astra low, and gpt-6.3-astra medium; overrides never change the default (GPT-6.3 Astra)", () => {
    const cfg = intelConfigFromEnv({});
    expect(cfg.solModel).toBe("gpt-6.3-astra");
    expect(cfg.defaultMode).toBe("professional");
    expect(modelFor("professional", cfg, "generate")).toEqual({
      provider: "codex",
      model: "gpt-6.3-astra",
      effort: "medium",
      label: "gpt-6.3-astra (medium)",
    });

    expect(CODEX_MODEL_CATALOG["gpt-6.2-sol"].efforts).toContain("medium");
    expect(CODEX_MODEL_CATALOG["gpt-6.3-astra"].efforts).toEqual(["low", "medium", "high"]);

    expect(modelFor("professional", cfg, "generate", { model: "gpt-6.3-astra", effort: "low" })).toEqual({
      provider: "codex",
      model: "gpt-6.3-astra",
      effort: "low",
      label: "gpt-6.3-astra (low)",
    });
    expect(modelFor("professional", cfg, "generate", { model: "gpt-6.3-astra", effort: "medium" })).toEqual({
      provider: "codex",
      model: "gpt-6.3-astra",
      effort: "medium",
      label: "gpt-6.3-astra (medium)",
    });
    // Default remains untouched after override calls
    expect(modelFor("professional", cfg, "generate").model).toBe("gpt-6.3-astra");
    expect(modelFor("professional", cfg, "generate").effort).toBe("medium");
  });

  it("includes model and reasoning effort in cache keys and request hashes", () => {
    const base = { userId: "u1", kind: "review" as const, documentHash: "d1", jobHash: "j1", evidenceHash: "e1", template: "classic", pageTarget: 1 };
    const kSolMed = cacheKey({ ...base, model: { provider: "codex", model: "gpt-6.2-sol", effort: "medium" } });
    const kAstraLow = cacheKey({ ...base, model: { provider: "codex", model: "gpt-6.3-astra", effort: "low" } });
    const kAstraMed = cacheKey({ ...base, model: { provider: "codex", model: "gpt-6.3-astra", effort: "medium" } });
    expect(new Set([kSolMed, kAstraLow, kAstraMed]).size).toBe(3);

    const req = { system: "sys", prompt: "prm", schema };
    const hSolMed = requestHash(req, { provider: "codex", model: "gpt-6.2-sol", effort: "medium" });
    const hAstraLow = requestHash(req, { provider: "codex", model: "gpt-6.3-astra", effort: "low" });
    const hAstraMed = requestHash(req, { provider: "codex", model: "gpt-6.3-astra", effort: "medium" });
    expect(new Set([hSolMed, hAstraLow, hAstraMed]).size).toBe(3);
  });

  it("passes model, effort, and ephemeral flag properly in codexArgs", () => {
    const prod = codexArgs({ codexModel: "gpt-6.2-sol", codexEffort: "medium" }, "/w", "/s.json", "/o.json");
    expect(prod).toContain("--ephemeral");
    expect(prod).toContain("gpt-6.2-sol");
    expect(prod).toContain('model_reasoning_effort="medium"');

    const bench = codexArgs({ codexModel: "gpt-6.3-astra", codexEffort: "low", codexCaptureSessionTelemetry: true }, "/w", "/s.json", "/o.json");
    expect(bench).not.toContain("--ephemeral");
    expect(bench).toContain("gpt-6.3-astra");
    expect(bench).toContain('model_reasoning_effort="low"');
  });

  it("never silently falls back on Codex failure and records error category", async () => {
    const cfg = { ...studioAiConfigFromEnv({}), codexBin: "codex.exe", codexModel: "gpt-6.3-astra", codexEffort: "medium" };
    const failRun: CodexRun = {
      ok: false, output: null, error: "401 Unauthorized. Sign in to Codex (ChatGPT) on this machine.",
      inputTokens: 0, outputTokens: 0, cachedInputTokens: null, uncachedInputTokens: null,
      cacheWriteInputTokens: null, reasoningTokens: null, totalTokens: null,
      servedModel: null, sessionId: null, rateLimits: null, providerDurationMs: 120, aborted: false,
    };
    const r = await codexProvider(cfg, { run: async () => failRun }).generate({ system: "s", prompt: "p", schema });
    expect(r.ok).toBe(false);
    expect(r.usage.requestedModel).toBe("gpt-6.3-astra");
    expect(r.usage.servedModel).toBeNull();
    expect(r.usage.errorCategory).toBe("auth");
  });
});

describe("Phase 2: Codex JSONL & rollout token accounting (no double-counting)", () => {
  it("parses codex exec --json without double-counting cached input or reasoning output", () => {
    const stdout = [
      JSON.stringify({ type: "thread.started", thread_id: "01a26c9e-56d6-7600-84fe-cd599c5d7707" }),
      JSON.stringify({
        type: "turn.completed",
        usage: {
          input_tokens: 15314,
          cached_input_tokens: 11392,
          output_tokens: 420,
          reasoning_output_tokens: 120,
        },
      }),
    ].join("\n");
    const parsed = parseCodexJsonlEvents(stdout);
    expect(parsed.sessionId).toBe("01a26c9e-56d6-7600-84fe-cd599c5d7707");
    expect(parsed.inputTokens).toBe(15314);
    expect(parsed.cachedInputTokens).toBe(11392);
    expect(parsed.uncachedInputTokens).toBe(3922);
    // output_tokens ALREADY includes reasoning_output_tokens — must NOT be 420 + 120 = 540
    expect(parsed.outputTokens).toBe(420);
    expect(parsed.reasoningTokens).toBe(120);
    expect(parsed.totalTokens).toBe(15734);
    expect(parsed.cacheWriteInputTokens).toBeNull();
  });

  it("keeps unavailable fields null instead of zero", () => {
    const stdout = JSON.stringify({ type: "turn.completed", usage: { input_tokens: 1000, output_tokens: 200 } });
    const parsed = parseCodexJsonlEvents(stdout);
    expect(parsed.cachedInputTokens).toBeNull();
    expect(parsed.uncachedInputTokens).toBeNull();
    expect(parsed.cacheWriteInputTokens).toBeNull();
    expect(parsed.reasoningTokens).toBeNull();
    expect(parsed.totalTokens).toBe(1200);
  });

  it("parses Codex CLI 0.177.4 rollout telemetry including rate_limits and model", () => {
    const rollout = [
      JSON.stringify({ timestamp: "2026-12-12T23:37:25.000Z", type: "turn_context", payload: { model: "gpt-6.3-astra", effort: "low" } }),
      JSON.stringify({
        timestamp: "2026-12-12T23:37:30.000Z",
        type: "event_msg",
        payload: {
          type: "token_count",
          info: {
            total_token_usage: {
              input_tokens: 13375,
              cached_input_tokens: 9600,
              cache_write_input_tokens: 0,
              output_tokens: 150,
              reasoning_output_tokens: 45,
              total_tokens: 13525,
            },
            last_usage_includes_reasoning: true,
          },
          rate_limits: {
            primary: { used_percent: 2, window_minutes: 300, resets_at: 1797136583 },
            secondary: { used_percent: 5, window_minutes: 10080, resets_at: 1797657389 },
            plan_type: "plus",
          },
        },
      }),
    ].join("\n");

    const rt = parseCodexRolloutTelemetry(rollout);
    expect(rt.servedModel).toBe("gpt-6.3-astra");
    expect(rt.effort).toBe("low");
    expect(rt.inputTokens).toBe(13375);
    expect(rt.cachedInputTokens).toBe(9600);
    expect(rt.uncachedInputTokens).toBe(3775);
    expect(rt.cacheWriteInputTokens).toBe(0);
    expect(rt.outputTokens).toBe(150);
    expect(rt.reasoningTokens).toBe(45);
    expect(rt.totalTokens).toBe(13525);
    expect(rt.rateLimits?.fiveHour?.usedPercent).toBe(2);
    expect(rt.rateLimits?.fiveHour?.windowMinutes).toBe(300);
    expect(rt.rateLimits?.weekly?.usedPercent).toBe(5);
    expect(rt.rateLimits?.weekly?.windowMinutes).toBe(10080);
    expect(rt.rateLimits?.planType).toBe("plus");
    expect(rt.rateLimits?.source).toBe("codex_session_rollout");
  });

  it("classifies provider errors accurately", () => {
    expect(classifyProviderError(null, true, false)).toBe("cancelled");
    expect(classifyProviderError(null, false, true)).toBe("timeout");
    expect(classifyProviderError("401 Unauthorized", false, false)).toBe("auth");
    expect(classifyProviderError("Rate limit exceeded 429", false, false)).toBe("rate_limit");
    expect(classifyProviderError("did not match the expected structure", false, false)).toBe("schema_validation");
    expect(classifyProviderError("unknown crash", false, false)).toBe("provider_error");
  });
});

describe("Phase 2: Provider-boundary usage telemetry wrapper & JSONL sink", () => {
  it("emits normalized AiUsageEvent to sink and writes JSONL", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "prorez-telemetry-test-"));
    const file = path.join(dir, "calls.jsonl");
    try {
      const cfg = { ...studioAiConfigFromEnv({}), codexBin: "codex.exe", codexModel: "gpt-6.3-astra", codexEffort: "medium" };
      const okRun: CodexRun = {
        ok: true, output: JSON.stringify({ ok: true }), error: null,
        inputTokens: 20000, outputTokens: 3000, cachedInputTokens: 5000, uncachedInputTokens: 15000,
        cacheWriteInputTokens: 0, reasoningTokens: 800, totalTokens: 23000,
        servedModel: "gpt-6.3-astra", sessionId: "sess-123",
        rateLimits: manualRateLimitsSnapshot({ fiveHourUsedPercent: 3, weeklyUsedPercent: 6, planType: "plus" }),
        providerDurationMs: 1200, aborted: false,
      };
      const captured: AiUsageEvent[] = [];
      const sink = async (ev: AiUsageEvent) => {
        captured.push(ev);
        await jsonlUsageSink(file)(ev);
      };
      const wrapped = withUsageTelemetry(codexProvider(cfg, { run: async () => okRun }), sink, {
        runId: "run-1",
        benchmarkId: "astra-vs-sol",
        operationType: "resume_generation",
        jobId: "job-1",
        pipelineVersion: "direct-v2.1",
        promptVersion: "resume-fresh-v2.1",
      });
      const res = await wrapped.generate({ system: "sys", prompt: "prm", schema });
      expect(res.ok).toBe(true);
      expect(captured).toHaveLength(1);
      expect(captured[0]).toMatchObject({
        runId: "run-1",
        benchmarkId: "astra-vs-sol",
        provider: "codex",
        requestedModel: "gpt-6.3-astra",
        reportedModel: "gpt-6.3-astra",
        modelVerified: true,
        reasoningEffort: "medium",
        operationType: "resume_generation",
        jobId: "job-1",
        inputTokens: 20000,
        cachedInputTokens: 5000,
        uncachedInputTokens: 15000,
        cacheWriteInputTokens: 0,
        outputTokens: 3000,
        reasoningOutputTokens: 800,
        totalReportedTokens: 23000,
        usageSource: "provider_reported",
        sessionId: "sess-123",
        completionStatus: "succeeded",
        errorCategory: null,
      });
      const lines = (await readFile(file, "utf8")).trim().split("\n");
      expect(lines).toHaveLength(1);
      expect(JSON.parse(lines[0]).sessionId).toBe("sess-123");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("buildAiUsageEvent distinguishes unavailable tokens as null", () => {
    const ev = buildAiUsageEvent(
      { provider: "codex", model: "gpt-6.2-sol", requestedModel: "gpt-6.2-sol", inputTokens: 0, outputTokens: 0, costUsd: 0, costNote: "" },
      { operationType: "hiring_manager_critique" },
      { ok: false, startedAt: "2026-12-12T00:00:00Z", completedAt: "2026-12-12T00:00:01Z", wallClockDurationMs: 1000 },
    );
    expect(ev.inputTokens).toBeNull();
    expect(ev.outputTokens).toBeNull();
    expect(ev.totalReportedTokens).toBeNull();
    expect(ev.completionStatus).toBe("failed");
  });
});
