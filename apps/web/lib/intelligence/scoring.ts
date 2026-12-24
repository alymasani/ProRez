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
import { OVERALL_WEIGHTS, OVERALL_WEIGHTS_V2 } from "./config";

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
export interface Readiness {
  /** Technical submission validity only: every hard check passes. Never a submission verdict on its own. */
  ready: boolean;
  checks: ReadinessCheck[];
  qualificationGaps: string[];
  /** The headline shown to the owner: combines the independent states below without letting any one override another. */
  submission?: SubmissionState;
}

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

// ---------------------------------------------------------------------------
// Submission state (M17 closure): independent dimensions, one honest headline
// ---------------------------------------------------------------------------

export type VerdictStatus = "ready" | "ready_after_fixes" | "not_ready";
export type SubmissionStatus = "blocked" | "not_assessed" | "assessing" | "stale" | "not_ready" | "ready_after_fixes" | "ready" | "checks_only";
export interface SubmissionState {
  status: SubmissionStatus;
  label: string;
  detail: string;
  /** Independent facts, shown beside the headline. None of them changes `status`. */
  approved: boolean;
  exported: boolean;
  technical: "pass" | "fail" | "pending";
  assessment: AnalysisState;
  reviewer: VerdictStatus | null;
  hardBlockers: number;
  risks: number;
}

/**
 * The submission headline. Precedence: hard blockers and failed technical checks, then whether the hiring-manager
 * assessment is current for THIS version, then the reviewer's own verdict. Approval and export are recorded but never
 * change the status: approving or exporting a "ready after fixes" document leaves it "ready after fixes". Zero hard
 * blockers never yields "ready" by itself; without a reviewer verdict the headline only says the checks pass.
 */
export function submissionState(i: {
  technical: Readiness; assessment: AnalysisState; verdict: VerdictStatus | null; hardBlockers: number; risks: number; approved: boolean; exported: boolean;
}): SubmissionState {
  const failed = i.technical.checks.filter((c) => c.status === "fail" && c.id !== "analysis");
  const pending = i.technical.checks.filter((c) => (c.status === "pending" || c.status === "warn") && c.id !== "analysis");
  const technical = failed.length ? "fail" : pending.length ? "pending" : "pass";
  const base = { approved: i.approved, exported: i.exported, technical, assessment: i.assessment, reviewer: i.verdict, hardBlockers: i.hardBlockers, risks: i.risks } as const;
  const open = pending.length ? ` Still to check: ${pending.map((c) => c.label.toLowerCase()).join(", ")}.` : "";
  const riskNote = i.risks ? ` ${i.risks} qualification risk${i.risks === 1 ? "" : "s"} listed (not blocking).` : "";
  if (i.hardBlockers > 0 || failed.length) {
    const what = [i.hardBlockers ? `${i.hardBlockers} blocking condition${i.hardBlockers === 1 ? "" : "s"}` : "", failed.length ? `failed: ${failed.map((c) => c.label.toLowerCase()).join(", ")}` : ""].filter(Boolean).join("; ");
    return { ...base, status: "blocked", label: "Not ready: blocking issues", detail: `Fix before submitting (${what}).` };
  }
  if (i.assessment === "running") return { ...base, status: "assessing", label: "Assessment running", detail: `The hiring-manager review of this version is running; no verdict until it finishes.${open}` };
  if (i.assessment === "stale") return { ...base, status: "stale", label: "Assessment out of date", detail: `The last review belongs to an earlier version or setup. Re-run the review for a verdict on this version.${open}` };
  if (i.assessment === "missing" || i.assessment === "failed") {
    return { ...base, status: "not_assessed", label: "Not assessed", detail: `${i.assessment === "failed" ? "The review of this version failed; retry it" : "This version has not been reviewed"} for a submission verdict.${open}` };
  }
  if (!i.verdict) return { ...base, status: "checks_only", label: technical === "pass" ? "Technical checks pass" : "Technical checks in progress", detail: `No hiring-manager verdict for this version; passing checks alone do not mean it is ready.${open}${riskNote}` };
  if (i.verdict === "not_ready") return { ...base, status: "not_ready", label: "Not ready", detail: `The hiring-manager review judged this version not ready. See its findings.${open}${riskNote}` };
  if (i.verdict === "ready_after_fixes") return { ...base, status: "ready_after_fixes", label: "Ready after fixes", detail: `The hiring-manager review found issues worth fixing before you submit.${open}${riskNote}` };
  return { ...base, status: "ready", label: technical === "pass" ? "Ready to submit" : "Ready to submit once checks finish", detail: `The hiring-manager review judged this version ready.${open}${riskNote}` };
}

// ---------------------------------------------------------------------------
// overall-v2 (M17 S7, D1)
// ---------------------------------------------------------------------------

