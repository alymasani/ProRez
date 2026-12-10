/**
 * Qualification scoring invariants (current rubric unless a test pins qualification-v2.1). Synthetic fixtures over the shared sample evidence; nothing
 * here is calibrated to any benchmark résumé. Saved-response replays live in the critique harness (critique-compare).
 */
import { describe, expect, it } from "vitest";
import { contentHash, type ResumeContent } from "../studio/content";
import { baseResume } from "../studio/master";
import { sampleEvidence } from "../studio/test-fixtures";
import { atsReportV3, contextKey, degreeAlias, interpretationKey, validateContextV2, type AtsContext, type AtsContextOutputV2, type ContextualQualificationV2, type ContextualReportV2 } from "./ats-context";
import { PROMPT_VERSIONS_V3, QUALIFICATION_RUBRIC, QUALIFICATION_RUBRIC_V2_1 } from "./config";
import { aggregateQualification, sameCapability, type QualUnit } from "./qualification";
import { blockingConditions, qualificationRisks } from "./scoring";

const ev = sampleEvidence();
const A1 = "a1000000-0000-0000-0000-000000000001", A2 = "a1000000-0000-0000-0000-000000000002", A4 = "a1000000-0000-0000-0000-000000000004";
const toId = new Map([["A1", A1], ["A2", A2], ["A4", A4]]);
const POSTING = `Data Developer
Required: Python ETL pipelines and PostgreSQL dashboards. Currently enrolled in a Bachelor's program. Software engineering principles. Python ETL at scale. Postgres. C++ services.
Nice to have: one of Kotlin or Python. Backend experience and one of Python or Kotlin. Embedded firmware. Quantum annealing hardware. Seek feedback proactively.
About us: a fintech with a mission.`;
type R = AtsContextOutputV2["requirements"][number];
const req = (o: Partial<R> & { id: string; text: string }): R => ({
  category: "mandatory_qualification", kind: "technology", terms: [], alternatives: [], facets: [], years: null, known: true, matches: [], gap: null, uncertainty: null, action: null, unmet: null, ...o,
});
const m = (evidence: string, support: { facet: number; quote: string }[] = [], level: R["matches"][number]["level"] = "direct") => ({ evidence, level, explanation: "x", confidence: 0.9, support });
function ctx(requirements: R[]): AtsContext {
  const v = validateContextV2({ roleSummary: "Data developer", requirements }, { posting: POSTING, toId, evidence: ev });
  const ik = interpretationKey({ userId: ev.userId, jobHash: "j", model: { provider: "codex", model: "m", effort: "medium" }, ats: "v2" });
  return { version: PROMPT_VERSIONS_V3.atsContext, interpretationKey: ik, key: contextKey(ik, ev.hash), model: { provider: "codex", model: "m", effort: "medium", label: "m" }, ...v, reusedInterpretation: false, createdAt: "2026-12-09T00:00:00Z" };
}
const job = { description: POSTING, qualifications: [], company: "Example", postingUrl: "", hash: "j" };
const page = (): ResumeContent => baseResume(ev, []);
const score = (c: ResumeContent, reqs: R[]) => report(c, reqs).qualification.score;
const report = (c: ResumeContent, reqs: R[]) => atsReportV3({ content: c, documentHash: contentHash(c), job, evidence: ev, file: null }, ctx(reqs)) as ContextualReportV2;
const q = (r: ContextualReportV2, id: string) => (r.contextual.requirements as ContextualQualificationV2[]).find((x) => x.id === id)!;
const withoutSource = (c: ResumeContent, id: string): ResumeContent => ({ ...c, entries: c.entries.map((e) => ({ ...e, bullets: e.bullets.filter((b) => !b.sourceIds.includes(id)) })) });
const rewrite = (c: ResumeContent, id: string, text: string): ResumeContent => ({ ...c, entries: c.entries.map((e) => ({ ...e, bullets: e.bullets.map((b) => (b.sourceIds.includes(id) ? { ...b, text } : b)) })) });

const pyEtl = m("A1", [{ facet: 0, quote: "rewriting Python ETL jobs" }]);
const pgDash = m("A2", [{ facet: 0, quote: "dashboards on PostgreSQL" }]);

