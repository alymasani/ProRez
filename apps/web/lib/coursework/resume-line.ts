/**
 * The optional "Relevant Coursework" line on the résumé's Education entry (`PROREZ_RESUME_COURSEWORK=on`, off by
 * default). Deterministic and after composition: no model call, no prompt change, and nothing already on the page is
 * removed to make room. Courses come from the owner's completed coursework record; registered courses never appear.
 */
import { z } from "zod";
import { conceptIds, SATISFIES } from "../ats/taxonomy";
import { resumeText, type ResumeContent } from "../studio/content";
import { deriveCompetencies } from "./coursework";

export const courseworkRecordSchema = z.object({
  code: z.string().max(12),
  /** What the résumé would print (the topic for a special-topics course). */
  title: z.string().min(3).max(90),
  status: z.enum(["completed", "awaiting_results", "registered"]),
  /** False for a course the owner stated that the academic record does not show: never printed. */
  onRecord: z.boolean(),
  /** Competencies from the course text. Academic evidence only; no proficiency is implied. */
  competencies: z.array(z.string().max(60)).max(30),
});
export type CourseworkRecord = z.infer<typeof courseworkRecordSchema>;

/** Stored in `master_resumes.letter_preferences.coursework` (outside the evidence hash and the skills table). */
export function courseworkFrom(preferences: unknown): CourseworkRecord[] {
  const parsed = z.array(courseworkRecordSchema).safeParse((preferences as { coursework?: unknown } | null)?.coursework);
  return parsed.success ? parsed.data : [];
}

const MIN_COURSES = 2;
const MAX_COURSES = 4;
const LABEL = "Relevant Coursework: ";

/** Concepts a text names, in the matching taxonomy and in the coursework phrase table. */
const concepts = (text: string) => new Set([...conceptIds(text), ...deriveCompetencies({ title: "", description: text } as never).map((c) => c.skillId)]);
const withImplied = (ids: Set<string>) => new Set([...ids, ...SATISFIES.filter(([from]) => ids.has(from)).map(([, to]) => to)]);

/** Courses that each add a requirement the page does not already show, best first. Empty when that is not worth a line. */
export function selectCourses(records: readonly CourseworkRecord[], jobText: string, content: ResumeContent): { title: string; adds: string[] }[] {
  const shown = withImplied(concepts(resumeText(content)));
  const wanted = new Set([...concepts(jobText)].filter((id) => !shown.has(id)));
  const pool = records.filter((r) => r.onRecord && r.status !== "registered").map((r) => {
    const named = concepts(r.title);
    return { record: r, named, all: withImplied(new Set([...named, ...r.competencies])) };
  });
  const picked: { title: string; adds: string[] }[] = [];
  while (picked.length < MAX_COURSES) {
    // A course whose title names the requirement counts double: the title is all a reader sees.
    const ranked = pool
      .map((c) => ({ c, adds: [...wanted].filter((id) => c.all.has(id)) }))
      .filter((x) => x.adds.length && !picked.some((p) => p.title === x.c.record.title))
      .map((x) => ({ ...x, value: x.adds.reduce((n, id) => n + (x.c.named.has(id) ? 2 : 1), 0) }))
      .sort((a, b) => b.value - a.value || a.c.record.code.localeCompare(b.c.record.code));
    const best = ranked[0];
    if (!best) break;
    picked.push({ title: best.c.record.title, adds: best.adds });
    for (const id of best.adds) wanted.delete(id);
  }
  return picked.length >= MIN_COURSES ? picked : [];
}

export interface CourseworkDecision { added: string[]; reason: string }

/** Adds the line when it helps and the page still fits with everything else kept; otherwise returns the content as it was. */
export async function addCourseworkLine(
  content: ResumeContent,
  input: { records: readonly CourseworkRecord[]; jobText: string; targetPages: number; pages: (c: ResumeContent) => Promise<number> },
): Promise<{ content: ResumeContent; decision: CourseworkDecision }> {
  const skip = (reason: string) => ({ content, decision: { added: [], reason } });
  const index = content.entries.findIndex((e) => e.section === "education");
  if (index < 0) return skip("no education entry");
  if (content.entries[index].bullets.some((b) => /coursework/i.test(b.text))) return skip("the entry already lists coursework");
  const picked = selectCourses(input.records, input.jobText, content);
  if (!picked.length) return skip("coursework adds little the page does not already show");
  for (let n = picked.length; n >= MIN_COURSES; n--) {
    const titles = picked.slice(0, n).map((p) => p.title);
    const next = structuredClone(content);
    const entry = next.entries[index];
    if (entry.bullets.length >= 12) return skip("the education entry is full");
    entry.bullets.push({ id: "coursework", text: `${LABEL}${titles.join(", ")}`, sourceIds: [`exp:${entry.experienceId}`], origin: "master" });
    if (await input.pages(next) <= input.targetPages) return { content: next, decision: { added: titles, reason: `adds ${[...new Set(picked.slice(0, n).flatMap((p) => p.adds))].join(", ")}` } };
  }
  return skip("it would not fit on the page without removing other content");
}
