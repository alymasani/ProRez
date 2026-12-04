/** Provider adapters with MOCKED transports (no network, no CLI). Live verification is separate (see docs/MILESTONE_6.md). */
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { claudeCodeProvider, openAiProvider, providerUnavailable, studioAiConfigFromEnv } from "./providers";

const schema = z.object({ text: z.string() });
const config = (env: Record<string, string> = {}) => studioAiConfigFromEnv(env);

describe("OpenAI provider", () => {
  it("is unavailable without a key and never falls back", async () => {
    expect(providerUnavailable("openai", config())).toMatch(/OPENAI_API_KEY/);
    const r = await openAiProvider(config(), async () => { throw new Error("must not be called"); }).generate({ system: "s", prompt: "p", schema });
    expect(r.ok).toBe(false);
  });
  it("sends a JSON-schema request, validates output and estimates cost", async () => {
    let body: Record<string, unknown> = {};
    const fetchImpl = (async (_url: string, init: RequestInit) => {
      body = JSON.parse(String(init.body));
      return new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ text: "ok" }) } }], usage: { prompt_tokens: 1_000_000, completion_tokens: 100_000 } }), { status: 200 });
    }) as unknown as typeof fetch;
    const r = await openAiProvider(config({ OPENAI_API_KEY: "sk-test" }), fetchImpl).generate({ system: "s", prompt: "p", schema });
    expect(r.ok && r.value).toEqual({ text: "ok" });
    expect(r.usage.costUsd).toBeCloseTo(0.25 + 0.2);
    expect((body.response_format as { type: string }).type).toBe("json_schema");
  });
  it("rejects HTTP errors and malformed output", async () => {
    const err = (async () => new Response(JSON.stringify({ error: { message: "rate limited" } }), { status: 429 })) as unknown as typeof fetch;
    const r1 = await openAiProvider(config({ OPENAI_API_KEY: "k" }), err).generate({ system: "s", prompt: "p", schema });
    expect(!r1.ok && r1.error).toMatch(/HTTP 429/);
    const bad = (async () => new Response(JSON.stringify({ choices: [{ message: { content: "{\"nope\":1}" } }] }), { status: 200 })) as unknown as typeof fetch;
    expect((await openAiProvider(config({ OPENAI_API_KEY: "k" }), bad).generate({ system: "s", prompt: "p", schema })).ok).toBe(false);
  });
});

describe("Claude Code provider", () => {
  const base = { ok: true, result: "", structured: { text: "hi" }, costUsd: 0.1, inputTokens: 10, outputTokens: 5, turns: 1, denials: [], error: null, timedOut: false, aborted: false, model: "sonnet" };
  it("runs with no tools and validates structured output", async () => {
    let call: { tools: string[]; allow: string[] } | null = null;
    const p = claudeCodeProvider(config(), { run: async (c) => { call = c; return base; } });
    const r = await p.generate({ system: "s", prompt: "p", schema });
    expect(r.ok && r.value).toEqual({ text: "hi" });
    expect(call).toMatchObject({ tools: [], allow: [] });
    expect(r.usage.costNote).toMatch(/not billed per call/);
  });
  it("discards output after any tool attempt, on cancellation, or with invalid structure", async () => {
    const denied = await claudeCodeProvider(config(), { run: async () => ({ ...base, denials: [{ tool: "Bash", input: "{}" }] }) }).generate({ system: "s", prompt: "p", schema });
    expect(denied.ok).toBe(false);
    const aborted = await claudeCodeProvider(config(), { run: async () => ({ ...base, ok: false, aborted: true }) }).generate({ system: "s", prompt: "p", schema });
    expect(!aborted.ok && aborted.cancelled).toBe(true);
    const invalid = await claudeCodeProvider(config(), { run: async () => ({ ...base, structured: { wrong: 1 } }) }).generate({ system: "s", prompt: "p", schema });
    expect(invalid.ok).toBe(false);
  });
});
