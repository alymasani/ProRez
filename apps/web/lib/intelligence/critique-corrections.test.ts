/**
 * Stage 1 critique corrections (M17, 2026-12-09): requirement categories, six-state assessment, readiness blockers,
 * hiring-manager independence, recommendation classification / splitting / dedup, cache invalidation.
 */
import { describe, expect, it } from "vitest";
import { contentHash, type ResumeContent } from "../studio/content";
import { baseResume } from "../studio/master";
import { sampleEvidence } from "../studio/test-fixtures";
import {
  atsReportV3, categoryOf, contextKey, interpretationKey, isV2Context, validateContextV2, ATS_CONTEXT_SYSTEM_V2,
  type AtsContext, type AtsContextOutputV2, type ContextualQualificationV2, type ContextualReportV2,
} from "./ats-context";
import { ATS_CONTEXT_RUBRIC_V2, PROMPT_VERSIONS_V3 } from "./config";
import { evidencePack } from "./evidence";
import { interpretJob } from "./job";
import { findConflicts, type ResumeOp } from "./operations";
import { critiqueChecks } from "./pipeline";
import { PROMPT_CRITIQUE, resumeForReview, REVIEW_SYSTEM_V3, reviewPromptV3, type ReviewOutputV3 } from "./prompts";
import { classifyRecommendation, layoutMetrics, sameGap, unifyRecommendations, type Recommendation } from "./review";
import { blockingConditions, qualificationRisks } from "./scoring";

const ev = sampleEvidence();
const A1 = "a1000000-0000-0000-0000-000000000001", A2 = "a1000000-0000-0000-0000-000000000002", A4 = "a1000000-0000-0000-0000-000000000004";
const EDU = "e1000000-0000-0000-0000-000000000004";
const toId = new Map([["A1", A1], ["A2", A2], ["A4", A4], ["E4", EDU], ["S1", "python"]]);
const POSTING = `Software Engineer I, Backend
About us: we are a fast-growing fintech.
Requirements: Must be legally entitled to work in Canada. Python. Build backend services that process large datasets at scale.
Responsibilities: Seek feedback proactively and communicate clearly. Maintain Python ETL pipelines.
Nice to have: experience with a cloud data platform like Databricks, Snowflake or BigQuery.`;

type R = AtsContextOutputV2["requirements"][number];
const req = (o: Partial<R> & { id: string; text: string }): R => ({
  category: "mandatory_qualification", kind: "technology", terms: [], alternatives: [], facets: [], years: null, known: true, matches: [], gap: null, uncertainty: null, action: null, unmet: null, ...o,
});
const m = (evidence: string, support: { facet: number; quote: string }[] = [], level: R["matches"][number]["level"] = "direct") => ({ evidence, level, explanation: "x", confidence: 0.9, support });
function ctx(requirements: R[], jobTitle?: string): AtsContext {
  const v = validateContextV2({ roleSummary: "Backend developer", requirements }, { posting: POSTING, toId, evidence: ev, jobTitle });
  const ik = interpretationKey({ userId: ev.userId, jobHash: "j", model: { provider: "codex", model: "m", effort: "medium" }, ats: "v2" });
  return { version: PROMPT_VERSIONS_V3.atsContext, interpretationKey: ik, key: contextKey(ik, ev.hash), model: { provider: "codex", model: "m", effort: "medium", label: "m" }, ...v, reusedInterpretation: false, createdAt: "2026-12-09T00:00:00Z" };
}
const job = { id: "j", title: "Software Engineer I, Backend", locations: "Calgary, AB", description: POSTING, responsibilities: [], qualifications: [], company: "Example", postingUrl: "", hash: "j" };
const resume = (): ResumeContent => baseResume(ev, []);
const report = (content: ResumeContent, c: AtsContext | null) => atsReportV3({ content, documentHash: contentHash(content), job, evidence: ev, file: null }, c) as ContextualReportV2;
const reqs = (r: ContextualReportV2) => r.contextual.requirements as ContextualQualificationV2[];
const q = (r: ContextualReportV2, id: string) => reqs(r).find((x) => x.id === id)!;
const withoutSource = (c: ResumeContent, id: string): ResumeContent => ({ ...c, entries: c.entries.map((e) => ({ ...e, bullets: e.bullets.filter((b) => !b.sourceIds.includes(id)) })) });
const rewrite = (c: ResumeContent, id: string, text: string): ResumeContent => ({ ...c, entries: c.entries.map((e) => ({ ...e, bullets: e.bullets.map((b) => (b.sourceIds.includes(id) ? { ...b, text } : b)) })) });

