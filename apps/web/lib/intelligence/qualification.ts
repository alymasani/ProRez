/**
 * Qualification aggregation (rubric `qualification-v2.1`, see QUALIFICATION_RUBRIC in config.ts). Pure and deterministic.
 *
 *   score = 100 × Σ_u w(group_u) × credit_u / Σ_u w(group_u)      over distinct units u
 *
 * A unit is one distinct capability, so requirement segmentation does not change a capability's influence: "Python and
 * backend services" as one requirement with two facets, or as two requirements, gives the same two units. A group has the
 * influence of the units it holds (no fixed group share), so a single preferred tool never carries a third of the score.
 */
import { QUALIFICATION_RUBRIC, type QualRubric } from "./config";
import type { MatchLevel } from "./ats-context";
import { requirementConstraints } from "./requirement-terms";
import { conceptIds } from "../ats/taxonomy";

export type QualGroup = "mandatory" | "skills" | "preferred";
export const QUAL_GROUPS: readonly QualGroup[] = ["mandatory", "skills", "preferred"];
export type UnitLevel = MatchLevel | "term" | null;

export interface QualUnit {
  /** Dedupe key ("" until aggregated; "" afterwards = counted elsewhere). */ key: string;
  label: string; requirementId: string; requirement: string; category: string; group: QualGroup;
  /** Alternative groups the unit is about (any one member shows it). */ terms: string[][];
  level: UnitLevel; credit: number;
  shown: string[]; recordOnly: string[]; lost: string[]; entries: string[];
  /** Evidence the interpretation matched but code could not confirm (v3.2): earns nothing, and is never reported as missing. */ unverified?: string[];
  /** Record units (accomplishment ids) whose on-page bullets show this unit; used for same-work context checks. */ sources?: string[];
  /** A context unit ("scale in the same work"), not a capability. */ constraint: boolean;
  points: number; note: string | null;
  /** Years the requirement asks for (v3.2): "5 years of Python" is not the same capability as "Python". */ years?: number;
}
export interface DecompositionRow {
  requirementId: string; requirement: string; category: string; group: QualGroup; unit: string; level: UnitLevel; credit: number;
  shown: string[]; recordOnly: string[]; lost: string[]; constraint: boolean;
  /** Weight of the unit (by group); duplicates carry 0. */ weight: number;
  /** Points this unit adds to the headline (0–100 scale). Duplicates show 0 and name the unit they count under. */ points: number;
  duplicateOf: string | null; note: string | null;
  /** Matched by the interpretation, not confirmed by code: needs checking, not missing. */ unverified?: string[];
}
export interface QualificationAggregate {
  score: number | null;
  /** Per group: mean credit (display), unit count and the share of the headline weight its units actually hold. */
  groups: Record<QualGroup, { score: number | null; units: number; weightShare: number }>;
  units: DecompositionRow[];
  /** Share of the headline weight on units with no evidence anywhere (unknown: not proof the capability is missing). */
  unknownShare: number | null;
}

