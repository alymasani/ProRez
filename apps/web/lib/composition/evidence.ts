/**
 * M15B evidence units, conservative fact references, semantic mapping and independent retrieval.
 *
 * Minimal adapter over the legacy text-only master record (lib/studio/master.ts): facts are
 * derived only from what the text literally says (metrics with units, named technologies,
 * the accomplishment itself). Nothing is inferred. What the record cannot tell us (methods,
 * ownership share, baselines, status) is listed per unit as an M16 limitation.
 *
 * Retrieval never reads a previous résumé, summary or skill order: it ranks every eligible
 * accomplishment individually across the whole master record.
 */
import { mentions, satisfiers } from "../ats/taxonomy";
import { containsTerm, type AtsContext, type MatchLevel } from "../intelligence/ats-context";
import { numbersIn } from "../studio/facts";
import { TO_CONFIRM, type Evidence } from "../studio/master";
import { heuristicQuality } from "./quality";
import { requirementWeight } from "./requirements";
import { proficiencyRank, PROFICIENCY_LEVELS, type EvidenceFact, type EvidenceUnit, type JobRequirement, type MatchRelationship, type ProficiencyLevel, type QualityAssessment, type RequirementMatch, type RequirementMatrix, type StatusSignal } from "./types";

const normSurface = (s: string) => s.toLowerCase().replace(/\s+/g, " ").trim();
const METRIC_RE = /(?:~|≈)?\$?\d[\d,]*(?:\.\d+)?\+?\s*(?:%|x\b|×|ms\b|s\b|sec\b|seconds\b|minutes?\b|min\b|hours?\b|h\b|days?\b|weeks?\b|gb\b|mb\b|tb\b|kb\b|hz\b|khz\b|mhz\b|mbit\/s|kbit\/s|fps\b|rps\b|qps\b|k\b|million\b|billion\b|thousand\b)?/gi;
const NON_METRIC_CONTEXT = /^(?:19|20)\d\d$/; // years are dates, not results

/** Metric facts: number + unit exactly as written. */
export function metricFacts(text: string): { surface: string; number: string; unit: string }[] {
  const out: { surface: string; number: string; unit: string }[] = [];
  for (const m of text.matchAll(METRIC_RE)) {
    const surface = m[0].trim();
    const number = surface.match(/\d[\d,]*(?:\.\d+)?/)?.[0]?.replace(/,/g, "") ?? "";
    if (!number || NON_METRIC_CONTEXT.test(number)) continue;
    const unit = surface.replace(/^[~≈$]?\d[\d,]*(?:\.\d+)?\+?\s*/, "").toLowerCase();
    // A bare single digit with no unit is usually a count inside prose ("3 customer portals"): keep it, it is still a material number.
    out.push({ surface, number, unit });
  }
  return out;
}

function deriveFacts(id: string, text: string, technologies: readonly string[]): EvidenceFact[] {
  const facts: EvidenceFact[] = [{ id: `${id}#core`, kind: "core", text, material: false }];
  const seen = new Set<string>();
  for (const m of metricFacts(text)) {
    const k = `${m.number}${m.unit}`;
    if (seen.has(k)) continue;
    seen.add(k);
    facts.push({ id: `${id}#metric:${k}`, kind: "metric", text: m.surface, material: true });
  }
  const techs = new Set<string>();
  for (const t of technologies) if (t && containsTerm(text, t)) techs.add(t);
  for (const m of mentions(text)) techs.add(m.alias);
  for (const t of techs) facts.push({ id: `${id}#tech:${normSurface(t)}`, kind: "technology", text: t, material: false });
  return facts;
}

/** Whether `text` preserves `fact` (literal: metric number with its unit; technology by name). */
export function preservesFact(text: string, fact: EvidenceFact): boolean {
  if (fact.kind === "core") return true;
  if (fact.kind === "technology") return containsTerm(text, fact.text);
  const m = metricFacts(fact.text)[0];
  if (!m) return normSurface(text).includes(normSurface(fact.text));
  if (!m.unit) return new Set(numbersIn(text).map((n) => n.replace(/,/g, ""))).has(m.number);
  return metricFacts(text).some((x) => x.number === m.number && x.unit === m.unit);
}

function statusOf(text: string, kind: string, organization: string | null, description: string): StatusSignal {
  if (/\bsimulat\w*/i.test(text)) return "simulation";
  if (/\b(?:in progress|work in progress|planned|prototype|wip|ongoing)\b/i.test(text)) return "in_progress";
  if (/\bcourse\b/i.test(`${organization ?? ""} ${description}`) && kind === "project") return "course";
  return /^(?:\w+ed|built|wrote|led|ran|run|cut|made)\b/i.test(text.trim()) ? "completed" : "unknown";
}

