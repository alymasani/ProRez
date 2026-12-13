/**
 * AI providers for the Application Studio (Milestone 6). Generation is always
 * user-initiated and runs in the worker.
 *
 *   codex        GPT-6 Luna through the Codex CLI headless (`codex exec`), billed
 *                to the owner's ChatGPT plan. Every tool is disabled (no shell,
 *                code mode, browser, apps, plugins or web search), the run is
 *                ephemeral in an empty directory with a minimal environment
 *                (no app secrets), read-only sandbox, JSON-schema output.
 *   claude-code  Claude Code headless (existing M5 integration and the owner's
 *                login): no tools, no settings/MCP, stripped environment, JSON
 *                schema output, per-call budget and timeout.
 *   openai       OpenAI Chat Completions with a JSON-schema response. Used only
 *                when OPENAI_API_KEY is set; never a silent fallback.
 *
 * Every output is zod-validated before use, and the fact guard re-checks it.
 * Recorded costs: Claude Code reports an API-equivalent figure (not
 * subscription quota); OpenAI costs are estimated from token usage and the
 * configured per-million-token prices.
 */
import { spawn } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import type { z } from "zod";
import { cliJsonSchema } from "../projects/providers/planner";
import { resolveClaudeBinary, runClaude } from "../projects/providers/claude-cli";

import { geminiProvider, type GeminiConfig } from "./gemini";
import { isProviderName, PROVIDER_LABEL, PROVIDER_NAMES, type ProviderName } from "./provider-meta";
import { routerProvider, type ChainLink, type RouterOptions } from "./router";
export { isProviderName, PROVIDER_LABEL, PROVIDER_NAMES, type ProviderName };
export interface CodexRateLimitWindow {
  usedPercent: number;
  windowMinutes: number;
  resetsAt: string | null;
}

export interface CodexRateLimitsSnapshot {
  fiveHour: CodexRateLimitWindow | null;
  weekly: CodexRateLimitWindow | null;
  planType: string | null;
  observedAt: string;
  source: "codex_session_rollout" | "manual";
}

export type UsageSource = "provider_reported" | "estimated" | "replayed";

export interface Usage {
  provider: string;
  model: string | null;
  /** Model id explicitly requested for the call (distinguished from servedModel when unverified, LIVE-08). */
  requestedModel?: string | null;
  /** Model id independently reported back by the provider/CLI, or null when not exposed. */
  servedModel?: string | null;
  /** True only when the provider/CLI independently reported the served model id. */
  modelVerified?: boolean;
  /** Reasoning effort requested when applicable (e.g. Codex low/medium/high). */
  effort?: string | null;
  inputTokens: number;
  outputTokens: number;
  cachedInputTokens?: number | null;
  uncachedInputTokens?: number | null;
  cacheWriteInputTokens?: number | null;
  reasoningTokens?: number | null;
  totalTokens?: number | null;
  usageSource?: UsageSource;
  sessionId?: string | null;
  startedAt?: string;
  completedAt?: string;
  latencyMs?: number;
  providerDurationMs?: number;
  errorCategory?: string | null;
  rateLimits?: CodexRateLimitsSnapshot | null;
  costUsd: number;
  costNote: string;
  /** Router telemetry: per-attempt outcome, and every attempt plus the routing decision on the final usage. */
  ok?: boolean;
  failure?: string;
  route?: string;
  attempts?: Usage[];
  routing?: { selected: string; model: string; reason: string; fallbackReason?: string };
}
/**
 * `raw` is the provider's unparsed output text when the provider exposes it (Codex): kept on success AND on a structure
 * failure so callers can persist it before anything downstream can lose it. `normalized` is true when `normalize` changed it.
 */
export type GenerateResult<T> = { ok: true; value: T; usage: Usage; raw?: string | null; normalized?: boolean } | { ok: false; error: string; usage: Usage; cancelled?: boolean; raw?: string | null };
export interface GenerateRequest<T> {
  system: string; prompt: string; schema: z.ZodType<T>; signal?: AbortSignal;
  /** [real, placeholder] pairs: providers that send data to a third party replace them in the request and restore them in the reply. */
  pseudonyms?: readonly (readonly [string, string])[];
  /**
   * Deterministic, meaning-preserving repair of the parsed JSON before schema validation (e.g. re-chunking a list whose
   * size limit structured output cannot enforce). Must never invent or drop content; return the input unchanged otherwise.
   */
  normalize?: (json: unknown) => unknown;
}

/** Applies the request's normalizer (if any), then its schema. */
export function parseStructured<T>(req: Pick<GenerateRequest<T>, "schema" | "normalize">, json: unknown): { parsed: ReturnType<z.ZodType<T>["safeParse"]>; normalized: boolean } {
  let input = json, normalized = false;
  if (req.normalize && json !== null && json !== undefined) {
    try { const before = JSON.stringify(json); input = req.normalize(structuredClone(json)); normalized = JSON.stringify(input) !== before; } catch { input = json; }
  }
  return { parsed: req.schema.safeParse(input), normalized };
}
export interface StudioProvider {
  name: ProviderName | "fixture";
  model: string;
  /** Reasoning effort the provider runs at, when it has one (Codex); part of any cache identity built from the provider. */
  effort?: string;
  /** True when the provider retries and falls back itself (the router); callers must not add their own retry. */
  internalRetries?: boolean;
  generate<T>(req: GenerateRequest<T>): Promise<GenerateResult<T>>;
}

