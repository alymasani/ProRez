/**
 * Résumé quality gate (resume-quality-v2): an ATS quality-control layer on top of the frozen Resume Studio pipeline.
 *
 * It never changes the writer, its prompts, the model configuration, the template or the scoring rubric. It reads the
 * review the pipeline already produced and keeps three measures apart (docs/m22/ATS_SCORING_AUDIT.md §1):
 *
 *   - ATS (deterministic, ats-compat-v1): parsing, structure and posting terminology. The 75 / 80 thresholds apply here.
 *   - Qualification match (qualification-v3) against the FULL posting: reported as is, never gated by an absolute number.
 *   - Evidence utilization = page ÷ record qualification coverage: gated at 90 %, and every mandatory unit the record
 *     supports must be on the page (or reported as an unavoidable omission).
 *
 * v1 gated the qualification match under the ATS name; v2 is the corrected gate. It:
 *
 *   1. assesses the review against configurable thresholds (ATS 75 / 80, HM 70 / 80, utilization 90 %, no omitted
 *      supported mandatory unit), separating composition gaps (the record supports it, the page does not show it) from
 *      candidate gaps (no evidence anywhere in the record);
 *   2. when the score is below target and the record holds stronger evidence, plans surgical corrections
 *      deterministically (0 model calls), in the owner's priority order:
 *        1. verified rewrites the review already proposed (already paid for), and verified skills,
 *        2. overlooked verified accomplishments added to the experiences shown,
 *        3. a project added or swapped so the projects cover remaining requirements (same project format),
 *        4. less relevant bullets removed to make room (never a measured result, never below the bullet minimum);
 *   3. accepts a candidate only through an independent gate: a fresh hiring-manager review of the candidate (one call per
 *      pass, at most two passes), a meaningful measured ATS gain, no HM regression beyond review noise, no new fact-guard
 *      block, no format/page regression and no strong accomplishment removed. Otherwise the original is kept.
 *
 * Every text it adds is the owner's verified master text (or a rewrite the reviewer proposed and the fact guard passed):
 * no padding, no keyword lists, no unsupported claims.
 */
import { contentHash, type Bullet, type ResumeContent, type ResumeEntry } from "../studio/content";
import { estimatePages } from "../studio/fit";
import type { Layout } from "../studio/format";
import { entryFromExperience, sectionOfExperience, type Evidence } from "../studio/master";
import { blocking, guardResume } from "../studio/facts";
import { contextualAtsV2, type AtsContext, type ContextualQualificationV2, type ContextualReportV2, type QualificationMatch } from "./ats-context";
import { atsCompatibility, type AtsInput } from "./ats-engine";
import { ATS_GOAL } from "./config";
import { BULLET_POLICY, guardedCandidates, masterCandidates, structureViolations } from "./bullet-structure";
import { evidenceUtilization, qualificationCoverage, type CoverageUnit } from "./coverage";
import { applyRecommendations } from "./operations";
import type { Recommendation } from "./review";

export const QUALITY_GATE_VERSION = "resume-quality-v2";

// ---------------------------------------------------------------------------
// Configuration
// ---------------------------------------------------------------------------

export type QualityGateMode = "off" | "report" | "optimize";
export interface QualityThresholds {
  atsMin: number; atsTarget: number; hmMin: number; hmTarget: number;
  /** Document ÷ record coverage the page should reach (0–1). */
  utilizationTarget: number;
  /** Smallest measured ATS gain (points) that counts as meaningful. */
  minGain: number;
  /** HM points a candidate may lose and still pass (review noise, REVIEW_NOISE.hiringPoints). */
  hmTolerance: number;
  /** Deterministic ATS points a candidate may lose and still pass. */
  atsTolerance: number;
  /** Corrective passes (each ≤ 1 hiring-manager call); capped at 2. */
  maxPasses: number;
}
export const DEFAULT_THRESHOLDS: QualityThresholds = { atsMin: ATS_GOAL.min, atsTarget: ATS_GOAL.target, hmMin: 70, hmTarget: 80, utilizationTarget: 0.9, minGain: 3, hmTolerance: 4, atsTolerance: 2, maxPasses: 2 };

type Env = Readonly<Record<string, string | undefined>>;
const num = (env: Env, key: string, fallback: number, lo: number, hi: number) => {
  const raw = env[key];
  if (raw === undefined || raw.trim() === "") return fallback;
  const n = Number(raw);
  if (!Number.isFinite(n) || n < lo || n > hi) throw new Error(`${key} must be a number between ${lo} and ${hi}.`);
  return n;
};

/** PROREZ_RESUME_QUALITY_GATE: off (default) · report (assess only, 0 extra calls) · optimize (≤ 2 extra HM calls). */
export function qualityGateFromEnv(env: Env = typeof process === "undefined" ? {} : process.env): { mode: QualityGateMode; thresholds: QualityThresholds } {
  const raw = (env.PROREZ_RESUME_QUALITY_GATE ?? "").trim().toLowerCase();
  const mode: QualityGateMode = raw === "" || raw === "off" || raw === "0" ? "off" : raw === "report" ? "report" : raw === "optimize" || raw === "on" ? "optimize" : (() => { throw new Error("PROREZ_RESUME_QUALITY_GATE must be off, report or optimize."); })();
  const t: QualityThresholds = {
    atsMin: num(env, "PROREZ_RESUME_ATS_MIN", DEFAULT_THRESHOLDS.atsMin, 0, 100),
    atsTarget: num(env, "PROREZ_RESUME_ATS_TARGET", DEFAULT_THRESHOLDS.atsTarget, 0, 100),
    hmMin: num(env, "PROREZ_RESUME_HM_MIN", DEFAULT_THRESHOLDS.hmMin, 0, 100),
    hmTarget: num(env, "PROREZ_RESUME_HM_TARGET", DEFAULT_THRESHOLDS.hmTarget, 0, 100),
    utilizationTarget: num(env, "PROREZ_RESUME_UTILIZATION_TARGET", DEFAULT_THRESHOLDS.utilizationTarget, 0, 1),
    minGain: num(env, "PROREZ_RESUME_OPT_MIN_GAIN", DEFAULT_THRESHOLDS.minGain, 1, 30),
    hmTolerance: num(env, "PROREZ_RESUME_HM_TOLERANCE", DEFAULT_THRESHOLDS.hmTolerance, 0, 20),
    atsTolerance: num(env, "PROREZ_RESUME_ATS_TOLERANCE", DEFAULT_THRESHOLDS.atsTolerance, 0, 20),
    maxPasses: num(env, "PROREZ_RESUME_OPT_MAX_PASSES", DEFAULT_THRESHOLDS.maxPasses, 0, 2),
  };
  if (t.atsMin > t.atsTarget) throw new Error("PROREZ_RESUME_ATS_MIN cannot exceed PROREZ_RESUME_ATS_TARGET.");
  if (t.hmMin > t.hmTarget) throw new Error("PROREZ_RESUME_HM_MIN cannot exceed PROREZ_RESUME_HM_TARGET.");
  return { mode, thresholds: t };
}

