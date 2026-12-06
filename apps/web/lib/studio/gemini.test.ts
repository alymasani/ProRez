/** Gemini provider + provider router: mocked HTTP only (no live calls, no quota used). */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { classifyGeminiError, geminiProvider, geminiSchema, pseudonymize, restore, type GeminiConfig } from "./gemini";
import { fallbackChain, providerFor, providerUnavailable, studioAiConfigFromEnv, type GenerateRequest, type GenerateResult, type StudioProvider, type Usage } from "./providers";
import { nextPacificMidnight, resetBreakers, routerProvider, startOfPacificDay, type ChainLink } from "./router";
import { pseudonymsFor } from "./worker";
import { defaultProvider, resumeProvider, type ProviderName } from "./provider-meta";
import { alignmentOutputSchema, letterOutputSchema, planOutputSchema, renderPlan, tailorOutputSchema } from "./proposals";
import { sampleEvidence } from "./test-fixtures";

const schema = z.object({ text: z.string().max(200) });
const cfg = (over: Partial<GeminiConfig> = {}): GeminiConfig => ({ key: "test-key", baseUrl: "https://gemini.test", model: "gemini-3.8-flash", thinking: "low", maxOutputTokens: 4096, timeoutMs: 5000, tier: "free", inputPerM: 0.75, outputPerM: 3.75, ...over });
const ok = (text: string, usage = { total_input_tokens: 100, total_output_tokens: 20, total_thought_tokens: 30, total_cached_tokens: 5 }) =>
  new Response(JSON.stringify({ status: "completed", steps: [{ type: "model_output", content: [{ type: "text", text }] }], usage }), { status: 200 });
const err = (status: number, code: string, message = "") => new Response(JSON.stringify({ error: { code, message } }), { status });
const fetchSeq = (...responses: (Response | Error)[]) => vi.fn(async () => { const r = responses.shift(); if (!r) throw new Error("unexpected call"); if (r instanceof Error) throw r; return r; });

beforeEach(() => resetBreakers());