export interface StudioAiConfig {
  codexModel: string; codexEffort: string; codexTimeoutMs: number; codexBin: string | null;
  /** When true, omit --ephemeral and read Codex's local session rollout JSONL for reasoning tokens and rate limits. Default false. */
  codexCaptureSessionTelemetry?: boolean;
  claudeModel: string; claudeBudgetUsd: number; claudeTimeoutMs: number;
  openaiModel: string; openaiBaseUrl: string; openaiKey: string | null; openaiInputPerM: number; openaiOutputPerM: number; openaiTimeoutMs: number;
  gemini: GeminiConfig;
  /** Secondary Gemini model ("" = none). Quotas are per project and may be shared, so it is only tried, never assumed. */
  geminiSecondaryModel: string;
  /** Local cap on Gemini requests per Pacific day per model (0 = rely on Google's 429s). */
  geminiDailyRequests: number;
  /** Replace employer and project names with placeholders in Gemini requests. */
  geminiPseudonymize: boolean;
  /** Free-only mode (default on): never route to a billed provider automatically. */
  freeOnly: boolean;
  /** Fallback chain after Gemini for "auto" ("codex" by default; "none" disables). */
  fallback: ProviderName[];
  maxAttempts: number;
}

const num = (v: string | undefined, d: number, min: number, max: number) => { const n = Number(v); return v && Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : d; };

export function studioAiConfigFromEnv(env: Readonly<Record<string, string | undefined>> = process.env): StudioAiConfig {
  return {
    codexModel: env.PROREZ_STUDIO_CODEX_MODEL || "gpt-6-luna",
    codexEffort: ["low", "medium", "high"].includes(env.PROREZ_STUDIO_CODEX_EFFORT ?? "") ? env.PROREZ_STUDIO_CODEX_EFFORT! : "medium",
    codexTimeoutMs: num(env.PROREZ_STUDIO_CODEX_TIMEOUT_SECONDS, 300, 30, 1800) * 1000,
    codexBin: resolveCodexBinary(env),
    codexCaptureSessionTelemetry: env.PROREZ_CODEX_SESSION_TELEMETRY === "true",
    claudeModel: env.PROREZ_STUDIO_CLAUDE_MODEL || "sonnet",
    claudeBudgetUsd: num(env.PROREZ_STUDIO_CALL_BUDGET_USD, 0.75, 0.05, 5),
    claudeTimeoutMs: num(env.PROREZ_STUDIO_TIMEOUT_SECONDS, 420, 30, 1800) * 1000,
    openaiModel: env.PROREZ_OPENAI_MODEL || "gpt-5-mini",
    openaiBaseUrl: (env.PROREZ_OPENAI_BASE_URL?.trim() || "https://api.openai.com/v1").replace(/\/+$/, ""),
    openaiKey: env.OPENAI_API_KEY?.trim() || null,
    openaiInputPerM: num(env.PROREZ_OPENAI_INPUT_USD_PER_M, 0.25, 0, 100),
    openaiOutputPerM: num(env.PROREZ_OPENAI_OUTPUT_USD_PER_M, 2, 0, 400),
    openaiTimeoutMs: num(env.PROREZ_OPENAI_TIMEOUT_SECONDS, 120, 10, 600) * 1000,
    gemini: {
      key: env.GEMINI_API_KEY?.trim() || null,
      baseUrl: (env.PROREZ_GEMINI_BASE_URL?.trim() || "https://generativelanguage.googleapis.com").replace(/\/+$/, ""),
      model: env.PROREZ_GEMINI_MODEL?.trim() || "gemini-3.8-flash",
      thinking: ["minimal", "low", "medium", "high"].includes(env.PROREZ_GEMINI_THINKING ?? "") ? env.PROREZ_GEMINI_THINKING! : "low",
      maxOutputTokens: num(env.PROREZ_GEMINI_MAX_OUTPUT_TOKENS, 8192, 1024, 65536),
      timeoutMs: num(env.PROREZ_GEMINI_TIMEOUT_SECONDS, 120, 10, 600) * 1000,
      tier: env.PROREZ_GEMINI_TIER === "paid" ? "paid" : "free",
      inputPerM: num(env.PROREZ_GEMINI_INPUT_USD_PER_M, 0.75, 0, 100),
      outputPerM: num(env.PROREZ_GEMINI_OUTPUT_USD_PER_M, 3.75, 0, 400),
    },
    geminiSecondaryModel: env.PROREZ_GEMINI_SECONDARY_MODEL === undefined ? "gemini-3.5-flash-lite" : env.PROREZ_GEMINI_SECONDARY_MODEL.trim(),
    geminiDailyRequests: num(env.PROREZ_GEMINI_DAILY_REQUESTS, 0, 0, 1_000_000),
    geminiPseudonymize: env.PROREZ_GEMINI_PSEUDONYMIZE !== "false",
    freeOnly: env.PROREZ_STUDIO_FREE_ONLY !== "false",
    fallback: (env.PROREZ_STUDIO_FALLBACK ?? "codex").split(",").map((x) => x.trim()).filter((x): x is ProviderName => isProviderName(x) && x !== "auto" && x !== "gemini" && x !== "plan"),
    maxAttempts: num(env.PROREZ_STUDIO_MAX_ATTEMPTS, 4, 1, 8),
  };
}

/** Providers that bill per call; free-only mode never routes to them automatically. */
export function isBilled(name: ProviderName, config: StudioAiConfig): boolean {
  return name === "openai" || (name === "gemini" && config.gemini.tier === "paid");
}

/** The fallback links "auto" may use after Gemini, with free-only mode applied. */
export function fallbackChain(config: StudioAiConfig): ProviderName[] {
  return config.fallback.filter((p) => !(config.freeOnly && isBilled(p, config)));
}

