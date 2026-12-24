/**
 * Fact guard (Milestone 6): deterministic checks that keep unsupported claims
 * out of approved documents. Runs on every version, whatever produced it.
 *
 * Blocking issues must be fixed or explicitly confirmed by the owner, one by
 * one, before a version can be approved (the confirmation is recorded).
 *  - a number that does not appear in the supporting evidence;
 *  - a catalogue skill/technology that is not in the owner's claimed skills or evidence;
 *  - an AI-written bullet without valid evidence, or with evidence from another experience;
 *  - evidence that is unverified (AI-assisted project work) or marked "verify" in the master résumé;
 *  - a skills-section item or award that is not in the master record;
 *  - AI/tool branding in employer-facing text.
 * Warnings are shown but do not block (generic phrasing, length, manual text without a source).
 */
import { createHash } from "node:crypto";
import { skillMentions } from "../recommend/engine";
import { conceptIds, conceptName, relatedTo, satisfiers } from "../ats/taxonomy";
import { INDIVIDUAL_CLAIM, SOLE_CLAIM, TEAM_FRAMING } from "../intelligence/eligibility";
import { CLAIMED_SKILL_STATES, TO_CONFIRM, accomplishmentIndex, evidenceCorpus, formatDates, type Evidence } from "./master";
import { LETTER_WORD_TARGETS, wordCount, type LetterContent, type ResumeContent } from "./content";
import { checkAttribution } from "../profile/attribution";
import { structuredText, type StructuredEvidence } from "../profile/types";
import { classifyParagraph, isApplicantClaim, stripRoleAndEmployer } from "./letter-claims";
import { confirmedMotivations, readVoiceProfile } from "./voice-profile";

export type IssueKind =
  | "unsupported_number" | "unsupported_skill" | "no_evidence" | "wrong_evidence" | "unverified_evidence" | "needs_verification"
  | "unknown_entry" | "unsupported_item" | "branding" | "generic_language" | "length" | "header_mismatch" | "protected_field" | "uncertain_claim"
  | "attribution_mismatch" | "qualifier_dropped" | "unattributed_technology"
  // CL2 letter checks
  | "scope_mismatch" | "technology_scope" | "status_mismatch" | "bound_mismatch" | "scope_inflation" | "unsupported_motivation" | "employer_claim";
/**
 * `review: "semantic"` = the guard could not settle it deterministically: the wording may misstate the evidence, and the owner
 * (or the independent critique) must confirm or fix it. Such issues are warnings, but an unresolved one keeps a letter that
 * will be submitted from counting as factually ready.
 */
export interface GuardIssue { id: string; severity: "blocking" | "warning"; kind: IssueKind; location: string; text: string; message: string; review?: "semantic" }

const issueId = (kind: string, location: string, token: string) => createHash("sha256").update(`${kind}|${location}|${token}`).digest("hex").slice(0, 16);
const make = (severity: GuardIssue["severity"], kind: IssueKind, location: string, text: string, message: string, token = text): GuardIssue =>
  ({ id: issueId(kind, location, token), severity, kind, location, text: text.slice(0, 300), message });
/**
 * Issues an edit introduces. Removing or moving a bullet renumbers the ones after it, so the bullet number is not part of
 * the comparison: the same statement in the same entry is the same issue, wherever it now sits.
 */
export function newIssues(after: readonly GuardIssue[], before: readonly GuardIssue[]): GuardIssue[] {
  const key = (i: GuardIssue) => [i.kind, i.location.replace(/\bbullet \d+/i, "bullet"), i.text, i.message].join("|");
  const known = new Set(before.map(key));
  return after.filter((i) => !known.has(key(i)));
}
const review = (kind: IssueKind, location: string, text: string, message: string, token = text): GuardIssue => ({ ...make("warning", kind, location, text, message, token), review: "semantic" });

/** Numbers as written ("2–3", "600", "1.5", "10,000" → "10000"). */
export function numbersIn(text: string): string[] {
  return [...text.matchAll(/(?<![\p{L}])\d+(?:[.,]\d+)*/gu)].map((m) => m[0].replace(/,(?=\d{3}\b)/g, "")).filter((n) => n.length > 0);
}

function numberSet(text: string): Set<string> {
  return new Set(numbersIn(text).flatMap((n) => [n, String(Number(n))]));
}

const BRANDING = /\b(?:as an ai(?:\s+(?:assistant|model|language model))?|i am an ai\b|as a (?:large )?language model|generated (?:by|with|using) (?:an? ai|chatgpt|openai|claude|anthropic|prorez|a (?:large )?language model)|written (?:by|with|using) (?:an? ai|chatgpt|openai|claude|anthropic|prorez)|created (?:by|with|using) (?:chatgpt|prorez)|ai[- ]generated (?:r[eé]sum[eé]|cover letter|cv)|prorez (?:ai|resume generator|cover letter generator))\b/i;
const GENERIC = [
  /\bi am (?:thrilled|excited|delighted) to\b/i, /\bpassionate about\b/i, /\bdelve\b/i, /\bleverage my\b/i, /\bfast-paced environment\b/i,
  /\bi am writing to express\b/i, /\bteam player\b/i, /\bsynerg/i, /\bdynamic (?:team|environment)\b/i, /\bunique blend\b/i,
  /\bperfect fit\b/i, /\bdream (?:job|company)\b/i, /\btestament to\b/i, /\bin today's\b/i, /\bresults-driven\b/i, /!\s/,
];
const RESUME_DISCOURAGED = [
  /\bleveraged cutting[- ]edge\b/i, /\bspearheaded innovative\b/i, /\bdemonstrated exceptional\b/i, /\bplayed a pivotal role\b/i,
  /\bseamlessly integrated\b/i, /\bsignificantly improved performance\b/i, /\brobust and scalable\b/i, /\bresponsible for developing\b/i,
  /\bsuccessfully implemented\b/i,
];
const FIRST_PERSON = /\b(?:I|me|my|mine|myself)\b/;
const REAL_WORLD_CLAIM = /\b(?:field[- ]tested|in production|real[- ]world|flight[- ]tested)\b/i;
const SIMULATED_SOURCE = /\b(?:simulat(?:ed|ion|or)?|lab(?:oratory)?|bench[- ]test(?:ed)?|mock(?:ed)?)\b/i;
const COMPLETED_CLAIM = /\b(?:completed|launched|shipped|deployed to production)\b/i;
const WIP_SOURCE = /\b(?:in progress|work in progress|wip|ongoing|planned|prototype only|unreleased)\b/i;

