/** M17 S4–S8 (engine v3) unit tests: T1, T2, T4, T6, T7, strategy independence, compound-requirement audit. */
import { describe, expect, it } from "vitest";
import { contentHash, type ResumeContent } from "../studio/content";
import { baseResume } from "../studio/master";
import { sampleEvidence } from "../studio/test-fixtures";
import { atsReportV3, atsContextSchemaV2, contextKey, interpretationKey, validateContextV2, type AtsContext, type AtsContextOutputV2, type ContextualQualificationV2, type ContextualReportV2 } from "./ats-context";
import { cacheKey, type CacheInputs } from "./cache";
import { HIRING_CATEGORIES_V3, HIRING_RUBRIC_V3, PROMPT_VERSIONS_V3 } from "./config";
import { critiqueSchema, critiqueSystem, REVIEW_SYSTEM_V3, reviewOutputSchemaV3 } from "./prompts";
import { classifyRecommendation, evidenceStatusOf, type Recommendation } from "./review";
import { blockingConditions, forceVerdict, overallScoreV2 } from "./scoring";
import { CLASS_LABEL as UI_CLASS_LABEL, QUALIFICATION_UNAVAILABLE as UI_UNAVAILABLE } from "../../components/studio/intelligence-v3";
import { CLASS_LABEL, RECOMMENDATION_CLASSES } from "./review";
import { QUALIFICATION_UNAVAILABLE } from "./ats-context";

const ev = sampleEvidence();
const A1 = "a1000000-0000-0000-0000-000000000001", A2 = "a1000000-0000-0000-0000-000000000002", A4 = "a1000000-0000-0000-0000-000000000004";
const toId = new Map([["A1", A1], ["A2", A2], ["A4", A4]]);
const POSTING = `Software Developer (Data Platform)
About us: we are a fast-growing fintech with a mission to make credit honest.
Responsibilities: Maintain Python ETL pipelines. Build dashboards on PostgreSQL. Run a C++ service processing Python ETL data in production.
Nice to have: React. One of Databricks, Snowflake or BigQuery.`;

type R = AtsContextOutputV2["requirements"][number];
const req = (o: Partial<R> & { id: string; text: string }): R => ({
  category: "mandatory_qualification", kind: "technology", terms: [], alternatives: [], facets: [], years: null, known: true, matches: [], gap: null, uncertainty: null, action: null, unmet: null, ...o,
});
const m = (evidence: string, support: { facet: number; quote: string }[] = [], level: R["matches"][number]["level"] = "direct") => ({ evidence, level, explanation: "x", confidence: 0.9, support });

function ctx(requirements: R[]): AtsContext {
  const v = validateContextV2({ roleSummary: "Data platform developer", requirements }, { posting: POSTING, toId, evidence: ev });
  const ik = interpretationKey({ userId: ev.userId, jobHash: "j", model: { provider: "codex", model: "m", effort: "medium" }, ats: "v2" });
  return { version: PROMPT_VERSIONS_V3.atsContext, interpretationKey: ik, key: contextKey(ik, ev.hash), model: { provider: "codex", model: "m", effort: "medium", label: "m" }, ...v, reusedInterpretation: false, createdAt: "2026-12-09T00:00:00Z" };
}
const job = { description: POSTING, qualifications: [], company: "Example", postingUrl: "", hash: "j" };
const resume = (): ResumeContent => baseResume(ev, []);
const report = (content: ResumeContent, c: AtsContext | null) => atsReportV3({ content, documentHash: contentHash(content), job, evidence: ev, file: null }, c) as ContextualReportV2;
const q = (r: ContextualReportV2, id: string) => (r.contextual.requirements as ContextualQualificationV2[]).find((x) => x.id === id)!;
const withoutSource = (c: ResumeContent, id: string): ResumeContent => ({ ...c, entries: c.entries.map((e) => ({ ...e, bullets: e.bullets.filter((b) => !b.sourceIds.includes(id)) })) });
const rewrite = (c: ResumeContent, id: string, text: string): ResumeContent => ({ ...c, entries: c.entries.map((e) => ({ ...e, bullets: e.bullets.map((b) => (b.sourceIds.includes(id) ? { ...b, text } : b)) })) });