/** Why a provider cannot run, or null when it can. Shown in the UI; nothing falls back silently. */
export function providerUnavailable(name: ProviderName, config: StudioAiConfig, env: Readonly<Record<string, string | undefined>> = process.env): string | null {
  if (name === "plan") return providerUnavailable("codex", config, env) ?? providerUnavailable("gemini", config, env);
  if (name === "gemini" || name === "auto") {
    if (!config.gemini.key) return "Gemini is not configured (set GEMINI_API_KEY for the worker).";
    if (config.freeOnly && config.gemini.tier === "paid") return "Gemini is set to the paid tier while free-only mode is on (PROREZ_STUDIO_FREE_ONLY).";
    return null;
  }
  if (name === "codex") return config.codexBin ? null : "Codex CLI not found on this machine (install the Codex/ChatGPT VS Code extension or set PROREZ_CODEX_BIN).";
  if (name === "openai") return config.openaiKey ? null : "GPT is not configured (set OPENAI_API_KEY for the worker).";
  return resolveClaudeBinary(env) ? null : "Claude Code CLI not found on this machine (set PROREZ_CLAUDE_BIN).";
}

const empty = (provider: string, model: string | null, note = ""): Usage => ({ provider, model, inputTokens: 0, outputTokens: 0, costUsd: 0, costNote: note });

export function claudeCodeProvider(config: StudioAiConfig, deps: { run?: typeof runClaude } = {}): StudioProvider {
  return {
    name: "claude-code",
    model: config.claudeModel,
    async generate<T>(req: GenerateRequest<T>): Promise<GenerateResult<T>> {
      const t0 = Date.now();
      // An empty scratch directory: the call has no tools, so it cannot read anything anyway.
      const cwd = await mkdtemp(path.join(tmpdir(), "prorez-studio-"));
      try {
        const r = await (deps.run ?? runClaude)({ prompt: req.prompt, systemPrompt: req.system, cwd, tools: [], allow: [], jsonSchema: cliJsonSchema(req.schema), model: config.claudeModel, maxBudgetUsd: config.claudeBudgetUsd, timeoutMs: config.claudeTimeoutMs, signal: req.signal });
        const usage: Usage = { provider: "claude-code", model: r.model ?? config.claudeModel, requestedModel: config.claudeModel, servedModel: r.model ?? null, modelVerified: Boolean(r.model), inputTokens: r.inputTokens, outputTokens: r.outputTokens, latencyMs: Date.now() - t0, costUsd: r.costUsd, costNote: "API-equivalent cost reported by Claude Code; subscription usage is not billed per call." };
        if (r.aborted) return { ok: false, error: "Cancelled.", usage, cancelled: true };
        if (!r.ok) return { ok: false, error: r.error ?? "Claude Code failed.", usage };
        if (r.denials.length) return { ok: false, error: "Claude Code attempted a tool call; the output was discarded.", usage };
        const { parsed } = parseStructured(req, r.structured ?? safeJson(r.result));
        if (!parsed.success) return { ok: false, error: `The model's output did not match the expected structure (${parsed.error.issues[0]?.path.join(".") ?? "root"}: ${parsed.error.issues[0]?.message ?? ""}).`, usage };
        return { ok: true, value: parsed.data, usage };
      } finally {
        await rm(cwd, { recursive: true, force: true });
      }
    },
  };
}

export function openAiProvider(config: StudioAiConfig, fetchImpl: typeof fetch = fetch): StudioProvider {
  return {
    name: "openai",
    model: config.openaiModel,
    async generate<T>(req: GenerateRequest<T>): Promise<GenerateResult<T>> {
      if (!config.openaiKey) return { ok: false, error: "GPT is not configured (OPENAI_API_KEY).", usage: empty("openai", config.openaiModel) };
      const t0 = Date.now();
      const timeout = AbortSignal.timeout(config.openaiTimeoutMs);
      const signal = req.signal ? AbortSignal.any([req.signal, timeout]) : timeout;
      let res: Response;
      try {
        res = await fetchImpl(`${config.openaiBaseUrl}/chat/completions`, {
          method: "POST",
          headers: { "content-type": "application/json", authorization: `Bearer ${config.openaiKey}` },
          body: JSON.stringify({
            model: config.openaiModel,
            messages: [{ role: "system", content: req.system }, { role: "user", content: req.prompt }],
            response_format: { type: "json_schema", json_schema: { name: "result", strict: false, schema: cliJsonSchema(req.schema) } },
            max_completion_tokens: 8000,
          }),
          signal,
        });
      } catch (e) {
        const cancelled = !!req.signal?.aborted;
        return { ok: false, error: cancelled ? "Cancelled." : timeout.aborted ? "GPT did not answer in time." : `GPT request failed: ${e instanceof Error ? e.message : String(e)}`, usage: { ...empty("openai", config.openaiModel), latencyMs: Date.now() - t0 }, cancelled };
      }
      const body = await res.json().catch(() => null) as {
        model?: string;
        choices?: { message?: { content?: string; refusal?: string } }[];
        usage?: {
          prompt_tokens?: number;
          completion_tokens?: number;
          prompt_tokens_details?: { cached_tokens?: number };
          completion_tokens_details?: { reasoning_tokens?: number };
        };
        error?: { message?: string };
      } | null;
      const inputTokens = body?.usage?.prompt_tokens ?? 0;
      const outputTokens = body?.usage?.completion_tokens ?? 0;
      const cachedInputTokens = body?.usage?.prompt_tokens_details?.cached_tokens ?? 0;
      const reasoningTokens = body?.usage?.completion_tokens_details?.reasoning_tokens ?? 0;
      const servedModel = typeof body?.model === "string" && body.model.trim() ? body.model.trim() : null;
      const usage: Usage = {
        provider: "openai", model: servedModel ?? config.openaiModel, requestedModel: config.openaiModel, servedModel, modelVerified: Boolean(servedModel), inputTokens, outputTokens,
        cachedInputTokens, reasoningTokens, latencyMs: Date.now() - t0,
        costUsd: (inputTokens * config.openaiInputPerM + outputTokens * config.openaiOutputPerM) / 1_000_000, costNote: "Estimated from token usage and PROREZ_OPENAI_*_USD_PER_M prices.",
      };
      if (!res.ok) return { ok: false, error: `GPT returned HTTP ${res.status}${body?.error?.message ? `: ${body.error.message.slice(0, 200)}` : ""}.`, usage };
      const message = body?.choices?.[0]?.message;
      if (message?.refusal) return { ok: false, error: "GPT declined the request.", usage };
      const { parsed } = parseStructured(req, safeJson(message?.content ?? ""));
      if (!parsed.success) return { ok: false, error: "GPT's output did not match the expected structure.", usage };
      return { ok: true, value: parsed.data, usage };
    },
  };
}

