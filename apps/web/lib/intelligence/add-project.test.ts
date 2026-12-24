import { describe, expect, it } from "vitest";
import type { ResumeContent } from "../studio/content";
import type { Evidence } from "../studio/master";
import { addProjects, expandProjects, fillPage, INLINE_PROJECT_LIMIT, restoreExperienceBullets } from "./add-project";
import { valueContext } from "./composition-v2";

const exp = (id: string, kind: string, title: string, texts: string[], over = {}) => ({
  id, kind, source: "manual", title, role: null, organization: null, location: null, startDate: null, endDate: null, isCurrent: false, description: "", technologies: ["Python"],
  accomplishments: texts.map((text, i) => ({ id: `${id}-a${i}`, text, verification: "verified", archived: false, note: "", position: i })), ...over,
});
const evidence = {
  userId: "u", masterVersion: 1, hash: "h", header: { name: "A", headline: "", email: "a@example.com", phone: "", location: "", links: [] }, summary: "", awards: [], letterPreferences: {}, skills: [],
  experiences: [
    exp("job", "employment", "Intern", ["Built dashboards for the reporting team"], { role: "Intern", organization: "Acme" }),
    exp("p-shown", "project", "Shown", ["Built a map of city data for residents"]),
    exp("p-data", "project", "Museum", ["Designed a relational database and populated it with records", "Built a Python application with reporting queries"]),
    exp("p-note", "project", "Notes", ["Database reporting persistence and history"]),
    exp("p-off", "project", "Console", ["Designed the enclosure and printed it"]),
    exp("p-idea", "project", "Idea", ["Built a relational database reporting tool"], { source: "project_builder" }),
  ],
} as unknown as Evidence;
const doc = (withProject: boolean) => ({
  kind: "resume", header: evidence.header, summary: { text: "", sourceIds: [], origin: "ai" }, skills: [], awards: [], pageLimit: 1,
  sectionOrder: withProject ? ["education", "experience", "projects", "skills"] : ["education", "experience", "skills"],
  entries: [
    { experienceId: "job", section: "experience", title: "Intern", organization: "Acme", location: "", dates: "", technologies: "", bullets: [{ id: "b1", text: "Built dashboards for the reporting team", sourceIds: ["job-a0"], origin: "ai" }] },
    ...(withProject ? [{ experienceId: "p-shown", section: "projects", title: "Shown", organization: "", location: "", dates: "", technologies: "", bullets: [{ id: "b2", text: "Built a map of city data for residents", sourceIds: ["p-shown-a0"], origin: "ai" }] }] : []),
  ],
}) as unknown as ResumeContent;
const value = valueContext("Relational database reporting with Python and SQL queries", ["Python"]);
const lines = (perBullet: number) => async (d: ResumeContent) => { const n = d.entries.reduce((s, e) => s + e.bullets.length, 0); return { pages: n * perBullet > 1 ? 2 : 1, fill: n * perBullet }; };
const run = (d: ResumeContent, perBullet: number) => addProjects(d, { evidence, value, measure: lines(perBullet), targetPages: 1, maxFill: 0.97 });
const projects = (c: ResumeContent) => c.entries.filter((e) => e.section === "projects").map((e) => [e.title, e.bullets.length]);

describe("another project when the page has room", () => {
  it("adds a relevant verified project in the format already used, never ideas, notes or off-topic work", async () => {
    const r = await run(doc(true), 0.2);
    expect(projects(r.content)).toEqual([["Shown", 1], ["Museum", 1]]);
    expect(evidence.experiences.find((x) => x.id === "p-data")!.accomplishments.map((a) => a.text)).toContain(r.content.entries.at(-1)!.bullets[0].text);
  });
  it("starts the Projects section when the writer left it out", async () => {
    const r = await run(doc(false), 0.2);
    expect(projects(r.content)).toEqual([["Museum", 2]]);
    expect(r.content.sectionOrder).toEqual(["education", "experience", "projects", "skills"]);
  });
  it("changes nothing when the page is full", async () => {
    const d = doc(true);
    const r = await run(d, 0.45);
    expect(r.added).toEqual([]);
    expect(r.content).toBe(d);
  });
});

