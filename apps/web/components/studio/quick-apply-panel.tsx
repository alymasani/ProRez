/**
 * M19 application package panel (Studio overview). Server component: reads the package view (no model calls) and
 * offers the package actions. Scores are shown only for the current version and labelled as ProRez estimates.
 */
import Link from "next/link";
import { ExternalLink } from "lucide-react";
import { ActionForm } from "@/components/action-form";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { getPrisma } from "@/lib/db/client";
import { quickApplyEnabled } from "@/lib/quick-apply/config";
import { packageView, type Stage } from "@/lib/quick-apply/service";
import type { Evidence } from "@/lib/studio/master";
import type { loadJobContext } from "@/lib/studio/service";
import { quickApplyAction } from "@/app/jobs/[jobId]/apply/quick-apply-actions";

const STAGE: Record<Stage["status"], { label: string; variant: "success" | "warning" | "danger" | "muted" | "progress" | "neutral" }> = {
  pending: { label: "waiting", variant: "muted" }, queued: { label: "queued", variant: "neutral" }, running: { label: "running", variant: "progress" },
  succeeded: { label: "complete", variant: "success" }, failed: { label: "failed", variant: "danger" }, cancelled: { label: "cancelled", variant: "muted" },
  skipped: { label: "not requested", variant: "muted" }, not_reviewed: { label: "not reviewed", variant: "warning" },
};
const STATUS: Record<string, string> = { preparing: "Preparing", review_ready: "Ready for your review", approved: "Approved", submitted: "Recorded as submitted", failed: "Could not be prepared", cancelled: "Cancelled", superseded: "Replaced" };
const VERDICT: Record<string, string> = { ready: "ready", ready_after_fixes: "ready after fixes", not_ready: "not ready" };

