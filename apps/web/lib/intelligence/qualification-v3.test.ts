/**
 * qualification-v3 (M17 closure): credit semantics, document vs record coverage, unknown-evidence reporting, rescoring of
 * older reviews, cache independence and the stable ATS evaluation time. Synthetic fixtures over the shared sample
 * evidence (held out from the benchmark résumés); nothing here is calibrated to any benchmark document.
 */
import { describe, expect, it } from "vitest";
import { contentHash, type ResumeContent } from "../studio/content";
import { baseResume } from "../studio/master";
import { sampleEvidence } from "../studio/test-fixtures";
import { atsEvaluationTime, atsReportV3, contextKey, interpretationKey, validateContextV2, type AtsContext, type AtsContextOutputV2, type ContextualReportV2 } from "./ats-context";
import { cacheKey, reviewVersions, type CacheInputs } from "./cache";
import { PROMPT_VERSIONS_V3, QUALIFICATION_RUBRIC, QUALIFICATION_RUBRIC_V2_1, QUALIFICATION_RUBRIC_V3, QUALIFICATION_RUBRICS } from "./config";
import { classify, coverageOf, NEXT_ACTION, recordDocument } from "./coverage";
import { rescoredUnderCurrentRubric } from "./service";

const ev = sampleEvidence();
const A1 = "a1000000-0000-0000-0000-000000000001", A2 = "a1000000-0000-0000-0000-000000000002", A4 = "a1000000-0000-0000-0000-000000000004", A5 = "a1000000-0000-0000-0000-000000000005";
const toId = new Map([["A1", A1], ["A2", A2], ["A4", A4], ["A5", A5]]);
const POSTING = `Platform Developer
Required: Python ETL pipelines. PostgreSQL dashboards. Python ETL at scale. Kubernetes operations. C++ services. Go tooling.
Nice to have: embedded firmware. Mentoring. Proficiency in a programming language. PostgreSQL experience.
Also required: ${Array.from({ length: 9 }, (_, i) => `Quuxtech${i} administration`).join(". ")}.`;
type R = AtsContextOutputV2["requirements"][number];
const req = (o: Partial<R> & { id: string; text: string }): R => ({
  category: "mandatory_qualification", kind: "technology", terms: [], alternatives: [], facets: [], years: null, known: true, matches: [], gap: null, uncertainty: null, action: null, unmet: null, ...o,
});
const m = (evidence: string, support: { facet: number; quote: string }[] = [], level: R["matches"][number]["level"] = "direct") => ({ evidence, level, explanation: "x", confidence: 0.9, support });
function ctx(requirements: R[], evidence = ev): AtsContext {
  const v = validateContextV2({ roleSummary: "Platform developer", requirements }, { posting: POSTING, toId, evidence });
  const ik = interpretationKey({ userId: evidence.userId, jobHash: "j", model: { provider: "codex", model: "m", effort: "medium" }, ats: "v2" });
  return { version: PROMPT_VERSIONS_V3.atsContext, interpretationKey: ik, key: contextKey(ik, evidence.hash), model: { provider: "codex", model: "m", effort: "medium", label: "m" }, ...v, reusedInterpretation: false, createdAt: "2026-12-09T00:00:00Z" };
}
const job = { description: POSTING, qualifications: [], company: "Example", postingUrl: "", hash: "j" };
const page = (): ResumeContent => baseResume(ev, []);
const run = (c: ResumeContent, reqs: R[], rubric = QUALIFICATION_RUBRIC, evidence = ev) =>
  atsReportV3({ content: c, documentHash: contentHash(c), job, evidence, file: null }, ctx(reqs, evidence), rubric) as ContextualReportV2;
const unit0 = (r: ContextualReportV2) => r.qualification.decomposition![0];
const withoutSource = (c: ResumeContent, id: string): ResumeContent => ({ ...c, entries: c.entries.map((e) => ({ ...e, bullets: e.bullets.filter((b) => !b.sourceIds.includes(id)) })) });
const rewrite = (c: ResumeContent, id: string, text: string): ResumeContent => ({ ...c, entries: c.entries.map((e) => ({ ...e, bullets: e.bullets.map((b) => (b.sourceIds.includes(id) ? { ...b, text } : b)) })) });
const addSkill = (c: ResumeContent, item: string): ResumeContent => ({ ...c, skills: [...c.skills, { group: "Tools", items: [item] }] });
const pyEtl = m("A1", [{ facet: 0, quote: "rewriting Python ETL jobs" }]);
const REQS: R[] = [
  req({ id: "R1", text: "Python ETL pipelines", terms: ["Python", "ETL"], matches: [pyEtl] }),
  req({ id: "R2", text: "PostgreSQL dashboards", terms: ["PostgreSQL"], matches: [m("A2", [{ facet: 0, quote: "dashboards on PostgreSQL" }])] }),
  req({ id: "R3", text: "Kubernetes operations", terms: ["Kubernetes"] }), // nothing anywhere: unknown
];