describe("Gemini provider (Interactions API)", () => {
  it("sends a stateless structured-output request with placeholders and restores them in the reply", async () => {
    const f = fetchSeq(ok(JSON.stringify({ text: "Built telemetry tools at ORG_A" })));
    const p = geminiProvider(cfg(), f as unknown as typeof fetch);
    const r = await p.generate({ system: "Rules", prompt: "Evidence: Northwind Energy built tools", schema, pseudonyms: [["Northwind Energy", "ORG_A"]] });
    expect(r).toMatchObject({ ok: true, value: { text: "Built telemetry tools at Northwind Energy" } });
    const [url, init] = f.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://gemini.test/v1beta/interactions");
    const headers = init.headers as Record<string, string>;
    expect(headers["x-goog-api-key"]).toBe("test-key");
    const body = JSON.parse(String(init.body));
    expect(body).toMatchObject({ model: "gemini-3.8-flash", system_instruction: "Rules", store: false, generation_config: { thinking_level: "low", max_output_tokens: 4096 }, response_format: { type: "text", mime_type: "application/json" } });
    expect(body.input).toBe("Evidence: ORG_A built tools");
    expect(JSON.stringify(body)).not.toContain("Northwind");
    expect(body.response_format.schema.properties.text.type).toBe("string");
  });

  it("counts thought tokens once, as output, and records no cost on the free tier", async () => {
    const r = await geminiProvider(cfg(), fetchSeq(ok(JSON.stringify({ text: "x" }))) as unknown as typeof fetch).generate({ system: "", prompt: "", schema });
    expect(r.usage).toMatchObject({ provider: "gemini", inputTokens: 100, outputTokens: 50, reasoningTokens: 30, cachedInputTokens: 5, costUsd: 0 });
    const paid = await geminiProvider(cfg({ tier: "paid" }), fetchSeq(ok(JSON.stringify({ text: "x" }))) as unknown as typeof fetch).generate({ system: "", prompt: "", schema });
    expect(paid.usage.costUsd).toBeCloseTo((100 * 0.75 + 50 * 3.75) / 1e6, 8);
  });

  it.each([
    [429, "rate_limit_exceeded", "", "rate_limit"],
    [429, "quota_exceeded", "", "quota"],
    [429, "", "Quota exceeded for requests per day", "quota"],
    [401, "authentication", "", "auth"],
    [402, "payment_required", "", "payment"],
    [503, "service_unavailable", "", "unavailable"],
    [400, "invalid_request", "", "bad_request"],
  ] as const)("classifies HTTP %i %s as %s", async (status, code, message, kind) => {
    expect(classifyGeminiError(status, { error: { code, message } }).kind).toBe(kind);
    const r = await geminiProvider(cfg(), fetchSeq(err(status, code, message)) as unknown as typeof fetch).generate({ system: "", prompt: "", schema });
    expect(r).toMatchObject({ ok: false, kind });
  });

  it("treats invalid JSON, schema mismatches and cut-off output as malformed", async () => {
    for (const res of [ok("not json"), ok(JSON.stringify({ text: "x".repeat(500) })), new Response(JSON.stringify({ status: "incomplete", steps: [] }), { status: 200 })]) {
      const r = await geminiProvider(cfg(), fetchSeq(res) as unknown as typeof fetch).generate({ system: "", prompt: "", schema });
      expect(r).toMatchObject({ ok: false, kind: "malformed" });
    }
  });

  it("reports a missing key and network failures without throwing", async () => {
    expect(await geminiProvider(cfg({ key: null })).generate({ system: "", prompt: "", schema })).toMatchObject({ ok: false, kind: "auth" });
    expect(await geminiProvider(cfg(), fetchSeq(new Error("ECONNRESET")) as unknown as typeof fetch).generate({ system: "", prompt: "", schema })).toMatchObject({ ok: false, kind: "unavailable" });
  });

  it("restores the longest placeholder first", () => {
    const pairs: [string, string][] = [["Alpha", "ORG_A"], ["Beta", "ORG_AA"]];
    expect(restore(pseudonymize("Alpha and Beta", pairs), pairs)).toBe("Alpha and Beta");
  });
});

/** A scripted provider for router tests. */
function fake(name: StudioProvider["name"], model: string, script: (GenerateResult<{ text: string }> & { kind?: string })[]) {
  const calls: GenerateRequest<unknown>[] = [];
  const usage = (): Usage => ({ provider: String(name), model, inputTokens: 10, outputTokens: 5, costUsd: 0, costNote: "" });
  const provider: StudioProvider = {
    name, model,
    async generate<T>(req: GenerateRequest<T>) {
      calls.push(req as GenerateRequest<unknown>);
      const next = script.shift() ?? { ok: false, error: "script exhausted", usage: usage() };
      return { ...next, usage: usage() } as unknown as GenerateResult<T>;
    },
  };
  return { provider, calls };
}
const win = (text = "ok") => ({ ok: true as const, value: { text }, usage: {} as Usage });
const lose = (kind: string, error = kind) => ({ ok: false as const, error, kind, usage: {} as Usage });
const opts = { maxAttempts: 6, retriesPerLink: 1, baseDelayMs: 1, maxDelayMs: 2, sleep: async () => undefined };
const link = (p: ReturnType<typeof fake>, label: string, gate?: ChainLink["gate"]): ChainLink => ({ provider: p.provider, label, gate });

