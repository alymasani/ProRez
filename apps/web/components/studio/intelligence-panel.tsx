"use client";

/**
 * Resume Intelligence 2.0 panel. Presentation only: every number, state and edit
 * comes from lib/intelligence (contracts in docs/RESUME_INTELLIGENCE.md), so
 * this component can be replaced without touching the engines.
 */
import type { ContextualQualification, ContextualReport } from "@/lib/intelligence/ats-context";
import { useMemo, useState, type ReactNode } from "react";
import { AlertTriangle, CheckCircle2, ChevronDown, CircleDashed, Clock, XCircle } from "lucide-react";
import { ActionForm } from "@/components/action-form";
import { Badge } from "@/components/ui/badge";
import { studioAction } from "@/app/jobs/[jobId]/apply/actions";
import type { ResumeContent } from "@/lib/studio/content";
import type { ResumeIntelView } from "@/lib/intelligence/service";
import type { Recommendation } from "@/lib/intelligence/review";
import { QUALITY_MODES, QUALITY_MODE_LABEL, type QualityMode } from "@/lib/intelligence/config";
import { SCORE_NOTE } from "@/lib/intelligence/scoring";
import { formatModelAttribution } from "@/lib/studio/provider-meta";
import { Hidden } from "./bits";
import { useStudioLiveSync } from "./studio-live-sync";
import { ReviewFormatInput, useFormatStatus } from "./template-context";
import { SuggestionList } from "./suggestions";
import { VersionComparisonView } from "./version-comparison";
import { V3QualityGate, V3ScoreLines, V3Verdict } from "./intelligence-v3";

export const tone = (score: number | null) =>
  score === null ? "text-muted-foreground stroke-muted-foreground/40" : score >= 80 ? "text-emerald-700 dark:text-emerald-400 stroke-emerald-500" : score >= 60 ? "text-amber-700 dark:text-amber-400 stroke-amber-500" : "text-rose-700 dark:text-rose-400 stroke-rose-500";

export function Donut({ score, label }: { score: number | null; label: string }) {
  const r = 46, c = 2 * Math.PI * r;
  return (
    <div role="img" aria-label={score === null ? `${label}: not available` : `${label}: ${score} percent`} className="relative flex size-[104px] shrink-0 items-center justify-center">
      <svg viewBox="0 0 112 112" className="h-full w-full -rotate-90" aria-hidden="true">
        <circle cx="56" cy="56" r={r} fill="none" strokeWidth="8.5" className="stroke-muted" />
        {score !== null ? <circle cx="56" cy="56" r={r} fill="none" strokeWidth="8.5" strokeLinecap="round" strokeDasharray={c} strokeDashoffset={c * (1 - score / 100)} className={tone(score)} /> : null}
      </svg>
      <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center text-center">
        <span className={`font-mono text-[22px] font-bold leading-none tabular-nums ${tone(score)}`}>{score === null ? "—" : `${score}%`}</span>
        <span className="mt-1 text-[9.5px] font-semibold tracking-[0.08em] text-muted-foreground uppercase">Overall</span>
      </div>
    </div>
  );
}

export const STATUS_ICON = {
  pass: <CheckCircle2 className="size-3.5 text-emerald-600" aria-hidden="true" />,
  warn: <AlertTriangle className="size-3.5 text-amber-600" aria-hidden="true" />,
  fail: <XCircle className="size-3.5 text-rose-600" aria-hidden="true" />,
  pending: <CircleDashed className="size-3.5 text-muted-foreground" aria-hidden="true" />,
  unavailable: <CircleDashed className="size-3.5 text-muted-foreground" aria-hidden="true" />,
} as const;

export const STATE_LABEL = { current: "Current", stale: "Stale", running: "Running…", failed: "Failed", missing: "Not run" } as const;
export const STATE_VARIANT = { current: "success", stale: "warning", running: "outline", failed: "danger", missing: "outline" } as const;

export function Section({ title, sub, children, open = false }: { title: string; sub?: string; children: React.ReactNode; open?: boolean }) {
  return (
    <details open={open} className="group rounded-md border border-border/80 bg-card/70 p-2.5 text-xs">
      <summary className="flex cursor-pointer list-none items-center justify-between gap-2 [&::-webkit-details-marker]:hidden">
        <span className="min-w-0"><span className="font-semibold text-foreground">{title}</span>{sub ? <span className="ml-1.5 text-muted-foreground">{sub}</span> : null}</span>
        <ChevronDown className="size-3.5 shrink-0 text-muted-foreground transition-transform group-open:rotate-180" aria-hidden="true" />
      </summary>
      <div className="mt-2 space-y-2 border-t border-border/60 pt-2">{children}</div>
    </details>
  );
}