describe("requirement interpretation", () => {
  it("the job title is never a requirement", () => {
    const c = ctx([req({ id: "R0", text: "Software Engineer I, Backend", kind: "other" }), req({ id: "R1", text: "Python", terms: ["Python"], matches: [m("A1")] })], job.title);
    expect(c.requirements.map((x) => x.id)).toEqual(["R1"]);
    expect(c.validation.droppedTitle).toBe(1);
  });
  it("legacy (Stage 1) requirements map to categories; behaviours are separated from core duties", () => {
    expect(categoryOf({ kind: "soft_skill", importance: "mandatory", text: "Communicate clearly" })).toBe("professional_behaviour");
    expect(categoryOf({ kind: "other", importance: "mandatory", derivedFrom: "responsibility", text: "Seek feedback proactively" })).toBe("professional_behaviour");
    expect(categoryOf({ kind: "technology", importance: "mandatory", derivedFrom: "responsibility", text: "Maintain Python ETL pipelines", terms: ["Python"] })).toBe("core_responsibility");
    expect(categoryOf({ kind: "eligibility", importance: "mandatory", text: "Entitled to work in Canada" })).toBe("eligibility");
    expect(categoryOf({ kind: "other", importance: "context", text: "fintech" })).toBe("background");
  });
  it("the ATS prompt keeps alternatives as one requirement and compound expectations as one requirement with facets", () => {
    expect(ATS_CONTEXT_SYSTEM_V2).toMatch(/job title/i);
    expect(ATS_CONTEXT_SYSTEM_V2).toMatch(/alternatives/i);
    expect(ATS_CONTEXT_SYSTEM_V2).toMatch(/facets/i);
  });
  it("technology alternatives: one preferred requirement, a gap at most once, never three blockers", () => {
    const alt = req({ id: "R6", text: "experience with a cloud data platform like Databricks, Snowflake or BigQuery", category: "preferred_qualification", alternatives: [["Databricks", "Snowflake", "BigQuery"]] });
    const r = report(resume(), ctx([alt]));
    expect(reqs(r)).toHaveLength(1);
    expect(q(r, "R6").assessment).toBe("unknown");
    expect(blockingConditions({ factBlocking: 0, eligibility: reqs(r).filter((x) => x.category === "eligibility"), parsingFailure: false })).toEqual([]);
    expect(qualificationRisks(reqs(r))).toEqual([]); // preferred: not a mandatory risk
  });
});

