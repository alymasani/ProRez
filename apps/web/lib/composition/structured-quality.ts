/**
 * Quality ratings for units that carry approved structured evidence (M16I). The text-only heuristic cannot see what the structured record knows
 * (recorded metrics, a stated mechanism, the owner-confirmed involvement), so those ratings are lifted from the record itself, deterministically.
 * It only ever RAISES a rating that the structured facts support and it never invents: no structured record, no change. Scoring constants are untouched.
 */
import type { StructuredEvidence } from "../profile/types";
import { qualityScore } from "./quality";
import type { QualityAssessment } from "./types";

const OWN_BY_INVOLVEMENT: Partial<Record<StructuredEvidence["involvement"], number>> = { led: 3, implemented: 3, designed: 3, integrated: 2, tested: 2, collaborated: 2, maintained: 1, reviewed: 1 };
const up = (cur: number, to: number) => Math.min(4, Math.max(cur, to)) as 0 | 1 | 2 | 3 | 4;

export function structuredQuality(base: QualityAssessment, s: StructuredEvidence | null | undefined): QualityAssessment {
  if (!s) return base;
  const r = { ...base.ratings }; const why = { ...base.justifications }; const unknowns = [...base.unknowns];
  if ((s.mechanism || s.action) && s.technologies.length) { r.technicalDepth = up(r.technicalDepth, 2 + (s.mechanism ? 1 : 0) + (s.validation ? 1 : 0)); why.technicalDepth = "structured: mechanism and technologies recorded"; }
  if (s.metrics.length) { const full = s.metrics.some((m) => m.baselineLow !== null && m.resultLow !== null); r.impact = up(r.impact, full ? 4 : 3); why.impact = "structured: recorded metric"; const i = unknowns.indexOf("no measured outcome recorded"); if (i >= 0) unknowns.splice(i, 1); }
  else if (s.outcome) r.impact = up(r.impact, 2);
  const own = OWN_BY_INVOLVEMENT[s.involvement]; if (own && s.verifiedBy) { r.ownership = up(r.ownership, own); why.ownership = `structured: ${s.involvement}`; const i = unknowns.indexOf("personal ownership unclear"); if (i >= 0 && own >= 2) unknowns.splice(i, 1); }
  return { ...base, ratings: r, justifications: why, score: qualityScore(r), unknowns };
}
