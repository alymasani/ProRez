"use client";

/**
 * Resume Intelligence 2.0 panel (functional integration only; the visual
 * redesign comes later). Presentation only: every number, state and edit
 * comes from lib/intelligence (contracts in docs/RESUME_INTELLIGENCE.md), so
 * this component can be replaced without touching the engines.
 */
import type { ContextualQualification, ContextualReport } from "@/lib/intelligence/ats-context";
import { useMemo, useState } from "react";
import { AlertTriangle, CheckCircle2, ChevronDown, CircleDashed, Clock, XCircle } from "lucide-react";
import { ActionForm } from "@/components/action-form";
import { Badge } from "@/components/ui/badge";
import { studioAction } from "@/app/jobs/[jobId]/apply/actions";
import type { ResumeContent } from "@/lib/studio/content";
import type { ResumeIntelView } from "@/lib/intelligence/service";
import type { Recommendation } from "@/lib/intelligence/review";
import { applyRecommendations, describeOp } from "@/lib/intelligence/operations";
import { QUALITY_MODES, QUALITY_MODE_LABEL, type QualityMode } from "@/lib/intelligence/config";
import { SCORE_NOTE } from "@/lib/intelligence/scoring";
import { formatModelAttribution } from "@/lib/studio/provider-meta";
import { Hidden } from "./bits";
import { useStudioLiveSync } from "./studio-live-sync";
import { ReviewFormatInput, useFormatStatus } from "./template-context";
import { appliedMessage, VersionComparisonView } from "./version-comparison";
import { V3QualityGate, V3RecBadges, V3RecDetail, V3ScoreLines, V3Verdict } from "./intelligence-v3";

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