describe("T6 qualification match follows the current document", () => {
  const base = [
    req({ id: "R1", text: "Maintain Python ETL pipelines", category: "core_responsibility", terms: ["Python", "ETL"], matches: [m("A1", [{ facet: 0, quote: "rewriting Python ETL jobs" }])] }),
    req({ id: "R2", text: "Build dashboards on PostgreSQL", category: "core_responsibility", terms: ["PostgreSQL"], matches: [m("A2", [{ facet: 0, quote: "dashboards on PostgreSQL" }])] }),
  ];
  it("responsibility-only posting is assessable; removing the bullets lowers the qualification match with the same cached context", () => {
    const c = ctx(base);
    const full = report(resume(), c);
    expect(full.qualification.status).toBe("assessed");
    const cut = report(withoutSource(resume(), A1), c);
    expect(cut.qualification.score!).toBeLessThan(full.qualification.score!);
    expect(q(cut, "R1").status).toBe("not_demonstrated"); // in the record, not on the page: never "unsupported"
  });
  it("no minimum requirement count: one grounded requirement is assessable; none grounded is unavailable", () => {
    expect(report(resume(), ctx([base[0]])).qualification.status).toBe("assessed");
    const none = report(resume(), ctx([req({ id: "R9", text: "Quantum annealing hardware", terms: ["quantum annealing"] })]));
    expect(none.qualification).toMatchObject({ status: "unavailable", score: null });
    expect(none.qualification.reason).toContain(QUALIFICATION_UNAVAILABLE);
  });
  it("no context at all: qualification unavailable, file compatibility still reported separately", () => {
    const r = report(resume(), null);
    expect(r.qualification.status).toBe("unavailable");
    expect(r.fileCompatibility.categories).toEqual(["parsing", "structure"]);
  });
  it("file compatibility never changes with qualification evidence", () => {
    const c = ctx(base);
    expect(report(withoutSource(resume(), A1), c).fileCompatibility.score).toBe(report(resume(), c).fileCompatibility.score);
  });
  it("background text is never scored", () => {
    const c = ctx([...base, req({ id: "R3", text: "fast-growing fintech with a mission to make credit honest", category: "background", kind: "background", terms: ["fintech"] })]);
    const r = report(resume(), c);
    expect(r.qualification.scored).toBe(2);
    expect(r.genuineGaps.map((g) => g.id)).not.toContain("R3");
  });
});

describe("Compound requirements and rewrite losses (contextual matcher audit)", () => {
  const compound = req({
    id: "R5", text: "Run a C++ service processing Python ETL data in production", category: "core_responsibility", terms: ["C++", "Python", "ETL"], facets: ["C++ service", "Python ETL data"],
    matches: [m("A4", [{ facet: 0, quote: "C++ service" }]), m("A1", [{ facet: 1, quote: "Python ETL jobs" }])],
  });
  it("parts shown only by unrelated work never complete the requirement (status partial, flagged; each part keeps its own credit)", () => {
    const r = report(resume(), ctx([compound]));
    const x = q(r, "R5");
    expect(x.status).toBe("partially_satisfied");
    expect(x.coverage).toMatchObject({ separateContexts: true });
    expect(x.assessment).toBe("partial");
    expect(x.units!.filter((u) => !u.constraint).every((u) => u.credit === 1)).toBe(true); // no blanket 0.4 cap
    expect(r.findings.some((f) => f.title === "Compound requirement shown only in separate contexts")).toBe(true);
  });
  it("a part that disappears in the rewrite is not credited and is reported as lost", () => {
    const r = report(rewrite(resume(), A1, "Improved report generation speed for the finance team"), ctx([compound]));
    const x = q(r, "R5");
    expect(x.coverage!.lostInRewrite).toContain("Python ETL data");
    expect(x.coverage!.shown).not.toContain("Python ETL data");
  });
  it("atomic requirement: the term rewritten away is not credited", () => {
    const atomic = req({ id: "R1", text: "Maintain Python ETL pipelines", terms: ["Python", "ETL"], matches: [m("A1", [{ facet: 0, quote: "rewriting Python ETL jobs" }])] });
    const r = report(rewrite(resume(), A1, "Improved report generation speed for the finance team"), ctx([atomic]));
    expect(q(r, "R1").status).not.toBe("satisfied");
    expect(q(r, "R1").coverage?.lostInRewrite).toEqual(["Maintain Python ETL pipelines"]);
  });
  it("alternatives are one requirement satisfied by any one member, never several gaps", () => {
    const alt = req({ id: "R6", text: "One of Databricks, Snowflake or BigQuery", category: "preferred_qualification", alternatives: [["Databricks", "Snowflake", "BigQuery"]] });
    const r = report(resume(), ctx([alt]));
    expect(r.contextual.requirements).toHaveLength(1);
    expect(r.genuineGaps.map((g) => g.id)).toEqual(["R6"]);
  });
});

