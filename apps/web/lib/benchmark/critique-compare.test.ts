/** M17 S10 harness (0 calls): Stage 1 orchestration, plan hashes, bounds, combined/separate validation, no reference hints. */
import { describe, expect, it } from "vitest";
import { defaultFormat } from "../studio/format";
import { baseResume } from "../studio/master";
import { sampleEvidence } from "../studio/test-fixtures";
import type { JobContext } from "../studio/proposals";
import { alignRequirements, captureHm, compareStage1, hmBound, planCritique, REFERENCE_EXPECTATIONS, replayProvider, runStage1, runStage1b, STAGE1_STEPS, STAGE1B_STEPS, type CritiqueDoc, type CritiqueEnv, type Req } from "./critique-compare";
import { categoryOf } from "../intelligence/ats-context";
import FIXTURE from "./fixtures/stage1-affirm-requirements.json";
import { scriptedCritique } from "../intelligence/test-critique";

const ev = sampleEvidence();
const POSTING = "Backend Developer. Required: Python services and PostgreSQL. Nice to have: React.";
const job: JobContext = { id: "j1", title: "Backend Developer", company: "Example", description: POSTING, responsibilities: [], qualifications: [], postingUrl: null, hash: "jh", locations: "" } as unknown as JobContext;
const env: CritiqueEnv = {
  evidence: ev, userId: ev.userId, layout: defaultFormat("classic"), now: new Date("2026-12-09T00:00:00Z"),
  choice: { provider: "codex", model: "gpt-6.2-sol", effort: "medium", label: "gpt-6.2-sol (medium)" } as CritiqueEnv["choice"],
  id: { provider: "codex", model: "gpt-6.2-sol", effort: "medium" }, renderer: null,
};
const doc: CritiqueDoc = { key: "affirm_v2", content: baseResume(ev, []), job };

