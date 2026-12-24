/**
 * resume-quality-v2: assessment, deterministic correction planning, the acceptance gate and pass termination.
 * Synthetic fixtures only (no model call): the "hiring manager" of a candidate is a scripted number, the deterministic ATS
 * of a review is scripted (as a stored review carries it), and every qualification score is the real qualification-v3
 * scorer over a fixed interpretation.
 */
import { beforeAll, describe, expect, it } from "vitest";
import { contentHash, type ResumeContent } from "../studio/content";
import { DEFAULT_TEMPLATE } from "../studio/format";
import { entryFromExperience, type Evidence } from "../studio/master";
import { sampleEvidence } from "../studio/test-fixtures";
import { atsReportV3, contextKey, interpretationKey, validateContextV2, type AtsContext, type AtsContextOutputV2, type ContextualReportV2 } from "./ats-context";
import { structureViolations } from "./bullet-structure";
import { PROMPT_VERSIONS_V3 } from "./config";
import type { Recommendation } from "./review";
import {
  acceptanceGate, assessQuality, DEFAULT_THRESHOLDS, planCorrections, planHelps, qualityGateFromEnv, reviewView, runQualityGate, structuredAts,
  type CandidateReview, type CorrectionPlan, type EvaluatedVersion, type QualityThresholds,
} from "./resume-quality";

const base = sampleEvidence();
const ID = {
  emp: "e1000000-0000-0000-0000-000000000001", p1: "e1000000-0000-0000-0000-000000000002", p2: "e1000000-0000-0000-0000-000000000009",
  a1: "a1000000-0000-0000-0000-000000000001", a2: "a1000000-0000-0000-0000-000000000002", a6: "a1000000-0000-0000-0000-000000000006",
  a4: "a1000000-0000-0000-0000-000000000004", a8: "a1000000-0000-0000-0000-000000000008", a9: "a1000000-0000-0000-0000-000000000009",
};
const acc = (id: string, text: string, position: number) => ({ id, text, verification: "verified" as const, note: "", archived: false, position });
function evidence(): Evidence {
  const [emp, p1, , edu] = base.experiences;
  return {
    ...base,
    hash: "quality-fixture",
    experiences: [
      { ...emp, technologies: ["Python", "PostgreSQL", "Kubernetes"], accomplishments: [
        acc(ID.a1, "Cut report generation time from 2 minutes to 15 seconds by rewriting Python ETL jobs", 0),
        acc(ID.a2, "Built Power BI dashboards on PostgreSQL data used by 3 teams", 1),
        acc(ID.a6, "Deployed the reporting services to Kubernetes and wrote the deployment runbook", 2),
      ] },
      { ...p1, accomplishments: [acc(ID.a4, "Streamed sensor data from a C++ service to a React dashboard", 0), acc(ID.a8, "Rendered live sensor charts in React from the C++ stream", 1)] },
      { ...p1, id: ID.p2, title: "Release Tooling CLI", technologies: ["Go"], description: "Personal project.", source: "manual", accomplishments: [acc(ID.a9, "Wrote a Go command-line tool that packages and tags service releases", 0), acc("a1000000-0000-0000-0000-000000000010", "Added Go unit tests for the release tagging rules", 1)] },
      edu,
    ],
    skills: [...base.skills, { skillId: "go", name: "Go", category: "Languages", verification: "user_confirmed" }, { skillId: "kubernetes", name: "Kubernetes", category: "Tools", verification: "user_confirmed" }],
  };
}
const ev = evidence();
const toId = new Map([["A1", ID.a1], ["A2", ID.a2], ["A6", ID.a6], ["A4", ID.a4], ["A9", ID.a9]]);
const POSTING = `Backend Developer
Required: Python ETL pipelines. PostgreSQL reporting. Kubernetes deployments. Go tooling. Fortran numerical code.
Nice to have: Rust services. C++ services.`;
type R = AtsContextOutputV2["requirements"][number];
const req = (o: Partial<R> & { id: string; text: string }): R => ({ category: "mandatory_qualification", kind: "technology", terms: [], alternatives: [], facets: [], years: null, known: true, matches: [], gap: null, uncertainty: null, action: null, unmet: null, ...o });
const m = (evidence: string) => ({ evidence, level: "direct" as const, explanation: "x", confidence: 0.9, support: [] });
const REQS: R[] = [
  req({ id: "R1", text: "Python ETL pipelines", terms: ["Python"], matches: [m("A1")] }),
  req({ id: "R2", text: "PostgreSQL reporting", terms: ["PostgreSQL"], matches: [m("A2")] }),
  req({ id: "R3", text: "Kubernetes deployments", terms: ["Kubernetes"], matches: [m("A6")] }),
  req({ id: "R4", text: "Go tooling", terms: ["Go"], matches: [m("A9")] }),
  req({ id: "R5", text: "Fortran numerical code", terms: ["Fortran"] }),
  req({ id: "R6", text: "Rust services", category: "preferred_qualification", terms: ["Rust"] }),
  req({ id: "R7", text: "C++ services", category: "preferred_qualification", terms: ["C++"], matches: [m("A4")] }),
];
function ctx(requirements: R[] = REQS): AtsContext {
  const v = validateContextV2({ roleSummary: "Backend developer", requirements }, { posting: POSTING, toId, evidence: ev });
  const ik = interpretationKey({ userId: ev.userId, jobHash: "jq", model: { provider: "codex", model: "m", effort: "medium" }, ats: "v2" });
  return { version: PROMPT_VERSIONS_V3.atsContext, interpretationKey: ik, key: contextKey(ik, ev.hash), model: { provider: "codex", model: "m", effort: "medium", label: "m" }, ...v, reusedInterpretation: false, createdAt: "2026-12-20T00:00:00Z" };
}
const job = { description: POSTING, qualifications: [], company: "Example", postingUrl: "", hash: "jq" };
const context = ctx();