describe("formula (worked example)", () => {
  const unit = (group: QualUnit["group"], credit: number, label: string): QualUnit => ({ key: "", label, requirementId: label, requirement: label, category: "x", group, terms: [], level: credit ? "direct" : null, credit, shown: [], recordOnly: [], lost: [], entries: [], constraint: false, points: 0, note: null });
  it("score = 100 × Σ weight × credit / Σ weight; points per unit add up to the score", () => {
    // mandatory (weight 3): 1, 0.75, 0 · preferred (weight 1): 0.4 · skills: none (no fixed share for an empty or tiny group)
    // = 100 × (3·1 + 3·0.75 + 3·0 + 1·0.4) / (3 + 3 + 3 + 1) = 56.5 → 57
    const a = aggregateQualification([unit("mandatory", 1, "python"), unit("mandatory", 0.75, "sql"), unit("mandatory", 0, "kubernetes"), unit("preferred", 0.4, "mentoring")], QUALIFICATION_RUBRIC_V2_1);
    expect(a.groups.mandatory.score).toBe(58);
    expect(a.groups.preferred.score).toBe(40);
    expect(a.groups.skills.score).toBeNull();
    expect(a.score).toBe(57);
    expect(a.units.reduce((s, u) => s + u.points, 0)).toBeCloseTo(56.5, 1);
    expect(a.unknownShare).toBeCloseTo(0.3, 2); // "kubernetes": no evidence anywhere = unknown, counted 0, reported
    expect(QUALIFICATION_RUBRIC_V2_1.weights).toEqual({ mandatory: 3, skills: 2, preferred: 1, behaviour: 1 });
    expect(QUALIFICATION_RUBRIC.weights).toEqual(QUALIFICATION_RUBRIC_V2_1.weights); // v3 changed credits, not weights
  });
});