function safeJson(s: string): unknown {
  try { return JSON.parse(s); } catch { return null; }
}

export interface ProviderDeps {
  /** Gemini requests already made today (Pacific day) for a model, for the local daily cap. */
  geminiRequestsToday?: (model: string) => Promise<number>;
  fetch?: typeof fetch;
  sleep?: RouterOptions["sleep"];
}

export function providerFor(name: ProviderName, config: StudioAiConfig, deps: ProviderDeps = {}): StudioProvider {
  // "plan" is two providers (worker: Luna plans, the Gemini router writes); anywhere else it means "auto".
  if (name === "plan") return providerFor("auto", config, deps);
  if (name === "gemini" || name === "auto") {
    const cap = (model: string) => async () => {
      if (!config.geminiDailyRequests || !deps.geminiRequestsToday) return null;
      const used = await deps.geminiRequestsToday(model);
      return used >= config.geminiDailyRequests ? `local daily cap reached (${used}/${config.geminiDailyRequests}, PROREZ_GEMINI_DAILY_REQUESTS)` : null;
    };
    const models = [config.gemini.model, config.geminiSecondaryModel].filter((m, i, a) => m && a.indexOf(m) === i);
    const chain: ChainLink[] = models.map((model) => ({ provider: geminiProvider({ ...config.gemini, model }, deps.fetch), label: `Gemini ${model}`, gate: cap(model) }));
    if (name === "auto") {
      for (const p of fallbackChain(config)) {
        if (providerUnavailable(p, config)) continue;
        chain.push({ provider: providerFor(p, config, deps), label: PROVIDER_LABEL[p] ?? p });
      }
    }
    return routerProvider(name, chain, { maxAttempts: config.maxAttempts, retriesPerLink: 1, baseDelayMs: 2000, maxDelayMs: 20_000, sleep: deps.sleep });
  }
  return name === "openai" ? openAiProvider(config, deps.fetch) : name === "codex" ? codexProvider(config) : claudeCodeProvider(config);
}

// ---------------------------------------------------------------------------
// GPT-6 Luna via the Codex CLI
// ---------------------------------------------------------------------------

/** File-system and platform inputs of resolveCodexBinary, injectable so the Windows and POSIX layouts can be tested without either OS. */
export interface CodexResolveDeps { platform: NodeJS.Platform; arch: string; exists: (p: string) => boolean; readdir: (p: string) => string[]; home: string }
const realResolveDeps = (env: Readonly<Record<string, string | undefined>>): CodexResolveDeps => ({
  platform: process.platform, arch: process.arch, exists: (p) => existsSync(/*turbopackIgnore: true*/ p), readdir: (p) => readdirSync(/*turbopackIgnore: true*/ p), home: env.HOME || env.USERPROFILE || homedir(),
});

/**
 * PROREZ_CODEX_BIN, a `codex` on PATH, or the newest binary bundled with the OpenAI VS Code extension.
 * On Windows a spawnable binary is a real .exe: the extensionless npm shim (and the .cmd/.ps1 launchers) cannot be spawned without a shell,
 * so each PATH entry is searched for codex.exe and then for the native binary inside the npm package layout; the shim is never returned.
 */
export function resolveCodexBinary(env: Readonly<Record<string, string | undefined>> = process.env, deps: CodexResolveDeps = realResolveDeps(env)): string | null {
  const win = deps.platform === "win32";
  if (env.PROREZ_CODEX_BIN) return deps.exists(env.PROREZ_CODEX_BIN) ? env.PROREZ_CODEX_BIN : null;
  const winArch = deps.arch === "arm64" ? "arm64" : "x64";
  const triple = deps.arch === "arm64" ? "aarch64-pc-windows-msvc" : "x86_64-pc-windows-msvc";
  for (const dir of (env.PATH ?? "").split(win ? ";" : path.delimiter).filter(Boolean)) {
    if (win) {
      const direct = path.join(dir, "codex.exe");
      if (deps.exists(direct)) return direct;
      const vendored = path.join(dir, "node_modules", "@openai", "codex", "node_modules", "@openai", `codex-win32-${winArch}`, "vendor", triple, "bin", "codex.exe");
      if (deps.exists(vendored)) return vendored;
      continue;
    }
    const p = path.join(dir, "codex");
    if (deps.exists(p)) return p;
  }
  const arch = deps.arch === "arm64" ? "aarch64" : "x86_64";
  const os = deps.platform === "darwin" ? "macos" : deps.platform === "linux" ? "linux" : win ? "windows" : null;
  if (!os) return null;
  const exe = win ? "codex.exe" : "codex";
  for (const root of [".vscode", ".vscode-insiders", ".cursor"].map((d) => path.join(deps.home, d, "extensions"))) {
    let dirs: string[] = [];
    try { dirs = deps.readdir(root).filter((d) => d.startsWith("openai.chatgpt-")); } catch { continue; }
    const newest = dirs.sort((x, y) => x.localeCompare(y, undefined, { numeric: true })).reverse()
      .map((d) => path.join(root, d, "bin", `${os}-${arch}`, exe)).find((p) => deps.exists(p));
    if (newest) return newest;
  }
  return null;
}