export function ModeSelect({ value, onChange, labels }: { value: QualityMode; onChange: (m: QualityMode) => void; labels?: Partial<Record<QualityMode, string>> }) {
  return (
    <label className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
      Quality
      <select name="mode" value={value} onChange={(e) => onChange(e.target.value as QualityMode)} className="rounded-md border border-input bg-background px-1.5 py-1 text-[11px] text-foreground">
        {QUALITY_MODES.map((m) => <option key={m} value={m}>{labels?.[m] ?? QUALITY_MODE_LABEL[m]}</option>)}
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

export function IntelligencePanel({ intel, content, applicationId, versionId, version, codexUnavailable, runningGenerate }: {
  intel: ResumeIntelView; content: ResumeContent; applicationId: string; versionId: string; version: string; codexUnavailable: string | null; runningGenerate: boolean;
}) {
  const [mode, setMode] = useState<QualityMode>(intel.defaultMode);
  const [selected, setSelected] = useState<string[]>([]);
  const { trackFromActionResult, liveStatuses } = useStudioLiveSync();
  const formatStatus = useFormatStatus();
  const review = intel.review;
  const shown = review ?? intel.stale?.result ?? null;
  const recs: Recommendation[] = useMemo(() => review?.recommendations ?? [], [review]);
  const impacts = review?.impacts;
  const preview = useMemo(() => {
    if (!selected.length) return null;
    const r = applyRecommendations(content, recs, selected, { idFactory: (() => { let n = 0; return () => `preview-${n++}`; })() });
    return r;
  }, [content, recs, selected]);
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
  const blockingRecs = new Set(v3?.verdict?.blockingRecommendationIds ?? []);
  const reviewSubmit = v3 && intel.state === "failed" ? "Retry review" : intel.state === "current" || intel.state === "stale" || intel.state === "failed" || intel.runIssue ? "Re-run review" : "Run review";

  return (
    <section aria-label="Resume intelligence" className="min-w-0 space-y-3 rounded-lg border border-border/80 bg-surface-subtle/35 p-3">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <h3 className="text-[13.5px] font-semibold text-foreground">Résumé analysis · v{version}</h3>
          <p className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[11px] text-muted-foreground">
            <Badge variant={badge.variant}>{badge.label}</Badge>
            {review ? (
              <span>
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
          {!intel.autoReview ? <p className="mt-1 text-[10.5px] text-muted-foreground">Reviews run when you ask, and once automatically after each AI change you apply. Never on page load.</p> : null}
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
          <Hidden values={{ intent: "intel_review", applicationId, artifactId: versionId }} />
          <ReviewFormatInput />
          <ModeSelect value={mode} onChange={setMode} labels={intel.modeLabels} />
        </ActionForm>
      </div>

      {/* Scores: one donut (overall), two percentages. */}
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
        <Section title="Compared with the previous reviewed version" sub={intel.comparison.pending ? "pending" : `v${intel.comparison.baseline.version ?? "?"} → v${version}`} open>
          <VersionComparisonView c={intel.comparison} />
        </Section>
      ) : null}

      {v3?.qualityGate ? <V3QualityGate gate={v3.qualityGate} /> : null}
      {v3 ? <V3Verdict v3={v3} /> : null}

      {/* Readiness is separate from the score; approval and export never change the headline. */}
      <Section title="Readiness" sub={submission ? submission.label.toLowerCase() : intel.readiness.ready ? "technical checks pass" : "not ready"} open={submission ? submission.status !== "ready" : !intel.readiness.ready}>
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

      {intel.applied ? (
        <div className="space-y-1.5 rounded-md border border-primary/40 bg-accent/40 p-2 text-[11px]">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span>This version applied: {intel.applied.titles.join("; ")}.</span>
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

      {/* One consolidated recommendation list. */}
      <Section title="Recommendations" sub={review ? `${recs.length} for v${version}` : intel.stale ? "stale — re-run the review" : "run the review first"} open>
        {!review ? <p className="text-muted-foreground">{intel.stale ? "Recommendations from a stale review are hidden because they may target content that has changed." : "No recommendations yet."}</p> : !recs.length ? <p className="text-muted-foreground">No changes recommended for this version.</p> : (
          <>
            <ul className="space-y-1.5">
              {recs.map((rec) => (
                <li key={rec.id} className="rounded border border-border/70 bg-background/60 p-2">
                  <div className="flex items-start gap-2">
                    <input type="checkbox" aria-label={`Select: ${rec.title}`} className="mt-0.5" disabled={!rec.autoApplicable} checked={selected.includes(rec.id)} onChange={(e) => setSelected((s) => (e.target.checked ? [...s, rec.id] : s.filter((x) => x !== rec.id)))} />
                    <details className="min-w-0 flex-1">
                      <summary className="cursor-pointer list-none [&::-webkit-details-marker]:hidden">
                        <span className="font-medium text-foreground">{rec.title}</span>
                        <span className="ml-1.5 inline-flex flex-wrap gap-1 align-middle">
                          <Badge variant={rec.priority === "high" ? "danger" : rec.priority === "medium" ? "warning" : "outline"}>{rec.priority}</Badge>
                          <Badge variant="outline">{rec.section}</Badge>
                          {v3 ? <V3RecBadges rec={rec} blocking={blockingRecs.has(rec.id)} /> : null}
                          {rec.spaceImpactLines ? <Badge variant="outline">{rec.spaceImpactLines > 0 ? "+" : ""}{rec.spaceImpactLines} line(s) est.</Badge> : null}
                          {!rec.autoApplicable ? <Badge variant="warning">{rec.operations.length ? "needs your confirmation" : "manual"}</Badge> : null}
                          {rec.conflictsWith.length ? <Badge variant="outline">conflicts with {rec.conflictsWith.length}</Badge> : null}
                          {impacts?.[rec.id]?.atsDelta ? <Badge variant={impacts[rec.id].atsDelta! < 0 ? "warning" : "outline"}>ATS {impacts[rec.id].atsDelta! > 0 ? "+" : ""}{impacts[rec.id].atsDelta} predicted</Badge> : null}
                          {impacts?.[rec.id]?.regressions.some((r) => r.severity === "material") ? <Badge variant="danger">regression</Badge> : null}
                        </span>
                      </summary>
                      <div className="mt-1.5 space-y-1.5">
                        {v3 ? <V3RecDetail rec={rec} /> : null}
                        {!v3 || !rec.problem ? <p className="text-muted-foreground">{rec.explanation}</p> : null}
                        {rec.preview.map((p, i) => (
                          <div key={i} className="rounded border border-border/60 p-1.5">
                            <p className="font-medium">{p.label}</p>
                            {p.before.length ? <ul className="text-rose-800 line-through decoration-rose-400/60 dark:text-rose-300">{p.before.map((b, j) => <li key={j}>− {b}</li>)}</ul> : null}
                            {p.after.length ? <ul className="text-emerald-800 dark:text-emerald-300">{p.after.map((b, j) => <li key={j}>+ {b}</li>)}</ul> : null}
                          </div>
                        ))}
                        {rec.action ? <p><span className="font-medium">What to do:</span> {rec.action}</p> : null}
                        {rec.evidence.length ? <p className="text-muted-foreground"><span className="font-medium text-foreground">Supported by:</span> {rec.evidence.map((e) => `“${e.text.slice(0, 100)}”`).join("; ")}</p> : null}
                        {rec.tradeoffs ? <p><span className="font-medium">Trade-off:</span> {rec.tradeoffs}</p> : null}
                        {rec.confirmations.length ? <div><p className="font-medium">Confirm first:</p><ul className="list-disc pl-4">{rec.confirmations.map((c) => <li key={c}>{c}</li>)}</ul></div> : null}
                        {rec.guardIssues.length ? <div className="text-rose-800 dark:text-rose-300"><p className="font-medium">Fact guard:</p><ul className="list-disc pl-4">{rec.guardIssues.map((c) => <li key={c}>{c}</li>)}</ul></div> : null}
                        {rec.conflictsWith.length ? <p className="text-muted-foreground">Edits the same content as: {rec.conflictsWith.map((id) => recs.find((r) => r.id === id)?.title ?? id).join("; ")}.</p> : null}
                        {rec.dependsOn?.length ? <p className="text-muted-foreground">Pairs with: {rec.dependsOn.map((id) => recs.find((r) => r.id === id)?.title ?? id).join("; ")} (select both to apply them as one replacement).</p> : null}
                        {impacts?.[rec.id]?.regressions.length ? <div><p className="font-medium">Predicted effect (structured content, before applying):</p><ul className="list-disc pl-4">{impacts[rec.id].regressions.map((r) => <li key={r.id} className={r.severity === "material" ? "text-rose-800 dark:text-rose-300" : "text-muted-foreground"}>{r.message}</li>)}</ul></div> : null}
                        <p className="text-[10.5px] text-muted-foreground">From: {rec.engines.map((e) => (e === "hiring" ? "Hiring Manager Review" : e === "ats" ? (v3 ? "Qualification assessment" : "ATS Compatibility") : "page length")).join(" + ")}{rec.improves.length ? ` · aims at ${rec.improves.join(", ")}` : ""}. Predicted changes come from structured content; the automatic review after applying measures the rendered file.</p>
                        {!rec.autoApplicable ? (
                          <ActionForm action={studioAction} submit="Ask the writer to revise this" successText="Queued. A proposal will appear for your review; accepting it creates a new version and queues one review of it." disabled={codexBlocked ? codexUnavailable! : runningGenerate ? "A generation is already running." : false} onSuccess={trackFromActionResult} clearNoticeKey={noticeKey}>
                            <Hidden values={{ intent: "intel_generate", applicationId, baseVersionId: versionId, mode, instruction: `Apply only this recommendation and change nothing else: ${rec.title}. ${rec.explanation} ${rec.action ?? ""}`.slice(0, 1500) }} />
                          </ActionForm>
                        ) : null}
                      </div>
                    </details>
                  </div>
                </li>
              ))}
            </ul>
            {preview ? (
              <div className="space-y-1.5 rounded-md border border-primary/40 bg-accent/30 p-2">
                <p className="font-medium">Preview of {selected.length} selected change(s)</p>
                {!preview.ok ? <p role="alert" className="text-rose-700 dark:text-rose-300">{preview.errors.join(" ")}</p> : (
                  <ul className="space-y-1">{recs.filter((r) => selected.includes(r.id)).flatMap((r) => r.operations.map((o, i) => { const d = describeOp(o, content); return <li key={`${r.id}-${i}`}><span className="font-medium">{d.label}:</span> {d.after.length ? d.after.join(" / ").slice(0, 200) : "removed"}</li>; }))}</ul>
                )}
                <p className="text-[10.5px] text-muted-foreground">Applying creates a new version (this one stays available through Undo) and automatically queues one review of the new version{review ? ` with ${review.model.label}` : ""} so you can see what changed. Nothing else runs automatically.</p>
                <ActionForm action={studioAction} submit={`Apply ${selected.length} change(s) as a new version`} successText={(v) => appliedMessage(v)} disabled={!preview.ok ? "Resolve the conflict first." : false} onSuccess={(v) => { setSelected([]); trackFromActionResult(v); }}>
                  <Hidden values={{ intent: "intel_apply", checkId: intel.checkId }} />
                  {selected.map((id) => <input key={id} type="hidden" name="rec" value={id} />)}
                  {selected.some((id) => impacts?.[id]?.regressions.some((r) => r.severity === "material")) ? (
                    <p className="text-rose-800 dark:text-rose-300">Predicted regressions: {selected.flatMap((id) => impacts?.[id]?.regressions.filter((r) => r.severity === "material").map((r) => r.message) ?? []).join(" ")}</p>
                  ) : null}
                  <label className="flex items-center gap-1.5 text-muted-foreground"><input type="checkbox" name="acceptRegressions" value="1" /> Apply despite these regressions (the selection is re-checked as a whole first; material regressions need this)</label>
                </ActionForm>
              </div>
            ) : null}
          </>
        )}
      </Section>

      <div className="space-y-2 rounded-md border border-border/70 bg-card/70 p-2.5 text-[11px]">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="min-w-0 flex-1">
            <p className="font-medium text-foreground">Generate fresh résumé (independent of v{version})</p>
            <p className="text-muted-foreground">Builds a brand-new version directly from your verified master evidence and this job posting—without inheriting v{version}&apos;s structure, summary, or selections. Previous versions remain in history.</p>
          </div>
          <ActionForm action={studioAction} submit="Generate fresh résumé" successText="Queued. A new independent résumé version will appear automatically when ready (usually 1–4 minutes), followed by an automatic review." disabled={codexBlocked ? codexUnavailable! : runningGenerate ? "A generation is already running." : formatStatus.saving ? "Saving format change…" : false} onSuccess={trackFromActionResult} clearNoticeKey={noticeKey}>
            <Hidden values={{ intent: "intel_fresh_generate", applicationId, mode, pageLimit: String(content.pageLimit) }} />
            <ReviewFormatInput />
          </ActionForm>
        </div>
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border/60 pt-2">
          <div className="min-w-0 flex-1">
            <p className="font-medium text-foreground">Refine current résumé (v{version})</p>
            <p className="text-muted-foreground">Proposes surgical edits to v{version} while respecting your locks. You review every change before it is applied.</p>
          </div>
          <ActionForm action={studioAction} submit="Refine current résumé" successText="Queued. The proposal appears above for review (usually 1–4 minutes)." disabled={codexBlocked ? codexUnavailable! : runningGenerate ? "A generation is already running." : false} onSuccess={trackFromActionResult} clearNoticeKey={noticeKey}>
            <Hidden values={{ intent: "intel_generate", applicationId, baseVersionId: versionId, mode }} />
          </ActionForm>
        </div>
      </div>
    </section>
  );
}