describe("scoring invariants", () => {
  it("equivalent groupings give equivalent scores (one compound, two requirements, or one requirement with two terms)", () => {
    const c = withoutSource(page(), A2); // PostgreSQL then only named (skills list): a partial case, not 100
    const compound = score(c, [req({ id: "R1", text: "Python ETL pipelines and PostgreSQL dashboards", terms: ["Python", "PostgreSQL"], facets: ["Python ETL pipelines", "PostgreSQL dashboards"], matches: [pyEtl, { ...pgDash, support: [{ facet: 1, quote: "dashboards on PostgreSQL" }] }] })]);
    const split = score(c, [req({ id: "R1", text: "Python ETL pipelines", terms: ["Python"], matches: [pyEtl] }), req({ id: "R2", text: "PostgreSQL dashboards", terms: ["PostgreSQL"], matches: [pgDash] })]);
    const terms = score(c, [req({ id: "R1", text: "Python ETL pipelines and PostgreSQL dashboards", terms: ["Python", "PostgreSQL"], matches: [m("A1"), m("A2")] })]);
    expect(compound).toBe(split);
    expect(terms).toBe(split);
    expect(split).toBeGreaterThan(0);
    expect(split).toBeLessThan(100);
  });
  it("alternative technologies are one unit, never several", () => {
    const r = report(page(), [req({ id: "R1", text: "one of Kotlin or Python", category: "preferred_qualification", terms: ["Kotlin", "Python"], alternatives: [["Kotlin", "Python"]], matches: [m("A1")] })]);
    expect(r.qualification.decomposition!.filter((u) => u.requirementId === "R1")).toHaveLength(1);
    expect(q(r, "R1").status).toBe("satisfied");
  });
  it("duplicate requirements do not increase their influence", () => {
    const one = [req({ id: "R1", text: "Python", terms: ["Python"], matches: [m("A1")] }), req({ id: "R2", text: "C++ services", terms: ["C++"] })];
    const dup = [...one, req({ id: "R3", text: "Strong Python", terms: ["Python"], matches: [m("A1")] })];
    expect(score(page(), dup)).toBe(score(page(), one));
    expect(report(page(), dup).qualification.decomposition!.find((u) => u.requirementId === "R3")).toMatchObject({ points: 0, duplicateOf: expect.stringContaining("R1") });
  });
  it("a technical synonym keeps semantic coverage (Postgres ↔ PostgreSQL)", () => {
    const r = report(withoutSource(page(), A2), [req({ id: "R1", text: "Postgres", terms: ["Postgres"] })]);
    expect(r.qualification.decomposition![0]).toMatchObject({ level: "term", credit: QUALIFICATION_RUBRIC.credit.term }); // named in the skills list as "PostgreSQL"
  });
  it("removing a genuinely demonstrated capability lowers coverage", () => {
    const reqs = [req({ id: "R1", text: "Python ETL pipelines", terms: ["Python", "ETL"], matches: [pyEtl] })];
    expect(score(rewrite(page(), A1, "Improved report generation speed"), reqs)!).toBeLessThan(score(page(), reqs)!);
  });
  it("a missing contextual constraint prevents full satisfaction but does not erase demonstrated parts", () => {
    const r = report(page(), [req({ id: "R1", text: "Python ETL at scale", terms: ["Python", "ETL"], matches: [pyEtl] })]);
    const x = q(r, "R1");
    expect(x.status).toBe("partially_satisfied");
    expect(x.units!.find((u) => u.constraint)).toMatchObject({ credit: 0 });
    expect(x.units!.filter((u) => !u.constraint).every((u) => u.credit === 1)).toBe(true);
  });
  it("irrelevant employer background never changes the score", () => {
    const base = [req({ id: "R1", text: "Python", terms: ["Python"], matches: [m("A1")] })];
    expect(score(page(), [...base, req({ id: "R9", text: "a fintech with a mission", category: "background", kind: "background", terms: ["fintech"] })])).toBe(score(page(), base));
  });
  it("missing behavioural evidence never creates an eligibility failure or a blocker", () => {
    const r = report(page(), [req({ id: "B1", text: "Seek feedback proactively", category: "professional_behaviour", kind: "soft_skill" })]);
    expect(q(r, "B1").assessment).toBe("unknown");
    expect(blockingConditions({ factBlocking: 0, eligibility: (r.contextual.requirements as ContextualQualificationV2[]).filter((x) => x.category === "eligibility"), parsingFailure: false })).toEqual([]);
  });
  it("keyword repetition does not inflate proficiency; a name alone is not a demonstration", () => {
    const reqs = [req({ id: "R1", text: "C++ services", terms: ["C++"] })]; // C++ is in the skills list, no validated match
    const once = report(withoutSource(page(), A4), reqs);
    const many = report(rewrite(withoutSource(page(), A4), A1, "Python ETL jobs, C++ C++ C++"), reqs);
    expect(many.qualification.score).toBe(once.qualification.score);
    expect(q(once, "R1")).toMatchObject({ status: "unsupported" });
    expect(once.qualification.decomposition![0].level).toBe("term");
    const twoMatches = report(page(), [req({ id: "R1", text: "Python", terms: ["Python"], matches: [m("A1"), m("A1")] })]);
    expect(twoMatches.qualification.decomposition![0].credit).toBe(1);
  });
  it("strong transferable evidence is recognised without becoming a direct qualification", () => {
    const r = report(page(), [req({ id: "R1", text: "Embedded firmware", terms: ["firmware"], matches: [m("A4", [], "transferable")] })]);
    expect(q(r, "R1")).toMatchObject({ assessment: "transferable" });
    expect(q(r, "R1").status).not.toBe("satisfied");
    expect(r.qualification.decomposition![0].credit).toBe(QUALIFICATION_RUBRIC.credit.transferable);
  });
  it("unknown is reported, never silently dropped", () => {
    const r = report(page(), [req({ id: "R1", text: "Python", terms: ["Python"], matches: [m("A1")] }), req({ id: "R2", text: "Quantum annealing hardware", terms: ["quantum annealing"] })]);
    expect(r.qualification.decomposition!.map((u) => u.requirementId)).toContain("R2");
    expect(r.qualification.unknownShare).toBeGreaterThan(0);
  });
});

describe("document coverage (Stage 1b defect)", () => {
  it("an alternative member shown in the citing text retains the part (no whole-phrase match needed)", () => {
    const r6 = req({ id: "R6", text: "Backend experience and one of Python or Kotlin", terms: ["Python", "Kotlin"], alternatives: [["Python", "Kotlin"]], facets: ["backend experience", "experience using Python or Kotlin"],
      matches: [m("A1", [{ facet: 1, quote: "rewriting Python ETL jobs" }])] });
    const x = q(report(rewrite(page(), A1, "Sped up reporting 8x by moving jobs to Python"), [r6]), "R6");
    expect(x.coverage!.lostInRewrite).not.toContain("experience using Python or Kotlin");
    expect(x.coverage!.shown).toContain("experience using Python or Kotlin");
  });
  it("an abstract part is linked to the technology its quote names (MySQL-style), so a visible technology is never 'absent'", () => {
    const r7 = req({ id: "R7", text: "Technologies like PostgreSQL, Kubernetes", category: "preferred_qualification", terms: ["PostgreSQL", "Kubernetes"], alternatives: [["PostgreSQL", "Kubernetes"]], facets: ["distributed systems", "familiarity with an example technology"],
      matches: [m("A2", [{ facet: 1, quote: "dashboards on PostgreSQL data" }])] });
    const x = q(report(rewrite(page(), A2, "Built Power BI reports for 3 teams from PostgreSQL"), [r7]), "R7");
    expect(x.coverage!.shown).toContain("familiarity with an example technology");
    expect(x.coverage!.lostInRewrite).toEqual([]);
  });
  it("a paraphrased bullet keeps the evidence when most of the quote's content survives", () => {
    const r = req({ id: "R8", text: "Problem to multi-component solution", kind: "responsibility", facets: ["solution across multiple components", "tested code"],
      matches: [m("A4", [{ facet: 0, quote: "Streamed sensor data from a C++ service to a React dashboard" }])] });
    const x = q(report(rewrite(page(), A4, "Streamed sensor data from a C++ service into a React dashboard for operators"), [r]), "R8");
    expect(x.coverage!.shown).toContain("solution across multiple components");
  });
});