describe("spare experience bullets when the page has room", () => {
  const spare = (text: string, entryId = "job") => ({ entryId, text, sources: ["job-a0"] });
  const restore = (d: ResumeContent, list: ReturnType<typeof spare>[], perBullet: number) =>
    restoreExperienceBullets(d, list, { evidence, value, measure: lines(perBullet), targetPages: 1, maxFill: 0.97 });
  const jobBullets = (c: ResumeContent) => c.entries.find((e) => e.experienceId === "job")!.bullets.map((b) => b.text);
  const relevant = "Wrote Python reporting queries for the database";

  it("puts a cut or reserve bullet back, but not repeated or project ones", async () => {
    const d = doc(true);
    const r = await restore(d, [spare(relevant), spare(relevant), spare("Built database reporting", "p-shown")], 0.2);
    expect(jobBullets(r.content)).toEqual([...jobBullets(d), relevant]);
    expect(projects(r.content)).toEqual([["Shown", 1]]);
  });
  it("changes nothing when the page is full", async () => {
    const d = doc(true);
    expect((await restore(d, [spare(relevant)], 0.45)).content).toBe(d);
  });
  it("never goes above four bullets for one role", async () => {
    const d = doc(true);
    const job = d.entries.find((e) => e.experienceId === "job")!;
    job.bullets = ["a", "b", "c", "d"].map((id) => ({ ...job.bullets[0], id, text: `Built ${id}` }));
    expect((await restore(d, [spare(relevant)], 0.05)).added).toEqual([]);
  });
});

it("allows a fourth project only when asked and only for one-line projects", async () => {
  const d = doc(true);
  const shown = d.entries.find((e) => e.section === "projects")!;
  const three = (n: number) => ({ ...d, entries: [d.entries[0], ...["x", "y", "z"].map((id) => ({ ...shown, experienceId: id, bullets: Array.from({ length: n }, (_, i) => ({ ...shown.bullets[0], id: `${id}${i}`, text: `Mapped ${id}${i}` })) }))] }) as ResumeContent;
  const go = (n: number, inlineLimit?: number) => addProjects(three(n), { evidence, value, measure: lines(0.05), targetPages: 1, maxFill: 0.97, inlineLimit });
  expect((await go(1)).added).toEqual([]);
  expect((await go(1, INLINE_PROJECT_LIMIT)).added).toHaveLength(1);
  expect((await go(2, INLINE_PROJECT_LIMIT)).added).toEqual([]);
});

describe("page fill range (owner: 92.5-95%) and one project format", () => {
  const museum = (d: ResumeContent) => ({ ...d, entries: d.entries.map((e) => (e.section === "projects" ? { ...e, experienceId: "p-data", title: "Museum", bullets: [{ ...e.bullets[0], text: "Designed a relational database and populated it with records", sourceIds: ["p-data-a0"] }] } : e)) }) as ResumeContent;
  const o = (perBullet: number) => ({ evidence, value, measure: lines(perBullet), targetPages: 1, minFill: 0.925, maxFill: 0.95 });

  it("switches every project to two bullets when all have an unused fact and the page has room", async () => {
    const r = await expandProjects(museum(doc(true)), [], o(0.2));
    expect(projects(r!)).toEqual([["Museum", 2]]);
  });
  it("switches none when one project has nothing left to say", async () => {
    const d = museum(doc(true));
    const shown = doc(true).entries.find((e) => e.section === "projects")!;
    const used = { ...shown, bullets: [{ ...shown.bullets[0], sourceIds: ["p-shown-a0"] }] };
    expect(await expandProjects({ ...d, entries: [...d.entries, used] }, [], o(0.1))).toBeNull();
  });
  it("leaves a page inside the range alone, passes it only when nothing lands inside, and never mixes formats", async () => {
    const d = museum(doc(true));
    expect((await fillPage(d, [], o(0.47))).content).toBe(d); // 94%
    const over = await fillPage(d, [], o(0.325)); // 65% -> 97.5%: no choice lands in 92.5-95%
    expect(over.actions).toHaveLength(1);
    expect((await fillPage(d, [], o(0.332))).content).toBe(d); // 99.6% is too full: the gap stays
    for (const per of [0.05, 0.1, 0.15, 0.2, 0.24, 0.3]) {
      const sizes = projects((await fillPage(d, [], o(per))).content).map((p) => p[1] as number);
      expect(sizes.every((n) => n === 1) || sizes.every((n) => n >= 2)).toBe(true);
    }
  });
});
