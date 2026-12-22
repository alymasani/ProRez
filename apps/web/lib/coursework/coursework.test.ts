import { describe, expect, it } from "vitest";
import { buildSkillRecords, courseSchema, deriveCompetencies } from "./coursework";

const course = (over: Record<string, unknown>) => courseSchema.parse({ code: "ABCD 100", title: "Sample", status: "completed", descriptionSource: "official_calendar", ...over });

describe("coursework competencies", () => {
  it("quotes the supporting phrase and never invents frameworks", () => {
    const got = deriveCompetencies(course({ description: "Front-end and back-end development, relevant libraries and frameworks, cloud integration and CI/CD." }));
    expect(got.map((c) => c.skillId).sort()).toEqual(["backend", "ci", "cloud", "frontend"]);
    expect(got.find((c) => c.skillId === "ci")!.phrase).toBe("CI/CD");
  });
  it("derives nothing from a generic special-topics description", () => {
    expect(deriveCompetencies(course({ title: "Special Topics", description: "Current topics in software engineering." }))).toEqual([]);
  });
});

describe("coursework proposals", () => {
  const db = course({ code: "ABCD 200", description: "Structured Query Language (SQL).", projects: ["Class App"] });
  const future = course({ code: "ABCD 300", status: "registered", description: "Computer networks." });
  it("future courses never count toward coverage", () => {
    const p = buildSkillRecords([db, future], [], new Set());
    expect(p.find((x) => x.skillId === "networking")!.countsTowardCoverage).toBe(false);
    expect(p.find((x) => x.skillId === "sql")!.countsTowardCoverage).toBe(true);
  });
  it("separates course, academic, independent and professional evidence; unverified links add nothing", () => {
    const support = (experienceTitle: string, experienceKind: string, verified = true) => [{ skillId: "sql", experienceTitle, experienceKind, verified }];
    const depth = (s: ReturnType<typeof support>) => buildSkillRecords([db], s, new Set(["sql"]))[0].depth;
    expect(depth(support("Class App", "project"))).toBe("academic_implementation");
    expect(depth(support("Side App", "project"))).toBe("independent_project");
    expect(depth(support("Internship", "employment"))).toBe("professional");
    expect(depth(support("Internship", "employment", false))).toBe("coursework_exposure");
    expect(depth(support("Degree", "education"))).toBe("coursework_exposure");
  });
});

describe("coursework concepts and unified records", () => {
  const skills = (description: string, title = "Sample") => deriveCompetencies(course({ title, description })).map((c) => c.skillId).sort();
  it("recognises design, architecture and data concepts the description states", () => {
    expect(skills("Software architectures and design for non-functional software properties. Program comprehension skills including analysis of existing architectures."))
      .toEqual(["program-comprehension", "software-architecture", "software-design"]);
    expect(skills("Software development lifecycles. Systematic methods for designing large-scale software: abstraction, modularity, software modelling."))
      .toEqual(["sdlc", "software-design", "software-modelling"]);
    expect(skills("Large-scale data processing and algorithms, and analytics frameworks.")).toEqual(["data-analysis", "data-engineering", "data-structures"]);
    expect(skills("Wave motion, geometric and physical optics, and radiant energy transfer.")).toEqual([]);
  });
  it("keeps the strongest level and marks unverified text for confirmation", () => {
    const official = course({ description: "Structured Query Language (SQL)." });
    const unverified = course({ code: "ABCD 400", descriptionSource: "search_summary", description: "Computer networks." });
    const support = [{ skillId: "sql", experienceTitle: "Internship", experienceKind: "employment", verified: true }];
    const repo = [{ skillId: "sql", repos: ["me/app"], involvement: "authored", eligibility: "eligible" }, { skillId: "networking", repos: ["team/x"], involvement: "teammate", eligibility: "eligible" }];
    const [networking, sql] = buildSkillRecords([official, unverified], support, new Set(), repo);
    expect(sql).toMatchObject({ depth: "professional", certainty: "supported", repositories: ["me/app"] });
    const depthFrom = (name: string) => buildSkillRecords([official], [], new Set(), [{ skillId: "sql", repos: [name], involvement: "authored", eligibility: "eligible" }])[0].depth;
    expect(depthFrom("me/app")).toBe("independent_project");
    expect(depthFrom("me/ABCD-ENSF480-Project")).toBe("academic_implementation");
    expect(networking).toMatchObject({ depth: "coursework_exposure", certainty: "needs_confirmation", repositories: [] });
  });
});