/** The environment passed to the Codex child: nothing from the application's env. Windows additionally needs its profile and system variables. */
export function codexChildEnv(source: Readonly<Record<string, string | undefined>>, platform: NodeJS.Platform, home: string): NodeJS.ProcessEnv {
  const env: Record<string, string> = { PATH: "/usr/bin:/bin:/usr/sbin:/sbin", HOME: source.HOME ?? home, LANG: "en_US.UTF-8" };
  if (platform === "win32") for (const k of ["SystemRoot", "USERPROFILE", "APPDATA", "LOCALAPPDATA", "TEMP", "TMP"]) if (source[k]) env[k] = source[k]!;
  if (source.CODEX_HOME) env.CODEX_HOME = source.CODEX_HOME;
  return env as unknown as NodeJS.ProcessEnv;
}

/** Codex features that give the model tools; all are switched off for document generation. */
const CODEX_DISABLED = ["shell_tool", "code_mode_host", "apps", "plugins", "remote_plugin", "browser_use", "browser_use_external", "computer_use", "image_generation", "multi_agent", "goals", "hooks", "tool_suggest", "skill_search", "in_app_browser", "sleep_tool", "shell_snapshot"];

export function codexArgs(config: Pick<StudioAiConfig, "codexModel" | "codexEffort" | "codexCaptureSessionTelemetry">, cwd: string, schemaFile: string, outFile: string): string[] {
  return ["exec", "-m", config.codexModel, "-c", `model_reasoning_effort="${config.codexEffort}"`, "-c", `web_search="disabled"`,
    ...CODEX_DISABLED.flatMap((f) => ["--disable", f]),
    "-s", "read-only", ...(config.codexCaptureSessionTelemetry ? [] : ["--ephemeral"]), "--skip-git-repo-check", "--ignore-user-config", "--ignore-rules",
    "--output-schema", schemaFile, "-o", outFile, "--json", "--color", "never", "-C", cwd, "-"];
}

/** OpenAI structured outputs accept a subset of JSON Schema: drop size/length keywords (zod still enforces them). */
export function strictSchema(node: unknown): unknown {
  if (Array.isArray(node)) return node.map(strictSchema);
  if (!node || typeof node !== "object") return node;
  const out: Record<string, unknown> = {};
  const limits: string[] = [];
  for (const [k, v] of Object.entries(node)) {
    if (["maxLength", "minLength", "maxItems", "minItems"].includes(k)) { limits.push(`${k.startsWith("max") ? "at most" : "at least"} ${v} ${k.endsWith("Length") ? "characters" : "items"}`); continue; }
    if (["$schema", "default"].includes(k)) continue;
    out[k] = strictSchema(v);
  }
  // Keep the limits visible to the model as text.
  if (limits.length) out.description = [out.description, limits.join(", ")].filter(Boolean).join("; ");
  if (out.type === "object" && out.properties && typeof out.properties === "object") {
    out.required = Object.keys(out.properties);
    out.additionalProperties = false;
  }
  return out;
}

export interface ParsedCodexStream {
  inputTokens: number;
  outputTokens: number;
  cachedInputTokens: number | null;
  uncachedInputTokens: number | null;
  cacheWriteInputTokens: number | null;
  reasoningTokens: number | null;
  totalTokens: number | null;
  servedModel: string | null;
  sessionId: string | null;
  failure: string | null;
  hasUsage: boolean;
}

/**
 * Parses `codex exec --json` stdout JSONL events.
 * Accounting semantics (verified against Codex CLI 0.177.4 rollout telemetry):
 * - `input_tokens` already includes `cached_input_tokens`; `uncachedInputTokens = input_tokens - cached_input_tokens`.
 * - `output_tokens` already includes `reasoning_output_tokens` (`last_usage_includes_reasoning: true`); never double-count.
 * - Unavailable fields remain `null`, never coerced to `0`.
 */
export function parseCodexJsonlEvents(stdout: string): ParsedCodexStream {
  let inputTokens = 0, outputTokens = 0;
  let cachedInputTokens: number | null = null;
  let cacheWriteInputTokens: number | null = null;
  let reasoningTokens: number | null = null;
  let totalTokensReported: number | null = null;
  let servedModel: string | null = null;
  let sessionId: string | null = null;
  let failure: string | null = null;
  let hasUsage = false;

  for (const line of stdout.split("\n")) {
    if (!line.trim()) continue;
    try {
      const e = JSON.parse(line) as {
        type?: string;
        thread_id?: string;
        session_id?: string;
        model?: string;
        session?: { model?: string; id?: string };
        response?: { model?: string };
        usage?: {
          input_tokens?: number;
          cached_input_tokens?: number;
          cache_write_input_tokens?: number;
          output_tokens?: number;
          reasoning_output_tokens?: number;
          total_tokens?: number;
        };
        error?: { message?: string };
        message?: string;
      };
      if (e.type === "thread.started") {
        const tid = e.thread_id ?? e.session_id ?? e.session?.id;
        if (typeof tid === "string" && tid.trim()) sessionId = tid.trim();
      }
      const reported = e.model ?? e.response?.model ?? e.session?.model;
      if (typeof reported === "string" && reported.trim()) servedModel = reported.trim();
      if (e.type === "turn.completed" && e.usage) {
        hasUsage = true;
        if (typeof e.usage.input_tokens === "number") inputTokens += e.usage.input_tokens;
        if (typeof e.usage.cached_input_tokens === "number") cachedInputTokens = (cachedInputTokens ?? 0) + e.usage.cached_input_tokens;
        if (typeof e.usage.cache_write_input_tokens === "number") cacheWriteInputTokens = (cacheWriteInputTokens ?? 0) + e.usage.cache_write_input_tokens;
        if (typeof e.usage.output_tokens === "number") outputTokens += e.usage.output_tokens;
        if (typeof e.usage.reasoning_output_tokens === "number") reasoningTokens = (reasoningTokens ?? 0) + e.usage.reasoning_output_tokens;
        if (typeof e.usage.total_tokens === "number") totalTokensReported = (totalTokensReported ?? 0) + e.usage.total_tokens;
      }
      // Refused tool attempts surface as "error" events but the turn continues; only a failed turn is fatal.
      if (e.type === "turn.failed" || e.type === "error") failure = e.error?.message ?? e.message ?? "Codex reported an error.";
    } catch { /* non-JSON progress line */ }
  }

  const uncachedInputTokens = hasUsage && cachedInputTokens !== null ? Math.max(0, inputTokens - cachedInputTokens) : null;
  const totalTokens = hasUsage ? (totalTokensReported ?? (inputTokens + outputTokens)) : null;
  return { inputTokens, outputTokens, cachedInputTokens, uncachedInputTokens, cacheWriteInputTokens, reasoningTokens, totalTokens, servedModel, sessionId, failure, hasUsage };
}

