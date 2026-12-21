/**
 * What the owner actually sees of a complete application snapshot in the binary review (Telegram v2 panel).
 *
 * A3: approval may confirm a field mapping only when the review DISPLAYED that question together with its exact
 * proposed answer. Routine answers (matched by deterministic rules from verified facts) may be summarised; answers
 * whose field meaning was inferred (knowledge base, semantic matcher, AI) and legal answers from the Application
 * Profile are always listed first and in full. A line that had to be truncated does not count as displayed.
 *
 * The renderer and the confirmation step both call `reviewAnswerLines`, so "displayed" is computed, not assumed.
 */
import type { SnapshotAnswer } from "./snapshot";

export const REVIEW_MAX_ROUTINE = 8;
/** More inferred answers than this cannot all be reviewed in one message: the excess goes back to the owner. */
export const REVIEW_MAX_INFERRED = 12;
export const REVIEW_LABEL_MAX = 140;
export const REVIEW_VALUE_MAX = 140;

export const isInferredAnswer = (a: SnapshotAnswer) => !!a.category || !!a.resolution;

const show = (v: string | boolean) => (typeof v === "boolean" ? (v ? "Yes" : "No") : String(v));

function tag(a: SnapshotAnswer): string {
  if (a.category === "work_authorization") return " (work authorization, from your Application Profile)";
  if (a.category === "sponsorship") return " (sponsorship, from your Application Profile)";
  if (a.resolution?.stage === "ai") return ` (identified by AI as ${a.resolution.canonicalId})`;
  if (a.resolution?.stage === "knowledge") return ` (saved mapping: ${a.resolution.canonicalId})`;
  if (a.resolution?.stage === "semantic") return ` (recognised as ${a.resolution.canonicalId})`;
  return "";
}

export interface ReviewRendering {
  lines: string[];
  /** Inferred or legal answers shown in full (label and value untruncated). */
  displayedInferred: SnapshotAnswer[];
  /** Routine answers summarised as "…and N more". */
  hiddenRoutine: number;
}

export function reviewAnswerLines(answers: SnapshotAnswer[]): ReviewRendering {
  const inferred = answers.filter(isInferredAnswer);
  const routine = answers.filter((a) => !isInferredAnswer(a));
  const lines: string[] = [];
  const displayedInferred: SnapshotAnswer[] = [];
  if (inferred.length) lines.push("  Please check (ProRez inferred what these questions mean):");
  for (const a of inferred.slice(0, REVIEW_MAX_INFERRED)) {
    const label = a.label.length > REVIEW_LABEL_MAX ? `${a.label.slice(0, REVIEW_LABEL_MAX - 1)}…` : a.label;
    const raw = show(a.value);
    const value = raw.length > REVIEW_VALUE_MAX ? `${raw.slice(0, REVIEW_VALUE_MAX - 1)}…` : raw;
    lines.push(`  • ${label}: ${value}${tag(a)}`);
    if (label === a.label && value === raw) displayedInferred.push(a);
  }
  for (const a of routine.slice(0, REVIEW_MAX_ROUTINE)) {
    lines.push(`  • ${a.label.slice(0, 50)}: ${show(a.value).slice(0, 60)}`);
  }
  const hiddenRoutine = Math.max(0, routine.length - REVIEW_MAX_ROUTINE);
  if (hiddenRoutine) lines.push(`  • …and ${hiddenRoutine} more answer(s) from your verified profile in ProRez.`);
  return { lines, displayedInferred, hiddenRoutine };
}
