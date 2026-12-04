import { describe, expect, it } from "vitest";
import { analyzeResume } from "../ats/analyze";
import { assessWritingQuality } from "../ats/quality";
import { diffResumeVersions } from "./diff";
import { buildImprovements } from "./improvements";
import { baseResume } from "./master";
import { sampleEvidence } from "./test-fixtures";

describe("diffResumeVersions", () => {
  it("identifies added skills, summary updates, new entries, and new or updated bullets across versions", () => {
    const ev = sampleEvidence();
    const prev = baseResume(ev, []);
    const curr = structuredClone(prev);

    curr.summary = { text: "Updated tailored summary focused on ETL automation and Python.", sourceIds: ["a1000000-0000-0000-0000-000000000001"], origin: "ai" };
    curr.skills.push({ group: "Cloud", items: ["Docker"] });
    // Modify existing bullet and simulate AI regenerating another bullet with a fresh id
    curr.entries[0].bullets[0] = { ...curr.entries[0].bullets[0], text: "Rewrote Python ETL jobs, cutting report latency to 15 seconds", origin: "ai" };
    curr.entries[0].bullets.push({ id: "b-new-1", text: "Automated weekly Power BI refresh checks across 3 teams", sourceIds: ["a1000000-0000-0000-0000-000000000002"], origin: "ai" });

    const diff = diffResumeVersions(prev, curr);
    expect(diff.summaryChanged).toBe(true);
    expect(diff.addedSkills).toEqual(["Docker"]);
    expect(diff.skillsChanged).toBe(true);
    expect(diff.updatedBulletIds).toContain(curr.entries[0].bullets[0].id);
    expect(diff.addedBulletIds).toContain("b-new-1");
    // Unchanged bullets keep zero false highlights even if AI reassigns IDs
    expect(diff.addedBulletIds).not.toContain(curr.entries[0].bullets[1].id);
    expect(diff.changedSections).toEqual(expect.arrayContaining(["summary", "skills", "experience"]));
  });
});

describe("buildImprovements", () => {
  it("drops a safe verified skill recommendation once that skill is added to the résumé", () => {
    const ev = sampleEvidence();
    const base = baseResume(ev, []);
    // Strip PostgreSQL from the base skills so it becomes a safe deterministic recommendation
    const withoutPg = {
      ...base,
      skills: base.skills.map((g) => ({ ...g, items: g.items.filter((i) => i.toLowerCase() !== "postgresql") })),
      entries: base.entries.map((e) => ({
        ...e,
        technologies: e.technologies.replace(/PostgreSQL/gi, "SQL"),
        bullets: e.bullets.map((b) => ({ ...b, text: b.text.replace(/PostgreSQL/gi, "SQL") })),
      })),
    };
    const job = { description: "Required skills: Python and PostgreSQL experience for backend ETL.", qualifications: ["PostgreSQL"], company: "Northwind" };

    const beforeAts = analyzeResume({ resume: { content: withoutPg }, job, evidence: ev });
    const before = buildImprovements({ content: withoutPg, atsAnalysis: beforeAts, writingQuality: assessWritingQuality(withoutPg), evidence: ev });
    expect(before.safeSkills).toContain("PostgreSQL");
    expect(before.cards.some((c) => c.key === "safe:postgresql")).toBe(true);

    const withPg = {
      ...withoutPg,
      skills: [...withoutPg.skills, { group: "Databases", items: ["PostgreSQL"] }],
    };
    const afterAts = analyzeResume({ resume: { content: withPg }, job, evidence: ev });
    const after = buildImprovements({ content: withPg, atsAnalysis: afterAts, writingQuality: assessWritingQuality(withPg), evidence: ev });
    expect(after.safeSkills).not.toContain("PostgreSQL");
    expect(after.cards.some((c) => c.key === "safe:postgresql")).toBe(false);
  });
});