/** The page the "writer" produced: two of three accomplishments, one project, no Kubernetes, no Go. */
function page(): ResumeContent {
  const [emp, p1, , edu] = ev.experiences;
  return {
    kind: "resume", header: ev.header, summary: { text: "", sourceIds: [], origin: "master" },
    skills: [{ group: "Languages", items: ["Python", "C++"] }, { group: "Databases", items: ["PostgreSQL"] }],
    entries: [entryFromExperience(edu, [])!, entryFromExperience(emp, emp.accomplishments.slice(0, 2))!, entryFromExperience(p1, p1.accomplishments.slice(0, 1))!],
    awards: [], sectionOrder: ["education", "experience", "projects", "skills"], pageLimit: 1,
  };
}
const report = (c: ResumeContent, x: AtsContext = context) => atsReportV3({ content: c, documentHash: contentHash(c), job, evidence: ev, file: null }, x) as ContextualReportV2;
type Rev = { ats: unknown; qualification: ContextualReportV2["qualification"]; hiring: { score: number | null }; deterministicAts: { score: number | null }; recommendations: Recommendation[]; layout: { pages: number }; factual: { blocking: number }; fileCompatibility: { parsingFailure: boolean } };
const review = (c: ResumeContent, hm: number | null, recs: Recommendation[] = [], pages = 1, ats = 85): Rev => { const r = report(c); return { ats: r, qualification: r.qualification, hiring: { score: hm }, deterministicAts: { score: ats }, recommendations: recs, layout: { pages }, factual: { blocking: 0 }, fileCompatibility: { parsingFailure: false } }; };
const T: QualityThresholds = { ...DEFAULT_THRESHOLDS };
const bullets = (c: ResumeContent) => c.entries.flatMap((e) => e.bullets.map((b) => b.text));
const masterTexts = new Set(ev.experiences.flatMap((x) => x.accomplishments.map((a) => a.text)));

