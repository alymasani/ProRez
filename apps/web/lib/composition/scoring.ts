/**
 * M15D deterministic scoring: pure, versioned, configurable (HYPOTHESIS until calibrated).
 *
 *   R_i = max_r [(w_r / 5) · m_ir]            U_i = Q_i · R_i · Pf_i   (Pf = metric-preservation factor, v3)
 *   F(S) = Wc·C(S) + Wa·A(S) + Wb·B(S) − P(S)   (default Wc,Wa,Wb = 60,35,5)
 *   C_r(S) = max_{i∈S} m_ir;  C = Σ w_r C_r / Σ w_r  (AND components carry split weights)
 *   C_combined = (1−d)·C_demonstrated + d·C_discoverable  (d = 0.05)
 *   A = agg(Σ U_i / K)  with linear | smooth (1−e^−x) | quality-sensitive (Σ U_i² / K)
 *   B = Σ w_r · min(1, second-best credit from an independent entry) / Σ w_r  over important r
 *   P = semantic repetition + repeated technology mentions + one-bullet fragments + duplicate facts
 *
 * Composition utility is NOT an ATS, Hiring Manager or Overall score, and not a hiring probability.
 */
import { containsTerm } from "../intelligence/ats-context";
import { normalizeSkill, skillCatalog } from "../skills/catalog";
import { CLAIMED_SKILL_STATES, type Evidence } from "../studio/master";
import { DEFAULT_CREDITS, DEFAULT_PROFICIENCY, matchCredit, overlap, type CreditTable, type ProficiencyPolicy } from "./evidence";
import { QUALITY_WEIGHTS, qualityScore } from "./quality";
import { requirementWeight } from "./requirements";
import { proficiencyRank, type BulletCandidate, type QualityDimension, type RequirementMatrix } from "./types";

export type Aggregation = "linear" | "smooth" | "quality_sensitive";
export interface ScoringPolicy {
  version: string;
  weights: { coverage: number; quality: number; corroboration: number };
  credits: CreditTable;
  proficiency: ProficiencyPolicy;
  qualityWeights: Record<QualityDimension, number>;
  K: number;
  aggregation: Aggregation;
  /** Optional content below this utility is never added by search (protected/required content is exempt). */
  utilityFloor: number;
  /** Requirements at or above this importance earn corroboration credit. */
  corroborationMinImportance: number;
  discoverability: number;
  penalties: { semanticThreshold: number; semantic: number; techRepeatFree: number; techRepeat: number; fragment: number; duplicateFact: number };
  /** Modest preference (objective points) for each "preferred" entry that appears. */
  preferredEntryBonus: number;
  /** Relevance floor R for domain-relevant evidence with no requirement match (never counted as coverage). */
  domainCredit: number;
  /**
   * Layout-stage only (HYPOTHESIS, swept): objective points lost per unit of page shortfall below fill.min, so visible
   * unused space is weighed against weak content instead of always winning. Never adds content with R = 0.
   */
  fillShortfall: number;
  /** While underfilled, the floor for optional additions drops to this (still requires R > 0). */
  underfillFloor: number;
  /**
   * HYPOTHESIS: relevance floor for technical evidence (it names a verified technology) with no requirement or domain
   * match. Kept below utilityFloor so it only competes for space that would otherwise stay blank; never coverage.
   */
  generalCredit: number;
  /**
   * v3 (Affirm run 2 trace). Share of U lost when a candidate drops the measured results its OWN source states:
   * Pf = 1 − preservation · omittedMetrics / sourceMetrics. Only ranks versions of the same accomplishment (or a rewrite
   * that loses numbers) against each other; it never rewards adding numbers. 0 = off.
   */
  preservation: number;
  /**
   * v3 HYPOTHESIS: relevance floor for substantive technical work in an EMPLOYMENT entry (capped technicalDepth ≥ 3) that the
   * interpretation happened not to cite. Equal to transferable credit on a weight-5 requirement; never counted as coverage. 0 = off.
   */
  professionalCredit: number;
  /** v3: objective points per unit of ranked-skill score shown in the skills section (lets a free or cheap row of relevant skills win). 0 = off. */
  skillValue: number;
}

