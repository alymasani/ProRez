/**
 * Google Gemini Developer API provider (Interactions API, REST).
 *
 * Verified against the official docs on 2026-11-30 (aistudio.google.com/docs:
 * models, pricing, rate-limits, structured-output, thinking, api-errors, terms):
 *   POST {base}/v1beta/interactions, header x-goog-api-key, Api-Revision 2026-05-20
 *   body: model, system_instruction, input, response_format {type:"text",
 *         mime_type:"application/json", schema}, generation_config
 *         {thinking_level, max_output_tokens}, store:false (stateless; nothing
 *         kept server-side for later turns)
 *   reply: status ("completed" | "incomplete" | "failed" …), steps[] with
 *          type "model_output" → content[] {type:"text", text}, usage
 *          {total_input_tokens, total_output_tokens, total_thought_tokens,
 *          total_cached_tokens}; thought tokens are billed as output.
 *   errors: {"error":{"code":"rate_limit_exceeded"|"quota_exceeded"|…,"message"}},
 *           429 RESOURCE_EXHAUSTED; daily quotas reset at midnight Pacific;
 *           limits are per project (shown in AI Studio, not published per model).
 * Free tier: Google may use prompts and responses to improve its products and
 * human reviewers may read them, so ProRez asks for consent first and sends
 * placeholders instead of employer names (see `pseudonyms`).
 */
import type { z } from "zod";
import { cliJsonSchema } from "../projects/providers/planner";
import type { GenerateRequest, GenerateResult, StudioProvider, Usage } from "./providers";

export type FailureKind = "rate_limit" | "quota" | "unavailable" | "auth" | "payment" | "bad_request" | "malformed" | "cancelled";

export interface GeminiConfig {
  key: string | null;
  baseUrl: string;
  model: string;
  thinking: string;
  maxOutputTokens: number;
  timeoutMs: number;
  /** "free": no per-call charge recorded; "paid": cost estimated from the prices below. */
  tier: "free" | "paid";
  inputPerM: number;
  outputPerM: number;
}

export interface GeminiResultMeta { kind?: FailureKind; retryAfterMs?: number }

const API_REVISION = "2026-05-20";

/** Classifies an HTTP failure from the documented error codes (and the Google-style status, if present). */
export function classifyGeminiError(status: number, body: unknown): { kind: FailureKind; message: string; retryAfterMs?: number } {
  const err = (body as { error?: { code?: unknown; status?: unknown; message?: unknown; details?: unknown } } | null)?.error ?? {};
  const code = String(err.code ?? "").toLowerCase();
  const gstatus = String(err.status ?? "").toUpperCase();
  const message = String(err.message ?? "").slice(0, 300);
  let retryAfterMs: number | undefined;
  for (const d of Array.isArray(err.details) ? err.details : []) {
    const delay = (d as { retryDelay?: unknown })?.retryDelay;
    if (typeof delay === "string" && /^\d+(\.\d+)?s$/.test(delay)) retryAfterMs = Math.round(parseFloat(delay) * 1000);
  }
  const daily = /per[ _-]?day|daily|quota/i.test(message);
  if (code === "quota_exceeded" || (status === 429 && daily && code !== "rate_limit_exceeded")) return { kind: "quota", message, retryAfterMs };
  if (status === 429 || code === "rate_limit_exceeded" || code === "too_many_requests" || gstatus === "RESOURCE_EXHAUSTED") return { kind: "rate_limit", message, retryAfterMs };
  if (status === 401 || status === 403 || code === "authentication" || code === "permission_denied") return { kind: "auth", message };
  if (status === 402 || code === "payment_required") return { kind: "payment", message };
  if (status === 408 || status >= 500) return { kind: "unavailable", message };
  return { kind: "bad_request", message };
}

/**
 * JSON schema for Gemini's constrained decoding. Size keywords are removed: Gemini enforces
 * minItems/maxItems, and the résumé schema's array limits made it reject the request
 * ("too many states for serving", HTTP 400, seen live 2026-11-30); length keywords are ignored by
 * Gemini anyway. The limits stay in the descriptions as guidance, and zod enforces every one of
 * them on the reply.
 */
const SIZE_KEYS = ["maxItems", "minItems", "maxLength", "minLength", "maxProperties", "minProperties"];
export function geminiSchema(schema: z.ZodType): object {
  const strip = (node: unknown): unknown => {
    if (Array.isArray(node)) return node.map(strip);
    if (!node || typeof node !== "object") return node;
    const out: Record<string, unknown> = {};
    const limits: string[] = [];
    for (const [k, v] of Object.entries(node)) {
      if (k === "$schema" || k === "default") continue;
      if (SIZE_KEYS.includes(k)) { if (k.startsWith("max")) limits.push(`at most ${v} ${k.endsWith("Items") ? "items" : "characters"}`); continue; }
      out[k] = strip(v);
    }
    if (limits.length) out.description = [out.description, limits.join(", ")].filter(Boolean).join("; ");
    return out;
  };
  return strip(cliJsonSchema(schema)) as object;
}

/** Replaces each real term with its placeholder (longest first) and back. */
export function pseudonymize(text: string, pairs: readonly (readonly [string, string])[]): string {
  let out = text;
  for (const [real, token] of [...pairs].sort((a, b) => b[0].length - a[0].length)) if (real.trim().length >= 2) out = out.split(real).join(token);
  return out;
}
export function restore(text: string, pairs: readonly (readonly [string, string])[]): string {
  let out = text;
  // Longest placeholder first so ORG_AA is not read as ORG_A + "A".
  for (const [real, token] of [...pairs].sort((a, b) => b[1].length - a[1].length)) out = out.split(token).join(real);
  return out;
}