// ---------------------------------------------------------------------------
// Assessment
// ---------------------------------------------------------------------------

/**
 * The owner's requested weighting framework, shown as a DIAGNOSTIC next to the actual score. The gate decides on the
 * existing qualification-v3 score (mandatory 3 · preferred technologies 2 · other preferred 1); this view regroups the same
 * units so the two can be compared and calibrated. It never replaces the actual score.
 */
export const FRAMEWORK_WEIGHTS = { requiredTechnical: 35, responsibilities: 30, requiredQualifications: 15, preferred: 15, terminology: 5 } as const;
export type FrameworkBucket = keyof typeof FRAMEWORK_WEIGHTS;
export const FRAMEWORK_LABELS: Record<FrameworkBucket, string> = {
  requiredTechnical: "Required technical skills", responsibilities: "Primary responsibilities", requiredQualifications: "Required qualifications",
  preferred: "Preferred qualifications", terminology: "Terminology and ATS readability",
};

export type QualityStatus = "target_achieved" | "minimum_achieved" | "improvement_required" | "evidence_limited" | "mandatory_unconfirmed" | "mandatory_missing";
export const QUALITY_STATUS_LABEL: Record<QualityStatus, string> = {
  target_achieved: "Target achieved", minimum_achieved: "Minimum achieved", improvement_required: "Improvement required",
  evidence_limited: "Evidence limited", mandatory_unconfirmed: "Mandatory requirement not confirmed", mandatory_missing: "Mandatory qualification missing",
};

export interface GapItem { requirementId: string; requirement: string; unit: string; category: string; weight: number }
export interface QualityAssessment {
  /** Deterministic ATS (ats-compat-v1) of this version: the score the ATS thresholds apply to. */
  ats: number | null;
  hm: number | null;
  /** Qualification match against the FULL posting (qualification-v3): reported, never gated by an absolute number. */
  qualification: number | null;
  /** Qualification match of a virtual page holding every eligible record unit: the ceiling, not a one-page promise. */
  recordCeiling: number | null;
  /** Best one-page qualification match the deterministic planner found (≥ qualification); null until planned. */
  estimatedAchievable: number | null;
  /** Document ÷ record coverage (0–1): utilization of the evidence that exists. Candidate gaps are not penalized. */
  utilization: number | null;
  utilizationMet: boolean | null;
  /** Mandatory units the record supports more strongly than the page shows them (must be prioritised). */
  omittedMandatory: GapItem[];
  /** Supported units the page does not show at all (after optimization: the unavoidable omissions, reported). */
  omissions: GapItem[];
  /** The record ceiling is below the ATS minimum: the posting cannot be matched honestly with the current record. */
  evidenceLimited: boolean;
  compositionGaps: GapItem[];
  candidateGaps: GapItem[];
  /** Related evidence was matched but code could not confirm it: insufficient information, not a gap (absent on older reports). */
  needsChecking?: GapItem[];
  /**
   * Mandatory requirements that are not established. Only `confirmed_unmet` is missing; `no_record_evidence` (nothing in the
   * record) and `needs_check` (evidence matched, not confirmed) are insufficient information.
   */
  mandatoryMissing: { requirementId: string; text: string; reason: "no_record_evidence" | "needs_check" | "confirmed_unmet" }[];
  framework: { score: number | null; buckets: Record<FrameworkBucket, number | null> };
  status: QualityStatus;
}

export interface ReviewView {
  qualification: QualificationMatch;
  requirements: readonly ContextualQualificationV2[];
  hm: number | null;
  /** Deterministic ATS of the reviewed file (or of the structured content when an older review lacks it). */
  ats: number | null;
}

type ReviewLike = { qualification?: QualificationMatch; ats: unknown; hiring: { score: number | null }; deterministicAts?: { score: number | null } };

/** Deterministic ATS of a structured version (no file): the fallback for reviews stored before deterministicAts existed. */
export function structuredAts(content: ResumeContent, evidence: Evidence, job: AtsInput["job"]): number | null {
  return atsCompatibility({ content, documentHash: contentHash(content), job, evidence, file: null }).score;
}

/** The parts of a stored v3 review the gate reads (the review itself is never modified). */
export function reviewView(result: ReviewLike, fallbackAts?: () => number | null): ReviewView | null {
  if (!result.qualification || result.qualification.status !== "assessed") return null;
  const reqs = ((result.ats as Partial<ContextualReportV2>).contextual?.requirements ?? []) as ContextualQualificationV2[];
  const stored = result.deterministicAts?.score;
  return { qualification: result.qualification, requirements: reqs, hm: typeof result.hiring?.score === "number" ? result.hiring.score : null, ats: typeof stored === "number" ? stored : fallbackAts?.() ?? null };
}

const MANDATORY = "mandatory_qualification";
const counted = (units: readonly CoverageUnit[]) => units.filter((u) => !u.duplicateOf && u.weight > 0);
/** Mandatory units whose record credit exceeds the page credit (the record supports more than the page shows). */
export function omittedMandatoryUnits(units: readonly CoverageUnit[]): CoverageUnit[] {
  return counted(units).filter((u) => u.category === MANDATORY && u.recordCredit > u.documentCredit);
}

const TECH_KINDS = new Set(["technology", "domain"]);
function bucketOf(category: string, kind: string | undefined): FrameworkBucket | null {
  if (category === "mandatory_qualification") return kind && TECH_KINDS.has(kind) ? "requiredTechnical" : "requiredQualifications";
  if (category === "core_responsibility") return "responsibilities";
  if (category === "preferred_qualification" || category === "professional_behaviour") return "preferred";
  return null;
}