/** The policy M15 shipped with (committed 478cb6a); reproduces Affirm run 2. Production default while the revision is experimental. */
export const POLICY_V2: ScoringPolicy = {
  version: "score-m15-v2",
  weights: { coverage: 60, quality: 35, corroboration: 5 },
  credits: DEFAULT_CREDITS,
  proficiency: DEFAULT_PROFICIENCY,
  qualityWeights: QUALITY_WEIGHTS,
  K: 12,
  aggregation: "smooth",
  utilityFloor: 0.05,
  corroborationMinImportance: 3,
  discoverability: 0.05,
  penalties: { semanticThreshold: 0.5, semantic: 3, techRepeatFree: 3, techRepeat: 0.4, fragment: 0.75, duplicateFact: 10 },
  preferredEntryBonus: 1.5,
  domainCredit: 0.2,
  fillShortfall: 20,
  underfillFloor: 0.01,
  generalCredit: 0.045,
  preservation: 0,
  professionalCredit: 0,
  skillValue: 0,
};
/**
 * EXPERIMENTAL revision (Affirm run-2 remediation; weights tested on one posting only, HYPOTHESIS). Selectable, never the
 * default: metric preservation, the employment relevance floor and relevance-gated skill value.
 */
export const POLICY_V3: ScoringPolicy = { ...POLICY_V2, version: "score-m15-v3", preservation: 0.3, professionalCredit: 0.35, skillValue: 0.05 };
/** Default for runComposition and the studio: unchanged M15 behaviour until the revision is validated across job families. */
export const DEFAULT_POLICY: ScoringPolicy = POLICY_V2;
export const SCORING_POLICIES: Readonly<Record<string, ScoringPolicy>> = { [POLICY_V2.version]: POLICY_V2, [POLICY_V3.version]: POLICY_V3 };

/** Normalize the three positive weights to sum 100 (sweeps change ratios, not scale). */
export function withWeights(p: ScoringPolicy, c: number, a: number, b: number): ScoringPolicy {
  const s = c + a + b || 1;
  return { ...p, weights: { coverage: (100 * c) / s, quality: (100 * a) / s, corroboration: (100 * b) / s }, version: `${p.version}+w${c}/${a}/${b}` };
}

export interface ScoredCandidate { c: BulletCandidate; Q: number; credits: Map<string, number>; R: number; U: number }

/** Re-derive Q, m_ir, R and U under a policy (cached text/measurements stay valid across policy changes). */
export function scoreCandidates(cands: readonly BulletCandidate[], matrix: RequirementMatrix, policy: ScoringPolicy = DEFAULT_POLICY, opts: { entryKinds?: ReadonlyMap<string, string> } = {}): Map<string, ScoredCandidate> {
  const req = new Map(matrix.requirements.map((r) => [r.id, r]));
  const out = new Map<string, ScoredCandidate>();
  for (const c of cands) {
    const Q = qualityScore(c.intrinsicQuality.ratings, policy.qualityWeights);
    const credits = new Map<string, number>();
    let R = 0;
    for (const m of c.requirementMatches) {
      const r = req.get(m.requirementId);
      if (!r) continue;
      const credit = matchCredit(m.relationship, m.proficiency, r.expectedProficiency, policy.credits, policy.proficiency);
      credits.set(r.id, Math.max(credits.get(r.id) ?? 0, credit));
      R = Math.max(R, (requirementWeight(r) / 5) * credit);
    }
    R = Math.max(R, policy.domainCredit * (c.domainRelevance ?? 0));
    if (c.preservedFactIds.some((f) => f.includes("#tech:"))) R = Math.max(R, policy.generalCredit);
    if (policy.professionalCredit > 0 && opts.entryKinds?.get(c.experienceId) === "employment" && c.intrinsicQuality.ratings.technicalDepth >= 3) R = Math.max(R, policy.professionalCredit);
    out.set(c.id, { c, Q, credits, R, U: Q * R * preservationFactor(c, policy) });
  }
  return out;
}

/** 1 when the candidate keeps every measured result of its sources; lower in proportion to the metrics it drops. */
export function preservationFactor(c: Pick<BulletCandidate, "preservedFactIds" | "omittedFactIds">, policy: Pick<ScoringPolicy, "preservation">): number {
  if (!policy.preservation) return 1;
  const kept = c.preservedFactIds.filter((f) => f.includes("#metric:")).length, lost = c.omittedFactIds.filter((f) => f.includes("#metric:")).length;
  return kept + lost ? 1 - policy.preservation * (lost / (kept + lost)) : 1;
}

