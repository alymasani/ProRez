import { describe, expect, it } from "vitest";
import { applyResumePresentationRules } from "./presentation";
import { guardResume } from "./facts";
import { resumeBlocks, blocksText } from "./render";
import { assembleFreshResume } from "../intelligence/fresh-generation";
import type { ResumeContent } from "./content";
import type { Evidence } from "./master";

function sampleResume(): ResumeContent {
  return {
    kind: "resume",
    header: {
      name: "Sam Rivera",
      headline: "",
      email: "sam@example.test",
      phone: "+1 403 555 0100",
      location: "Calgary, AB",
      links: [{ label: "GitHub", url: "github.com/sam-example" }],
    },
    summary: { text: "", sourceIds: [], origin: "master" },
    skills: [
      { group: "Languages", items: ["Python", "TypeScript"] },
      { group: "Backend & Databases", items: ["PostgreSQL", "Flask"] },
    ],
    entries: [
      {
        experienceId: "exp-edu",
        section: "education",
        title: "BSc Software Engineering, Minor in Mechatronics",
        organization: "University of Calgary",
        location: "Calgary, AB",
        dates: "Sep. 2022 – Jan. 2028 (expected)",
        technologies: "",
        bullets: [{ id: "b-coop", text: "Co-op program, Schulich School of Engineering", sourceIds: [], origin: "master" }],
      },
      {
        experienceId: "exp-cert",
        section: "education",
        title: "AWS Certified Cloud Practitioner",
        organization: "Amazon Web Services",
        location: "",
        dates: "2024",
        technologies: "AWS",
        bullets: [],
      },
      {
        experienceId: "exp-work",
        section: "experience",
        title: "Software Developer Intern",
        organization: "Example Corp",
        location: "Calgary, AB",
        dates: "May 2025 – Aug. 2026",
        technologies: "Python, PostgreSQL",
        bullets: [
          { id: "b1", text: "Built backend job queue.", sourceIds: [], origin: "ai" },
          { id: "b2", text: "Reduced query latency by 40%.", sourceIds: [], origin: "ai" },
        ],
      },
      {
        experienceId: "exp-capstone",
        section: "experience",
        title: "Capstone Platform",
        organization: "University of Calgary",
        location: "Calgary, AB",
        dates: "Sep. 2026 – Present",
        technologies: "SQLite, TLS",
        bullets: [
          { id: "b3", text: "Implemented transactional alert queue.", sourceIds: [], origin: "ai" },
          { id: "b4", text: "Added HMAC device authentication.", sourceIds: [], origin: "ai" },
        ],
      },
      {
        experienceId: "exp-proj",
        section: "projects",
        title: "Ticket App",
        organization: "",
        location: "",
        dates: "Nov. 2024 – Dec. 2024",
        technologies: "Java, Spring Boot",
        bullets: [
          { id: "b5", text: "Built seat booking API.", sourceIds: [], origin: "ai" },
          { id: "b6", text: "Integrated Stripe checkout.", sourceIds: [], origin: "ai" },
        ],
      },
    ],
    awards: [],
    sectionOrder: ["experience", "projects", "skills", "education"],
    pageLimit: 1,
  };
}

