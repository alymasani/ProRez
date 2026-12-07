/**
 * Reliability regressions from Affirm run 1 (2026-12-07): no model call, fake Codex transport, temporary directories only.
 * Scenarios: malformed interpretation, parser failure after a successful response, interrupted run + resume, fingerprint
 * mismatch, legitimate "GPT-4" vs a real arm leak, packet failure after composition, one arm failing beside another.
 * (Unauthorized repair: composition.test.ts "repair: false makes exactly one writer call".)
 */
import { existsSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { atsContextSchema, normalizeAtsContextOutput } from "../intelligence/ats-context";
import { normalizeWriterOutput, writerOutputSchema } from "../composition/writer";
import { richBenchmarkEvidence } from "../studio/benchmark-fixtures";
import type { ResumeContent } from "../studio/content";
import { codexProvider, studioAiConfigFromEnv, type CodexRunner } from "../studio/providers";
import { evidenceSourceText, FIXED, guardedStep, journaledStep, packetLeaks, requestHash, ResponseJournal, RunLedger, writeArmArtifacts, writeBlindPackets, type PlannedStep } from "./m16j";

const tmp = () => mkdtempSync(path.join(tmpdir(), "prorez-reliability-"));
const ID = { provider: FIXED.provider, model: FIXED.model, effort: FIXED.effort };
const codex = (run: CodexRunner) => codexProvider(studioAiConfigFromEnv({ PROREZ_CODEX_BIN: process.execPath, PROREZ_STUDIO_CODEX_MODEL: FIXED.model, PROREZ_STUDIO_CODEX_EFFORT: FIXED.effort }), { run });
const reply = (output: string, counter?: { n: number }): CodexRunner => async () => { if (counter) counter.n++; return { ok: true, output, error: null, inputTokens: 16_000, outputTokens: 5_000, aborted: false }; };
const plan = (ids: string[]): PlannedStep[] => ids.map((id) => ({ id, arm: "C", kind: id.startsWith("ats") ? "ats_context" : "writer", attempts: 1, note: "" }));
const ledgerFor = (ids: string[]) => new RunLedger({ plan: plan(ids), ceilings: { providerAttempts: 4, inputTokens: 80_000, outputTokens: 45_000 } });

/** A schema-valid interpretation except for one requirement whose single alternatives group has 7 terms. */
function atsOutput(altCount: number, groups = 1) {
  const terms = ["Java", "Kotlin", "Go", "Python", "Ruby", "Scala", "TypeScript", "Rust", "C#", "C++", "Elixir", "Swift", "PHP", "Perl", "Haskell", "OCaml", "Clojure", "Dart", "Lua", "R", "Julia", "F#", "Zig", "Nim", "Crystal"];
  const req = (id: string, alternatives: string[][]) => ({ id, text: `Requirement ${id}`, importance: "preferred", kind: "technology", terms: [], alternatives, years: null, known: true, matches: [], gap: null, uncertainty: null, action: null });
  return { roleSummary: "Backend engineer", requirements: [req("R1", []), req("R20", Array.from({ length: groups }, (_, g) => terms.slice(g * altCount, (g + 1) * altCount)))] };
}

describe("1. malformed interpretation (requirements.N.alternatives.0 > 6 items)", () => {
  it("the raw output fails the schema exactly like run 1's ats:B", () => {
    const r = atsContextSchema.safeParse(atsOutput(7));
    expect(r.success).toBe(false);
    expect(r.error!.issues[0].path.join(".")).toBe("requirements.1.alternatives.0");
  });
  it("normalization re-chunks the group losslessly (same terms, same order) and then validates", () => {
    const n = normalizeAtsContextOutput(structuredClone(atsOutput(7))) as ReturnType<typeof atsOutput>;
    expect(n.requirements[1].alternatives).toEqual([["Java", "Kotlin", "Go", "Python", "Ruby", "Scala"], ["TypeScript"]]);
    expect(n.requirements[1].alternatives.flat()).toEqual(atsOutput(7).requirements[1].alternatives.flat());
    expect(atsContextSchema.safeParse(n).success).toBe(true);
    expect(normalizeAtsContextOutput(structuredClone(atsOutput(3)))).toEqual(atsOutput(3)); // valid output is untouched
  });
  it("never truncates: an output that cannot be re-chunked within 4 groups still fails", () => {
    const n = normalizeAtsContextOutput(structuredClone(atsOutput(7, 4)));
    expect(atsContextSchema.safeParse(n).success).toBe(false);
  });
  it("the Codex provider applies the request's normalizer, flags it, and keeps the raw text", async () => {
    const raw = JSON.stringify(atsOutput(7));
    const r = await codex(reply(raw)).generate({ system: "s", prompt: "p", schema: atsContextSchema, normalize: normalizeAtsContextOutput });
    expect(r.ok).toBe(true);
    if (r.ok) { expect(r.normalized).toBe(true); expect(r.raw).toBe(raw); }
  });
});

describe("3. successful response followed by a parser failure", () => {
  it("the raw output is returned with the failure and journaled before the caller sees it", async () => {
    const dir = tmp(); const journal = new ResponseJournal(path.join(dir, "responses"));
    const raw = JSON.stringify({ text: "far too long for the twenty character limit" });
    const p = journaledStep(guardedStep(codex(reply(raw)), ledgerFor(["ats:C"]), "ats:C"), journal, "ats:C", ID);
    const r = await p.generate({ system: "s", prompt: "p", schema: z.object({ text: z.string().max(20) }) });
    expect(r.ok).toBe(false);
    const [e] = journal.entries();
    expect(e).toMatchObject({ step: "ats:C", ok: false, raw });
    expect(e.usage.inputTokens).toBe(16_000);
  });
});

describe("4/5. interrupted run, then resume from the journal", () => {
  it("a journaled response survives a crash downstream and is replayed with zero calls and no ledger attempt", async () => {
    const dir = tmp(); const journal = new ResponseJournal(path.join(dir, "responses"));
    const calls = { n: 0 }; const schema = z.object({ text: z.string() });
    const req = { system: "WRITER", prompt: "evidence v1", schema };
    const live = journaledStep(guardedStep(codex(reply(JSON.stringify({ text: "bank" }), calls)), ledgerFor(["C:writer"]), "C:writer"), journal, "C:writer", ID);
    await expect((async () => { const r = await live.generate(req); expect(r.ok).toBe(true); throw new Error("packet step crashed"); })()).rejects.toThrow("packet step crashed");
    expect(calls.n).toBe(1);
    // New process: offline replay (no live provider at all).
    const ledger = ledgerFor(["C:writer"]); const replayed: string[] = [];
    const offline = journaledStep(null, new ResponseJournal(path.join(dir, "responses")), "C:writer", ID, (e) => replayed.push(e.step));
    const r = await offline.generate(req);
    expect(r.ok && r.value).toEqual({ text: "bank" });
    expect(r.usage.inputTokens + r.usage.outputTokens).toBe(0);
    expect(replayed).toEqual(["C:writer"]);
    expect(calls.n).toBe(1); expect(ledger.sent).toBe(0);
  });
  it("a journaled malformed response becomes usable after the normalization fix, without resending", async () => {
    const dir = tmp(); const journal = new ResponseJournal(path.join(dir, "responses"));
    const req = { system: "ATS", prompt: "posting + evidence", schema: atsContextSchema };
    const live = journaledStep(guardedStep(codex(reply(JSON.stringify(atsOutput(7)))), ledgerFor(["ats:B"]), "ats:B"), journal, "ats:B", ID);
    expect((await live.generate(req)).ok).toBe(false); // the pre-fix behaviour: no normalizer
    const r = await journaledStep(null, journal, "ats:B", ID).generate({ ...req, normalize: normalizeAtsContextOutput });
    expect(r.ok).toBe(true);
  });
});

describe("10. fingerprint mismatch prevents reuse", () => {
  it("a different prompt (evidence), schema or model is not served from the journal, and offline mode never sends it", async () => {
    const dir = tmp(); const journal = new ResponseJournal(path.join(dir, "responses")); const schema = z.object({ text: z.string() });
    await journaledStep(guardedStep(codex(reply(JSON.stringify({ text: "v1" }))), ledgerFor(["C:writer"]), "C:writer"), journal, "C:writer", ID).generate({ system: "W", prompt: "evidence v1", schema });
    const offline = journaledStep(null, journal, "C:writer", ID);
    const changedEvidence = await offline.generate({ system: "W", prompt: "evidence v2", schema });
    expect(changedEvidence.ok).toBe(false);
    if (!changedEvidence.ok) expect(changedEvidence.error).toMatch(/no journaled response/);
    expect((await offline.generate({ system: "W", prompt: "evidence v1", schema: z.object({ text: z.string(), extra: z.string() }) })).ok).toBe(false);
    expect((await journaledStep(null, journal, "C:writer", { ...ID, effort: "high" }).generate({ system: "W", prompt: "evidence v1", schema })).ok).toBe(false);
    expect(requestHash({ system: "W", prompt: "evidence v1", schema }, ID)).not.toBe(requestHash({ system: "W2", prompt: "evidence v1", schema }, ID));
  });
  it("a tampered journal entry (bytes no longer match their hash) is ignored", async () => {
    const dir = tmp(); const journal = new ResponseJournal(path.join(dir, "responses")); const schema = z.object({ text: z.string() }); const req = { system: "W", prompt: "p", schema };
    await journaledStep(guardedStep(codex(reply(JSON.stringify({ text: "v1" }))), ledgerFor(["C:writer"]), "C:writer"), journal, "C:writer", ID).generate(req);
    const f = path.join(journal.dir, readdirSync(journal.dir)[0]);
    const e = JSON.parse(readFileSync(f, "utf8")); e.raw = JSON.stringify({ text: "edited" }); writeFileSync(f, JSON.stringify(e));
    expect((await journaledStep(null, journal, "C:writer", ID).generate(req)).ok).toBe(false);
  });
  it("budget enforcement is intact: a live call outside the plan is refused and nothing is journaled", async () => {
    const dir = tmp(); const journal = new ResponseJournal(path.join(dir, "responses")); const calls = { n: 0 };
    const ledger = ledgerFor(["C:writer"]); const p = journaledStep(guardedStep(codex(reply("{}", calls)), ledger, "C:writer"), journal, "C:writer", ID);
    await p.generate({ system: "W", prompt: "first", schema: z.object({}) });
    const second = await p.generate({ system: "W", prompt: "repair", schema: z.object({}) });
    expect(second.ok).toBe(false); expect(calls.n).toBe(1); expect(ledger.attempts.at(-1)?.refused).toBe(true);
    expect(journal.entries()).toHaveLength(1);
  });
});

describe("6/7. blind-packet leak check", () => {
  const ev = richBenchmarkEvidence();
  ev.experiences[0].accomplishments[0] = { ...ev.experiences[0].accomplishments[0], text: "Built a fridge inventory app that reads receipts with OpenCV and suggests recipes with GPT-4" };
  const source = evidenceSourceText(ev);
  it("a technology the owner's evidence names (GPT-4) is résumé content, not a leak", () => {
    expect(packetLeaks("Fridge: suggests recipes with GPT-4 and OpenCV", { sourceText: source })).toEqual([]);
    expect(packetLeaks("Fridge: suggests recipes with GPT-4", {})).not.toEqual([]); // the strict mode that failed run 1
  });
  it("experimental vocabulary absent from the evidence, and exact run tokens, are leaks", () => {
    expect(packetLeaks("Composed by M15 from structured evidence (arm C)", { sourceText: source }).length).toBeGreaterThanOrEqual(3);
    expect(packetLeaks("Used GPT-5 to summarize", { sourceText: source })).not.toEqual([]); // GPT-4 in evidence does not excuse GPT-5
    expect(packetLeaks("ref 187e7416efbeaf5f", { sourceText: source, runTokens: ["187e7416efbeaf5f"] })).toEqual(['run token "187e7416efbeaf5f"']);
  });
});

const resume = (ev: ReturnType<typeof richBenchmarkEvidence>, bullet: string): ResumeContent => ({
  kind: "resume", header: ev.header, summary: { text: "", sourceIds: [], origin: "master" }, skills: [], awards: [], sectionOrder: ["experience"], pageLimit: 1,
  entries: [{ id: "e1", section: "experience", title: "Engineer", organization: "Org", location: null, dates: "2025", technologies: null, sourceId: null, bullets: [{ text: bullet, sourceIds: [], origin: "master" }] }],
} as unknown as ResumeContent);

describe("2/9. completed arms survive packet failures and other arms' failures", () => {
  it("C is persisted before packets; a leaking A packet is withheld, a PDF failure is recorded, nothing throws", async () => {
    const dir = tmp(); const ev = richBenchmarkEvidence(); const source = evidenceSourceText(ev);
    const C = resume(ev, "Built a time-series pipeline for static-fire data");
    writeArmArtifacts(dir, "C", { fingerprint: { contextKey: "k" }, files: { "content.json": C, "resume.md": "C text" } });
    writeArmArtifacts(dir, "B", { fingerprint: {}, files: { "error.json": { stage: "ats", error: "malformed" } } });
    const out = await writeBlindPackets({ dir: path.join(dir, "blind"), seed: "s", runTokens: [],
      arms: [{ arm: "A", content: resume(ev, "Composed by M15 for arm C"), sourceText: source }, { arm: "C", content: C, sourceText: source }],
      renderPdf: async (c) => { if (c === C) throw new Error("chromium crashed"); return new Uint8Array([1]); } });
    expect(existsSync(path.join(dir, "arms", "C", "content.json"))).toBe(true);
    expect(existsSync(path.join(dir, "arms", "C", "fingerprint.json"))).toBe(true);
    expect(JSON.parse(readFileSync(path.join(dir, "arms", "B", "error.json"), "utf8")).stage).toBe("ats");
    const codeA = Object.entries(out.key).find(([, a]) => a === "A")![0], codeC = Object.entries(out.key).find(([, a]) => a === "C")![0];
    expect(out.withheld[codeA].join()).toMatch(/M15/);
    expect(out.withheld[codeC]).toEqual(["PDF render failed: chromium crashed"]);
    expect(out.written).toEqual([codeC]);
    expect(existsSync(path.join(dir, "blind", "packets", `${codeC}.md`))).toBe(true);
    expect(existsSync(path.join(dir, "blind", "packets", `${codeA}.md`))).toBe(false);
    expect(existsSync(path.join(dir, "blind", "withheld", `${codeA}.md`))).toBe(true);
    expect(JSON.parse(readFileSync(path.join(dir, "blind", "key", "blind-key.json"), "utf8")).withheld[codeA]).toBeTruthy();
  });
});

describe("writer output normalization (one over-long rating reason must not void the batched bank)", () => {
  const rating = (why: string) => ({ rating: 3, why });
  const out = (why: string, text = "Built a static-fire data pipeline") => ({ candidates: [{ sources: ["U1"], variant: "standard", archetype: "data", text, ratings: { technicalDepth: rating(why), impact: rating("ok"), ownership: rating("ok"), specificity: rating("ok"), professionalContext: rating("ok") } }] });
  it("clips only the unused reason text; bullet text over its limit still fails", () => {
    expect(writerOutputSchema.safeParse(out("x".repeat(200))).success).toBe(false);
    const n = normalizeWriterOutput(structuredClone(out("x".repeat(200)))) as ReturnType<typeof out>;
    expect(writerOutputSchema.safeParse(n).success).toBe(true);
    expect(n.candidates[0].text).toBe("Built a static-fire data pipeline");
    expect(writerOutputSchema.safeParse(normalizeWriterOutput(structuredClone(out("ok", "y".repeat(400))))).success).toBe(false);
  });
});
