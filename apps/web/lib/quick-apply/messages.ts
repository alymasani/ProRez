/**
 * Quick Apply Telegram texts and keyboards. Pure.
 *
 * Wording rules: ProRez scores are internal estimates, never the employer's ATS ranking or a hiring probability;
 * a score is shown only when the review belongs to the current version; no percentages of progress or time
 * estimates; "nothing is submitted" is stated wherever an action could be mistaken for applying.
 */
import { reviewAnswerLines } from "./m21/review";
import { displayEmployerName } from "../jobs/employer-display";
import type { InlineKeyboard } from "../telegram/api";
import { packageCallback, startCallback, type PackageAction } from "./callbacks";
import type { LetterMode } from "./config";
import type { Concern } from "./preflight";
import type { PackageView, Stage } from "./service";
import { assistLabel, readAssist } from "./assist";
import { m21AuthorizedApplyEnabled } from "./m21/config";
import { buildBinaryReviewSummary, readM21State } from "./m21/snapshot";

/** M21 Telegram panel summary lines (shown only when M21 preflight/snapshot state is present). */
export function m21PanelLines(p: PackageView["package"]): string[] {
  const m21 = readM21State(p);
  if (!m21?.snapshot && !m21?.execution) return [];
  const lines: string[] = [];
  const snap = m21.snapshot;
  if (snap) {
    const preflightStatus = !snap.preflight.postingOpen
      ? "posting closed"
      : !snap.preflight.portalSupported
        ? "unsupported portal (manual apply)"
        : snap.preflight.captchaPresent
          ? "CAPTCHA present (human submission required)"
          : snap.preflight.automatedSubmissionPermitted
            ? "portal ready"
            : snap.submissionReadiness.replace(/_/g, " ");
    lines.push(`Employer preflight: ${preflightStatus}.`);
    const profileCount = snap.answers.filter((a) => a.source === "profile").length;
    const bankCount = snap.answers.filter((a) => a.source === "answer_bank").length;
    const ownerCount = snap.answers.filter((a) => a.source === "owner").length;
    if (snap.answers.length > 0 || snap.disclosures.documentKinds.length > 0) {
      const parts = [
        profileCount ? `${profileCount} profile` : null,
        bankCount ? `${bankCount} Answer Bank` : null,
        ownerCount ? `${ownerCount} owner` : null,
      ].filter(Boolean);
      lines.push(
        `Prepared answers: ${snap.answers.length}${parts.length ? ` (${parts.join(", ")})` : ""} · Disclosures: ${snap.disclosures.documentKinds.join(" + ") || "none"}${snap.consentDecisions.length ? ` · Consents: ${snap.consentDecisions.length}` : ""}.`,
      );
      // Inferred and legal answers first and in full (A3): only these lines can confirm a field mapping on approval.
      lines.push(...reviewAnswerLines(snap.answers).lines);
    }
    if (snap.consentDecisions.length > 0) {
      lines.push(`Consents/attestations: ${snap.consentDecisions.slice(0, 4).map((c) => `${c.label.slice(0, 45)} (${c.decision.replace(/_/g, " ")})`).join("; ")}.`);
    }
    if (snap.authStatus !== "none") {
      lines.push(`Authentication status: ${snap.authStatus.replace(/_/g, " ")}.`);
    }
    if (snap.unresolvedQuestions.length > 0) {
      lines.push(`Unresolved questions (${snap.unresolvedQuestions.length}): ${snap.unresolvedQuestions.slice(0, 4).map((q) => q.label.slice(0, 50)).join("; ")}.`);
    }
    if (m21.authorization?.status === "authorized") {
      lines.push(`Application snapshot v${snap.snapshotVersion}: authorized (bound to exact documents and answers).`);
    } else if (m21AuthorizedApplyEnabled() && snap.submissionReadiness === "ready_for_approval") {
      lines.push("Binary review: tapping “Everything looks good” authorizes execution and submission on supported portals once auto-submit is enabled (document-only approval never submits).");
    }
  }
  if (m21.execution) {
    const label = m21.execution.outcome === "submitted"
      ? `Submitted (verified${m21.execution.receiptRef ? `, ref ${m21.execution.receiptRef}` : ""})`
      : m21.execution.outcome === "outcome_unknown"
        ? "Submission outcome uncertain — verify on the employer portal (auto-retry locked)"
        : m21.execution.outcome === "human_intervention_required"
          ? `Human action required (${m21.execution.reason})`
          : `Not submitted (${m21.execution.reason})`;
    lines.push(`Submission status: ${label}.`);
  }
  return lines;
}

