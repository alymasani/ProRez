/** M17 S2/S3: raw-response persistence, replay rules and per-task ceilings (0 calls). */
import { describe, expect, it } from "vitest";
import { z } from "zod";
import type { GenerateRequest, StudioProvider } from "../studio/providers";
import { ceilingProvider, memoryRawStore, persistedProvider, requestHash, studioProvider, type PersistLog } from "./raw-journal";

const id = { provider: "codex", model: "m", effort: "medium" };
const schema = z.object({ n: z.number() });
const req = (prompt = "p"): GenerateRequest<{ n: number }> => ({ system: "s", prompt, schema });
function counting(value: unknown = { n: 1 }) {
  let calls = 0;
  const p: StudioProvider = { name: "codex", model: "m", async generate() { calls++; return { ok: true, value: value as never, usage: { provider: "codex", model: "m", inputTokens: 100, outputTokens: 10, costUsd: 0, costNote: "live" }, raw: JSON.stringify(value) }; } };
  return { p, calls: () => calls };
}
const log = (): PersistLog => ({ sent: [], replayed: [], hashes: [] });

describe("persistedProvider", () => {
  it("records the raw response before anything downstream, then replays the identical request with 0 calls", async () => {
    const store = memoryRawStore(), c = counting(), l = log();
    const p = persistedProvider(c.p, store, "critique", id, { replay: "always", log: l });
    expect((await p.generate(req())).ok).toBe(true);
    expect(store.entries[0]).toMatchObject({ requestHash: requestHash(req(), id), ok: true, raw: '{"n":1}' });
    const again = await p.generate(req());
    expect(again).toMatchObject({ ok: true, value: { n: 1 } });
    expect(again.usage.costNote).toMatch(/^replayed/);
    expect(c.calls()).toBe(1);
    expect(l).toMatchObject({ sent: ["critique"], replayed: ["critique#2"] });
  });
  it("a different request is never answered from another request's response", async () => {
    const store = memoryRawStore(), c = counting();
    const p = persistedProvider(c.p, store, "x", id, { replay: "always" });
    await p.generate(req("a")); await p.generate(req("b"));
    expect(c.calls()).toBe(2);
  });
  it("generation responses replay only until consumed by a version", async () => {
    const store = memoryRawStore(), c = counting();
    const p = persistedProvider(c.p, store, "gen", id, { replay: "unconsumed" });
    await p.generate(req());
    await p.generate(req()); // downstream failed: replayed, no call
    expect(c.calls()).toBe(1);
    store.entries[0].consumedBy = "version-1";
    await p.generate(req()); // a NEW generation after success: sent again
    expect(c.calls()).toBe(2);
  });
  it("a stored response that no longer validates, or whose bytes changed, is not replayed", async () => {
    const store = memoryRawStore(), c = counting();
    const p = persistedProvider(c.p, store, "x", id, { replay: "always" });
    await p.generate(req());
    store.entries[0].raw = '{"n":"not a number"}';
    await p.generate(req());
    expect(c.calls()).toBe(2);
  });
});

describe("ceilingProvider", () => {
  it("refuses before sending past the task's call ceiling; replays are free", async () => {
    const store = memoryRawStore(), c = counting();
    const p = studioProvider(c.p, store, "x", id, { replay: "always", ceiling: { calls: 1, inputTokens: 1e6, outputTokens: 1e6 } });
    await p.generate(req("a"));
    expect((await p.generate(req("a"))).ok).toBe(true); // replay: not counted
    const r = await p.generate(req("b"));
    expect(r).toMatchObject({ ok: false });
    expect(r.usage.costNote).toBe("not sent");
    expect(c.calls()).toBe(1);
    expect(p.ledger.refusals[0]).toMatch(/ceiling of 1/);
  });
  it("refuses when the estimated input would exceed the input ceiling", async () => {
    const c = counting();
    const p = ceilingProvider(c.p, { calls: 5, inputTokens: 10, outputTokens: 1e6 });
    expect((await p.generate(req())).ok).toBe(false);
    expect(c.calls()).toBe(0);
  });
});