export function evidenceUnits(evidence: Evidence): EvidenceUnit[] {
  const units: EvidenceUnit[] = [];
  for (const x of evidence.experiences) {
    if (x.kind === "education") continue;
    for (const a of x.accomplishments) {
      const ineligibleReason = a.archived ? "archived" : x.source === "project_builder" ? "unreviewed Project Builder draft" : TO_CONFIRM.test(x.description) ? "entry details are marked to confirm in the master record" : a.verification !== "verified" ? `not verified (${a.verification})` : null;
      const facts = deriveFacts(a.id, a.text, x.technologies);
      const status = statusOf(a.text, x.kind, x.organization, x.description);
      const limitations = ["methods, constraints and trade-offs are not structured (legacy text-only record)"];
      if (!facts.some((f) => f.kind === "metric")) limitations.push("no measured outcome recorded");
      if (!/^(?:led|designed|built|implemented|wrote|developed|created|architected|owned|trained|deployed|automated|rewrote|containeri[sz]ed|added|profiled|reviewed|run|ran|presented)\b/i.test(a.text.trim())) limitations.push("personal ownership is not explicit");
      if (/\b(?:team|with the|subteam|teammates?)\b/i.test(`${a.text} ${x.description}`) && !/\bled\b/i.test(a.text)) limitations.push("individual vs team share unspecified");
      if (status === "unknown") limitations.push("implementation status not recorded");
      units.push({
        id: a.id, experienceId: x.id, entryKind: x.kind, entryTitle: x.role || x.title, organization: x.organization,
        start: x.startDate?.getTime() ?? null, end: x.isCurrent ? Date.now() : x.endDate?.getTime() ?? x.startDate?.getTime() ?? null,
        text: a.text, entryTechnologies: x.technologies, facts, verification: a.verification,
        eligible: !ineligibleReason, ineligibleReason, status, limitations,
      });
    }
  }
  return units;
}

// ---------------------------------------------------------------------------
// Semantic mapping (§4.2): relationships are validated here; credits come from the scoring policy
// ---------------------------------------------------------------------------

export type CreditTable = Record<MatchRelationship, number>;
export const DEFAULT_CREDITS: CreditTable = { direct: 1, accepted_alternative: 1, contextual: 0.8, transferable: 0.35, mention_only: 0.1 };
export interface ProficiencyPolicy { perLevelShortfall: number; floor: number }
export const DEFAULT_PROFICIENCY: ProficiencyPolicy = { perLevelShortfall: 0.15, floor: 0.5 };

export function matchCredit(rel: MatchRelationship, demonstrated: ProficiencyLevel, expected: ProficiencyLevel, credits: CreditTable = DEFAULT_CREDITS, prof: ProficiencyPolicy = DEFAULT_PROFICIENCY): number {
  const gap = proficiencyRank(expected) - proficiencyRank(demonstrated);
  const factor = gap <= 0 ? 1 : Math.max(prof.floor, 1 - prof.perLevelShortfall * gap);
  return Math.round(credits[rel] * factor * 1000) / 1000;
}

/** Proficiency the text demonstrates: the stronger of technical depth and ownership (0–4 → level). */
export function demonstratedProficiency(q: QualityAssessment, status: StatusSignal): ProficiencyLevel {
  let level = Math.max(q.ratings.technicalDepth, q.ratings.ownership);
  if (status === "simulation" || status === "in_progress") level = Math.min(level, 3);
  return PROFICIENCY_LEVELS[Math.max(1, Math.min(4, level))];
}

/** Unit-level AI relationships from the validated contextual ATS (accomplishment refs only; experience refs are weaker). */
export function aiUnitMatches(ctx: AtsContext | null, units: readonly EvidenceUnit[]): Map<string, Map<string, MatchLevel>> {
  const out = new Map<string, Map<string, MatchLevel>>();
  if (!ctx) return out;
  const order: MatchLevel[] = ["mention_only", "transferable", "contextual", "direct"];
  const put = (unitId: string, reqId: string, level: MatchLevel) => {
    const m = out.get(unitId) ?? new Map<string, MatchLevel>();
    const prev = m.get(reqId);
    if (!prev || order.indexOf(level) > order.indexOf(prev)) m.set(reqId, level);
    out.set(unitId, m);
  };
  for (const r of ctx.requirements) {
    if (!r.grounded) continue;
    for (const m of r.matches) {
      if (m.ref.type === "accomplishment") put(m.ref.id, r.id, m.level);
      // An entry-level relationship does not prove each bullet: cap at transferable for that entry's units.
      else if (m.ref.type === "experience") for (const u of units) if (u.experienceId === m.ref.id && m.level !== "mention_only") put(u.id, r.id, "transferable");
    }
  }
  return out;
}

