/**
 * Version comparison (M12B): what changed between the previous reviewed
 * version and the current one, and whether each change is larger than the
 * repeat-review variation (REVIEW_NOISE). Deterministic and client-safe.
 *
 * Rules:
 *  - nothing is claimed until the current version's review is complete;
 *  - scores are compared directly only when job, evidence, template, page
 *    target, reviewer model, prompt and rubric match; otherwise the numbers
 *    are shown with the reason they are not comparable;
 *  - regressions are reported exactly like improvements.
 */
import { REVIEW_NOISE } from "./config";
import type { AnalysisState } from "./scoring";

export type Verdict = "improved" | "regressed" | "unchanged" | "within_noise" | "not_comparable" | "pending";
export interface ScoreDelta { before: number | null; after: number | null; delta: number | null; verdict: Verdict; noise: number }

/** The fields of a stored résumé or letter review this module reads. */
export interface ReviewLike {
  versions: { job: string; evidence: string; prompt: string; template?: string; pageTarget?: number; resume?: string | null };
  model: { provider: string; model: string; effort: string | null; label: string };
  createdAt: string;
  factual?: { blocking: number; warnings: number };
}
export interface ResumeReviewLike extends ReviewLike {
  ats: { score: number | null; basis: string; rubric?: { id: string } };
  hiring: { score: number; rubric: { id: string }; categories: Record<string, { level: number; label: string }> };
  layout: { pages: number; fillOfLastPage: number; fillBasis?: "measured" | "estimated"; targetFill?: number; pagesBasis: string };
}
export interface LetterReviewLike extends ReviewLike {
  review: { score: number; rubric: { id: string }; categories: Record<string, { level: number; label: string }> };
  checks: { id: string; status: "pass" | "warn" | "fail" }[];
  words: number;
}

export interface CategoryChange { key: string; label: string; before: number | null; after: number | null; delta: number | null }

export interface VersionComparison {
  baseline: { versionId: string; version: string | null; checkId: string; createdAt: string; model: string };
  current: { versionId: string; version: string | null; state: AnalysisState; model: string | null };
  /** Why scores cannot be compared directly (empty when they can). */
  caveats: string[];
  scores: { label: string; key: "ats" | "hiring" | "overall" | "letter"; d: ScoreDelta }[];
  categories: CategoryChange[];
  layout: { pagesBefore: number; pagesAfter: number | null; fillBefore: number; fillAfter: number | null; basis: string } | null;
  factual: { before: number | null; after: number | null };
  applied: string[];
  /** Set while the current review is not complete: nothing is claimed. */
  pending: string | null;
  noiseNote: string;
}

export function scoreDelta(before: number | null, after: number | null, noise: number, comparable: boolean, pending: boolean): ScoreDelta {
  if (pending) return { before, after: null, delta: null, verdict: "pending", noise };
  if (before === null || after === null) return { before, after, delta: null, verdict: "not_comparable", noise };
  const delta = after - before;
  if (!comparable) return { before, after, delta, verdict: "not_comparable", noise };
  const verdict: Verdict = delta === 0 ? "unchanged" : Math.abs(delta) <= noise ? "within_noise" : delta > 0 ? "improved" : "regressed";
  return { before, after, delta, verdict, noise };
}

/** Reasons two reviews are not directly comparable (empty = comparable). */
export function comparability(a: ReviewLike, b: ReviewLike, rubric: [string, string]): string[] {
  const out: string[] = [];
  if (a.versions.job !== b.versions.job) out.push("the job description changed between the reviews");
  if (a.versions.evidence !== b.versions.evidence) out.push("your master résumé changed between the reviews");
  if (a.versions.template && b.versions.template && a.versions.template !== b.versions.template) out.push(`the template changed (${a.versions.template} → ${b.versions.template})`);
  if (a.versions.pageTarget && b.versions.pageTarget && a.versions.pageTarget !== b.versions.pageTarget) out.push("the page target changed");
  if ((a.versions.resume ?? null) !== (b.versions.resume ?? null) && "resume" in a.versions) out.push("the letters were reviewed against different résumé versions");
  if (a.model.model !== b.model.model || a.model.effort !== b.model.effort || a.model.provider !== b.model.provider) out.push(`the reviewer changed (${a.model.label} → ${b.model.label})`);
  if (rubric[0] !== rubric[1]) out.push(`the scoring rubric changed (${rubric[0]} → ${rubric[1]})`);
  else if (a.versions.prompt !== b.versions.prompt) out.push(`the review prompt changed (${a.versions.prompt} → ${b.versions.prompt})`);
  return out;
}

const overall = (ats: number | null, hiring: number | null, w: { ats: number; hiring: number }) => (ats === null || hiring === null ? null : Math.round(w.ats * ats + w.hiring * hiring));

function categoryChanges(before: Record<string, { level: number; label: string }>, after: Record<string, { level: number; label: string }> | null): CategoryChange[] {
  const keys = [...new Set([...Object.keys(before), ...Object.keys(after ?? {})])];
  return keys.map((k) => {
    const b = before[k]?.level ?? null, a = after?.[k]?.level ?? null;
    return { key: k, label: (after?.[k] ?? before[k]).label, before: b, after: a, delta: a !== null && b !== null ? a - b : null };
  });
}

const NOISE_BASE = `Changes within ±${REVIEW_NOISE.hiringPoints} (Hiring Manager), ±${REVIEW_NOISE.overallPoints} (Overall) or ±${REVIEW_NOISE.letterPoints} (Cover Letter) points, and single-level category moves, are within the variation seen when the same document is reviewed twice.`;
const NOISE_NOTE = `${NOISE_BASE} ATS Compatibility is deterministic.`;
/** Review engine v3: the first score is the qualification match (provisional calibration), not ATS compatibility. */
const NOISE_NOTE_V3 = `${NOISE_BASE} Qualification match is computed by code from a cached interpretation; it and the Overall score are provisional (calibration not yet validated).`;