const STAGE_TEXT: Record<Stage["status"], string> = {
  pending: "waiting", queued: "queued", running: "running", succeeded: "complete", failed: "failed", cancelled: "cancelled", skipped: "not requested", not_reviewed: "not reviewed for this version",
};
const VERDICT: Record<string, string> = { ready: "ready", ready_after_fixes: "ready after fixes", not_ready: "not ready" };

export function planText(input: { title: string; company: string; defaultMode: LetterMode; letterRequested: boolean; concerns: Concern[]; draftVersion: string | null; model: string }): string {
  const company = displayEmployerName(input.company);
  return [
    `Quick Apply · ${input.title} · ${company}`,
    "",
    "What happens if you start:",
    `1. A tailored résumé is written from your master evidence by ${input.model} (the same Resume Studio generation, fact guard and page fitting).`,
    "2. It gets the automatic ATS + hiring-manager review.",
    input.defaultMode === "with_letter" ? "3. A cover letter is written for that résumé and reviewed." : "3. No cover letter unless you choose one below.",
    "4. You review, then approve. ProRez never submits anything to the employer.",
    input.letterRequested ? "\nThe posting asks for a cover letter." : "",
    input.draftVersion ? `\nThis job already has résumé v${input.draftVersion}. You can reuse it (no new generation) or generate a new one.` : "",
    input.concerns.length ? `\nCheck before applying:\n${input.concerns.slice(0, 5).map((c) => `• ${c.label}: “${c.quote}”`).join("\n")}` : "",
  ].filter((l) => l !== "").join("\n");
}

export function planKeyboard(outboxId: string, defaultMode: LetterMode, hasDraft: boolean): InlineKeyboard {
  const withLetter = { text: `${defaultMode === "with_letter" ? "★ " : ""}Résumé + cover letter`, callback_data: startCallback(outboxId, true, false) };
  const resumeOnly = { text: `${defaultMode === "resume_only" ? "★ " : ""}Résumé only`, callback_data: startCallback(outboxId, false, false) };
  const rows = [defaultMode === "with_letter" ? [withLetter, resumeOnly] : [resumeOnly, withLetter]];
  if (hasDraft) rows.push([{ text: "Reuse existing résumé draft", callback_data: startCallback(outboxId, defaultMode === "with_letter", true) }]);
  return { inline_keyboard: rows };
}

function conciseStageFailureReason(detail: string | null): string {
  if (!detail) return "";
  if (/structural checks|placeholder|formatting risks/i.test(detail)) return " — validation check failed";
  if (/fact guard|unsupported|attribution/i.test(detail)) return " — evidence check failed";
  if (/timed out|timeout|rate limit|quota/i.test(detail)) return " — provider limit or timeout";
  return "";
}

function formatFailureBlock(error: string): string {
  const savedMarker = "The provider response was saved: retrying makes no new generation call while the inputs are unchanged.";
  const hasSaved = error.includes(savedMarker);
  const core = error.replace(savedMarker, "").trim();
  const lines = [`Failure: ${core.slice(0, 600)}`];
  if (hasSaved) {
    lines.push("Saved output available: “Retry failed step” reruns validation without a new generation call (while inputs are unchanged). Use “Regenerate…” only if you want a fresh draft.");
  }
  return `\n${lines.join("\n")}`;
}