const STOP = new Set(["and", "the", "with", "for", "you", "our", "your", "from", "that", "this", "into", "using", "use", "one", "like", "such", "experience", "experienced", "familiar", "familiarity", "ability", "strong", "previous", "work", "working", "same", "them", "their", "its", "of", "in", "on", "to", "or", "an", "a"]);
const stem = (w: string) => (w.length > 5 ? w.replace(/(?:ings?|ions?|ed|es|s)$/, "") : w);
const seq = (s: string) => s.toLowerCase().normalize("NFKD").split(/[^\p{L}\p{N}+#]+/u).filter((w) => w.length > 1 && !STOP.has(w)).map(stem);
/** Canonical identity of a named unit: each alternative group as its taxonomy concepts (Postgres ≡ PostgreSQL), else its words. */
const canon = (t: string) => { const c = conceptIds(t); return c.length ? `#${[...new Set(c)].sort().join("+")}` : t.toLowerCase().trim(); };
const termSet = (u: QualUnit) => [...new Set(u.terms.map((g) => [...new Set(g.map(canon))].sort().join("|")))].sort().join(" & ");
/** Engineering activities are distinct capabilities however similar the surrounding wording. */
const ACTIVITY: [string, RegExp][] = [["design", /\bdesign/], ["develop", /\bdevelop|\bimplement|\bwrit(?:e|es|ing)\b/], ["integrate", /\bintegrat/], ["test", /\btest|\bverif|\bvalidat/], ["debug", /\bdebug|\bdefect|\btroubleshoot/],
  ["deploy", /\bdeploy|\brelease|\blaunch/], ["maintain", /\bmaintain|\bsupport/], ["document", /\bdocument/], ["review", /\breview/], ["analyze", /\banaly/], ["monitor", /\bmonitor/]];
const activities = (label: string) => ACTIVITY.filter(([, re]) => re.test(label.toLowerCase())).map(([k]) => k).sort().join(" ");
const constraintsOf = (u: QualUnit) => requirementConstraints(u.label).sort().join(" ");
/** `small` occurs, in order and contiguously, inside `big` (stemmed, function words removed). */
const phraseIn = (small: string[], big: string[]) => small.length > 0 && small.length <= big.length && big.some((_, i) => small.every((w, j) => big[i + j] === w));

/**
 * Two units are the same capability when they carry the same constraints and either (a) both name terms and the term sets
 * are identical, or (b) neither names terms and one's wording is a phrase inside the other's. Parts of one requirement
 * merge only by (b): they are distinct by construction unless their wording is redundant.
 */
export function sameCapability(a: QualUnit, b: QualUnit): boolean {
  if ((a.years ?? 0) !== (b.years ?? 0)) return false;
  if (a.constraint || b.constraint || constraintsOf(a) !== constraintsOf(b) || activities(a.label) !== activities(b.label)) return false;
  if (a.terms.length && b.terms.length) return a.requirementId !== b.requirementId && termSet(a) === termSet(b);
  if (a.terms.length || b.terms.length) return false;
  const x = seq(a.label), y = seq(b.label);
  return x.length <= y.length ? phraseIn(x, y) : phraseIn(y, x);
}

/** Duplicate clusters: each unit's representative (the first in group-importance order). */
export function capabilityClusters(units: readonly QualUnit[]): Map<QualUnit, QualUnit> {
  const order = (g: QualGroup) => QUAL_GROUPS.indexOf(g);
  const sorted = [...units].sort((a, b) => order(a.group) - order(b.group));
  const rep = new Map<QualUnit, QualUnit>();
  const reps: QualUnit[] = [];
  for (const u of sorted) {
    const r = reps.find((x) => sameCapability(x, u));
    if (r) rep.set(u, r); else { reps.push(u); rep.set(u, u); }
  }
  return rep;
}

/**
 * Evidence is about the capability, not the requirement wording: every member of a duplicate cluster takes the cluster's
 * best evidence (level, credit, quotes, entries, sources), so a requirement's status and risk text agree with the score.
 */
export function shareEvidence(units: readonly QualUnit[]): void {
  const rep = capabilityClusters(units);
  const members = new Map<QualUnit, QualUnit[]>();
  for (const [u, r] of rep) members.set(r, [...(members.get(r) ?? []), u]);
  for (const ms of members.values()) {
    if (ms.length < 2) continue;
    const best = ms.reduce((a, b) => (b.credit > a.credit ? b : a));
    if (!best.credit) continue;
    for (const u of ms) {
      if (u === best || u.credit >= best.credit) continue;
      u.credit = best.credit; u.level = best.level;
      u.shown = [...new Set([...u.shown, ...best.shown])];
      u.entries = [...new Set([...u.entries, ...best.entries])];
      u.sources = [...new Set([...(u.sources ?? []), ...(best.sources ?? [])])];
      u.lost = [];
      u.note = best.requirementId !== u.requirementId ? `Shown on the page through ${best.requirementId} (same capability).` : u.note;
    }
  }
}

export function aggregateQualification(units: QualUnit[], rubric: QualRubric = QUALIFICATION_RUBRIC): QualificationAggregate {
  const W = rubric.weights;
  const rep = capabilityClusters(units);
  const kept = units.filter((u) => rep.get(u) === u);
  for (const u of units) {
    const r = rep.get(u)!;
    if (r !== u && u.credit > r.credit) { r.credit = u.credit; r.level = u.level; r.note = `Best evidence from ${u.requirementId}.`; }
    u.key = r === u ? `${u.requirementId}:${u.label}` : "";
  }
  // Decomposition never adds importance: the term-less parts of one requirement ("Sprint Planning", "Daily Scrum", …)
  // share that requirement's weight. Named capabilities (technologies, alternatives) and context units keep a full weight
  // each, so "Python and SQL" weighs the same as two one-term requirements.
  const termless = new Map<string, number>();
  for (const u of units) if (!u.terms.length && !u.constraint) termless.set(u.requirementId, (termless.get(u.requirementId) ?? 0) + 1);
  const base = (u: QualUnit) => (u.category === "professional_behaviour" ? W.behaviour : W[u.group]);
  const weightOf = (u: QualUnit) => base(u) * (u.terms.length || u.constraint ? 1 : 1 / (termless.get(u.requirementId) ?? 1));
  const wsum = kept.reduce((s, u) => s + weightOf(u), 0);
  for (const u of kept) u.points = wsum ? (100 * weightOf(u) * u.credit) / wsum : 0;
  const groups = Object.fromEntries(QUAL_GROUPS.map((g) => {
    const xs = kept.filter((u) => u.group === g);
    return [g, { score: xs.length ? Math.round((100 * xs.reduce((s, u) => s + u.credit, 0)) / xs.length) : null, units: xs.length, weightShare: wsum ? Math.round((1000 * xs.reduce((s, u) => s + weightOf(u), 0)) / wsum) / 1000 : 0 }];
  })) as QualificationAggregate["groups"];
  const unknown = kept.filter((u) => !u.credit && !u.recordOnly.length && !u.lost.length && !u.unverified?.length).reduce((s, u) => s + weightOf(u), 0);
  return {
    score: kept.length ? Math.round(kept.reduce((s, u) => s + u.points, 0)) : null,
    groups,
    units: units.map((u) => {
      const r = rep.get(u)!, dup = r !== u;
      return {
        requirementId: u.requirementId, requirement: u.requirement, category: u.category, group: u.group, unit: u.label, level: u.level, credit: u.credit,
        shown: u.shown, recordOnly: [...new Set(u.recordOnly)], lost: [...new Set(u.lost)], constraint: u.constraint,
        weight: dup ? 0 : Math.round(weightOf(u) * 1000) / 1000, points: dup ? 0 : Math.round(u.points * 100) / 100, duplicateOf: dup ? `${r.requirementId}: ${r.label}` : null, note: u.note,
        ...(u.unverified?.length && !u.credit ? { unverified: [...new Set(u.unverified)] } : {}),
      };
    }),
    unknownShare: wsum ? Math.round((100 * unknown) / wsum) / 100 : null,
  };
}

export interface Discoverability { score: number | null; found: string[]; missing: string[]; detail: string }
/**
 * Keyword discoverability (diagnostic only, never in the qualification score): are the posting's searchable technologies,
 * domain terms and credentials literally findable in the file text? `searchable` decides what a recruiter would search for
 * (duty and behaviour phrasing such as "on-call" or "business scenario" is not); alternatives count once.
 */
export function discoverability<Q extends { terms: string[]; alternatives: string[][] }>(
  reqs: readonly { id: string }[],
  byId: Map<string, Q>,
  visibleText: string,
  shows: (text: string, term: string) => boolean,
  searchable: (term: string, r: Q) => boolean,
): Discoverability {
  const seen = new Set<string>();
  const items: string[][] = [];
  for (const q of reqs) {
    const r = byId.get(q.id); if (!r) continue;
    const alts = r.alternatives.filter((g) => g.length);
    const altM = new Set(alts.flat().map((x) => x.toLowerCase()));
    for (const g of [...alts.filter((a) => a.some((t) => searchable(t, r))), ...r.terms.filter((t) => !altM.has(t.toLowerCase()) && searchable(t, r)).map((t) => [t])]) {
      const k = g.map((x) => x.toLowerCase()).sort().join("|");
      if (!seen.has(k)) { seen.add(k); items.push(g); }
    }
  }
  const label = (g: string[]) => g.join(" / ");
  const found = items.filter((g) => g.some((t) => shows(visibleText, t))).map(label);
  const missing = items.filter((g) => !g.some((t) => shows(visibleText, t))).map(label);
  const score = items.length ? Math.round((100 * found.length) / items.length) : null;
  return { score, found, missing, detail: items.length ? `${found.length} of ${items.length} posting technologies and domain terms are findable in the file text${missing.length ? `; not found: ${missing.slice(0, 8).join(", ")}` : ""}. Diagnostic only: not part of the qualification match.` : "No substantive posting terms identified." };
}
