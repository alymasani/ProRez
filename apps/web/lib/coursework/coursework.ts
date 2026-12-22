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

/**
 * Concepts coursework can show that the matching taxonomy does not carry. They stay local to coursework records, so
 * recommendation and ATS vocabulary is unchanged.
 */
export const COURSE_CONCEPTS: Record<string, string> = {
  "software-architecture": "Software architecture", "software-design": "Software design", "software-modelling": "Software modelling",
  "program-comprehension": "Analysing existing codebases and architectures", sdlc: "Software development lifecycle",
  "data-engineering": "Large-scale data processing", "computer-architecture": "Computer organisation and architecture",
  "digital-logic": "Digital logic", circuits: "Electrical circuit analysis", "linear-algebra": "Linear algebra",
  "discrete-math": "Discrete mathematics", "technical-communication": "Technical communication",
  "engineering-design": "Engineering design process", "project-management": "Engineering project management",
  "performance-evaluation": "Software performance evaluation",
};

const RULES: readonly (readonly [string, RegExp])[] = [
  ["software-architecture", /\bsoftware architectures?\b/i],
  ["software-design", /\bsoftware design\b|\bmethods for designing\b|\bdesign for non-functional\b|\babstraction, modularity\b/i],
  ["software-modelling", /\bsoftware modell?ing\b/i],
  ["program-comprehension", /\bprogram comprehension\b|\banalysis of existing architectures\b/i],
  ["sdlc", /\bsoftware development lifecycles?\b/i],
  ["data-engineering", /\blarge-scale data processing\b|\bscalable data\b/i],
  ["computer-architecture", /\bcomputer (?:organi[sz]ation|architecture)\b/i],
  ["digital-logic", /\bboolean algebra\b|\bcombinational logic\b|\bdigital circuits\b/i],
  ["circuits", /\bcircuit analysis\b|\belectrical circuits\b/i],
  ["linear-algebra", /\bmatri(?:x|ces)\b|\blinear (?:equations|algebra|methods)\b/i],
  ["discrete-math", /\bdiscrete mathematics\b|\bproof (?:techniques|methods)\b/i],
  ["technical-communication", /\btechnical communication\b/i],
  ["engineering-design", /\bengineering design\b|\bdesign methodology\b/i],
  ["project-management", /\bproject management\b/i],
  ["performance-evaluation", /\bperformance evaluation\b/i],
  ["data-structures", /\bdata structures\b|\bprocessing and algorithms\b/i],
  ["data-analysis", /\bdata (?:analysis|manipulation|analytics)\b|\bcleaning data\b|\bextracting, cleaning\b|\banalytics frameworks\b/i],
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
/** A competency the repository inventory observed. Only code the owner wrote or contributed to raises the depth. */
export interface RepoSupport { skillId: string; repos: string[]; involvement: string; eligibility: string }

export interface SkillRecord {
  skillId: string;
  courses: { key: string; status: Course["status"]; phrase: string; source: Course["descriptionSource"] }[];
  /** The strongest evidence level from any source; coursework never lowers it. */
  depth: EvidenceDepth;
  alsoSupportedBy: string[];
  repositories: string[];
  alreadyOnRecord: boolean;
  countsTowardCoverage: boolean;
  /** needs_confirmation: only unverified course text (search summary or title) stands behind it. */
  certainty: "supported" | "needs_confirmation";
}

/** One unified record per competency: coursework, verified record links (project, employment) and repository evidence. */
const COURSE_REPO = /(?:ENSF|ENCM|SENG|ENEL|ENDG)[-_ ]?\d{3}|\/Lab\d/i;

export function buildSkillRecords(courses: readonly Course[], support: readonly SkillSupport[], recordSkills: ReadonlySet<string>, repo: readonly RepoSupport[] = []): SkillRecord[] {
  const by = new Map<string, SkillRecord>();
  for (const c of courses) for (const { skillId, phrase } of deriveCompetencies(c)) {
    const p = by.get(skillId) ?? { skillId, courses: [], depth: "coursework_exposure" as EvidenceDepth, alsoSupportedBy: [], repositories: [], alreadyOnRecord: recordSkills.has(skillId), countsTowardCoverage: false, certainty: "needs_confirmation" as SkillRecord["certainty"] };
    p.courses.push({ key: courseKey(c), status: c.status, phrase, source: c.descriptionSource });
    if (countsNow(c)) p.countsTowardCoverage = true;
    if (countsNow(c) && c.descriptionSource === "official_calendar") p.certainty = "supported";
    by.set(skillId, p);
  }
  const courseProjects = new Set(courses.filter(countsNow).flatMap((c) => c.projects));
  const raise = (p: SkillRecord, depth: EvidenceDepth) => { if (DEPTH.indexOf(depth) > DEPTH.indexOf(p.depth)) p.depth = depth; p.certainty = "supported"; };
  for (const p of by.values()) {
    for (const s of support.filter((x) => x.skillId === p.skillId && x.verified && x.experienceKind !== "education")) {
      raise(p, s.experienceKind === "employment" ? "professional" : courseProjects.has(s.experienceTitle) ? "academic_implementation" : "independent_project");
      if (!p.alsoSupportedBy.includes(s.experienceTitle)) p.alsoSupportedBy.push(s.experienceTitle);
    }
    for (const r of repo.filter((x) => x.skillId === p.skillId && x.eligibility === "eligible" && x.involvement !== "teammate" && x.involvement !== "none")) {
      // Course-named repositories are academic work; any other authored repository is independent project work.
      raise(p, r.repos.every((x) => COURSE_REPO.test(x)) ? "academic_implementation" : "independent_project");
      p.repositories = [...new Set([...p.repositories, ...r.repos])];
    }
  }
  return [...by.values()].sort((a, b) => a.skillId.localeCompare(b.skillId));
}
