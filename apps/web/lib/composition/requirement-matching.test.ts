import { describe, expect, it } from "vitest";
import type { AtsContext, ValidatedRequirement } from "../intelligence/ats-context";
import { classifyTerm, mentionsTerm, requirementConstraints, showsConstraint, substantiveTerms, termMatch } from "../intelligence/requirement-terms";
import { richBenchmarkEvidence } from "../studio/benchmark-fixtures";
import { evidenceUnits, mapText } from "./evidence";
import { heuristicQuality } from "./quality";
import { matrixFromContext } from "./requirements";
import type { ResumeContent } from "../studio/content";
import type { CostModel } from "./compose";
import { reviseSkills } from "./pipeline";
import { POLICY_V3, rankSkills, type RankedSkill } from "./scoring";
import type { EvidenceUnit, RequirementMatch } from "./types";
import { WRITER_LEAN_MERGE_SYSTEM, WRITER_LEAN_SYSTEM, WRITER_PROMPT_VERSION, writerContractSpec } from "./writer";

// Requirements as the contextual interpretation returns them (terms mix objects, activities, seniority and constraints).
const vreq = (id: string, text: string, kind: ValidatedRequirement["kind"], terms: string[], over: Partial<ValidatedRequirement> = {}): ValidatedRequirement => ({
  id, text, importance: "mandatory", kind, terms, alternatives: [], years: null, known: true, grounded: true, matches: [], gap: null, uncertainty: null, action: null, ...over,
});
const ctxOf = (requirements: ValidatedRequirement[]) => ({ version: "t", interpretationKey: "i", key: "k", model: { provider: "t", model: "t", effort: null, label: "t" }, roleSummary: "", requirements, validation: { droppedMatches: 0, downgraded: 0, ungrounded: 0, droppedTerms: 0 }, reusedInterpretation: false, createdAt: "" }) as AtsContext;
const matrix = (reqs: ValidatedRequirement[]) => matrixFromContext(ctxOf(reqs), null, { roleFamily: "backend", seniority: "coop", hash: "h", concepts: [] });

const ev = richBenchmarkEvidence();
const base = evidenceUnits(ev)[0];
const unit = (text: string, entryKind = "experience"): EvidenceUnit => ({ ...base, id: `u-${text.length}`, text, entryKind, entryTechnologies: [] });
const match = (reqs: ValidatedRequirement[], text: string, id: string, entryKind?: string): RequirementMatch | undefined => {
  const u = unit(text, entryKind);
  const q = heuristicQuality(u.text, { entryKind: u.entryKind, technologies: [] });
  return mapText({ text, unit: u, matrix: matrix(reqs), quality: q }).find((m) => m.requirementId === id);
};

const BACKEND = vreq("R2", "Internship experience designing, developing, and launching backend systems at scale", "responsibility", ["internship experience", "designing", "developing", "launching", "backend systems", "at scale"]);
const DIST = vreq("R9", "Knowledge of distributed systems", "technology", ["distributed systems"]);
const KOTLIN = vreq("R3", "Experience with Kotlin", "technology", ["Kotlin"]);
const SENIORITY = vreq("R14", "Previous internship experience in software engineering", "responsibility", ["internship experience", "software engineering"]);