export function ModeSelect({ value, onChange, labels, modes = QUALITY_MODES }: { value: QualityMode; onChange: (m: QualityMode) => void; labels?: Partial<Record<QualityMode, string>>; modes?: readonly QualityMode[] }) {
  return (
    <label className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
      Quality
      <select name="mode" value={value} onChange={(e) => onChange(e.target.value as QualityMode)} className="rounded-md border border-input bg-background px-1.5 py-1 text-[11px] text-foreground">
        {modes.map((m) => <option key={m} value={m}>{labels?.[m] ?? QUALITY_MODE_LABEL[m]}</option>)}
      </select>
    </label>
  );
}

const SUBMISSION_VARIANT = { ready: "success", ready_after_fixes: "warning", not_ready: "danger", blocked: "danger", stale: "warning", assessing: "outline", not_assessed: "outline", checks_only: "outline" } as const;

/** Headline plus the independent states it was built from (approval, export, technical checks, assessment, reviewer). */
export function SubmissionSummary({ s }: { s: NonNullable<ResumeIntelView["readiness"]["submission"]> }) {
  return (
    <div className="space-y-1" data-testid="submission-state" data-status={s.status}>
      <p><Badge variant={SUBMISSION_VARIANT[s.status]}>{s.label}</Badge> <span className="text-muted-foreground">{s.detail}</span></p>
      <p className="flex flex-wrap gap-x-3 gap-y-0.5 text-[10.5px] text-muted-foreground" data-testid="submission-facts">
        <span>Approved: {s.approved ? "yes" : "no"}</span>
        <span>Exported: {s.exported ? "yes" : "no"}</span>
        <span>Technical checks: {s.technical}</span>
        <span>Assessment: {s.assessment}</span>
        <span>Reviewer: {s.reviewer ? s.reviewer.replace(/_/g, " ") : "none"}</span>
        <span>Hard blockers: {s.hardBlockers}</span>
        {s.risks ? <span>Qualification risks: {s.risks}</span> : null}
      </p>
      {s.approved || s.exported ? <p className="text-[10.5px] text-muted-foreground">Approving or exporting records your choice; it does not change the assessment.</p> : null}
    </div>
  );
}

interface ScoreItem { id: string; label: string; value: number | null; meaning: string; min?: number }

/** The three scores as rings. Hover, focus or tap one to read what it measures; the text floats, so nothing moves. */
function ScoreRings({ items }: { items: ScoreItem[] }) {
  const [open, setOpen] = useState<string | null>(null);
  const shown = items.find((i) => i.id === open);
  const r = 42, c = 2 * Math.PI * r;
  return (
    <div className="relative" onMouseLeave={() => setOpen(null)} onKeyDown={(e) => { if (e.key === "Escape") setOpen(null); }}>
      <div className="grid grid-cols-3 gap-2">
        {items.map((i) => {
          const angle = ((i.min ?? 0) / 100) * 2 * Math.PI;
          return (
            <button
              key={i.id} type="button" aria-label={`${i.label}: ${i.value === null ? "not scored" : `${i.value} percent`}${i.min ? `, minimum ${i.min} percent` : ""}`} aria-describedby={`score-${i.id}`}
              onMouseEnter={() => setOpen(i.id)} onFocus={() => setOpen(i.id)} onBlur={() => setOpen(null)} onClick={() => setOpen(i.id)}
              className="flex min-w-0 cursor-help flex-col items-center rounded-lg px-1 py-1.5 outline-none hover:bg-muted/50 focus-visible:ring-2 focus-visible:ring-ring"
            >
              <span className="relative flex aspect-square w-full max-w-[92px] items-center justify-center">
                <svg viewBox="0 0 100 100" className="absolute inset-0 size-full -rotate-90" aria-hidden="true">
                  <circle cx="50" cy="50" r={r} fill="none" strokeWidth="8" className="stroke-muted" />
                  {i.value ? <circle cx="50" cy="50" r={r} fill="none" strokeWidth="8" strokeLinecap="round" strokeDasharray={c} strokeDashoffset={c * (1 - i.value / 100)} className={tone(i.value)} /> : null}
                  {i.min ? <line x1={50 + 35 * Math.cos(angle)} y1={50 + 35 * Math.sin(angle)} x2={50 + 49 * Math.cos(angle)} y2={50 + 49 * Math.sin(angle)} strokeWidth="2.5" className="stroke-foreground" /> : null}
                </svg>
                <span className="text-[19px] font-semibold tabular-nums text-foreground">{i.value === null ? "—" : `${i.value}%`}</span>
              </span>
              <span className="mt-1.5 text-center text-[12.5px] leading-tight font-medium text-foreground">{i.label}</span>
              <span className="mt-0.5 text-center text-[11px] leading-tight text-muted-foreground">{i.value === null ? "Not scored" : i.min ? (i.value < i.min ? `Below the ${i.min}% minimum` : `Meets the ${i.min}% minimum`) : ""}</span>
              <span id={`score-${i.id}`} className="sr-only">{i.meaning}</span>
            </button>
          );
        })}
      </div>
      {shown ? <div role="tooltip" className="pointer-events-none absolute inset-x-0 top-full z-20 mt-1 rounded-md border border-border bg-popover p-2.5 text-[12.5px] leading-snug text-popover-foreground shadow-md"><span className="font-medium">{shown.label}.</span> {shown.meaning}</div> : null}
    </div>
  );
}

