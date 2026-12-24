/**
 * Master résumé evidence (Milestone 6A): the authoritative facts every tailored
 * document is built from. Experiences, skills and evidence are the Milestone 4
 * records; this adds the header/summary (master_resumes) and bullet-level
 * accomplishments with verification state (resume_accomplishments).
 *
 * Nothing here calls a model. Imports never delete or overwrite existing text:
 * they add missing records and update verification flags.
 */
import { mostRecentFirst } from "./presentation";
import { toSkillRows } from "./skill-rows";
import { studioEvidence } from "../intelligence/eligibility";
import type { PrismaClient } from "../generated/prisma/client";
import { skillMentions } from "../recommend/engine";
import { skillCatalog } from "../skills/catalog";
import { contentHash, type ResumeContent, type ResumeEntry, type ResumeHeader } from "./content";
import { fitResumeToPages } from "./fit";
import { DEFAULT_TEMPLATE, isTemplate } from "./render";
import { evidenceModeFromEnv, loadProfileRows } from "../profile/load";
import { applyProjection, projectStructured } from "../profile/projection";
import { structuredText, type StructuredEvidence } from "../profile/types";
import { markEvidenceMutated, readEvidenceWithLocalCache, type EvidenceReadPolicy } from "../cache/evidence-cache";

export type Verification = "verified" | "needs_verification" | "unverified";
export interface EvidenceAccomplishment {
  id: string; text: string; verification: Verification; note: string; archived: boolean; position: number;
  /** M16: approved structured facts (metrics with qualifiers, technologies, ownership, status). Present only in `structured` evidence mode. */
  structured?: StructuredEvidence;
}
export interface EvidenceExperience {
  id: string; kind: string; title: string; organization: string | null; role: string | null; location: string | null;
  startDate: Date | null; endDate: Date | null; isCurrent: boolean; description: string; technologies: string[]; source: string;
  accomplishments: EvidenceAccomplishment[];
  /**
   * Set only by the eligibility policy (lib/intelligence/eligibility.ts). "team": team work whose personal scope is
   * unconfirmed. "units": the owner confirmed personal ownership of every shown accomplishment, but not sole authorship
   * of the whole entry (no "solely", "single-handedly" or similar wording).
   */
  attribution?: "team" | "units";
}
export interface EvidenceSkill { skillId: string; name: string; category: string; verification: string }
export interface Award { text: string; verification: Verification; note?: string }
export interface ResumePreferences { terminology?: string; detailLevel?: "concise" | "balanced" | "detailed"; bulletLength?: "short" | "standard"; sectionOrder?: string[] }
export interface Evidence {
  userId: string;
  header: ResumeHeader;
  summary: string;
  awards: Award[];
  letterPreferences: { tone?: string; length?: string; instructions?: string; template?: string; resumePreferences?: ResumePreferences; aiConsent?: { gemini?: { grantedAt: string; version: string } } };
  experiences: EvidenceExperience[];
  skills: EvidenceSkill[];
  masterVersion: number;
  /** Hash of every fact above: changes when the master record changes. */
  hash: string;
  /** Authoritative domain revision from `sync_revisions(user_id, 'evidence', rev)` when available (M20.1 §H). */
  evidenceRevision?: number;
}

/** Skill verification states that count as the owner's claim (rejected never does). */
export const CLAIMED_SKILL_STATES = ["user_confirmed", "document_supported", "project_supported"];

