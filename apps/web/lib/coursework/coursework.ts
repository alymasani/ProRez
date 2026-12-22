/**
 * Academic coursework as an evidence source (proposals only; nothing here writes to the database).
 *
 * Competencies come from the official calendar description through an explicit phrase table, so every proposal quotes
 * the words that support it. A general description never yields a framework, library or tool it does not name.
 * A course is evidence of exposure; hands-on or independent evidence comes from projects and employment, and registered
 * (future) courses never count toward current qualification coverage.
 */
import { z } from "zod";

export const courseSchema = z.object({
  code: z.string().regex(/^[A-Z]{4} \d{3}[AB]?$/),
  title: z.string().min(3),
  /** Distinguishes special-topics offerings that share one course code. */
  topic: z.string().nullable().default(null),
  status: z.enum(["completed", "awaiting_results", "registered"]),
  /** academic_record: on the owner's record; owner_stated: an association the documents do not show. */
  basis: z.enum(["academic_record", "owner_stated"]).default("academic_record"),
  description: z.string().nullable().default(null),
  /** Only "official_calendar" text is verbatim; "search_summary" is unverified; "none" derives from the title alone. */
  descriptionSource: z.enum(["official_calendar", "search_summary", "none"]),
  sourceUrl: z.string().url().nullable().default(null),
  /** Master-record entry titles that are this course's project work. */
  projects: z.array(z.string()).default([]),
});
export type Course = z.infer<typeof courseSchema>;
export const courseworkManifest = z.object({ courses: z.array(courseSchema) });

export const courseKey = (c: Pick<Course, "code" | "topic">) => (c.topic ? `${c.code} (${c.topic})` : c.code);
export const countsNow = (c: Pick<Course, "status">) => c.status !== "registered";

const RULES: readonly (readonly [string, RegExp])[] = [
  ["data-structures", /\bdata structures\b/i],
  ["data-analysis", /\bdata (?:analysis|manipulation)\b|\bcleaning data\b|\bextracting, cleaning\b/i],
  ["statistics", /\bstatistics\b|\bprobability\b|\btests of hypotheses\b/i],
  ["ml", /\bmachine learning\b|\b(?:supervised|unsupervised) learning\b|\bdeep learning\b/i],
  ["sql", /\bstructured query language\b|\bsql\b/i],
  ["relational-design", /\bentity-relationship\b|\brelational\b.*\bnormali[sz]ation\b/i],
  ["version-control", /\brevision control\b|\bversion control\b/i],
  ["c", /\bC programming language\b/],
  ["oop", /\bobject-oriented\b/i],
  ["testing", /\bsoftware testing\b|\btools for testing\b/i],
  ["software-validation", /\bsoftware reliability\b|\bsoftware quality assurance\b/i],
  ["frontend", /\bfront-?end\b/i],
  ["backend", /\bback-?end\b/i],
  ["cloud", /\bcloud\b/i],
  ["ci", /\bcontinuous integration\b|\bCI\/CD\b/i],
  ["agile", /\bagile\b/i],
  ["microcontrollers", /\bmicrocontrollers?\b/i],
  ["embedded", /\bembedded\b/i],
  ["realtime-systems", /\breal-time\b/i],
  ["assembly", /\bassembly language\b/i],
  ["systems", /\boperating systems\b/i],
  ["concurrency", /\bconcurren(?:t|cy)\b|\bthreads\b/i],
  ["networking", /\bcomputer networks\b|\bsocket programming\b/i],
  ["security", /\bsecurity\b|\bsecure\b/i],
];

export interface CourseCompetency { skillId: string; phrase: string }
export function deriveCompetencies(c: Course): CourseCompetency[] {
  const text = `${c.title}. ${c.description ?? ""}`;
  return RULES.flatMap(([skillId, re]) => { const m = re.exec(text); return m ? [{ skillId, phrase: m[0] }] : []; });
}

export type EvidenceDepth = "coursework_exposure" | "academic_implementation" | "independent_project" | "professional";
const DEPTH: readonly EvidenceDepth[] = ["coursework_exposure", "academic_implementation", "independent_project", "professional"];

export interface SkillSupport { skillId: string; experienceTitle: string; experienceKind: string; verified: boolean }

export interface CourseworkProposal {
  skillId: string;
  courses: { key: string; status: Course["status"]; phrase: string; source: Course["descriptionSource"] }[];
  /** Deepest evidence across coursework and already-verified record links. */
  depth: EvidenceDepth;
  alsoSupportedBy: string[];
  alreadyOnRecord: boolean;
  countsTowardCoverage: boolean;
}

/** One proposal per competency across courses, cross-referenced with the record's verified evidence. */
export function buildProposals(courses: readonly Course[], support: readonly SkillSupport[], recordSkills: ReadonlySet<string>): CourseworkProposal[] {
  const by = new Map<string, CourseworkProposal>();
  for (const c of courses) for (const { skillId, phrase } of deriveCompetencies(c)) {
    const p = by.get(skillId) ?? { skillId, courses: [], depth: "coursework_exposure" as EvidenceDepth, alsoSupportedBy: [], alreadyOnRecord: recordSkills.has(skillId), countsTowardCoverage: false };
    p.courses.push({ key: courseKey(c), status: c.status, phrase, source: c.descriptionSource });
    if (countsNow(c)) p.countsTowardCoverage = true;
    by.set(skillId, p);
  }
  const courseProjects = new Set(courses.filter(countsNow).flatMap((c) => c.projects));
  for (const p of by.values()) {
    for (const s of support.filter((x) => x.skillId === p.skillId && x.verified && x.experienceKind !== "education")) {
      const depth: EvidenceDepth = s.experienceKind === "employment" ? "professional" : courseProjects.has(s.experienceTitle) ? "academic_implementation" : "independent_project";
      if (DEPTH.indexOf(depth) > DEPTH.indexOf(p.depth)) p.depth = depth;
      if (!p.alsoSupportedBy.includes(s.experienceTitle)) p.alsoSupportedBy.push(s.experienceTitle);
    }
  }
  return [...by.values()].sort((a, b) => a.skillId.localeCompare(b.skillId));
}