describe("provider router", () => {
  it("uses the primary when it answers, with one attempt and no fallback", async () => {
    const g = fake("gemini", "gemini-3.8-flash", [win()]), l = fake("codex", "gpt-6-luna", []);
    const r = await routerProvider("auto", [link(g, "Gemini 3.8"), link(l, "Luna")], opts).generate({ system: "", prompt: "", schema });
    expect(r.ok).toBe(true);
    expect(r.usage.routing).toEqual({ selected: "gemini", model: "gemini-3.8-flash", reason: "primary" });
    expect(r.usage.attempts).toHaveLength(1);
    expect(l.calls).toHaveLength(0);
  });

  it("retries a rate limit with backoff, then tries the secondary model before Luna", async () => {
    const sleeps: number[] = [];
    const g1 = fake("gemini", "gemini-3.8-flash", [lose("rate_limit"), lose("rate_limit")]);
    const g2 = fake("gemini", "gemini-3.5-flash-lite", [win("lite")]);
    const l = fake("codex", "gpt-6-luna", []);
    const r = await routerProvider("auto", [link(g1, "Gemini 3.8"), link(g2, "Gemini lite"), link(l, "Luna")], { ...opts, baseDelayMs: 1000, maxDelayMs: 20_000, random: () => 0.5, sleep: async (ms) => { sleeps.push(ms); } })
      .generate({ system: "", prompt: "", schema });
    expect(r).toMatchObject({ ok: true, value: { text: "lite" } });
    expect(sleeps).toEqual([1000]);
    expect(r.usage.routing).toMatchObject({ selected: "gemini", model: "gemini-3.5-flash-lite", reason: "fallback #1" });
    expect(r.usage.attempts?.map((a) => a.failure ?? "ok")).toEqual(["rate_limit", "rate_limit", "ok"]);
    expect(l.calls).toHaveLength(0);
  });

  it("falls back to Luna when Gemini's daily quota is used up, and skips Gemini until midnight Pacific", async () => {
    const now = new Date("2026-11-30T20:00:00Z");
    const g1 = fake("gemini", "m1", [lose("quota")]), g2 = fake("gemini", "m2", [lose("quota")]), l = fake("codex", "gpt-6-luna", [win("luna"), win("luna again")]);
    const router = routerProvider("auto", [link(g1, "Gemini m1"), link(g2, "Gemini m2"), link(l, "Luna")], { ...opts, now: () => now });
    const r = await router.generate({ system: "", prompt: "", schema });
    expect(r).toMatchObject({ ok: true, value: { text: "luna" } });
    expect(r.usage.routing?.fallbackReason).toMatch(/daily quota/);
    const again = await router.generate({ system: "", prompt: "", schema });
    expect(again.ok).toBe(true);
    expect(g1.calls).toHaveLength(1);
    expect(g2.calls).toHaveLength(1);
    expect(again.usage.attempts).toHaveLength(1);
  });

  it("does not fall back when no fallback is authorized, and says why", async () => {
    const g = fake("gemini", "m1", [lose("quota", "Gemini m1: daily quota exhausted (HTTP 429).")]);
    const r = await routerProvider("gemini", [link(g, "Gemini m1")], opts).generate({ system: "", prompt: "", schema });
    expect(r).toMatchObject({ ok: false });
    if (!r.ok) expect(r.error).toMatch(/daily quota/);
  });

  it("never exceeds the attempt cap across the whole chain", async () => {
    const g1 = fake("gemini", "m1", [lose("unavailable"), lose("unavailable")]);
    const g2 = fake("gemini", "m2", [lose("malformed"), lose("malformed")]);
    const l = fake("codex", "gpt-6-luna", [win()]);
    const r = await routerProvider("auto", [link(g1, "m1"), link(g2, "m2"), link(l, "Luna")], { ...opts, maxAttempts: 3 }).generate({ system: "", prompt: "", schema });
    expect(r.ok).toBe(false);
    expect(r.usage.attempts).toHaveLength(3);
    expect(l.calls).toHaveLength(0);
    if (!r.ok) expect(r.error).toMatch(/Stopped after 3 attempts/);
  });

  it("does not retry a rejected key; skips a link whose local daily cap is reached", async () => {
    const g1 = fake("gemini", "m1", [lose("auth")]);
    const g2 = fake("gemini", "m2", [win()]);
    const l = fake("codex", "gpt-6-luna", [win("luna")]);
    const r = await routerProvider("auto", [link(g1, "m1"), link(g2, "m2", async () => "local daily cap reached"), link(l, "Luna")], opts).generate({ system: "", prompt: "", schema });
    expect(r).toMatchObject({ ok: true, value: { text: "luna" } });
    expect(g1.calls).toHaveLength(1);
    expect(g2.calls).toHaveLength(0);
  });

  it("opens the circuit after three outages in a row", async () => {
    const g = fake("gemini", "m1", [lose("unavailable"), lose("unavailable"), lose("unavailable")]);
    const l = fake("codex", "gpt-6-luna", [win(), win()]);
    const router = routerProvider("auto", [link(g, "m1"), link(l, "Luna")], opts);
    await router.generate({ system: "", prompt: "", schema });
    await router.generate({ system: "", prompt: "", schema });
    const before = g.calls.length;
    await router.generate({ system: "", prompt: "", schema });
    expect(before).toBe(3);
    expect(g.calls.length).toBe(3);
  });

  it("stops at once when cancelled", async () => {
    const controller = new AbortController();
    const g: StudioProvider = { name: "gemini", model: "m1", async generate() { controller.abort(); return { ok: false, error: "Cancelled.", cancelled: true, usage: { provider: "gemini", model: "m1", inputTokens: 0, outputTokens: 0, costUsd: 0, costNote: "" } }; } };
    const l = fake("codex", "gpt-6-luna", [win()]);
    const r = await routerProvider("auto", [{ provider: g, label: "m1" }, link(l, "Luna")], opts).generate({ system: "", prompt: "", schema, signal: controller.signal });
    expect(r).toMatchObject({ ok: false, cancelled: true });
    expect(l.calls).toHaveLength(0);
  });
});