export async function loadEvidenceAuthoritative(db: PrismaClient, userId: string): Promise<Evidence> {
  const [master, experiences, skills] = await Promise.all([
    db.masterResume.findUnique({ where: { userId } }),
    db.experience.findMany({ where: { userId }, orderBy: [{ startDate: "desc" }, { createdAt: "asc" }], include: { accomplishments: { orderBy: [{ position: "asc" }, { createdAt: "asc" }] } } }),
    db.userSkill.findMany({ where: { userId, verification: { not: "rejected" } }, include: { skill: { select: { name: true, category: true } } } }),
  ]);
  const header: ResumeHeader = {
    name: master?.fullName ?? "", headline: master?.headline ?? "", email: master?.email ?? "", phone: master?.phone ?? "", location: master?.location ?? "",
    links: Array.isArray(master?.links) ? (master.links as { label: string; url: string }[]).slice(0, 6) : [],
  };
  const evidence: Omit<Evidence, "hash"> = {
    userId, header, summary: master?.summary ?? "",
    awards: Array.isArray(master?.awards) ? (master.awards as unknown as Award[]) : [],
    letterPreferences: (master?.letterPreferences ?? {}) as Evidence["letterPreferences"],
    masterVersion: master?.version ?? 0,
    experiences: experiences.map((e) => ({
      id: e.id, kind: e.kind, title: e.title, organization: e.organization, role: e.role, location: e.location, startDate: e.startDate, endDate: e.endDate,
      isCurrent: e.isCurrent, description: e.description, technologies: e.technologies, source: e.source,
      accomplishments: e.accomplishments.map((a) => ({ id: a.id, text: a.text, verification: (e.source === "project_builder" ? "unverified" : a.verification) as Verification, note: a.note, archived: a.archived, position: a.position })),
    })),
    skills: skills.map((s) => ({ skillId: s.skillId, name: s.skill.name, category: s.skill.category, verification: s.verification })),
  };
  // An accomplishment that restates an award marked "verify" (e.g. a team placing) needs the same confirmation.
  const flaggedAwards = evidence.awards.filter((a) => a.verification !== "verified");
  for (const x of evidence.experiences) for (const a of x.accomplishments) {
    if (a.verification === "verified" && flaggedAwards.some((aw) => similarity(a.text, aw.text) >= 0.6)) {
      a.verification = "needs_verification";
      a.note = `${a.note ? `${a.note} ` : ""}Same fact as an award marked "verify" in the master résumé.`.trim();
    }
  }
  const legacy: Evidence = { ...evidence, hash: contentHash({ ...evidence, letterPreferences: undefined }) };
  // M16: default `legacy` mode never reads the Master Profile tables and returns exactly the pre-M16 evidence and hash.
  // M17: a direct Studio generator applies the expanded eligibility policy everywhere evidence is loaded (default: unchanged).
  if (evidenceModeFromEnv() !== "structured") return studioEvidence(legacy);
  return studioEvidence(applyProjection(legacy, projectStructured(await loadProfileRows(db, userId))));
}

/**
 * Loads the owner's evidence. Routes through the opt-in local SQLite read cache
 * (`PROREZ_LOCAL_CACHE_ENABLED=true`, default OFF) with exact read parity.
 */
export async function loadEvidence(
  db: PrismaClient,
  userId: string,
  opts: { policy?: EvidenceReadPolicy } = {},
): Promise<Evidence> {
  const { evidence } = await readEvidenceWithLocalCache(
    db,
    userId,
    (tx) => loadEvidenceAuthoritative(tx, userId),
    { policy: opts.policy },
  );
  return evidence;
}

/** Every factual string in the master record (the fact guard's corpus). */
export function evidenceCorpus(e: Evidence): string {
  return [
    e.header.name, e.header.headline, e.header.location, e.summary, ...e.awards.map((a) => a.text),
    ...e.experiences.flatMap((x) => [x.title, x.organization ?? "", x.role ?? "", x.location ?? "", x.description, x.technologies.join(", "), ...x.accomplishments.filter((a) => !a.archived).map((a) => (a.structured ? `${a.text}\n${structuredText(a.structured)}` : a.text))]),
    ...e.skills.filter((s) => CLAIMED_SKILL_STATES.includes(s.verification)).map((s) => s.name),
  ].filter(Boolean).join("\n");
}

export function accomplishmentIndex(e: Evidence) {
  const map = new Map<string, { experience: EvidenceExperience; accomplishment: EvidenceAccomplishment }>();
  for (const experience of e.experiences) for (const accomplishment of experience.accomplishments) map.set(accomplishment.id, { experience, accomplishment });
  return map;
}