export interface SelectionInput {
  candidateIds: readonly string[];
  /** Skill items shown in the skills section and technology lines of the active entries (discoverability only). */
  discoverableText: string;
  /** Entries that carry a "preferred" preference and appear. */
  preferredEntries?: number;
  /** Entries exempt from the fragment penalty (required/protected). */
  protectedEntries?: ReadonlySet<string>;
}

export interface Objective {
  F: number; C: number; Cdemonstrated: number; Cdiscoverable: number; A: number; B: number; P: number;
  sumU: number; coverageDefined: boolean;
  perRequirement: { id: string; weight: number; covered: number; by: string | null; discoverable: boolean; status: "satisfied" | "partial" | "gap" }[];
  penalties: { semantic: number; techRepeat: number; fragment: number; duplicateFact: number; preferredBonus: number };
}

export function objective(sel: SelectionInput, scored: ReadonlyMap<string, ScoredCandidate>, matrix: RequirementMatrix, policy: ScoringPolicy = DEFAULT_POLICY): Objective {
  const chosen = sel.candidateIds.map((id) => scored.get(id)).filter((x): x is ScoredCandidate => !!x);
  const reqs = matrix.requirements;
  const totalW = reqs.reduce((s, r) => s + requirementWeight(r), 0);
  const perRequirement: Objective["perRequirement"] = [];
  let cDem = 0, cDisc = 0, bNum = 0, bDen = 0;
  for (const r of reqs) {
    const w = requirementWeight(r);
    let best = 0, by: ScoredCandidate | null = null;
    for (const s of chosen) { const v = s.credits.get(r.id) ?? 0; if (v > best || (v === best && v > 0 && by && s.c.id < by.c.id)) { best = v; by = s; } }
    const disc = [...r.terms, ...r.acceptedAlternatives].some((t) => containsTerm(sel.discoverableText, t));
    cDem += w * best;
    cDisc += w * Math.max(best, disc ? 1 : 0);
    if (r.importance >= policy.corroborationMinImportance && by) {
      let second = 0;
      for (const s of chosen) if (s.c.experienceId !== by.c.experienceId) second = Math.max(second, s.credits.get(r.id) ?? 0);
      bNum += w * Math.min(1, second);
    }
    if (r.importance >= policy.corroborationMinImportance) bDen += w;
    const rel = by?.c.requirementMatches.find((m) => m.requirementId === r.id);
    const status = best > 0 && rel && rel.relationship !== "transferable" && rel.relationship !== "mention_only" && !rel.unmet?.length && proficiencyRank(rel.proficiency) >= proficiencyRank(r.expectedProficiency) ? "satisfied" : best > 0 ? "partial" : "gap";
    perRequirement.push({ id: r.id, weight: w, covered: Math.round(best * 1000) / 1000, by: by?.c.id ?? null, discoverable: disc, status });
  }
  const coverageDefined = totalW > 0;
  const Cdemonstrated = coverageDefined ? cDem / totalW : 0;
  const Cdiscoverable = coverageDefined ? cDisc / totalW : 0;
  const C = (1 - policy.discoverability) * Cdemonstrated + policy.discoverability * Cdiscoverable;
  const sumU = chosen.reduce((s, x) => s + x.U, 0);
  const sumU2 = chosen.reduce((s, x) => s + x.U * x.U, 0);
  const A = policy.aggregation === "linear" ? Math.min(1, sumU / policy.K) : policy.aggregation === "smooth" ? 1 - Math.exp(-sumU / policy.K) : 1 - Math.exp(-sumU2 / policy.K);
  const B = bDen > 0 ? bNum / bDen : 0;

  // Penalties
  const pen = { semantic: 0, techRepeat: 0, fragment: 0, duplicateFact: 0, preferredBonus: 0 };
  for (let i = 0; i < chosen.length; i++) for (let j = i + 1; j < chosen.length; j++) {
    const sim = Math.max(overlap(chosen[i].c.text, chosen[j].c.text), overlap(chosen[j].c.text, chosen[i].c.text));
    if (sim > policy.penalties.semanticThreshold) pen.semantic += policy.penalties.semantic * (sim - policy.penalties.semanticThreshold) / (1 - policy.penalties.semanticThreshold);
  }
  const techCount = new Map<string, number>();
  for (const s of chosen) for (const t of new Set(s.c.preservedFactIds.filter((f) => f.includes("#tech:")).map((f) => f.slice(f.indexOf("#tech:") + 6)))) techCount.set(t, (techCount.get(t) ?? 0) + 1);
  for (const n of techCount.values()) if (n > policy.penalties.techRepeatFree) pen.techRepeat += policy.penalties.techRepeat * (n - policy.penalties.techRepeatFree);
  const perEntry = new Map<string, number>();
  for (const s of chosen) perEntry.set(s.c.experienceId, (perEntry.get(s.c.experienceId) ?? 0) + 1);
  for (const [e, n] of perEntry) if (n === 1 && !sel.protectedEntries?.has(e)) pen.fragment += policy.penalties.fragment;
  const factOwners = new Map<string, number>();
  for (const s of chosen) for (const f of s.c.preservedFactIds) if (!f.endsWith("#core") && f.includes("#metric:")) factOwners.set(f, (factOwners.get(f) ?? 0) + 1);
  for (const n of factOwners.values()) if (n > 1) pen.duplicateFact += policy.penalties.duplicateFact * (n - 1);
  pen.preferredBonus = -(sel.preferredEntries ?? 0) * policy.preferredEntryBonus;
  const P = pen.semantic + pen.techRepeat + pen.fragment + pen.duplicateFact + pen.preferredBonus;
  const F = policy.weights.coverage * C + policy.weights.quality * A + policy.weights.corroboration * B - P;
  const r3 = (n: number) => Math.round(n * 1000) / 1000;
  return { F: r3(F), C: r3(C), Cdemonstrated: r3(Cdemonstrated), Cdiscoverable: r3(Cdiscoverable), A: r3(A), B: r3(B), P: r3(P), sumU: r3(sumU), coverageDefined, perRequirement, penalties: { semantic: r3(pen.semantic), techRepeat: r3(pen.techRepeat), fragment: r3(pen.fragment), duplicateFact: r3(pen.duplicateFact), preferredBonus: r3(pen.preferredBonus) } };
}

