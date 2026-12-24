"use client";

/**
 * Cover Letter Intelligence panel (functional integration only). Shows the
 * Cover Letter Score, deterministic cross-document checks and sentence /
 * paragraph recommendations from lib/intelligence; applying selected
 * recommendations creates a new letter version.
 */
import { useMemo, useState } from "react";
import { ActionForm } from "@/components/action-form";
import { Badge } from "@/components/ui/badge";
import { studioAction } from "@/app/jobs/[jobId]/apply/actions";
import type { LetterContent } from "@/lib/studio/content";
import type { LetterIntelView } from "@/lib/intelligence/service";
import { applyLetterRecommendations } from "@/lib/intelligence/operations";
import type { QualityMode } from "@/lib/intelligence/config";
import { SCORE_NOTE } from "@/lib/intelligence/scoring";
import { formatModelAttribution } from "@/lib/studio/provider-meta";
import { Hidden } from "./bits";
import { useStudioLiveSync } from "./studio-live-sync";
import { ReviewFormatInput, useFormatStatus } from "./template-context";
import { appliedMessage, VersionComparisonView } from "./version-comparison";
import { Donut, ModeSelect, Section, STATE_LABEL, STATE_VARIANT, STATUS_ICON } from "./intelligence-panel";

const TEST_LABEL: Record<string, string> = { companySubstitution: "Company substitution", candidateSubstitution: "Candidate substitution", narrativeContinuity: "Narrative continuity", evidence: "Evidence", aspiration: "Aspirations" };

