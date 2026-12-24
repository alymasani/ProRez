import { describe, expect, it } from "vitest";
import type { ResumeContent } from "./content";
import { mostRecentFirst } from "./presentation";
import { skillRow, toSkillRows } from "./skill-rows";

describe("Technical Skills rows (owner format)", () => {
  it("replaces the writer's own groups with the four rows, longest first, and keeps certifications last", () => {
    const rows = toSkillRows([
      { group: "Certifications", items: ["AWS Certified Cloud Practitioner"] },
      { group: "Data & Analytics", items: ["Power BI", "SQL", "Python", "Microsoft Excel", "Pandas", "scikit-learn", "Adobe Analytics"] },
      { group: "Business Applications", items: ["Power Automate", "SharePoint"] },
      { group: "Databases & Testing", items: ["PostgreSQL", "Relational database design", "Automated testing", "pytest", "python"] },
    ]);
    expect(rows).toEqual([
      { group: "Developer Tools", items: ["Power BI", "Microsoft Excel", "Adobe Analytics", "Power Automate", "SharePoint", "PostgreSQL"] },
      { group: "Languages", items: ["SQL", "Python"] },
      { group: "Libraries", items: ["Pandas", "scikit-learn"] },
      { group: "Frameworks", items: ["pytest"] },
      { group: "Certifications", items: ["AWS Certified Cloud Practitioner"] },
    ]);
    expect(toSkillRows(rows)).toEqual(rows);
  });
  it("gives practices no row and unknown products the tools row", () => {
    for (const s of ["Kalman filtering", "Unit testing", "Statistical analysis", "Machine learning", "Embedded systems"]) expect(skillRow(s)).toBeNull();
    for (const s of ["LabJack", "STM32H7", "REST APIs", "GitHub Actions", "Continuous integration"]) expect(skillRow(s)).toBe("Developer Tools");
  });
});

describe("Experience order (owner format)", () => {
  it("puts current roles first, newest start first, then by end date, and leaves other sections in place", () => {
    const e = (title: string, dates: string, section = "experience") => ({ title, dates, section });
    const entries = [
      e("Degree", "Sep. 2022 – Jan. 2028 (expected)", "education"), e("Co-op", "May 2025 – Aug. 2026"), e("Intern", "Jul. 2024 – Sep. 2024"),
      e("Team", "Oct. 2023 – Present"), e("Undated", ""), e("Capstone", "Sep. 2026 – Present"), e("App", "2024", "projects"),
    ] as unknown as ResumeContent["entries"];
    expect(mostRecentFirst(entries).map((x) => x.title)).toEqual(["Degree", "Capstone", "Team", "Co-op", "Intern", "Undated", "App"]);
  });
});