interface Ctx { evidence: Evidence; corpus: string; corpusNumbers: Set<string>; corpusSkills: Set<string>; corpusConcepts: Set<string>; claimed: Map<string, string>; index: ReturnType<typeof accomplishmentIndex> }

function context(evidence: Evidence): Ctx {
  const corpus = evidenceCorpus(evidence);
  return {
    evidence, corpus,
    corpusNumbers: numberSet(corpus),
    corpusSkills: new Set(skillMentions(corpus).map((m) => m.skillId)),
    corpusConcepts: new Set(conceptIds(corpus)),
    claimed: new Map(evidence.skills.map((s) => [s.skillId, s.verification])),
    index: accomplishmentIndex(evidence),
  };
}

/**
 * How the records support a skill/technique concept (M12F):
 *  "direct"    the records name it (or it is a claimed skill);
 *  "semantic"  a concrete skill the records name demonstrates it (curated SATISFIES ≥ 0.85:
 *              pytest/Selenium → automated testing, FastAPI → backend);
 *  "uncertain" only a weaker or merely related concept appears (needs the owner's confirmation);
 *  "none"      nothing supports it.
 */
export type SupportLevel = "direct" | "semantic" | "uncertain" | "none";
export function conceptSupport(ctx: Pick<Ctx, "corpusConcepts" | "corpusSkills" | "claimed">, id: string): { level: SupportLevel; via: string[] } {
  const state = ctx.claimed.get(id);
  if ((state && CLAIMED_SKILL_STATES.includes(state)) || ctx.corpusSkills.has(id) || ctx.corpusConcepts.has(id)) return { level: "direct", via: [] };
  const sat = satisfiers(id).filter((s) => ctx.corpusConcepts.has(s.id) || ctx.corpusSkills.has(s.id));
  const strong = sat.filter((s) => s.confidence >= 0.85);
  if (strong.length) return { level: "semantic", via: strong.map((s) => conceptName(s.id)) };
  if (sat.length) return { level: "uncertain", via: sat.map((s) => conceptName(s.id)) };
  const related = relatedTo(id).filter((r) => ctx.corpusConcepts.has(r));
  return related.length ? { level: "uncertain", via: related.map(conceptName) } : { level: "none", via: [] };
}

/** Taxonomy-only concepts too generic to treat as a factual claim in prose ("algorithms", "cloud services"). */
const GENERIC_CONCEPTS = new Set(["data-structures", "oop", "cloud", "oscilloscope", "programming-language", "version-control", "comm-protocols", "microcontrollers"]);

/** Skill/technique concepts in a text: the skill catalogue plus the ATS taxonomy's specific extra concepts (e.g. hardware-in-the-loop). */
function conceptsIn(text: string): { id: string; name: string }[] {
  const out = new Map(skillMentions(text).map((m) => [m.skillId, m.name] as const));
  for (const id of conceptIds(text)) if (!out.has(id) && !GENERIC_CONCEPTS.has(id)) out.set(id, conceptName(id));
  return [...out].map(([id, name]) => ({ id, name }));
}

/** Text of the evidence a piece cites (accomplishment ids or "exp:<experienceId>"). */
function sourceText(ctx: Ctx, ids: readonly string[]): string {
  return ids.map((id) => {
    if (id.startsWith("exp:")) {
      const x = ctx.evidence.experiences.find((e) => e.id === id.slice(4));
      return x ? [x.title, x.organization, x.description, x.technologies.join(", "), ...x.accomplishments.filter((a) => !a.archived).map((a) => a.text)].join("\n") : "";
    }
    const hit = ctx.index.get(id);
    // M16: approved structured facts (metric wording, mechanism, technologies) are part of what the source supports.
    return hit ? `${hit.accomplishment.text}\n${structuredText(hit.accomplishment.structured)}\n${hit.experience.technologies.join(", ")}\n${hit.experience.title} ${hit.experience.organization ?? ""}` : "";
  }).join("\n");
}

const QUALIFIER_WORD = /(?:[~≈]|\b(?:about|approximately|approx|roughly|around|nearly|almost|over|under|up to|at least|at most|more than|less than|fewer than)\b)/i;

/**
 * M16 checks that apply only when a cited bullet carries approved structured evidence (legacy bullets are unaffected):
 * attribution verbs, implementation status, approximation qualifiers and contribution-scoped technologies.
 */
