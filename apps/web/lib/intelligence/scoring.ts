/**
 * Overall Resume Score and document readiness (Resume Intelligence 2.0, M5).
 * Deterministic and client-safe.
 *
 * Overall = 0.40 × ATS Compatibility + 0.60 × Hiring Manager Review
 * (OVERALL_WEIGHTS, versioned). It exists only when both inputs are complete
 * and current for the same document version; otherwise the status says why.
 * Readiness is separate: a high score never hides a failed hard check.
 * None of these numbers is an interview, offer or ATS-pass probability.
 */
import { OVERALL_WEIGHTS } from "./config";

export type AnalysisState = "current" | "stale" | "running" | "failed" | "missing";
export interface OverallScore {
  score: number | null;
  status: "complete" | "incomplete";
  reason: string | null;
  weights: { id: string; ats: number; hiring: number };
}

export function overallScore(ats: { score: number | null; state: AnalysisState }, hiring: { score: number | null; state: AnalysisState }): OverallScore {
  const weights = { id: OVERALL_WEIGHTS.id, ats: OVERALL_WEIGHTS.ats, hiring: OVERALL_WEIGHTS.hiring };
  const missing = [
    ats.state !== "current" || ats.score === null ? `ATS compatibility ${ats.state === "current" ? "could not be scored (no parsable requirements)" : ats.state}` : null,
    hiring.state !== "current" || hiring.score === null ? `Hiring Manager Review ${hiring.state === "missing" ? "not run for this version" : hiring.state}` : null,
  ].filter(Boolean);
  if (missing.length) return { score: null, status: "incomplete", reason: `${missing.join("; ")}.`, weights };
  return { score: Math.round(weights.ats * ats.score! + weights.hiring * hiring.score!), status: "complete", reason: null, weights };
}

export const SCORE_NOTE = "Internal assessment indicators for this document and posting. They are not the probability of an interview, an offer, or passing any employer's ATS.";

export type ReadinessStatus = "pass" | "fail" | "warn" | "pending";
export interface ReadinessCheck { id: string; label: string; status: ReadinessStatus; detail: string }
export interface Readiness { ready: boolean; checks: ReadinessCheck[]; qualificationGaps: string[] }

export interface ReadinessInput {
  structureFailures: string[];
  parsing: { status: "pass" | "fail" | "warn" | "unavailable"; detail: string };
  pages: { count: number; target: number; basis: "measured" | "estimated" };
  exportIntegrity: { status: "pass" | "fail" | "unavailable"; detail: string };
  blockingClaims: number;
  acknowledgedClaims: number;
  contradictions: string[];
  pendingConfirmations: string[];
  analysis: { ats: AnalysisState; hiring: AnalysisState };
  mandatoryGaps: string[];
}

/** Hard checks a document must pass before it is submitted, independent of any score. */
export function readiness(i: ReadinessInput): Readiness {
  const checks: ReadinessCheck[] = [
    { id: "structure", label: "Valid document structure", status: i.structureFailures.length ? "fail" : "pass", detail: i.structureFailures.length ? i.structureFailures.join(" ") : "Contact details, headings and entries are complete." },
    { id: "parsing", label: "Text extraction checks", status: i.parsing.status === "unavailable" ? "pending" : i.parsing.status, detail: i.parsing.detail },
    { id: "pages", label: "Page count", status: i.pages.count > i.pages.target ? "fail" : i.pages.basis === "estimated" ? "warn" : "pass", detail: `${i.pages.count} of ${i.pages.target} page${i.pages.target === 1 ? "" : "s"} (${i.pages.basis === "measured" ? "measured on the rendered PDF" : "estimated; render or export to measure"}).` },
    { id: "export", label: "Export integrity", status: i.exportIntegrity.status === "unavailable" ? "pending" : i.exportIntegrity.status, detail: i.exportIntegrity.detail },
    { id: "claims", label: "Unsupported factual claims", status: i.blockingClaims > i.acknowledgedClaims ? "fail" : "pass", detail: i.blockingClaims ? `${i.blockingClaims} claim(s) not backed by your records${i.acknowledgedClaims ? `, ${i.acknowledgedClaims} confirmed by you` : ""}.` : "Every claim traces to your verified records." },
    { id: "contradictions", label: "Factual contradictions", status: i.contradictions.length ? "fail" : "pass", detail: i.contradictions.length ? i.contradictions.join(" ") : "None found." },
    { id: "confirmations", label: "Your confirmations", status: i.pendingConfirmations.length ? "warn" : "pass", detail: i.pendingConfirmations.length ? i.pendingConfirmations.join(" ") : "Nothing waiting for you." },
    { id: "analysis", label: "Analysis is current", status: i.analysis.ats === "current" && i.analysis.hiring === "current" ? "pass" : "warn", detail: `ATS: ${i.analysis.ats}; Hiring Manager Review: ${i.analysis.hiring}.` },
  ];
  const ready = checks.every((c) => c.status === "pass" || (c.status === "warn" && c.id === "analysis"));
  return { ready, checks, qualificationGaps: i.mandatoryGaps };
}