const ACT_STOP = new Set("about across build building develop developing work working using with from into will able team teams strong experience knowledge understanding ability support including other such like".split(" "));
const stemsOf = (s: string) => new Set((s.toLowerCase().match(/[a-z][a-z0-9-]{3,}/g) ?? []).filter((w) => !ACT_STOP.has(w)).map((w) => w.slice(0, 5)));
function activityStems(r: JobRequirement): Set<string> {
  const termStems = stemsOf([...r.terms, ...r.acceptedAlternatives].join(" "));
  return new Set([...stemsOf(r.description)].filter((w) => !termStems.has(w)));
}

/** Distinctive description words (≥6 letters) shared by the text, by 5-letter stem. */
function descriptiveOverlap(r: JobRequirement, text: string): number {
  const want = new Set((r.description.toLowerCase().match(/[a-z][a-z-]{5,}/g) ?? []).filter((w) => !ACT_STOP.has(w) && !/^(?:fundamental|experience|knowledge|understanding|ability|familiarity|systems?)$/.test(w)).map((w) => w.slice(0, 5)));
  return [...stemsOf(text)].filter((w) => want.has(w)).length;
}

const contentWords = (s: string) => new Set(s.toLowerCase().match(/[a-z][a-z0-9+#.-]{3,}/g) ?? []);
export function overlap(a: string, b: string): number {
  const A = contentWords(a), B = contentWords(b);
  if (!A.size) return 0;
  let n = 0;
  for (const w of A) if (B.has(w)) n++;
  return n / A.size;
}

/**
 * Relationships of one written text (a candidate variant, or the source itself) to the requirements.
 * Only facts present in `text` count: a compact variant that drops "SQL" loses the SQL match.
 */
export function mapText(input: {
  text: string; unit: EvidenceUnit; matrix: RequirementMatrix; quality: QualityAssessment;
  ai?: Map<string, MatchLevel> | null; credits?: CreditTable; proficiency?: ProficiencyPolicy;
}): RequirementMatch[] {
  const prof = demonstratedProficiency(input.quality, input.unit.status);
  const found = new Set(mentions(input.text).map((m) => m.id));
  const retains = overlap(input.unit.text, input.text) >= 0.6;
  const out: RequirementMatch[] = [];
  for (const r of input.matrix.requirements) {
    let rel: MatchRelationship | null = null;
    let basis: RequirementMatch["basis"] = "literal";
    let explanation = "";
    const term = r.terms.find((t) => containsTerm(input.text, t));
    const alt = term ? undefined : r.acceptedAlternatives.find((t) => containsTerm(input.text, t));
    const ai = input.ai?.get(r.id) ?? null;
    // A responsibility describes an activity: naming its technology without any of its activity words is transferable, not direct.
    const activity = r.category === "core_responsibility" ? activityStems(r) : null;
    const doesActivity = !activity || !activity.size || [...stemsOf(input.text)].some((w) => activity.has(w));
    if ((term || alt) && !doesActivity) { rel = "transferable"; explanation = `names "${term ?? alt}" but not the responsibility's activity`; }
    else if (term) { rel = "direct"; explanation = `states "${term}"`; }
    else if (alt) { rel = "accepted_alternative"; explanation = `states accepted alternative "${alt}"`; }
    else if (ai && ai !== "mention_only" && retains) {
      rel = ai === "direct" ? "contextual" : ai; basis = ai === "direct" ? "ai_downgraded" : "ai_validated";
      explanation = ai === "direct" ? "model judged direct; the text lacks the posting's term, counted as contextual" : `model judged ${ai}; text retains the source substance`;
    } else if (!r.terms.length && !r.acceptedAlternatives.length && !r.conceptIds.length && descriptiveOverlap(r, input.text) > 0) {
      // A descriptive requirement with no named technology ("distributed systems fundamentals"): lexical evidence only.
      const n = descriptiveOverlap(r, input.text);
      rel = n >= 2 ? "contextual" : "transferable"; basis = "literal"; explanation = `shares ${n} of the requirement's descriptive term(s)`;
    } else if (r.conceptIds.some((c) => found.has(c) || satisfiers(c).some((s) => found.has(s.id)))) {
      rel = doesActivity ? "contextual" : "transferable"; basis = "taxonomy"; explanation = doesActivity ? "names a technology that satisfies the requirement (taxonomy)" : "related technology without the responsibility's activity (taxonomy)";
    }
    if (!rel) continue;
    out.push({ requirementId: r.id, relationship: rel, proficiency: prof, credit: matchCredit(rel, prof, r.expectedProficiency, input.credits, input.proficiency), basis, explanation });
  }
  return out;
}

// ---------------------------------------------------------------------------
// Independent retrieval (§4.2)
// ---------------------------------------------------------------------------

export interface RetrievedUnit { unit: EvidenceUnit; quality: QualityAssessment; matches: RequirementMatch[]; relevance: number; utility: number; protectedBy: string[] }
export interface Retrieval {
  retrieved: RetrievedUnit[];
  excluded: { id: string; text: string; reason: string }[];
  /** Essential requirements with no eligible evidence at all (genuine gaps, before writing). */
  gaps: string[];
}

export function relevanceOf(matches: readonly RequirementMatch[], matrix: RequirementMatrix): number {
  let best = 0;
  for (const m of matches) {
    const r = matrix.requirements.find((x) => x.id === m.requirementId);
    if (r) best = Math.max(best, (requirementWeight(r) / 5) * m.credit);
  }
  return best;
}

export function retrieve(input: { units: readonly EvidenceUnit[]; matrix: RequirementMatrix; context: AtsContext | null; pageLimit: 1 | 2; limit?: number; perEssential?: number }): Retrieval {
  const limit = input.limit ?? (input.pageLimit === 2 ? 60 : 40);
  const ai = aiUnitMatches(input.context, input.units);
  const excluded: Retrieval["excluded"] = [];
  const scored: RetrievedUnit[] = [];
  for (const u of input.units) {
    if (!u.eligible) { excluded.push({ id: u.id, text: u.text, reason: u.ineligibleReason ?? "ineligible" }); continue; }
    const quality = heuristicQuality(u.text, { entryKind: u.entryKind, technologies: u.entryTechnologies });
    const matches = mapText({ text: u.text, unit: u, matrix: input.matrix, quality, ai: ai.get(u.id) });
    const relevance = relevanceOf(matches, input.matrix);
    scored.push({ unit: u, quality, matches, relevance, utility: relevance * quality.score, protectedBy: [] });
  }
  // Protected representation: strongest units for each essential requirement, the strongest professional work, one per entry.
  const keep = new Map<string, RetrievedUnit>();
  const protect = (x: RetrievedUnit, why: string) => { x.protectedBy.push(why); keep.set(x.unit.id, x); };
  const per = input.perEssential ?? 3;
  for (const r of input.matrix.requirements.filter((x) => x.category === "essential")) {
    const top = scored.filter((x) => x.matches.some((m) => m.requirementId === r.id)).sort((a, b) => credit(b, r) - credit(a, r) || b.quality.score - a.quality.score).slice(0, per);
    for (const x of top) protect(x, `essential ${r.id}`);
  }
  scored.filter((x) => x.unit.entryKind === "employment").sort((a, b) => b.quality.score - a.quality.score).slice(0, 12).forEach((x) => protect(x, "high-value professional work"));
  const byEntry = new Map<string, RetrievedUnit>();
  for (const x of scored) { const b = byEntry.get(x.unit.experienceId); if (!b || x.utility > b.utility) byEntry.set(x.unit.experienceId, x); }
  for (const x of byEntry.values()) protect(x, "best of its entry");
  const rest = scored.filter((x) => !keep.has(x.unit.id)).sort((a, b) => b.utility - a.utility || b.quality.score - a.quality.score || a.unit.id.localeCompare(b.unit.id));
  for (const x of rest) {
    if (keep.size >= limit) { excluded.push({ id: x.unit.id, text: x.unit.text, reason: `below retrieval bound (${limit}); utility ${x.utility.toFixed(3)}` }); continue; }
    keep.set(x.unit.id, x);
  }
  const gaps = input.matrix.requirements.filter((r) => r.category === "essential" && !scored.some((x) => x.matches.some((m) => m.requirementId === r.id && m.relationship !== "transferable" && m.relationship !== "mention_only"))).map((r) => r.id);
  const retrieved = [...keep.values()].sort((a, b) => b.utility - a.utility || a.unit.id.localeCompare(b.unit.id));
  return { retrieved, excluded, gaps };
}
const credit = (x: RetrievedUnit, r: JobRequirement) => x.matches.find((m) => m.requirementId === r.id)?.credit ?? 0;