describe("configuration", () => {
  it("is off by default and validates thresholds", () => {
    expect(qualityGateFromEnv({}).mode).toBe("off");
    expect(qualityGateFromEnv({ PROREZ_RESUME_QUALITY_GATE: "report" }).mode).toBe("report");
    expect(qualityGateFromEnv({ PROREZ_RESUME_QUALITY_GATE: "optimize" }).thresholds).toEqual(DEFAULT_THRESHOLDS);
    expect(() => qualityGateFromEnv({ PROREZ_RESUME_QUALITY_GATE: "yes" })).toThrow();
    expect(() => qualityGateFromEnv({ PROREZ_RESUME_OPT_MAX_PASSES: "3" })).toThrow(); // never more than two passes
    expect(() => qualityGateFromEnv({ PROREZ_RESUME_ATS_MIN: "85" })).toThrow(); // min above target
  });
});

describe("assessment", () => {
  const a = assessQuality(reviewView(review(page(), 82))!, T);
  it("reports the qualification match against the full posting and the record ceiling separately", () => {
    expect(a.qualification!).toBeLessThan(a.recordCeiling!);
    expect(a.recordCeiling!).toBeLessThan(100); // Fortran and Rust are absent from the record: the ceiling is honest
  });
  it("applies the ATS thresholds to the deterministic ATS score, never to the qualification match", () => {
    expect(a.ats).toBe(85); // the stored deterministic ATS of the review
    expect(a.ats).not.toBe(a.qualification);
    // An older review without deterministicAts: the gate computes it from the structured version, never the qualification match.
    const { deterministicAts: _d, ...old } = review(page(), 82); void _d;
    const fallback = structuredAts(page(), ev, job);
    expect(reviewView(old, () => fallback)!.ats).toBe(fallback);
    expect(reviewView(old)!.ats).toBeNull();
  });
  it("lists the record-supported mandatory units the page under-shows, and the units it leaves off", () => {
    expect(a.omittedMandatory.map((g) => g.requirementId).sort()).toEqual(["R3", "R4"]);
    expect(a.omissions.map((g) => g.requirementId)).toContain("R4"); // Go: absent from the page (Kubernetes is only named)
    expect(a.omissions[0].category).toBe("mandatory_qualification"); // mandatory first
  });
  it("separates composition gaps from candidate gaps", () => {
    expect(a.compositionGaps.map((g) => g.requirementId).sort()).toEqual(["R3", "R4"]);
    expect(a.candidateGaps.map((g) => g.requirementId).sort()).toEqual(["R5", "R6"]);
  });
  it("does not penalize utilization for qualifications the candidate does not have", () => {
    // Utilization = page ÷ record: adding every supported unit reaches 1 even though Fortran/Rust stay missing.
    const full = page();
    full.entries[1] = entryFromExperience(ev.experiences[0], ev.experiences[0].accomplishments)!;
    full.entries.push(entryFromExperience(ev.experiences[2], ev.experiences[2].accomplishments.slice(0, 1))!);
    expect(assessQuality(reviewView(review(full, 82))!, T).utilization).toBe(1);
    expect(a.utilization!).toBeLessThan(T.utilizationTarget);
  });
  it("flags a mandatory qualification with no record evidence and evaluates it independently of the score", () => {
    expect(a.mandatoryMissing).toEqual([{ requirementId: "R5", text: "Fortran numerical code", reason: "no_record_evidence" }]);
    expect(a.status).toBe("mandatory_unconfirmed"); // no evidence is not proof it is missing
  });
  it("shows the requested weighting framework as a diagnostic next to the actual score", () => {
    expect(a.framework.buckets.requiredTechnical).not.toBeNull();
    expect(a.framework.buckets.preferred).not.toBeNull();
    expect(a.framework.score).not.toBeNull();
  });
  it("assigns the statuses by threshold", () => {
    const noFortran = ctx(REQS.filter((r) => r.id !== "R5"));
    const view = (c: ResumeContent, hm: number, ats = 85) => { const r = report(c, noFortran); return reviewView({ ats: r, qualification: r.qualification, hiring: { score: hm }, deterministicAts: { score: ats } })!; };
    const full = page();
    full.entries[1] = entryFromExperience(ev.experiences[0], ev.experiences[0].accomplishments)!;
    full.entries.push(entryFromExperience(ev.experiences[2], ev.experiences[2].accomplishments.slice(0, 1))!);
    expect(assessQuality(view(full, 85), T).status).toBe("target_achieved");
    expect(assessQuality(view(full, 85, 77), T).status).toBe("minimum_achieved"); // ATS between minimum and target
    expect(assessQuality(view(full, 72), T).status).toBe("minimum_achieved");
    expect(assessQuality(view(full, 85, 70), T).status).toBe("improvement_required"); // ATS below the minimum
    expect(assessQuality(view(full, 60), T).status).toBe("improvement_required");
    // A high ATS score does not pass when the page under-uses the record (utilization < 90 %, mandatory units omitted).
    expect(assessQuality(view(page(), 95), T).status).toBe("improvement_required");
    expect(assessQuality(view(page(), 95), T, { improvable: false }).status).toBe("evidence_limited");
    // The low qualification match itself never fails the gate: utilization is measured against the record.
    const gaps = ctx([...REQS.filter((r) => r.id !== "R5"), ...["Haskell", "Erlang", "COBOL", "Elixir", "OCaml"].map((t, i) => req({ id: `R${10 + i}`, text: `${t} services`, terms: [t] }))]);
    const r = report(full, gaps);
    const lowView = reviewView({ ats: r, qualification: r.qualification, hiring: { score: 85 }, deterministicAts: { score: 85 } })!;
    expect(lowView.qualification.score!).toBeLessThan(T.atsMin);
    const low = assessQuality(lowView, T);
    expect(low.evidenceLimited).toBe(true); // reported: the record cannot match this posting
    expect(low.utilizationMet).toBe(true);
  });
});