export interface BlockingCondition { id: string; label: string }
export interface OverallScoreV2 extends OverallScore {
  /** Conditions that force a not_ready verdict and a red badge on the donut; the number itself is never changed. */
  blocking: BlockingCondition[];
  badge: string | null;
}

/**
 * Readiness blockers (corrected after Stage 1): only conditions that make submission wrong regardless of judgement —
 * fact-guard blocking findings (factual integrity), a file parsing failure (document compatibility), and a hard
 * eligibility requirement CONFIRMED unmet by grounded evidence. A missing mandatory qualification or an unshown duty is
 * a risk (qualificationRisks), never an automatic blocker; professional behaviours never block.
 */
export function blockingConditions(i: { factBlocking: number; eligibility?: readonly { text: string; confirmedUnmet?: { label: string; quote: string } | null }[]; parsingFailure: boolean }): BlockingCondition[] {
  const out: BlockingCondition[] = [];
  if (i.factBlocking > 0) out.push({ id: "facts", label: `${i.factBlocking} claim(s) the fact guard blocks` });
  for (const q of (i.eligibility ?? []).filter((x) => x.confirmedUnmet)) {
    out.push({ id: `eligibility:${q.text.slice(0, 60)}`, label: `Eligibility requirement your record contradicts: ${q.text.slice(0, 120)} (${q.confirmedUnmet!.label}: “${q.confirmedUnmet!.quote.slice(0, 100)}”)` });
  }
  if (i.parsingFailure) out.push({ id: "parsing", label: "The file failed a text-extraction check" });
  return out;
}

export interface QualificationRisk { id: string; text: string; category: string; assessment: string; label: string }
/**
 * Non-blocking risks: mandatory qualifications and core duties the page does not demonstrate, weighed by what is known —
 * omitted (the record supports it: fixable), transferable only, or unknown (no evidence found: not proof it is unmet).
 * Unresolved eligibility is listed for the owner to check. Behaviours are never risks here (interview topics).
 */
export function qualificationRisks(reqs: readonly { id: string; text: string; category?: string; assessment?: string; grounded?: boolean; parts?: { shown: string[]; missing: string[] } }[]): QualificationRisk[] {
  const WHY: Record<string, string> = {
    omitted: "your record supports it but this page does not show it",
    transferable: "shown only through transferable experience",
    unknown: "no supporting evidence found in your record (not proof you lack it)",
    partial: "only partly shown on this page",
    needs_check: "related evidence was found, but it does not confirm this: check it yourself",
  };
  const out: QualificationRisk[] = [];
  for (const q of reqs) {
    if ((q.category === "mandatory_qualification" || q.category === "core_responsibility") && q.assessment && WHY[q.assessment]) {
      // Parts first: "Python shown; SQL proficiency named, no described work" — never "the whole requirement is absent"
      // when part of it is demonstrated.
      const p = q.parts, why = WHY[q.assessment];
      const reason = (part: string) => { const k = part.indexOf(" ("); return k >= 0 && part.endsWith(")") ? part.slice(k + 2, -1) : why; };
      const detail = !p || p.shown.length + p.missing.length === 0 ? why
        : !p.missing.length ? `each part is shown (${p.shown.join(", ")}), but no single piece of work shows them together`
        : p.missing.length === 1 && !p.shown.length ? reason(p.missing[0])
        : `${p.shown.length ? `shown: ${p.shown.join(", ")}; ` : ""}not established on this page: ${p.missing.join("; ")}`;
      out.push({ id: q.id, text: q.text, category: q.category, assessment: q.assessment, label: `${q.text.slice(0, 120)}: ${detail}` });
    } else if (q.category === "eligibility" && q.assessment !== "confirmed_unmet") {
      out.push({ id: q.id, text: q.text, category: q.category, assessment: "unresolved", label: `${q.text.slice(0, 120)}: unresolved, a résumé cannot show it; confirm it yourself` });
    }
  }
  return out;
}

/**
 * overall-v2 = round(0.4 · qualification match + 0.6 · HM v3). Withheld when the qualification match is unavailable or the
 * HM review is missing, stale or failed. File compatibility is never an input. Blocking conditions never change the number.
 */
export function overallScoreV2(qualification: { score: number | null; status: "assessed" | "unavailable"; reason: string | null }, hiring: { score: number | null; state: AnalysisState }, blocking: BlockingCondition[]): OverallScoreV2 {
  const weights = { id: OVERALL_WEIGHTS_V2.id, ats: OVERALL_WEIGHTS_V2.ats, hiring: OVERALL_WEIGHTS_V2.hiring };
  const badge = blocking.length ? `${blocking.length} blocking issue${blocking.length === 1 ? "" : "s"}` : null;
  const missing = [
    qualification.status !== "assessed" || qualification.score === null ? "qualification alignment could not be assessed" : null,
    hiring.state !== "current" || hiring.score === null ? `Hiring Manager Review ${hiring.state === "missing" ? "not run for this version" : hiring.state}` : null,
  ].filter(Boolean);
  if (missing.length) return { score: null, status: "incomplete", reason: `Overall unavailable: ${missing.join("; ")}.`, weights, blocking, badge };
  return { score: Math.round(weights.ats * qualification.score! + weights.hiring * hiring.score!), status: "complete", reason: null, weights, blocking, badge };
}

