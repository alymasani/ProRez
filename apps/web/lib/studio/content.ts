/**
 * Milestone 6 document content: the structured, validated form of a tailored
 * résumé or cover letter version. Stored as JSON on resume_artifacts /
 * cover_letter_artifacts (immutable once written). Every bullet and paragraph
 * carries the ids of the master accomplishments/experiences that support it.
 */
import { createHash } from "node:crypto";
import { z } from "zod";

const text = (max: number) => z.string().max(max);
const id = z.string().min(1).max(80);

export const bulletOrigins = ["master", "ai", "manual"] as const;
export const bulletSchema = z.strictObject({
  id,
  text: text(600).min(1),
  /** Accomplishment ids (or "exp:<experienceId>") that support the bullet. */
  sourceIds: z.array(id).max(8),
  origin: z.enum(bulletOrigins),
  /** Locked by the owner: AI revisions may not change, move or remove it. */
  locked: z.boolean().optional(),
});
export type Bullet = z.infer<typeof bulletSchema>;

export const entrySchema = z.strictObject({
  experienceId: id,
  section: z.enum(["experience", "projects", "education"]),
  title: text(200),
  organization: text(200),
  location: text(120),
  dates: text(80),
  /** Technology line under the heading (only entries from the master record). */
  technologies: text(300),
  bullets: z.array(bulletSchema).max(12),
  /** Locked by the owner: the whole entry (heading, bullets, inclusion) is fixed for AI revisions. */
  locked: z.boolean().optional(),
});
export type ResumeEntry = z.infer<typeof entrySchema>;

export const headerSchema = z.strictObject({
  name: text(120),
  headline: text(160),
  email: text(160),
  phone: text(40),
  location: text(120),
  links: z.array(z.strictObject({ label: text(80), url: text(300) })).max(6),
});
export type ResumeHeader = z.infer<typeof headerSchema>;

export const resumeSections = ["summary", "skills", "experience", "projects", "education", "awards"] as const;
export type ResumeSection = typeof resumeSections[number];

export const resumeContentSchema = z.strictObject({
  kind: z.literal("resume"),
  header: headerSchema,
  summary: z.strictObject({ text: text(1200), sourceIds: z.array(id).max(20), origin: z.enum(bulletOrigins) }),
  skills: z.array(z.strictObject({ group: text(60), items: z.array(text(60)).max(30) })).max(8),
  entries: z.array(entrySchema).max(30),
  awards: z.array(text(300)).max(10),
  sectionOrder: z.array(z.enum(resumeSections)).min(1).max(6),
  pageLimit: z.union([z.literal(1), z.literal(2)]),
  /** Section-level locks (optional; versions written before locks existed have none). */
  locks: z.strictObject({ summary: z.boolean().optional(), skills: z.boolean().optional(), order: z.boolean().optional() }).optional(),
});
export type ResumeContent = z.infer<typeof resumeContentSchema>;

export const letterTones = ["formal", "conversational", "concise"] as const;
export const letterLengths = ["short", "standard", "detailed"] as const;
export const LETTER_WORD_TARGETS: Record<typeof letterLengths[number], [number, number]> = { short: [150, 230], standard: [250, 350], detailed: [350, 450] };

export const paragraphSchema = z.strictObject({ id, text: text(2000).min(1), sourceIds: z.array(id).max(12), origin: z.enum(bulletOrigins) });
export type Paragraph = z.infer<typeof paragraphSchema>;

export const letterContentSchema = z.strictObject({
  kind: z.literal("cover_letter"),
  header: headerSchema,
  date: text(40),
  recipient: z.strictObject({ company: text(200), lines: z.array(text(200)).max(4) }),
  greeting: text(120),
  paragraphs: z.array(paragraphSchema).min(1).max(8),
  closing: text(60),
  signature: text(120),
  tone: z.enum(letterTones),
  length: z.enum(letterLengths),
  /**
   * Cover Letter Studio V2: page layout pinned with the version. Absent = the résumé-matched template (every letter
   * written before V2 keeps exactly its current look and content hash). "reference-v1" = the MANCITY reference layout.
   */
  layout: z.enum(["reference-v1"]).optional(),
  /** The position title shown under the date in the reference layout (e.g. "Software Developer Intern (R-1234)"). */
  position: text(200).optional(),
  /** One line under the typed name in the reference layout (the owner's saved `signOffLine`). */
  affiliation: text(120).optional(),
  /**
   * CL4: the résumé this letter was written against (immutable with the version). Absent on letters from before CL4.
   * Freshness compares résumé CONTENT hashes, so restoring or re-selecting an identical résumé does not stale a review.
   */
  basis: z.strictObject({ resumeVersionId: z.string().max(80).nullable(), resumeContentHash: z.string().max(80).nullable() }).optional(),
});
export type LetterContent = z.infer<typeof letterContentSchema>;

/** Stable hash of a content object (key order independent). */
export function contentHash(value: unknown): string {
  return createHash("sha256").update(stableStringify(value)).digest("hex");
}

export function stableStringify(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.keys(value as object).sort().map((k) => `${JSON.stringify(k)}:${stableStringify((value as Record<string, unknown>)[k])}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

/** All visible text of a résumé, in reading order (used by checks and the fact guard). */
export function resumeText(c: ResumeContent): string {
  const parts: string[] = [c.header.name, c.header.headline, [c.header.email, c.header.phone, c.header.location, ...c.header.links.map((l) => l.url)].filter(Boolean).join(" | ")];
  for (const section of c.sectionOrder) {
    if (section === "summary" && c.summary.text) parts.push("Summary", c.summary.text);
    if (section === "skills" && c.skills.length) parts.push("Skills", ...c.skills.map((g) => `${g.group}: ${g.items.join(", ")}`));
    if (section === "experience" || section === "projects" || section === "education") {
      const entries = c.entries.filter((e) => e.section === section);
      if (!entries.length) continue;
      parts.push(SECTION_TITLES[section]);
      for (const e of entries) parts.push([e.title, e.organization, e.location, e.dates].filter(Boolean).join(" "), e.technologies, ...e.bullets.map((b) => b.text));
    }
    if (section === "awards" && c.awards.length) parts.push("Awards", ...c.awards);
  }
  return parts.filter(Boolean).join("\n");
}

export function letterText(c: LetterContent): string {
  return [c.header.name, c.date, c.position ?? "", c.recipient.company, ...c.recipient.lines, c.greeting, ...c.paragraphs.map((p) => p.text), c.closing, c.signature].filter(Boolean).join("\n");
}

export const SECTION_TITLES: Record<ResumeSection, string> = {
  summary: "Summary", skills: "Technical Skills", experience: "Experience", projects: "Projects", education: "Education", awards: "Awards",
};

export function wordCount(s: string): number {
  return s.split(/\s+/).filter(Boolean).length;
}
