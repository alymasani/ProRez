/** CL2 letter fact guard: clause classes, false positives seen in the CL-A baseline, and semantic misstatements. */
import { describe, expect, it } from "vitest";
import type { LetterContent } from "./content";
import { blocking, guardLetter, type GuardIssue } from "./facts";
import { classifyClause, stripRoleAndEmployer } from "./letter-claims";
import type { Evidence, EvidenceAccomplishment, EvidenceExperience } from "./master";
import { sampleEvidence } from "./test-fixtures";
import type { StructuredEvidence } from "../profile/types";

const S = (over: Partial<StructuredEvidence>): StructuredEvidence => ({
  contributionId: "c", claimIds: [], origin: "owner_entered", ownership: "owner_confirmed", ownershipBasis: null, involvement: "implemented", implementationStatus: "implemented",
  verifiedBy: "owner", metrics: [], technologies: [], competencies: [], problem: null, action: null, mechanism: null, outcome: null, validation: null, limitations: [], sources: [], ...over,
});
const acc = (id: string, text: string, structured?: StructuredEvidence): EvidenceAccomplishment => ({ id, text, verification: "verified", note: "", archived: false, position: 0, ...(structured ? { structured } : {}) });
const exp = (id: string, title: string, org: string, accs: EvidenceAccomplishment[], over: Partial<EvidenceExperience> = {}): EvidenceExperience => ({
  id, kind: "project", title, organization: org, role: null, location: null, startDate: null, endDate: null, isCurrent: false, description: "", technologies: [], source: "manual", accomplishments: accs, ...over,
});

const ID = {
  pipeline: "b0000000-0000-0000-0000-000000000001", flask: "b0000000-0000-0000-0000-000000000002", workflows: "b0000000-0000-0000-0000-000000000003",
  fusion: "b0000000-0000-0000-0000-000000000004", tests: "b0000000-0000-0000-0000-000000000005", team: "b0000000-0000-0000-0000-000000000006",
};
function evidence(): Evidence {
  const ev = sampleEvidence();
  ev.skills.push(
    { skillId: "go", name: "Go", category: "Languages", verification: "user_confirmed" },
    { skillId: "svelte", name: "Svelte", category: "Frontend", verification: "user_confirmed" },
    { skillId: "flask", name: "Flask", category: "Backend", verification: "user_confirmed" },
    { skillId: "freertos", name: "FreeRTOS", category: "Embedded", verification: "user_confirmed" },
  );
  ev.experiences.push(
    exp("e2000000-0000-0000-0000-000000000001", "Avionics Software Engineer", "Student Organization of Aerospace Research (SOAR)", [
      acc(ID.pipeline, "Built a locally hosted simulation pipeline in Go, Python, and Svelte on an on-premises server, letting propulsion and simulation teams replay historical flight data and run validation tests"),
      acc(ID.flask, "Built a Flask backend for load-cell calibration that exchanges real-time data with the GUI through a state machine"),
    ], { kind: "employment" }),
    exp("e2000000-0000-0000-0000-000000000002", "Software Developer Intern", "ATCO", [
      acc(ID.workflows, "Re-engineered Power Automate workflows into Power Platform solutions with single-responsibility child flows, cutting memory consumption from 2–3 GB to under 600 MB, processing time from about 2 minutes to 15 seconds, and my own bug-fixing turnaround from at least 3 hours to about 4–5 minutes",
        S({ metrics: [
          { name: "memory", unit: "GB", baselineLow: 2, baselineHigh: 3, resultLow: null, resultHigh: 0.6, qualifier: "at_most", originalText: "2–3 GB to under 600 MB", context: null, methodology: null, attribution: "personal" },
          { name: "bug-fix turnaround", unit: "min", baselineLow: 180, baselineHigh: null, resultLow: 4, resultHigh: 5, qualifier: "range", originalText: "at least 3 hours to about 4–5 minutes", context: "personal", methodology: null, attribution: "personal" },
        ] })),
    ], { kind: "employment" }),
    exp("e2000000-0000-0000-0000-000000000003", "ParaGuardian (Capstone)", "University of Calgary", [
      acc(ID.fusion, "Designing a sensor-fusion pipeline that combines Madgwick attitude estimation, barometric data and LiDAR to estimate ground clearance"),
      acc(ID.tests, "Wrote backend unit and integration tests and documented the test plan", S({ involvement: "tested" })),
    ]),
    exp("e2000000-0000-0000-0000-000000000004", "Hackathon App", "Hack Event", [acc(ID.team, "Built a full-stack platform where users post and complete local volunteer tasks")], { attribution: "team" }),
  );
  return ev;
}
const ev = evidence();
const letter = (paragraphs: [string, string[]][]): LetterContent => ({
  kind: "cover_letter", header: ev.header, date: "December 10, 2026", recipient: { company: "Acme", lines: [] }, greeting: "Dear Hiring Team,", closing: "Sincerely,", signature: "Sam Rivera", tone: "formal", length: "standard",
  paragraphs: paragraphs.map(([text, sourceIds], i) => ({ id: `p${i}`, text, sourceIds, origin: "ai" as const })),
});
const GDMSI = { title: "Junior – Intermediate Embedded Software Developer", company: "gdmsi", text: "Our team develops advanced communication and networking solutions for military vehicles. Familiarity with networking or communication systems and protocols." };
const RIVIAN = { title: "Data Engineering Intern - AI & Analytics (May - December 2027)", company: "Rivianvw", text: "Build Python and SQL pipelines for vehicle telemetry, fleet and manufacturing data." };
const kinds = (xs: GuardIssue[]) => xs.map((x) => x.kind);
const semantic = (xs: GuardIssue[]) => xs.filter((x) => x.review === "semantic").map((x) => x.kind);