describe("routing configuration", () => {
  const env = (e: Record<string, string>) => studioAiConfigFromEnv({ PROREZ_CODEX_BIN: process.execPath, ...e });

  it("defaults to a stable Flash model, a Flash-Lite secondary, free-only mode and Luna fallback", () => {
    const c = env({ GEMINI_API_KEY: "k" });
    expect(c.gemini).toMatchObject({ model: "gemini-3.8-flash", tier: "free", thinking: "low" });
    expect(c.geminiSecondaryModel).toBe("gemini-3.5-flash-lite");
    expect(c.freeOnly).toBe(true);
    expect(fallbackChain(c)).toEqual(["codex"]);
  });

  it("free-only mode drops billed fallbacks and refuses a paid Gemini tier", () => {
    expect(fallbackChain(env({ GEMINI_API_KEY: "k", OPENAI_API_KEY: "o", PROREZ_STUDIO_FALLBACK: "openai,codex" }))).toEqual(["codex"]);
    expect(fallbackChain(env({ GEMINI_API_KEY: "k", OPENAI_API_KEY: "o", PROREZ_STUDIO_FALLBACK: "openai", PROREZ_STUDIO_FREE_ONLY: "false" }))).toEqual(["openai"]);
    expect(fallbackChain(env({ GEMINI_API_KEY: "k", PROREZ_STUDIO_FALLBACK: "none" }))).toEqual([]);
    expect(providerUnavailable("auto", env({ GEMINI_API_KEY: "k", PROREZ_GEMINI_TIER: "paid" }))).toMatch(/free-only/);
    expect(providerUnavailable("gemini", env({}))).toMatch(/GEMINI_API_KEY/);
  });

  it("\"gemini\" routes across both Gemini models only (mocked HTTP)", async () => {
    const f = fetchSeq(err(429, "quota_exceeded"), ok(JSON.stringify({ text: "from lite" })));
    const p = providerFor("gemini", env({ GEMINI_API_KEY: "k" }), { fetch: f as unknown as typeof fetch, sleep: async () => undefined });
    const r = await p.generate({ system: "", prompt: "", schema });
    expect(r).toMatchObject({ ok: true, value: { text: "from lite" } });
    const models = f.mock.calls.map((c) => JSON.parse(String((c as unknown as [string, RequestInit])[1].body)).model);
    expect(models).toEqual(["gemini-3.8-flash", "gemini-3.5-flash-lite"]);
  });

  it("applies the local daily cap per model", async () => {
    const f = fetchSeq(ok(JSON.stringify({ text: "lite" })));
    const p = providerFor("gemini", env({ GEMINI_API_KEY: "k", PROREZ_GEMINI_DAILY_REQUESTS: "50" }), { fetch: f as unknown as typeof fetch, geminiRequestsToday: async (m) => (m === "gemini-3.8-flash" ? 50 : 3) });
    expect(await p.generate({ system: "", prompt: "", schema })).toMatchObject({ ok: true });
    expect(JSON.parse(String((f.mock.calls[0] as unknown as [string, RequestInit])[1].body)).model).toBe("gemini-3.5-flash-lite");
  });

  it("finds the Pacific quota day boundaries (PST and PDT)", () => {
    expect(nextPacificMidnight(new Date("2026-11-30T20:00:00Z")).toISOString()).toBe("2026-12-01T08:00:00.000Z");
    expect(nextPacificMidnight(new Date("2026-07-01T06:59:00Z")).toISOString()).toBe("2026-07-01T07:00:00.000Z");
    expect(startOfPacificDay(new Date("2026-11-30T20:00:00Z")).toISOString()).toBe("2026-11-30T08:00:00.000Z");
  });

  it("builds placeholders for employers, projects and the owner's name", () => {
    const pairs = pseudonymsFor(sampleEvidence());
    const reals = pairs.map(([r]) => r);
    expect(reals).toEqual(expect.arrayContaining(["Northwind Energy", "Flight Telemetry Viewer", "Example University", "Sam Rivera"]));
    expect(new Set(pairs.map(([, t]) => t)).size).toBe(pairs.length);
  });
});