function checkStructured(ctx: Ctx, location: string, text: string, ids: readonly string[], out: GuardIssue[]) {
  const cited: StructuredEvidence[] = [];
  for (const id of ids) { const s = ctx.index.get(id)?.accomplishment.structured; if (s) cited.push(s); }
  if (!cited.length) return;

  const verdict = checkAttribution(text, cited.map((s) => ({ involvement: s.involvement, ownership: s.ownership })));
  if (!verdict.ok && verdict.message) out.push(make("blocking", "attribution_mismatch", location, text, verdict.message, "attribution"));

  const shipped = cited.some((s) => s.implementationStatus === "implemented" || s.implementationStatus === "tested");
  if (!shipped && cited.some((s) => s.implementationStatus === "experimental" || s.implementationStatus === "abandoned") && (COMPLETED_CLAIM.test(text) || REAL_WORLD_CLAIM.test(text))) {
    out.push(make("blocking", "uncertain_claim", location, text, "Describes work as completed, shipped or real-world, while the cited evidence records it as experimental or abandoned.", "status"));
  }

  const used = new Set(numbersIn(text));
  for (const s of cited) for (const m of s.metrics) {
    if (m.qualifier === "exact") continue;
    const own = numbersIn(m.originalText);
    if (!own.some((n) => used.has(n))) continue;
    if (!QUALIFIER_WORD.test(text)) out.push(make("blocking", "qualifier_dropped", location, text, `"${m.originalText}" is recorded as ${m.qualifier}; the bullet states it as exact.`, `q:${m.originalText}`));
    else if (m.qualifier === "range" && m.baselineLow !== null && m.baselineHigh !== null && used.has(String(m.baselineHigh)) !== used.has(String(m.baselineLow))) {
      out.push(make("blocking", "qualifier_dropped", location, text, `"${m.originalText}" is a range; the bullet states only one end of it.`, `r:${m.originalText}`));
    }
  }

  // Contribution-scoped technologies: when every cited source names the technologies it used, the bullet may name only those.
  if (cited.length === ids.length && cited.every((s) => s.technologies.length > 0)) {
    const scope = ids.map((id) => { const h = ctx.index.get(id); return h ? `${h.accomplishment.text}\n${structuredText(h.accomplishment.structured)}` : ""; }).join("\n");
    const scoped = { corpusConcepts: new Set(conceptIds(scope)), corpusSkills: new Set(skillMentions(scope).map((m) => m.skillId)), claimed: new Map<string, string>() };
    for (const m of conceptsIn(text)) {
      const level = conceptSupport(scoped, m.id).level;
      if (level !== "direct" && level !== "semantic") out.push(make("blocking", "unattributed_technology", location, text, `${m.name} is not among the technologies recorded for the cited contribution.`, m.id));
    }
  }
}

/**
 * `listed` = the text is a skills-section item: listing a broad discipline as a skill needs the records to
 * name it; prose may abstract accurately ("pytest suites" → "automated testing") without confirmation.
 */
function checkText(ctx: Ctx, location: string, text: string, allowedNumbers: Set<string>, out: GuardIssue[], listed = false, skip?: (conceptId: string) => boolean) {
  for (const n of new Set(numbersIn(text))) {
    if (!allowedNumbers.has(n) && !allowedNumbers.has(String(Number(n)))) out.push(make("blocking", "unsupported_number", location, text, `"${n}" does not appear in the supporting evidence.`, n));
  }
  for (const m of conceptsIn(text)) {
    if (skip?.(m.id)) continue;
    const state = ctx.claimed.get(m.id);
    if (state && !CLAIMED_SKILL_STATES.includes(state) && !ctx.corpusSkills.has(m.id) && !ctx.corpusConcepts.has(m.id)) {
      out.push(make("blocking", "unsupported_skill", location, text, `${m.name} is marked "${state}" in Master Skills and has no supporting experience.`, m.id));
      continue;
    }
    const s = conceptSupport(ctx, m.id);
    if (s.level === "direct") continue;
    if (s.level === "semantic" && !listed) continue;
    if (s.level === "semantic") out.push(make("blocking", "uncertain_claim", location, text, `${m.name} is listed as a skill, but your records show it only through ${s.via.slice(0, 3).join(", ")}. List the concrete skill, or confirm this one.`, m.id));
    else if (s.level === "uncertain") out.push(make("blocking", "uncertain_claim", location, text, `${m.name} is not stated in your records; only related work (${s.via.slice(0, 3).join(", ")}) is. Confirm it before using it.`, m.id));
    else out.push(make("blocking", "unsupported_skill", location, text, `${m.name} is not in your skills or experience records.`, m.id));
  }
  if (BRANDING.test(text)) out.push(make("blocking", "branding", location, text, "Employer-facing text mentions an AI tool or ProRez."));
}

function checkSources(ctx: Ctx, location: string, text: string, ids: readonly string[], origin: string, experienceId: string | null, out: GuardIssue[], entryFlags = false) {
  if (!ids.length) {
    if (origin === "ai") out.push(make("blocking", "no_evidence", location, text, "AI-written text without linked evidence."));
    else if (origin === "manual") out.push(make("warning", "no_evidence", location, text, "Manually written; not linked to a master accomplishment."));
    return;
  }
  for (const id of ids) {
    if (id.startsWith("exp:")) {
      if (!ctx.evidence.experiences.some((e) => e.id === id.slice(4))) out.push(make("blocking", "wrong_evidence", location, text, "Cites an experience that does not exist.", id));
      continue;
    }
    const hit = ctx.index.get(id);
    if (!hit) { out.push(make("blocking", "wrong_evidence", location, text, "Cites evidence that no longer exists in the master résumé.", id)); continue; }
    if (experienceId && hit.experience.id !== experienceId) out.push(make("blocking", "wrong_evidence", location, text, `Uses an accomplishment from "${hit.experience.title}" under a different entry.`, id));
    // Letters cite experiences directly: an experience the master record marks "to confirm" needs confirmation too.
    if (entryFlags && TO_CONFIRM.test(hit.experience.description)) out.push(make("blocking", "needs_verification", location, text, `"${hit.experience.title}" — the master record says: "${hit.experience.description.slice(0, 160)}"`, `entry:${hit.experience.id}`));
    if (hit.accomplishment.verification === "unverified") out.push(make("blocking", "unverified_evidence", location, text, "Based on unverified (AI-assisted) project evidence. Confirm it is accurate.", id));
    else if (hit.accomplishment.verification === "needs_verification") out.push(make("blocking", "needs_verification", location, text, `Marked "verify" in the master résumé${hit.accomplishment.note ? `: ${hit.accomplishment.note.slice(0, 160)}` : "."}`, id));
  }
}

