/** qualification-v3.2: evidence is judged on meaning, and unsupported claims are still rejected. Synthetic data, no model calls. */
import { describe, expect, it } from "vitest";
import { contentHash, type ResumeContent } from "../studio/content";
import { entryFromExperience, type Evidence } from "../studio/master";
import { sampleEvidence } from "../studio/test-fixtures";
import { checkAttribution } from "../profile/attribution";
import { standingOf, studyAsk } from "../profile/standing";
import { conceptIds } from "../ats/taxonomy";
import { atsReportV3, validateContextV2, type AtsContext, type AtsContextOutputV2, type ContextualQualificationV2, type ContextualReportV2 } from "./ats-context";
import { QUALIFICATION_RUBRIC_V3_1, QUALIFICATION_RUBRIC_V3_2, PROMPT_VERSIONS_V3 } from "./config";
import { isNamedTerm, requirementParts } from "./requirement-structure";
import { assessQuality, DEFAULT_THRESHOLDS, reviewView } from "./resume-quality";

const NOW = "2026-12-09T00:00:00Z";
type R = AtsContextOutputV2["requirements"][number];
type Exp = Evidence["experiences"][number];
const acc = (n: number, text: string) => ({ id: `a2000000-0000-0000-0000-00000000000${n}`, text, verification: "verified" as const, note: "", archived: false, position: n });
const base = sampleEvidence();
const project = (texts: string[], over: Partial<Exp> = {}): Exp => ({ ...base.experiences[1], id: "e2000000-0000-0000-0000-000000000001", title: "Synthetic Project", description: "", technologies: [], accomplishments: texts.map((t, i) => acc(i + 1, t)), ...over });
const degree = (over: Partial<Exp> = {}): Exp => ({ ...base.experiences[3], startDate: new Date("2024-09-01T00:00:00Z"), endDate: new Date("2028-04-30T00:00:00Z"), ...over });

/** One requirement scored against a page showing the whole synthetic record. */
function score(r: Partial<R> & { text: string }, xs: Exp[], opts: { rubric?: typeof QUALIFICATION_RUBRIC_V3_2; hide?: string[]; skills?: Evidence["skills"] } = {}) {
  const evidence: Evidence = { ...base, experiences: xs, skills: opts.skills ?? [] };
  const toId = new Map(xs.flatMap((x, i) => [[`E${i + 1}`, x.id] as [string, string], ...x.accomplishments.map((a, j) => [`A${i + 1}${j + 1}`, a.id] as [string, string])]));
  const raw: R = { id: "R1", category: "mandatory_qualification", kind: "technology", terms: [], alternatives: [], facets: [], years: null, known: true, matches: [], gap: null, uncertainty: null, action: null, unmet: null, ...r };
  const v = validateContextV2({ roleSummary: "x", requirements: [raw] }, { posting: `${raw.text} ${[...raw.terms, ...raw.alternatives.flat()].join(" ")}`, toId, evidence });
  const ctx: AtsContext = { version: PROMPT_VERSIONS_V3.atsContext, interpretationKey: "i", key: "k", model: { provider: "codex", model: "m", effort: "medium", label: "m" }, ...v, reusedInterpretation: false, createdAt: NOW };
  const content: ResumeContent = { kind: "resume", header: base.header, summary: { text: "", sourceIds: [], origin: "master" }, skills: [], awards: [], sectionOrder: ["education", "experience", "projects", "skills"], pageLimit: 1, entries: xs.filter((x) => !opts.hide?.includes(x.id)).map((x) => entryFromExperience(x, x.accomplishments)!) } as ResumeContent;
  const job = { description: raw.text, qualifications: [], company: "Example", postingUrl: "", hash: "j" };
  const report = atsReportV3({ content, documentHash: contentHash(content), job, evidence, file: null }, ctx, opts.rubric ?? QUALIFICATION_RUBRIC_V3_2) as ContextualReportV2;
  return { report, q: [...report.mandatory, ...report.preferred, ...report.eligibility].find((x) => x.id === "R1") as ContextualQualificationV2 };
}
const m = (evidence: string, quote: string, level: R["matches"][number]["level"] = "contextual") => ({ evidence, level, explanation: "x", confidence: 0.9, support: [{ facet: 0, quote }] });