export function progressText(v: PackageView): string {
  const p = v.package;
  const company = displayEmployerName(v.job.company);
  const head = p.status === "preparing" ? "Preparing application package" : p.status === "review_ready" ? "Application package ready for review" : p.status === "approved" ? "Application package approved" : p.status === "failed" ? "Application package could not be prepared" : p.status === "cancelled" ? "Application package cancelled" : p.status === "submitted" ? "Application recorded as submitted" : "Application package replaced";
  const lines = v.stages
    .filter((s) => !(s.status === "skipped" && s.id === "letter_review"))
    .map((s) => `• ${s.label}: ${STAGE_TEXT[s.status]}${s.detail && s.status !== "failed" ? ` (${s.detail})` : ""}${s.status === "failed" ? conciseStageFailureReason(s.detail) : ""}`);
  const failureDetail = p.status === "failed" && p.error
    ? formatFailureBlock(p.error)
    : (() => {
        const failedStage = v.stages.find((s) => s.status === "failed" && s.detail);
        return failedStage?.detail ? formatFailureBlock(failedStage.detail) : "";
      })();
  return [
    `${head}`,
    `${v.job.title} · ${company}`,
    "",
    ...lines,
    ...m21PanelLines(p),
    failureDetail,
    "",
    p.status === "submitted" ? "Submission recorded." : "Nothing is submitted to the employer.",
  ].filter((l, i, a) => !(l === "" && a[i - 1] === "")).join("\n");
}

const QUALITY_LABEL: Record<string, string> = { target_achieved: "target achieved", minimum_achieved: "minimum achieved", improvement_required: "improvement required", evidence_limited: "evidence limited", mandatory_unconfirmed: "mandatory requirement not confirmed", mandatory_missing: "mandatory qualification missing" };

export function readyText(v: PackageView): string {
  const p = v.package, s = v.scores;
  const docs = [v.resume ? `Résumé v${v.resume.version}${v.resume.approved ? " (approved)" : ""}` : "No résumé", p.letterMode === "resume_only" ? "no cover letter (résumé only)" : v.letter ? `cover letter v${v.letter.version}${v.letter.writtenFor ? ` written for résumé v${v.letter.writtenFor}` : ""}` : "cover letter: not available"].join(" · ");
  const assess = s.current
    ? [
        ...(typeof s.ats === "number" ? [`• ATS (deterministic): ${Math.round(s.ats)}%`] : []),
        `• Qualification match (provisional, full posting): ${s.qualification === null ? "unavailable" : `${Math.round(s.qualification)}%`}`,
        ...(typeof s.utilization === "number" ? [`• Evidence utilization: ${Math.round(s.utilization * 100)}% of what your record supports`] : []),
        `• Hiring-manager review: ${s.hiring === null ? "n/a" : `${Math.round(s.hiring)}%`}${s.verdict ? ` — verdict: ${VERDICT[s.verdict] ?? s.verdict}` : ""}`,
      ]
    : ["• Not assessed for this version yet."];
  if (s.current && s.quality) assess.push(`• Résumé quality gate: ${QUALITY_LABEL[s.quality.status] ?? s.quality.status}${s.quality.kept === "optimized" ? " (optimized draft)" : ""}${s.quality.limiting.length && s.quality.status !== "target_achieved" && s.quality.status !== "minimum_achieved" ? ` — limited by: ${s.quality.limiting.join(", ")}` : ""}${s.quality.omissions?.length && s.quality.status !== "target_achieved" ? ` — left off the page: ${s.quality.omissions.join(", ")}` : ""}`);
  if (p.letterMode === "with_letter") assess.push(`• Cover letter review: ${s.letter === null ? "not available" : `${Math.round(s.letter)}%`}`);
  return [
    p.status === "approved" ? "Application package approved" : "Application package ready for review",
    `${v.job.title} · ${displayEmployerName(v.job.company)}${v.job.locations ? ` · ${v.job.locations}` : ""}`,
    `Package ${p.status.replace("_", " ")} · revision ${p.revision}`,
    docs,
    "",
    "ProRez assessment (internal estimate — not the employer's ATS ranking or a hiring probability):",
    ...assess,
    "",
    v.blocking.length ? `Blocking:\n${v.blocking.map((b) => `• ${b}`).join("\n")}` : "Blocking issues: none",
    v.warnings.length ? `Warnings:\n${v.warnings.map((w) => `• ${w}`).join("\n")}` : "",
    v.risks.length ? `Gaps to check (not blocking):\n${v.risks.slice(0, 3).map((r) => `• ${r.length > 220 ? `${r.slice(0, 219)}…` : r}`).join("\n")}` : "",
    p.status === "approved" && readAssist(p) ? `Employer site: ${assistLabel(readAssist(p)!.state)}.` : "",
    ...m21PanelLines(p),
    v.stages.some((st) => st.status === "failed") ? `Failed steps: ${v.stages.filter((st) => st.status === "failed").map((st) => st.label.toLowerCase()).join(", ")} (retry keeps everything that succeeded).` : "",
    "",
    "Nothing has been sent to the employer.",
  ].filter((l, i, a) => l !== "" || a[i - 1] !== "").join("\n");
}

