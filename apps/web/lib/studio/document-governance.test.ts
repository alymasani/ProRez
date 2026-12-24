/** Owner rules for edits and letters (2026-12-24): no unrequested Summary, no implicit migration, 350–400 word letters. */
import { describe, expect, it } from "vitest";
import { applyOperations } from "../intelligence/operations";
import { LETTER_RUBRIC_V3, LETTER_VERSIONS, letterRubric } from "../intelligence/config";
import { letterGeneratePromptV4 } from "../intelligence/letter-v4";
import { LETTER_WORD_TARGETS, type ResumeContent } from "./content";
import { baseResume } from "./master";
import { applyResumePresentationRules, applyTargetedPresentationRules } from "./presentation";
import { sampleEvidence } from "./test-fixtures";

const ev = sampleEvidence();
const current = (): ResumeContent => { const c = baseResume(ev, []); return applyResumePresentationRules({ ...c, summary: { text: "", sourceIds: [], origin: "ai" } }, ev); };
/** A version saved before the current format: Awards section, its own skill groups, projects first. */
const older = (): ResumeContent => ({ ...current(), awards: ["Dean's List, Example University"], skills: [{ group: "Tools I use", items: ["Python", "Git"] }], sectionOrder: ["skills", "projects", "experience", "education", "awards"] });
const edit = (c: ResumeContent) => { const b = c.entries.flatMap((e) => e.bullets)[0]; const r = applyOperations(c, [{ op: "replace_bullet", bulletId: b.id, text: "Reworded bullet", sourceIds: b.sourceIds }]); expect(r.ok).toBe(true); return r.content; };

describe("a review never introduces a Summary", () => {
  const op = { op: "replace_summary" as const, text: "Motivated student.", sourceIds: [] };
  it("refuses one on a résumé without a Summary, and keeps an existing one editable", () => {
    const none = applyOperations(current(), [op]);
    expect(none.ok).toBe(false);
    expect(none.content.summary.text).toBe("");
    expect(none.content.sectionOrder).not.toContain("summary");
    const has: ResumeContent = { ...current(), summary: { text: "Owner's own summary.", sourceIds: [], origin: "manual" }, sectionOrder: ["summary", ...current().sectionOrder] };
    expect(applyOperations(has, [op]).content.summary.text).toBe("Motivated student.");
  });
  it("reordering sections cannot bring one in", () => {
    const r = applyOperations(current(), [{ op: "reorder_sections", order: ["summary", "education", "experience", "projects", "skills"] }]);
    expect(r.content.sectionOrder).not.toContain("summary");
  });
});

describe("a targeted edit changes only what was accepted", () => {
  it("leaves the format of an older version alone", () => {
    const base = older(), out = applyTargetedPresentationRules(base, edit(base), ev);
    expect(out.awards).toEqual(base.awards);
    expect(out.skills).toEqual(base.skills);
    expect(out.sectionOrder).toEqual(base.sectionOrder);
    expect(out.entries.map((e) => [e.experienceId, e.title])).toEqual(base.entries.map((e) => [e.experienceId, e.title]));
    expect(out.entries.flatMap((e) => e.bullets).filter((b) => b.text === "Reworded bullet")).toHaveLength(1);
  });
  it("keeps a current-format version in the current format", () => {
    const base = current(), edited = { ...edit(base), awards: ["Unwanted"] };
    expect(applyTargetedPresentationRules(base, edited, ev).awards).toEqual([]);
  });
  it("a new generation still gets the current format", () => {
    expect(applyResumePresentationRules(older(), ev).awards).toEqual([]);
  });
});

describe("letter length", () => {
  it("asks for 350–400 words on one page without padding, and the reviewer uses the same length", () => {
    expect(LETTER_WORD_TARGETS.standard).toEqual([350, 400]);
    const p = letterGeneratePromptV4({ evidenceText: "E", job: { id: "j", title: "T", company: "C", description: "D", responsibilities: [], qualifications: [], postingUrl: null, hash: "h", locations: "" }, companyDisplay: null, resumeText: null, personal: "", style: "", employerSources: "", recentOpenings: [], tone: "plain", words: LETTER_WORD_TARGETS.standard, instructions: "" } as never);
    expect(p).toMatch(/350-400 words on one page/);
    expect(p).toMatch(/stop short rather than pad/);
    const anchors = letterRubric("v4").anchors.structure.join(" ");
    expect(anchors).toContain("350–400");
    expect(anchors).not.toContain("200–300");
    expect(LETTER_RUBRIC_V3.anchors.structure.join(" ")).toContain("200–300"); // the older rubric is unchanged
    expect(letterRubric("v4").id).toBe(LETTER_VERSIONS.v4.review);
  });
});
