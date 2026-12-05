/**
 * Pre-application candidate validation (M13E). Deterministic and batched: the
 * candidate (the résumé with the selected changes applied, on a temporary copy)
 * is checked against the current version before anything is saved. No model
 * call, no recursion.
 *
 * Checks: fact guard, ATS (contextual when an interpretation exists, otherwise
 * ats-compat-v1), posting terms removed, strong accomplishments or measured
 * results lost, estimated layout (pages, fill), and conflicts between what the
 * Hiring Manager Review asked for and what ATS loses.
 *
 * Every number here is PREDICTED from structured content (the rendered file is
 * measured only after applying, by the automatic review). A decrease is not a
 * rejection: material regressions need the owner's explicit confirmation.
 */
import type { ResumeContent } from "../studio/content";
import { contentHash } from "../studio/content";
import { estimateHeight, estimatePages, pageBudget } from "../studio/fit";
import type { Layout } from "../studio/format";
import type { Evidence } from "../studio/master";
import { atsCompatibility, type AtsCompatibilityReport, type AtsInput } from "./ats-engine";
import { contextualAts, type AtsContext } from "./ats-context";
import { blocking, guardResume } from "../studio/facts";
import type { Recommendation } from "./review";

export interface Regression { id: string; severity: "material" | "minor"; message: string }
export interface CandidateImpact {
  basis: "predicted_structured_content";
  ats: { before: number | null; after: number | null; delta: number | null; rubric: string };
  mandatory: { before: number | null; after: number | null };
  removedTerms: string[];
  lostAccomplishments: { id: string; text: string; strong: boolean }[];
  /** Numbers (measured results) present before and missing after in bullets built from the same evidence. */
  lostMetrics: string[];
  pages: { before: number; after: number; target: number; fillBefore: number; fillAfter: number };
  newBlocking: string[];
  regressions: Regression[];
  material: boolean;
}

/** Predicted ATS drop that needs confirmation (points). Deterministic scoring has no sampling noise; smaller drops are shown as minor. */
export const ATS_MATERIAL_DROP = 3;

const METRIC = /\b\d[\d,.]*\s*(?:%|x|×|ms|s|seconds|minutes|hours|days|weeks|k|m|users|teams|tests)?\b|\$\s?\d[\d,.]*/gi;
const numbersOf = (t: string) => new Set((t.match(METRIC) ?? []).map((x) => x.replace(/\s+/g, "").toLowerCase()));

function bySource(c: ResumeContent): Map<string, string> {
  const m = new Map<string, string>();
  for (const e of c.entries) for (const b of e.bullets) for (const s of b.sourceIds) m.set(s, `${m.get(s) ?? ""} ${b.text}`.trim());
  return m;
}

