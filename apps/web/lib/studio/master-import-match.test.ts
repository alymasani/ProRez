import { describe, expect, it } from "vitest";
import { matchExperience, parseMasterMarkdown, type EvidenceExperience, type ParsedEntry } from "./master";

const exp = (o: Partial<EvidenceExperience> & Pick<EvidenceExperience, "id" | "kind" | "title">): EvidenceExperience => ({
  organization: null, role: null, location: null, startDate: null, endDate: null, isCurrent: false, description: "", technologies: [], source: "imported", accomplishments: [], ...o,
});
const entry = (o: Partial<ParsedEntry> & Pick<ParsedEntry, "section" | "title">): ParsedEntry => ({ organization: "", dates: "", technologies: [], location: "", bullets: [], ...o });

const degree = exp({ id: "edu", kind: "education", title: "Bachelor of Science in Software Engineering, Minor in Mechatronics", organization: "University of Calgary" });
const cert = exp({ id: "cert", kind: "certification", title: "AWS Certified Cloud Practitioner", organization: "AWS" });

describe("importer: structural section context decides the match", () => {
  it("never files a university-affiliated engineering role under Education (SOAR)", () => {
    const soar = entry({ section: "experience", title: "Avionics Software Engineer", organization: "Student Organization of Aerospace Research (SOAR), University of Calgary" });
    expect(matchExperience(soar, [degree, cert])).toBeNull();
  });
  it("still matches the existing SOAR employment record by its own title and organisation", () => {
    const job = exp({ id: "job", kind: "employment", title: "Avionics Software Engineer", organization: "Student Organization of Aerospace Research (SOAR), University of Calgary" });
    const soar = entry({ section: "experience", title: "Avionics Software Engineer", organization: "Student Organization of Aerospace Research (SOAR), University of Calgary" });
    expect(matchExperience(soar, [degree, job])?.id).toBe("job");
  });
  it("does not let a student organisation or a university project steal the degree", () => {
    for (const e of [
      entry({ section: "experience", title: "Software Developer", organization: "University of Calgary Research Lab" }),
      entry({ section: "projects", title: "Cinema Ticketing App (ENSF 480)", organization: "University of Calgary" }),
      entry({ section: "experience", title: "Teaching Assistant", organization: "University of Calgary" }),
    ]) expect(matchExperience(e, [degree])).toBeNull();
  });
  it("matches a real education entry by institution, and a certification by title", () => {
    expect(matchExperience(entry({ section: "education", title: "University of Calgary", organization: "University of Calgary" }), [degree, cert])?.id).toBe("edu");
    expect(matchExperience(entry({ section: "education", title: "AWS Certified Cloud Practitioner" }), [degree, cert])?.id).toBe("cert");
  });
  it("an education entry never matches an employment record that mentions the institution", () => {
    const ta = exp({ id: "ta", kind: "employment", title: "Teaching Assistant", organization: "University of Calgary" });
    expect(matchExperience(entry({ section: "education", title: "University of Calgary", organization: "University of Calgary" }), [ta])).toBeNull();
  });
  it("parses the SOAR heading under Experience, with its bullets, not under Education", () => {
    const md = `# A B
+1 | a@b.c | Calgary, AB

## Education

### University of Calgary — Calgary, AB
*Bachelor of Science in Software Engineering* | Sep. 2022 – May 2027

## Experience

### Avionics Software Engineer — Student Organization of Aerospace Research (SOAR), University of Calgary
Calgary, AB | Oct. 2023 – Present

#### Flight software

- Developed an Unscented Kalman Filter for rocket altitude estimation
`;
    const p = parseMasterMarkdown(md);
    const soar = p.entries.find((e) => e.title === "Avionics Software Engineer");
    expect(soar?.section).toBe("experience");
    expect(soar?.bullets).toHaveLength(1);
    expect(p.entries.find((e) => e.section === "education")?.bullets).toHaveLength(0);
  });
});

import { importRef, planMisfiledRoleFix } from "./master-repair";
describe("safe correction of an already-misfiled record", () => {
  const md = `# A B
## Education
### University of Calgary — Calgary, AB
*BSc* | 2022 – 2027
## Experience
### Avionics Software Engineer — Student Organization of Aerospace Research (SOAR), University of Calgary
Calgary, AB | Oct. 2023 – Present
- Developed an Unscented Kalman Filter estimating rocket altitude
- Built flight data drivers over SPI
`;
  const acc = (id: string, text: string) => ({ id, text, verification: "needs_verification" as const, note: "", archived: false, position: 0 });
  it("plans moves only for bullets that sit under education, and creates the entry once", () => {
    const edu = exp({ id: "edu", kind: "education", title: "BSc", organization: "University of Calgary", accomplishments: [acc("a1", "Developed an Unscented Kalman Filter estimating rocket altitude"), acc("a2", "Built flight data drivers over SPI"), acc("a3", "Dean's list 2024")] });
    const plan = planMisfiledRoleFix(parseMasterMarkdown(md), [edu]);
    expect(plan.items).toHaveLength(1);
    expect(plan.items[0].moves.map((m) => m.accomplishmentId)).toEqual(["a1", "a2"]);
    expect(plan.items[0].targetExperienceId).toBeNull();
    expect(importRef(plan.items[0].entry)).toMatch(/^master-import:avionics software engineer/);
  });
  it("is a no-op once corrected, and reuses an existing record as the target", () => {
    const job = exp({ id: "job", kind: "employment", title: "Avionics Software Engineer", organization: "Student Organization of Aerospace Research (SOAR), University of Calgary", accomplishments: [acc("a1", "Developed an Unscented Kalman Filter estimating rocket altitude"), acc("a2", "Built flight data drivers over SPI")] });
    const edu = exp({ id: "edu", kind: "education", title: "BSc", organization: "University of Calgary", accomplishments: [acc("a3", "Dean's list 2024")] });
    expect(planMisfiledRoleFix(parseMasterMarkdown(md), [edu, job]).items).toHaveLength(0);
    const half = exp({ ...job, accomplishments: [] });
    const edu2 = exp({ ...edu, accomplishments: [acc("a1", "Developed an Unscented Kalman Filter estimating rocket altitude")] });
    expect(planMisfiledRoleFix(parseMasterMarkdown(md), [edu2, half]).items[0].targetExperienceId).toBe("job");
  });
});