describe("statuses and readiness", () => {
  const elig = (unmet: R["unmet"]) => req({ id: "E1", text: "Must be legally entitled to work in Canada", category: "eligibility", kind: "eligibility", unmet });
  it("unknown eligibility is unresolved (a risk), never a blocker", () => {
    const r = report(resume(), ctx([elig(null)]));
    expect(q(r, "E1").assessment).toBe("unknown");
    expect(blockingConditions({ factBlocking: 0, eligibility: reqs(r), parsingFailure: false })).toEqual([]);
    expect(qualificationRisks(reqs(r)).map((x) => x.assessment)).toEqual(["unresolved"]);
  });
  it("eligibility contradicted by a grounded quote is confirmed unmet and blocks", () => {
    const r = report(resume(), ctx([elig({ evidence: "E4", quote: "Example University" })]));
    expect(q(r, "E1").assessment).toBe("confirmed_unmet");
    expect(blockingConditions({ factBlocking: 0, eligibility: reqs(r), parsingFailure: false }).map((b) => b.id)).toEqual([expect.stringMatching(/^eligibility:/)]);
  });
  it("an unmet claim with an ungrounded quote is ignored", () => {
    const r = report(resume(), ctx([elig({ evidence: "E4", quote: "holds a US passport only" })]));
    expect(q(r, "E1").assessment).toBe("unknown");
  });
  it("a mandatory qualification with no evidence is a non-blocking risk, not a confirmed failure", () => {
    const r = report(resume(), ctx([req({ id: "R2", text: "Kubernetes", terms: ["Kubernetes"] })]));
    expect(q(r, "R2").assessment).toBe("unknown");
    expect(blockingConditions({ factBlocking: 0, eligibility: [], parsingFailure: false })).toEqual([]);
    expect(qualificationRisks(reqs(r))[0].label).toMatch(/not proof you lack it/);
  });
  it("supported but omitted is distinguished from unknown", () => {
    const r = report(withoutSource(resume(), A1), ctx([req({ id: "R1", text: "Maintain Python ETL pipelines", category: "core_responsibility", terms: ["Python", "ETL"], matches: [m("A1", [{ facet: 0, quote: "rewriting Python ETL jobs" }])] })]));
    expect(q(r, "R1").assessment).toBe("omitted");
    expect(qualificationRisks(reqs(r))[0].label).toMatch(/record supports it/);
  });
  it("missing behavioural evidence: assessed in the preferred group, no gap, no risk, no blocker", () => {
    const beh = req({ id: "B1", text: "Seek feedback proactively and communicate clearly", category: "professional_behaviour", kind: "soft_skill" });
    const core = req({ id: "R1", text: "Maintain Python ETL pipelines", category: "core_responsibility", terms: ["Python", "ETL"], matches: [m("A1", [{ facet: 0, quote: "rewriting Python ETL jobs" }])] });
    const r = report(resume(), ctx([beh, core]));
    expect(q(r, "B1").assessment).toBe("unknown");
    expect(r.genuineGaps.map((g) => g.id)).not.toContain("B1");
    expect(r.mandatory.map((g) => g.id)).toEqual(["R1"]);
    expect(r.preferred.map((g) => g.id)).toContain("B1");
    expect(qualificationRisks(reqs(r))).toEqual([]);
    expect(r.findings.filter((f) => f.requirementId === "B1" && f.area === "mandatory")).toEqual([]);
  });
  it("a requirement supported in the record only through transferable work is 'transferable', not 'supported but omitted'", () => {
    const r = report(withoutSource(resume(), A4), ctx([req({ id: "R8", text: "C++ embedded firmware", terms: ["C++"], matches: [m("A4", [], "transferable")] })]));
    expect(q(r, "R8").assessment).toBe("transferable");
  });
  it("behaviours are never inferred from a credential record or a skills-list name", () => {
    const beh = req({ id: "B1", text: "Seek feedback proactively", category: "professional_behaviour", kind: "soft_skill", matches: [m("E4", [], "transferable"), m("S:Python", [], "contextual")] });
    const c = ctx([beh]);
    expect(c.requirements[0].matches).toEqual([]);
    expect(c.validation.droppedInference).toBe(2);
  });
});

describe("compound requirements and whole-document evidence", () => {
  const backend = req({
    id: "R5", text: "Build backend services that process large datasets at scale", category: "mandatory_qualification", terms: ["Python"], facets: ["backend services", "large datasets"],
    matches: [m("A4", [{ facet: 0, quote: "C++ service" }]), m("A1", [{ facet: 1, quote: "Python ETL jobs" }])],
  });
  it("backend and large-data shown in separate contexts never establish backend-at-scale", () => {
    const x = q(report(resume(), ctx([backend])), "R5");
    expect(x.status).toBe("partially_satisfied");
    expect(x.assessment).toBe("partial");
    expect(x.coverage).toMatchObject({ separateContexts: true });
  });
  it("a facet lost in one rewritten bullet but shown by another unit is not reported as lost", () => {
    const both = req({
      id: "R7", text: "Maintain Python ETL pipelines and dashboards", category: "core_responsibility", terms: ["Python"], facets: ["Python ETL", "dashboards"],
      matches: [m("A1", [{ facet: 0, quote: "Python ETL jobs" }]), m("A2", [{ facet: 1, quote: "dashboards" }]), m("A4", [{ facet: 1, quote: "React dashboard" }])],
    });
    // A2 loses "dashboards" in the rewrite, but A4 still shows it on the page.
    const r = report(rewrite(resume(), A2, "Supported three teams with PostgreSQL reporting"), ctx([both]));
    expect(q(r, "R7").coverage?.lostInRewrite ?? []).not.toContain("dashboards");
    expect(r.findings.some((f) => f.requirementId === "R7" && f.title === "Requirement detail lost in the rewrite")).toBe(false);
  });
});