/**
 * An unrecognised skills item appears in the records as written, or without a vendor prefix
 * ("Amazon S3" when the records say "S3-backed exports", "AWS ECS" ↔ "Amazon ECS"), as a whole word.
 */
export function itemInCorpus(corpus: string, item: string): boolean {
  const lower = corpus.toLowerCase(), it = item.toLowerCase().trim();
  if (lower.includes(it)) return true;
  const core = it.replace(/^(?:amazon|aws|microsoft|azure|google|gcp|apache)\s+/, "");
  if (core === it || core.length < 2) return false;
  const esc = core.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(?<![\\p{L}\\p{N}])${esc}(?![\\p{L}\\p{N}])`, "u").test(lower);
}

export function guardResume(content: ResumeContent, evidence: Evidence): GuardIssue[] {
  const ctx = context(evidence);
  const out: GuardIssue[] = [];
  const h = content.header, m = evidence.header;
  for (const f of ["name", "email", "phone"] as const) if (m[f] && h[f] !== m[f]) out.push(make("warning", "header_mismatch", "Header", h[f], `Differs from the master résumé (${f}).`, f));

  if (content.summary.text.trim()) {
    const allowed = new Set([...ctx.corpusNumbers]);
    checkText(ctx, "Summary", content.summary.text, allowed, out);
    if (content.summary.origin !== "master") checkSources(ctx, "Summary", content.summary.text, content.summary.sourceIds, content.summary.origin === "ai" && !content.summary.sourceIds.length ? "manual" : content.summary.origin, null, out);
  }
  for (const group of content.skills) {
    for (const item of group.items) {
      const mentions = conceptsIn(item);
      const known = evidence.skills.find((s) => s.name.toLowerCase() === item.toLowerCase());
      if (known && !CLAIMED_SKILL_STATES.includes(known.verification) && !ctx.corpusSkills.has(known.skillId)) out.push(make("blocking", "unsupported_skill", `Skills › ${group.group}`, item, `${item} is marked "${known.verification}" in Master Skills.`, item));
      // A recognized concept is judged by concept (so "Hardware-in-the-loop testing" matches a record saying
      // "hardware-in-the-loop regression checks"); anything else must appear in the records as written.
      else if (!known && mentions.length) checkText(ctx, `Skills › ${group.group}`, item, ctx.corpusNumbers, out, true);
      else if (!known && !mentions.length && !itemInCorpus(ctx.corpus, item)) out.push(make("blocking", "unsupported_item", `Skills › ${group.group}`, item, `"${item}" is not in your skills or experience records.`, item));
    }
  }
  for (const entry of content.entries) {
    const x = evidence.experiences.find((e) => e.id === entry.experienceId);
    const where = `${entry.section === "experience" ? "Experience" : entry.section === "projects" ? "Projects" : "Education"} › ${entry.title || entry.organization}`;
    if (!x) { out.push(make("blocking", "unknown_entry", where, entry.title, "This entry is not in the master résumé.")); continue; }
    const hasVerifiedDeansList = x.kind === "education"
      && (x.accomplishments.some((a) => /\bdean['’]s\s+list\b/i.test(a.text)) || evidence.awards.some((a) => /\bdean['’]s\s+list\b/i.test(a.text)));
    const allowedTitles = [x.title, x.role ?? "", ...(hasVerifiedDeansList ? [`${x.title} | Dean's List`] : [])];
    if (!allowedTitles.some((t) => t && t === entry.title) || (x.organization ?? "") !== entry.organization) out.push(make("blocking", "header_mismatch", where, `${entry.title} — ${entry.organization}`, "Title or organization differs from the master record.", "entry"));
    const expectedDates = formatDates(x).trim();
    if (expectedDates && entry.dates.trim() !== expectedDates) {
      out.push(make("blocking", "protected_field", where, entry.dates || "(blank)", `Employment or education dates differ from the master record ("${expectedDates}").`, "dates"));
    }
    // The master record itself marks this entry's details (employer, dates, role, scope) as unconfirmed.
    if (TO_CONFIRM.test(x.description)) out.push(make("blocking", "needs_verification", where, `${entry.title} — ${entry.organization}`, `The master record says: "${x.description.slice(0, 200)}"`, "entry-confirm"));
    entry.bullets.forEach((b, i) => {
      const loc = `${where} › bullet ${i + 1}`;
      const src = sourceText(ctx, b.sourceIds);
      const allowed = b.origin === "manual" && !b.sourceIds.length ? ctx.corpusNumbers : numberSet(src);
      checkText(ctx, loc, b.text, allowed, out);
      checkSources(ctx, loc, b.text, b.sourceIds, b.origin, entry.experienceId, out);
      checkStructured(ctx, loc, b.text, b.sourceIds, out);
      // Eligibility policy: team work with unconfirmed personal scope is never an individual claim.
      if (x.attribution === "team") {
        if (INDIVIDUAL_CLAIM.test(b.text)) out.push(make("blocking", "attribution_mismatch", loc, b.text, `"${x.title}" is team work with unconfirmed personal scope: no individual ownership or leadership wording.`, "attribution"));
        else if (!TEAM_FRAMING.test(b.text)) out.push(make("blocking", "attribution_mismatch", loc, b.text, `"${x.title}" is team work with unconfirmed personal scope: describe it as team work.`, "attribution"));
      } else if (x.attribution === "units" && SOLE_CLAIM.test(b.text)) {
        out.push(make("blocking", "attribution_mismatch", loc, b.text, `"${x.title}": your personal ownership of each accomplishment is confirmed, but sole authorship of the project is not. Remove sole-authorship wording.`, "attribution"));
      }
      if (src) {
        if (REAL_WORLD_CLAIM.test(b.text) && SIMULATED_SOURCE.test(src) && !REAL_WORLD_CLAIM.test(src)) {
          out.push(make("blocking", "uncertain_claim", loc, b.text, "Claims real-world or field/production results, while the cited evidence describes simulation or lab work.", "sim-vs-real"));
        }
        if (COMPLETED_CLAIM.test(b.text) && WIP_SOURCE.test(src) && !COMPLETED_CLAIM.test(src)) {
          out.push(make("blocking", "uncertain_claim", loc, b.text, "Describes work as completed or shipped, while the cited evidence marks it as in progress or planned.", "wip-vs-done"));
        }
      }
      if (FIRST_PERSON.test(b.text)) {
        out.push(make("warning", "generic_language", loc, b.text, "Avoid first-person pronouns in résumé bullets.", "first-person"));
      }
      for (const re of [...GENERIC, ...RESUME_DISCOURAGED]) {
        const m = re.exec(b.text);
        if (m) out.push(make("warning", "generic_language", loc, b.text, `Generic phrasing: "${m[0].trim()}".`, re.source));
      }
    });
  }
  const awards = new Map(evidence.awards.map((a) => [a.text, a]));
  for (const a of content.awards) {
    const known = awards.get(a);
    if (!known) out.push(make("blocking", "unsupported_item", "Awards", a, "Not in the master résumé's awards."));
    else if (known.verification !== "verified") out.push(make("blocking", "needs_verification", "Awards", a, "Marked \"verify\" in the master résumé."));
  }
  return dedupe(out);
}

