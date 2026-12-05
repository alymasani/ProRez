import { describe, expect, it } from "vitest";
import { analyzeResume } from "../ats/analyze";
import { assessWritingQuality } from "../ats/quality";
import { diffResumeVersions } from "./diff";
import { buildImprovements } from "./improvements";
import { baseResume } from "./master";
import { applyDecisions, type Proposal } from "./proposals";
import { sampleEvidence } from "./test-fixtures";

describe("diffResumeVersions", () => {
  it("identifies added skills, summary updates, new entries, and new or updated bullets across versions", () => {
    const ev = sampleEvidence();
    const prev = baseResume(ev, []);
    const curr = structuredClone(prev);

    curr.summary = { text: "Updated tailored summary focused on ETL automation and Python.", sourceIds: ["a1000000-0000-0000-0000-000000000001"], origin: "ai" };
    curr.skills.push({ group: "Cloud", items: ["Docker"] });
    // Modify existing bullet and add a genuinely new accomplishment with an unseen sourceId
    curr.entries[0].bullets[0] = { ...curr.entries[0].bullets[0], text: "Rewrote Python ETL jobs, cutting report latency to 15 seconds", origin: "ai" };
    curr.entries[0].bullets.push({ id: "b-new-1", text: "Engineered automated observability alerts across 4 regional data nodes", sourceIds: ["a9999999-0000-0000-0000-000000000099"], origin: "ai" });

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

  it("M14A A3: classifies rewritten bullets with regenerated IDs as rewritten (not added) via sourceIds, and detects merged, split, reordered, and removed bullets", () => {
    const ev = sampleEvidence();
    const prev = baseResume(ev, []);
    const exp = prev.entries[0];
    // Ensure entry has 3 distinct accomplishments
    prev.entries[0].bullets = [
      { id: "b-1", text: "Cut report generation time from 2 minutes to 15 seconds by rewriting Python ETL jobs", sourceIds: ["acc-1"], origin: "master" },
      { id: "b-2", text: "Built PostgreSQL dashboards used by 3 teams", sourceIds: ["acc-2"], origin: "master" },
      { id: "b-3", text: "Automated nightly schema validation checks across 12 tables", sourceIds: ["acc-3"], origin: "master" },
      { id: "b-4", text: "Maintained legacy CSV import scripts for internal analysts", sourceIds: ["acc-4"], origin: "master" },
    ];

    // 1. Rewritten bullet with fresh ID + same sourceId → rewritten (NOT added!)
    // 2. Merged bullet combining acc-2 and acc-3 → merged (NOT added!)
    // 3. acc-4 removed → removedBulletCount = 1
    // 4. Genuinely new bullet with acc-5 → added!
    const curr = structuredClone(prev);
    curr.entries[0].bullets = [
      { id: "b-fresh-1", text: "Rewrote Python ETL jobs to accelerate reporting 8x (2 min to 15 s)", sourceIds: ["acc-1"], origin: "ai" },
      { id: "b-fresh-merge", text: "Built PostgreSQL dashboards for 3 teams backed by automated nightly validation across 12 tables", sourceIds: ["acc-2", "acc-3"], origin: "ai" },
      { id: "b-fresh-new", text: "Documented onboarding runbooks for new data interns", sourceIds: ["acc-5"], origin: "ai" },
    ];
    const diff = diffResumeVersions(prev, curr);
    expect(diff.addedBulletIds).toEqual(["b-fresh-new"]);
    expect(diff.updatedBulletIds).toContain("b-fresh-1");
    expect(diff.mergedBulletIds).toEqual(["b-fresh-merge"]);
    expect(diff.removedBulletCount).toBe(1);
    expect(diff.items.some((i) => i.kind === "rewritten" && i.label === exp.title)).toBe(true);
    expect(diff.items.some((i) => i.kind === "merged" && i.label === exp.title)).toBe(true);
    expect(diff.items.some((i) => i.kind === "removed" && i.label === exp.title)).toBe(true);

    // Split bullet (1 prev → 2 curr sharing acc-1) + reordered unchanged bullets
    const splitCurr = structuredClone(prev);
    splitCurr.entries[0].bullets = [
      { id: "b-3", text: "Automated nightly schema validation checks across 12 tables", sourceIds: ["acc-3"], origin: "master" },
      { id: "b-2", text: "Built PostgreSQL dashboards used by 3 teams", sourceIds: ["acc-2"], origin: "master" },
      { id: "b-split-a", text: "Rewrote Python ETL pipeline to eliminate full-table scans", sourceIds: ["acc-1"], origin: "ai" },
      { id: "b-split-b", text: "Cut report generation latency from 2 minutes to 15 seconds", sourceIds: ["acc-1"], origin: "ai" },
      { id: "b-4", text: "Maintained legacy CSV import scripts for internal analysts", sourceIds: ["acc-4"], origin: "master" },
    ];
    const splitDiff = diffResumeVersions(prev, splitCurr);
    expect(splitDiff.splitBulletIds).toEqual(["b-split-a", "b-split-b"]);
    expect(splitDiff.addedBulletIds).toEqual([]);
    expect(splitDiff.reorderedBulletIds.length).toBeGreaterThan(0);
    expect(splitDiff.items.some((i) => i.kind === "split")).toBe(true);
    expect(splitDiff.items.some((i) => i.kind === "reordered")).toBe(true);
  });

  it("M14A A3: applyDecisions preserves stable bullet IDs when rewriting existing accomplishments", () => {
    const ev = sampleEvidence();
    const base = baseResume(ev, []);
    const exp = base.entries[0];
    const origId0 = exp.bullets[0].id;
    const origSource0 = exp.bullets[0].sourceIds;
    const proposal: Proposal = {
      changes: [{
        id: `bullets:${exp.experienceId}`,
        type: "bullets",
        title: `Bullets: ${exp.title}`,
        experienceId: exp.experienceId,
        section: exp.section === "projects" ? "projects" : "experience",
        before: exp.bullets.map((b) => b.text),
        after: ["Rewrote Python ETL pipeline for 8x faster report generation"],
        items: [{ text: "Rewrote Python ETL pipeline for 8x faster report generation", sourceIds: origSource0 }],
        rationale: "Lead with impact.",
        issues: [],
      }],
      gaps: [],
      dropped: [],
    };
    const next = applyDecisions(base, proposal, { [proposal.changes[0].id]: { accept: true } }, ev);
    const updatedExp = next.entries.find((e) => e.experienceId === exp.experienceId)!;
    expect(updatedExp.bullets[0].id).toBe(origId0);
    const diff = diffResumeVersions(base, next);
    expect(diff.addedBulletIds).toEqual([]);
    expect(diff.updatedBulletIds).toEqual([origId0]);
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