const gap = (u: CoverageUnit): GapItem => ({ requirementId: u.requirementId, requirement: u.requirement, unit: u.unit, category: u.category, weight: u.weight });

export function assessQuality(view: ReviewView, t: QualityThresholds, opts: { estimatedAchievable?: number | null; improvable?: boolean } = {}): QualityAssessment {
  const q = view.qualification;
  const ats = view.ats;
  const coverage = q.coverage ?? null;
  const util = coverage ? evidenceUtilization(coverage) : null;
  const units = counted(coverage?.units ?? []);
  const kindById = new Map(view.requirements.map((r) => [r.id, r.kind]));

  // Framework diagnostic: same units and credits, regrouped; terminology = keyword discoverability.
  const acc: Record<FrameworkBucket, { w: number; c: number }> = { requiredTechnical: { w: 0, c: 0 }, responsibilities: { w: 0, c: 0 }, requiredQualifications: { w: 0, c: 0 }, preferred: { w: 0, c: 0 }, terminology: { w: 0, c: 0 } };
  const rows = (q.decomposition ?? []).filter((r) => !r.duplicateOf && r.weight > 0);
  for (const r of rows) {
    const b = bucketOf(r.category, kindById.get(r.requirementId));
    if (b) { acc[b].w += r.weight; acc[b].c += r.weight * r.credit; }
  }
  const buckets = Object.fromEntries((Object.keys(FRAMEWORK_WEIGHTS) as FrameworkBucket[]).map((b) => [b, b === "terminology" ? (q.discoverability?.score ?? null) : acc[b].w ? Math.round((100 * acc[b].c) / acc[b].w) : null])) as Record<FrameworkBucket, number | null>;
  const live = (Object.keys(FRAMEWORK_WEIGHTS) as FrameworkBucket[]).filter((b) => buckets[b] !== null);
  const wsum = live.reduce((s, b) => s + FRAMEWORK_WEIGHTS[b], 0);
  const frameworkScore = wsum ? Math.round(live.reduce((s, b) => s + FRAMEWORK_WEIGHTS[b] * buckets[b]!, 0) / wsum) : null;

  const mandatoryMissing: QualityAssessment["mandatoryMissing"] = [];
  for (const r of view.requirements) {
    if (r.category === "eligibility" && r.confirmedUnmet) mandatoryMissing.push({ requirementId: r.id, text: r.text, reason: "confirmed_unmet" });
  }
  const mandatoryReqIds = new Set(view.requirements.filter((r) => r.category === "mandatory_qualification").map((r) => r.id));
  for (const id of mandatoryReqIds) {
    const us = units.filter((u) => u.requirementId === id && !u.constraint);
    if (us.length && us.every((u) => u.recordCredit <= 0)) mandatoryMissing.push({ requirementId: id, text: us[0].requirement, reason: us.some((u) => u.needsCheck) ? "needs_check" : "no_record_evidence" });
  }

  const utilization = util?.utilizationRatio ?? null;
  const hm = view.hm;
  const estimatedAchievable = opts.estimatedAchievable ?? null;
  const hmOk = (min: number) => hm === null || hm >= min;
  const atsOk = (min: number) => ats !== null && ats >= min;
  // No record coverage measured (nothing in the record for this posting): utilization is not applicable, not failed.
  const utilizationMet = utilization === null ? null : utilization >= t.utilizationTarget;
  const omittedMandatory = omittedMandatoryUnits(units).map(gap).sort((a, b) => b.weight - a.weight);
  const evidenceOk = utilizationMet !== false && omittedMandatory.length === 0;
  let status: QualityStatus;
  if (mandatoryMissing.some((m) => m.reason === "confirmed_unmet")) status = "mandatory_missing";
  else if (mandatoryMissing.length) status = "mandatory_unconfirmed";
  else if (atsOk(t.atsTarget) && hmOk(t.hmTarget) && evidenceOk) status = "target_achieved";
  else if (atsOk(t.atsMin) && hmOk(t.hmMin) && evidenceOk) status = "minimum_achieved";
  // Below a gated threshold and no honest move left (the planner found nothing, or the page cannot hold more).
  else if (opts.improvable === false && (!evidenceOk || !atsOk(t.atsMin))) status = "evidence_limited";
  else status = "improvement_required";

  return {
    ats, hm, qualification: q.score, recordCeiling: coverage?.record ?? null, estimatedAchievable, utilization, utilizationMet,
    omittedMandatory,
    omissions: (util?.omittedSupportedUnits ?? []).map(gap).sort((a, b) => Number(b.category === MANDATORY) - Number(a.category === MANDATORY) || b.weight - a.weight),
    evidenceLimited: coverage?.record !== null && coverage?.record !== undefined && coverage.record < t.atsMin,
    compositionGaps: units.filter((u) => u.class === "document_gap").map(gap).sort((a, b) => b.weight - a.weight),
    candidateGaps: units.filter((u) => u.class === "unknown" && !u.needsCheck).map(gap).sort((a, b) => b.weight - a.weight),
    needsChecking: units.filter((u) => u.needsCheck).map(gap).sort((a, b) => b.weight - a.weight),
    mandatoryMissing,
    framework: { score: frameworkScore, buckets },
    status,
  };
}

// ---------------------------------------------------------------------------
// Deterministic correction planning (0 model calls)
// ---------------------------------------------------------------------------

export type ChangeKind = "rewrite" | "add_bullet" | "include_project" | "swap_project" | "remove_bullet";
export interface PlannedChange { priority: 1 | 2 | 3 | 4; kind: ChangeKind; label: string; gain: number; sources: string[] }
export interface CorrectionPlan {
  content: ResumeContent;
  changes: PlannedChange[];
  /** Structured-content qualification match (no file): comparable with each other, not with the measured review score. */
  predicted: { before: number; after: number };
  /** Record-supported mandatory units the page under-shows, before and after the plan. */
  omittedMandatory: { before: number; after: number };
  pagesEstimate: number;
}
/** A plan is worth an independent review when it gains meaningfully or shows a supported mandatory unit it did not. */
export const planHelps = (p: CorrectionPlan | null, t: Pick<QualityThresholds, "minGain">): boolean =>
  !!p && (p.predicted.after - p.predicted.before >= t.minGain || p.omittedMandatory.after < p.omittedMandatory.before);