describe("T1 combined critique schema", () => {
  it("includes the ATS block first only when no context is cached", () => {
    const withAts = critiqueSchema(true, atsContextSchemaV2) as unknown as { shape: Record<string, unknown> };
    expect(Object.keys(withAts.shape)[0]).toBe("ats");
    expect(critiqueSchema(false, atsContextSchemaV2)).toBe(reviewOutputSchemaV3);
    expect(critiqueSystem("ATS-SYSTEM", true)).toContain("ATS-SYSTEM");
    expect(critiqueSystem("ATS-SYSTEM", false)).not.toContain("ATS-SYSTEM");
  });
});

const rec = (o: Partial<Recommendation>): Recommendation => ({
  id: "rec-00000000000000", documentId: "d", documentVersion: 1, jobHash: "j", engines: ["hiring"], title: "t", issueType: "weak_bullet", priority: "medium", explanation: "e", section: "Experience",
  operations: [{ op: "remove_bullet", bulletId: "b1" } as unknown as Recommendation["operations"][number]], preview: [{ label: "x", before: ["a"], after: [] }], action: null, evidence: [], improves: [], tradeoffs: null,
  spaceImpactLines: -1, confirmations: [], guardIssues: [], autoApplicable: true, dependsOn: [], conflictsWith: [], ...o,
});

describe("T2 recommendation classes and evidence status (code-derived)", () => {
  const c = resume();
  it("omitted evidence only when the cited unit is in the record but not on the page", () => {
    const add = [{ op: "add_bullet", experienceId: "e1", afterBulletId: null, text: "x", sourceIds: [A1] } as unknown as Recommendation["operations"][number]];
    expect(classifyRecommendation(rec({ issueType: "underrepresented_achievement", operations: add, evidence: [{ id: A1, text: "" }] }), withoutSource(c, A1))).toMatchObject({ class: "missing_evidence", evidenceStatus: "in_record_not_on_page" });
    expect(classifyRecommendation(rec({ issueType: "underrepresented_achievement", operations: add, evidence: [{ id: A1, text: "" }] }), c)).toMatchObject({ class: "writing", evidenceStatus: "on_page" });
    expect(classifyRecommendation(rec({ issueType: "underrepresented_achievement" }), c)).toMatchObject({ class: "needs_clarification", evidenceStatus: "none" });
  });
  it("skill gaps carry no edits and are never applicable", () => {
    const r = classifyRecommendation(rec({ issueType: "skill_gap" }), c);
    expect(r).toMatchObject({ class: "skill_gap", operations: [], autoApplicable: false, preview: [] });
  });
  it("needs clarification when there is nothing to apply but something to confirm", () => {
    expect(classifyRecommendation(rec({ operations: [], confirmations: ["Was this production?"] }), c).class).toBe("needs_clarification");
  });
  it("evidenceStatusOf: none without citations", () => { expect(evidenceStatusOf([], c)).toBe("none"); });
  it("UI labels mirror the server labels", () => {
    expect(UI_CLASS_LABEL).toEqual(CLASS_LABEL);
    expect(Object.keys(UI_CLASS_LABEL).sort()).toEqual([...RECOMMENDATION_CLASSES].sort());
    expect(UI_UNAVAILABLE).toBe(QUALIFICATION_UNAVAILABLE);
  });
});