describe("structure: a general term and its examples are one capability", () => {
  it("joins examples and or-lists, and keeps separate demands separate", () => {
    expect(requirementParts("Version control, i.e. Git", [], ["version control", "Git"])).toMatchObject([{ terms: [["version control", "Git"]] }]);
    expect(requirementParts("A testing framework such as Jest or Cypress", [["Jest", "Cypress"]], ["testing framework"])).toMatchObject([{ terms: [["testing framework", "Jest", "Cypress"]], open: true }]);
    expect(requirementParts("Interest in analytics, or digital technology", [["analytics"], ["digital technology"]], [])).toHaveLength(1);
    expect(requirementParts("Python and SQL", [], ["Python", "SQL"])).toHaveLength(2);
    expect(requirementParts("Distributed tracing, including Kafka", [], ["distributed tracing", "Kafka"])).toHaveLength(2); // "including" is not "for example"
  });
  it("tells a name from a description", () => {
    expect(isNamedTerm("Kubernetes")).toBe(true);
    expect(isNamedTerm("version control")).toBe(false);
    expect(isNamedTerm("Quuxtech", "Experience with Quuxtech")).toBe(true);
  });
  it("reads every spelling of Go, and still not the verb", () => {
    for (const s of ["GoLang", "golang", "Golang services"]) expect(conceptIds(s), s).toContain("go");
    expect(conceptIds("Ready to go live")).not.toContain("go");
  });
});

describe("supported evidence in other words is recognised", () => {
  it("credits a testing framework shown by a different framework, which v3.1 dropped", () => {
    const xs = [project(["Wrote Playwright browser checks for the checkout page"])];
    const r = { text: "Exposure to a testing framework such as Jest or Cypress", terms: ["testing framework", "Jest", "Cypress"], alternatives: [["Jest", "Cypress"]], matches: [m("A11", "Playwright browser checks")] };
    expect(score(r, xs, { rubric: QUALIFICATION_RUBRIC_V3_1 }).q.credit).toBeLessThan(1);
    expect(score(r, xs).q.assessment).toBe("demonstrated");
  });
  it("credits Go for GoLang", () => {
    const { q } = score({ text: "Backend technologies such as GoLang, S3", terms: ["backend technologies"], alternatives: [["GoLang", "S3"]], matches: [m("A11", "telemetry pipeline in Go")] }, [project(["Built a telemetry pipeline in Go, Python and Svelte"])]);
    expect(q.assessment).toBe("demonstrated");
  });
});

describe("student standing comes from dates", () => {
  const enrolled = { kind: "education" as const, terms: ["Actively Enrolled", "undergraduate", "graduate", "university student"], alternatives: [["undergraduate", "graduate"]], text: "Actively enrolled as an undergraduate or graduate university student" };
  it("confirms current enrolment with or without a model match", () => {
    expect(score({ ...enrolled, matches: [m("E1", "BSc Software Engineering")] }, [degree()]).q.assessment).toBe("demonstrated");
    expect(score(enrolled, [degree()]).q.assessment).toBe("demonstrated");
  });
  it("rejects a finished or future programme even when the model matched it", () => {
    const matches = [m("E1", "BSc Software Engineering", "direct")];
    expect(score({ ...enrolled, matches }, [degree({ endDate: new Date("2026-04-30T00:00:00Z") })]).q.credit).toBe(0);
    expect(score({ ...enrolled, matches }, [degree({ startDate: new Date("2027-09-01T00:00:00Z") })]).q.credit).toBe(0);
  });
  it("does not credit enrolment the page does not show", () => {
    const { q } = score(enrolled, [degree()], { hide: [degree().id] });
    expect(q.credit).toBe(0);
    expect(q.assessment).toBe("omitted");
  });
  it("does not accept a different level or field of study", () => {
    expect(score({ kind: "education", text: "Currently enrolled Master's or PhD student", terms: ["Master's", "PhD"] }, [degree()]).q.credit).toBe(0);
    expect(score({ kind: "education", text: "Currently enrolled in a nursing program", terms: ["nursing"] }, [degree()]).q.credit).toBe(0);
  });
  it("never guesses a year of study: needs checking, not missing", () => {
    const { q } = score({ kind: "education", text: "Students in their 3rd or 4th year of study", terms: ["3rd", "4th"], alternatives: [["3rd", "4th"]] }, [degree()]);
    expect(q).toMatchObject({ assessment: "needs_check", status: "ambiguous", credit: 0 });
  });
  it("an unfinished degree is not a completed one", () => {
    const matches = [m("E1", "BSc Software Engineering", "direct")];
    expect(score({ kind: "education", text: "Completed Bachelor's degree in engineering", terms: ["Bachelor's degree"], matches }, [degree()]).q.credit).toBe(0);
    expect(score({ kind: "education", text: "Bachelor's degree in engineering", terms: ["Bachelor's degree"], matches }, [degree()]).q.credit).toBe(0.75);
    expect(score({ kind: "education", text: "Pursuing a Bachelor's degree in engineering", terms: ["Bachelor's degree"], matches }, [degree()]).q.credit).toBe(1);
  });
  it("undated study is unknown, not enrolled", () => {
    expect(standingOf(degree({ startDate: null, endDate: null }), new Date(NOW)).state).toBe("unknown");
    expect(studyAsk("Experience with student records software").enrolment).toBe(false);
  });
});