const empty = (model: string, note: string): Usage => ({ provider: "gemini", model, inputTokens: 0, outputTokens: 0, costUsd: 0, costNote: note });

export function geminiProvider(config: GeminiConfig, fetchImpl: typeof fetch = fetch): StudioProvider & { generate<T>(req: GenerateRequest<T>): Promise<GenerateResult<T> & GeminiResultMeta> } {
  const note = config.tier === "free"
    ? "Gemini free tier: no charge; Google may use free-tier prompts and responses to improve its products."
    : "Estimated from token usage and PROREZ_GEMINI_*_USD_PER_M prices (thinking tokens billed as output).";
  return {
    name: "gemini",
    model: config.model,
    async generate<T>(req: GenerateRequest<T>): Promise<GenerateResult<T> & GeminiResultMeta> {
      if (!config.key) return { ok: false, error: "Gemini is not configured (set GEMINI_API_KEY for the worker).", usage: empty(config.model, note), kind: "auth" };
      const pairs = req.pseudonyms ?? [];
      const t0 = Date.now();
      const timeout = AbortSignal.timeout(config.timeoutMs);
      const signal = req.signal ? AbortSignal.any([req.signal, timeout]) : timeout;
      let res: Response;
      try {
        res = await fetchImpl(`${config.baseUrl}/v1beta/interactions`, {
          method: "POST",
          headers: { "content-type": "application/json", "x-goog-api-key": config.key, "Api-Revision": API_REVISION },
          body: JSON.stringify({
            model: config.model,
            system_instruction: pseudonymize(req.system, pairs),
            input: pseudonymize(req.prompt, pairs),
            response_format: { type: "text", mime_type: "application/json", schema: geminiSchema(req.schema) },
            generation_config: { thinking_level: config.thinking, max_output_tokens: config.maxOutputTokens },
            store: false,
          }),
          signal,
        });
      } catch (e) {
        const cancelled = !!req.signal?.aborted;
        return {
          ok: false, cancelled, kind: cancelled ? "cancelled" : "unavailable",
          error: cancelled ? "Cancelled." : timeout.aborted ? "Gemini did not answer in time." : `Gemini request failed: ${e instanceof Error ? e.message : String(e)}`,
          usage: { ...empty(config.model, note), latencyMs: Date.now() - t0 },
        };
      }
      const body = await res.json().catch(() => null) as {
        model?: string;
        status?: string;
        steps?: { type?: string; content?: { type?: string; text?: string }[] }[];
        usage?: { total_input_tokens?: number; total_output_tokens?: number; total_thought_tokens?: number; total_cached_tokens?: number };
        error?: unknown;
      } | null;
      const thought = body?.usage?.total_thought_tokens ?? 0;
      const inputTokens = body?.usage?.total_input_tokens ?? 0;
      // total_output_tokens excludes thought tokens; both are billed as output, so count them once each.
      const outputTokens = (body?.usage?.total_output_tokens ?? 0) + thought;
      const servedModel = typeof body?.model === "string" && body.model.trim() ? body.model.trim() : null;
      const usage: Usage = {
        provider: "gemini", model: servedModel ?? config.model, requestedModel: config.model, servedModel, modelVerified: Boolean(servedModel), inputTokens, outputTokens, reasoningTokens: thought,
        cachedInputTokens: body?.usage?.total_cached_tokens ?? 0, latencyMs: Date.now() - t0,
        costUsd: config.tier === "paid" ? (inputTokens * config.inputPerM + outputTokens * config.outputPerM) / 1_000_000 : 0, costNote: note,
      };
      if (!res.ok) {
        const c = classifyGeminiError(res.status, body);
        const retryAfter = Number(res.headers.get("retry-after"));
        const label = { quota: "daily quota exhausted", rate_limit: "rate limited", auth: "API key rejected", payment: "payment required", unavailable: "temporarily unavailable", bad_request: "request rejected", malformed: "malformed reply", cancelled: "cancelled" }[c.kind];
        return { ok: false, kind: c.kind, retryAfterMs: c.retryAfterMs ?? (Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter * 1000 : undefined), error: `Gemini ${config.model}: ${label} (HTTP ${res.status})${c.message ? `: ${restore(c.message, pairs)}` : ""}.`, usage };
      }
      if (body?.status && body.status !== "completed") {
        return { ok: false, kind: body.status === "incomplete" ? "malformed" : "unavailable", error: `Gemini ${config.model} returned status "${body.status}"${body.status === "incomplete" ? " (output cut off at the token limit)" : ""}.`, usage };
      }
      const text = (body?.steps ?? []).filter((s) => s.type === "model_output").flatMap((s) => s.content ?? []).filter((c) => c.type === "text").map((c) => c.text ?? "").join("");
      let json: unknown = null;
      try { json = JSON.parse(restore(text, pairs)); } catch { /* handled below */ }
      if (req.normalize && json !== null) { try { json = req.normalize(json); } catch { /* keep the original */ } }
      const parsed = req.schema.safeParse(json);
      if (!parsed.success) {
        const issue = parsed.error.issues[0];
        return { ok: false, kind: "malformed", error: `Gemini ${config.model}'s output did not match the expected structure (${issue?.path.join(".") || "root"}: ${issue?.message ?? "invalid JSON"}).`, usage };
      }
      return { ok: true, value: parsed.data, usage };
    },
  };
}