describe("hiring-manager independence", () => {
  it("the reviewer's checks carry no ATS statuses, scores, keywords or readiness", () => {
    const r = report(resume(), ctx([req({ id: "R1", text: "Python", terms: ["Python"], matches: [m("A1")] }), req({ id: "R2", text: "Kubernetes", terms: ["Kubernetes"] })]));
    const checks = critiqueChecks(r, 0).join("\n");
    expect(checks).not.toMatch(/R1|R2|Kubernetes|satisfied|unsupported|not demonstrated|File compatibility|Posting terms|qualification/i);
    expect(checks).toContain("Fact guard");
  });
  it("requirement-specific findings (for example hidden-in-file) never reach the reviewer's checks", () => {
    const base = report(resume(), null);
    const withReq = { ...base, findings: [...base.findings, { id: "atsx-hidden-r1", severity: "high" as const, area: "parsing" as const, title: "In your résumé data but not in the rendered file", detail: "Kubernetes: x", action: null, requirementId: "R1" }] };
    expect(critiqueChecks(withReq, 0)).toEqual(critiqueChecks(base, 0));
  });
  it("the review prompt carries the full posting and no requirement statuses", () => {
    const content = resume();
    const p = reviewPromptV3({ resumeText: resumeForReview(content).text, pageTarget: 1, job, interp: interpretJob(job), evidenceText: "(evidence)", checks: critiqueChecks(report(content, null), 0), layout: [] });
    expect(p).toContain("Build backend services that process large datasets at scale");
    expect(p).not.toMatch(/→ (satisfied|unsupported|partially)/);
    expect(REVIEW_SYSTEM_V3).toMatch(/Never block on a professional behaviour/);
    expect(REVIEW_SYSTEM_V3).toMatch(/Never infer one from a certification/);
  });
});

const baseRec = (o: Partial<Recommendation>): Recommendation => ({
  id: "rec-00000000000000", documentId: "d", documentVersion: 1, jobHash: "j", engines: ["hiring"], title: "t", issueType: "weak_bullet", priority: "medium", explanation: "e", section: "Experience",
  operations: [], preview: [], action: null, evidence: [], improves: [], tradeoffs: null,
  spaceImpactLines: null, confirmations: [], guardIssues: [], autoApplicable: false, dependsOn: [], conflictsWith: [], ...o,
});