export interface PlanInput {
  content: ResumeContent;
  evidence: Evidence;
  job: AtsInput["job"];
  context: AtsContext;
  layout: Layout;
  /** The review's recommendations (priority 1 uses its verified, auto-applicable rewrites). */
  recommendations: readonly Recommendation[];
  thresholds: QualityThresholds;
  /** Stop once the predicted score reaches this (default: the target). */
  stopAt?: number;
  /** Upper bound on changes in one pass (default 5). */
  maxChanges?: number;
}

const METRIC = /\d/;
const strongSources = (evidence: Evidence) => new Set(evidence.experiences.flatMap((x) => x.accomplishments.filter((a) => METRIC.test(a.text)).map((a) => a.id)));

/** Structured-content qualification score with a cached interpretation (deterministic, no call). */
export function predictedScore(content: ResumeContent, input: Pick<PlanInput, "evidence" | "job" | "context">): number {
  return predictedDetail(content, input, new Map()).score;
}

const unitKey = (requirementId: string, unit: string) => `${requirementId}\u0000${unit}`;
/** Record credit of every mandatory unit (the record side never depends on the page). */
function mandatoryRecordCredits(input: Pick<PlanInput, "content" | "evidence" | "job" | "context">): { credits: Map<string, number>; record: number } {
  const { coverage } = qualificationCoverage({ content: input.content, documentHash: contentHash(input.content), job: input.job, evidence: input.evidence, file: null }, input.context);
  return { credits: new Map(counted(coverage?.units ?? []).filter((u) => u.category === MANDATORY).map((u) => [unitKey(u.requirementId, u.unit), u.recordCredit])), record: coverage?.record ?? 0 };
}
/** Qualification score and the count of record-supported mandatory units the page under-shows. */
function predictedDetail(content: ResumeContent, input: Pick<PlanInput, "evidence" | "job" | "context">, mandatory: ReadonlyMap<string, number>): { score: number; omitted: number } {
  const r = contextualAtsV2({ content, documentHash: contentHash(content), job: input.job, evidence: input.evidence, file: null }, input.context);
  if (r.qualification.status !== "assessed") return { score: 0, omitted: mandatory.size };
  const doc = new Map((r.qualification.decomposition ?? []).filter((d) => !d.duplicateOf).map((d) => [unitKey(d.requirementId, d.unit), d.credit]));
  let omitted = 0;
  for (const [k, rec] of mandatory) if (rec > (doc.get(k) ?? 0)) omitted++;
  return { score: r.qualification.score ?? 0, omitted };
}
/** Supported mandatory units dominate the objective: showing one is worth more than any non-mandatory gain. */
const MANDATORY_PRIORITY = 25;
const objective = (d: { score: number; omitted: number }) => d.score - MANDATORY_PRIORITY * d.omitted;

type Move = { priority: PlannedChange["priority"]; kind: ChangeKind; label: string; sources: string[]; relevance: number; apply: (c: ResumeContent) => ResumeContent | null };

const projectMode = (c: ResumeContent): "inline" | "detailed" | "none" => {
  const p = c.entries.filter((e) => e.section === "projects").map((e) => e.bullets.length);
  return !p.length ? "none" : p.every((n) => n === 1) ? "inline" : "detailed";
};
const projectBulletCount = (c: ResumeContent): number => {
  const p = c.entries.filter((e) => e.section === "projects").map((e) => e.bullets.length).sort((a, b) => a - b);
  return p.length ? Math.max(1, Math.min(BULLET_POLICY.detailedProject.max, p[Math.floor(p.length / 2)])) : 2;
};

const escape = (t: string) => t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/**
 * A cheap relevance pre-filter (never a score): how many of the posting's terms a text names, weighting the terms of
 * requirements the page does not yet demonstrate. Only ranks which candidates are scored; the real scorer decides.
 */
function relevanceOf(context: AtsContext, demonstrated: ReadonlySet<string>) {
  const pats = context.requirements.flatMap((r) => [...r.terms, ...r.alternatives.flat()].filter((t) => t.trim().length > 1).map((t) => ({ re: new RegExp(`(^|[^\\p{L}\\p{N}])${escape(t.toLowerCase())}($|[^\\p{L}\\p{N}])`, "u"), w: demonstrated.has(r.id) ? 1 : 3 })));
  return (text: string) => { const t = text.toLowerCase(); return pats.reduce((s, p) => s + (p.re.test(t) ? p.w : 0), 0); };
}