/** The verdict after the blocking conditions: never "ready" (or "ready after fixes") while one holds. */
export function forceVerdict<V extends { status: "ready" | "ready_after_fixes" | "not_ready"; reviewerStatus: "ready" | "ready_after_fixes" | "not_ready"; forcedBy: string[] }>(v: V, blocking: BlockingCondition[]): V {
  return blocking.length ? { ...v, status: "not_ready", forcedBy: blocking.map((b) => b.label) } : { ...v, status: v.reviewerStatus, forcedBy: [] };
}

// ---------------------------------------------------------------------------
// M18C.4 — Independent ATS Readiness Policy (never replaces 0.4/0.6 overall)
// ---------------------------------------------------------------------------

export type PolicyDimensionStatus = "strong" | "acceptable" | "weak" | "blocked" | "unknown";

export interface AtsReadinessPolicyInput {
  machineReadable: boolean;
  eligibilityBlocked: boolean;
  requiredCoveragePct: number | null;
  preferredCoveragePct: number | null;
  supportedTerminologyPct: number | null;
  evidenceUtilizationRatio: number | null;
  hiringScore: number | null;
  unexplainedMaterialLoss?: boolean;
}

export interface AtsReadinessPolicyResult {
  dimensions: {
    machineReadability: PolicyDimensionStatus;
    confirmedEligibility: PolicyDimensionStatus;
    requiredCoverage: PolicyDimensionStatus;
    preferredCoverage: PolicyDimensionStatus;
    supportedTerminology: PolicyDimensionStatus;
    evidenceStrength: PolicyDimensionStatus;
    hiringQuality: PolicyDimensionStatus;
  };
  /** True when hiring quality is strong (>=80) while required ATS coverage or utilization is weak (<65 / <0.7). */
  concealedAtsWeakness: boolean;
  /** Internal aspirational quality target (~90%+ on both ATS and HM for strong matches), not an employer threshold. */
  meetsAspirationalTarget: boolean;
  warnings: string[];
  note: string;
}

const band = (v: number | null, strongAt = 90, okAt = 70): PolicyDimensionStatus =>
  v === null ? "unknown" : v >= strongAt ? "strong" : v >= okAt ? "acceptable" : "weak";

/**
 * Evaluates ATS and hiring-manager readiness independently so a high HM score
 * can never conceal weak ATS coverage. Does not modify `overallScoreV2`.
 */
export function atsReadinessPolicy(i: AtsReadinessPolicyInput): AtsReadinessPolicyResult {
  const dimensions = {
    machineReadability: i.machineReadable ? ("strong" as const) : ("blocked" as const),
    confirmedEligibility: i.eligibilityBlocked ? ("blocked" as const) : ("strong" as const),
    requiredCoverage: band(i.requiredCoveragePct, 90, 65),
    preferredCoverage: band(i.preferredCoveragePct, 80, 50),
    supportedTerminology: band(i.supportedTerminologyPct, 85, 60),
    evidenceStrength: i.evidenceUtilizationRatio === null ? ("unknown" as const) : i.evidenceUtilizationRatio >= 0.85 ? ("strong" as const) : i.evidenceUtilizationRatio >= 0.7 ? ("acceptable" as const) : ("weak" as const),
    hiringQuality: band(i.hiringScore, 90, 75),
  };
  const warnings: string[] = [];
  if (!i.machineReadable) warnings.push("Machine readability failed: fix PDF/DOCX extraction before submitting.");
  if (i.eligibilityBlocked) warnings.push("Confirmed eligibility blocker: review posting requirements.");
  const concealedAtsWeakness =
    (i.hiringScore ?? 0) >= 80 &&
    (dimensions.requiredCoverage === "weak" || dimensions.evidenceStrength === "weak");
  if (concealedAtsWeakness) {
    warnings.push("High hiring-manager score is masking weak supported ATS coverage or omitted master evidence.");
  }
  if (i.unexplainedMaterialLoss) {
    warnings.push("Unexplained material evidence loss detected relative to the previous version; review dropped accomplishments before submitting.");
  }
  const meetsAspirationalTarget =
    i.machineReadable &&
    !i.eligibilityBlocked &&
    !i.unexplainedMaterialLoss &&
    (i.requiredCoveragePct ?? 0) >= 90 &&
    (i.hiringScore ?? 0) >= 90;
  return {
    dimensions,
    concealedAtsWeakness,
    meetsAspirationalTarget,
    warnings,
    note: "Aspirational ~90%+ targets are internal quality benchmarks for strong matches, not guaranteed employer ATS thresholds.",
  };
}