export function compareResumeReviews(input: {
  baseline: { versionId: string; version: string | null; checkId: string; result: ResumeReviewLike };
  current: { versionId: string; version: string | null; state: AnalysisState; result: ResumeReviewLike | null };
  weights: { ats: number; hiring: number };
  applied: string[];
  /** v3: label the first score "Qualification match (provisional)". */
  engine?: "v2" | "v3";
}): VersionComparison {
  const b = input.baseline.result, c = input.current.result;
  const v3 = input.engine === "v3";
  const pending = !c || input.current.state !== "current"
    ? input.current.state === "running" ? "The review of this version is running; the comparison appears when it finishes."
      : input.current.state === "failed" ? "The review of this version failed; run it again to compare."
        : "This version has not been reviewed yet; run the review to compare."
    : null;
  const caveats = c ? comparability(b, c, [b.hiring.rubric.id, c.hiring.rubric.id]) : [];
  const comparable = !caveats.length;
  const atsRubricChanged = !!c && (b.ats.rubric?.id ?? "ats-compat-v1") !== (c.ats.rubric?.id ?? "ats-compat-v1");
  const atsComparable = c ? !caveats.some((x) => !x.startsWith("the reviewer") && !x.startsWith("the scoring") && !x.startsWith("the review prompt")) && b.ats.basis === c.ats.basis && !atsRubricChanged : false;
  const isPending = !!pending;
  return {
    baseline: { versionId: input.baseline.versionId, version: input.baseline.version, checkId: input.baseline.checkId, createdAt: b.createdAt, model: b.model.label },
    current: { versionId: input.current.versionId, version: input.current.version, state: input.current.state, model: c?.model.label ?? null },
    caveats: [...caveats, ...(c && b.ats.basis !== c.ats.basis ? [`${v3 ? "Qualification match" : "ATS"} was measured on a different basis (${b.ats.basis.replace(/_/g, " ")} → ${c.ats.basis.replace(/_/g, " ")})`] : []), ...(c && atsRubricChanged ? [`the ${v3 ? "qualification" : "ATS"} rubric changed (${b.ats.rubric?.id ?? "ats-compat-v1"} → ${c.ats.rubric?.id ?? "ats-compat-v1"}); ${v3 ? "qualification" : "ATS"} scores are not compared`] : [])],
    scores: [
      { label: v3 ? "Qualification match (provisional)" : "ATS Compatibility", key: "ats", d: scoreDelta(b.ats.score, c?.ats.score ?? null, REVIEW_NOISE.atsPoints, atsComparable, isPending) },
      { label: "Hiring Manager Review", key: "hiring", d: scoreDelta(b.hiring.score, c?.hiring.score ?? null, REVIEW_NOISE.hiringPoints, comparable, isPending) },
      { label: v3 ? "Overall Resume Score (provisional)" : "Overall Resume Score", key: "overall", d: scoreDelta(overall(b.ats.score, b.hiring.score, input.weights), c ? overall(c.ats.score, c.hiring.score, input.weights) : null, REVIEW_NOISE.overallPoints, comparable && atsComparable, isPending) },
    ],
    categories: isPending ? [] : categoryChanges(b.hiring.categories, c?.hiring.categories ?? null),
    layout: { pagesBefore: b.layout.pages, pagesAfter: isPending ? null : c?.layout.pages ?? null, fillBefore: b.layout.fillOfLastPage, fillAfter: isPending ? null : c?.layout.fillOfLastPage ?? null, basis: `${b.layout.fillBasis ?? "estimated"} → ${c?.layout.fillBasis ?? "pending"}` },
    factual: { before: b.factual?.blocking ?? null, after: isPending ? null : c?.factual?.blocking ?? null },
    applied: input.applied, pending, noiseNote: v3 ? NOISE_NOTE_V3 : NOISE_NOTE,
  };
}

export function compareLetterReviews(input: {
  baseline: { versionId: string; version: string | null; checkId: string; result: LetterReviewLike };
  current: { versionId: string; version: string | null; state: AnalysisState; result: LetterReviewLike | null };
  applied: string[];
}): VersionComparison {
  const b = input.baseline.result, c = input.current.result;
  const pending = !c || input.current.state !== "current" ? (input.current.state === "running" ? "The review of this version is running." : input.current.state === "failed" ? "The review of this version failed; run it again to compare." : "This version has not been reviewed yet.") : null;
  const caveats = c ? comparability(b, c, [b.review.rubric.id, c.review.rubric.id]) : [];
  const passes = (r: LetterReviewLike) => r.checks.filter((x) => x.status === "pass").length;
  return {
    baseline: { versionId: input.baseline.versionId, version: input.baseline.version, checkId: input.baseline.checkId, createdAt: b.createdAt, model: b.model.label },
    current: { versionId: input.current.versionId, version: input.current.version, state: input.current.state, model: c?.model.label ?? null },
    caveats,
    scores: [
      { label: "Cover Letter Score", key: "letter", d: scoreDelta(b.review.score, c?.review.score ?? null, REVIEW_NOISE.letterPoints, !caveats.length, !!pending) },
      { label: `Deterministic letter checks passed (of ${b.checks.length})`, key: "ats", d: scoreDelta(passes(b), c ? passes(c) : null, 0, true, !!pending) },
    ],
    categories: pending ? [] : categoryChanges(b.review.categories, c?.review.categories ?? null),
    layout: null,
    factual: { before: b.factual?.blocking ?? null, after: pending ? null : c?.factual?.blocking ?? null },
    applied: input.applied, pending, noiseNote: NOISE_NOTE,
  };
}