describe("correction planning (0 model calls)", () => {
  let plan: CorrectionPlan;
  beforeAll(async () => { plan = (await planCorrections({ content: page(), evidence: ev, job, context, layout: DEFAULT_TEMPLATE, recommendations: [], thresholds: T, stopAt: 100 }))!; });
  it("adds overlooked verified evidence before changing projects, and only verbatim master text", () => {
    expect(plan.predicted.after).toBeGreaterThan(plan.predicted.before);
    expect(plan.changes[0]).toMatchObject({ priority: 2, kind: "add_bullet" });
    expect(plan.changes.some((c) => c.kind === "include_project" || c.kind === "swap_project")).toBe(true);
    for (const t of bullets(plan.content)) expect(masterTexts.has(t)).toBe(true);
  });
  it("never adds unsupported skills (no keyword stuffing)", () => {
    const text = JSON.stringify(plan.content).toLowerCase();
    expect(text).not.toContain("rust");
    expect(text).not.toContain("fortran");
  });
  it("keeps one project format and the bullet-structure policy", () => {
    expect(structureViolations(plan.content)).toEqual([]);
    const proj = plan.content.entries.filter((e) => e.section === "projects").map((e) => e.bullets.length);
    expect(new Set(proj).size).toBe(1);
  });
  it("ignores a rewrite that would add an unsupported claim, even when marked auto-applicable", async () => {
    const stuffed: Recommendation = {
      id: "rec-stuff", documentId: "d", documentVersion: 1, jobHash: "jq", engines: ["hiring"], title: "Mention Rust", issueType: "terminology", priority: "high", explanation: "", section: "experience",
      operations: [{ op: "replace_bullet", bulletId: page().entries[1].bullets[0].id, text: "Built Rust, Fortran and Python ETL services at scale", sourceIds: [ID.a1] }],
      preview: [], action: null, evidence: [], improves: [], tradeoffs: null, spaceImpactLines: 0, confirmations: [], guardIssues: [], autoApplicable: true, dependsOn: [], conflictsWith: [],
    };
    const p = (await planCorrections({ content: page(), evidence: ev, job, context, layout: DEFAULT_TEMPLATE, recommendations: [stuffed], thresholds: T, stopAt: 100 }))!;
    expect(p.changes.some((c) => c.label === "Mention Rust")).toBe(false);
    expect(JSON.stringify(p.content)).not.toContain("Rust");
  });
  it("shows supported mandatory requirements before anything else", async () => {
    const p = (await planCorrections({ content: page(), evidence: ev, job, context, layout: DEFAULT_TEMPLATE, recommendations: [], thresholds: T }))!;
    expect(p.omittedMandatory.before).toBe(2);
    expect(p.omittedMandatory.after).toBe(0);
    expect(planHelps(p, T)).toBe(true);
    // The first changes cover the mandatory Kubernetes and Go units.
    const firstTwo = p.changes.filter((c) => c.priority !== 4).slice(0, 2).map((c) => c.label).join(" ");
    expect(firstTwo).toMatch(/Kubernetes|Release Tooling/);
  });
  it("never trades away deterministic ATS for qualification coverage", async () => {
    const p = (await planCorrections({ content: page(), evidence: ev, job, context, layout: DEFAULT_TEMPLATE, recommendations: [], thresholds: T, stopAt: 100 }))!;
    expect(structuredAts(p.content, ev, job)!).toBeGreaterThanOrEqual(structuredAts(page(), ev, job)! - T.atsTolerance);
  });
  it("returns null when the record holds nothing more for the posting", async () => {
    const full = plan.content;
    expect(await planCorrections({ content: full, evidence: ev, job, context, layout: DEFAULT_TEMPLATE, recommendations: [], thresholds: T, stopAt: 100 })).toBeNull();
  });
});

