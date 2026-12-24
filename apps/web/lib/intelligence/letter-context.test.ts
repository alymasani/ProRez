import { describe, expect, it } from "vitest";
import type { Evidence, EvidenceAccomplishment, EvidenceExperience } from "../studio/master";
import type { StructuredEvidence } from "../profile/types";
import { TEAM_ATTRIBUTION_NOTE } from "./eligibility";
import { interpretJob } from "./job";
import { letterEvidence, letterJob, letterPosting, reviewSelection } from "./letter-context";

const st = (o: Partial<StructuredEvidence>): StructuredEvidence => ({ contributionId: "c", claimIds: [], origin: "owner", ownership: "owner_confirmed", ownershipBasis: null, involvement: "implemented", implementationStatus: "implemented", verifiedBy: "owner", metrics: [], technologies: [], competencies: [], problem: null, action: null, mechanism: null, outcome: null, validation: null, limitations: [], sources: [], ...o }) as unknown as StructuredEvidence;
const acc = (id: string, text: string, o: Partial<EvidenceAccomplishment> = {}): EvidenceAccomplishment => ({ id, text, verification: "verified", note: "", archived: false, position: 0, ...o });
const exp = (id: string, title: string, accomplishments: EvidenceAccomplishment[], o: Partial<EvidenceExperience> = {}): EvidenceExperience => ({ id, kind: "project", title, organization: null, role: null, location: null, startDate: null, endDate: null, isCurrent: false, description: "", technologies: [], source: "manual", accomplishments, ...o });
const evidence = (experiences: EvidenceExperience[]): Evidence => ({ userId: "u", header: { name: "Sam Rivera" }, summary: "", awards: [], experiences, skills: [{ skillId: "python", name: "Python", category: "lang", verification: "user_confirmed" }, { skillId: "go", name: "Go", category: "lang", verification: "user_confirmed" }], letterPreferences: {}, hash: "h" }) as unknown as Evidence;

const SAME = "TypeScript with a shared queue.";
const EV = evidence([
  exp("x1", "Tool", [
    acc("a1", "Built the importer in 3 weeks with Python", { structured: st({ mechanism: SAME, limitations: ["Users unconfirmed"], technologies: [{ skillId: "python", name: "Python", role: "" }, { skillId: "go", name: "Go", role: "" }], metrics: [{ originalText: "3 weeks", qualifier: "exact" }, { originalText: "about 40%", qualifier: "approx" }] as never }) }),
    acc("a2", "Designed the scheduler", { structured: st({ involvement: "designed" as never, implementationStatus: "unknown" as never, mechanism: SAME }) }),
    acc("a3", "Hidden", { verification: "unverified" }),
  ]),
  exp("x2", "Group app", [acc("a4", "Wrote PostgreSQL migrations", { verification: "needs_verification" }), acc("a5", "Drew the logo")], { attribution: "team", description: `${TEAM_ATTRIBUTION_NOTE} Course project.` }),
]);

describe("letterEvidence", () => {
  const r = letterEvidence(EV);
  it("keeps every eligible item, its scope and its limits, and says repeated things once", () => {
    expect(r.items).toBe(4);
    expect(r.text).not.toContain("Hidden");
    expect(r.text).not.toMatch(/start the bullet/);
    expect(r.text).toMatch(/A1: Built the importer in 3 weeks with Python \{done \| figures: "about 40%" approx \| uses: Go \| mechanism: TypeScript with a shared queue\. \| limits: Users unconfirmed\}/);
    expect(r.text).toMatch(/A2: Designed the scheduler \{designed, status unknown \| mechanism: as A1\}/);
    expect(r.text).toMatch(/A3: Wrote PostgreSQL migrations \[verify\]/);
    expect(r.text).toMatch(/E2 \| project \| Group app \| TEAM WORK\n {2}context: Course project\./);
  });
  it("keeps full-record aliases in a subset, and never drops limits from a brief item", () => {
    const sub = letterEvidence(EV, { only: new Set(["a1", "a4"]), brief: new Set(["a1"]), mark: (id) => (id === "a4" ? " (cited)" : ""), skillsIn: "I write Python." });
    expect(sub.aliases.toId.get("A3")).toBe("a4");
    expect(sub.aliases.toId.has("A2")).toBe(false);
    expect(sub.text).toMatch(/A1: [^\n]*limits: Users unconfirmed/);
    expect(sub.text).not.toContain("mechanism:");
    expect(sub.text).toMatch(/A3: Wrote PostgreSQL migrations \[verify\] \(cited\)/);
    expect(sub.text).toMatch(/\(1 of 2\): Python$/m);
  });
});

describe("reviewSelection", () => {
  const job = { title: "Developer", company: "Co", description: "Requirements:\n- Experience with PostgreSQL\n- Experience with Python", qualifications: [], responsibilities: [] };
  it("adds the strongest unused items, those covering an uncovered requirement first", () => {
    const s = reviewSelection(EV, new Set(["a1"]), "I built an importer.", interpretJob(job), job.description, 1);
    expect([...s.cited]).toEqual(["a1"]);
    expect([...s.alternatives]).toEqual(["a4"]);
  });
  it("an entry cited as a whole brings the items closest to the letter", () => {
    const s = reviewSelection(EV, new Set(["exp:x2"]), "I wrote the migrations.", interpretJob(job), job.description, 0);
    expect([...s.entries]).toEqual(["x2"]);
    expect(s.cited.has("a4")).toBe(true);
  });
});

describe("letterPosting", () => {
  const work = Array.from({ length: 14 }, (_, i) => `- Build and maintain the services that our customers rely on in area ${i}, with tests and reviews.`).join("\n");
  it("removes boilerplate sections and resumes at the next real heading", () => {
    const t = letterPosting(`What you will do\n${work}\nBenefits\n- Dental and medical cover\n- Free parking\nSecurity Requirements\nYou must obtain a security clearance.\nEqual Opportunity\nWe hire without regard to race, religion or citizenship.\nWho you are\n- Currently enrolled in a degree`);
    expect(t).toContain("security clearance");
    expect(t).toContain("Currently enrolled in a degree");
    expect(t).not.toMatch(/parking|without regard/i);
    expect(t.match(/^- Build and maintain/gm)).toHaveLength(14);
  });
  it("keeps an eligibility condition found inside a dropped section", () => {
    expect(letterPosting(`The role\n${work}\nBenefits\n- Free parking\n- You must be eligible to work in Canada.`)).toContain("eligible to work in Canada");
  });
  it("changes nothing when little would remain", () => {
    const d = "Benefits\nWe build tools for farmers and you will write the software that runs them.";
    expect(letterPosting(d)).toBe(d);
  });
  it("sends list items only when the description does not have them", () => {
    const j = letterJob({ id: "j", title: "T", company: "C", description: `The role\n${work}`, qualifications: ["Build and maintain the services that our customers rely on in area 1, with tests and reviews.", "Speaks Dutch"], responsibilities: [], hash: "h", locations: "", postingUrl: null } as never);
    expect(j.qualifications).toEqual(["Speaks Dutch"]);
  });
});