export interface CodexRolloutTelemetry {
  servedModel: string | null;
  effort: string | null;
  inputTokens: number | null;
  cachedInputTokens: number | null;
  uncachedInputTokens: number | null;
  cacheWriteInputTokens: number | null;
  outputTokens: number | null;
  reasoningTokens: number | null;
  totalTokens: number | null;
  rateLimits: CodexRateLimitsSnapshot | null;
}

const toIsoEpoch = (sec: unknown): string | null =>
  typeof sec === "number" && Number.isFinite(sec) ? new Date(sec * 1000).toISOString() : null;

/**
 * Parses Codex CLI's local session rollout JSONL (only `turn_context` and `token_count` events;
 * never reads or retains prompt/message contents).
 */
export function parseCodexRolloutTelemetry(jsonlText: string, observedAt = new Date().toISOString()): CodexRolloutTelemetry {
  let servedModel: string | null = null;
  let effort: string | null = null;
  let inputTokens: number | null = null;
  let cachedInputTokens: number | null = null;
  let cacheWriteInputTokens: number | null = null;
  let outputTokens: number | null = null;
  let reasoningTokens: number | null = null;
  let totalTokens: number | null = null;
  let rateLimits: CodexRateLimitsSnapshot | null = null;

  for (const line of jsonlText.split("\n")) {
    if (!line.trim()) continue;
    try {
      const o = JSON.parse(line) as {
        timestamp?: string;
        type?: string;
        payload?: {
          type?: string;
          model?: string;
          effort?: string;
          info?: {
            total_token_usage?: {
              input_tokens?: number;
              cached_input_tokens?: number;
              cache_write_input_tokens?: number;
              output_tokens?: number;
              reasoning_output_tokens?: number;
              total_tokens?: number;
            };
          };
          rate_limits?: {
            primary?: { used_percent?: number; window_minutes?: number; resets_at?: number } | null;
            secondary?: { used_percent?: number; window_minutes?: number; resets_at?: number } | null;
            plan_type?: string | null;
          } | null;
        };
      };
      if (o.type === "turn_context" && o.payload) {
        if (typeof o.payload.model === "string" && o.payload.model.trim()) servedModel = o.payload.model.trim();
        if (typeof o.payload.effort === "string" && o.payload.effort.trim()) effort = o.payload.effort.trim();
      }
      if (o.type === "event_msg" && o.payload?.type === "token_count") {
        const u = o.payload.info?.total_token_usage;
        if (u) {
          if (typeof u.input_tokens === "number") inputTokens = u.input_tokens;
          if (typeof u.cached_input_tokens === "number") cachedInputTokens = u.cached_input_tokens;
          if (typeof u.cache_write_input_tokens === "number") cacheWriteInputTokens = u.cache_write_input_tokens;
          if (typeof u.output_tokens === "number") outputTokens = u.output_tokens;
          if (typeof u.reasoning_output_tokens === "number") reasoningTokens = u.reasoning_output_tokens;
          if (typeof u.total_tokens === "number") totalTokens = u.total_tokens;
        }
        const rl = o.payload.rate_limits;
        if (rl && (rl.primary || rl.secondary)) {
          const windows = [rl.primary, rl.secondary].filter((w): w is NonNullable<typeof w> => Boolean(w && typeof w.used_percent === "number" && typeof w.window_minutes === "number"));
          const five = windows.find((w) => w.window_minutes === 300) ?? (rl.primary && typeof rl.primary.used_percent === "number" && typeof rl.primary.window_minutes === "number" ? rl.primary : null);
          const week = windows.find((w) => w.window_minutes === 10080) ?? (rl.secondary && typeof rl.secondary.used_percent === "number" && typeof rl.secondary.window_minutes === "number" ? rl.secondary : null);
          rateLimits = {
            fiveHour: five ? { usedPercent: five.used_percent!, windowMinutes: five.window_minutes!, resetsAt: toIsoEpoch(five.resets_at) } : null,
            weekly: week ? { usedPercent: week.used_percent!, windowMinutes: week.window_minutes!, resetsAt: toIsoEpoch(week.resets_at) } : null,
            planType: typeof rl.plan_type === "string" ? rl.plan_type : null,
            observedAt: typeof o.timestamp === "string" ? o.timestamp : observedAt,
            source: "codex_session_rollout",
          };
        }
      }
    } catch { /* ignore malformed line */ }
  }

  const uncachedInputTokens = inputTokens !== null && cachedInputTokens !== null ? Math.max(0, inputTokens - cachedInputTokens) : null;
  if (totalTokens === null && inputTokens !== null && outputTokens !== null) totalTokens = inputTokens + outputTokens;
  return { servedModel, effort, inputTokens, cachedInputTokens, uncachedInputTokens, cacheWriteInputTokens, outputTokens, reasoningTokens, totalTokens, rateLimits };
}