describe("recommendations", () => {
  const c = resume();
  it("a no-edit request to confirm something is a clarification, not a writing fix", () => {
    expect(classifyRecommendation(baseRec({ action: "Confirm whether the IVR integration ran in production before describing it." }), c).class).toBe("needs_clarification");
    expect(classifyRecommendation(baseRec({ action: "Did you own the deployment pipeline?" }), c).class).toBe("needs_clarification");
    expect(classifyRecommendation(baseRec({ issueType: "missing_context", action: "Look in the ATCO notes for one example of stakeholder feedback and what changed." }), c).class).toBe("needs_clarification");
    // An edit is never reclassified, whatever its wording.
    expect(classifyRecommendation(baseRec({ title: "Verify wording", operations: [{ op: "remove_bullet", bulletId: "b1" } as unknown as Recommendation["operations"][number]] }), c).class).not.toBe("needs_clarification");
  });
  it("a rewrite that cites a record unit not yet on the page is omitted evidence, not writing (Stage 1b WeSave/Prophet)", () => {
    const page = withoutSource(c, A2);
    const bullet = page.entries.flatMap((e) => e.bullets).find((b) => b.sourceIds.includes(A1))!;
    const op = { op: "replace_bullet", bulletId: bullet.id, text: "x", sourceIds: [A1, A2] } as unknown as Recommendation["operations"][number];
    expect(classifyRecommendation(baseRec({ issueType: "repetition", operations: [op], evidence: [{ id: A1, text: "" }, { id: A2, text: "" }] }), page).class).toBe("missing_evidence");
    const onlyShown = { ...op, sourceIds: [A1] } as unknown as Recommendation["operations"][number];
    expect(classifyRecommendation(baseRec({ issueType: "repetition", operations: [onlyShown], evidence: [{ id: A1, text: "" }] }), page).class).toBe("writing");
  });
  it("a removal-only piece of a split bundle is selection, not omitted evidence (Stage 1 replay: 'Add ATCO… — BSc')", () => {
    const page = withoutSource(c, A2);
    const rm = { op: "remove_bullet", bulletId: page.entries[0].bullets[0].id } as unknown as Recommendation["operations"][number];
    expect(classifyRecommendation(baseRec({ issueType: "missing_evidence", operations: [rm], evidence: [{ id: A2, text: "" }] }), page).class).toBe("prioritization");
  });
  it("cross-review dedup: the same requirement worded differently is one gap", () => {
    expect(sameGap("Kubernetes experience", "No supporting evidence for Kubernetes")).toBe(true);
    expect(sameGap("Production backend services at scale", "Backend service at production scale")).toBe(true);
    expect(sameGap("Kubernetes", "GraphQL APIs")).toBe(false);
  });

  const unify = (recommendations: ReviewOutputV3["recommendations"], blocking: number[] = []) => {
    const content = resume();
    const { locators } = resumeForReview(content);
    const pack = evidencePack(ev, interpretJob(job), POSTING, { current: content });
    const ats = report(content, ctx([req({ id: "R2", text: "Kubernetes", terms: ["Kubernetes"] })]));
    const layout = layoutMetrics(content, "classic", null);
    const review = { recommendations, verdict: { status: "ready_after_fixes", reason: "x", blocking } } as unknown as ReviewOutputV3;
    return { u: unifyRecommendations({ review, ats, layout, content, evidence: ev, aliases: pack.aliases, locators, document: { id: "v1", version: 1 }, jobHash: "j" }), locators, content };
  };
  const op = (o: Record<string, unknown>) => ({ target: null, targets: [], text: null, sources: [], bullets: [], skills: [], ...o });
  const bulletLocs = (l: ReturnType<typeof resumeForReview>["locators"]) => [...l.toTarget.entries()].filter(([, t]) => t.kind === "bullet").map(([k, t]) => [k, (t as { experienceId: string }).experienceId] as const);

  it("a bundle touching two entries is split into independently selectable recommendations that name each other", () => {
    const { locators } = resumeForReview(resume());
    const bl = bulletLocs(locators);
    const a = bl[0], b = bl.find(([, e]) => e !== a[1])!;
    const { u } = unify([{
      title: "Tighten weaker bullets", issueType: "space_efficiency", priority: "medium", locators: [a[0], b[0]], problem: "p", why: "w", evidence: [], improves: [],
      operations: [op({ op: "remove_bullet", target: a[0] }), op({ op: "remove_bullet", target: b[0] })], action: null, tradeoffs: "Frees two lines.", confirmations: [],
    } as unknown as ReviewOutputV3["recommendations"][number]], [0]);
    const parts = u.recommendations.filter((r) => r.title.startsWith("Tighten weaker bullets"));
    expect(parts).toHaveLength(2);
    expect(parts.every((r) => r.operations.length === 1)).toBe(true);
    expect(parts[0].tradeoffs).toContain(parts[1].title);
    expect(u.blockingIds).toEqual(expect.arrayContaining(parts.map((r) => r.id)));
  });
  it("edits to one entry stay one recommendation", () => {
    const { locators } = resumeForReview(resume());
    const bl = bulletLocs(locators);
    const same = bl.filter(([, e]) => e === bl[0][1]);
    if (same.length < 2) return;
    const { u } = unify([{
      title: "Merge two bullets", issueType: "space_efficiency", priority: "medium", locators: [same[0][0], same[1][0]], problem: "p", why: "w", evidence: [], improves: [],
      operations: [op({ op: "remove_bullet", target: same[0][0] }), op({ op: "remove_bullet", target: same[1][0] })], action: null, tradeoffs: null, confirmations: [],
    } as unknown as ReviewOutputV3["recommendations"][number]]);
    expect(u.recommendations.filter((r) => r.title === "Merge two bullets")).toHaveLength(1);
  });
  it("a reviewer skill gap matching an ATS gap is listed once", () => {
    const { u } = unify([{
      title: "No supporting evidence for Kubernetes", issueType: "skill_gap", priority: "high", locators: [], problem: "p", why: "w", evidence: [], improves: [], operations: [], action: null, tradeoffs: null, confirmations: [],
    } as unknown as ReviewOutputV3["recommendations"][number]]);
    expect(u.gaps!.filter((g) => /kubernetes/i.test(g.text))).toHaveLength(1);
  });
});