describe("term roles (one rule for composition and the contextual ATS)", () => {
  it("separates substantive objects from activities, seniority, evaluative words and constraints", () => {
    expect(substantiveTerms(BACKEND.terms)).toEqual(["backend systems"]);
    expect(classifyTerm("developing").role).toBe("activity");
    expect(classifyTerm("internship experience").role).toBe("generic");
    expect(classifyTerm("at scale").role).toBe("constraint");
    expect(classifyTerm("well tested")).toMatchObject({ core: "tested", strength: "weak" }); // the substance is testing; "well" is evaluative
    expect(classifyTerm("easily understood").role).not.toBe("substantive");
  });

  it("keeps aliases and multi-word concepts", () => {
    expect(classifyTerm("Amazon Web Services")).toMatchObject({ role: "substantive", strength: "strong" });
    expect(classifyTerm("AWS")).toMatchObject({ role: "substantive", strength: "strong" });
    expect(classifyTerm("distributed systems")).toMatchObject({ role: "substantive", strength: "strong" });
    expect(classifyTerm("REST APIs").role).toBe("substantive");
    expect(mentionsTerm("Deployed the service on AWS Lambda", "AWS")).toBe(true);
    expect(mentionsTerm("Built backend services in Go", "backend systems")).toBe(true);
    expect(mentionsTerm("Wrote Python scripts", "distributed systems")).toBe(false);
    expect(mentionsTerm("Coordinated a distributed team", "distributed systems")).toBe(false);
  });

  it("a lone unknown word is weak (at most contextual); constraints come from the requirement and its terms", () => {
    expect(termMatch("Reduced downtime during deploys", "downtime")).toBe("weak");
    expect(requirementConstraints(BACKEND.text, BACKEND.terms)).toEqual(["scale"]);
    expect(showsConstraint("Processed 2 million sensor measurements per run", "scale")).toBe(true);
    expect(showsConstraint("Built a desktop app for lab technicians", "scale")).toBe(false);
    expect(showsConstraint("Populated it with over 1,000 records", "scale")).toBe(false);
    expect(showsConstraint("Datasets on the order of one million measurement points", "scale")).toBe(true);
    expect(showsConstraint("Served 250,000 requests per day", "scale")).toBe(true);
    expect(showsConstraint("cut processing time from 2 m to 15 s", "scale")).toBe(false);
    expect(showsConstraint("an app with 2M users", "scale")).toBe(true);
  });

  it("the matrix keeps the posting's terms for display but matches only substantive ones", () => {
    const r = matrix([BACKEND]).requirements[0];
    expect(r.terms).toEqual(["backend systems"]);
    expect(r.sourceTerms).toEqual(BACKEND.terms);
    expect(r.constraints).toEqual(["scale"]);
    expect(r.conceptIds).toContain("backend");
    expect(r.conceptIds).not.toContain("systems"); // generic noun, not the systems-programming concept
  });
});

describe("requirement matching regressions (M17 requirement intelligence)", () => {
  it("developing a desktop app is not a scalable backend system", () => {
    const m = match([BACKEND], "Developing a C# desktop app that automates instrument calibration for lab technicians", "R2");
    expect(m?.relationship).not.toBe("direct");
    expect(m?.relationship ?? "none").not.toBe("contextual");
  });

  it("Python alone is not distributed systems", () => {
    const m = match([DIST], "Wrote Python scripts to clean experiment logs and plot results", "R9");
    expect(m).toBeUndefined();
  });

  it("a REST API is relevant backend capability, but not production scale", () => {
    const m = match([BACKEND], "Built REST API backend endpoints in Flask for a course-planning web app", "R2");
    expect(m).toBeDefined();
    expect(m!.relationship).not.toBe("direct");
    expect(m!.unmet).toEqual(["scale"]);
  });

  it("large datasets are transferable scalability and resource-management evidence", () => {
    const m = match([BACKEND], "Processed 2 million IMU measurements per flight with chunked loading, cutting memory use from 6 GB to 900 MB", "R2");
    expect(m).toMatchObject({ relationship: "transferable", basis: "constraint" });
  });

  it("mentoring interns is not internship seniority", () => {
    const m = match([SENIORITY], "Mentored three interns on code review practices", "R14");
    expect(m?.relationship ?? "none").not.toMatch(/^(direct|accepted_alternative|contextual)$/);
  });

  it("transferable evidence never satisfies a mandatory technology or credential", () => {
    const cert = vreq("R5", "AWS Certified Solutions Architect", "certification", ["AWS Certified Solutions Architect"]);
    expect(match([KOTLIN], "Built Android features in Java with large datasets of 3 million records", "R3")).toBeUndefined();
    expect(match([cert], "Deployed services on cloud VMs handling 10 million requests", "R5")).toBeUndefined();
    // The same constraint evidence still transfers to a responsibility.
    expect(match([BACKEND], "Built Android features in Java with large datasets of 3 million records", "R2")?.relationship).toBe("transferable");
  });

  it("a C++ driver is not backend or distributed-systems evidence", () => {
    expect(match([BACKEND, DIST], "Contributed to C++ ADC and analog front-end drivers communicating over SPI", "R2")).toBeUndefined();
    expect(match([BACKEND, DIST], "Contributed to C++ ADC and analog front-end drivers communicating over SPI", "R9")).toBeUndefined();
  });

  it("a real backend-at-scale bullet is still direct", () => {
    const m = match([BACKEND], "Designed backend services handling 5 million requests per day", "R2");
    expect(m?.relationship).toBe("direct");
    expect(m?.unmet).toBeUndefined();
  });
});