describe("qualification-v3 rubric", () => {
  it("is the current rubric, provisional, and v2.1 stays available for historical reports", () => {
    expect(QUALIFICATION_RUBRIC.id).toBe("qualification-v3.1"); // v3 + the deterministic semantic backstop (same weights and credits)
    expect(QUALIFICATION_RUBRICS["qualification-v3"]).toBe(QUALIFICATION_RUBRIC_V3);
    expect(QUALIFICATION_RUBRICS["qualification-v2.1"]).toBe(QUALIFICATION_RUBRIC_V2_1);
    const r = run(page(), REQS);
    expect(r.qualification).toMatchObject({ rubric: "qualification-v3.1", calibration: "provisional" });
    expect(r.note).toContain("provisional");
    expect(run(page(), REQS, QUALIFICATION_RUBRIC_V2_1).qualification.calibration).toBeUndefined();
  });
  it("demonstrated evidence earns full credit whether or not it uses the posting's exact wording", () => {
    const direct = unit0(run(page(), [req({ id: "R1", text: "Python ETL pipelines", terms: ["Python"], matches: [m("A1")] })]));
    const ctxl = unit0(run(page(), [req({ id: "R1", text: "Python ETL pipelines", terms: ["Python"], matches: [m("A1", [], "contextual")] })]));
    expect(direct.credit).toBe(1);
    expect(ctxl.credit).toBe(1);
    expect(unit0(run(page(), [req({ id: "R1", text: "Python ETL pipelines", terms: ["Python"], matches: [m("A1", [], "contextual")] })], QUALIFICATION_RUBRIC_V2_1)).credit).toBe(0.75);
  });
  it("transferable is bounded: half credit, never demonstrated", () => {
    const u = unit0(run(page(), [req({ id: "R1", text: "Embedded firmware", terms: ["firmware"], matches: [m("A4", [], "transferable")] })]));
    expect(u.credit).toBe(0.5);
    expect(u.credit).toBeLessThan(QUALIFICATION_RUBRIC_V3.credit.direct);
  });
  it("an unsupported keyword on the page earns nothing; a keyword the record names earns only the named-term credit", () => {
    const k = [req({ id: "R1", text: "Kubernetes operations", terms: ["Kubernetes"] })];
    expect(run(page(), k).qualification.score).toBe(0);
    expect(run(addSkill(page(), "Kubernetes"), k).qualification.score).toBe(0);
    const cpp = [req({ id: "R1", text: "C++ services", terms: ["C++"] })]; // C++ is a confirmed record skill, no described work cited
    expect(unit0(run(withoutSource(page(), A4), cpp))).toMatchObject({ level: "term", credit: QUALIFICATION_RUBRIC_V3.credit.term });
  });
  it("keyword repetition and irrelevant skills change nothing", () => {
    const base = run(page(), REQS).qualification.score;
    expect(run(rewrite(page(), A2, "Built Power BI dashboards on PostgreSQL data used by 3 teams Kubernetes Kubernetes Kubernetes"), REQS).qualification.score).toBe(base);
    expect(run(addSkill(page(), "COBOL"), REQS).qualification.score).toBe(base);
  });
  it("a context ('at scale') counts only where the record itself states it, never from page wording alone", () => {
    const reqs = [req({ id: "R1", text: "Python ETL at scale", terms: ["Python", "ETL"], matches: [pyEtl] })];
    const constraint = (r: ContextualReportV2) => r.qualification.decomposition!.find((u) => u.constraint)!;
    const pageOnly = rewrite(page(), A1, "Rewrote Python ETL jobs that process millions of rows");
    expect(constraint(run(pageOnly, reqs)).credit).toBe(0); // unsupported context: no credit
    const stated = { ...ev, experiences: ev.experiences.map((x) => ({ ...x, accomplishments: x.accomplishments.map((a) => (a.id === A1 ? { ...a, text: "Rewrote Python ETL jobs that process millions of rows" } : a)) })) } as typeof ev;
    expect(constraint(run(pageOnly, reqs, QUALIFICATION_RUBRIC, stated)).credit).toBe(QUALIFICATION_RUBRIC_V3.constraintCredit);
    // Demonstrated parts keep their credit either way.
    expect(run(pageOnly, reqs).qualification.decomposition!.filter((u) => !u.constraint).every((u) => u.credit === 1)).toBe(true);
  });
});