describe("cache invalidation after the prompt and rubric changes", () => {
  it("new prompt and rubric ids", () => {
    expect(PROMPT_VERSIONS_V3).toMatchObject({ hiringReview: "hiring-review-v3.1", atsContext: "ats-context-v2.1", critique: "resume-critique-v1.1" });
    expect(ATS_CONTEXT_RUBRIC_V2.id).toBe("ats-context-v2.1");
    expect(PROMPT_CRITIQUE).toBe("resume-critique-v1.1");
  });
  it("a Stage 1 (ats-context-v2) interpretation is not reused as a current one", () => {
    const old = { ...ctx([req({ id: "R1", text: "Python", terms: ["Python"], matches: [m("A1")] })]), version: "ats-context-v2" };
    expect(isV2Context(old)).toBe(false);
    expect(report(resume(), old as AtsContext).qualification.status).toBe("unavailable");
  });
  it("the interpretation key changes with the prompt id", () => {
    const k = interpretationKey({ userId: "u", jobHash: "j", model: { provider: "codex", model: "m", effort: "medium" }, ats: "v2" });
    expect(k).not.toBe(interpretationKey({ userId: "u", jobHash: "j", model: { provider: "codex", model: "m", effort: "medium" }, ats: "v1" }));
  });
});

describe("replacement transactions (cross-role acceptance)", () => {
  const c = resume();
  const [first, second] = c.entries;
  const include = (after: string | null = null) => ({ op: "include_entry", entry: { experienceId: "new-entry", section: first.section, title: "New", organization: "", location: "", dates: "", technologies: "" }, bullets: [{ text: "x", sourceIds: ["s"] }], afterExperienceId: after }) as unknown as ResumeOp;
  const remove = (id: string) => ({ op: "remove_entry", experienceId: id }) as unknown as ResumeOp;
  it("adding one entry and removing another in the same section do not conflict", () => {
    expect(findConflicts([{ id: "add", operations: [include()] }, { id: "rm", operations: [remove(second.experienceId!)] }], c).size).toBe(0);
    expect(findConflicts([{ id: "rm1", operations: [remove(first.experienceId!)] }, { id: "rm2", operations: [remove(second.experienceId!)] }], c).size).toBe(0);
  });
  it("still conflicts when the insertion is anchored to the removed entry, or a reorder must list the members", () => {
    expect(findConflicts([{ id: "add", operations: [include(first.experienceId!)] }, { id: "rm", operations: [remove(first.experienceId!)] }], c).get("add")).toEqual(["rm"]);
    const reorder = { op: "reorder_entries", section: first.section, experienceIds: c.entries.filter((e) => e.section === first.section).map((e) => e.experienceId) } as unknown as ResumeOp;
    expect(findConflicts([{ id: "ord", operations: [reorder] }, { id: "rm", operations: [remove(first.experienceId!)] }], c).get("ord")).toEqual(["rm"]);
    expect(findConflicts([{ id: "ord", operations: [reorder] }, { id: "add", operations: [include()] }], c).get("ord")).toEqual(["add"]);
  });
});