describe("aggregation defects found in the Stage 1b replay", () => {
  const u = (o: Partial<QualUnit> & { label: string; requirementId: string }): QualUnit => ({ key: "", requirement: o.requirementId, category: "mandatory_qualification", group: "mandatory", terms: [], level: "direct", credit: 1, shown: [], recordOnly: [], lost: [], entries: [], constraint: false, points: 0, note: null, ...o });
  it("parts of one requirement never merge, even with the same terms", () => {
    const a = aggregateQualification([u({ requirementId: "R6", label: "designing and developing backend systems", terms: [["Python", "Kotlin"]], credit: 0.75, level: "contextual" }), u({ requirementId: "R6", label: "experience using Python or Kotlin", terms: [["Python", "Kotlin"]] })]);
    expect(a.units.every((x) => x.duplicateOf === null)).toBe(true);
    expect(a.score).toBe(88); // (0.75 + 1) / 2
  });
  it("a constrained unit ('at scale') is not a duplicate of the unconstrained one", () => {
    const a = aggregateQualification([u({ requirementId: "R1", label: "backend systems", terms: [["backend"]] }), u({ requirementId: "R2", label: "backend systems at scale", terms: [["backend"]], credit: 0, level: null })]);
    expect(a.units.every((x) => x.duplicateOf === null)).toBe(true);
    expect(a.score).toBe(50);
  });
  it("a duplicate across requirements counts once at the best credit", () => {
    const a = aggregateQualification([u({ requirementId: "R1", label: "Python", terms: [["Python"]], credit: 0.35, level: "term" }), u({ requirementId: "R2", label: "Python", terms: [["Python"]] })]);
    expect(a.score).toBe(100);
    expect(a.units.find((x) => x.requirementId === "R2")!.duplicateOf).toContain("R1");
  });
});
describe("redundant facet wording", () => {
  it("two facets of one requirement with redundant wording count once", () => {
    const u = (label: string, credit: number): QualUnit => ({ key: "", label, requirementId: "R4", requirement: "R4", category: "mandatory_qualification", group: "mandatory", terms: [], level: credit ? "direct" : null, credit, shown: [], recordOnly: [], lost: [], entries: [], constraint: false, points: 0, note: null });
    const a = aggregateQualification([u("building blocks of distributed systems", 0), u("distributed systems", 0), u("clear code", 1)]);
    expect(a.groups.mandatory.units).toBe(2);
    expect(a.score).toBe(50);
  });
});
describe("keyword discoverability (diagnostic only)", () => {
  it("counts searchable technologies once per alternative group and ignores duty and behaviour phrasing", () => {
    const r = report(page(), [
      req({ id: "R1", text: "one of Kotlin or Python", terms: ["Kotlin", "Python"], alternatives: [["Kotlin", "Python"]], matches: [m("A1")] }),
      req({ id: "R2", text: "C++ services", category: "core_responsibility", kind: "responsibility", terms: ["C++", "business scenario", "on-call"] }),
      req({ id: "B1", text: "Seek feedback proactively", category: "professional_behaviour", kind: "soft_skill", terms: ["proactively seeking feedback"] }),
    ]);
    const d = r.qualification.discoverability!;
    expect([...d.found, ...d.missing].sort()).toEqual(["C++", "Kotlin / Python"]);
    expect(r.qualification.categories).not.toContain("terminology");
  });
});