/** Candidate moves of one tier, ranked by the pre-filter and capped (the scorer is the expensive part). */
function tierMoves(tier: 1 | 2 | 3, c: ResumeContent, input: PlanInput, rel: (t: string) => number): Move[] {
  const moves: Move[] = [];
  if (tier === 1) {
    // Rewrites and skills the review already proposed, auto-applicable (fact guard passed, no confirmation needed).
    for (const r of input.recommendations) {
      if (!r.autoApplicable || !r.operations.length) continue;
      if (!r.operations.every((o) => o.op === "replace_bullet" || o.op === "update_skills")) continue;
      moves.push({ priority: 1, kind: "rewrite", label: r.title, sources: r.evidence.map((e) => e.id), relevance: 1, apply: (x) => { const a = applyRecommendations(x, input.recommendations, [r.id], { strict: true }); return a.ok ? a.content : null; } });
    }
    return moves.slice(0, 6);
  }
  if (tier === 2) {
    // Overlooked verified accomplishments of the experiences shown (master text, fact-guarded, ≤ 4 bullets).
    const shownExp = new Map(c.entries.filter((e) => e.section === "experience" && !e.locked).map((e) => [e.experienceId, e]));
    for (const cand of guardedCandidates(c, masterCandidates(c, input.evidence), input.evidence)) {
      const e = shownExp.get(cand.entryId);
      if (!e || e.bullets.length >= BULLET_POLICY.experience.max || cand.text.length > BULLET_POLICY.maxCandidateChars) continue;
      const relevance = rel(cand.text);
      if (relevance <= 0) continue;
      moves.push({
        priority: 2, kind: "add_bullet", label: `Add to ${e.title}: “${cand.text.slice(0, 90)}${cand.text.length > 90 ? "…" : ""}”`, sources: cand.sources, relevance,
        apply: (x) => ({ ...x, entries: x.entries.map((y) => (y.experienceId === e.experienceId && y.bullets.length < BULLET_POLICY.experience.max ? { ...y, bullets: [...y.bullets, { id: `qg-${cand.sources[0] ?? y.bullets.length}`, text: cand.text, sourceIds: cand.sources, origin: "master" as const }] } : y)) }),
      });
    }
    return moves.sort((a, b) => b.relevance - a.relevance).slice(0, 8);
  }
  // 3. Projects not shown: include one, or swap it for the least relevant shown project; same bullet count as the section.
  const shownIds = new Set(c.entries.map((e) => e.experienceId));
  const n = projectBulletCount(c);
  const strong = strongSources(input.evidence);
  const entryText = (e: ResumeEntry) => [e.title, e.technologies, ...e.bullets.map((b) => b.text)].join(" ");
  const swappable = c.entries.filter((e) => e.section === "projects" && !e.locked && !e.bullets.some((b) => b.sourceIds.some((s) => strong.has(s)))) // never trade away a measured result
    .sort((a, b) => rel(entryText(a)) - rel(entryText(b)));
  const weakest = swappable[0] ?? null;
  const lastProject = [...c.entries].reverse().find((e) => e.section === "projects");
  for (const x of input.evidence.experiences) {
    if (shownIds.has(x.id) || x.source === "project_builder" || sectionOfExperience(x) !== "projects") continue;
    const accs = x.accomplishments.filter((a) => !a.archived && a.verification === "verified" && a.text.length <= BULLET_POLICY.maxCandidateChars);
    if (accs.length < n) continue;
    const ranked = [...accs].sort((p, q) => rel(q.text) - rel(p.text)).slice(0, n);
    const entry = entryFromExperience(x, ranked);
    if (!entry) continue;
    const relevance = rel(entryText(entry));
    if (relevance <= 0) continue;
    if (guardResume({ ...c, entries: [entry] }, input.evidence).some((i) => i.severity === "blocking")) continue;
    moves.push({ priority: 3, kind: "include_project", label: `Add project ${x.title}`, sources: ranked.map((a) => a.id), relevance, apply: (y) => {
      const at = lastProject ? y.entries.findIndex((z) => z.experienceId === lastProject.experienceId) : -1;
      const entries = [...y.entries]; entries.splice(at >= 0 ? at + 1 : entries.length, 0, entry); return { ...y, entries };
    } });
    if (weakest && relevance > rel(entryText(weakest))) {
      moves.push({ priority: 3, kind: "swap_project", label: `Replace project ${weakest.title} with ${x.title}`, sources: ranked.map((a) => a.id), relevance, apply: (y) => {
        const at = y.entries.findIndex((z) => z.experienceId === weakest.experienceId); if (at < 0) return null;
        const entries = [...y.entries]; entries.splice(at, 1, entry); return { ...y, entries };
      } });
    }
  }
  return moves.sort((a, b) => b.relevance - a.relevance).slice(0, 6);
}

const sourcesOf = (c: ResumeContent) => new Set(c.entries.flatMap((e) => e.bullets.flatMap((b) => b.sourceIds)));
const tick = () => new Promise<void>((resolve) => setImmediate(resolve));

/**
 * Greedy, tiered planning: in each step the best move of the highest-priority tier that gains at least 1 point is taken
 * (a lower tier is scored only when no higher-tier move helps). When a move overflows the page, the bullets whose removal
 * costs the least predicted score make room (priority 4; never a measured result, never below the bullet minimum). Every
 * step keeps the fact guard, the structure policy, the page target and every measured result. Bounded by a time budget
 * and yields between scorings so a worker is never blocked. Returns null when no honest gain exists.
 */
