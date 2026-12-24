/**
 * Compact prompt context for the v4 cover letter calls (letters only; the résumé pipeline keeps evidencePack unchanged).
 *
 * The writer gets the whole eligible record: savings come from saying things once, not from choosing evidence for it.
 *   - role and status become a short tag explained by one legend (the résumé-bullet instruction repeated on every item goes)
 *   - facts already in an item's own words, or identical to an earlier item of the same entry, are not repeated
 *   - the job posting loses its French copy, benefits, equal-opportunity, privacy and pay text; never requirements
 * The record is written in a fixed order with fixed aliases and no job-specific marks, so letters for different jobs
 * share the same opening text and a provider that caches prompt prefixes can reuse it.
 *
 * The reviewer gets what the letter cites plus the strongest items it left out. The code fact guard still checks every
 * letter against the whole record.
 */
import type { Evidence, EvidenceAccomplishment, EvidenceExperience } from "../studio/master";
import type { Aliases, JobContext } from "../studio/proposals";
import type { StructuredEvidence } from "../profile/types";
import { mentions, satisfiers } from "../ats/taxonomy";
import { TEAM_ATTRIBUTION_NOTE } from "./eligibility";
import { scoreAccomplishmentForJob } from "./evidence";
import type { JobInterpretation } from "./job";

// ---------------------------------------------------------------------------
// Evidence
// ---------------------------------------------------------------------------

const LEGEND = `How to read this record: {done} means the candidate confirmed they built it and it works; any other tag gives their confirmed involvement and the state of the work. Never claim more than the tag. "approx" on a figure: keep its qualifier and both ends of a range, and never turn it into a percentage. "limits" are boundaries, not things to write. TEAM WORK: describe it as team work, never as sole ownership, leadership or a personal result.`;

