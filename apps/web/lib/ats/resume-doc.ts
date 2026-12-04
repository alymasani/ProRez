/**
 * The résumé as the ATS engine reads it: lines tagged with their section, the
 * roles with dates, and the education entries. Built from a structured ProRez
 * résumé (exact) or from text extracted from a PDF/DOCX (heading detection).
 */
import type { ResumeContent } from "../studio/content";

export type SectionKind = "header" | "summary" | "experience" | "projects" | "education" | "skills" | "awards" | "other";
export interface DocLine { text: string; section: SectionKind; entry: string | null }
export interface DocRole { title: string; organization: string; section: "experience" | "projects"; start: Date | null; end: Date | null; text: string }
export interface DocEducation { text: string; start: Date | null; end: Date | null; inProgress: boolean }
export interface ResumeDoc { lines: DocLine[]; roles: DocRole[]; education: DocEducation[]; text: string }

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const DATE = /\b(?:(jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\.?\s+)?((?:19|20)\d{2})\b/gi;

/** "May 2025 – Aug. 2025", "Sep. 2022 – May 2027 (expected)", "2024 – Present". */
export function parseRange(text: string, now = new Date()): { start: Date | null; end: Date | null; current: boolean; expected: boolean } {
  const found: Date[] = [];
  DATE.lastIndex = 0;
  for (let m = DATE.exec(text); m; m = DATE.exec(text)) {
    const month = m[1] ? MONTHS.indexOf(m[1].slice(0, 3).toLowerCase()) : 0;
    found.push(new Date(Date.UTC(Number(m[2]), Math.max(0, month), 1)));
  }
  const current = /\b(?:present|current|now|ongoing)\b/i.test(text);
  const expected = /\bexpected|anticipated\b/i.test(text);
  const start = found[0] ?? null;
  const end = current ? now : found.length > 1 ? found[found.length - 1] : start;
  return { start, end, current, expected: expected || (!!end && end > now) };
}

export function fromContent(c: ResumeContent, now = new Date()): ResumeDoc {
  const lines: DocLine[] = [];
  const push = (text: string, section: SectionKind, entry: string | null = null) => { if (text.trim()) lines.push({ text, section, entry }); };
  push([c.header.name, c.header.email, c.header.phone, c.header.location, ...c.header.links.map((l) => l.url)].filter(Boolean).join(" | "), "header");
  push(c.summary.text, "summary");
  const roles: DocRole[] = [];
  const education: DocEducation[] = [];
  for (const e of c.entries) {
    const section: SectionKind = e.section;
    push([e.title, e.organization, e.technologies, e.location, e.dates].filter(Boolean).join(" | "), section, e.experienceId);
    for (const b of e.bullets) push(b.text, section, e.experienceId);
    const range = parseRange(e.dates, now);
    if (e.section === "education") education.push({ text: [e.title, e.organization, e.dates].join(" | "), start: range.start, end: range.end, inProgress: range.expected || range.current });
    else roles.push({ title: e.title, organization: e.organization, section: e.section, start: range.start, end: range.end, text: [e.title, e.organization, e.technologies, ...e.bullets.map((b) => b.text)].join("\n") });
  }
  for (const g of c.skills) push(`${g.group}: ${g.items.join(", ")}`, "skills");
  for (const a of c.awards) push(a, "awards");
  return { lines, roles, education, text: lines.map((l) => l.text).join("\n") };
}

const HEADING: [RegExp, SectionKind][] = [
  [/^(?:summary|profile|professional summary|objective|about me)$/i, "summary"],
  [/^(?:experience|work experience|professional experience|employment(?: history)?|relevant experience|engineering experience)$/i, "experience"],
  [/^(?:projects?|technical projects|personal projects|selected projects|academic projects)$/i, "projects"],
  [/^(?:education|academic background)$/i, "education"],
  [/^(?:skills|technical skills|technologies|core competencies|tools)$/i, "skills"],
  [/^(?:awards|honou?rs|achievements|certifications?(?: and awards)?|awards and certifications)$/i, "awards"],
];

/** Section-tagged lines from extracted document text (ATS-style reading: headings start sections). */
export function fromText(text: string, now = new Date()): ResumeDoc {
  const lines: DocLine[] = [];
  let section: SectionKind = "header";
  let entry = 0;
  for (const raw of text.split(/\r?\n/)) {
    const t = raw.replace(/\s+/g, " ").trim();
    if (!t) continue;
    const h = t.length < 40 ? HEADING.find(([re]) => re.test(t.replace(/[:\s]+$/, ""))) : undefined;
    if (h) { section = h[1]; continue; }
    if (!/^[•\-*▪◦·]/.test(t) && DATE.test(t)) entry++;
    DATE.lastIndex = 0;
    lines.push({ text: t.replace(/^[•\-*▪◦·]\s*/, ""), section, entry: section === "experience" || section === "projects" || section === "education" ? `e${entry}` : null });
  }
  const roles: DocRole[] = [];
  const education: DocEducation[] = [];
  const byEntry = new Map<string, DocLine[]>();
  for (const l of lines) if (l.entry) byEntry.set(l.entry, [...(byEntry.get(l.entry) ?? []), l]);
  for (const ls of byEntry.values()) {
    const head = ls.slice(0, 2).map((l) => l.text).join(" ");
    const range = parseRange(head, now);
    if (ls[0].section === "education") education.push({ text: head, start: range.start, end: range.end, inProgress: range.expected || range.current });
    else roles.push({ title: ls[0].text.split("|")[0].replace(/\s{2,}.*/, "").trim(), organization: (ls[1]?.text ?? "").split("|")[0].trim(), section: ls[0].section as "experience" | "projects", start: range.start, end: range.end, text: ls.map((l) => l.text).join("\n") });
  }
  return { lines, roles, education, text: lines.map((l) => l.text).join("\n") };
}