/**
 * Top to bottom: how this version does, what to change (the review's suggestions, an AI proposal and the owner's own
 * request in one place), and the full report for anyone who wants the numbers behind it.
 */
export function IntelligencePanel({ intel, content, applicationId, versionId, version, codexUnavailable, proposal, ask }: {
  intel: ResumeIntelView; content: ResumeContent; applicationId: string; versionId: string; version: string; codexUnavailable: string | null;
  /** AI edits waiting for a decision. */
  proposal?: ReactNode;
  /** The owner's own request to the AI. */
  ask?: ReactNode;
}) {
  const [mode, setMode] = useState<QualityMode>(intel.defaultMode);
  const { trackFromActionResult, liveStatuses } = useStudioLiveSync();
  const formatStatus = useFormatStatus();
  const review = intel.review;
  const shown = review ?? intel.stale?.result ?? null;
  const recs: Recommendation[] = useMemo(() => review?.recommendations ?? [], [review]);
  const impacts = review?.impacts;
  const codexBlocked = mode !== "quick" && !!codexUnavailable;
  const ats = intel.ats;
  const submission = intel.readiness.submission ?? null;
  const liveStatus = intel.run?.id ? (liveStatuses[intel.run.id] ?? intel.run.status) : (intel.run?.status ?? null);
  const badge: { label: string; variant: "success" | "warning" | "outline" | "danger" } =
    intel.state === "running"
      ? liveStatus === "queued"
        ? { label: "Queued", variant: "outline" }
        : { label: "Running…", variant: "outline" }
      : intel.state === "current"
        ? { label: STATE_LABEL.current, variant: STATE_VARIANT.current }
        : intel.state === "stale"
          ? { label: STATE_LABEL.stale, variant: STATE_VARIANT.stale }
          : intel.state === "failed"
            ? { label: STATE_LABEL.failed, variant: STATE_VARIANT.failed }
            : liveStatus === "cancelled"
              ? { label: "Cancelled", variant: "outline" }
              : liveStatus === "skipped"
                ? { label: "Skipped", variant: "outline" }
                : { label: STATE_LABEL.missing, variant: STATE_VARIANT.missing };
  const noticeKey = `${versionId}:${intel.state}:${intel.checkId ?? ""}:${intel.run?.id ?? ""}:${liveStatus ?? ""}`;
  const reviewDisabled = codexBlocked
    ? codexUnavailable!
    : intel.state === "running"
      ? (liveStatus === "queued" ? "A review is already queued." : "A review is already running.")
      : formatStatus.saving
        ? "Saving format change…"
        : false;
  const v3 = intel.v3 ?? null;
  const reviewSubmit = v3 && intel.state === "failed" ? "Retry review" : intel.state === "current" || intel.state === "stale" || intel.state === "failed" || intel.runIssue ? "Re-run review" : "Run review";

  const atsScore = v3?.deterministicAts?.score ?? (v3 ? null : ats.score);
  const reviewing = intel.state === "running";

  return (
    <section aria-label="Resume intelligence" className="min-w-0 space-y-6">
      <div className="space-y-3.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-[15px] font-semibold tracking-[-0.01em] text-foreground">How v{version} scores</h3>
          <Badge variant={badge.variant}>{badge.label}</Badge>
        </div>
        <ScoreRings items={[
          { id: "ats", label: "ATS", value: atsScore, min: v3?.deterministicAts?.min, meaning: "Can software read it, and does it cover the skills the posting names? The line on the ring marks your minimum." },
          { id: "hiring", label: "Hiring manager", value: review?.hiring.score ?? null, meaning: review ? "Would a person reading it want to interview you?" : reviewing ? "The review is running. This fills in when it finishes." : "Run the review to get this score." },
          ...(v3 ? [{ id: "match", label: "Match to the posting", value: v3.qualification.status === "assessed" ? v3.qualification.score : null, meaning: "How much of what they ask for this page shows. Wording alone cannot raise it past what you have done." }] : []),
        ]} />
        <p className="text-[12.5px] text-muted-foreground">
          {intel.pages.count > intel.pages.target ? `Runs to ${intel.pages.count} pages; the limit is ${intel.pages.target}.` : `Fills ${Math.round(intel.pages.fill * 100)}% of ${intel.pages.target === 1 ? "the page" : "the pages"}${intel.pages.fillStatus === "underfilled" ? ", so there is room for more" : ""}.`}
        </p>
        <div>
          {intel.stale && !intel.stale.detail ? <p className="text-[11.5px] text-muted-foreground">The last review is out of date: {intel.stale.reason}.</p> : null}
          {intel.stale?.detail && intel.state === "stale" ? (
            <p role="status" className="mt-1 rounded border border-amber-500/40 bg-amber-500/10 p-1.5 text-[11px] text-amber-900 dark:text-amber-200">
              {intel.stale.detail}
            </p>
          ) : null}
          {intel.runIssue && intel.state !== "running" && (!intel.stale?.detail || intel.state !== "stale") ? (
            <p role="alert" className="mt-1 rounded border border-amber-500/40 bg-amber-500/10 p-1.5 text-[11px] text-amber-900 dark:text-amber-200">
              {intel.runIssue.message}
            </p>
          ) : null}
          {intel.autoReview ? (
            <p role="status" className="mt-1 text-[11px] text-muted-foreground">
              Automatic review after {intel.autoReview.trigger.replace(/_/g, " ")} ({liveStatus === "running" ? "running" : "queued"} {new Date(intel.autoReview.queuedAt).toLocaleTimeString()}). {intel.state === "running" ? "Results will appear here automatically when finished." : ""}
            </p>
          ) : null}
          {!intel.autoReview && intel.state === "running" ? (
            <p role="status" className="mt-1 text-[11px] text-muted-foreground">
              {liveStatus === "queued" ? "Review queued for the background worker. Results will appear automatically when it completes." : "Review in progress. Results will appear automatically when it completes."}
            </p>
          ) : null}
          {liveStatus === "cancelled" && intel.state !== "running" ? (
            <p role="status" className="mt-1 text-[11px] text-muted-foreground">
              The previous review was cancelled before it finished. Run the review again when ready.
            </p>
          ) : null}
          {liveStatus === "skipped" && intel.state !== "running" ? (
            <p role="status" className="mt-1 text-[11px] text-muted-foreground">
              Automatic review was skipped{intel.run?.skippedReason ? ` (${intel.run.skippedReason})` : ""}. Run a manual review if you want to score this version.
            </p>
          ) : null}
          {intel.state === "failed" && intel.error ? <p role="alert" className="mt-1 text-[11px] text-rose-700 dark:text-rose-300">{v3 ? "Review failed — retry review" : "The review failed"}: {intel.error} Your document was saved and is unchanged; {v3 ? "retrying reruns only the review, never the generation." : "run the review again when ready."}</p> : null}
        </div>
        <ActionForm
          action={studioAction}
          submit={reviewSubmit}
          successText="Queued. The review usually takes 1–3 minutes; it does not change your résumé."
          disabled={reviewDisabled}
          onSuccess={trackFromActionResult}
          clearNoticeKey={noticeKey}
        >
          <Hidden values={{ intent: "intel_review", applicationId, artifactId: versionId, mode }} />
          <ReviewFormatInput />
        </ActionForm>
      </div>

      <div className="border-t border-border pt-5" aria-label="Suggested changes" role="group">
        <h3 className="text-[15px] font-semibold tracking-[-0.01em] text-foreground">Suggested changes</h3>
        {proposal}
        {proposal ? null : !review ? (
          <p className="mt-1 text-[12.5px] text-muted-foreground">{reviewing ? "Suggestions appear here when the review finishes." : intel.stale ? "The résumé changed since the last review. Run it again to get suggestions that fit this version." : "Run the review to get suggestions."}</p>
        ) : !recs.length ? (
          <p className="mt-1 text-[12.5px] text-muted-foreground">Nothing left that your record supports and that would improve this version.</p>
        ) : (
          <>
            <p className="mt-1 text-[12.5px] text-muted-foreground">Open one to see the edit and why it helps. Tick the ones you want.</p>
            <SuggestionList key={`${versionId}:${intel.checkId}`} recs={recs} content={content} impacts={impacts} checkId={intel.checkId} version={version} onApplied={trackFromActionResult} />
          </>
        )}
      {intel.applied ? (
        <div className="space-y-1.5 mt-3 border-t border-border/70 pt-3 text-[12px]">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span>Changed in this version: {intel.applied.titles.join("; ")}.</span>
            <ActionForm action={studioAction} submit="Undo (restore previous version)" successText="Restored as a new version (no review is run automatically for a restore).">
              <Hidden values={{ intent: "restore", kind: "resume", versionId: intel.applied.fromVersionId }} />
            </ActionForm>
          </div>
          {intel.applied.recommendationIds && intel.applied.recommendationIds.length > 1 ? (
            <details>
              <summary className="cursor-pointer">Revert a single change</summary>
              <p className="text-muted-foreground">Rebuilds this version from v{intel.comparison?.baseline.version ?? "the previous one"} with the other changes. Only possible while this is the newest version, so later edits are never lost.</p>
              <ul className="mt-1 space-y-1">{intel.applied.recommendationIds.map((rid, i) => (
                <li key={rid} className="flex flex-wrap items-center justify-between gap-2"><span>{intel.applied!.titles[i] ?? rid}</span>
                  <ActionForm action={studioAction} submit="Revert this change" successText="Reverted as a new version; run the review to measure it.">
                    <Hidden values={{ intent: "intel_revert", versionId, rec: rid }} />
                  </ActionForm>
                </li>))}
              </ul>
            </details>
          ) : null}
        </div>
      ) : null}

        {ask}
      </div>

      <details className="group/r border-t border-border pt-4" data-testid="full-report">
        <summary className="flex cursor-pointer list-none items-center justify-between gap-2 rounded-sm text-[13px] font-medium text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring [&::-webkit-details-marker]:hidden">
          Full report
          <ChevronDown className="size-4 text-muted-foreground transition-transform group-open/r:rotate-180 motion-reduce:transition-none" aria-hidden="true" />
        </summary>
        <div className="mt-3 space-y-3">
          <p className="flex flex-wrap items-center gap-1.5 text-[11px] text-muted-foreground">
            {review ? (
              <span suppressHydrationWarning>
                <Clock className="mr-0.5 inline size-3" aria-hidden="true" />
                {new Date(review.createdAt).toLocaleString()} ·{" "}
                {formatModelAttribution({
                  provider: review.usage.provider,
                  model: review.usage.model ?? review.model.model,
                  effort: review.usage.effort ?? review.model.effort,
                  modelVerified: review.usage.modelVerified,
                  cached: review.usage.cache === "hit",
                  fallback: review.usage.fallback ?? null,
                }, "recorded")}
                {review.usage.provider === "codex" ? " (codex)" : ""}
              </span>
            ) : null}
            {intel.state === "running" && intel.run?.requestedModel ? (
              <span>
                Configured:{" "}
                {formatModelAttribution({
                  provider: intel.run.requestedModel.provider,
                  model: intel.run.requestedModel.model,
                  effort: intel.run.requestedModel.effort,
                }, "configured")}
              </span>
            ) : null}
            {intel.stale ? <span>Last review {intel.stale.fromVersion ? `of v${intel.stale.fromVersion} ` : ""}is stale: {intel.stale.reason}.</span> : null}
          </p>
          <ModeSelect value={mode} onChange={setMode} labels={intel.modeLabels} modes={QUALITY_MODES.filter((m) => m === mode || !/gemini/i.test(intel.modeLabels[m]))} />
      <div className="flex flex-wrap items-center gap-4">
        <div className="relative"><Donut score={intel.overall.score} label="Overall Resume Score" />{v3?.blocking.length ? <span data-testid="v3-blocking-badge" className="absolute -right-1 -top-1 rounded-full bg-rose-600 px-1.5 py-0.5 text-[9.5px] font-semibold text-white">blocking</span> : null}</div>
        <div className="min-w-0 flex-1 space-y-1.5 text-xs">
          {v3 ? <V3ScoreLines v3={v3} /> : <div className="flex items-baseline justify-between gap-2"><span className="font-medium">ATS Compatibility</span><span className={`font-mono font-semibold tabular-nums ${tone(ats.score)}`}>{ats.score === null ? "—" : `${ats.score}%`}</span></div>}
          <div className="flex items-baseline justify-between gap-2"><span className="font-medium">Hiring Manager Review</span><span className={`font-mono font-semibold tabular-nums ${tone(review?.hiring.score ?? null)}`}>{review ? `${review.hiring.score}%` : intel.state === "running" ? (liveStatus === "queued" ? "queued…" : "running…") : "—"}</span></div>
          <div className="flex items-baseline justify-between gap-2"><span className="font-medium">Pages</span><span className={`font-mono tabular-nums ${intel.pages.count > intel.pages.target ? "text-rose-700 dark:text-rose-300" : ""}`}>{intel.pages.count} / {intel.pages.target} <span className="text-muted-foreground">({intel.pages.basis === "estimated" && intel.state === "running" ? "estimate; the running review measures it" : intel.pages.basis})</span></span></div>
          <div className="flex items-baseline justify-between gap-2"><span className="font-medium">Page used</span><span className={`font-mono tabular-nums ${intel.pages.fillStatus === "underfilled" ? "text-amber-700 dark:text-amber-300" : ""}`}>{Math.round(intel.pages.fill * 100)}% <span className="text-muted-foreground">({intel.pages.fillBasis === "measured" ? "measured on the rendered PDF" : intel.state === "running" ? "estimate; the running review measures it" : "estimate"}{intel.pages.fillStatus === "underfilled" ? "; underfilled" : ""})</span></span></div>
          {intel.overall.reason ? <p className="text-[11px] text-muted-foreground">Overall score withheld: {intel.overall.reason}</p> : null}
          <p className="text-[10.5px] text-muted-foreground">{SCORE_NOTE} Overall = {Math.round(intel.overall.weights.ats * 100)}% {v3 ? "Qualification match" : "ATS"} + {Math.round(intel.overall.weights.hiring * 100)}% Hiring Manager Review.{v3 ? " Qualification match and Overall are provisional (calibration not yet validated); the requirement-level findings and recommendations are the primary output." : ""}</p>
          {intel.configuredModels?.[mode] ? (
            <p className="text-[10.5px] text-muted-foreground">
              Models ({mode}): Review {intel.configuredModels[mode].hiringReview.label} · Contextual ATS {intel.configuredModels[mode].atsContext.label} · Writer {intel.configuredModels[mode].generate.label}
            </p>
          ) : null}
        </div>
      </div>

      {intel.comparison ? (
        <Section title="Compared with the previous reviewed version" sub={intel.comparison.pending ? "pending" : `v${intel.comparison.baseline.version ?? "?"} → v${version}`}>
          <VersionComparisonView c={intel.comparison} />
        </Section>
      ) : null}

      {v3?.qualityGate ? <V3QualityGate gate={v3.qualityGate} atsNow={v3.deterministicAts} /> : null}
      {v3 ? <V3Verdict v3={v3} /> : null}

      {/* Readiness is separate from the score; approval and export never change the headline. */}
      <Section title="Readiness" sub={submission ? submission.label.toLowerCase() : intel.readiness.ready ? "technical checks pass" : "not ready"}>
        {submission ? <SubmissionSummary s={submission} /> : null}
        <ul className="space-y-1">
          {intel.readiness.checks.map((c) => <li key={c.id} className="flex gap-1.5"><span className="mt-0.5">{STATUS_ICON[c.status]}</span><span><span className="font-medium">{c.label}:</span> <span className="text-muted-foreground">{c.detail}</span></span></li>)}
        </ul>
        {intel.readiness.qualificationGaps.length ? (
          <div className="rounded border border-amber-500/40 bg-amber-500/10 p-2">
            <p className="font-medium">Mandatory qualifications with no supporting evidence in your records ({intel.readiness.qualificationGaps.length})</p>
            <p className="text-muted-foreground">No evidence in your records is not proof you lack them. Add real evidence to your master record if you have it; these never become résumé claims automatically.</p>
            <ul className="mt-1 list-disc pl-4">{intel.readiness.qualificationGaps.map((g) => <li key={g}>{g}</li>)}</ul>
          </div>
        ) : null}
      </Section>

      <Section title={v3 ? "Qualification and file details" : "ATS Compatibility"} sub={ats.score === null ? "not scored" : `${ats.score}% · ${ats.basis.replace(/_/g, " ")} · confidence ${ats.confidence}`}>
        <p className="text-[11px] text-muted-foreground">{ats.note} <span className="font-mono">({ats.rubric.id})</span></p>
        {"contextual" in ats && ats.contextual ? (
          <p className="text-[11px] text-muted-foreground">
            Requirements interpreted by {(ats as ContextualReport).contextual.model}{(ats as ContextualReport).contextual.reusedInterpretation ? " (reused; evidence relationships refreshed)" : ""} and validated by code
            {(() => { const v = (ats as ContextualReport).contextual.validation; const n = v.droppedMatches + v.downgraded + v.ungrounded; return n ? `: ${v.downgraded} match(es) downgraded, ${v.droppedMatches} dropped, ${v.ungrounded} requirement(s) not found in the posting (not scored)` : ""; })()}.
            {(ats as ContextualReport).contextual.unknownTechnologies.length ? ` Unrecognized or internal technologies: ${(ats as ContextualReport).contextual.unknownTechnologies.join(", ")}.` : ""}
          </p>
        ) : null}
        <ul className="space-y-1">
          {Object.entries(ats.categories).filter(([, c]) => c.weight > 0).map(([k, c]) => <li key={k} className="flex justify-between gap-2"><span>{c.label} <span className="text-muted-foreground">({c.weight}%) — {c.detail}{c.basis === "estimate" ? " (estimate)" : ""}</span></span><span className="font-mono tabular-nums">{c.score === null ? "n/a" : `${c.score}%`}</span></li>)}
        </ul>
        <Section title="Parsing, reading order and recognition checks" sub={`${ats.checks.filter((c) => c.status === "pass").length} pass · ${ats.checks.filter((c) => c.status === "unavailable").length} not run`}>
          <ul className="space-y-1">{ats.checks.map((c) => <li key={c.id} className="flex gap-1.5"><span className="mt-0.5">{STATUS_ICON[c.status]}</span><span><span className="font-medium">{c.label}</span> <span className="text-muted-foreground">{c.status === "unavailable" ? "not run — " : ""}{c.detail}</span></span></li>)}</ul>
          <p className="text-[10.5px] text-muted-foreground">Local parser checks only. Employer systems (Workday, Greenhouse, Lever, iCIMS…) were not tested and may behave differently.</p>
        </Section>
        <Section title="Qualifications" sub={`${ats.mandatory.length} mandatory · ${ats.preferred.length} preferred`}>
          {[["Mandatory", ats.mandatory], ["Preferred", ats.preferred], ["Eligibility (check yourself; not scored)", ats.eligibility]].map(([label, list]) => (list as typeof ats.mandatory).length ? (
            <div key={label as string}><p className="font-medium">{label as string}</p><ul className="space-y-0.5">{(list as typeof ats.mandatory).map((q) => <li key={q.id}><Badge variant={q.status === "satisfied" ? "success" : q.status === "partially_satisfied" || q.status === "ambiguous" ? "warning" : q.status === "not_applicable" ? "outline" : "danger"}>{q.status.replace(/_/g, " ")}</Badge> {q.text}{"level" in q && !(q as ContextualQualification).known ? <Badge variant="outline">unrecognized technology</Badge> : null}{q.resumeEvidence[0] ? <span className="block pl-2 text-muted-foreground">Shown by: “{q.resumeEvidence[0].slice(0, 120)}”</span> : null}{"hidden" in q && (q as ContextualQualification).hidden.length ? <span className="block pl-2 text-rose-700 dark:text-rose-300">Not readable in the rendered file: {(q as ContextualQualification).hidden.join("; ")}</span> : null}{"uncertainty" in q && (q as ContextualQualification).uncertainty ? <span className="block pl-2 text-muted-foreground">Uncertain: {(q as ContextualQualification).uncertainty}</span> : null}</li>)}</ul></div>
          ) : null)}
        </Section>
        {ats.missingSupported.length ? <Section title="Qualifications you have but do not show" sub={String(ats.missingSupported.length)}><ul className="list-disc pl-4">{ats.missingSupported.map((q) => <li key={q.id}>{q.text}<span className="block text-muted-foreground">Evidence (master record only; earns no score until shown): {q.masterEvidence.slice(0, 2).join(" / ")}</span>{"action" in q && (q as ContextualQualification).action ? <span className="block text-muted-foreground">Suggestion: {(q as ContextualQualification).action}</span> : null}</li>)}</ul></Section> : null}
        <Section title="Keywords" sub={`${ats.keywords.matched.length} shown · ${ats.keywords.missing.length} not shown`}>
          <p><span className="font-medium">Shown:</span> {ats.keywords.matched.join(", ") || "none"}</p>
          <p><span className="font-medium">Not shown (alternatives count once):</span> {ats.keywords.missing.join(", ") || "none"}</p>
          {ats.keywords.unsupported.length ? <p className="text-rose-700 dark:text-rose-300"><span className="font-medium">Claimed without evidence:</span> {ats.keywords.unsupported.join(", ")}</p> : null}
          {ats.formattingRisks.length ? <ul className="list-disc pl-4 text-amber-800 dark:text-amber-300">{ats.formattingRisks.map((f) => <li key={f}>{f}</li>)}</ul> : null}
        </Section>
      </Section>

      <Section title="Hiring Manager Review" sub={shown ? `${shown.hiring.score}%${review ? "" : " (stale)"} · ${shown.interpretation.roleFamily.replace(/_/g, " ")} · ${shown.interpretation.seniority.replace(/_/g, " ")}` : "not run"}>
        {shown ? (
          <>
            {!review ? <p className="rounded border border-amber-500/40 bg-amber-500/10 p-1.5 text-amber-900 dark:text-amber-200">Stale: {intel.stale?.reason}. Shown for reference only; run the review again for current results.</p> : null}
            <p className="text-foreground">{shown.hiring.assessment}</p>
            <ul className="space-y-1">
              {Object.entries(shown.hiring.categories).map(([k, c]) => (
                <li key={k}><div className="flex justify-between gap-2"><span>{c.label} <span className="text-muted-foreground">({c.weight}%) · level {c.level}/5</span></span><span className="font-mono tabular-nums">{c.score}%</span></div><p className="text-muted-foreground">{c.rationale}</p></li>
              ))}
            </ul>
            {shown.hiring.strengths.length ? <div><p className="font-medium">Strongest aspects</p><ul className="list-disc pl-4">{shown.hiring.strengths.map((s) => <li key={s.point}>{s.point}</li>)}</ul></div> : null}
            {shown.hiring.weaknesses.length ? <div><p className="font-medium">Critical weaknesses</p><ul className="list-disc pl-4">{shown.hiring.weaknesses.map((s) => <li key={s.point}><Badge variant={s.severity === "critical" ? "danger" : s.severity === "major" ? "warning" : "outline"}>{s.severity}</Badge> {s.point}</li>)}</ul></div> : null}
            {shown.hiring.underrepresented.length ? <div><p className="font-medium">Underrepresented achievements</p><ul className="list-disc pl-4">{shown.hiring.underrepresented.map((s) => <li key={s.point}>{s.point}{s.evidence.length ? <span className="block text-muted-foreground">From your records: {s.evidence.map((x) => `“${x.text.slice(0, 90)}”`).join("; ")}</span> : null}</li>)}</ul></div> : null}
            <p className="text-[10.5px] text-muted-foreground">Visual presentation was judged from {shown.hiring.visualBasis === "layout_metrics_measured" ? "layout measurements of the rendered PDF" : "estimated layout metrics"}, not from an image of the page. {shown.hiring.uncertainty}</p>
          </>
        ) : <p className="text-muted-foreground">Run the review to get a hiring-manager assessment of this version. Reviews run automatically only after AI changes you requested (generate, apply, revise), never on page load.</p>}
      </Section>
        </div>
      </details>
    </section>
  );
}