export function LetterIntelligencePanel({ intel, content, applicationId, versionId, version, resumeVersionId, codexUnavailable }: {
  intel: LetterIntelView; content: LetterContent; applicationId: string; versionId: string; version: string | number; resumeVersionId: string | null; codexUnavailable: string | null;
}) {
  const [mode, setMode] = useState<QualityMode>(intel.defaultMode);
  const [selected, setSelected] = useState<string[]>([]);
  const { trackFromActionResult, liveStatuses } = useStudioLiveSync();
  const formatStatus = useFormatStatus();
  const result = intel.review;
  const shown = result ?? intel.stale?.result ?? null;
  const recs = useMemo(() => result?.recommendations ?? [], [result]);
  const preview = useMemo(() => (selected.length ? applyLetterRecommendations(content, recs, selected) : null), [content, recs, selected]);
  const codexBlocked = mode !== "quick" && !!codexUnavailable;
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
  const reviewSubmit = intel.state === "current" || intel.state === "stale" || intel.state === "failed" || intel.runIssue ? "Re-run letter review" : "Run letter review";

  return (
    <section aria-label="Cover letter intelligence" className="min-w-0 space-y-3 rounded-lg border border-border/80 bg-surface-subtle/35 p-3">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <h3 className="text-[13.5px] font-semibold text-foreground">Cover letter analysis · v{version}</h3>
          <p className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[11px] text-muted-foreground">
            <Badge variant={badge.variant}>{badge.label}</Badge>
            {result ? (
              <span>
                <span suppressHydrationWarning>{new Date(result.createdAt).toLocaleString()}</span> ·{" "}
                {formatModelAttribution({
                  provider: result.usage.provider,
                  model: result.usage.model ?? result.model.model,
                  effort: result.usage.effort ?? result.model.effort,
                  modelVerified: result.usage.modelVerified,
                  cached: result.usage.cache === "hit",
                  fallback: result.usage.fallback ?? null,
                }, "recorded")}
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
            {intel.stale ? <span>Last review is stale: {intel.stale.reason}.</span> : null}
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
          {intel.autoReview ? <p role="status" className="mt-1 text-[11px] text-muted-foreground">Automatic review after {intel.autoReview.trigger.replace(/_/g, " ")} ({liveStatus === "running" ? "running" : "queued"} {new Date(intel.autoReview.queuedAt).toLocaleTimeString()}).</p> : null}
          {!intel.autoReview && intel.state === "running" ? (
            <p role="status" className="mt-1 text-[11px] text-muted-foreground">
              {liveStatus === "queued" ? "Letter review queued for the background worker. Results will appear automatically when it completes." : "Letter review in progress. Results will appear automatically when it completes."}
            </p>
          ) : null}
          {liveStatus === "cancelled" && intel.state !== "running" ? (
            <p role="status" className="mt-1 text-[11px] text-muted-foreground">
              The previous letter review was cancelled before it finished. Run the review again when ready.
            </p>
          ) : null}
          {liveStatus === "skipped" && intel.state !== "running" ? (
            <p role="status" className="mt-1 text-[11px] text-muted-foreground">
              Automatic letter review was skipped{intel.run?.skippedReason ? ` (${intel.run.skippedReason})` : ""}. Run a manual review if you want to score this version.
            </p>
          ) : null}
          {intel.state === "failed" && intel.error ? <p role="alert" className="mt-1 text-[11px] text-rose-700 dark:text-rose-300">The review failed: {intel.error} Your letter was saved and is unchanged.</p> : null}
        </div>
        <ActionForm
          action={studioAction}
          submit={reviewSubmit}
          successText="Queued. The review usually takes 1–2 minutes; it does not change your letter."
          disabled={reviewDisabled}
          onSuccess={trackFromActionResult}
          clearNoticeKey={noticeKey}
        >
          <Hidden values={{ intent: "intel_letter_review", applicationId, artifactId: versionId, resumeVersionId: resumeVersionId ?? "" }} />
          <ReviewFormatInput />
          <ModeSelect value={mode} onChange={setMode} labels={intel.modeLabels} />
        </ActionForm>
      </div>

      <div className="flex flex-wrap items-center gap-4">
        <Donut score={result ? result.review.score : null} label="Cover Letter Score" />
        <div className="min-w-0 flex-1 space-y-1 text-xs">
          {shown ? <p className="text-[11px]">{shown.words} words · {shown.pages.count} page ({shown.pages.basis})</p> : null}
          <p className="text-[10.5px] text-muted-foreground">{result ? SCORE_NOTE : intel.stale ? "Score withheld: the last review is stale." : "Run the review to score this letter. A review runs automatically only after AI writes or changes the letter at your request."}</p>
        </div>
      </div>

      {intel.comparison ? (
        <Section title="Compared with the previous reviewed version" sub={intel.comparison.pending ? "pending" : `v${intel.comparison.baseline.version ?? "?"} → v${version}`} open>
          <VersionComparisonView c={intel.comparison} />
        </Section>
      ) : null}
      {intel.applied ? (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-primary/40 bg-accent/40 p-2 text-[11px]">
          <span>This version applied: {intel.applied.titles.join("; ")}.</span>
          <ActionForm action={studioAction} submit="Undo (restore previous version)" successText="Restored as a new version.">
            <Hidden values={{ intent: "restore", kind: "cover_letter", versionId: intel.applied.fromVersionId }} />
          </ActionForm>
        </div>
      ) : null}

      {shown ? (
        <>
          <Section title="Checks against your résumé and records" sub={`${shown.checks.filter((c) => c.status === "pass").length}/${shown.checks.length} pass`} open={shown.checks.some((c) => c.status === "fail")}>
            <ul className="space-y-1">{shown.checks.map((c) => <li key={c.id} className="flex gap-1.5"><span className="mt-0.5">{STATUS_ICON[c.status]}</span><span><span className="font-medium">{c.label}:</span> <span className="text-muted-foreground">{c.detail}</span></span></li>)}</ul>
          </Section>
          <Section title="Review" sub={result ? `${result.review.score}%` : "stale"}>
            <p className="text-foreground">{shown.review.assessment}</p>
            <ul className="space-y-1">
              {Object.entries(shown.review.categories).map(([k, c]) => (
                <li key={k}><div className="flex justify-between gap-2"><span>{c.label} <span className="text-muted-foreground">({c.weight}%) · level {c.level}/5</span></span><span className="font-mono tabular-nums">{c.score}%</span></div><p className="text-muted-foreground">{c.rationale}</p></li>
              ))}
            </ul>
            {shown.review.uncertainty ? <p className="text-[10.5px] text-muted-foreground">{shown.review.uncertainty}</p> : null}
          </Section>
          {shown.tests || shown.v4Findings?.length ? (
            <Section title="Authenticity tests" sub={shown.tests ? `${Object.values(shown.tests).filter((t) => t.verdict === "pass").length}/${Object.keys(shown.tests).length} pass` : "checks"} open={!!shown.tests && Object.values(shown.tests).some((t) => t.verdict === "fail")}>
              <ul className="space-y-1">
                {shown.tests ? Object.entries(shown.tests).map(([k, t]) => (
                  <li key={k} className="flex gap-1.5"><span className="mt-0.5">{t.verdict === "pass" ? STATUS_ICON.pass : t.verdict === "fail" ? STATUS_ICON.fail : STATUS_ICON.warn}</span><span><span className="font-medium">{TEST_LABEL[k] ?? k}:</span> <span className="text-muted-foreground">{t.note}</span></span></li>
                )) : null}
                {(shown.v4Findings ?? []).map((f, i) => <li key={`f${i}`} className="flex gap-1.5"><span className="mt-0.5">{f.severity === "blocking" ? STATUS_ICON.fail : STATUS_ICON.warn}</span><span className="text-muted-foreground">{f.message}</span></li>)}
              </ul>
            </Section>
          ) : null}
        </>
      ) : null}

      <Section title="Recommendations" sub={result ? `${recs.length} for v${version}` : "run the review first"} open={!!recs.length}>
        {!result ? <p className="text-muted-foreground">No current review.</p> : !recs.length ? <p className="text-muted-foreground">No changes recommended.</p> : (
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
                          <Badge variant="outline">{rec.level}</Badge>
                          {!rec.autoApplicable ? <Badge variant="warning">{rec.operations.length ? "needs your confirmation" : "manual"}</Badge> : null}
                        </span>
                      </summary>
                      <div className="mt-1.5 space-y-1.5">
                        <p className="text-muted-foreground">{rec.explanation}</p>
                        {rec.preview.map((p, i) => (
                          <div key={i} className="rounded border border-border/60 p-1.5">
                            <p className="font-medium">{p.label}</p>
                            {p.before.length ? <p className="text-rose-800 line-through decoration-rose-400/60 dark:text-rose-300">− {p.before.join(" ")}</p> : null}
                            {p.after.length ? <p className="text-emerald-800 dark:text-emerald-300">+ {p.after.join(" ")}</p> : null}
                          </div>
                        ))}
                        {rec.action ? <p><span className="font-medium">What to do:</span> {rec.action}</p> : null}
                        {rec.confirmations.length ? <div><p className="font-medium">Confirm first:</p><ul className="list-disc pl-4">{rec.confirmations.map((c) => <li key={c}>{c}</li>)}</ul></div> : null}
                      </div>
                    </details>
                  </div>
                </li>
              ))}
            </ul>
            {preview ? (
              <div className="space-y-1.5 rounded-md border border-primary/40 bg-accent/30 p-2">
                {!preview.ok ? <p role="alert" className="text-rose-700 dark:text-rose-300">{preview.errors.join(" ")}</p> : <p>{selected.length} change(s) selected.</p>}
                <ActionForm action={studioAction} submit={`Apply ${selected.length} change(s) as a new version`} successText={(v) => appliedMessage(v, "Applied as a new letter version.")} disabled={!preview.ok ? "Resolve the conflict first." : false} onSuccess={(v) => { setSelected([]); trackFromActionResult(v); }}>
                  <Hidden values={{ intent: "intel_letter_apply", checkId: intel.checkId ?? "" }} />
                  {selected.map((id) => <input key={id} type="hidden" name="rec" value={id} />)}
                </ActionForm>
              </div>
            ) : null}
          </>
        )}
      </Section>
    </section>
  );
}