// ---------------------------------------------------------------------------
// Base tailored résumé (deterministic: relevance ranking, no model)
// ---------------------------------------------------------------------------

const SECTION_OF: Record<string, ResumeEntry["section"] | undefined> = {
  employment: "experience", project: "projects", hackathon: "projects", open_source: "projects", research: "projects", work_sample: "projects",
  education: "education", certification: "education", training: "education",
};
const MONTHS = ["Jan.", "Feb.", "Mar.", "Apr.", "May", "Jun.", "Jul.", "Aug.", "Sep.", "Oct.", "Nov.", "Dec."];
const month = (d: Date) => `${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}`;

export function formatDates(x: Pick<EvidenceExperience, "kind" | "startDate" | "endDate" | "isCurrent">, today = new Date()): string {
  if (x.kind === "certification") return x.startDate ? String(x.startDate.getUTCFullYear()) : "";
  if (!x.startDate && !x.endDate) return "";
  const start = x.startDate ? month(x.startDate) : "";
  if (x.isCurrent || (!x.endDate && x.startDate)) return `${start} – Present`;
  const end = x.endDate!;
  const endText = end > today ? `${month(end)} (expected)` : month(end);
  if (x.startDate && x.startDate.getUTCFullYear() === end.getUTCFullYear() && x.startDate.getUTCMonth() === end.getUTCMonth()) return month(end);
  return start ? `${start} – ${endText}` : endText;
}

/**
 * Resolves the résumé section for an experience without conflating presentation with employment status.
 * Industry-sponsored engineering capstones (e.g. ParaGuardian, sponsored by Garmin) are eligible under
 * Engineering Experience while keeping `kind = "project"` (never represented as conventional employment).
 */
export function sectionOfExperience(x: Pick<EvidenceExperience, "kind" | "title" | "description">): ResumeEntry["section"] | undefined {
  if (x.kind === "project" && /\bcapstone\b/i.test(x.title) && /\bsponsored\b/i.test(`${x.title} ${x.description}`)) {
    return "experience";
  }
  return SECTION_OF[x.kind];
}

export function entryFromExperience(x: EvidenceExperience, accomplishments: EvidenceAccomplishment[]): ResumeEntry | null {
  const section = sectionOfExperience(x);
  if (!section) return null;
  const useTitle = section === "education" || section === "projects";
  return {
    experienceId: x.id, section,
    title: useTitle ? x.title : (x.role || x.title),
    organization: x.organization ?? "",
    location: x.location ?? "",
    dates: formatDates(x),
    technologies: x.technologies.slice(0, 6).join(", "),
    bullets: accomplishments.map((a) => ({ id: `b-${a.id}`, text: a.text, sourceIds: [a.id], origin: "master" as const })),
  };
}

/** Requirement skills of a job, by catalogue id (deterministic extraction). */
export function relevance(text: string, wanted: ReadonlySet<string>): number {
  if (!wanted.size) return 0;
  return skillMentions(text).filter((m) => wanted.has(m.skillId)).length;
}

/**
 * Builds the first tailored version from the master record: every employment
 * and education entry, the most relevant projects, the most relevant bullets,
 * claimed skills with the job's skills first. Unverified (AI-assisted) bullets
 * are left out by default; they can be added by hand and are then flagged.
 */