export async function QuickApplyPanel({
  userId,
  jobId,
  applicationId,
  writable,
  preloadedEvidence,
  preloadedJob,
}: {
  userId: string;
  jobId: string;
  applicationId: string | null;
  writable: boolean;
  preloadedEvidence?: Evidence;
  preloadedJob?: Awaited<ReturnType<typeof loadJobContext>>;
}) {
  if (!quickApplyEnabled()) return null;
  const db = getPrisma();
  const pkg = applicationId ? await db.applicationPackage.findFirst({ where: { userId, applicationId }, orderBy: { generation: "desc" } }) : null;
  const disabled = writable ? false : "Changes are disabled in this environment.";
  const hidden = (name: string, value: string | number) => <input type="hidden" name={name} value={String(value)} />;
  if (!pkg) {
    return (
      <Card className="border-indigo-300/60 dark:border-indigo-500/40">
        <CardHeader><CardTitle>Quick Apply package</CardTitle><CardDescription>Prepares a tailored résumé (and, if you choose, a cover letter) with the same Resume Studio generation, guards and reviews, then waits for your approval. Nothing is submitted to the employer.</CardDescription></CardHeader>
        <CardContent className="flex flex-wrap gap-3">
          <ActionForm action={quickApplyAction} submit="Prepare résumé only" disabled={disabled} successText="Started. Progress appears here and in Telegram.">{hidden("intent", "start")}{hidden("jobId", jobId)}{hidden("letterMode", "resume_only")}</ActionForm>
          <ActionForm action={quickApplyAction} submit="Prepare résumé + cover letter" disabled={disabled} successText="Started. Progress appears here and in Telegram.">{hidden("intent", "start")}{hidden("jobId", jobId)}{hidden("letterMode", "with_letter")}</ActionForm>
        </CardContent>
      </Card>
    );
  }
  const v = await packageView(db, pkg, { evidence: preloadedEvidence, job: preloadedJob });
  const ids = () => <>{hidden("packageId", pkg.id)}{hidden("revision", pkg.revision)}</>;
  return (
    <Card className="border-indigo-300/60 dark:border-indigo-500/40">
      <CardHeader>
        <CardTitle className="flex flex-wrap items-center gap-2">Application package <Badge variant={pkg.status === "approved" || pkg.status === "submitted" ? "success" : pkg.status === "failed" ? "danger" : "info"}>{STATUS[pkg.status] ?? pkg.status}</Badge></CardTitle>
        <CardDescription>Package {pkg.generation} · revision {pkg.revision} · started from {pkg.source === "telegram" ? "Telegram" : "ProRez"}. Preparing or approving a package never submits anything to the employer.</CardDescription>
      </CardHeader>
      <CardContent className="space-y-4 text-sm">
        <ul className="grid gap-2 sm:grid-cols-2">
          {v.stages.map((s) => (
            <li key={s.id} className="flex min-w-0 flex-wrap items-center gap-2">
              <span className="font-medium">{s.label}</span><Badge variant={STAGE[s.status].variant}>{STAGE[s.status].label}</Badge>
              {s.detail ? <span className="min-w-0 break-words text-xs text-muted-foreground">{s.detail.slice(0, 160)}</span> : null}
            </li>
          ))}
        </ul>
        <div className="rounded-md bg-indigo-50/60 p-3 dark:bg-indigo-950/30">
          <p className="text-xs font-medium text-indigo-900 dark:text-indigo-200">ProRez assessment — internal estimate, not the employer&apos;s ATS ranking or a hiring probability</p>
          {v.scores.current ? (
            <p className="mt-1">{typeof v.scores.ats === "number" ? `ATS (deterministic): ${Math.round(v.scores.ats)}% · ` : ""}Qualification match (provisional): {v.scores.qualification === null ? "unavailable" : `${Math.round(v.scores.qualification)}%`}{typeof v.scores.utilization === "number" ? ` · Evidence utilization: ${Math.round(v.scores.utilization * 100)}%` : ""} · Hiring-manager review: {v.scores.hiring === null ? "n/a" : `${Math.round(v.scores.hiring)}%`}{v.scores.verdict ? ` (${VERDICT[v.scores.verdict] ?? v.scores.verdict})` : ""}{pkg.letterMode === "with_letter" ? ` · Cover letter: ${v.scores.letter === null ? "n/a" : `${Math.round(v.scores.letter)}%`}` : ""}{v.scores.quality ? ` · Quality gate: ${v.scores.quality.status.replace(/_/g, " ")}${v.scores.quality.kept === "optimized" ? " (optimized draft)" : ""}` : ""}</p>
          ) : <p className="mt-1">Not assessed for the current version.</p>}
        </div>
        {v.blocking.length ? <div><p className="font-medium text-destructive">Blocking</p><ul className="list-disc pl-5">{v.blocking.map((b) => <li key={b}>{b}</li>)}</ul></div> : <p>Blocking issues: none.</p>}
        {v.warnings.length ? <div><p className="font-medium">Warnings</p><ul className="list-disc pl-5">{v.warnings.map((w) => <li key={w}>{w}</li>)}</ul></div> : null}
        {v.risks.length ? <div><p className="font-medium">Gaps to check (not blocking)</p><ul className="list-disc pl-5">{v.risks.map((r) => <li key={r}>{r}</li>)}</ul></div> : null}
        <div className="flex flex-wrap gap-3">
          {pkg.status === "review_ready" ? <ActionForm action={quickApplyAction} submit="Approve package" disabled={disabled} successText="Package approved.">{hidden("intent", "approve")}{ids()}</ActionForm> : null}
          {pkg.status === "preparing" ? <ActionForm action={quickApplyAction} submit="Cancel preparation" danger confirmation="Cancel this package? Finished documents are kept." disabled={disabled} successText="Cancelled.">{hidden("intent", "cancel")}{ids()}</ActionForm> : null}
          {v.stages.some((s) => s.status === "failed") || pkg.status === "failed" ? <ActionForm action={quickApplyAction} submit="Retry failed step" disabled={disabled} successText="Retrying.">{hidden("intent", "retry")}{ids()}</ActionForm> : null}
          {["review_ready", "approved", "failed"].includes(pkg.status) ? <ActionForm action={quickApplyAction} submit="Regenerate package" confirmation="Start a new generation (new model calls)? The current versions stay in the history." disabled={disabled} successText="Regenerating.">{hidden("intent", "regenerate")}{ids()}</ActionForm> : null}
        </div>
        {pkg.status === "approved" || pkg.status === "submitted" ? (
          <div className="space-y-2 border-t pt-3">
            {v.job.applicationUrl ? (
              <form method="post" action={`/jobs/${encodeURIComponent(jobId)}/apply/open`} target="_blank">
                {hidden("packageId", pkg.id)}
                <button type="submit" className="inline-flex items-center gap-1 rounded-md bg-indigo-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-indigo-700 disabled:opacity-50" disabled={!writable}>Open employer application <ExternalLink className="size-4" /></button>
              </form>
            ) : <p className="text-muted-foreground">No verified application link is stored for this job.</p>}
            <p className="text-xs text-muted-foreground">Opening the employer page is not applying. After you submit their form, record it under <Link className="underline" href={`/jobs/${encodeURIComponent(jobId)}/apply?tab=submit`}>Apply &amp; track</Link> with the approved versions.</p>
          </div>
        ) : null}
      </CardContent>
    </Card>
  );
}
