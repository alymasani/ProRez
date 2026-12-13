import { describe, expect, it } from "vitest";
import { fitStructure, normalizeStructure, structureViolations, type StructureCandidate } from "./bullet-structure";
import type { ResumeContent, ResumeEntry } from "../studio/content";

const b = (id: string, text = `Built the ${id} subsystem with measured, verified results for the team.`) => ({ id, text, sourceIds: [`acc:${id}`], origin: "ai" as const });
const entry = (id: string, section: ResumeEntry["section"], n: number, over: Partial<ResumeEntry> = {}): ResumeEntry => ({
  experienceId: id, section, title: id.toUpperCase(), organization: "", location: "", dates: "2025", technologies: "TypeScript",
  bullets: Array.from({ length: n }, (_, i) => b(`${id}${i}`)), ...over,
});
const doc = (entries: ResumeEntry[]): ResumeContent => ({
  kind: "resume",
  header: { name: "Alex", headline: "", email: "a@example.com", phone: "555", location: "", links: [] },
  summary: { text: "", sourceIds: [], origin: "ai" },
  skills: [], entries, awards: [], sectionOrder: ["experience", "projects", "education"], pageLimit: 1,
});
const cand = (entryId: string, k: string, origin: StructureCandidate["origin"] = "master", priority = 100): StructureCandidate =>
  ({ entryId, text: `Verified accomplishment ${k} for ${entryId} with concrete technical detail.`, sources: [`acc:${entryId}-${k}`], priority, origin });
const bullets = (c: ResumeContent, section: ResumeEntry["section"]) => c.entries.filter((e) => e.section === section).map((e) => e.bullets.length);

describe("bullet structure policy (Direct V2.1)", () => {
  it("caps experience at 4 and raises a 1-bullet experience to 2 with verified material", () => {
    const r = normalizeStructure(doc([entry("e1", "experience", 6), entry("e2", "experience", 1)]), [cand("e2", "x")]);
    expect(bullets(r.content, "experience")).toEqual([4, 2]);
    expect(r.content.entries[1].bullets[1].origin).toBe("master");
    expect(r.violations).toEqual([]);
  });

  it("never pads: a short experience without verified material stays and is reported", () => {
    const r = normalizeStructure(doc([entry("e1", "experience", 1)]), []);
    expect(bullets(r.content, "experience")).toEqual([1]);
    expect(r.violations[0]).toMatch(/no further verified material/);
  });

  it("does not reuse a source already shown or a duplicate text", () => {
    const d = doc([entry("e1", "experience", 1)]);
    const dup: StructureCandidate = { entryId: "e1", text: d.entries[0].bullets[0].text, sources: ["acc:new"], priority: 1, origin: "ai" };
    const shown: StructureCandidate = { entryId: "e1", text: "A different sentence about the same accomplishment source.", sources: ["acc:e10"], priority: 2, origin: "ai" };
    expect(bullets(normalizeStructure(d, [dup, shown]).content, "experience")).toEqual([1]);
  });

  it("mixed projects become detailed when every single can be raised", () => {
    const r = normalizeStructure(doc([entry("p1", "projects", 1), entry("p2", "projects", 3)]), [cand("p1", "a")]);
    expect(r.mode).toBe("detailed");
    expect(bullets(r.content, "projects")).toEqual([2, 3]);
  });

  it("mixed projects become inline when a single cannot be raised", () => {
    const r = normalizeStructure(doc([entry("p1", "projects", 1), entry("p2", "projects", 2), entry("p3", "projects", 1)]), [cand("p1", "a")]);
    expect(r.mode).toBe("inline");
    expect(bullets(r.content, "projects")).toEqual([1, 1, 1]);
    expect(r.content.entries[1].bullets[0].id).toBe("p20"); // keeps the model's first (strongest) bullet
  });

  it("detailed projects are capped at 4; all-single projects stay inline untouched", () => {
    expect(bullets(normalizeStructure(doc([entry("p1", "projects", 5), entry("p2", "projects", 2)]), []).content, "projects")).toEqual([4, 2]);
    const inline = normalizeStructure(doc([entry("p1", "projects", 1), entry("p2", "projects", 1)]), []);
    expect(inline.mode).toBe("inline");
    expect(inline.actions).toEqual([]);
  });

  it("never changes locked entries", () => {
    const r = normalizeStructure(doc([entry("e1", "experience", 1, { locked: true }), entry("p1", "projects", 3, { locked: true }), entry("p2", "projects", 1)]), [cand("p2", "a")]);
    expect(bullets(r.content, "experience")).toEqual([1]);
    expect(r.mode).toBe("detailed");
    expect(bullets(r.content, "projects")).toEqual([3, 2]);
  });

  it("structureViolations reports the two rules", () => {
    expect(structureViolations(doc([entry("e1", "experience", 1), entry("p1", "projects", 1), entry("p2", "projects", 2)]))).toHaveLength(2);
    expect(structureViolations(doc([entry("e1", "experience", 2), entry("p1", "projects", 2), entry("p2", "projects", 4)]))).toEqual([]);
  });
});

