import { describe, expect, it } from "vitest";
import { resumeContentSchema, type ResumeContent } from "../studio/content";
import { addCourseworkLine, courseworkFrom, selectCourses, type CourseworkRecord } from "./resume-line";

const course = (code: string, title: string, competencies: string[], over: Partial<CourseworkRecord> = {}): CourseworkRecord => ({ code, title, status: "completed", onRecord: true, competencies, ...over });
const records = [
  course("ABCD 100", "Applied Operating Systems", ["systems", "concurrency"]),
  course("ABCD 200", "Networked Systems", ["networking", "security"]),
  course("ABCD 300", "Data Management", ["sql", "relational-design"]),
  course("ABCD 400", "Performance Evaluation", ["networking", "concurrency"], { status: "registered" }),
  course("ABCD 500", "Distributed Systems Project", ["networking", "systems"], { onRecord: false }),
];
const page = (bullet: string): ResumeContent => resumeContentSchema.parse({
  kind: "resume", header: { name: "Sam", headline: "", email: "", phone: "", location: "", links: [] }, summary: { text: "", sourceIds: [], origin: "master" }, skills: [],
  entries: [
    { experienceId: "edu", section: "education", title: "BSc Software Engineering | Dean's List", organization: "Example University", location: "Calgary", dates: "2022 - 2027", technologies: "", bullets: [] },
    { experienceId: "job", section: "experience", title: "Intern", organization: "Northwind", location: "", dates: "", technologies: "", bullets: [{ id: "b1", text: bullet, sourceIds: ["exp:job"], origin: "master" }] },
  ],
  awards: [], sectionOrder: ["education", "experience"], pageLimit: 1,
});
const JOB = "Requirements: operating systems, computer networks, concurrency and SQL.";

describe("relevant coursework line", () => {
  it("picks completed, on-record courses that add requirements the page lacks", () => {
    expect(selectCourses(records, JOB, page("Wrote reports.")).map((c) => c.title).sort()).toEqual(["Applied Operating Systems", "Data Management", "Networked Systems"]);
    // SQL already shown by experience: Data Management is redundant.
    expect(selectCourses(records, JOB, page("Built SQL queries.")).map((c) => c.title)).not.toContain("Data Management");
  });
  it("omits the line when it adds little", () => {
    expect(selectCourses(records, "Requirements: SQL.", page("Wrote reports."))).toEqual([]);
    expect(selectCourses(records, "Requirements: customer service.", page("Wrote reports."))).toEqual([]);
  });
  it("keeps the page: fewer courses when tight, none rather than removing content", async () => {
    const base = page("Wrote reports.");
    const run = (limit: number) => addCourseworkLine(base, { records, jobText: JOB, targetPages: 1, pages: async (c) => ((c.entries[0].bullets[0]?.text.split(",").length ?? 0) > limit ? 2 : 1) });
    const full = await run(4);
    expect(full.content.entries[0]).toMatchObject({ title: "BSc Software Engineering | Dean's List" });
    expect(full.content.entries[0].bullets.map((b) => b.text)).toEqual([expect.stringMatching(/^Relevant Coursework: /)]);
    expect(full.content.entries[1]).toEqual(base.entries[1]);
    expect(resumeContentSchema.parse(full.content)).toBeTruthy();
    expect((await run(2)).decision.added).toHaveLength(2);
    expect((await run(0)).content).toBe(base);
  });
  it("reads only a well-formed record", () => {
    expect(courseworkFrom({ coursework: records })).toHaveLength(5);
    expect(courseworkFrom({ coursework: [{ title: 1 }] })).toEqual([]);
    expect(courseworkFrom(null)).toEqual([]);
  });
});