describe("qualification-v2.1 corrections (cross-role acceptance)", () => {
  const unit = (o: Partial<QualUnit> & { label: string; requirementId: string }): QualUnit => ({ key: "", requirement: o.requirementId, category: "mandatory_qualification", group: "mandatory", terms: [], level: "direct", credit: 1, shown: [], recordOnly: [], lost: [], entries: [], constraint: false, points: 0, note: null, ...o });
  it("C1: a single preferred tool requirement never dominates (no fixed group share)", () => {
    const mand = Array.from({ length: 10 }, (_, i) => unit({ requirementId: `M${i}`, label: `capability ${"abcdefghij"[i]}`, terms: [[`tech${i}`]] }));
    const a = aggregateQualification([...mand, unit({ requirementId: "T1", label: "Visual Studio or RTC", group: "skills", terms: [["Visual Studio", "RTC"]], credit: 0, level: null })]);
    expect(a.score).toBe(94); // 30 / 32; under qualification-v2 the lone tool took 33 % of the headline (score 75)
    expect(a.groups.skills.weightShare).toBeCloseTo(2 / 32, 2);
  });
  it("C1: decomposition adds no importance: four Scrum ceremonies weigh what one Scrum requirement weighs", () => {
    const one = aggregateQualification([unit({ requirementId: "A", label: "core duty", terms: [["Python"]] }), unit({ requirementId: "S", label: "participate in Scrum events", group: "preferred", credit: 0, level: null })]);
    const four = aggregateQualification([unit({ requirementId: "A", label: "core duty", terms: [["Python"]] }),
      ...["Sprint Planning", "Daily Scrum", "Sprint Review", "Sprint Retrospective"].map((l) => unit({ requirementId: "S", label: l, group: "preferred", credit: 0, level: null }))]);
    expect(four.score).toBe(one.score);
    expect(four.unknownShare).toBe(one.unknownShare);
  });
  it("C2: design, development, integration, testing and debugging never merge, however similar the wording", () => {
    const acts = ["design", "development", "integration", "testing", "debugging"].map((x, i) => unit({ requirementId: "R1", label: `embedded and ARM-based software ${x}`, credit: i ? 0 : 1, level: i ? null : "contextual" }));
    const a = aggregateQualification(acts);
    expect(a.units.every((u) => u.duplicateOf === null)).toBe(true);
    expect(a.score).toBe(20);
    expect(sameCapability(unit({ requirementId: "R1", label: "system-level testing" }), unit({ requirementId: "R2", label: "system-level integration" }))).toBe(false);
    expect(sameCapability(unit({ requirementId: "R4", label: "document design" }), unit({ requirementId: "R12", label: "derive them from design documents" }))).toBe(false);
    expect(sameCapability(unit({ requirementId: "R1", label: "hardware-based systems", terms: [["hardware-based systems", "embedded Linux"]] }), unit({ requirementId: "R2", label: "embedded software design", terms: [["embedded systems"]] }))).toBe(false);
  });
  it("C2: genuine duplicates still count once: same canonical technology (Postgres ≡ PostgreSQL), redundant wording", () => {
    expect(sameCapability(unit({ requirementId: "R1", label: "Postgres", terms: [["Postgres"]] }), unit({ requirementId: "R2", label: "PostgreSQL", terms: [["PostgreSQL"]] }))).toBe(true);
    expect(sameCapability(unit({ requirementId: "R4", label: "distributed systems" }), unit({ requirementId: "R4", label: "building blocks of distributed systems" }))).toBe(true);
    expect(sameCapability(unit({ requirementId: "R1", label: "Python", terms: [["Python"]] }), unit({ requirementId: "R2", label: "Python or Kotlin", terms: [["Python", "Kotlin"]] }))).toBe(false); // an alternative is not the same requirement
    const a = aggregateQualification([unit({ requirementId: "R1", label: "Python", terms: [["Python"]] }), unit({ requirementId: "R2", label: "Python", terms: [["Python"]] }), unit({ requirementId: "R3", label: "SQL", terms: [["SQL"]], credit: 0, level: null })]);
    expect(a.score).toBe(50);
  });
  it("C3: a compound qualification reports demonstrated and missing parts separately (Python shown, SQL only named)", () => {
    const reqs = [
      req({ id: "R3", text: "Python ETL pipelines and PostgreSQL dashboards", terms: ["Python", "PostgreSQL"] }), // the model linked no evidence here
      req({ id: "R5", text: "Python and C++ services", terms: ["Python", "C++"], matches: [pyEtl] }),
    ];
    const r = report(withoutSource(page(), A2), reqs);
    const x = q(r, "R3");
    expect(x.status).toBe("partially_satisfied");
    expect(x.parts!.shown).toContain("Python");
    expect(x.parts!.missing.join(" ")).toMatch(/PostgreSQL \(named, no described work\)/);
    const risk = qualificationRisks([x]).find((k) => k.id === "R3")!;
    expect(risk.label).toMatch(/shown: Python; not established on this page: PostgreSQL \(named, no described work\)/);
    expect(risk.label).not.toMatch(/does not show it$/);
  });
  it("C4: a shared role or project never satisfies a context constraint; the same accomplishment or contribution does", () => {
    const reqs = [req({ id: "R1", text: "Python ETL at scale", terms: ["Python", "ETL"], matches: [pyEtl] })];
    // qualification-v2.1 rules (page wording may state the context); v3 also requires the record to state it (qualification-v3.test.ts).
    const ctxUnit = (c: ResumeContent, evidence = ev) => (atsReportV3({ content: c, documentHash: contentHash(c), job, evidence, file: null }, ctx(reqs), QUALIFICATION_RUBRIC_V2_1) as ContextualReportV2).contextual.requirements.map((x) => x as ContextualQualificationV2).find((x) => x.id === "R1")!.units!.find((u) => u.constraint)!;
    // Scale shown by ANOTHER accomplishment of the same role: not connected.
    const sameRole = rewrite(page(), A2, "Built Power BI dashboards on millions of rows of PostgreSQL data");
    expect(ctxUnit(sameRole).credit).toBe(0);
    // Same bullet shows both.
    expect(ctxUnit(rewrite(page(), A1, "Rewrote Python ETL jobs that process millions of rows")).credit).toBe(QUALIFICATION_RUBRIC_V2_1.constraintCredit);
    // Two record units of one structured contribution: explicitly related.
    const linked = { ...ev, experiences: ev.experiences.map((x) => ({ ...x, accomplishments: x.accomplishments.map((a) => (a.id === A1 || a.id === A2 ? { ...a, structured: { contributionId: "c-etl" } } : a)) })) } as typeof ev;
    expect(ctxUnit(sameRole, linked).credit).toBe(QUALIFICATION_RUBRIC_V2_1.constraintCredit);
  });
});

