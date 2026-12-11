/**
 * CL4: application package readiness. Pure; every state stays separate (approval, factual validity, review freshness,
 * reviewer verdict, the letter's requirement). Approval or export never overrides a reviewer verdict, and an optional
 * letter the owner chose not to send never blocks the package.
 */
import type { LetterRequirement } from "./letter-settings";

export type LetterPackageStatus =
  | "omitted" // the owner chose not to send one (optional letters only)
  | "missing" // none generated yet
  | "awaiting_review"
  | "blocked" // unsupported claims (fact-guard blocking) remain
  | "needs_confirmation" // "needs confirming" wording not yet confirmed or fixed
  | "draft" // valid, not approved
  | "approved_with_suggestions"
  | "approved";

export interface LetterPackageInput {
  requirement: LetterRequirement;
  letter: null | {
    approved: boolean;
    factual: { blocking: number; semantic: number };
    /** Semantic issues the owner confirmed at approval (they no longer count as unresolved). */
    semanticConfirmed?: number;
    review: { state: "current" | "stale" | "missing" | "running" | "failed"; verdict?: string | null; recommendations?: number };
  };
}

export interface LetterPackageState {
  status: LetterPackageStatus;
  /** True when this letter keeps the whole application package from being ready. */
  blocksPackage: boolean;
  /** The reviewer's own verdict, reported as-is (never replaced by approval). */
  verdict: string | null;
  message: string;
}

export function letterPackageState(input: LetterPackageInput): LetterPackageState {
  const { requirement, letter } = input;
  const included = requirement === "required" || (requirement === "optional" && !!letter);
  if (requirement === "omitted") return { status: "omitted", blocksPackage: false, verdict: null, message: "No cover letter will be sent with this application." };
  if (!letter) {
    return requirement === "required"
      ? { status: "missing", blocksPackage: true, verdict: null, message: "This posting asks for a cover letter and none has been written yet." }
      : { status: "missing", blocksPackage: false, verdict: null, message: "Optional: no cover letter yet. Mark it as not sent, or write one." };
  }
  const verdict = letter.review.state === "current" ? letter.review.verdict ?? null : null;
  const unresolvedSemantic = Math.max(0, letter.factual.semantic - (letter.approved ? letter.semanticConfirmed ?? 0 : 0));
  if (letter.factual.blocking > 0) return { status: "blocked", blocksPackage: included, verdict, message: `${letter.factual.blocking} unsupported claim(s) must be fixed or confirmed before this letter can be sent.` };
  if (unresolvedSemantic > 0) return { status: "needs_confirmation", blocksPackage: included, verdict, message: `${unresolvedSemantic} statement(s) need your confirmation (wording that may not match your records).` };
  if (!letter.approved) {
    if (letter.review.state === "running" || letter.review.state === "missing") return { status: "awaiting_review", blocksPackage: included, verdict, message: letter.review.state === "running" ? "The letter review is running." : "Not reviewed yet." };
    return { status: "draft", blocksPackage: included, verdict, message: "Factually valid; approve the version you want to send." };
  }
  const suggestions = letter.review.state === "current" ? letter.review.recommendations ?? 0 : 0;
  const freshness = letter.review.state === "stale" ? " The review is out of date for the current inputs." : "";
  return suggestions > 0
    ? { status: "approved_with_suggestions", blocksPackage: false, verdict, message: `Approved. ${suggestions} suggestion(s) remain open.${freshness}` }
    : { status: "approved", blocksPackage: false, verdict, message: `Approved.${freshness}` };
}