export async function planCorrections(input: PlanInput & { budgetMs?: number; now?: () => number }): Promise<CorrectionPlan | null> {
  const now = input.now ?? (() => performance.now());
  const deadline = now() + (input.budgetMs ?? 15_000);
  const { credits: mandatory, record: recordCeiling } = mandatoryRecordCredits(input);
  const memo = new Map<string, { score: number; omitted: number }>();
  const detail = async (x: ResumeContent) => { const k = contentHash(x); let v = memo.get(k); if (v === undefined) { await tick(); v = predictedDetail(x, input, mandatory); memo.set(k, v); } return v; };
  const score = async (x: ResumeContent) => objective(await detail(x));
  // Deterministic ATS must not regress materially while the page gains qualification coverage.
  const atsOf = (x: ResumeContent) => structuredAts(x, input.evidence, input.job) ?? 0;
  const atsFloor = atsOf(input.content) - input.thresholds.atsTolerance;
  // Default stop: utilization target met and no record-supported mandatory unit under-shown.
  const done = async (x: ResumeContent) => { const d = await detail(x); return input.stopAt !== undefined ? d.score >= input.stopAt : d.omitted === 0 && d.score >= input.thresholds.utilizationTarget * recordCeiling; };
  const strong = strongSources(input.evidence);
  const beforeDetail = await detail(input.content);
  const knownBlocking = new Set(guardResume(input.content, input.evidence).map((i) => i.id));
  const baseViolations = structureViolations(input.content).length;
  const protect = new Set(input.content.entries.flatMap((e) => e.bullets.filter((b) => b.sourceIds.some((s) => strong.has(s))).map((b) => b.id)));
  let cur = input.content;
  const changes: PlannedChange[] = [];
  const maxChanges = input.maxChanges ?? 5;
  while (changes.length < maxChanges && !(await done(cur)) && now() < deadline) {
    const base = await score(cur);
    const rep = contextualAtsV2({ content: cur, documentHash: contentHash(cur), job: input.job, evidence: input.evidence, file: null }, input.context);
    const demonstrated = new Set(((rep as Partial<ContextualReportV2>).contextual?.requirements as ContextualQualificationV2[] | undefined ?? []).filter((r) => r.assessment === "demonstrated").map((r) => r.id));
    const rel = relevanceOf(input.context, demonstrated);
    // Removal costs on the current page, computed once per step and only when a move overflows (lazy).
    let removalOrder: Bullet[] | null = null;
    const removals = async (): Promise<Bullet[]> => {
      if (removalOrder) return removalOrder;
      const cands: { b: Bullet; entryId: string }[] = [];
      for (const e of cur.entries) {
        if (e.locked || e.section === "education") continue;
        const min = e.section === "experience" ? BULLET_POLICY.experience.min : projectMode(cur) === "inline" ? 1 : BULLET_POLICY.detailedProject.min;
        if (e.bullets.length <= min) continue;
        for (const b of e.bullets) if (!b.locked && !protect.has(b.id) && !b.sourceIds.some((s) => strong.has(s))) cands.push({ b, entryId: e.experienceId });
      }
      const shortlist = cands.sort((p, q) => rel(p.b.text) - rel(q.b.text)).slice(0, 8);
      const costed: { b: Bullet; loss: number }[] = [];
      for (const { b, entryId } of shortlist) costed.push({ b, loss: base - (await score({ ...cur, entries: cur.entries.map((y) => (y.experienceId === entryId ? { ...y, bullets: y.bullets.filter((z) => z.id !== b.id) } : y)) })) });
      removalOrder = costed.sort((p, q) => p.loss - q.loss).map((x) => x.b);
      return removalOrder;
    };
    const fit = async (next: ResumeContent): Promise<{ content: ResumeContent; removed: Bullet[] } | null> => {
      if (estimatePages(next, input.layout) <= cur.pageLimit) return { content: next, removed: [] };
      let c = next; const removed: Bullet[] = [];
      for (const b of await removals()) {
        if (estimatePages(c, input.layout) <= cur.pageLimit || removed.length >= 3) break;
        const owner = c.entries.find((e) => e.bullets.some((z) => z.id === b.id));
        if (!owner) continue;
        const min = owner.section === "experience" ? BULLET_POLICY.experience.min : projectMode(c) === "inline" ? 1 : BULLET_POLICY.detailedProject.min;
        if (owner.bullets.length <= min) continue;
        c = { ...c, entries: c.entries.map((y) => (y === owner ? { ...y, bullets: y.bullets.filter((z) => z.id !== b.id) } : y)) };
        removed.push(b);
      }
      return estimatePages(c, input.layout) <= cur.pageLimit ? { content: c, removed } : null;
    };
    let pick: { content: ResumeContent; gain: number; move: Move; removed: Bullet[] } | null = null;
    for (const tier of [1, 2, 3] as const) {
      for (const m of tierMoves(tier, cur, input, rel)) {
        if (now() >= deadline) break;
        const applied = m.apply(cur);
        if (!applied) continue;
        const fitted = await fit(applied);
        if (!fitted) continue;
        const next = fitted.content;
        if (structureViolations(next).length > baseViolations) continue;
        if (blocking(guardResume(next, input.evidence)).some((i) => !knownBlocking.has(i.id))) continue;
        if ([...sourcesOf(cur)].some((s) => strong.has(s) && !sourcesOf(next).has(s))) continue;
        if (atsOf(next) < atsFloor) continue;
        const gain = (await score(next)) - base;
        if (gain >= 1 && (!pick || gain > pick.gain)) pick = { content: next, gain, move: m, removed: fitted.removed };
      }
      if (pick) break; // a lower tier is considered only when this one cannot help
    }
    if (!pick) break;
    const qualGain = (await detail(pick.content)).score - (await detail(cur)).score;
    changes.push({ priority: pick.move.priority, kind: pick.move.kind, label: pick.move.label, gain: Math.round(qualGain * 10) / 10, sources: pick.move.sources });
    for (const b of pick.removed) changes.push({ priority: 4, kind: "remove_bullet", label: `Remove less relevant bullet: “${b.text.slice(0, 90)}${b.text.length > 90 ? "…" : ""}”`, gain: 0, sources: b.sourceIds });
    cur = pick.content;
  }
  if (!changes.length) return null;
  const afterDetail = await detail(cur);
  return { content: cur, changes, predicted: { before: beforeDetail.score, after: afterDetail.score }, omittedMandatory: { before: beforeDetail.omitted, after: afterDetail.omitted }, pagesEstimate: estimatePages(cur, input.layout) };
}

// ---------------------------------------------------------------------------
// Acceptance gate (independent evaluation of the candidate)
// ---------------------------------------------------------------------------

export interface EvaluatedVersion {
  /** Deterministic ATS. */
  ats: number | null; hm: number | null;
  /** Qualification match against the full posting. */
  qualification: number | null;
  /** Record-supported mandatory units the page under-shows. */
  omittedMandatory: number;
  /** Measured pages of the rendered file (null = not measured). */
  pages: number | null; pageTarget: number;
  factBlocking: number;
  parsingFailure: boolean;
  structureViolations: number;
  /** Accomplishment ids with a measured result that the page cites. */
  strongSources: string[];
}

export function evaluatedVersion(content: ResumeContent, evidence: Evidence, review: { qualification?: QualificationMatch; hiring: { score: number | null }; deterministicAts?: { score: number | null }; layout?: { pages?: number | null }; factual?: { blocking: number }; fileCompatibility?: { parsingFailure: boolean } }, job?: AtsInput["job"]): EvaluatedVersion {
  const strong = strongSources(evidence);
  const stored = review.deterministicAts?.score;
  return {
    ats: typeof stored === "number" ? stored : job ? structuredAts(content, evidence, job) : null,
    qualification: review.qualification?.status === "assessed" ? review.qualification.score : null,
    omittedMandatory: omittedMandatoryUnits(review.qualification?.coverage?.units ?? []).length,
    hm: typeof review.hiring?.score === "number" ? review.hiring.score : null,
    pages: typeof review.layout?.pages === "number" ? review.layout.pages : null, pageTarget: content.pageLimit,
    factBlocking: review.factual?.blocking ?? blocking(guardResume(content, evidence)).length,
    parsingFailure: review.fileCompatibility?.parsingFailure ?? false,
    structureViolations: structureViolations(content).length,
    strongSources: [...sourcesOf(content)].filter((s) => strong.has(s)),
  };
}