describe("planner budget", () => {
  it("stops at its time budget (a worker is never held for long)", async () => {
    let t = 0;
    const p = await planCorrections({ content: page(), evidence: ev, job, context, layout: DEFAULT_TEMPLATE, recommendations: [], thresholds: T, stopAt: 100, budgetMs: 0, now: () => (t += 1) });
    expect(p).toBeNull();
  });
});

describe("acceptance gate", () => {
  const v = (o: Partial<EvaluatedVersion> = {}): EvaluatedVersion => ({ ats: 85, qualification: 40, omittedMandatory: 2, hm: 80, pages: 1, pageTarget: 1, factBlocking: 0, parsingFailure: false, structureViolations: 0, strongSources: ["s1"], ...o });
  it("accepts a meaningful qualification gain with no regression", () => expect(acceptanceGate(v(), v({ qualification: 48, hm: 78 }), T).accepted).toBe(true));
  it("accepts a newly shown supported mandatory requirement even with a small score gain", () => expect(acceptanceGate(v(), v({ qualification: 41, omittedMandatory: 1 }), T).accepted).toBe(true));
  it("rejects a gain below the meaningful minimum", () => expect(acceptanceGate(v(), v({ qualification: 42 }), T).accepted).toBe(false));
  it("rejects a deterministic ATS regression or a drop below the minimum", () => {
    expect(acceptanceGate(v(), v({ qualification: 50, ats: 80 }), T).reasons.join()).toMatch(/Deterministic ATS regressed/);
    expect(acceptanceGate(v({ ats: 76 }), v({ qualification: 50, ats: 74 }), T).reasons.join()).toMatch(/below the minimum/);
  });
  it("rejects a hiring-manager regression beyond noise", () => expect(acceptanceGate(v(), v({ qualification: 50, hm: 70 }), T).reasons.join()).toMatch(/regressed/));
  it("rejects new unsupported claims", () => expect(acceptanceGate(v(), v({ qualification: 50, factBlocking: 1 }), T).accepted).toBe(false));
  it("rejects a page overflow and a format regression", () => {
    expect(acceptanceGate(v(), v({ qualification: 50, pages: 2 }), T).accepted).toBe(false);
    expect(acceptanceGate(v(), v({ qualification: 50, structureViolations: 1 }), T).accepted).toBe(false);
  });
  it("rejects removing a strong accomplishment", () => expect(acceptanceGate(v(), v({ qualification: 50, strongSources: [] }), T).accepted).toBe(false));
});