describe("degree terminology and keyword discoverability", () => {
  it("BSc / B.Eng. show a Bachelor's program and MSc a Master's, never across levels or from look-alike words", () => {
    expect(degreeAlias("BSc Software Engineering, Minor in Mechatronics", "Bachelor's degree")).toBe(true);
    expect(degreeAlias("B.Eng. Electrical", "Bachelor's")).toBe(true);
    expect(degreeAlias("MSc Data Science", "Master's")).toBe(true);
    expect(degreeAlias("BSc Software Engineering", "Master's")).toBe(false);
    expect(degreeAlias("Built a BSD socket server", "Bachelor's degree")).toBe(false);
  });
  it("enrolment and process wording is never a search keyword", () => {
    const r = report(page(), [
      req({ id: "R1", text: "one of Kotlin or Python", terms: ["Kotlin", "Python"], alternatives: [["Kotlin", "Python"]], matches: [m("A1")] }),
      req({ id: "E1", text: "Currently enrolled in a Bachelor's program", kind: "education", terms: ["Currently enrolled", "Bachelor's program"] }),
      req({ id: "D1", text: "Software engineering principles", kind: "domain", terms: ["software engineering principles"] }),
    ]);
    expect([...r.qualification.discoverability!.found, ...r.qualification.discoverability!.missing]).toEqual(["Kotlin / Python"]);
  });
});
describe("risk wording", () => {
  it("single missing part gives its reason; all parts shown separately says so; never an empty list", () => {
    const base = { id: "R", text: "Req", category: "mandatory_qualification" };
    expect(qualificationRisks([{ ...base, assessment: "unknown", parts: { shown: [], missing: ["code reviews (no supporting evidence in your record; not proof you lack it)"] } }])[0].label).toBe("Req: no supporting evidence in your record; not proof you lack it");
    expect(qualificationRisks([{ ...base, assessment: "partial", parts: { shown: ["testing", "integration"], missing: [] } }])[0].label).toMatch(/each part is shown \(testing, integration\), but no single piece of work shows them together/);
    expect(qualificationRisks([{ ...base, assessment: "partial", parts: { shown: ["Python"], missing: ["SQL (named, no described work)"] } }])[0].label).toBe("Req: shown: Python; not established on this page: SQL (named, no described work)");
  });
});