export function baseResume(e: Evidence, requirementSkillIds: readonly string[], pageLimit: 1 | 2 = 1): ResumeContent {
  const wanted = new Set(requirementSkillIds);
  const bulletCap = pageLimit === 1 ? { experience: 4, projects: 3 } : { experience: 6, projects: 4 };
  const projectCap = pageLimit === 1 ? 3 : 5;
  const usable = (x: EvidenceExperience) => x.accomplishments.filter((a) => !a.archived && a.verification !== "unverified");
  const scored = e.experiences.map((x) => ({ x, score: relevance([x.title, x.description, x.technologies.join(", "), ...usable(x).map((a) => a.text)].join("\n"), wanted) }));
  const entries: ResumeEntry[] = [];
  for (const section of ["experience", "projects", "education"] as const) {
    let pool = scored.filter(({ x }) => SECTION_OF[x.kind] === section && x.source !== "project_builder");
    // Degrees before certifications and training.
    if (section === "education") pool = [...pool].sort((a, b) => Number(a.x.kind !== "education") - Number(b.x.kind !== "education"));
    if (section === "projects") pool = pool.filter(({ x }) => usable(x).length > 0).sort((a, b) => b.score - a.score).slice(0, projectCap);
    for (const { x } of pool) {
      const cap = section === "education" ? 3 : bulletCap[section];
      const bullets = usable(x).map((a) => ({ a, r: relevance(a.text, wanted) })).sort((p, q) => q.r - p.r || p.a.position - q.a.position).slice(0, cap).map((p) => p.a);
      const entry = entryFromExperience(x, bullets);
      if (entry) entries.push(entry);
    }
  }
  const content: ResumeContent = {
    kind: "resume",
    header: e.header,
    summary: { text: e.summary, sourceIds: [], origin: "master" },
    skills: toSkillRows(groupSkills(e.skills, wanted)),
    entries: mostRecentFirst(entries),
    awards: e.awards.filter((a) => a.verification === "verified").map((a) => a.text).slice(0, 4),
    sectionOrder: e.summary ? ["summary", "education", "experience", "projects", "skills", "awards"] : ["education", "experience", "projects", "skills", "awards"],
    pageLimit,
  };
  // The caps above are upper bounds; leave out the least relevant bullets until it fits the page limit
  // in the owner's chosen template (bullets are already in relevance order).
  const template = isTemplate(e.letterPreferences?.template) ? e.letterPreferences.template : DEFAULT_TEMPLATE;
  return fitResumeToPages(content, template, pageLimit).content;
}

const CATEGORY_LABELS: Record<string, string> = {};
for (const s of skillCatalog) CATEGORY_LABELS[s.category] ??= s.category.replace(/_/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());

export function groupSkills(skills: readonly EvidenceSkill[], wanted: ReadonlySet<string>, maxGroups = 5, maxItems = 10) {
  const claimed = skills.filter((s) => CLAIMED_SKILL_STATES.includes(s.verification));
  const groups = new Map<string, EvidenceSkill[]>();
  for (const s of claimed) groups.set(s.category, [...(groups.get(s.category) ?? []), s]);
  return [...groups].map(([category, list]) => ({
    group: CATEGORY_LABELS[category] ?? category,
    items: list.sort((a, b) => Number(wanted.has(b.skillId)) - Number(wanted.has(a.skillId)) || a.name.localeCompare(b.name)).slice(0, maxItems).map((s) => s.name),
    weight: list.filter((s) => wanted.has(s.skillId)).length,
  })).sort((a, b) => b.weight - a.weight || b.items.length - a.items.length).slice(0, maxGroups).map(({ group, items }) => ({ group, items }));
}

// ---------------------------------------------------------------------------
// Master résumé Markdown import (format: "# Name", contact line, ## sections,
// ### / #### entries, "- " bullets with "⚠ **Verify:**" sub-lines)
// ---------------------------------------------------------------------------

export interface ParsedBullet { text: string; verification: Verification; note: string }
export interface ParsedEntry { section: "education" | "experience" | "projects"; title: string; organization: string; dates: string; technologies: string[]; location: string; bullets: ParsedBullet[] }
export interface ParsedMaster { name: string; email: string; phone: string; location: string; links: { label: string; url: string }[]; summary: string; awards: Award[]; entries: ParsedEntry[] }

const clean = (s: string) => s.replace(/`\[[^\]]*\]`/g, "").replace(/\[([^\]]+)\]\(([^)]+)\)/g, "$1").replace(/\*/g, "").replace(/\s+/g, " ").trim();
/** Text the owner marked as unconfirmed ("Year(s) to confirm", "role to confirm", trailing "?"). */
export const TO_CONFIRM = /\bto (?:confirm|verify)\b|\?\s*$/i;
const SKIP_BULLET = /^(?:\*alt:\*|\*note|\*?note:|\*\*evidence to add|\*\*archived|\*\*status)/i;