describe("clause classification", () => {
  it("separates applicant claims from employer, role, future, learning and motivation statements", () => {
    expect(classifyClause("I built a Flask backend for load-cell calibration")).toBe("applicant_accomplishment");
    expect(classifyClause("I bring experience writing C++ that interfaces with hardware")).toBe("applicant_qualification");
    expect(classifyClause("your team develops communication and networking systems")).toBe("employer_activity");
    expect(classifyClause("the posting asks for familiarity with networking protocols")).toBe("job_requirement");
    expect(classifyClause("I would apply the same reasoning to fleet data")).toBe("future_contribution");
    expect(classifyClause("I want to deepen my understanding of networking protocols")).toBe("learning_objective");
    expect(classifyClause("What draws me to this work is real-time control")).toBe("applicant_motivation");
    // A capability stated in future form is still a claim about the applicant.
    expect(classifyClause("I would bring my Kubernetes expertise to the team")).toBe("applicant_qualification");
  });
  it("strips the role title despite dash variants, a dropped parenthetical and a trailing 'role'", () => {
    expect(stripRoleAndEmployer("For the Data Engineering Intern – AI & Analytics role at Rivianvw", RIVIAN.title, RIVIAN.company)).not.toMatch(/data engineering/i);
  });
});

describe("CL-A false positives are gone", () => {
  it("'networking' in GDMSI's team description is not an applicant skill claim", () => {
    const l = letter([["I would welcome the opportunity to discuss how my embedded development experience could support your team's work on communication and networking systems for military vehicles.", []]]);
    expect(kinds(blocking(guardLetter(l, ev, GDMSI)))).not.toContain("unsupported_skill");
  });
  it("'data engineering' in the Rivian–VW job title is not an applicant skill claim", () => {
    const l = letter([["For the Data Engineering Intern – AI & Analytics role at Rivian and Volkswagen Group Technologies, I bring experience building Python tools.", []]]);
    expect(kinds(blocking(guardLetter(l, ev, RIVIAN)))).not.toContain("unsupported_skill");
  });
  it("still blocks a skill the applicant claims without evidence, even in future form", () => {
    const l = letter([["I would bring my networking protocol expertise to your team.", []]]);
    expect(kinds(blocking(guardLetter(l, ev, GDMSI)))).toContain("unsupported_skill");
  });
  it("'wrote … tests' is testing work, not an implementation claim", () => {
    const l = letter([["On a team project, I wrote backend unit and integration tests and documented the test plan.", [ID.tests]]]);
    expect(kinds(blocking(guardLetter(l, ev, RIVIAN)))).not.toContain("attribution_mismatch");
  });
});