describe("fitStructure: page fit by content selection (0 model calls)", () => {
  // One line per bullet and per entry heading; 30 lines fill one page.
  const lines = (d: ResumeContent) => d.entries.reduce((s, e) => s + 1 + e.bullets.length, 0);
  const measure = (d: ResumeContent) => ({ pages: Math.ceil(lines(d) / 30) || 1, fill: (lines(d) % 30 || 30) / 30 });
  const opts = { targetPages: 1, minFill: 0.9, maxFill: 0.98 };

  it("overflow trims project bullets, then 4th experience bullets, then whole projects, never experience below 2", async () => {
    const d = doc([entry("e1", "experience", 4), entry("e2", "experience", 4), entry("p1", "projects", 4), entry("p2", "projects", 4), entry("p3", "projects", 4), entry("p4", "projects", 4), entry("p5", "projects", 4), entry("p6", "projects", 4)]);
    const r = await fitStructure(d, [], measure, { ...opts, maxSteps: 20 });
    expect(r.measurement.pages).toBe(1);
    expect(r.report.modelCalls).toBe(0);
    expect(structureViolations(r.resume)).toEqual([]);
    expect(bullets(r.resume, "experience").every((n) => n >= 2 && n <= 4)).toBe(true);
    expect(r.report.actions.some((a) => /removed a bullet from project/.test(a))).toBe(true);
  });

  it("switches projects to inline (then drops projects) before cutting experience below 3", async () => {
    const d = doc([entry("e1", "experience", 3), entry("e2", "experience", 3), entry("p1", "projects", 2), entry("p2", "projects", 2), entry("p3", "projects", 2), entry("p4", "projects", 2), entry("p5", "projects", 2), entry("p6", "projects", 2), entry("p7", "projects", 2), entry("p8", "projects", 2), entry("p9", "projects", 2)]);
    const r = await fitStructure(d, [], measure, opts);
    expect(r.measurement.pages).toBe(1);
    expect(bullets(r.resume, "experience")).toEqual([3, 3]);
    expect(r.report.actions[0]).toMatch(/inline mode/);
    expect(r.report.projectMode).toBe("inline");
    expect(structureViolations(r.resume)).toEqual([]);
  });

  it("with a coverage scorer, cuts the bullet whose loss costs least coverage", async () => {
    const d = doc([entry("e1", "experience", 3), entry("e2", "experience", 4), ...Array.from({ length: 6 }, (_, i) => entry(`p${i}`, "projects", 3))]);
    // 2+3+... lines: 5 + 4 + 6×4 = 33 → 3 cuts. Coverage prizes every project bullet; experience bullets are free to cut.
    const score = (x: ResumeContent) => x.entries.filter((e) => e.section === "projects").reduce((s, e) => s + e.bullets.length, 0);
    const r = await fitStructure(d, [], measure, { ...opts, score });
    expect(r.measurement.pages).toBe(1);
    expect(bullets(r.resume, "projects")).toEqual([3, 3, 3, 3, 3, 3]);
    expect(bullets(r.resume, "experience")).toEqual([2, 2]);
  });

  it("underfill adds reserves to experience first, never past 4, and never fills with master text", async () => {
    const d = doc([entry("e1", "experience", 3), entry("p1", "projects", 2)]);
    const r = await fitStructure(d, [cand("e1", "a", "ai", 1), cand("e1", "b", "ai", 2), cand("p1", "c", "ai", 3), cand("e1", "m", "master")], measure, opts);
    expect(bullets(r.resume, "experience")).toEqual([4]);
    expect(bullets(r.resume, "projects")).toEqual([3]);
    expect(r.resume.entries.flatMap((e) => e.bullets).some((x) => x.origin === "master")).toBe(false);
  });

  it("inline project mode never gains bullets while filling", async () => {
    const d = doc([entry("e1", "experience", 2), entry("p1", "projects", 1), entry("p2", "projects", 1)]);
    const r = await fitStructure(d, [cand("p1", "a", "ai", 1)], measure, opts);
    expect(r.report.projectMode).toBe("inline");
    expect(bullets(r.resume, "projects")).toEqual([1, 1]);
  });
});