describe("orchestration and termination", () => {
  const noFortran = REQS.filter((r) => r.id !== "R5");
  const cx = ctx(noFortran);
  const rev = (c: ResumeContent, hm: number) => { const r = report(c, cx); return { ats: r, qualification: r.qualification, hiring: { score: hm }, deterministicAts: { score: 85 }, recommendations: [] as Recommendation[], layout: { pages: 1 }, factual: { blocking: 0 }, fileCompatibility: { parsingFailure: false } }; };
  const run = (o: { mode?: "report" | "optimize"; content?: ResumeContent; hm?: number; candidateHm?: number; fail?: boolean; thresholds?: QualityThresholds } = {}) => {
    let calls = 0;
    const content = o.content ?? page();
    return runQualityGate({
      mode: o.mode ?? "optimize", thresholds: o.thresholds ?? T, content, review: rev(content, o.hm ?? 80), evidence: ev, job, context: cx, layout: DEFAULT_TEMPLATE,
      reviewCandidate: async (c): Promise<CandidateReview<object> | { ok: false; error: string; calls: number; tokens: { input: number; output: number } }> => {
        calls++;
        if (o.fail) return { ok: false, error: "provider failed", calls: 1, tokens: { input: 100, output: 0 } };
        return { ok: true, result: rev(c, o.candidateHm ?? 80), calls: 1, tokens: { input: 1000, output: 200 } };
      },
    }).then((r) => ({ ...r, calls }));
  };
  it("optimizes a below-target résumé, keeps the optimized version and stops within two passes", async () => {
    const r = await run();
    expect(r.report.kept).toBe("optimized");
    expect(r.report.final.qualification!).toBeGreaterThan(r.report.initial.qualification!);
    expect(r.report.final.utilization!).toBeGreaterThan(r.report.initial.utilization!);
    expect(r.report.final.omittedMandatory.length).toBeLessThan(r.report.initial.omittedMandatory.length);
    expect(r.calls).toBeLessThanOrEqual(2);
    expect(r.report.modelCalls).toBe(r.calls);
    expect(["target_reached", "pass_limit", "minimum_reached_no_meaningful_gain", "no_supported_improvement"]).toContain(r.report.stopReason);
  });
  it("keeps the original when the independent review shows a hiring-manager regression", async () => {
    const r = await run({ candidateHm: 60 });
    expect(r.report.kept).toBe("original");
    expect(r.accepted).toBeNull();
    expect(r.report.stopReason).toBe("candidate_rejected");
    expect(r.calls).toBe(1); // rejected: no second pass
  });
  it("keeps the original when the candidate review fails", async () => {
    const r = await run({ fail: true });
    expect(r.report).toMatchObject({ kept: "original", stopReason: "candidate_review_failed" });
  });
  it("makes no call above the target, in report mode, or when nothing honest can be gained", async () => {
    const full = page();
    full.entries[1] = entryFromExperience(ev.experiences[0], ev.experiences[0].accomplishments)!;
    full.entries.push(entryFromExperience(ev.experiences[2], ev.experiences[2].accomplishments.slice(0, 1))!);
    expect((await run({ content: full })).report).toMatchObject({ stopReason: "target_reached", modelCalls: 0 });
    const rep = await run({ mode: "report" });
    expect(rep.report).toMatchObject({ stopReason: "report_only", modelCalls: 0 });
    expect(rep.report.initial.estimatedAchievable!).toBeGreaterThan(rep.report.initial.qualification!);
    expect(rep.report.unavoidableOmissions.length).toBeGreaterThan(0); // reported, never hidden
    // Unattainable threshold: the record cannot reach it; the strongest valid version is kept and the limits reported.
    const hard = await run({ content: full, thresholds: { ...T, atsMin: 99, atsTarget: 100 } });
    expect(hard.report.modelCalls).toBe(0);
    expect(hard.report.final.status).toBe("evidence_limited");
    expect(hard.report.limiting.map((g) => g.requirementId)).toContain("R6");
  });
  it("never runs more than the configured passes", async () => {
    const r = await run({ thresholds: { ...T, maxPasses: 1, atsTarget: 100, atsMin: 99 } });
    expect(r.calls).toBeLessThanOrEqual(1);
  });
  it("reports an unavailable qualification match without assessing", async () => {
    const content = page();
    const r = await runQualityGate({ mode: "optimize", thresholds: T, content, review: { ats: {}, hiring: { score: 80 }, recommendations: [] }, evidence: ev, job, context: null, layout: DEFAULT_TEMPLATE, reviewCandidate: async () => { throw new Error("must not be called"); } });
    expect(r.report.stopReason).toBe("review_unavailable");
  });
});
