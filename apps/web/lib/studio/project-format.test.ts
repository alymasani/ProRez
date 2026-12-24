/** Owner rule: one Projects format per résumé on every path that writes one, and suggestions worth reading (synthetic data). */
import { describe, expect, it } from "vitest";
import { describeOp } from "../intelligence/operations";
import type { Recommendation } from "../intelligence/review";
import { usefulSuggestions } from "../intelligence/suggestions";
import type { ResumeContent } from "./content";
import { guardResume } from "./facts";
import { baseResume } from "./master";
import { applyResumePresentationRules, applyTargetedPresentationRules, restoredContent } from "./presentation";
import { projectFormat, unifyProjectFormat } from "./project-format";
import { evidenceBlock, toProposal, applyDecisions } from "./proposals";
import { sampleEvidence } from "./test-fixtures";

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const evidence = () => {
  const ev = sampleEvidence();
  const p = ev.experiences.find((x) => x.kind === "project")!;
  const facts = (n: number) => ["Built the ingest service in Python", "Designed the storage schema for events", "Tested the release pipeline with pytest"].map((t, i) => ({ ...p.accomplishments[0], id: uuid(n * 10 + i), text: `${t} for project ${n}`, archived: false, verification: "verified" as const, position: i }));
  return { ...ev, experiences: [...ev.experiences.filter((x) => x !== p), ...[1, 2, 3].map((n) => ({ ...p, id: uuid(900 + n), title: `Project ${n}`, accomplishments: facts(n) }))] };
};
const ev = evidence();
/** A résumé in the owner's format whose three projects show `sizes` bullets. */
const resume = (sizes: number[]): ResumeContent => {
  const c = baseResume(ev, []);
  const others = c.entries.filter((e) => e.section !== "projects");
  const shell = c.entries.find((e) => e.section === "projects")!;
  const projects = sizes.map((size, i) => { const x = ev.experiences.find((y) => y.id === uuid(901 + i))!; return { ...shell, experienceId: x.id, title: x.title, bullets: x.accomplishments.slice(0, size).map((a) => ({ id: `b-${a.id}`, text: a.text, sourceIds: [a.id], origin: "ai" as const })) }; });
  return applyResumePresentationRules({ ...c, summary: { text: "", sourceIds: [], origin: "ai" }, entries: [...others, ...projects] }, ev);
};
const sizes = (c: ResumeContent) => c.entries.filter((e) => e.section === "projects").map((e) => e.bullets.length);

describe("one Projects format", () => {
  it("an edit that gives one project a second bullet keeps the résumé single-bullet", () => {
    expect(projectFormat(resume([2, 1, 1]))).toBe("mixed");
    expect(sizes(applyTargetedPresentationRules(resume([1, 1, 1]), resume([2, 1, 1]), ev))).toEqual([1, 1, 1]);
  });
  it("an edit that cuts one project to a single bullet keeps a multi-bullet résumé multi-bullet", () => {
    const base = resume([2, 2, 2]), out = applyTargetedPresentationRules(base, resume([2, 1, 2]), ev);
    expect(sizes(out)).toEqual([2, 2, 2]);
    expect(out.entries.flatMap((e) => e.bullets.map((b) => b.text))).toEqual(base.entries.flatMap((e) => e.bullets.map((b) => b.text)));
  });
  it("also repairs an older or already mixed version, and never drops what the owner typed or locked", () => {
    expect(sizes(applyTargetedPresentationRules({ ...resume([2, 1, 1]), awards: ["x"] }, { ...resume([2, 1, 1]), awards: ["x"] }, ev))).toEqual([1, 1, 1]);
    const typed = resume([2, 1]);
    for (const e of typed.entries) if (e.section === "projects") e.bullets = e.bullets.map((b) => ({ ...b, origin: "manual" as const }));
    expect(unifyProjectFormat(typed)).toEqual(typed);
  });
  it("a tailoring proposal is shown the way it will be saved", () => {
    const base = resume([1, 1, 1]), { aliases } = evidenceBlock(ev);
    const id = uuid(901), x = ev.experiences.find((y) => y.id === id)!, a = (i: number) => aliases.toAlias.get(x.accomplishments[i].id)!;
    const p = toProposal({ summary: null, order: [], skills: null, gaps: [], entries: [{ entry: aliases.toAlias.get(id)!, reason: "r", bullets: [{ text: "Built an ingest service in Python for project 1", sources: [a(0)] }, { text: "Designed the storage schema for project 1", sources: [a(1)] }] }] } as never, base, ev, aliases, "all");
    expect(p.changes.find((c) => c.experienceId === id)?.items).toHaveLength(1);
    expect(sizes(applyDecisions(base, p, Object.fromEntries(p.changes.map((c) => [c.id, { accept: true }])), ev))).toEqual([1, 1, 1]);
  });
});