/** Finds the Codex session rollout JSONL matching `sessionId` under `<codexHome>/sessions/`. */
export function findCodexRolloutFile(sessionId: string, codexHome: string): string | null {
  if (!sessionId) return null;
  const root = path.join(codexHome, "sessions");
  if (!existsSync(/*turbopackIgnore: true*/ root)) return null;
  const suffix = `-${sessionId}.jsonl`;
  const stack = [root];
  while (stack.length) {
    const dir = stack.pop()!;
    let entries: string[];
    try { entries = readdirSync(/*turbopackIgnore: true*/ dir); } catch { continue; }
    for (const name of entries) {
      const full = path.join(dir, name);
      if (name.endsWith(suffix)) return full;
      if (!name.includes(".")) stack.push(full);
    }
  }
  return null;
}

export function classifyProviderError(error: string | null, aborted: boolean, timedOut: boolean): string | null {
  if (aborted) return "cancelled";
  if (timedOut) return "timeout";
  if (!error) return null;
  if (/log ?in|auth|401|unauthori/i.test(error)) return "auth";
  if (/rate ?limit|quota|allowance|429|too many requests/i.test(error)) return "rate_limit";
  if (/expected structure|schema|json/i.test(error)) return "schema_validation";
  return "provider_error";
}

export interface CodexRun {
  ok: boolean;
  output: string | null;
  error: string | null;
  inputTokens: number;
  outputTokens: number;
  cachedInputTokens?: number | null;
  uncachedInputTokens?: number | null;
  cacheWriteInputTokens?: number | null;
  reasoningTokens?: number | null;
  totalTokens?: number | null;
  servedModel?: string | null;
  sessionId?: string | null;
  rateLimits?: CodexRateLimitsSnapshot | null;
  providerDurationMs?: number;
  timedOut?: boolean;
  aborted: boolean;
}
export type CodexRunner = (input: { bin: string; args: string[]; stdin: string; cwd: string; outFile: string; timeoutMs: number; signal?: AbortSignal; captureSessionTelemetry?: boolean }) => Promise<CodexRun>;

export const runCodex: CodexRunner = ({ bin, args, stdin, cwd, outFile, timeoutMs, signal, captureSessionTelemetry }) => new Promise((resolve) => {
  // Minimal environment: Codex needs HOME (its ChatGPT login lives in ~/.codex); nothing from the app's env (database URLs, keys) is passed.
  const env = codexChildEnv(process.env, process.platform, homedir());
  const tSpawn = Date.now();
  const child = spawn(bin, args, { cwd, env, stdio: ["pipe", "pipe", "pipe"] });
  let stdout = "", stderr = "", aborted = false, timedOut = false;
  const kill = () => { if (!child.killed) child.kill("SIGTERM"); setTimeout(() => { if (child.exitCode === null) child.kill("SIGKILL"); }, 3000).unref(); };
  const onAbort = () => { aborted = true; kill(); };
  signal?.addEventListener("abort", onAbort, { once: true });
  const timer = setTimeout(() => { timedOut = true; kill(); }, timeoutMs);
  child.stdout.on("data", (d: Buffer) => { if (stdout.length < 4_000_000) stdout += d.toString("utf8"); });
  child.stderr.on("data", (d: Buffer) => { if (stderr.length < 200_000) stderr += d.toString("utf8"); });
  child.on("error", (e) => { clearTimeout(timer); resolve({ ok: false, output: null, error: `Codex could not start: ${e.message}`, inputTokens: 0, outputTokens: 0, cachedInputTokens: null, uncachedInputTokens: null, cacheWriteInputTokens: null, reasoningTokens: null, totalTokens: null, servedModel: null, sessionId: null, rateLimits: null, providerDurationMs: Date.now() - tSpawn, aborted }); });
  child.on("close", async (code) => {
    clearTimeout(timer);
    signal?.removeEventListener("abort", onAbort);
    const providerDurationMs = Date.now() - tSpawn;
    const parsed = parseCodexJsonlEvents(stdout);
    const { sessionId, failure } = parsed;
    let { inputTokens, outputTokens, cachedInputTokens, uncachedInputTokens, cacheWriteInputTokens, reasoningTokens, totalTokens, servedModel } = parsed;
    let rateLimits: CodexRateLimitsSnapshot | null = null;
    if (captureSessionTelemetry && sessionId) {
      const codexHome = process.env.CODEX_HOME || path.join(homedir(), ".codex");
      const rolloutPath = findCodexRolloutFile(sessionId, codexHome);
      if (rolloutPath) {
        const rolloutText = await readFile(rolloutPath, "utf8").catch(() => null);
        if (rolloutText) {
          const rt = parseCodexRolloutTelemetry(rolloutText);
          if (rt.servedModel) servedModel = rt.servedModel;
          if (rt.inputTokens !== null) inputTokens = rt.inputTokens;
          if (rt.cachedInputTokens !== null) cachedInputTokens = rt.cachedInputTokens;
          if (rt.uncachedInputTokens !== null) uncachedInputTokens = rt.uncachedInputTokens;
          if (rt.cacheWriteInputTokens !== null) cacheWriteInputTokens = rt.cacheWriteInputTokens;
          if (rt.outputTokens !== null) outputTokens = rt.outputTokens;
          if (rt.reasoningTokens !== null) reasoningTokens = rt.reasoningTokens;
          if (rt.totalTokens !== null) totalTokens = rt.totalTokens;
          if (rt.rateLimits) rateLimits = rt.rateLimits;
        }
      }
    }
    const output = await readFile(outFile, "utf8").catch(() => null);
    const base = { inputTokens, outputTokens, cachedInputTokens, uncachedInputTokens, cacheWriteInputTokens, reasoningTokens, totalTokens, servedModel, sessionId, rateLimits, providerDurationMs };
    if (aborted) return resolve({ ok: false, output: null, error: "Cancelled.", ...base, aborted: true });
    if (timedOut) return resolve({ ok: false, output: null, error: "Codex CLI did not answer in time.", ...base, timedOut: true, aborted: false });
    if (code !== 0 || !output?.trim()) {
      const hint = /log ?in|auth|401|unauthori/i.test(stderr + (failure ?? "")) ? " Sign in to Codex (ChatGPT) on this machine." : "";
      return resolve({ ok: false, output, error: `${failure ?? (stderr.trim().split("\n").pop() || `Codex exited with code ${code}`)}`.slice(0, 400) + hint, ...base, aborted: false });
    }
    resolve({ ok: true, output, error: null, ...base, aborted: false });
  });
  child.stdin.end(stdin);
});