export interface LetterGuardOptions {
  /** Owner-confirmed motivations and interests that apply to this application (Voice Profile + application notes). */
  motivations?: readonly string[];
  /** Sourced employer facts beyond the posting (owner-entered notes). */
  employerFacts?: string;
  /** Other names the employer goes by in this application (display name, legal name). */
  companyNames?: readonly string[];
}

/**
 * CL2 letter guard. Each clause is classified first (letter-claims.ts): only claims about the applicant need record
 * evidence; employer and role statements need the posting; motivation needs the owner's confirmation. Clauses that
 * restate a cited accomplishment are then checked against that accomplishment for counts and scope, technologies,
 * attribution, implementation status, numeric bounds and personal-versus-team scope.
 */
export function guardLetter(content: LetterContent, evidence: Evidence, job: { title: string; company: string; text: string }, opts: LetterGuardOptions = {}): GuardIssue[] {
  const names = [...(opts.companyNames ?? [])];
  const employerText = `${job.title}\n${job.company}\n${names.join("\n")}\n${job.text}\n${opts.employerFacts ?? ""}`;
  const strip = (t: string) => stripRoleAndEmployer(t, job.title, job.company, names);
  const ctx = context(evidence);
  const out: GuardIssue[] = [];
  const allowedNumbers = new Set([...ctx.corpusNumbers, ...numberSet(employerText), ...numberSet(content.date)]);
  const employerConcepts = { corpusConcepts: new Set(conceptIds(employerText)), corpusSkills: new Set(skillMentions(employerText).map((m) => m.skillId)), claimed: new Map<string, string>() };
  content.paragraphs.forEach((p, i) => {
    const loc = `Paragraph ${i + 1}`;
    // Role and employer names become neutral placeholders first, so a title never splits a clause or reads as a skill.
    const parts = classifyParagraph(stripRoleAndEmployer(p.text, job.title, job.company, names, { role: "the-role", employer: "the-employer" }), job.company);
    const inPosting = (id: string) => { const lv = conceptSupport(employerConcepts, id).level; return lv === "direct" || lv === "semantic"; };
    for (const c of parts) {
      if (isApplicantClaim(c.kind)) {
        // "how my experience could support your team's work on networking": what follows the employer reference is about them.
        const cut = c.text.search(EMPLOYER_REF);
        const mine = cut > 0 && /\b(?:I|my|me)\b/.test(c.text.slice(0, cut)) ? c.text.slice(0, cut) : c.text;
        checkText(ctx, loc, strip(mine), allowedNumbers, out);
        if (mine !== c.text) checkEmployer(loc, c.text.slice(cut), employerConcepts, out);
        continue;
      }
      if (c.kind === "applicant_motivation" || c.kind === "learning_objective") {
        // Interest in the employer's own technologies is not a skill claim; any other technology still needs the record.
        checkText(ctx, loc, strip(c.text), allowedNumbers, out, false, inPosting);
      } else {
        // Not a claim about the record: numbers must still be real, and named technologies must come from the posting.
        for (const n of new Set(numbersIn(strip(c.text)))) if (!allowedNumbers.has(n) && !allowedNumbers.has(String(Number(n)))) out.push(make("blocking", "unsupported_number", loc, c.text, `"${n}" does not appear in the supporting evidence or the posting.`, n));
        if (c.kind === "employer_activity" || c.kind === "job_requirement" || c.kind === "future_contribution") checkEmployer(loc, strip(c.text), employerConcepts, out);
        if (BRANDING.test(c.text)) out.push(make("blocking", "branding", loc, c.text, "Employer-facing text mentions an AI tool or ProRez."));
      }
      if (c.kind === "applicant_motivation") {
        const motivations = opts.motivations ?? confirmedMotivations(readVoiceProfile(evidence.letterPreferences), { company: job.company, applicationId: null });
        checkMotivation(loc, c.text, motivations, out);
      }
    }
    // Letter paragraphs without citations (openings, closings) are warnings; their numbers and skills are still checked above.
    checkSources(ctx, loc, p.text, p.sourceIds, p.sourceIds.length ? p.origin : "manual", null, out, true);
    const claims = parts.filter((c) => c.kind === "applicant_accomplishment" || c.kind === "applicant_qualification" || c.kind === "other");
    if (p.sourceIds.length) for (const c of claims) checkAgainstSource(ctx, loc, c.text, p.sourceIds, out);
    for (const g of GENERIC) if (g.test(p.text)) out.push(make("warning", "generic_language", loc, p.text, `Generic phrasing: "${(g.exec(p.text)?.[0] ?? "").trim()}".`, g.source));
  });
  const words = wordCount(content.paragraphs.map((p) => p.text).join(" "));
  const [lo, hi] = LETTER_WORD_TARGETS[content.length];
  if (words < lo * 0.8 || words > hi * 1.15) out.push(make("warning", "length", "Letter", `${words} words`, `About ${words} words; the ${content.length} target is ${lo}–${hi}.`, content.length));
  // Show the owner their own wording: the internal placeholders go back to the role and employer names (ids unchanged).
  const employer = names[0] ?? job.company;
  const restore = (t: string) => t.replace(/\bthe-role\b/g, job.title).replace(/\bthe-employer\b/g, employer).replace(/\bthe the\b/gi, "the");
  return dedupe(out).map((i) => ({ ...i, text: restore(i.text), message: restore(i.message) }));
}