type Btn = { text: string; callback_data: string } | { text: string; url: string };

/** Package actions for the current state, bound to its revision and signed. */
export function packageKeyboard(v: PackageView, secret: Buffer, studioUrl: string | null): InlineKeyboard {
  const p = v.package;
  const cb = (text: string, a: PackageAction): Btn => ({ text, callback_data: packageCallback(a, p.id, p.revision, secret) });
  const rows: Btn[][] = [];
  if (studioUrl) rows.push([{ text: "Review in ProRez", url: studioUrl }]);
  if (p.status === "preparing") rows.push([cb("Status", "status"), cb("Cancel preparation", "cancel")]);
  if (p.status === "review_ready") rows.push([cb("Approve package", "approve"), cb("Send PDFs here", "documents")]);
  if (p.status === "approved") {
    const m21 = readM21State(p);
    const binary = m21?.snapshot ? buildBinaryReviewSummary(m21.snapshot) : null;
    if (m21AuthorizedApplyEnabled() && binary?.canApproveCompleteApplication && m21?.authorization?.status !== "authorized") {
      rows.push([cb("Everything looks good", "m21_approve"), cb("Needs improvement", "m21_needs_improvement")]);
    }
    rows.push([cb("Open employer application", "open_employer"), cb("Send PDFs here", "documents")], [cb("I submitted it", "submitted")]);
  }
  if (v.stages.some((s) => s.status === "failed") || p.status === "failed") rows.push([cb("Retry failed step", "retry")]);
  if (["review_ready", "approved", "failed"].includes(p.status)) rows.push([cb("Continue on desktop", "desktop"), cb("Regenerate…", "regenerate")]);
  return { inline_keyboard: rows };
}

export function confirmKeyboard(p: PackageView["package"], action: "regenerate_confirm" | "submitted_confirm", label: string, secret: Buffer): InlineKeyboard {
  return { inline_keyboard: [[{ text: label, callback_data: packageCallback(action, p.id, p.revision, secret) }, { text: "Keep as is", callback_data: packageCallback("status", p.id, p.revision, secret) }]] };
}

export function handoffText(v: PackageView, url: string | null): string {
  const docs = [v.resume ? `résumé v${v.resume.version}` : null, v.letter && v.package.letterMode === "with_letter" ? `cover letter v${v.letter.version}` : null].filter(Boolean).join(" and ");
  return [
    `Employer application · ${v.job.title} · ${displayEmployerName(v.job.company)}`,
    url ? "Open the button below. Telegram opens it in your browser (or its in-app browser on phones)." : "No verified application link is stored for this job. Open the posting from ProRez.",
    docs ? `Upload ${docs} (use “Send PDFs here” or download them from ProRez).` : "",
    "Opening the page is not applying. After you submit the employer's form, tap “I submitted it” to record it.",
  ].filter(Boolean).join("\n");
}