const norm = (s: string) => s.toLowerCase().replace(/[“”"‘’']/g, "").replace(/[–—]/g, "-").replace(/\s+/g, " ").trim();
const usable = (a: EvidenceAccomplishment) => !a.archived && a.verification !== "unverified";
const yearMonth = (d: Date | null) => (d ? `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}` : "");

function facts(s: StructuredEvidence | undefined, text: string, seen: Map<string, string>, alias: string, brief = false): string {
  if (!s) return "";
  const inText = (x: string) => norm(text).includes(norm(x));
  const tag = s.ownership === "owner_confirmed" && s.involvement === "implemented" && s.implementationStatus === "implemented"
    ? "done"
    : [s.ownership === "owner_confirmed" ? "" : `ownership ${s.ownership}`, s.involvement, s.implementationStatus === s.involvement ? "" : `status ${s.implementationStatus}`].filter(Boolean).join(", ");
  const parts = [tag];
  const metrics = s.metrics.filter((m) => m.qualifier !== "exact" || !inText(m.originalText)).map((m) => `"${m.originalText}"${m.qualifier === "exact" ? "" : ` ${m.qualifier}`}`);
  if (metrics.length) parts.push(`figures: ${metrics.join("; ")}`);
  const tech = s.technologies.map((t) => t.name).filter((n) => !inText(n));
  if (tech.length) parts.push(`uses: ${tech.join(", ")}`);
  const add = (label: string, value: string | null) => {
    if (!value) return;
    const key = `${label}|${norm(value)}`; const first = seen.get(key);
    if (first) { parts.push(`${label}: as ${first}`); return; }
    seen.set(key, alias); parts.push(`${label}: ${value}`);
  };
  if (!brief) { add("mechanism", s.mechanism); add("validation", s.validation); add("outcome", s.outcome); }
  add("limits", s.limitations.join("; ") || null);
  return ` {${parts.join(" | ")}}`;
}

export interface LetterEvidence { text: string; aliases: Aliases; items: number }

/**
 * The record as the letter calls read it. `only` limits the items (reviewer); aliases stay those of the full record, so
 * "A12" means the same item in both calls. `mark` appends a note to an item.
 */
export function letterEvidence(evidence: Evidence, opts: { only?: ReadonlySet<string>; entries?: ReadonlySet<string>; mark?: (accomplishmentId: string) => string; /** Items written without mechanism, validation and outcome (limits always stay). */ brief?: ReadonlySet<string>; /** Limits the claimed skills to those this text mentions (reviewer). */ skillsIn?: string } = {}): LetterEvidence {
  const toId = new Map<string, string>(), toAlias = new Map<string, string>();
  const lines: string[] = [LEGEND];
  let ei = 0, ai = 0, items = 0;
  for (const x of evidence.experiences) {
    if (x.source === "project_builder") continue;
    const e = `E${++ei}`; const seen = new Map<string, string>(); const own: string[] = [];
    for (const a of x.accomplishments) {
      if (!usable(a)) continue;
      const alias = `A${++ai}`;
      if (opts.only && !opts.only.has(a.id)) continue;
      toId.set(alias, a.id); toAlias.set(a.id, alias); items++;
      own.push(`  ${alias}: ${a.text}${a.verification === "needs_verification" ? " [verify]" : ""}${opts.mark?.(a.id) ?? ""}${facts(a.structured, a.text, seen, alias, opts.brief?.has(a.id))}`);
    }
    if (opts.only && !own.length && !opts.entries?.has(x.id)) continue;
    toId.set(e, x.id); toAlias.set(x.id, e);
    const dates = [yearMonth(x.startDate), x.isCurrent ? "present" : yearMonth(x.endDate)].filter(Boolean).join(" to ");
    lines.push([`${e}`, x.kind, `${x.role || x.title}${x.role && x.title !== x.role ? ` (${x.title})` : ""}`, x.organization, dates, x.technologies.length ? `technologies: ${x.technologies.join(", ")}` : "", x.attribution === "team" ? "TEAM WORK" : x.attribution === "units" ? "personal ownership confirmed per item, not sole authorship of the whole" : ""].filter(Boolean).join(" | "));
    const context = x.description.replace(TEAM_ATTRIBUTION_NOTE, "").trim();
    if (context) lines.push(`  context: ${context.slice(0, 600)}`);
    lines.push(...own);
  }
  const claimed = evidence.skills.filter((s) => ["user_confirmed", "document_supported", "project_supported"].includes(s.verification)).map((s) => s.name);
  if (opts.skillsIn === undefined) lines.push(`CLAIMED SKILLS: ${claimed.join(", ") || "(none)"}`);
  else {
    const text = ` ${norm(opts.skillsIn).replace(/[^a-z0-9+#.]+/g, " ")} `.replace(/\. /g, " "), found = new Set(mentions(opts.skillsIn).map((m) => m.id));
    const relevant = evidence.skills.filter((s) => claimed.includes(s.name) && (found.has(s.skillId) || text.includes(` ${norm(s.name).replace(/[^a-z0-9+#.]+/g, " ")} `))).map((s) => s.name);
    lines.push(`CLAIMED SKILLS named in the letter or the posting (${relevant.length} of ${claimed.length}): ${relevant.join(", ") || "(none)"}`);
  }
  const awards = evidence.awards.map((a) => `${a.text}${a.verification !== "verified" ? " [verify]" : ""}`);
  if (awards.length) lines.push(`AWARDS: ${awards.join("; ")}`);
  if (!opts.only && evidence.summary) lines.push(`OWNER'S MASTER SUMMARY: ${evidence.summary}`);
  return { text: lines.join("\n"), aliases: { toId, toAlias }, items };
}

/** Unused items shown to the reviewer. */
export const REVIEW_ALTERNATIVES = 10;
/** Items shown for an entry the letter cites only as a whole: those closest to the letter's own words. */
const PER_WHOLE_ENTRY = 4;

/**
 * What the reviewer reads: every cited item (for an entry cited only as a whole, its items
 * closest to what the letter says), then the strongest unused items for
 * this job. Alternatives are picked by code from the whole record, never by the writer: first items that show a posting
 * concept nothing cited shows, then the highest scoring.
 */
export function reviewSelection(evidence: Evidence, citedIds: ReadonlySet<string>, letterText: string, interp: JobInterpretation, jobText: string, max = REVIEW_ALTERNATIVES): { cited: Set<string>; entries: Set<string>; alternatives: Set<string> } {
  const all = evidence.experiences.filter((x) => x.source !== "project_builder").flatMap((x) => x.accomplishments.filter(usable).map((a) => ({ a, x })));
  const entries = new Set(evidence.experiences.filter((x) => citedIds.has(x.id) || citedIds.has(`exp:${x.id}`)).map((x) => x.id));
  const cited = new Set(all.filter(({ a }) => citedIds.has(a.id)).map(({ a }) => a.id));
  const long = (s: string) => new Set(s.toLowerCase().match(/[a-z][a-z0-9+#-]{4,}/g) ?? []);
  const said = long(letterText);
  for (const id of entries) {
    const near = all.filter(({ a, x }) => x.id === id && !cited.has(a.id)).map(({ a }) => ({ a, n: [...long(a.text)].filter((w) => said.has(w)).length })).sort((p, q) => q.n - p.n);
    near.slice(0, PER_WHOLE_ENTRY).forEach(({ a }) => cited.add(a.id));
  }
  const words = new Set(jobText.toLowerCase().match(/[a-z][a-z0-9+#.-]{3,}/g) ?? []);
  const wanted = new Map<string, number>();
  for (const r of interp.requirements) if (!r.negated) for (const id of r.groupIds.flat()) wanted.set(id, Math.max(wanted.get(id) ?? 0, r.importance === "required" ? 3 : r.importance === "preferred" ? 1.5 : 1));
  const shows = ({ a, x }: { a: EvidenceAccomplishment; x: EvidenceExperience }) => { const found = new Set(mentions(`${a.text}\n${a.structured?.technologies.map((t) => t.name).join(", ") ?? ""}`).map((m) => m.id)); void x; return [...wanted.keys()].filter((id) => found.has(id) || satisfiers(id).some((s) => found.has(s.id))); };
  const rows = all.map((r) => ({ ...r, concepts: shows(r), score: scoreAccomplishmentForJob(r.a, r.x, interp, words) }));
  const covered = new Set(rows.filter((r) => cited.has(r.a.id)).flatMap((r) => r.concepts));
  const rest = rows.filter((r) => !cited.has(r.a.id)).sort((p, q) => q.score - p.score);
  const alternatives = new Set<string>();
  while (alternatives.size < max) {
    const gain = (r: (typeof rest)[number]) => r.concepts.filter((c) => !covered.has(c)).reduce((s, c) => s + wanted.get(c)!, 0);
    const best = rest.filter((r) => !alternatives.has(r.a.id)).map((r) => ({ r, g: gain(r) })).sort((p, q) => q.g - p.g || q.r.score - p.r.score)[0];
    if (!best) break;
    alternatives.add(best.r.a.id); best.r.concepts.forEach((c) => covered.add(c));
  }
  return { cited, entries, alternatives };
}

// ---------------------------------------------------------------------------
// Job posting
// ---------------------------------------------------------------------------

const FRENCH_HEADING = /^(?:à propos.*|exigences|atouts|avantages|responsabilit[ée]s|qualifications requises)\s*:?$/i;

/**
 * Quebec and federal postings often repeat everything in French. The letter is written in English, so French lines are
 * left out of the prompt when the English version is there. Quotation checks still use the full posting.
 */
export function englishPosting(description: string): string {
  const lines = description.split("\n");
  const count = (l: string, re: RegExp) => (l.toLowerCase().match(re) ?? []).length;
  const FR = /(?<![\p{L}'’])(?:le|la|les|des|du|de|une|et|en|avec|pour|dans|vous|nous|votre|sur|aux|qui|est|sont|ou)(?![\p{L}])|(?<![\p{L}])[ldn]['’](?=\p{L})/gu;
  const EN = /\b(?:the|and|with|for|you|your|our|of|in|to|we|is|are|or|on|that)\b/g;
  const strong = lines.map((l) => { const f = count(l, FR); return f >= 2 && f > 2 * count(l, EN); });
  const size = (keep: boolean) => lines.reduce((n, l, i) => n + (strong[i] === keep ? l.length : 0), 0);
  // Bilingual only when both versions are substantial; a stray French line is not a translation.
  if (!(size(true) >= 600 && size(false) >= 1200 && size(false) >= size(true) * 0.7)) return description;
  const french = (l: string, i: number) => strong[i] || FRENCH_HEADING.test(l.trim()) || (count(l, EN) === 0 && (count(l, FR) >= 1 && /[éèêàçôîû]/i.test(l) || /[éèêçà]\p{L}*\s+\p{L}+/iu.test(l)));
  return lines.filter((l, i) => !french(l, i)).join("\n");
}

/** Headings of sections that never describe the work or its requirements. */
const DROP_HEADING = /^(?:our )?(?:(?:employee )?benefits(?: (?:designed for you|package|and perks|& perks))?|perks(?: (?:and|&) benefits)?|total rewards|(?:compensation|salary|pay)(?: (?:range|and benefits|& benefits|transparency))?|equal (?:employment )?opportunity(?: (?:employer|statement))*|diversity,? equity,? (?:and|&) inclusion|eeo(?: statement)?|criminal history consideration|rights under .*|relevance to job responsibilities|(?:candidate )?(?:data )?privacy(?: (?:notice|policy|statement))?|accommodations?|closing date|how to apply)\s*:?$/i;
/** Single lines and paragraphs of the same kind, wherever they appear. */
const DROP_LINE = /\bequal[- ]opportunity employer\b|\bwithout regard to race\b|\bdiscriminate (?:based )?on\b|\b(?:arrest and conviction|criminal histor(?:y|ies))\b|\bfair chance act\b|\bprivacy (?:notice|policy)\b|\bpersonal (?:data|information) (?:as|when|for|in accordance)\b|\bconsent to \w+ processing\b|\b(?:base )?pay (?:range|grade)\b|\bequity grade\b|\brestricted stock\b|\b(?:medical|dental)[^.]{0,60}\b(?:vision|dental)\b|\bmonthly stipends?\b|^#li-|\b(?:third[- ]party (?:application|recruit)|internal job board)\b|\baccommodations? (?:for candidates|to assist you|during any stage)\b|\breserve the right to close\b|\bhiring range for this position\b/i;
/** Kept even inside a dropped section: conditions the candidate or the letter may need. */
const KEEP_LINE = /\b(?:security clearance|controlled goods|eligible to work|authori[sz]ed to work|work permit|open only to|must (?:reside|be located|be enrolled|be available)|currently enrolled|return to school|start date|term dates)\b/i;
const INLINE_BENEFITS = /^(?:benefits|compensation|perks|equal opportunity)\s*:\s*\S/i;

const isHeading = (l: string) => { const t = l.trim(); return !!t && t.length <= 70 && !/^[-*•\d]/.test(t) && !/[.!,;]$/.test(t) && /^[\p{Lu}]/u.test(t) && t.split(/\s+/).length <= 9; };

/** The posting without translated copies and boilerplate. When unsure a line stays; if little would remain, nothing is removed. */
export function letterPosting(description: string): string {
  const english = englishPosting(description);
  const out: string[] = []; let dropping = false;
  for (const raw of english.split("\n")) {
    const l = raw.trim();
    if (DROP_HEADING.test(l)) { dropping = true; continue; }
    if (isHeading(l) && !/:$/.test(l) || /^[\p{Lu}\s&’'-]{4,60}:?$/u.test(l) || /^(?:about|what|who|why|your|the|job|role|security|responsib|requirement|qualif|nice|preferred|minimum|additional)\b.{0,60}:$/i.test(l)) dropping = false;
    if (KEEP_LINE.test(l)) { out.push(raw); continue; }
    if (dropping || DROP_LINE.test(l) || INLINE_BENEFITS.test(l)) continue;
    out.push(raw);
  }
  const text = out.join("\n").replace(/[ \t\u00a0]+\n/g, "\n").replace(/\n{2,}/g, "\n").trim();
  return text.length >= Math.min(1200, english.length * 0.35) ? text : english.replace(/\n{3,}/g, "\n\n").trim();
}

/** The job as the letter calls read it; list items the description already contains are not sent twice. */
export function letterJob(job: JobContext): JobContext {
  const whole = norm(job.description);
  const fresh = (xs: string[]) => xs.filter((x) => !whole.includes(norm(x)));
  return { ...job, description: letterPosting(job.description), responsibilities: fresh([...job.responsibilities]), qualifications: fresh([...job.qualifications]) };
}