/** Marginal value of adding a candidate; ValueDensity = gain / extra space (explicit for zero or negative cost). */
export function marginal(base: SelectionInput, add: string, scored: ReadonlyMap<string, ScoredCandidate>, matrix: RequirementMatrix, policy: ScoringPolicy, extraSpace: number): { gain: number; density: number } {
  const f0 = objective(base, scored, matrix, policy).F;
  const f1 = objective({ ...base, candidateIds: [...base.candidateIds, add] }, scored, matrix, policy).F;
  const gain = f1 - f0;
  return { gain, density: extraSpace > 0 ? gain / extraSpace : gain > 0 ? Number.POSITIVE_INFINITY : gain };
}

// ---------------------------------------------------------------------------
// Skills (§6.3): JD importance 45%, evidence-backed proficiency 30%, discoverability 15%, supporting 10%
// ---------------------------------------------------------------------------

export interface RankedSkill { name: string; category: string; score: number; requirementIds: string[]; basis: "accomplishment" | "entry_technology" | "claimed"; /** Verified accomplishments in eligible entries that name the skill, plus 1 when the owner claims it (tie-break only; never part of the score). */ evidence?: number; /** Tie-break only: 1 when the skill's category belongs to the posting's role family. */ affinity?: number }

/** Tie-break only (never part of the score): skill categories that belong to a role family, lower-case. */
const ROLE_SKILL_CATEGORIES: Record<string, string[]> = {
  backend: ["backend", "databases", "languages", "devops", "cloud", "testing"], fullstack: ["backend", "frontend", "databases", "languages", "devops", "cloud"], frontend: ["frontend", "languages", "testing"],
  data: ["data", "databases", "languages", "ml"], ml: ["ml", "data", "languages", "databases"], devops: ["devops", "cloud", "languages", "backend"], embedded: ["embedded", "rtos", "languages", "signal processing"], qa: ["testing", "languages", "backend"],
};

const ALIASES = new Map(skillCatalog.flatMap((k) => k.aliases.map((a) => [normalizeSkill(a), k.aliases] as const)));
const aliasesOf = (name: string): readonly string[] => ALIASES.get(normalizeSkill(name)) ?? [name];