describe("unsupported claims are still rejected", () => {
  it("a named technology the evidence never names earns nothing, whatever the model said", () => {
    const { q, report } = score({ text: "Kubernetes operations", terms: ["Kubernetes"], matches: [m("A11", "monthly budget spreadsheet")] }, [project(["Maintained the monthly budget spreadsheet in Excel"])]);
    expect(q).toMatchObject({ credit: 0, assessment: "needs_check" });
    expect(report.genuineGaps).toHaveLength(0); // not confirmed is not the same as missing
  });
  it("a related technology is transferable, never equivalent", () => {
    const { q } = score({ text: "Kubernetes operations", terms: ["Kubernetes"], matches: [m("A11", "Packaged the service with Docker")] }, [project(["Packaged the service with Docker"])]);
    expect(q).toMatchObject({ assessment: "transferable", credit: 0.5 });
  });
  it("one shown technology never carries another one the requirement also names", () => {
    const { q } = score({ text: "Python and Linux", terms: ["Python", "Linux"], matches: [m("A11", "Python data loader")] }, [project(["Wrote a Python data loader"])]);
    expect(q.credit).toBe(0.5);
    expect(q.parts!.missing.join()).toMatch(/Linux.*needs checking/);
  });
  it("a gap the reviewer reported is respected", () => {
    const r = { text: "Distributed tracing and capacity planning", terms: ["distributed tracing", "capacity planning"], matches: [m("A11", "distributed tracing for the pipeline")] };
    const xs = [project(["Added distributed tracing for the pipeline"])];
    expect(score({ ...r, gap: "No capacity planning" }, xs).q.credit).toBe(0.5);
  });
  it("a skills-list name is not proficiency", () => {
    const { q } = score({ text: "Rust services", terms: ["Rust"], matches: [{ evidence: "S:Rust", level: "direct", explanation: "x", confidence: 1, support: [{ facet: 0, quote: "Rust" }] }] }, [project(["Wrote a parser"])], { skills: [{ skillId: "rust", name: "Rust", category: "Languages", verification: "user_confirmed" }] });
    expect(q.credit!).toBeLessThanOrEqual(0.25);
  });
  it("required years need dated work, not one bullet", () => {
    const r = { text: "5+ years of Python", terms: ["Python"], years: 5, matches: [m("A11", "Wrote a Python data loader", "direct" as const)] };
    expect(score(r, [project(["Wrote a Python data loader"])]).q).toMatchObject({ credit: 0.5, assessment: "transferable" });
    expect(score(r, [project(["Wrote a Python data loader"], { startDate: new Date("2020-01-01T00:00:00Z"), endDate: new Date("2026-01-01T00:00:00Z") })]).q.credit).toBe(1);
  });
  it("no evidence at all is still reported as no evidence", () => {
    const { q, report } = score({ text: "Fortran numerical code", terms: ["Fortran"] }, [project(["Wrote a Python data loader"])]);
    expect(q.assessment).toBe("unknown");
    expect(report.genuineGaps).toHaveLength(1);
  });
});

describe("gate wording", () => {
  it("only a contradicted requirement is called missing", () => {
    const { report } = score({ text: "Kubernetes operations", terms: ["Kubernetes"], matches: [m("A11", "monthly budget spreadsheet")] }, [project(["Maintained the monthly budget spreadsheet"])]);
    const view = reviewView({ ats: report, qualification: report.qualification, hiring: { score: 80 }, deterministicAts: { score: 90 } } as never)!;
    const a = assessQuality(view, DEFAULT_THRESHOLDS);
    expect(a.status).toBe("mandatory_unconfirmed");
    expect(a.mandatoryMissing).toMatchObject([{ reason: "needs_check" }]);
    expect(a.candidateGaps).toHaveLength(0);
    expect(a.needsChecking).toHaveLength(1);
  });
});

describe("analysis wording (fact check)", () => {
  const as = (involvement: "implemented" | "maintained" | "tested") => [{ involvement, ownership: "owner_confirmed" as const }];
  it("analysing is part of doing the work, not a claimed audit", () => {
    expect(checkAttribution("Analyzed a regional market and proposed growth strategies", as("implemented")).ok).toBe(true);
    expect(checkAttribution("Built a parser, analyzing its error rate", as("implemented")).ok).toBe(true);
  });
  it("stronger claims stay blocked", () => {
    expect(checkAttribution("Audited the payment system", as("implemented")).ok).toBe(false);
    expect(checkAttribution("Led the market analysis", as("implemented")).ok).toBe(false);
    expect(checkAttribution("Designed the market study", as("implemented")).ok).toBe(false);
    expect(checkAttribution("Analyzed the archive", as("maintained")).ok).toBe(false);
  });
});