const EMPLOYER_REF = /\b(?:your|the-employer(?:'s)?|the team's|this team's|the-role)\b/i;
function checkEmployer(loc: string, text: string, employer: Pick<Ctx, "corpusConcepts" | "corpusSkills" | "claimed">, out: GuardIssue[]) {
  for (const m of conceptsIn(text)) {
    const lv = conceptSupport(employer, m.id).level;
    if (lv !== "direct" && lv !== "semantic") out.push(review("employer_claim", loc, text, `${m.name} is attributed to the employer or the role, but the posting does not mention it. Check it, or remove it.`, `emp:${m.id}`));
  }
}

const STOP = new Set("the and that with this from into for over under about their them they have been were was which while where when what your you our its also then than more most some such each other these those using used use built work working team teams".split(" "));
const contentWords = (t: string) => new Set((t.toLowerCase().match(/[a-z][a-z0-9+#.-]{3,}/g) ?? []).map((w) => w.replace(/(?:ing|ed|es|s)$/, "")).filter((w) => !STOP.has(w)));

const MOTIVATION_FILLER = new Set("enjoy find want like love interest interested drawn excited looking apply role position opportunity company well enough through until make making".split(" "));
const stemWord = (w: string) => w.replace(/(?:ings|ing|ions|ion|ments|ment|ences|ence|ances|ance|able|ible|ed|es|s)$/, "");
const substantiveStems = (t: string) => new Set([...contentWords(t)].map(stemWord).filter((w) => w.length >= 4 && !MOTIVATION_FILLER.has(w)));
const stemMatches = (a: string, b: string) => a === b || (a.length >= 5 && b.length >= 5 && (a.startsWith(b) || b.startsWith(a)));

const STRONG_MOTIVATION = /\b(?:always (?:wanted|dreamed|been)|lifelong|since (?:I was|childhood|high school)|dream(?:ed)? of|personally use|favou?rite|admire|grew up|my whole life|has long inspired)\b/i;
function checkMotivation(loc: string, text: string, motivations: readonly string[], out: GuardIssue[]) {
  const w = contentWords(text);
  const ws = substantiveStems(text);
  const perItem = motivations.some((m) => {
    const mw = contentWords(m);
    let k = 0;
    for (const x of w) if (mw.has(x)) k++;
    if (k >= 2) return true;
    const ms = [...substantiveStems(m)];
    let sk = 0;
    for (const x of ws) if (ms.some((y) => stemMatches(x, y))) sk++;
    return sk >= 2;
  });
  const combinedSupported = !STRONG_MOTIVATION.test(text) && motivations.length > 0 && (() => {
    const allMs = [...substantiveStems(motivations.join(" "))];
    let sk = 0;
    for (const x of ws) if (allMs.some((y) => stemMatches(x, y))) sk++;
    return sk >= 2;
  })();
  if (perItem || combinedSupported) return;
  if (STRONG_MOTIVATION.test(text)) out.push(make("blocking", "unsupported_motivation", loc, text, "States a personal motivation or history that is not in your confirmed Voice Profile or this application's notes. Remove it, or confirm it in your profile."));
  else out.push(review("unsupported_motivation", loc, text, "Expresses a motivation that is not in your confirmed Voice Profile or this application's notes. Confirm it is true for you, or remove it."));
}

/** The cited accomplishment a clause restates (most shared content words), with its experience. */
function bestSource(ctx: Ctx, text: string, ids: readonly string[]) {
  const cands = ids.flatMap((id) => id.startsWith("exp:")
    ? (ctx.evidence.experiences.find((e) => e.id === id.slice(4))?.accomplishments ?? []).filter((a) => !a.archived).map((a) => ctx.index.get(a.id)).filter((h): h is NonNullable<typeof h> => !!h)
    : [ctx.index.get(id)].filter((h): h is NonNullable<typeof h> => !!h));
  const w = contentWords(text);
  let best: { hit: (typeof cands)[number]; score: number } | null = null;
  for (const h of cands) {
    const hw = contentWords(`${h.accomplishment.text} ${structuredText(h.accomplishment.structured)}`);
    let k = 0; for (const x of w) if (hw.has(x)) k++;
    if (k >= 3 && (!best || k > best.score)) best = { hit: h, score: k };
  }
  return best?.hit ?? null;
}

const NUM_WORDS: Record<string, number> = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, both: 2, pair: 2 };
const GROUP_NOUN = "(?:sub-?)?teams?|groups?|squads?|organi[sz]ations?|compan(?:y|ies)|clients?|departments?|universit(?:y|ies)|schools?";
const canonNoun = (n: string) => (/^(?:sub-?)?teams?$|^groups?$|^squads?$/i.test(n) ? "team" : n.toLowerCase().replace(/(?:ies)$/, "y").replace(/s$/, ""));
const SCOPE_WORDS = /^(?:separate|distinct|different|independent|multiple|several|other|external|partner|student|rocketry|engineering|software|client|national|international|cross-functional)$/i;

/** Counted groups ("two student rocketry teams") must match how the cited evidence counts and qualifies them. */
function checkCounts(location: string, text: string, src: string, out: GuardIssue[]) {
  const re = new RegExp(`\\b(two|three|four|five|six|seven|eight|nine|ten|both|several|multiple|\\d+)\\s+((?:[\\w-]+\\s+){0,3}?)(${GROUP_NOUN})\\b`, "gi");
  for (const m of text.matchAll(re)) {
    const n = NUM_WORDS[m[1].toLowerCase()] ?? (/^\d+$/.test(m[1]) ? Number(m[1]) : null); // null = several/multiple
    const mods = m[2].trim().split(/\s+/).filter(Boolean).filter((x) => SCOPE_WORDS.test(x) || /^[a-z]+$/i.test(x)).map((x) => x.toLowerCase());
    const noun = canonNoun(m[3]);
    // Source phrases with the same noun: "<count> [mods] noun" or an enumeration "A and B noun" / "A, B and C noun".
    const phrases: { count: number; words: string }[] = [];
    for (const s of src.matchAll(new RegExp(`\\b((?:[\\w-]+,\\s+)*[\\w-]+,?\\s+(?:and|&)\\s+[\\w-]+|two|three|four|five|six|seven|eight|nine|ten|both|\\d+)\\s+((?:[\\w-]+\\s+){0,3}?)(${GROUP_NOUN})\\b`, "gi"))) {
      if (canonNoun(s[3]) !== noun) continue;
      const head = s[1].toLowerCase();
      const count = NUM_WORDS[head] ?? (/^\d+$/.test(head) ? Number(head) : head.split(/,\s*|\s+(?:and|&)\s+/).filter(Boolean).length);
      phrases.push({ count, words: `${s[1]} ${s[2]}`.toLowerCase() });
    }
    const ok = phrases.some((ph) => (n === null ? ph.count >= 2 : ph.count === n) && mods.every((x) => ph.words.includes(x)));
    if (!ok) {
      const seen = phrases.length ? ` (the evidence says "${[...new Set(phrases.map((p) => `${p.words.trim()} ${m[3].replace(/s$/, "")}s`))].join('", "')}")` : "";
      out.push(review("scope_mismatch", location, text, `"${m[0]}" is not how the cited evidence counts or describes them${seen}. Check the number and scope.`, `count:${m[0].toLowerCase()}`));
    }
  }
}

/** "a Python-based pipeline" for work the evidence records in Go, Python and Svelte. */
function checkTechScope(location: string, text: string, src: string, out: GuardIssue[]) {
  const named = new Set(skillMentions(text).map((s) => s.skillId));
  const used = skillMentions(src);
  const pats = [/\b([A-Z][\w.+#]*)-based\b/g, /\b(?:written|built|implemented|developed|coded)\s+(?:entirely |only |purely |solely )?in\s+([A-Z][\w.+#]*)\b(?!\s*(?:,|and|\/|or))/g, /\b(?:pure|purely|solely|only|entirely)\s+([A-Z][\w.+#]*)\b/g];
  for (const re of pats) for (const m of text.matchAll(re)) {
    const t = skillMentions(m[1])[0];
    if (!t || !used.some((u) => u.skillId === t.skillId)) continue;
    const others = [...new Map(used.filter((u) => u.skillId !== t.skillId && !named.has(u.skillId)).map((u) => [u.skillId, u.name])).values()];
    if (others.length) out.push(review("technology_scope", location, text, `"${m[0]}" describes work the evidence records with ${[t.name, ...others].join(", ")}. Name the stack accurately, or drop the qualifier.`, `tech:${t.skillId}`));
  }
}

const IN_PROGRESS_SOURCE = /^\s*(?:designing|developing|building|planning|prototyping|working on|researching|exploring|implementing|creating)\b/i;
const COMPLETED_VERB = /\b(?:built|implemented|developed|completed|delivered|deployed|shipped|launched|created|finished|wrote|engineered|integrated)\b/i;
const HARDWARE_CLAIM = /\b(?:on (?:the )?(?:hardware|device|pcb|board)|in flight|flight[- ]tested|field[- ]tested|in production|on real (?:hardware|devices))\b/i;
const ORG_SCOPE = /\b(?:team's|teams'|the team|our team|(?:the|my) (?:organi[sz]ation|company|department|division)|organi[sz]ation-wide|company-wide|department-wide|across (?:the )?(?:team|organi[sz]ation|company|department)|for everyone|for all users|for the business)\b/i;
const PERSONAL_SCOPE = /\b(?:my own|personal(?:ly)?|individual|for me|my (?:bug|debug|fix)\w*)\b/i;
const BOUND: [RegExp, "upper" | "lower" | "approx"][] = [
  [/(?:under|below|less than|fewer than|at most|up to|no more than|<)\s*$/i, "upper"],
  [/(?:over|above|more than|at least|exceeding|>)\s*$/i, "lower"],
  [/(?:about|approximately|approx\.?|roughly|around|nearly|almost|~|≈)\s*$/i, "approx"],
];
function boundBefore(text: string, idx: number): "upper" | "lower" | "approx" | null {
  const pre = text.slice(Math.max(0, idx - 24), idx);
  if (/[–—-]\s*$|\bto\s*$/.test(pre) && /\d\s*(?:[–—-]|to)\s*$/.test(pre)) return null; // the high end of a range
  for (const [re, k] of BOUND) if (re.test(pre)) return k;
  return null;
}

/** A clause that restates a cited accomplishment must not change its scope, stack, attribution, status or bounds. */
function checkAgainstSource(ctx: Ctx, location: string, text: string, ids: readonly string[], out: GuardIssue[]) {
  const all = sourceText(ctx, ids);
  checkCounts(location, text, all, out);
  const hit = bestSource(ctx, text, ids);
  if (!hit) return;
  const a = hit.accomplishment, s = a.structured;
  const src = `${a.text}\n${structuredText(s)}`;
  checkTechScope(location, text, src, out);

  // Attribution: the clause's own verb, as the résumé rules apply to a bullet.
  // "wrote … tests" / "created a test plan" is testing work, whatever the verb.
  const fromVerb = text.replace(/^.*?\b(?:I|we)\s+(?:also\s+|then\s+|personally\s+|independently\s+)?/i, "")
    .replace(/^(?:wrote|built|created|developed|authored|added)(?=\s+(?:[\w-]+\s+){0,4}?(?:tests?|test (?:plans?|suites?|cases?|harness(?:es)?)|testing)\b)/i, "tested");
  if (s) {
    const v = checkAttribution(fromVerb, [{ involvement: s.involvement, ownership: s.ownership }]);
    if (!v.ok && v.message) out.push(make("blocking", "attribution_mismatch", location, text, v.message, `attr:${a.id}`));
  }
  if (hit.experience.attribution === "team" && /\bI\b/.test(text) && !TEAM_FRAMING.test(text) && (INDIVIDUAL_CLAIM.test(text) || /^(?:built|designed|developed|implemented|created|wrote|architected)\b/i.test(fromVerb))) {
    out.push(make("blocking", "attribution_mismatch", location, text, `"${hit.experience.title}" is team work with unconfirmed personal scope: say what you did as part of the team.`, `team:${a.id}`));
  }

  // Implementation status: in-progress or simulated work stated as finished or field-proven.
  const inProgress = IN_PROGRESS_SOURCE.test(a.text) || (s && (s.implementationStatus === "planned" || s.implementationStatus === "experimental"));
  if (inProgress && COMPLETED_VERB.test(fromVerb.split(/\s+/).slice(0, 2).join(" "))) out.push(make("blocking", "status_mismatch", location, text, `The cited evidence records this as in progress ("${a.text.slice(0, 80)}…"); the letter states it as finished.`, `status:${a.id}`));
  if (SIMULATED_SOURCE.test(src) && HARDWARE_CLAIM.test(text) && !SIMULATED_SOURCE.test(text)) out.push(make("blocking", "status_mismatch", location, text, "Describes hardware or real-world results; the cited evidence records simulation or bench testing only.", `hw:${a.id}`));

  // Numbers: a bound in the evidence ("under 600 MB") must survive; personal results must stay personal.
  for (const m of text.matchAll(/(?<![\p{L}\d.])\d+(?:[.,]\d+)*/gu)) {
    const num = m[0].replace(/,(?=\d{3}\b)/g, "");
    const at = src.search(new RegExp(`(?<![\\d.])${num.replace(".", "\\.")}(?![\\d])`));
    if (at < 0) continue;
    const want = boundBefore(src, at), got = boundBefore(text, m.index ?? 0);
    if ((want === "upper" || want === "lower") && got !== want) {
      out.push(make("blocking", "bound_mismatch", location, text, got && got !== "approx" ? `"${num}" is ${want === "upper" ? "an upper" : "a lower"} bound in the evidence; the letter reverses it.` : `"${num}" is ${want === "upper" ? "an upper bound (\"under\")" : "a lower bound (\"over\")"} in the evidence; the letter states it as exact.`, `bound:${num}`));
    }
    const window = src.slice(Math.max(0, at - 120), at + 60);
    const personal = (s?.metrics ?? []).some((mt) => mt.attribution === "personal" && numbersIn(mt.originalText).includes(num)) || PERSONAL_SCOPE.test(window);
    if (personal && ORG_SCOPE.test(text)) out.push(make("blocking", "scope_inflation", location, text, `"${num}" is a personal result in the evidence; the letter presents it as a team or organization result.`, `scope:${num}`));
  }
}

function dedupe(issues: GuardIssue[]): GuardIssue[] {
  const seen = new Set<string>();
  return issues.filter((i) => (seen.has(i.id) ? false : (seen.add(i.id), true)));
}

export const blocking = (issues: readonly GuardIssue[]) => issues.filter((i) => i.severity === "blocking");