describe("document vs record coverage", () => {
  it("uses one scoring function: the record is never below the page, and the page is a subset", () => {
    const c = run(page(), REQS).qualification.coverage!;
    expect(c.rubric).toBe("qualification-v3.1");
    for (const u of c.units) expect(u.recordCredit).toBeGreaterThanOrEqual(u.documentCredit);
    expect(c.record!).toBeGreaterThanOrEqual(c.document!);
    expect(c.document).toBe(run(page(), REQS).qualification.score);
  });
  it("an omitted capability is a document gap (improve the résumé); the record score does not move", () => {
    const full = run(page(), REQS).qualification.coverage!;
    const omitted = run(withoutSource(page(), A2), REQS).qualification.coverage!;
    expect(omitted.document!).toBeLessThan(full.document!);
    expect(omitted.record).toBe(full.record);
    const u = omitted.units.find((x) => x.requirementId === "R2")!;
    expect(u.class).toBe("document_gap");
    expect(NEXT_ACTION[u.class]).toBe("improve_resume");
    expect(omitted.recoverable!).toBeGreaterThan(0);
  });
  it("no evidence anywhere is unknown (document the record), counted 0 and reported, never dropped from the denominator", () => {
    const c = run(page(), REQS).qualification.coverage!;
    const k = c.units.find((x) => x.requirementId === "R3")!;
    expect(k.class).toBe("unknown");
    expect(NEXT_ACTION.unknown).toBe("document_record");
    expect(c.unknownShare!).toBeGreaterThan(0);
    expect(c.documentOfAssessed!).toBeGreaterThan(c.document!); // labelled denominator excludes unknown weight
    expect(c.theoreticalRange![0]).toBe(c.document);
    expect(c.theoreticalRange![1]).toBeGreaterThan(c.document!);
  });
  it("one demonstrated qualification and nine unknown never looks like ten demonstrated", () => {
    const reqs = [req({ id: "R1", text: "Python ETL pipelines", terms: ["Python"], matches: [m("A1")] }), ...Array.from({ length: 9 }, (_, i) => req({ id: `U${i}`, text: `Quuxtech${i} administration`, terms: [`Quuxtech${i}`] }))];
    const one = run(page(), reqs).qualification;
    const all = run(page(), reqs.map((r) => ({ ...r, matches: [m("A1")] }))).qualification;
    expect(one.score!).toBeLessThan(20);
    expect(all.score).toBe(100);
    expect(one.coverage!.unknownShare!).toBeGreaterThan(0.8);
  });
  it("an empty résumé gets no qualification credit while record coverage is unchanged", () => {
    const empty: ResumeContent = { ...page(), entries: [], skills: [], summary: { text: "", sourceIds: [], origin: "master" } };
    const c = run(empty, REQS).qualification.coverage!;
    expect(c.document).toBe(0);
    expect(c.record).toBe(run(page(), REQS).qualification.coverage!.record);
  });
  it("unverified accomplishments never count as record evidence", () => {
    const doc = recordDocument(ev, page());
    expect(doc.entries.flatMap((e) => e.bullets).some((b) => b.sourceIds.includes(A5))).toBe(false);
  });
  it("classes follow the evidence levels", () => {
    expect(classify(1, 1, "direct", 1)).toBe("demonstrated");
    expect(classify(0, 1, "direct", 1)).toBe("document_gap");
    expect(classify(0, 0, null, 1)).toBe("unknown");
    expect(classify(0.5, 0.5, "transferable", 1)).toBe("transferable");
    expect(classify(0.25, 0.25, "term", 1)).toBe("claimed_only");
    expect(classify(0.75, 0.75, "direct", 1)).toBe("partial");
    expect(coverageOf([], []).document).toBeNull();
  });
  it("is deterministic for identical inputs", () => {
    expect(JSON.stringify(run(page(), REQS).qualification)).toBe(JSON.stringify(run(page(), REQS).qualification));
  });
});

