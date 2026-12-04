import { describe, expect, it } from "vitest";
import type { ResumeContent } from "./content";
import { estimatePages, fitResumeToPages } from "./fit";
import { baseResume } from "./master";
import { TEMPLATE_IDS } from "./render";
import { largeEvidence, sampleEvidence } from "./test-fixtures";

const bullets = (c: ResumeContent) => c.entries.reduce((n, e) => n + e.bullets.length, 0);

describe("page fitting", () => {
  it.each(TEMPLATE_IDS)("%s: the base résumé from a large master record is estimated to fit one page", (template) => {
    const r = baseResume(largeEvidence(template), []);
    expect(estimatePages(r, template)).toBe(1);
    // Caps alone would allow 4×4 job bullets + 3×3 project bullets.
    expect(bullets(r)).toBeLessThan(25);
    for (const e of r.entries.filter((x) => x.section === "experience")) expect(e.bullets.length).toBeGreaterThanOrEqual(2);
  });

  it("keeps the 2-page limit when asked for two pages", () => {
    const r = baseResume(largeEvidence(), [], 2);
    expect(estimatePages(r)).toBeLessThanOrEqual(2);
  });

  it("does not trim a résumé that already fits", () => {
    const r = baseResume(sampleEvidence(), []);
    const fit = fitResumeToPages(r);
    expect(fit.removedBullets).toBe(0);
    expect(fit.content).toEqual(r);
  });

  it("drops the last bullets first and never touches locked bullets or entries", () => {
    const r = baseResume(largeEvidence(), [], 2); // more content than one page
    const job = r.entries.find((e) => e.section === "experience")!;
    job.locked = true;
    const other = r.entries.filter((e) => e.section === "experience")[1];
    other.bullets = other.bullets.map((b) => ({ ...b, locked: true }));
    const before = structuredClone(r);
    const fit = fitResumeToPages({ ...r, pageLimit: 1 });
    expect(fit.removedBullets).toBeGreaterThan(0);
    expect(fit.content.entries.find((e) => e.experienceId === job.experienceId)).toEqual(before.entries.find((e) => e.experienceId === job.experienceId));
    expect(fit.content.entries.find((e) => e.experienceId === other.experienceId)?.bullets).toEqual(before.entries.find((e) => e.experienceId === other.experienceId)?.bullets);
    // Whatever remains of each entry is a prefix of the original (least relevant removed first).
    for (const e of fit.content.entries) {
      const orig = before.entries.find((x) => x.experienceId === e.experienceId)!;
      expect(e.bullets).toEqual(orig.bullets.slice(0, e.bullets.length));
    }
    expect(r).toEqual(before); // input not mutated
  });
});