export function acceptanceGate(before: EvaluatedVersion, after: EvaluatedVersion, t: QualityThresholds): { accepted: boolean; reasons: string[] } {
  const reasons: string[] = [];
  // Improvement: qualification coverage, a supported mandatory unit now shown, or a below-minimum ATS score recovered.
  const qualGain = after.qualification !== null && before.qualification !== null ? after.qualification - before.qualification : null;
  const mandatoryGain = before.omittedMandatory - after.omittedMandatory;
  const atsGain = after.ats !== null && before.ats !== null && before.ats < t.atsMin ? after.ats - before.ats : null;
  if (qualGain === null && atsGain === null && mandatoryGain <= 0) reasons.push("The qualification match of one version is unavailable.");
  else if (!((qualGain ?? 0) >= t.minGain || mandatoryGain > 0 || (atsGain ?? 0) >= t.minGain)) reasons.push(`No meaningful improvement: qualification match ${qualGain === null ? "unavailable" : `${qualGain >= 0 ? "+" : ""}${qualGain}`} (minimum +${t.minGain}), no additional supported mandatory requirement shown.`);
  if (after.ats !== null && before.ats !== null && after.ats < before.ats - t.atsTolerance) reasons.push(`Deterministic ATS regressed ${before.ats} → ${after.ats} (tolerance ${t.atsTolerance}).`);
  else if (after.ats !== null && after.ats < t.atsMin && (before.ats === null || before.ats >= t.atsMin)) reasons.push(`Deterministic ATS ${after.ats} fell below the minimum ${t.atsMin}.`);
  if (after.ats === null && before.ats !== null) reasons.push("The deterministic ATS score of the candidate is unavailable.");
  if (before.hm !== null && (after.hm === null || after.hm < before.hm - t.hmTolerance)) reasons.push(`Hiring-manager score regressed ${before.hm} → ${after.hm ?? "unavailable"} (tolerance ${t.hmTolerance}).`);
  else if (after.hm !== null && before.hm !== null && after.hm < t.hmMin && after.hm < before.hm) reasons.push(`Hiring-manager score ${after.hm} fell below the minimum ${t.hmMin}.`);
  if (after.factBlocking > before.factBlocking) reasons.push(`The fact guard found ${after.factBlocking - before.factBlocking} new unsupported claim(s).`);
  if (after.parsingFailure && !before.parsingFailure) reasons.push("Text extraction failed on the rendered candidate.");
  if (after.pages !== null && after.pages > after.pageTarget && !(before.pages !== null && before.pages > before.pageTarget)) reasons.push(`The candidate runs to ${after.pages} page(s) (target ${after.pageTarget}).`);
  if (after.structureViolations > before.structureViolations) reasons.push("The candidate breaks the bullet-structure policy (inconsistent project format or bullet counts).");
  const lost = before.strongSources.filter((s) => !after.strongSources.includes(s));
  if (lost.length) reasons.push(`The candidate removes ${lost.length} accomplishment(s) with a measured result.`);
  return { accepted: reasons.length === 0, reasons };
}

// ---------------------------------------------------------------------------
// Orchestration
// ---------------------------------------------------------------------------

export type StopReason =
  | "target_reached" | "minimum_reached_no_meaningful_gain" | "no_supported_improvement" | "mandatory_missing"
  | "candidate_rejected" | "pass_limit" | "report_only" | "review_unavailable" | "page_overflow" | "candidate_review_failed";
export const STOP_REASON_LABEL: Record<StopReason, string> = {
  target_reached: "ATS, hiring-manager and evidence-utilization targets reached; no optimization needed.",
  minimum_reached_no_meaningful_gain: "Minimum reached; no meaningful improvement is available without risking quality.",
  no_supported_improvement: "No further improvement is supported by your verified evidence.",
  mandatory_missing: "A mandatory qualification is missing; optimization cannot fix it.",
  candidate_rejected: "The optimized candidate failed the quality gate; the original was kept.",
  pass_limit: "Stopped after the maximum number of corrective passes.",
  report_only: "Report mode: assessed only, no corrective pass.",
  review_unavailable: "The qualification match was unavailable, so the gate could not assess this version.",
  page_overflow: "The candidate did not fit the page target when rendered; the original was kept.",
  candidate_review_failed: "The independent review of the candidate failed; the original was kept.",
};

export interface CandidateReview<R> {
  ok: true; result: R & { ats: unknown; qualification?: QualificationMatch; hiring: { score: number | null }; recommendations: Recommendation[]; layout?: { pages?: number | null }; factual?: { blocking: number }; fileCompatibility?: { parsingFailure: boolean } }; calls: number; tokens: { input: number; output: number };
}
export type CandidateReviewFailure = { ok: false; error: string; calls: number; tokens: { input: number; output: number } };

export interface PassRecord {
  pass: number; changes: PlannedChange[]; predicted: { before: number; after: number };
  measured: { ats: number | null; qualification?: number | null; hm: number | null; pages: number | null } | null;
  accepted: boolean; reasons: string[];
}
export interface QualityGateReport {
  version: typeof QUALITY_GATE_VERSION;
  mode: QualityGateMode;
  thresholds: QualityThresholds;
  initial: QualityAssessment;
  final: QualityAssessment;
  status: QualityStatus;
  stopReason: StopReason;
  passes: PassRecord[];
  /** The version kept: "original", or "optimized" (saved as a new draft version). */
  kept: "original" | "optimized";
  modelCalls: number;
  tokens: { input: number; output: number };
  latencyMs: number;
  /** The requirements limiting the score (heaviest candidate gaps), when the threshold cannot be reached honestly. */
  limiting: GapItem[];
  /** Supported units still off the page when the gate stopped (page limit or no honest move): reported, never hidden. */
  unavoidableOmissions: GapItem[];
}

export interface GateInput<R> {
  mode: QualityGateMode;
  thresholds: QualityThresholds;
  content: ResumeContent;
  review: CandidateReview<R>["result"];
  evidence: Evidence;
  job: AtsInput["job"];
  context: AtsContext | null;
  layout: Layout;
  /** Prepares a candidate exactly as a saved version would be (presentation rules). */
  finalize?: (c: ResumeContent) => ResumeContent;
  /** Independent review of a candidate (the existing v3 review: renders, measures and calls the hiring manager once). */
  reviewCandidate: (c: ResumeContent, pass: number) => Promise<CandidateReview<R> | CandidateReviewFailure>;
  now?: () => number;
}