describe("Stage 1 orchestration (scripted provider)", () => {
  it("separate = ATS v2 then an independent HM v3; combined = one call with the ATS block", async () => {
    const s = scriptedCritique();
    const out = await runStage1(env, doc, () => s.provider);
    expect(s.calls).toEqual(["ats", "hm", "combined"]);
    expect(out.separate).toMatchObject({ ok: true, arm: "separate" });
    expect(out.combined).toMatchObject({ ok: true, arm: "combined" });
    expect(out.combined.context).not.toBeNull(); // the combined call's ATS block became a validated context
    expect(s.requests[1].prompt).not.toMatch(/R1 \[|→ (satisfied|unsupported)|Posting terms/); // no ATS statuses reach the HM request
    const cmp = compareStage1(out.separate, out.combined);
    expect(cmp.levels.total).toBe(12);
    expect(cmp.verdict.same).toBe(true);
  });
  it("a failed call 1 never sends the HM call (no review without its context)", async () => {
    const s = scriptedCritique({ fail: (k) => k === "ats" });
    const out = await runStage1(env, doc, () => s.provider);
    expect(s.calls).toEqual(["ats", "combined"]);
    expect(out.separate.error).toMatch(/^s1_ats/);
  });
  it("the HM request is refused before sending when it exceeds the approved bound", async () => {
    const s = scriptedCritique();
    const out = await runStage1(env, doc, () => s.provider, { beforeHm: () => "over the bound" });
    expect(s.calls).toEqual(["ats", "combined"]);
    expect(out.separate.error).toBe("s1_hm: over the bound");
  });
  it("combined output without the required ATS block fails validation (no silent half-result)", async () => {
    const s = scriptedCritique({ omitAtsBlock: true });
    const out = await runStage1(env, doc, () => s.provider);
    expect(out.combined.ok).toBe(false);
    expect(out.separate.ok).toBe(true);
  });
});

describe("Plan (0 calls)", () => {
  it("Stage 1 plan: stable hashes; the HM request still fits its old bound", async () => {
    const a = await planCritique(env, { affirm_v2: doc }, STAGE1_STEPS);
    const b = await planCritique(env, { affirm_v2: doc }, STAGE1_STEPS);
    expect(a.map((r) => r.hash)).toEqual(b.map((r) => r.hash));
    expect(a.map((r) => r.exact)).toEqual([true, false, true]);
    const hm = a.find((r) => r.id === "s1_hm")!;
    const s = scriptedCritique();
    const out = await runStage1(env, doc, () => s.provider);
    const exact = await captureHm(env, doc, out.separate.context);
    expect(exact.chars).toBeLessThanOrEqual(hm.chars);
    expect(hmBound({ chars: 0 }).chars).toBeGreaterThan(0);
  });
  it("Stage 1b plan: both requests exact; the HM request is identical with or without the ATS context (independence)", async () => {
    const p = await planCritique(env, { affirm_v2: doc }, STAGE1B_STEPS);
    expect(p.map((r) => [r.id, r.exact])).toEqual([["s1b_ats", true], ["s1b_hm", true]]);
    const s = scriptedCritique();
    const out = await runStage1(env, doc, () => s.provider);
    expect((await captureHm(env, doc, out.separate.context)).hash).toBe(p[1].hash);
  });
  it("reference diagnoses never reach a request", async () => {
    const s = scriptedCritique();
    await runStage1(env, doc, () => s.provider);
    const sent = s.requests.map((r) => r.system + r.prompt).join("\n");
    const values = (v: unknown): string[] => (typeof v === "string" ? [v] : Array.isArray(v) ? v.flatMap(values) : v && typeof v === "object" ? Object.values(v).flatMap(values) : []);
    const hints = values(REFERENCE_EXPECTATIONS).filter((x) => x.length >= 12 && !/^(ready|not_ready|in_record)/.test(x));
    expect(hints.length).toBeGreaterThan(5);
    for (const h of hints) expect(sent).not.toContain(h);
  });
  it("Affirm reference: observations only, never a target verdict", () => {
    expect(REFERENCE_EXPECTATIONS.affirm_v2.verdict).toBeNull();
  });
  it("Rivian–VW reference: Databricks/Snowflake/BigQuery are one preferred alternative group, and absence of evidence is not a confirmed gap", () => {
    const g = REFERENCE_EXPECTATIONS.mldata_lean.alternatives[0];
    expect(g.members).toEqual(["Databricks", "Snowflake", "BigQuery"]);
    expect(g.importance).toBe("preferred");
    expect(g.expected).toMatch(/not a confirmed absence/);
  });
});

describe("Stage 1b orchestration (scripted provider)", () => {
  it("two calls: corrected ATS then the independent HM review; code scores qualification afterwards", async () => {
    const s = scriptedCritique();
    const out = await runStage1b(env, doc, () => s.provider);
    expect(s.calls).toEqual(["ats", "hm"]);
    expect(out.ok).toBe(true);
    expect(out.result!.qualification.status).toBe("assessed");
  });
  it("a failed ATS call does not stop the independent HM call; qualification is then unavailable", async () => {
    const s = scriptedCritique({ fail: (k) => k === "ats" });
    const out = await runStage1b(env, doc, () => s.provider);
    expect(s.calls).toEqual(["ats", "hm"]);
    expect(out.ok).toBe(false);
    expect(out.error).toMatch(/^s1b_ats/);
    expect(out.result!.qualification.status).toBe("unavailable");
  });
  it("the HM request is refused before sending when it differs from the approved hash", async () => {
    const s = scriptedCritique();
    const out = await runStage1b(env, doc, () => s.provider, { beforeHm: () => "differs" });
    expect(s.calls).toEqual(["ats"]);
    expect(out.error).toMatch(/s1b_hm: differs/);
  });
});

describe("Replay of saved responses (0 calls)", () => {
  it("answers each step from its saved text; a legacy-schema ATS block is mapped, and noted", async () => {
    const legacy = JSON.stringify({ roleSummary: "x", requirements: [{ id: "R1", text: "Experience with Python", importance: "mandatory", kind: "technology", derivedFrom: "qualification", terms: ["Python"], alternatives: [], facets: [], years: null, known: true, matches: [], gap: null, uncertainty: null, action: null }] });
    const notes: string[] = [];
    const scripted = scriptedCritique();
    // Capture a valid HM output to replay.
    let hmRaw = "";
    const capture = { ...scripted.provider, async generate(req: Parameters<typeof scripted.provider.generate>[0]) { const r = await scripted.provider.generate(req); if (r.ok) hmRaw = r.raw ?? ""; return r; } } as typeof scripted.provider;
    await runStage1b(env, doc, () => capture);
    const out = await runStage1(env, doc, (step) => replayProvider({ s1_ats: legacy, s1_hm: hmRaw }, () => step, notes));
    expect(out.separate.ok).toBe(true);
    expect(notes.some((n) => n.startsWith("s1_ats"))).toBe(true);
    const reqs = (out.separate.result!.ats as unknown as { contextual: { requirements: Req[] } }).contextual.requirements;
    expect(reqs[0].category).toBe("mandatory_qualification");
    expect(out.combined.ok).toBe(false); // nothing saved for s1_combined: refused, never sent
  });
});

describe("Requirement alignment (regression: Stage 1 Affirm lists)", () => {
  const A = FIXTURE.separate as Req[], B = FIXTURE.combined as Req[];
  const al = alignRequirements(A, B);
  it("aligns far more than exact-text matching did (5 of 19)", () => {
    expect(al.pairs.length).toBeGreaterThanOrEqual(12);
    const exact = A.filter((a) => B.some((b) => b.text.toLowerCase().trim() === a.text.toLowerCase().trim())).length;
    expect(exact).toBeLessThan(al.pairs.length);
  });
  it("differing segmentation is an interpretation difference, not a status disagreement", () => {
    // Separate kept "navigating a large code base, debugging others' code, and providing feedback" whole; combined split it in three.
    const p = al.pairs.find((x) => x.a.some((q) => /large code base/i.test(q.text)))!;
    expect(p.b.length).toBeGreaterThanOrEqual(2);
    expect(p.kind).toBe("interpretation_difference");
  });
  it("background items are never aligned or compared", () => {
    expect(al.pairs.flatMap((p) => [...p.a, ...p.b]).some((q) => q.importance === "context")).toBe(false);
  });
  it("the job title appears as a Stage 1 requirement in both arms (the defect the corrections remove)", () => {
    expect([...A, ...B].filter((q) => /^Software Engineer I, Backend\.?$/.test(q.text))).toHaveLength(2);
  });
  it("legacy mapping: Stage 1 behaviours become professional behaviours, technical duties stay core", () => {
    const cat = (t: RegExp, xs: Req[]) => categoryOf(xs.find((q) => t.test(q.text))! as Parameters<typeof categoryOf>[0]);
    expect(cat(/proactively seek feedback/i, A)).toBe("professional_behaviour");
    expect(cat(/verbal and written communication/i, A)).toBe("professional_behaviour");
    expect(cat(/creating and monitoring metrics/i, A)).toBe("core_responsibility");
    expect(cat(/protect systems from downtime/i, A)).toBe("core_responsibility");
    expect(cat(/Work collaboratively and proactively/i, A)).toBe("professional_behaviour");
    expect(cat(/Contribute to team community/i, A)).toBe("professional_behaviour");
    expect(cat(/large code base/i, A)).toBe("mandatory_qualification");
    expect(cat(/^Reside in/i, A)).toBe("eligibility");
    expect(cat(/Python or Kotlin/i, A)).toBe("mandatory_qualification");
  });
  it("compareStage1 reports satisfied mandatory requirements without page evidence (fixed field)", () => {
    const arm = (reqs: Req[]) => ({ arm: "separate" as const, ok: true, error: null, context: null, usage: [], ms: 0, result: { ats: { contextual: { requirements: reqs } }, hiring: { categories: {}, verdict: null } } as never });
    const c = compareStage1(arm([{ text: "Python", status: "satisfied", importance: "required", resumeEvidence: [] }]), arm([]));
    expect(c.mandatorySatisfiedWithoutEvidence).toEqual(["Python"]);
  });
});
