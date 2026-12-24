import { describe, expect, it } from "vitest";
import type { ResumeContent } from "../studio/content";
import type { Evidence } from "../studio/master";
import { addProjects } from "./add-project";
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