describe("applyResumePresentationRules", () => {
  it("enforces Education -> Experience -> Projects -> Skills, inline Dean's List, removes co-op bullet, moves AWS cert to Technical Skills, and preserves adaptive Experience placement", () => {
    const out = applyResumePresentationRules(sampleResume(), {
      experiences: [
        {
          id: "exp-edu",
          kind: "education",
          title: "BSc Software Engineering, Minor in Mechatronics",
          organization: "University of Calgary",
          location: "Calgary, AB",
          dates: "",
          isCurrent: true,
          technologies: [],
          accomplishments: [
            { id: "a1", text: "Expected May 2027 | GPA: 3.6 | Dean's List", verification: "verified", tags: [] },
            { id: "a2", text: "Co-op program, Schulich School of Engineering", verification: "verified", tags: [] },
          ],
        },
        {
          id: "exp-cert",
          kind: "certification",
          title: "AWS Certified Cloud Practitioner",
          organization: "Amazon Web Services",
          location: "",
          dates: "2024",
          isCurrent: false,
          technologies: ["AWS"],
          accomplishments: [],
        },
        {
          id: "exp-capstone",
          kind: "project",
          title: "Capstone Platform",
          organization: "University of Calgary",
          location: "Calgary, AB",
          dates: "",
          isCurrent: true,
          technologies: ["SQLite", "TLS"],
          accomplishments: [],
        },
      ] as never,
      awards: [],
    });

    expect(out.sectionOrder).toEqual(["education", "experience", "projects", "skills"]);

    const edu = out.entries.filter((e) => e.section === "education");
    expect(edu).toHaveLength(1);
    expect(edu[0]?.title).toBe("BSc Software Engineering, Minor in Mechatronics | Dean's List");
    expect(edu[0]?.bullets).toHaveLength(0);

    // Adaptive placement preserved: exp-capstone stays in experience even though Master Profile kind is "project".
    const exp = out.entries.filter((e) => e.section === "experience");
    expect(exp.map((e) => e.experienceId)).toEqual(["exp-work", "exp-capstone"]);

    // AWS Certified Cloud Practitioner moved to Technical Skills -> Certifications.
    const certGroup = out.skills.find((g) => g.group === "Certifications");
    expect(certGroup?.items).toEqual(["AWS Certified Cloud Practitioner"]);

    const rendered = blocksText(resumeBlocks(out));
    expect(rendered).toContain("BSc Software Engineering, Minor in Mechatronics | Dean's List");
    expect(rendered).not.toContain("Co-op program");
    expect(rendered).not.toContain("Schulich School of Engineering");
    expect(rendered).toContain("Certifications: AWS Certified Cloud Practitioner");
  });

  it("assembleFreshResume deterministically overrides AI sectionOrder=['experience','projects','skills','education'], preserves Dean's List, removes co-op bullet, and passes guardResume", () => {
    const evidence: Evidence = {
      hash: "ev-hash",
      header: {
        name: "Sam Rivera",
        headline: "",
        email: "sam@example.test",
        phone: "+1 403 555 0100",
        location: "Calgary, AB",
        links: [{ label: "GitHub", url: "github.com/sam-example" }],
      },
      summary: "",
      letterPreferences: {},
      awards: [],
      skills: [{ skillId: "java", name: "Java", category: "languages", verification: "user_confirmed" }],
      experiences: [
        {
          id: "exp-edu",
          kind: "education",
          title: "BSc Software Engineering, Minor in Mechatronics",
          organization: "University of Calgary",
          role: null,
          location: "Calgary, AB",
          startDate: new Date("2022-09-01T00:00:00Z"),
          endDate: new Date("2028-01-31T00:00:00Z"),
          isCurrent: true,
          description: "",
          technologies: [],
          source: "imported",
          attribution: "personal",
          accomplishments: [
            { id: "a-dean", text: "Expected May 2027 | GPA: 3.6 | Dean's List", verification: "verified", archived: false, note: null, tags: [] },
            { id: "a-coop", text: "Co-op program, Schulich School of Engineering", verification: "verified", archived: false, note: null, tags: [] },
          ],
        },
        {
          id: "exp-cert",
          kind: "certification",
          title: "AWS Certified Cloud Practitioner",
          organization: "Amazon Web Services",
          role: null,
          location: null,
          startDate: new Date("2024-01-01T00:00:00Z"),
          endDate: new Date("2024-12-31T00:00:00Z"),
          isCurrent: false,
          description: "",
          technologies: ["AWS"],
          source: "imported",
          attribution: "personal",
          accomplishments: [],
        },
        {
          id: "exp-work",
          kind: "employment",
          title: "Software Developer Intern",
          organization: "Example Corp",
          role: "Software Developer Intern",
          location: "Calgary, AB",
          startDate: new Date("2025-05-01T00:00:00Z"),
          endDate: new Date("2026-08-31T00:00:00Z"),
          isCurrent: false,
          description: "",
          technologies: ["Java"],
          source: "imported",
          attribution: "personal",
          accomplishments: [
            { id: "a-w1", text: "Built Java backend APIs for checkout processing", verification: "verified", archived: false, note: null, tags: [] },
          ],
        },
      ],
    } as unknown as Evidence;

    const aliases = {
      toId: new Map([["E1", "exp-work"], ["A1", "a-w1"]]),
      toAlias: new Map([["exp-work", "E1"], ["a-w1", "A1"]]),
    };

    const assembled = assembleFreshResume(
      {
        strategy: { roleFocus: "Backend", lead: ["A1"], excluded: [], spacePlan: "1 page", risks: [] },
        summary: { include: false, text: null, sources: [], reason: "Omit" },
        // AI tries to put education at the bottom (the exact Capital One regression):
        sectionOrder: ["experience", "projects", "skills", "education"],
        entries: [{ entry: "E1", reason: "Relevant", technologies: ["Java"], bullets: [{ text: "Built Java backend APIs for checkout processing", sources: ["A1"] }] }],
        skills: [{ group: "Languages", items: ["Java"] }],
        awards: [],
        gaps: [],
        reserves: [],
      },
      evidence,
      aliases,
      1,
    );

    expect(assembled.ok).toBe(true);
    if (!assembled.ok) return;
    expect(assembled.content.sectionOrder).toEqual(["education", "experience", "skills"]);
    const edu = assembled.content.entries.filter((e) => e.section === "education");
    expect(edu).toHaveLength(1);
    expect(edu[0]?.title).toBe("BSc Software Engineering, Minor in Mechatronics | Dean's List");
    expect(edu[0]?.bullets).toHaveLength(0);
    expect(assembled.content.skills.find((g) => g.group === "Certifications")?.items).toEqual(["AWS Certified Cloud Practitioner"]);
    expect(guardResume(assembled.content, evidence)).toEqual([]);
  });
});