describe("qualification-v3.1 deterministic backstop (2026-12-21 audit)", () => {
  // The interpretation left these units unmatched (matches: []); only described page bullets backed by the record count.
  const unit = (r: ContextualReportV2) => r.qualification.decomposition![0];
  it("credits a broader competency the page's described work demonstrates (Python → a programming language)", () => {
    const u = unit(run(page(), [req({ id: "R1", text: "Proficiency in a programming language", terms: ["programming language"] })]));
    expect(u).toMatchObject({ level: "contextual", credit: 1 });
    // v3 (no backstop) left it at 0: the audited interpretation miss.
    expect(unit(run(page(), [req({ id: "R1", text: "Proficiency in a programming language", terms: ["programming language"] })], QUALIFICATION_RUBRIC_V3)).credit).toBe(0);
  });
  it("credits an exact concept the interpretation missed, as contextual (never more)", () => {
    expect(unit(run(page(), [req({ id: "R1", text: "PostgreSQL experience", terms: ["PostgreSQL"] })]))).toMatchObject({ level: "contextual", credit: 1 });
  });
  it("never awards document credit for evidence absent from the page", () => {
    const u = unit(run(withoutSource(page(), A1), [req({ id: "R1", text: "Proficiency in a programming language", terms: ["programming language"] })]));
    // A4 (C++ service) is still on the page; without it too, nothing on the page shows a language.
    expect(u.level).toBe("contextual");
    const none = unit(run(withoutSource(withoutSource(page(), A1), A4), [req({ id: "R1", text: "Proficiency in a programming language", terms: ["programming language"] })]));
    expect(none.credit).toBe(0);
  });
  it("never credits a keyword the page adds to a bullet when the cited record text does not state it", () => {
    const stuffed = rewrite(page(), A1, "Cut report generation time by rewriting Python ETL jobs on Kubernetes");
    expect(unit(run(stuffed, [req({ id: "R1", text: "Kubernetes operations", terms: ["Kubernetes"] })])).credit).toBe(0);
  });
  it("never counts the skills list as described work (named only stays named only)", () => {
    const u = unit(run(addSkill(withoutSource(page(), A4), "C++"), [req({ id: "R1", text: "C++ services", terms: ["C++"] })]));
    expect(u.level).toBe("term");
    expect(u.credit).toBeLessThan(1);
  });
  it("keeps C and C++ distinct", () => {
    const onlyC = { ...ev, experiences: ev.experiences.map((x) => ({ ...x, accomplishments: x.accomplishments.map((a) => (a.id === A4 ? { ...a, text: "Streamed sensor data from a C service to a React dashboard" } : a)) })) } as typeof ev;
    const pg = rewrite(page(), A4, "Streamed sensor data from a C service to a React dashboard");
    const u = unit(run(pg, [req({ id: "R1", text: "C++ services", terms: ["C++"] })], QUALIFICATION_RUBRIC, onlyC));
    expect(u.level).not.toBe("contextual"); // a C bullet never demonstrates C++ (only the claimed skill name remains: "named only")
    expect(u.credit).toBeLessThanOrEqual(QUALIFICATION_RUBRIC.credit.term);
  });
});

describe("versioning and caching", () => {
  it("the qualification rubric is not part of the hiring-manager review key (a rubric change never forces a provider call)", () => {
    expect(reviewVersions("v3", "separate")).not.toContain(QUALIFICATION_RUBRIC.id);
    const i: CacheInputs = { userId: "u", kind: "review", documentHash: "d", jobHash: "j", evidenceHash: "e", template: "classic", pageTarget: 1, model: { provider: "codex", model: "m", effort: "medium" }, atsContextKey: "k", engine: "v3", critique: "separate" };
    expect(cacheKey(i)).toMatch(/^[0-9a-f]{32}$/);
    expect(cacheKey({ ...i, atsContextKey: "k2" })).not.toBe(cacheKey(i)); // the interpretation still binds it
  });
  it("a current review stored under an older rubric is rescored by code from the same interpretation, labelled", () => {
    const context = ctx(REQS);
    const c = page();
    const atsInput = { content: c, documentHash: contentHash(c), job, evidence: ev, file: null };
    const old = atsReportV3(atsInput, context, QUALIFICATION_RUBRIC_V2_1);
    const stored = { ats: old, atsContextKey: context.key } as unknown as Parameters<typeof rescoredUnderCurrentRubric>[0];
    const out = rescoredUnderCurrentRubric(stored, atsInput, context) as ContextualReportV2;
    expect(out.qualification.rubric).toBe("qualification-v3.1");
    expect(out.qualification.rescoredFrom).toEqual({ rubric: "qualification-v2.1", score: old.qualification.score });
    expect((stored.ats as ContextualReportV2).qualification.rubric).toBe("qualification-v2.1"); // stored object untouched
    // Another interpretation, or the current rubric already: unchanged.
    expect(rescoredUnderCurrentRubric({ ...stored, atsContextKey: "other" } as typeof stored, atsInput, context)).toBe(stored.ats);
    const cur = { ats: atsReportV3(atsInput, context), atsContextKey: context.key } as unknown as typeof stored;
    expect(rescoredUnderCurrentRubric(cur, atsInput, context)).toBe(cur.ats);
  });
  it("the ATS evaluation time is stable within a UTC month", () => {
    expect(atsEvaluationTime(new Date("2026-12-01T00:00:00Z")).toISOString()).toBe("2026-12-01T00:00:00.000Z");
    expect(atsEvaluationTime(new Date("2026-12-31T23:59:59Z")).toISOString()).toBe("2026-12-01T00:00:00.000Z");
    expect(atsEvaluationTime(new Date("2027-01-01T00:00:01Z")).toISOString()).toBe("2027-01-01T00:00:00.000Z");
  });
});