export function codexProvider(config: StudioAiConfig, deps: { run?: CodexRunner } = {}): StudioProvider {
  return {
    name: "codex",
    model: config.codexModel,
    effort: config.codexEffort,
    async generate<T>(req: GenerateRequest<T>): Promise<GenerateResult<T>> {
      const note = "Runs on your ChatGPT plan through Codex CLI; no per-call charge.";
      const startedAt = new Date().toISOString();
      if (!config.codexBin) {
        return {
          ok: false,
          error: "Codex CLI not found (set PROREZ_CODEX_BIN).",
          usage: {
            ...empty("codex", config.codexModel, note),
            requestedModel: config.codexModel, servedModel: null, modelVerified: false, effort: config.codexEffort,
            cachedInputTokens: null, uncachedInputTokens: null, cacheWriteInputTokens: null, reasoningTokens: null, totalTokens: null,
            usageSource: "provider_reported", sessionId: null, startedAt, completedAt: startedAt, errorCategory: "provider_error", rateLimits: null,
          },
        };
      }
      const t0 = Date.now();
      const cwd = await mkdtemp(path.join(tmpdir(), "prorez-codex-"));
      try {
        // A FIXED, empty working directory: Codex puts its cwd in the context it sends ahead of the prompt, so a
        // fresh random directory per call made every prefix unique and ruled out provider prompt caching (M12I).
        // Read-only sandbox, no tools: nothing is ever written there.
        const work = path.join(tmpdir(), "prorez-codex-work");
        await mkdir(work, { recursive: true });
        const schemaFile = path.join(cwd, "schema.json"), outFile = path.join(cwd, "out.json");
        await writeFile(schemaFile, JSON.stringify(strictSchema(cliJsonSchema(req.schema))));
        const stdin = `<instructions>\n${req.system}\n- You have no tools. Do not try to run commands, read files, browse or delegate; everything you need is below.\n</instructions>\n\n${req.prompt}`;
        const r = await (deps.run ?? runCodex)({
          bin: config.codexBin,
          args: codexArgs(config, work, schemaFile, outFile),
          stdin, cwd: work, outFile, timeoutMs: config.codexTimeoutMs, signal: req.signal,
          captureSessionTelemetry: Boolean(config.codexCaptureSessionTelemetry),
        });
        const completedAt = new Date().toISOString();
        const servedModel = r.servedModel?.trim() || null;
        const cachedInputTokens = typeof r.cachedInputTokens === "number" ? r.cachedInputTokens : null;
        const uncachedInputTokens = typeof r.uncachedInputTokens === "number"
          ? r.uncachedInputTokens
          : (cachedInputTokens !== null ? Math.max(0, r.inputTokens - cachedInputTokens) : null);
        const cacheWriteInputTokens = typeof r.cacheWriteInputTokens === "number" ? r.cacheWriteInputTokens : null;
        const reasoningTokens = typeof r.reasoningTokens === "number" ? r.reasoningTokens : null;
        const totalTokens = typeof r.totalTokens === "number" ? r.totalTokens : (r.inputTokens + r.outputTokens);
        const usage: Usage = {
          provider: "codex",
          model: servedModel ?? config.codexModel,
          requestedModel: config.codexModel,
          servedModel,
          modelVerified: Boolean(servedModel),
          effort: config.codexEffort,
          inputTokens: r.inputTokens,
          outputTokens: r.outputTokens,
          cachedInputTokens,
          uncachedInputTokens,
          cacheWriteInputTokens,
          reasoningTokens,
          totalTokens,
          usageSource: "provider_reported",
          sessionId: r.sessionId ?? null,
          startedAt,
          completedAt,
          latencyMs: Date.now() - t0,
          providerDurationMs: r.providerDurationMs ?? (Date.now() - t0),
          rateLimits: r.rateLimits ?? null,
          costUsd: 0,
          costNote: note,
        };
        if (r.aborted) { usage.ok = false; usage.errorCategory = "cancelled"; return { ok: false, error: "Cancelled.", usage, cancelled: true }; }
        const raw = r.output ?? null;
        if (!r.ok) {
          usage.ok = false;
          usage.failure = r.error ?? "Codex failed.";
          usage.errorCategory = classifyProviderError(usage.failure, false, Boolean(r.timedOut));
          return { ok: false, error: usage.failure, usage, raw };
        }
        const { parsed, normalized } = parseStructured(req, safeJson(raw ?? ""));
        if (!parsed.success) {
          const err = `Codex (${config.codexModel}) output did not match the expected structure (${parsed.error.issues[0]?.path.join(".") ?? "root"}: ${parsed.error.issues[0]?.message ?? ""}).`;
          usage.ok = false;
          usage.failure = err;
          usage.errorCategory = "schema_validation";
          return { ok: false, error: err, usage, raw };
        }
        usage.ok = true;
        usage.errorCategory = null;
        return { ok: true, value: parsed.data, usage, raw, normalized };
      } finally {
        await rm(cwd, { recursive: true, force: true });
      }
    },
  };
}