export function parseMasterMarkdown(md: string): ParsedMaster {
  const out: ParsedMaster = { name: "", email: "", phone: "", location: "", links: [], summary: "", awards: [], entries: [] };
  let section: string | null = null;
  let entry: ParsedEntry | null = null;
  let lastBullet: ParsedBullet | Award | null = null;
  let headerDone = false;
  const lines = md.replace(/\r\n/g, "\n").split("\n");
  for (const raw of lines) {
    const line = raw.trimEnd();
    if (/^# /.test(line) && !out.name) { out.name = clean(line.slice(2)); continue; }
    if (!headerDone && out.name && line.includes("|") && !line.startsWith(">") && !line.startsWith("#")) {
      for (const part of line.split("|").map((p) => p.trim())) {
        const link = /\[([^\]]+)\]\(([^)]+)\)/.exec(part);
        const value = link ? link[1] : part;
        if (/^mailto:/i.test(link?.[2] ?? "") || /@/.test(value)) out.email = value;
        else if (/^\+?[\d\s().-]{7,}$/.test(value)) out.phone = value;
        else if (/linkedin|github|\.com|\.io|\.dev|https?:/i.test(value)) out.links.push({ label: /linkedin/i.test(value) ? "LinkedIn" : /github/i.test(value) ? "GitHub" : "Website", url: value.replace(/^https?:\/\//, "") });
        else if (value) out.location = value;
      }
      headerDone = true;
      continue;
    }
    const h2 = /^## (.+)/.exec(line);
    if (h2) {
      const name = h2[1].toLowerCase();
      section = /education/.test(name) ? "education" : /^experience/.test(name) ? "experience" : /^projects/.test(name) ? "projects" : /award/.test(name) ? "awards" : /summary|profile/.test(name) ? "summary" : null;
      entry = null; lastBullet = null;
      continue;
    }
    if (!section) continue;
    if (section === "summary") { if (line.trim() && !line.startsWith(">")) out.summary = clean(`${out.summary} ${line}`); continue; }
    const h = /^(#{3,4}) (.+)/.exec(line);
    if (h) {
      const level = h[1].length;
      const body = h[2];
      if (section === "projects" && level === 3) { entry = null; continue; } // priority grouping
      if (section === "experience" && level === 4 && entry) { lastBullet = null; continue; } // sub-heading inside a role
      const [namePart, ...rest] = body.split(" | ");
      const titleSplit = namePart.split(" — ");
      let techs: string[] = [];
      let dates = "";
      if (rest.length) {
        const tail = rest.join(" | ");
        const [techPart, datePart] = tail.split(" — ");
        techs = clean(techPart).split(/,\s*/).filter(Boolean);
        dates = clean(datePart ?? "");
      }
      entry = { section: section as ParsedEntry["section"], title: clean(titleSplit[0]), organization: clean(titleSplit.slice(1).join(" — ")), dates, technologies: techs, location: "", bullets: [] };
      if (section === "education") {
        // "### Institution — City, AB" or "### Certification — 2024"
        const second = entry.organization;
        entry.organization = entry.title;
        if (/^\d{4}$/.test(second)) { entry.dates = second; entry.organization = ""; } else entry.location = second;
      }
      out.entries.push(entry);
      lastBullet = null;
      continue;
    }
    const trimmed = line.trim();
    const isMeta = entry && !trimmed.startsWith("-") && !trimmed.startsWith(">") && trimmed.includes("|") && !/^\*?\*?(?:status|note)/i.test(trimmed);
    if (entry && (isMeta || (/^\*[^*]/.test(trimmed) && !/^\*(?:note|pull)/i.test(trimmed)))) {
      // "*Tech, Tech* | City, AB | Mon. YYYY – Mon. YYYY", "City, AB | dates" or "*Degree* | dates".
      for (const [i, part] of trimmed.split("|").map((p) => clean(p)).entries()) {
        if (!part) continue;
        if (/\b(?:19|20)\d{2}\b|present|expected/i.test(part) && part.length < 60) entry.dates = part;
        else if (section === "education" && i === 0) entry.title = part;
        else if (/^[A-Z][\p{L} .'-]+, [A-Z][A-Za-z]{1,3}$/u.test(part)) entry.location = part;
        else if (/^sponsored by/i.test(part)) continue;
        else if (section !== "education" && !entry.technologies.length) entry.technologies = part.split(/,\s*/).filter(Boolean);
      }
      continue;
    }
    const top = /^- (.+)/.exec(line);
    if (top) {
      const content = top[1].trim();
      if (SKIP_BULLET.test(content)) { lastBullet = null; continue; }
      const flagged = TO_CONFIRM.test(content) ? "needs_verification" as const : "verified" as const;
      if (section === "awards") { const a: Award = { text: clean(content), verification: flagged }; out.awards.push(a); lastBullet = a; continue; }
      if (!entry) continue;
      const b: ParsedBullet = { text: clean(content), verification: flagged, note: "" };
      entry.bullets.push(b); lastBullet = b;
      continue;
    }
    const sub = /^\s{2,}- (.+)/.exec(line);
    if (sub && lastBullet) {
      const s = sub[1];
      if (/⚠\s*\*\*Verify/i.test(s)) { lastBullet.verification = "needs_verification"; lastBullet.note = clean(`${lastBullet.note ?? ""} ${s.replace(/⚠\s*\*\*Verify:\*\*/i, "Verify:")}`); }
      else if (/\*\*Evidence to add/i.test(s) && "note" in lastBullet) lastBullet.note = clean(`${lastBullet.note ?? ""} ${s}`).slice(0, 900);
    }
  }
  return out;
}

const STOP = new Set(["the", "and", "for", "with", "from", "that", "this", "into", "using", "a", "an", "of", "to", "in", "on", "by", "as", "at", "or", "its", "their"]);
export function words(s: string): Set<string> {
  return new Set(s.toLowerCase().replace(/[^\p{L}\p{N}+#.]+/gu, " ").split(" ").map((w) => w.replace(/\.$/, "")).filter((w) => w.length > 1 && !STOP.has(w)));
}
/** Overlap coefficient of significant words (1 = one text's words are all in the other). */
export function similarity(a: string, b: string): number {
  const x = words(a), y = words(b);
  if (!x.size || !y.size) return 0;
  let n = 0;
  for (const w of x) if (y.has(w)) n++;
  return n / Math.min(x.size, y.size);
}

const base = (s: string) => s.toLowerCase().replace(/\(.*?\)/g, "").replace(/[^\p{L}\p{N}]+/gu, " ").trim();
/** Structural family of a record: the master file's section decides it, never the institution's name. */
const isEducationKind = (kind: string) => kind === "education" || kind === "certification";
/**
 * Finds the existing record a parsed entry belongs to. An entry under "Education" only matches education or
 * certification records; an entry under "Experience" or "Projects" never matches an education record, even when
 * the organisation name contains the institution ("Student Organization of Aerospace Research, University of Calgary").
 */
export function matchExperience(entry: ParsedEntry, experiences: readonly EvidenceExperience[]): EvidenceExperience | null {
  const wantEducation = entry.section === "education";
  const pool = experiences.filter((x) => isEducationKind(x.kind) === wantEducation);
  const t = base(entry.title), o = base(entry.organization);
  const exact = pool.find((x) => base(x.title) === t && (!o || !x.organization || base(x.organization).includes(o) || o.includes(base(x.organization))));
  if (exact) return exact;
  if (wantEducation) {
    const edu = pool.find((x) => x.kind === "education" && x.organization && (base(x.organization) === t || base(x.organization) === o));
    if (edu) return edu;
  }
  return pool.find((x) => {
    const names = [base(x.title), base(x.organization ?? "")].filter((n) => n.length >= 5);
    return [t, o].filter((n) => n.length >= 5).some((n) => names.some((m) => m.includes(n) || n.includes(m)));
  }) ?? null;
}

export interface ImportSummary { header: boolean; matchedEntries: number; createdEntries: string[]; addedBullets: number; updatedBullets: number; awards: number }

/**
 * Merges a parsed master résumé into the owner's records. Adds missing
 * experiences and bullets, updates verification flags of matching bullets
 * (never upgrading AI-assisted unverified evidence), fills an empty header.
 * Existing text is never overwritten or deleted.
 */
export async function importMasterResume(db: PrismaClient, userId: string, parsed: ParsedMaster): Promise<ImportSummary> {
  const evidence = await loadEvidence(db, userId);
  const summary: ImportSummary = { header: false, matchedEntries: 0, createdEntries: [], addedBullets: 0, updatedBullets: 0, awards: 0 };
  await db.$transaction(async (tx) => {
    const existing = await tx.masterResume.findUnique({ where: { userId } });
    const keep = (a: string | undefined, b: string) => (a && a.trim() ? a : b);
    const header = {
      fullName: keep(existing?.fullName, parsed.name), email: keep(existing?.email, parsed.email), phone: keep(existing?.phone, parsed.phone),
      location: keep(existing?.location, parsed.location), summary: keep(existing?.summary, parsed.summary),
      links: Array.isArray(existing?.links) && (existing.links as unknown[]).length ? (existing.links as object) : parsed.links,
      awards: Array.isArray(existing?.awards) && (existing.awards as unknown[]).length ? (existing.awards as object) : (parsed.awards as unknown as object),
    };
    summary.awards = parsed.awards.length;
    await tx.masterResume.upsert({ where: { userId }, create: { userId, ...header }, update: { ...header, version: { increment: 1 } } });
    summary.header = true;
    for (const entry of parsed.entries) {
      let target = matchExperience(entry, evidence.experiences);
      if (!target) {
        const kind = entry.section === "education" ? (/certif/i.test(entry.title) ? "certification" : "education") : entry.section === "experience" ? "employment" : "project";
        const ref = `master-import:${base(`${entry.title} ${entry.organization}`).slice(0, 80)}`;
        const created = await tx.experience.upsert({
          where: { userId_sourceRef: { userId, sourceRef: ref } },
          create: { userId, kind, title: entry.title.slice(0, 200), organization: entry.organization || null, location: entry.location || null, description: entry.dates ? `Dates: ${entry.dates}` : "", technologies: entry.technologies.slice(0, 20), source: "imported", sourceRef: ref },
          update: {},
        });
        target = { id: created.id, kind, title: created.title, organization: created.organization, role: null, location: created.location, startDate: null, endDate: null, isCurrent: false, description: created.description, technologies: created.technologies, source: "imported", accomplishments: [] };
        evidence.experiences.push(target);
        summary.createdEntries.push(entry.title);
      } else summary.matchedEntries++;
      let position = Math.max(-1, ...target.accomplishments.map((a) => a.position)) + 1;
      for (const b of entry.bullets) {
        const match = target.accomplishments.find((a) => similarity(a.text, b.text) >= 0.6);
        if (match) {
          const verification = match.verification === "unverified" ? "unverified" : b.verification;
          if (verification !== match.verification || (b.note && b.note !== match.note)) {
            await tx.resumeAccomplishment.update({ where: { id: match.id }, data: { verification, note: b.note.slice(0, 1000) } });
            summary.updatedBullets++;
          }
          continue;
        }
        const created = await tx.resumeAccomplishment.create({ data: { userId, experienceId: target.id, text: b.text.slice(0, 1000), verification: target.source === "project_builder" ? "unverified" : b.verification, note: b.note.slice(0, 1000), position: position++, source: "master_import" } });
        target.accomplishments.push({ id: created.id, text: created.text, verification: created.verification as Verification, note: created.note, archived: false, position: created.position });
        summary.addedBullets++;
      }
      await syncAchievements(tx as unknown as PrismaClient, userId, target.id);
    }
    await tx.appUser.update({ where: { id: userId }, data: { skillsVersion: { increment: 1 } } });
  }, { timeout: 60_000 });
  markEvidenceMutated(db, userId);
  return summary;
}

/** Keeps experiences.achievements (used by recommendations and gap analysis) equal to the active accomplishments. */
export async function syncAchievements(db: PrismaClient, userId: string, experienceId: string) {
  const rows = await db.resumeAccomplishment.findMany({ where: { userId, experienceId, archived: false }, orderBy: [{ position: "asc" }, { createdAt: "asc" }], select: { text: true } });
  await db.experience.updateMany({ where: { id: experienceId, userId }, data: { achievements: rows.map((r) => r.text) } });
}

// ---------------------------------------------------------------------------
// Master résumé editing (owner-scoped)
// ---------------------------------------------------------------------------

const VERIFICATIONS = ["verified", "needs_verification", "unverified"] as const;

export async function saveMasterHeader(db: PrismaClient, userId: string, input: { fullName: string; email: string; phone: string; location: string; links: string; summary: string; headline?: string }) {
  const links = input.links.split("\n").map((l) => l.trim()).filter(Boolean).slice(0, 6).map((url) => ({ label: /linkedin/i.test(url) ? "LinkedIn" : /github/i.test(url) ? "GitHub" : "Website", url: url.replace(/^https?:\/\//, "").slice(0, 300) }));
  const data = { fullName: input.fullName.trim().slice(0, 120), email: input.email.trim().slice(0, 160), phone: input.phone.trim().slice(0, 40), location: input.location.trim().slice(0, 120), headline: (input.headline ?? "").trim().slice(0, 160), summary: input.summary.trim().slice(0, 1200), links };
  await db.masterResume.upsert({ where: { userId }, create: { userId, ...data }, update: { ...data, version: { increment: 1 } } });
  markEvidenceMutated(db, userId);
}

export async function updateAccomplishment(db: PrismaClient, userId: string, input: { id: string; text: string; verification: string; archived: boolean; note: string }) {
  const verification = (VERIFICATIONS as readonly string[]).includes(input.verification) ? input.verification : "needs_verification";
  const text = input.text.replace(/\s+/g, " ").trim().slice(0, 1000);
  if (!text) return { ok: false as const, message: "Text is required." };
  const row = await db.resumeAccomplishment.findFirst({ where: { id: input.id, userId }, include: { experience: { select: { source: true } } } });
  if (!row) return { ok: false as const, message: "This accomplishment no longer exists." };
  // AI-assisted Project Builder evidence always stays "unverified"; using it requires confirmation per document.
  await db.resumeAccomplishment.update({ where: { id: row.id }, data: { text, verification: row.experience.source === "project_builder" ? "unverified" : verification, archived: input.archived, note: input.note.trim().slice(0, 1000) } });
  await syncAchievements(db, userId, row.experienceId);
  await db.appUser.update({ where: { id: userId }, data: { skillsVersion: { increment: 1 } } });
  markEvidenceMutated(db, userId);
  return { ok: true as const };
}

export async function addAccomplishment(db: PrismaClient, userId: string, input: { experienceId: string; text: string; verification: string }) {
  const text = input.text.replace(/\s+/g, " ").trim().slice(0, 1000);
  if (!text) return { ok: false as const, message: "Text is required." };
  const exp = await db.experience.findFirst({ where: { id: input.experienceId, userId }, select: { id: true, source: true } });
  if (!exp) return { ok: false as const, message: "This experience no longer exists." };
  const verification = exp.source === "project_builder" ? "unverified" : (VERIFICATIONS as readonly string[]).includes(input.verification) ? input.verification : "verified";
  const last = await db.resumeAccomplishment.findFirst({ where: { experienceId: exp.id }, orderBy: { position: "desc" }, select: { position: true } });
  await db.resumeAccomplishment.create({ data: { userId, experienceId: exp.id, text, verification, position: (last?.position ?? -1) + 1, source: "manual" } });
  await syncAchievements(db, userId, exp.id);
  markEvidenceMutated(db, userId);
  return { ok: true as const };
}