describe("semantic misstatements are caught or sent to review", () => {
  it("SOAR's propulsion and simulation groups are not 'two student rocketry teams'", () => {
    const l = letter([["I built a Python pipeline that made historical flight data available for replay and validation by two student rocketry teams.", [ID.pipeline]]]);
    expect(semantic(guardLetter(l, ev, RIVIAN))).toContain("scope_mismatch");
    const ok = letter([["I built a simulation pipeline that let the propulsion and simulation teams replay historical flight data; both groups used it for validation tests.", [ID.pipeline]]]);
    expect(kinds(guardLetter(ok, ev, RIVIAN))).not.toContain("scope_mismatch");
  });
  it("a Go/Python/Svelte pipeline is not 'Python-based'", () => {
    const l = letter([["I built a Python-based pipeline that replays historical flight data for validation tests.", [ID.pipeline]]]);
    expect(semantic(guardLetter(l, ev, RIVIAN))).toContain("technology_scope");
    const ok = letter([["I built a pipeline in Go, Python, and Svelte that replays historical flight data for validation tests.", [ID.pipeline]]]);
    expect(kinds(guardLetter(ok, ev, RIVIAN))).not.toContain("technology_scope");
  });
  it("team work worded as sole ownership is blocked", () => {
    const l = letter([["At a hackathon, I built a full-stack platform where users post and complete local volunteer tasks.", [ID.team]]]);
    expect(kinds(blocking(guardLetter(l, ev, RIVIAN)))).toContain("attribution_mismatch");
    const ok = letter([["At a hackathon, I contributed to a full-stack platform our team built, where users post and complete local volunteer tasks.", [ID.team]]]);
    expect(kinds(blocking(guardLetter(ok, ev, RIVIAN)))).not.toContain("attribution_mismatch");
  });
  it("in-progress work stated as finished is blocked", () => {
    const l = letter([["I implemented a sensor-fusion pipeline that combines Madgwick attitude estimation, barometric data and LiDAR to estimate ground clearance.", [ID.fusion]]]);
    expect(kinds(blocking(guardLetter(l, ev, GDMSI)))).toContain("status_mismatch");
    const ok = letter([["I am designing a sensor-fusion pipeline that combines Madgwick attitude estimation, barometric data and LiDAR to estimate ground clearance.", [ID.fusion]]]);
    expect(kinds(blocking(guardLetter(ok, ev, GDMSI)))).not.toContain("status_mismatch");
  });
  it("'under 600 MB' keeps its bound", () => {
    const keep = letter([["At ATCO, I re-engineered Power Automate workflows; memory consumption fell from 2–3 GB to under 600 MB.", [ID.workflows]]]);
    expect(kinds(blocking(guardLetter(keep, ev, RIVIAN)))).not.toContain("bound_mismatch");
    const exact = letter([["At ATCO, I re-engineered Power Automate workflows, cutting memory consumption from 2–3 GB to 600 MB.", [ID.workflows]]]);
    expect(kinds(blocking(guardLetter(exact, ev, RIVIAN)))).toContain("bound_mismatch");
    const flipped = letter([["At ATCO, I re-engineered Power Automate workflows, cutting memory consumption from 2–3 GB to over 600 MB.", [ID.workflows]]]);
    expect(kinds(blocking(guardLetter(flipped, ev, RIVIAN)))).toContain("bound_mismatch");
  });
  it("a personal bug-fixing improvement is not a team or organization result", () => {
    const l = letter([["At ATCO, I re-engineered the workflows so the team's bug-fixing turnaround fell from at least 3 hours to about 4–5 minutes.", [ID.workflows]]]);
    expect(kinds(blocking(guardLetter(l, ev, RIVIAN)))).toContain("scope_inflation");
    const ok = letter([["At ATCO, I re-engineered the workflows, and my own bug-fixing turnaround fell from at least 3 hours to about 4–5 minutes.", [ID.workflows]]]);
    expect(kinds(blocking(guardLetter(ok, ev, RIVIAN)))).not.toContain("scope_inflation");
  });
  it("the ATCO redesign's three outcomes, stated accurately, pass", () => {
    const l = letter([["At ATCO, I re-engineered Power Automate workflows into Power Platform solutions with single-responsibility child flows. Processing time fell from about 2 minutes to 15 seconds, memory consumption from 2–3 GB to under 600 MB, and my own bug-fixing turnaround from at least 3 hours to about 4–5 minutes.", [ID.workflows]]]);
    expect(blocking(guardLetter(l, ev, RIVIAN))).toEqual([]);
  });
});

describe("motivation and employer claims", () => {
  it("unconfirmed motivation needs review; a confirmed one passes; invented personal history blocks", () => {
    const l = letter([["What draws me to this role is real-time embedded control under tight resource budgets.", []]]);
    expect(semantic(guardLetter(l, ev, GDMSI))).toContain("unsupported_motivation");
    expect(kinds(guardLetter(l, ev, GDMSI, { motivations: ["I enjoy real-time embedded control work where resource budgets are tight"] }))).not.toContain("unsupported_motivation");
    const invented = letter([["I have always dreamed of working on military vehicles since I was a child.", []]]);
    expect(kinds(blocking(guardLetter(invented, ev, GDMSI)))).toContain("unsupported_motivation");
  });
  it("a technology attributed to the employer must come from the posting", () => {
    const l = letter([["Your team builds its vehicle networks on Kubernetes.", []]]);
    expect(semantic(guardLetter(l, ev, GDMSI))).toContain("employer_claim");
    const ok = letter([["Your team develops communication and networking solutions for military vehicles.", []]]);
    expect(kinds(guardLetter(ok, ev, GDMSI))).not.toContain("employer_claim");
  });
});
