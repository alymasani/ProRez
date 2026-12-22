import { describe, expect, it } from "vitest";
import { buildProposals, courseSchema, deriveCompetencies } from "./coursework";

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
    const p = buildProposals([db, future], [], new Set());
    expect(p.find((x) => x.skillId === "networking")!.countsTowardCoverage).toBe(false);
    expect(p.find((x) => x.skillId === "sql")!.countsTowardCoverage).toBe(true);
  });
  it("separates course, academic, independent and professional evidence; unverified links add nothing", () => {
    const support = (experienceTitle: string, experienceKind: string, verified = true) => [{ skillId: "sql", experienceTitle, experienceKind, verified }];
    const depth = (s: ReturnType<typeof support>) => buildProposals([db], s, new Set(["sql"]))[0].depth;
    expect(depth(support("Class App", "project"))).toBe("academic_implementation");
    expect(depth(support("Side App", "project"))).toBe("independent_project");
    expect(depth(support("Internship", "employment"))).toBe("professional");
    expect(depth(support("Internship", "employment", false))).toBe("coursework_exposure");
    expect(depth(support("Degree", "education"))).toBe("coursework_exposure");
  });
});