describe("Luna plans, Gemini writes: selection", () => {
  const avail = (on: ProviderName[]) => Object.fromEntries((["plan", "auto", "gemini", "codex", "claude-code", "openai"] as ProviderName[]).map((p) => [p, on.includes(p) ? null : "off"])) as Record<ProviderName, string | null>;
  it("defaults résumé proposals to plan, else Luna; other tasks never default to plan", () => {
    expect(resumeProvider(avail(["plan", "auto", "gemini", "codex"]))).toBe("plan");
    expect(resumeProvider(avail(["codex", "claude-code"]))).toBe("codex");
    expect(defaultProvider(avail(["plan", "auto", "codex"]))).toBe("auto");
  });
  it("needs both Luna and Gemini", () => {
    const c = studioAiConfigFromEnv({ PROREZ_CODEX_BIN: "/nonexistent", PATH: "", HOME: "/nonexistent", GEMINI_API_KEY: "k" });
    expect(providerUnavailable("plan", c)).toMatch(/Codex CLI not found/);
    expect(providerUnavailable("plan", studioAiConfigFromEnv({ PROREZ_CODEX_BIN: process.execPath }))).toMatch(/GEMINI_API_KEY/);
  });
  it("renders the plan as numbered writer instructions", () => {
    expect(renderPlan({ order: ["E2", "E1"], edits: [{ target: "E2", action: "rewrite", directive: "Lead with the metric.", evidence: ["A3"] }], gaps: [] }))
      .toBe("1. [rewrite] E2: Lead with the metric. (use A3)\nOrder: E2, E1");
  });
});

describe("Gemini schema", () => {
  it("sends no size limits (Gemini rejected the résumé schema's array limits as \"too many states\", seen live) but keeps them as guidance", () => {
    for (const schema of [tailorOutputSchema, letterOutputSchema, alignmentOutputSchema, planOutputSchema]) {
      const json = JSON.stringify(geminiSchema(schema));
      expect(json).not.toMatch(/"(max|min)(Items|Length)"/);
      expect(json).not.toContain("$schema");
    }
    expect(JSON.stringify(geminiSchema(tailorOutputSchema))).toMatch(/at most 20 items/);
  });
});
