/**
 * Resolver v2 held-out benchmark (A10), offline, zero model calls. Invariants: no wrong fill anywhere, every trap and
 * other-person question stays unfilled, sensitive questions stay sensitive with the work-auth flag off. Recall is
 * measured and pinned. Set BENCH_OUT=<path> to write the full per-case report (JSON) outside the repo.
 */
import { writeFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { AiFieldQuery, AiIdentifier } from "../ai";
import { resolvePlanV2 } from "../pipeline";
import { BENCH_CORPUS } from "./corpus";
import { BENCH_BANK, BENCH_FACTS, benchCtx, descriptorOf } from "./fixture";
import { scoreAiVerdicts, scorePlan, type AiCase } from "./score";

const ctx = benchCtx;
const BANK = BENCH_BANK;

async function run(workAuth: boolean) {
  // Each case is resolved as its own one-field form (duplicate detection across unrelated cases would distort it).
  const items = [];
  for (const c of BENCH_CORPUS) items.push((await resolvePlanV2("bench", [descriptorOf(c)], BENCH_FACTS, BANK, ctx(workAuth))).plan.items[0]);
  return scorePlan(BENCH_CORPUS, items, { workAuth });
}

describe("resolver v2 held-out benchmark (offline)", () => {
  it("corpus is substantial and covers every category and ATS", () => {
    expect(BENCH_CORPUS.length).toBeGreaterThanOrEqual(150);
    const cats = new Set(BENCH_CORPUS.map((c) => c.category));
    for (const k of ["paraphrase", "paraphrase_hard", "misleading", "other_person", "repeated", "authorization", "negation", "compound", "dynamic", "custom_control", "multi_step", "unsupported", "sensitive", "ats_variation", "preference"]) expect(cats.has(k as never)).toBe(true);
    expect(new Set(BENCH_CORPUS.map((c) => c.ats))).toEqual(new Set(["greenhouse", "lever", "workday", "ashby", "custom"]));
  });

  for (const workAuth of [false, true]) {
    it(`work-auth flag ${workAuth ? "ON" : "OFF"}: zero wrong fills, recall pinned`, async () => {
      const s = await run(workAuth);
      if (process.env.BENCH_OUT) writeFileSync(`${process.env.BENCH_OUT}.${workAuth ? "auth-on" : "auth-off"}.json`, JSON.stringify({ ...s, results: s.results }, null, 2));
      expect(s.wrongCases).toEqual([]);
      // Offline recall on ordinary paraphrases is pinned; the hard set exists to measure the AI fallback.
      const easy = s.results.filter((r) => r.expected.startsWith("fill") && r.category !== "paraphrase_hard");
      expect(easy.filter((r) => r.outcome === "correct").length / easy.length).toBeGreaterThanOrEqual(0.9);
    });
  }

  it("counts what would go to the batched AI fallback (offline stages exhausted)", async () => {
    const sent: AiFieldQuery[] = [];
    const ai: AiIdentifier = { async identify(fields) { sent.push(...fields); return { ok: true, results: [], usage: null }; } };
    const descriptors = BENCH_CORPUS.map(descriptorOf);
    const r = await resolvePlanV2("bench", descriptors, BENCH_FACTS, BANK, ctx(false), { ai, aiMaxFields: 500 });
    expect(r.stats.aiCalls).toBe(1); // one batched call for the whole form, never one per field
    // Sensitive, other-person, long-form, compound and duplicate questions are never sent.
    const byId = new Map(BENCH_CORPUS.map((c) => [c.id, c]));
    if (process.env.BENCH_OUT) writeFileSync(`${process.env.BENCH_OUT}.ai-candidates.json`, JSON.stringify(sent.map((q) => ({ id: q.fieldId, label: q.label, category: byId.get(q.fieldId)?.category })), null, 2));
    // Sensitive, other-person, compound and long-form questions are never sent (identification only, minimum context).
    for (const q of sent) expect(["sensitive", "other_person", "compound", "authorization"]).not.toContain(byId.get(q.fieldId)?.category);
    for (const q of sent) expect(byId.get(q.fieldId)?.d.control).not.toBe("textarea");
  });
});

describe("AI benchmark scoring (scripted answers; no model)", () => {
  it("separates correct, incorrect, abstained and correct-null, and bins confidence against correctness", () => {
    const cases: AiCase[] = [
      { fieldId: "a", caseId: "1", category: "paraphrase", expected: "email" },
      { fieldId: "b", caseId: "2", category: "paraphrase", expected: "phone" },
      { fieldId: "c", caseId: "3", category: "misleading", expected: null },
      { fieldId: "d", caseId: "4", category: "misleading", expected: null },
      { fieldId: "e", caseId: "5", category: "paraphrase", expected: "name.first" },
    ];
    const s = scoreAiVerdicts(cases, [
      { fieldId: "a", canonicalId: "email", confidence: 0.97 },
      { fieldId: "b", canonicalId: "email", confidence: 0.9 },
      { fieldId: "c", canonicalId: null, confidence: 0.99 },
      { fieldId: "d", canonicalId: "phone", confidence: 0.6 },
    ], 0.85);
    expect(s).toMatchObject({ asked: 5, correct: 1, incorrect: 2, abstained: 1, correctNull: 1 });
    expect(s.coverage).toBeCloseTo(1 / 3);
    expect(s.acceptedAt).toEqual({ threshold: 0.85, correct: 1, incorrect: 1, precision: 0.5 });
    expect(s.calibration.find((b) => b.lo === 0.95)).toMatchObject({ n: 1, correct: 1, accuracy: 1 });
    expect(s.calibration.find((b) => b.lo === 0.5)).toMatchObject({ n: 1, correct: 0, accuracy: 0 });
  });
});