describe("T4 cache identity", () => {
  const i: CacheInputs = { userId: "u", kind: "review", documentHash: "d", jobHash: "j", evidenceHash: "e", template: "classic", pageTarget: 1, model: { provider: "codex", model: "m", effort: "medium" }, atsContextKey: "k" };
  it("changes with the engine and the critique mode, and only with them", () => {
    const v2 = cacheKey({ ...i, engine: "v2" });
    expect(cacheKey({ ...i, engine: "v2", critique: "combined" })).toBe(v2); // v2 ignores the critique mode: old keys stay valid
    const sep = cacheKey({ ...i, engine: "v3", critique: "separate" });
    expect(sep).not.toBe(v2);
    expect(cacheKey({ ...i, engine: "v3", critique: "combined" })).not.toBe(sep);
    expect(cacheKey({ ...i, engine: "v3", critique: "separate" })).toBe(sep);
    expect(cacheKey({ ...i, engine: "v3", critique: "separate", documentHash: "d2" })).not.toBe(sep);
    expect(cacheKey({ ...i, engine: "v3", critique: "separate", evidenceHash: "e2" })).not.toBe(sep);
    expect(cacheKey({ ...i, engine: "v3", critique: "separate", jobHash: "j2" })).not.toBe(sep);
  });
});

describe("T7 overall-v2, blocking and verdict", () => {
  const assessed = { status: "assessed" as const, score: 80, reason: null };
  it("40% qualification + 60% hiring manager", () => {
    expect(overallScoreV2(assessed, { score: 70, state: "current" }, [])).toMatchObject({ score: 74, status: "complete", badge: null });
  });
  it("withheld when qualification is unavailable (file compatibility never substitutes)", () => {
    const o = overallScoreV2({ status: "unavailable", score: null, reason: "x" }, { score: 90, state: "current" }, []);
    expect(o).toMatchObject({ score: null, status: "incomplete" });
    expect(o.reason).toContain("qualification alignment could not be assessed");
  });
  it("blocking conditions badge the donut and force not_ready without changing the number", () => {
    const b = blockingConditions({ factBlocking: 1, eligibility: [{ text: "Canadian citizenship", confirmedUnmet: { label: "Profile", quote: "US citizen" } }], parsingFailure: true });
    expect(b.map((x) => x.id)).toEqual(expect.arrayContaining(["facts", "parsing"]));
    expect(b.length).toBe(3);
    const o = overallScoreV2(assessed, { score: 70, state: "current" }, b);
    expect(o.score).toBe(74);
    expect(o.badge).toBe("3 blocking issues");
    const v = forceVerdict({ status: "ready", reviewerStatus: "ready", forcedBy: [] }, b);
    expect(v.status).toBe("not_ready");
    expect(forceVerdict(v, []).status).toBe("ready");
  });
});

describe("S5 hiring-review-v3 rubric and reviewer independence", () => {
  it("weights sum to 100 over 12 distinct categories", () => {
    expect(HIRING_CATEGORIES_V3).toHaveLength(12);
    expect(Object.values(HIRING_RUBRIC_V3.weights).reduce((a, b) => a + b, 0)).toBe(100);
  });
  it("the reviewer is told nothing about how the document was generated, and judges the page before the evidence", () => {
    for (const leak of ["Direct V2", "direct generation", "strategy.lead", "spacePlan", "M15", "composition"]) expect(REVIEW_SYSTEM_V3).not.toContain(leak);
    expect(REVIEW_SYSTEM_V3).toMatch(/do not know how it was produced/);
  });
});