export function rankSkills(input: { evidence: Evidence; matrix: RequirementMatrix; candidates: readonly BulletCandidate[]; selectedText?: string; eligibleEntryIds: ReadonlySet<string> }): RankedSkill[] {
  const items = new Map<string, { name: string; category: string; basis: RankedSkill["basis"] }>();
  const add = (name: string, category: string, basis: RankedSkill["basis"]) => {
    const k = name.toLowerCase();
    const prev = items.get(k);
    const order = ["claimed", "entry_technology", "accomplishment"];
    if (!prev || order.indexOf(basis) > order.indexOf(prev.basis)) items.set(k, { name: prev?.name ?? name, category: prev?.category ?? category, basis });
  };
  for (const s of input.evidence.skills) if (CLAIMED_SKILL_STATES.includes(s.verification)) add(s.name, s.category || "technical", "claimed");
  for (const x of input.evidence.experiences) {
    if (!input.eligibleEntryIds.has(x.id)) continue;
    for (const t of x.technologies) {
      const demonstrated = x.accomplishments.some((a) => !a.archived && a.verification === "verified" && containsTerm(a.text, t));
      add(t, items.get(t.toLowerCase())?.category ?? "technical", demonstrated ? "accomplishment" : "entry_technology");
    }
  }
  const wantedCategories = ROLE_SKILL_CATEGORIES[input.matrix.roleFamily] ?? [];
  const claimedNames = new Set(input.evidence.skills.filter((k) => CLAIMED_SKILL_STATES.includes(k.verification)).map((k) => k.name.toLowerCase()));
  const out: RankedSkill[] = [];
  for (const it of items.values()) {
    // Every catalog name of the skill ("Amazon Web Services" = "AWS"), so a posting's spelling still credits a claimed skill.
    const names = aliasesOf(it.name);
    const reqs = input.matrix.requirements.filter((r) => [...r.terms, ...r.acceptedAlternatives].some((t) => names.some((n) => t.toLowerCase() === n.toLowerCase() || containsTerm(t, n) || containsTerm(n, t))));
    const jd = reqs.length ? Math.max(...reqs.map((r) => requirementWeight(r) / 5)) : 0;
    const prof = it.basis === "accomplishment" ? 1 : it.basis === "entry_technology" ? 0.5 : 0.25;
    // Already on the page (a bullet or technology line): discounted, unless an essential requirement names it and the record
    // supports it. A required technology stays in the searchable skills list even when a bullet also states it.
    const essential = it.basis !== "claimed" && reqs.some((r) => r.category === "essential");
    const disc = input.selectedText && !essential && containsTerm(input.selectedText, it.name) ? 0.3 : 1;
    const support = input.candidates.some((c) => containsTerm(c.text, it.name)) ? 1 : 0;
    // Tie-break evidence: how much of the owner's verified record names the skill, so equal scores are not ordered alphabetically.
    const evidence = input.evidence.experiences.filter((x) => input.eligibleEntryIds.has(x.id)).reduce((n, x) => n + x.accomplishments.filter((q) => !q.archived && q.verification === "verified" && containsTerm(q.text, it.name)).length, 0) + (it.basis === "claimed" || claimedNames.has(it.name.toLowerCase()) ? 1 : 0);
    out.push({ ...it, score: Math.round((0.45 * jd + 0.3 * prof + 0.15 * disc + 0.1 * support) * 1000) / 1000, requirementIds: reqs.map((r) => r.id), evidence, affinity: wantedCategories.includes(it.category.toLowerCase()) ? 1 : 0 });
  }
  return out.sort((a, b) => b.score - a.score || (b.affinity ?? 0) - (a.affinity ?? 0) || (b.evidence ?? 0) - (a.evidence ?? 0) || a.name.localeCompare(b.name));
}

/**
 * Value of a skills section for option ranking (v3): Σ rank score of shown skills that the posting names or whose category
 * belongs to the role family (others add nothing). 0 when policy.skillValue is 0 (v2).
 */
export function skillsSectionValue(groups: readonly { items: readonly string[] }[], ranked: readonly RankedSkill[], policy: Pick<ScoringPolicy, "skillValue">): number {
  if (!policy.skillValue) return 0;
  const by = new Map(ranked.map((s) => [s.name, s]));
  let v = 0;
  for (const g of groups) for (const n of g.items) { const s = by.get(n); if (s && (s.requirementIds.length || s.affinity)) v += s.score; }
  return policy.skillValue * v;
}

/** Keep the first of options that are identical in CONTENT (selected ids, every skill group's items, awards), never merely in group count. */
export function distinctOptions<T>(options: readonly T[], key: (o: T) => { ids: readonly string[]; skills: readonly { group: string; items: readonly string[] }[]; awards: number }): T[] {
  const seen = new Set<string>();
  return options.filter((o) => {
    const k = key(o);
    const s = JSON.stringify([k.ids, k.skills.map((g) => [g.group, g.items]), k.awards]);
    if (seen.has(s)) return false;
    seen.add(s); return true;
  });
}