export function assessCandidate(input: {
  before: ResumeContent; after: ResumeContent; evidence: Evidence; job: AtsInput["job"]; context: AtsContext | null; layout: Layout;
  /** The recommendations being applied (for ATS-vs-hiring conflicts). */
  recommendations?: readonly Recommendation[];
}): CandidateImpact {
  const ats = (c: ResumeContent): AtsCompatibilityReport => {
    const i: AtsInput = { content: c, documentHash: contentHash(c), job: input.job, evidence: input.evidence, file: null };
    return input.context ? contextualAts(i, input.context) : atsCompatibility(i);
  };
  const a = ats(input.before), b = ats(input.after);
  const removedTerms = a.keywords.matched.filter((t) => !b.keywords.matched.includes(t));
  const before = bySource(input.before), after = bySource(input.after);
  const strongIds = new Set(input.evidence.experiences.flatMap((x) => x.accomplishments.filter((y) => /\d/.test(y.text)).map((y) => y.id)));
  const lostAccomplishments = [...before.keys()].filter((id) => !after.has(id)).map((id) => ({ id, text: (before.get(id) ?? "").slice(0, 140), strong: strongIds.has(id) }));
  const lostMetrics: string[] = [];
  for (const [id, t] of before) {
    const now = after.get(id);
    if (!now) continue;
    const kept = numbersOf(now);
    for (const n of numbersOf(t)) if (!kept.has(n)) lostMetrics.push(n);
  }
  const target = input.before.pageLimit;
  const fill = (c: ResumeContent) => { const p = estimatePages(c, input.layout); const h = estimateHeight(c, input.layout); const per = pageBudget(1, input.layout); return Math.round(Math.max(0, Math.min(1, (h - per * (p - 1)) / per)) * 100) / 100; };
  const pages = { before: estimatePages(input.before, input.layout), after: estimatePages(input.after, input.layout), target, fillBefore: fill(input.before), fillAfter: fill(input.after) };
  const known = new Set(guardResume(input.before, input.evidence).map((i) => i.id));
  const newBlocking = blocking(guardResume(input.after, input.evidence)).filter((i) => !known.has(i.id)).map((i) => `${i.location}: ${i.message}`);

  const regressions: Regression[] = [];
  const delta = a.score !== null && b.score !== null ? b.score - a.score : null;
  if (newBlocking.length) regressions.push({ id: "facts", severity: "material", message: `Adds ${newBlocking.length} claim(s) your records do not support.` });
  if (delta !== null && delta <= -ATS_MATERIAL_DROP) regressions.push({ id: "ats", severity: "material", message: `Predicted ATS compatibility ${a.score} → ${b.score} (structured content; measured after applying).` });
  else if (delta !== null && delta < 0) regressions.push({ id: "ats-minor", severity: "minor", message: `Predicted ATS compatibility ${a.score} → ${b.score} (small).` });
  const mWorse = a.mandatory.filter((q) => q.status === "satisfied" && b.mandatory.find((x) => x.id === q.id)?.status !== "satisfied");
  if (mWorse.length) regressions.push({ id: "mandatory", severity: "material", message: `No longer shows mandatory requirement(s): ${mWorse.map((q) => q.text.slice(0, 60)).join("; ")}.` });
  if (removedTerms.length) regressions.push({ id: "terms", severity: mWorse.length ? "material" : "minor", message: `Removes posting term(s) the résumé showed: ${removedTerms.slice(0, 8).join(", ")}.` });
  const strongLost = lostAccomplishments.filter((x) => x.strong);
  if (strongLost.length) regressions.push({ id: "accomplishments", severity: "material", message: `Removes ${strongLost.length} accomplishment(s) with a measured result: ${strongLost.slice(0, 2).map((x) => `“${x.text.slice(0, 80)}”`).join("; ")}.` });
  if (lostMetrics.length) regressions.push({ id: "metrics", severity: "material", message: `Drops measured result(s) from rewritten bullets: ${[...new Set(lostMetrics)].slice(0, 6).join(", ")}.` });
  if (pages.after > target && pages.before <= target) regressions.push({ id: "overflow", severity: "material", message: `Estimated to run onto page ${pages.after} (target ${target}).` });
  else if (pages.fillAfter < pages.fillBefore - 0.08 && pages.after === pages.before) regressions.push({ id: "underfill", severity: "minor", message: `Leaves more of the page empty (estimated ${Math.round(pages.fillBefore * 100)}% → ${Math.round(pages.fillAfter * 100)}%).` });
  // ATS-vs-hiring conflicts: a hiring-driven change that costs ATS recognition is a trade-off to see, not hide.
  const hiringOnly = (input.recommendations ?? []).filter((r) => r.engines.includes("hiring") && !r.engines.includes("ats"));
  if (hiringOnly.length && (removedTerms.length || (delta !== null && delta < 0))) regressions.push({ id: "conflict", severity: "minor", message: `Trade-off: ${hiringOnly.length} Hiring Manager change(s) cost some ATS recognition; keep them if the writing gain matters more.` });

  return {
    basis: "predicted_structured_content",
    ats: { before: a.score, after: b.score, delta, rubric: b.rubric.id },
    mandatory: { before: a.categories.mandatory.score, after: b.categories.mandatory.score },
    removedTerms, lostAccomplishments, lostMetrics: [...new Set(lostMetrics)], pages, newBlocking,
    regressions, material: regressions.some((r) => r.severity === "material"),
  };
}

/** Compact per-recommendation summary stored with the review (chips in the UI). */
export interface ImpactSummary { atsDelta: number | null; removedTerms: string[]; regressions: Regression[]; pagesAfter: number }
export const summarizeImpact = (i: CandidateImpact): ImpactSummary => ({ atsDelta: i.ats.delta, removedTerms: i.removedTerms.slice(0, 6), regressions: i.regressions, pagesAfter: i.pages.after });