describe("suggestions worth reading", () => {
  const base = resume([1, 1, 1]);
  const job = base.entries.find((e) => e.section === "experience")!;
  const rec = (over: Partial<Recommendation>): Recommendation => {
    const r = { id: over.title ?? "r", documentId: "d", documentVersion: 1, jobHash: "h", engines: ["hiring"], title: "t", issueType: "weak_bullet", priority: "high", explanation: "", section: "s", operations: [], preview: [], action: null, evidence: [], improves: [], tradeoffs: null, spaceImpactLines: null, confirmations: [], guardIssues: [], autoApplicable: true, dependsOn: [], conflictsWith: [], ...over } as Recommendation;
    return { ...r, preview: r.operations.map((o) => describeOp(o, base)) };
  };
  const kept = (...r: Recommendation[]) => usefulSuggestions(r, base, ev).kept.map((x) => x.title);
  const reword = rec({ title: "reword", operations: [{ op: "replace_bullet", bulletId: job.bullets[0].id, text: "Clearer wording", sourceIds: job.bullets[0].sourceIds }] });

  it("keeps an applicable edit and drops questions and unsupported claims", () => {
    expect(kept(reword, rec({ title: "Verify the Dean's List distinction", class: "needs_clarification", autoApplicable: false, action: "Confirm the year" }), rec({ ...reword, title: "claims new work", autoApplicable: false, confirmations: ["Did you do this?"] }))).toEqual(["reword"]);
  });
  it("drops edits that would mix project formats or that the format rules undo", () => {
    const p = base.entries.find((e) => e.section === "projects")!;
    const order = base.entries.filter((e) => e.section === "experience").map((e) => e.experienceId).reverse();
    expect(kept(
      rec({ title: "second bullet on one project", operations: [{ op: "add_bullet", experienceId: p.experienceId, afterBulletId: null, text: "Designed the storage schema", sourceIds: [uuid(11)] }] }),
      rec({ title: "sections", operations: [{ op: "reorder_sections", order: ["skills", "projects", "experience", "education"] }] }),
      ...(order.length > 1 ? [rec({ title: "reorder", operations: [{ op: "reorder_entries", section: "experience", experienceIds: order }] })] : []),
    )).toEqual([]);
  });
  it("never suggests a fifth bullet on one job", () => {
    const withBullets = (n: number) => ({ ...base, entries: base.entries.map((e) => (e.experienceId === job.experienceId ? { ...e, bullets: Array.from({ length: n }, (_, i) => ({ ...job.bullets[0], id: `j-${i}` })) } : e)) }) as ResumeContent;
    const add = rec({ title: "add", operations: [{ op: "add_bullet", experienceId: job.experienceId, afterBulletId: null, text: "Another verified contribution", sourceIds: job.bullets[0].sourceIds }] });
    expect(usefulSuggestions([add], withBullets(3), ev).kept).toHaveLength(1);
    expect(usefulSuggestions([add], withBullets(4), ev).kept).toHaveLength(0);
  });
  it("holds an older layout to the experience order too", () => {
    const old = { ...base, awards: ["x"], entries: [...base.entries.filter((e) => e.section !== "experience"), { ...job, experienceId: uuid(77), dates: "May 2020 – Aug. 2020", bullets: [] }, { ...job, dates: "May 2025 – Present" }] } as ResumeContent;
    const reorder = (experienceIds: string[]) => usefulSuggestions([rec({ title: "reorder", operations: [{ op: "reorder_entries", section: "experience", experienceIds }] })], old, ev).kept.length;
    expect(reorder([uuid(77), job.experienceId])).toBe(0);
    expect(reorder([job.experienceId, uuid(77)])).toBe(1);
  });
  it("shows a skills change in the owner's rows", () => {
    const skills = [{ group: "Things I know", items: ["Python", "Docker", "React"] }];
    const [r] = usefulSuggestions([rec({ title: "skills", operations: [{ op: "update_skills", skills }] })], base, ev).kept;
    expect(r.operations[0]).toMatchObject({ op: "update_skills", skills: expect.arrayContaining([{ group: "Languages", items: ["Python"] }]) });
  });
  it("still reports a file that cannot be read", () => {
    expect(kept(rec({ title: "unreadable", engines: ["ats"], action: "Use another template", autoApplicable: false }))).toEqual(["unreadable"]);
  });
});

describe("restoring an older version", () => {
  const withSummary = (text: string, origin: "ai" | "manual"): ResumeContent => ({ ...resume([1, 1]), summary: { text, sourceIds: [], origin }, sectionOrder: ["summary", "education", "experience", "projects", "skills"] });
  it("does not bring back an AI-written Summary, and changes nothing else", () => {
    const old = withSummary("Student with experience", "ai"), restored = restoredContent(old, resume([1, 1]));
    expect(restored.summary.text).toBe("");
    expect(restored.sectionOrder).toEqual(["education", "experience", "projects", "skills"]);
    expect({ ...restored, summary: null, sectionOrder: null }).toEqual({ ...old, summary: null, sectionOrder: null });
  });
  it("keeps one the owner typed or still has on the page", () => {
    const typed = withSummary("My own words", "manual"), ai = withSummary("Student", "ai");
    expect(restoredContent(typed, resume([1, 1]))).toBe(typed);
    expect(restoredContent(ai, ai)).toBe(ai);
  });
});

describe("the same practice in other words", () => {
  it("a record of AI-assisted engineering supports AI-assisted development, and only when recorded", () => {
    const bullet = "Built document history using AI-assisted development tools";
    const withRecord = (description: string) => ({ ...ev, experiences: ev.experiences.map((x) => (x.id === uuid(901) ? { ...x, description } : x)) });
    const c = resume([1, 1, 1]);
    c.entries.find((e) => e.experienceId === uuid(901))!.bullets[0].text = bullet;
    const flagged = (description: string) => guardResume(c, withRecord(description)).some((i) => i.severity === "blocking" && /AI-assisted/.test(i.message));
    expect(flagged("Built through owner-directed architecture and AI-assisted engineering workflows.")).toBe(false);
    expect(flagged("Built in Python.")).toBe(true);
  });
});