export interface GateOutcome<R> { report: QualityGateReport; accepted: { content: ResumeContent; review: CandidateReview<R>["result"] } | null }

export async function runQualityGate<R>(input: GateInput<R>): Promise<GateOutcome<R>> {
  const now = input.now ?? Date.now;
  const t0 = now();
  const t = input.thresholds;
  const fallbackAts = (c: ResumeContent) => () => structuredAts(c, input.evidence, input.job);
  const view0 = reviewView(input.review, fallbackAts(input.content));
  const tokens = { input: 0, output: 0 };
  let calls = 0;
  const done = (initial: QualityAssessment, final: QualityAssessment, stopReason: StopReason, passes: PassRecord[], accepted: GateOutcome<R>["accepted"]): GateOutcome<R> => ({
    report: {
      version: QUALITY_GATE_VERSION, mode: input.mode, thresholds: t, initial, final, status: final.status, stopReason, passes,
      kept: accepted ? "optimized" : "original", modelCalls: calls, tokens, latencyMs: Math.max(0, now() - t0),
      limiting: final.status === "evidence_limited" || final.status === "improvement_required" || final.status === "mandatory_missing" || final.status === "mandatory_unconfirmed" ? final.candidateGaps.slice(0, 5) : [],
      unavoidableOmissions: stopReason === "target_reached" ? [] : final.omissions.slice(0, 8),
    },
    accepted,
  });
  if (!view0) {
    const empty: QualityAssessment = { ats: (input.review as ReviewLike).deterministicAts?.score ?? structuredAts(input.content, input.evidence, input.job), hm: typeof input.review.hiring?.score === "number" ? input.review.hiring.score : null, qualification: null, recordCeiling: null, estimatedAchievable: null, utilization: null, utilizationMet: null, omittedMandatory: [], omissions: [], evidenceLimited: false, compositionGaps: [], candidateGaps: [], mandatoryMissing: [], framework: { score: null, buckets: { requiredTechnical: null, responsibilities: null, requiredQualifications: null, preferred: null, terminology: null } }, status: "improvement_required" };
    return done(empty, empty, "review_unavailable", [], null);
  }

  // Plan once up front (deterministic): it gives the estimated achievable score even in report mode.
  const firstPlan = input.context ? await planCorrections({ content: input.content, evidence: input.evidence, job: input.job, context: input.context, layout: input.layout, recommendations: input.review.recommendations, thresholds: t }) : null;
  const est = (plan: CorrectionPlan | null, q: number | null) => q === null ? null : plan ? Math.max(q, q + Math.round(plan.predicted.after - plan.predicted.before)) : q;
  const initial = assessQuality(view0, t, { estimatedAchievable: est(firstPlan, view0.qualification.score), improvable: planHelps(firstPlan, t) });
  // Everything the gate enforces is met: the ATS and HM targets, utilization and supported mandatory units. A mandatory
  // requirement with no evidence anywhere cannot be fixed by the page, so it does not block "met" here.
  const targetMet = (a: QualityAssessment) => a.ats !== null && a.ats >= t.atsTarget && (a.hm === null || a.hm >= t.hmTarget) && a.utilizationMet !== false && !a.omittedMandatory.length;

  if (initial.mandatoryMissing.some((m) => m.reason === "confirmed_unmet")) return done(initial, initial, "mandatory_missing", [], null);
  if (targetMet(initial)) return done(initial, initial, "target_reached", [], null);
  if (input.mode !== "optimize" || t.maxPasses < 1) return done(initial, initial, "report_only", [], null);

  const passes: PassRecord[] = [];
  let curContent = input.content;
  let curReview = input.review;
  let plan = firstPlan;
  let accepted: GateOutcome<R>["accepted"] = null;
  let stop: StopReason = "pass_limit";
  for (let pass = 1; pass <= t.maxPasses; pass++) {
    const cur = pass === 1 ? initial : assessQuality(reviewView(curReview, fallbackAts(curContent)) ?? view0, t);
    if (targetMet(cur)) { stop = "target_reached"; break; }
    if (pass > 1 && input.context) plan = await planCorrections({ content: curContent, evidence: input.evidence, job: input.job, context: input.context, layout: input.layout, recommendations: curReview.recommendations, thresholds: t });
    if (!plan || !planHelps(plan, t)) { stop = cur.status === "minimum_achieved" ? "minimum_reached_no_meaningful_gain" : "no_supported_improvement"; break; }
    const candidate = input.finalize ? input.finalize(plan.content) : plan.content;
    const r = await input.reviewCandidate(candidate, pass);
    calls += r.calls; tokens.input += r.tokens.input; tokens.output += r.tokens.output;
    if (!r.ok) { passes.push({ pass, changes: plan.changes, predicted: plan.predicted, measured: null, accepted: false, reasons: [r.error] }); stop = "candidate_review_failed"; break; }
    const before = evaluatedVersion(curContent, input.evidence, curReview, input.job);
    const after = evaluatedVersion(candidate, input.evidence, r.result, input.job);
    const gate = acceptanceGate(before, after, t);
    passes.push({ pass, changes: plan.changes, predicted: plan.predicted, measured: { ats: after.ats, qualification: after.qualification, hm: after.hm, pages: after.pages }, accepted: gate.accepted, reasons: gate.reasons });
    if (!gate.accepted) { stop = after.pages !== null && after.pages > after.pageTarget ? "page_overflow" : "candidate_rejected"; break; }
    curContent = candidate; curReview = r.result; accepted = { content: candidate, review: r.result };
    if (targetMet(assessQuality(reviewView(curReview, fallbackAts(curContent)) ?? view0, t))) { stop = "target_reached"; break; }
  }

  const view = reviewView(curReview, fallbackAts(curContent)) ?? view0;
  const nextPlan = accepted && input.context && stop === "pass_limit" ? await planCorrections({ content: curContent, evidence: input.evidence, job: input.job, context: input.context, layout: input.layout, recommendations: curReview.recommendations, thresholds: t }) : null;
  const improvable = stop === "pass_limit" ? planHelps(nextPlan, t) : false;
  const final = assessQuality(view, t, { estimatedAchievable: Math.max(view.qualification.score ?? 0, initial.estimatedAchievable ?? 0), improvable });
  return done(initial, final, stop, passes, accepted);
}