describe("skills after a provisional selection (v3 only)", () => {
  const cm = { sectionPx: 20, m: { skill: 14, skillLine: 14, skillCpl: 60 } } as unknown as CostModel;
  const content = (bullets: string[], tech = "") => ({ entries: [{ bullets: bullets.map((text) => ({ text })), technologies: tech }] }) as unknown as ResumeContent;
  const sk = (name: string, score: number, requirementIds: string[] = [], category = "devops"): RankedSkill => ({ name, category, score, requirementIds, basis: "accomplishment", affinity: 1 });

  it("an essential, supported technology stays ranked even when a bullet repeats it; other repeats are discounted", () => {
    const m = matrix([vreq("R5", "Experience with AWS, MySQL", "technology", ["AWS", "MySQL"])]);
    const evx = { ...ev, skills: [], experiences: [{ ...ev.experiences[0], technologies: ["MySQL", "Docker"], accomplishments: [{ ...ev.experiences[0].accomplishments[0], text: "Built MySQL schemas and Docker images", verification: "verified", archived: false }] }] } as typeof ev;
    const elig = new Set([evx.experiences[0].id]);
    const plain = rankSkills({ evidence: evx, matrix: m, candidates: [], eligibleEntryIds: elig });
    const onPage = rankSkills({ evidence: evx, matrix: m, candidates: [], eligibleEntryIds: elig, selectedText: "Built MySQL schemas and Docker images" });
    const s = (r: RankedSkill[], n: string) => r.find((x) => x.name === n)!.score;
    expect(s(onPage, "MySQL")).toBe(s(plain, "MySQL"));
    expect(s(onPage, "Docker")).toBeLessThan(s(plain, "Docker"));
  });

  it("replaces a repeated skill with an unshown relevant one within the same height, and keeps the original when nothing is better", () => {
    const original = [{ group: "Tools", items: ["Docker", "MySQL"] }];
    const rerank = () => [sk("MySQL", 0.9, ["R5"]), sk("Kubernetes", 0.6, ["R5"]), sk("Docker", 0.2)];
    const r = reviseSkills(content(["Shipped Docker images"]), original, rerank, cm, POLICY_V3);
    expect(r.revised).toBe(true);
    expect(r.after).toEqual(expect.arrayContaining(["MySQL", "Kubernetes"]));
    expect(r.after).not.toContain("Docker");
    expect(r.px.after).toBeLessThanOrEqual(r.px.before);
    const same = reviseSkills(content(["Shipped Docker images"]), original, () => [sk("Docker", 0.9, ["R1"]), sk("MySQL", 0.9, ["R5"])], cm, POLICY_V3);
    expect(same.revised).toBe(false);
    expect(same.after).toEqual(["Docker", "MySQL"]);
  });

  it("role-family affinity alone never justifies a revision (no padding)", () => {
    const original = [{ group: "Languages", items: ["Python", "Go"] }];
    const rerank = () => [sk("Python", 0.9, ["R3"]), sk("Go", 0.5), sk("Hamcrest", 0.5), sk("Prophet", 0.5), sk("MVVM", 0.5)];
    const r = reviseSkills(content(["Built Python services"]), original, rerank, cm, POLICY_V3);
    expect(r.revised).toBe(false);
    expect(r.after).toEqual(["Python", "Go"]);
  });

  it("never grows the section past its original estimated height", () => {
    const original = [{ group: "Tools", items: ["Go"] }];
    const many = Array.from({ length: 30 }, (_, i) => sk(`Tool${i}`, 0.5, ["R1"]));
    const r = reviseSkills(content([]), original, () => many, cm, POLICY_V3);
    expect(r.px.after).toBeLessThanOrEqual(r.px.before);
  });
});

describe("lean-merge writer contract (prepared, not run)", () => {
  it("differs from the lean contract only in the bank's consolidation rule, with its own version and the lean schema", () => {
    const lean = writerContractSpec("lean"), merge = writerContractSpec("lean-merge");
    expect(merge.version).toBe("m15-writer-lean-v2/writer-out-lean-v1");
    expect(merge.version).not.toBe(lean.version);
    expect(merge.schema).toBe(lean.schema);
    expect(WRITER_LEAN_MERGE_SYSTEM).toMatch(/complementary mechanisms of one accomplishment/);
    expect(WRITER_LEAN_MERGE_SYSTEM).toMatch(/cites every unit it uses/);
    expect(WRITER_LEAN_MERGE_SYSTEM).not.toMatch(/For every unit write one "standard" candidate/);
    const strip = (s: string) => s.split("\n").filter((l) => !/standard" candidate|Consolidate first/.test(l)).join("\n");
    expect(strip(WRITER_LEAN_MERGE_SYSTEM)).toBe(strip(WRITER_LEAN_SYSTEM));
    expect(writerContractSpec().version).toBe(WRITER_PROMPT_VERSION); // production default unchanged
  });
});
