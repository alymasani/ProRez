import type { Metadata } from "next";
import Link from "next/link";
import { connection } from "next/server";
import { Suspense } from "react";
import { notFound } from "next/navigation";
import { ArrowLeft, ExternalLink } from "lucide-react";
import { ActionForm } from "@/components/action-form";
import { PageHeader } from "@/components/page-header";
import { TableSkeleton } from "@/components/page-skeletons";
import { PreviewNotice } from "@/components/states";
import { StudioLiveSyncProvider } from "@/components/studio/studio-live-sync";
import { AtsList, Field, Hidden, ProviderSelect, RunRow } from "@/components/studio/bits";
import { LetterPanel } from "@/components/studio/letter-panel";
import { PrepareApplicationButton } from "@/components/studio/prepare-application-button";
import { QuickApplyPanel } from "@/components/studio/quick-apply-panel";
import { ResumePanel } from "@/components/studio/resume-panel";
import { TemplateProvider } from "@/components/studio/template-context";
import { WorkspaceTabs } from "@/components/studio/workspace-tabs";
import { WritingScenes } from "@/components/studio/writing-scene";
import { readProgress, runKind } from "@/lib/studio/run-progress";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input, Textarea } from "@/components/ui/input";
import { requireOwner } from "@/lib/auth/session";
import { getMutationAvailability } from "@/lib/auth/server-actor";
import { getPrisma } from "@/lib/db/client";
import { formatDateTime } from "@/lib/format";
import { resolveDataSource } from "@/lib/repositories/source";
import { HEURISTIC_NOTE } from "@/lib/studio/alignment";
import { PROVIDER_LABEL } from "@/lib/studio/providers";
import { loadWorkspace, type Workspace } from "@/lib/studio/load";
import { allowedSubmissionTransitions } from "@/lib/applications/transitions";
import { studioAction } from "./actions";

export const metadata: Metadata = { title: "Application workspace" };

const TABS = [["overview", "Overview"], ["resume", "Résumé"], ["letter", "Cover letter"], ["checks", "Checks"], ["submit", "Apply & track"]] as const;
type Tab = typeof TABS[number][0];
const STATUS_LABEL: Record<string, string> = { not_submitted: "Not applied", submitted: "Applied", interviewing: "Interviewing", offer: "Offer", rejected: "Rejected", withdrawn: "Withdrawn" };

type Props = { params: Promise<{ jobId: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> };

export default function ApplyPage({ params, searchParams }: Props) {
  return (
    <div className="min-w-0 space-y-6">
      <Suspense fallback={<TableSkeleton label="Loading application workspace…" rows={6} />}><Content params={params} searchParams={searchParams} /></Suspense>
    </div>
  );
}

async function Content({ params, searchParams }: Props) {
  await connection();
  const { jobId } = await params;
  const sp = await searchParams;
  if (resolveDataSource(process.env) !== "database") {
    return <PreviewNotice title="Application workspace needs the database">Run ProRez against your database to prepare applications.</PreviewNotice>;
  }
  const { userId } = await requireOwner();
  const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) ?? null;
  const ws = await loadWorkspace(getPrisma(), userId, decodeURIComponent(jobId), { resume: one(sp.resume), letter: one(sp.letter) });
  if (!ws) notFound();
  const mutation = getMutationAvailability();
  const tab = (TABS.some(([t]) => t === one(sp.tab)) ? one(sp.tab) : "overview") as Tab;
  const href = `/jobs/${encodeURIComponent(ws.job.id)}/apply`;
  const full = ws.app ? (ws as Workspace) : null;
  // Only an explicit choice from the history list pins a version; otherwise the latest is shown.
  const keep = (t: Tab) => `${href}?tab=${t}${one(sp.resume) ? `&resume=${encodeURIComponent(one(sp.resume)!)}` : ""}${one(sp.letter) ? `&letter=${encodeURIComponent(one(sp.letter)!)}` : ""}`;
  return (
    <>
      <Button asChild variant="ghost" size="sm" className="-ml-2"><Link href={`/jobs/${encodeURIComponent(ws.job.id)}`}><ArrowLeft /> Job details</Link></Button>
      <PageHeader
        eyebrow={<span className="flex flex-wrap gap-1.5"><Badge variant="secondary">Application workspace</Badge>{ws.app ? <Badge variant="info">{STATUS_LABEL[ws.app.submissionStatus]}</Badge> : null}</span>}
        title={ws.job.title}
        description={`${ws.job.company}${ws.job.locations ? ` · ${ws.job.locations}` : ""}`}
        actions={ws.posting.postingUrl ? <Button asChild variant="outline"><a href={ws.posting.postingUrl} target="_blank" rel="noopener noreferrer nofollow">Employer posting <ExternalLink /></a></Button> : null}
      />
      <QuickApplyPanel
        userId={userId}
        jobId={ws.job.id}
        applicationId={ws.app?.id ?? null}
        writable={mutation.enabled}
        preloadedEvidence={full?.evidence}
        preloadedJob={ws.job}
      />
      {!ws.app ? (
        <Card>
          <CardHeader><CardTitle>Prepare this application</CardTitle><CardDescription>Creates an application workspace for this job. From there, you can generate an independent job-specific résumé directly from your verified evidence, start a manual draft, write a cover letter, check and export both.</CardDescription></CardHeader>
          <CardContent><PrepareApplicationButton jobId={ws.job.id} existing={false} disabledReason={mutation.enabled ? null : mutation.reason} /></CardContent>
        </Card>
      ) : (
        <WorkspaceView ws={full!} tab={tab} keep={keep} latest={href} writable={mutation.enabled} />
      )}
    </>
  );
}

function WorkspaceView({ ws, tab, keep, latest, writable }: { ws: Workspace; tab: Tab; keep: (t: Tab) => string; latest: string; writable: boolean }) {
  const olderResume = ws.resume && ws.resumes[0] && ws.resume.row.id !== ws.resumes[0].id;
  const olderLetter = ws.letter && ws.letters[0] && ws.letter.row.id !== ws.letters[0].id;
  // Runs that write a document are shown by the scene, with their step.
  const otherRuns = ws.activeRuns.filter((r) => !runKind(r.task, r.payload));
  const older = (what: "resume" | "letter") => <PreviewNotice title="Viewing an earlier version">Edits and approvals apply to the version shown. <Link className="underline" href={`${latest}?tab=${what}`}>View the latest version</Link>.</PreviewNotice>;
  return (
    <TemplateProvider initial={ws.template} initialDensity={ws.format.application.density} applicationId={ws.app?.id} options={ws.templates} writable={writable}>
      <StudioLiveSyncProvider
        jobId={ws.job.id}
        activeRuns={ws.activeRuns.map((r) => ({ id: r.id, status: r.status, kind: runKind(r.task, r.payload), createdAt: r.createdAt.toISOString(), progress: readProgress(r.result) }))}
        latestCheckId={ws.latestCheckId}
        latestResumeId={ws.resumes[0]?.id ?? null}
        latestLetterId={ws.letters[0]?.id ?? null}
      >
      <div className="space-y-6">
        {!writable ? <PreviewNotice title="Read-only">Changes are disabled in this environment.</PreviewNotice> : null}
        {ws.job.completeness.message ? (
          <PreviewNotice title={ws.job.completeness.status === "missing" ? "No job description" : "The job description may be incomplete"}>
            {ws.job.completeness.message} Paste the full posting under Overview → Job description so tailoring and checks use it.
          </PreviewNotice>
        ) : null}
        <WritingScenes versions={{ resume: ws.resumes[0]?.version ?? null, letter: ws.letters[0]?.version ?? null }} hrefs={{ resume: `${latest}?tab=resume`, letter: `${latest}?tab=letter` }} />
        {otherRuns.length ? (
          <Card><CardHeader><CardTitle>Running</CardTitle><CardDescription>Work continues in the background; you can leave this page.</CardDescription></CardHeader><CardContent><ul className="space-y-2">{otherRuns.map((r) => <RunRow key={r.id} run={r} />)}</ul></CardContent></Card>
        ) : null}
        <WorkspaceTabs
          tabs={TABS}
          initial={tab}
          hrefs={Object.fromEntries(TABS.map(([t]) => [t, keep(t)]))}
          panels={{
            overview: <Overview ws={ws} />,
            resume: <div className="space-y-6">{olderResume ? older("resume") : null}<ResumePanel ws={ws} base={`${latest}?tab=resume`} /></div>,
            letter: <div className="space-y-6">{olderLetter ? older("letter") : null}<LetterPanel ws={ws} base={`${latest}?tab=letter`} /></div>,
            checks: <Checks ws={ws} />,
            submit: <Submit ws={ws} />,
          }}
        />
      </div>
      </StudioLiveSyncProvider>
    </TemplateProvider>
  );
}

function Overview({ ws }: { ws: Workspace }) {
  const app = ws.app!;
  const approvedResume = ws.resumes.find((v) => v.approvedAt);
  const approvedLetter = ws.letters.find((v) => v.approvedAt);
  const recent = ws.runs.filter((r) => r.status !== "queued" && r.status !== "running").slice(0, 6);
  return (
    <div className="grid gap-6 lg:grid-cols-2">
      <Card>
        <CardHeader><CardTitle>Status</CardTitle></CardHeader>
        <CardContent className="space-y-2 text-sm">
          <p>Résumé: {approvedResume ? <Badge variant="success">v{approvedResume.version} approved</Badge> : ws.resumes.length ? <Badge variant="warning">{ws.resumes.length} draft version(s), none approved</Badge> : <Badge variant="muted">not generated yet</Badge>}</p>
          {ws.resume ? (
            <p className="text-xs text-muted-foreground">
              ProRez internal checks: ATS alignment {ws.resume.atsAnalysis.index !== null ? `${ws.resume.atsAnalysis.index}%` : "—"} · Readability {ws.resume.atsAnalysis.metrics.parsing.score !== null ? `${ws.resume.atsAnalysis.metrics.parsing.score}%` : "—"} · Writing quality {ws.resume.writingQuality.score}% · Candidate fit {ws.candidateFit.score !== null ? `${ws.candidateFit.score}%` : "—"}
            </p>
          ) : null}
          <p>Cover letter: {approvedLetter ? <Badge variant="success">v{approvedLetter.version} approved</Badge> : ws.letters.length ? <Badge variant="warning">draft</Badge> : <Badge variant="muted">not started</Badge>}</p>
          <p>Downloads: {ws.exports.length ? `${ws.exports.length} file(s) ready` : "none yet"}</p>
          <p>Application: <Badge variant="info">{STATUS_LABEL[app.submissionStatus]}</Badge>{app.submittedAt ? ` on ${app.submittedAt.toISOString().slice(0, 10)}` : ""}</p>
          {app.applicationUrl ? <p>Apply at: <a className="underline" href={app.applicationUrl} target="_blank" rel="noopener noreferrer nofollow">{new URL(app.applicationUrl).host}</a> (opens the employer&apos;s site; ProRez never submits for you)</p> : null}
          <p className="text-xs text-muted-foreground">AI spend: ${ws.spend.last24h.toFixed(2)} in 24 h (limit ${ws.budget.daily}), ${ws.spend.month.toFixed(2)} this month (limit ${ws.budget.monthly}). Codex CLI runs on your ChatGPT plan ($0 per-call here); Claude Code figures are API-equivalent estimates, not subscription quota.</p>
        </CardContent>
      </Card>
      <Card>
        <CardHeader><CardTitle>Evidence gaps</CardTitle><CardDescription>Requirements your verified evidence does not support. They are never added to your documents.</CardDescription></CardHeader>
        <CardContent className="space-y-2 text-sm">
          {ws.resume ? (
            <ul className="list-disc space-y-1 pl-5">
              {ws.resume.alignment.requirements.filter((r) => r.status === "gap").map((r) => <li key={r.skillId}><span className="font-medium">{r.name}</span> <span className="text-muted-foreground">({r.priority})</span></li>)}
              {ws.gaps.map((g) => <li key={g.requirement}>{g.requirement}{g.note ? <span className="text-muted-foreground"> — {g.note}</span> : null}</li>)}
              {ws.resume.alignment.gates.map((g) => <li key={g.label}><span className="font-medium">{g.label}</span>: <span className="text-muted-foreground">{g.excerpt}</span> (check yourself)</li>)}
            </ul>
          ) : (() => {
            const fitGaps = ws.candidateFit.items.filter((it) => it.category === "missing" || it.category === "unverified");
            return fitGaps.length ? (
              <ul className="list-disc space-y-1 pl-5">
                {fitGaps.slice(0, 10).map((it) => (
                  <li key={it.id}><span className="font-medium">{it.text}</span> <span className="text-muted-foreground">({it.category})</span></li>
                ))}
              </ul>
            ) : <p className="text-muted-foreground">Generate a résumé on the Résumé tab to run document-level requirement checks.</p>;
          })()}
          {ws.resume && !ws.resume.alignment.requirements.some((r) => r.status === "gap") && !ws.gaps.length && !ws.resume.alignment.gates.length ? <p className="text-muted-foreground">No gaps detected by the keyword check.</p> : null}
        </CardContent>
      </Card>
      <Card className="lg:col-span-2">
        <CardHeader><CardTitle>Job description</CardTitle><CardDescription>{ws.job.completeness.status === "complete" ? "Used for tailoring and checks." : "Incomplete: paste the full posting below."}</CardDescription></CardHeader>
        <CardContent className="space-y-3">
          <details open={ws.job.completeness.status !== "complete"}>
            <summary className="cursor-pointer text-sm font-medium">Show description ({ws.job.description.length} characters)</summary>
            <pre className="mt-2 max-h-96 overflow-auto whitespace-pre-wrap rounded-md border bg-muted/40 p-3 text-xs">{ws.job.description || "(empty)"}</pre>
            {ws.job.qualifications.length ? <><p className="mt-2 text-sm font-medium">Qualifications</p><ul className="list-disc pl-5 text-sm">{ws.job.qualifications.map((q, i) => <li key={i}>{q}</li>)}</ul></> : null}
          </details>
          <details>
            <summary className="cursor-pointer text-sm font-medium">Paste or edit the full description</summary>
            <ActionForm action={studioAction} submit="Save description">
              <Hidden values={{ intent: "supplement", jobId: ws.job.id, expectedVersion: String(ws.posting.version) }} />
              <Field label="Full job description" hint="Saved as a new description version; the original stays in the job's history."><Textarea name="description" rows={10} defaultValue={ws.job.description} /></Field>
            </ActionForm>
          </details>
        </CardContent>
      </Card>
      {recent.length ? <Card className="lg:col-span-2"><CardHeader><CardTitle>Recent AI and export tasks</CardTitle></CardHeader><CardContent><ul className="space-y-2">{recent.map((r) => <RunRow key={r.id} run={r} />)}</ul></CardContent></Card> : null}
    </div>
  );
}

function Checks({ ws }: { ws: Workspace }) {
  const r = ws.resume;
  const fit = ws.candidateFit;
  if (!r) {
    return (
      <div className="grid gap-6 lg:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle>No résumé generated yet</CardTitle>
            <CardDescription>Generate a job-specific résumé or start a manual draft on the Résumé tab to run evidence integrity, ATS readability, and job alignment checks.</CardDescription>
          </CardHeader>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle className="flex flex-wrap items-center gap-2">
              Candidate fit (independent of wording)
              {fit.score !== null ? <Badge variant="outline">{fit.score}% master fit</Badge> : null}
            </CardTitle>
            <CardDescription>{fit.note}</CardDescription>
          </CardHeader>
          <CardContent className="space-y-2 text-sm">
            <p className="text-xs text-muted-foreground">
              Verified matches: {fit.counts.verified_match} · Transferable: {fit.counts.transferable} · Partial: {fit.counts.partial} · Missing: {fit.counts.missing} · Unverified: {fit.counts.unverified}
            </p>
          </CardContent>
        </Card>
      </div>
    );
  }
  const ats = r.atsAnalysis;
  const q = r.writingQuality;
  const integrity = r.review.integrity;
  return (
    <div className="grid gap-6 lg:grid-cols-2">
      <Card className="lg:col-span-2">
        <CardHeader>
          <CardTitle className="flex flex-wrap items-center gap-2">
            Evidence integrity (pass/fail gate)
            <Badge variant={integrity.pass ? "success" : "danger"}>{integrity.pass ? "Pass" : `Fail (${integrity.blockingCount} blocking)`}</Badge>
          </CardTitle>
          <CardDescription>A high alignment or writing score never overrides a factual-integrity failure. Blocking issues must be resolved or explicitly confirmed before approval.</CardDescription>
        </CardHeader>
        <CardContent className="space-y-2 text-sm">
          {integrity.pass ? (
            <p className="text-muted-foreground">No unsupported numbers, unverified claims, altered protected fields or missing evidence links detected in résumé v{r.row.version}.</p>
          ) : (
            <ul className="list-disc space-y-1 pl-5 text-destructive">
              {r.review.blockingIssues.map((i) => <li key={i.id}><span className="font-medium">{i.location}:</span> {i.message}</li>)}
            </ul>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="flex flex-wrap items-center gap-2">
            ATS readability
            {ats.metrics.parsing.score !== null ? <Badge variant="outline">{ats.metrics.parsing.score}% internal</Badge> : null}
          </CardTitle>
          <CardDescription>Résumé v{r.row.version}: structure, headings, contact extraction and exported PDF/DOCX cross-validation. {ats.metrics.parsing.detail}</CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          <AtsList checks={r.review.ats} />
          {ws.resumeExport ? (
            <>
              <p className="text-sm font-medium">Exported files ({ws.resumeExport.pages} page{ws.resumeExport.pages === 1 ? "" : "s"})</p>
              <AtsList checks={ws.resumeExport.checks} />
            </>
          ) : <p className="text-xs text-muted-foreground">Export the approved version to run independent PDF and DOCX parser cross-checks.</p>}
          {ats.platform.advice.length ? (
            <div className="rounded-md border bg-muted/30 p-2.5 text-xs">
              <p className="font-medium">Platform note ({ats.platform.name})</p>
              <ul className="mt-1 list-disc space-y-0.5 pl-4 text-muted-foreground">{ats.platform.advice.map((a, i) => <li key={i}>{a}</li>)}</ul>
            </div>
          ) : null}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="flex flex-wrap items-center gap-2">
            Job alignment
            {ats.index !== null ? <Badge variant="outline">{ats.index}% ProRez index</Badge> : null}
          </CardTitle>
          <CardDescription>{ats.note}</CardDescription>
        </CardHeader>
        <CardContent className="space-y-3 text-sm">
          <div className="grid grid-cols-2 gap-2.5 text-xs">
            <div className="rounded-md border border-border/80 bg-surface-subtle/50 p-2.5">
              <span className="block text-[10.5px] font-semibold tracking-[0.05em] text-muted-foreground uppercase">Required</span>
              <span className="mt-0.5 block font-mono text-base font-semibold text-foreground tabular-nums">{ats.metrics.required.score !== null ? `${ats.metrics.required.score}%` : "—"}</span>
              <span className="text-[11px] text-muted-foreground">{ats.metrics.required.detail}</span>
            </div>
            <div className="rounded-md border border-border/80 bg-surface-subtle/50 p-2.5">
              <span className="block text-[10.5px] font-semibold tracking-[0.05em] text-muted-foreground uppercase">Preferred</span>
              <span className="mt-0.5 block font-mono text-base font-semibold text-foreground tabular-nums">{ats.metrics.preferred.score !== null ? `${ats.metrics.preferred.score}%` : "—"}</span>
              <span className="text-[11px] text-muted-foreground">{ats.metrics.preferred.detail}</span>
            </div>
            <div className="rounded-md border border-border/80 bg-surface-subtle/50 p-2.5">
              <span className="block text-[10.5px] font-semibold tracking-[0.05em] text-muted-foreground uppercase">Keywords</span>
              <span className="mt-0.5 block font-mono text-base font-semibold text-foreground tabular-nums">{ats.metrics.keywords.score !== null ? `${ats.metrics.keywords.score}%` : "—"}</span>
              <span className="text-[11px] text-muted-foreground">{ats.metrics.keywords.detail}</span>
            </div>
            <div className="rounded-md border border-border/80 bg-surface-subtle/50 p-2.5">
              <span className="block text-[10.5px] font-semibold tracking-[0.05em] text-muted-foreground uppercase">Evidence depth</span>
              <span className="mt-0.5 block font-mono text-base font-semibold text-foreground tabular-nums">{ats.metrics.evidence.score !== null ? `${ats.metrics.evidence.score}%` : "—"}</span>
              <span className="text-[11px] text-muted-foreground">{ats.metrics.evidence.detail}</span>
            </div>
          </div>
          {r.alignment.requirements.length ? (
            <ul className="space-y-1">
              {r.alignment.requirements.map((q) => (
                <li key={q.skillId} className="flex flex-wrap items-center gap-2">
                  <Badge variant={q.status === "covered" ? "success" : q.status === "available" ? "warning" : q.status === "alternative" ? "outline" : "danger"}>{q.status === "covered" ? "In résumé" : q.status === "available" ? "In master; not shown" : q.status === "alternative" ? `Alternative to ${q.alternativeTo ?? "another option"}` : "Gap"}</Badge>
                  <span className="font-medium">{q.name}</span><span className="text-xs text-muted-foreground">{q.priority}</span>
                </li>
              ))}
            </ul>
          ) : <p className="text-muted-foreground">{HEURISTIC_NOTE}</p>}
          {ats.issues.length ? (
            <details>
              <summary className="cursor-pointer text-xs font-medium">Actionable alignment notes ({ats.issues.length})</summary>
              <ul className="mt-1.5 space-y-1 text-xs text-muted-foreground">{ats.issues.slice(0, 10).map((it, i) => <li key={i}><span className="font-medium text-foreground">[{it.severity}] {it.title}:</span> {it.detail}</li>)}</ul>
            </details>
          ) : null}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="flex flex-wrap items-center gap-2">
            Writing quality
            <Badge variant="outline">{q.score}% internal</Badge>
          </CardTitle>
          <CardDescription>{q.note}</CardDescription>
        </CardHeader>
        <CardContent className="space-y-3 text-sm">
          <div className="grid grid-cols-2 gap-2.5 text-xs">
            {(Object.entries(q.metrics) as [string, { score: number; weight: number; detail: string }][]).map(([k, m]) => (
              <div key={k} className="rounded-md border border-border/80 bg-surface-subtle/50 p-2.5">
                <span className="block text-[10.5px] font-semibold tracking-[0.05em] text-muted-foreground uppercase">{k} ({m.weight}%)</span>
                <span className="mt-0.5 block font-mono text-base font-semibold text-foreground tabular-nums">{m.score}%</span>
              </div>
            ))}
          </div>
          {q.deductions.length ? (
            <ul className="list-disc space-y-1 pl-5 text-xs">
              {q.deductions.map((d, i) => <li key={i}><span className="font-medium">{d.detail}</span> <span className="text-muted-foreground">{d.fix}</span></li>)}
            </ul>
          ) : <p className="text-xs text-muted-foreground">No writing-quality deductions detected.</p>}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="flex flex-wrap items-center gap-2">
            Candidate fit (independent of wording)
            {fit.score !== null ? <Badge variant="outline">{fit.score}% master fit</Badge> : null}
          </CardTitle>
          <CardDescription>{fit.note}</CardDescription>
        </CardHeader>
        <CardContent className="space-y-2 text-sm">
          <p className="text-xs text-muted-foreground">
            Verified matches: {fit.counts.verified_match} · Transferable: {fit.counts.transferable} · Partial: {fit.counts.partial} · Missing: {fit.counts.missing} · Unverified: {fit.counts.unverified}
          </p>
          {fit.items.length ? (
            <ul className="max-h-60 space-y-1 overflow-auto text-xs">
              {fit.items.slice(0, 20).map((it) => (
                <li key={it.id} className="flex flex-wrap items-baseline gap-1.5">
                  <Badge variant={it.category === "verified_match" ? "success" : it.category === "transferable" || it.category === "partial" ? "warning" : it.category === "missing" || it.category === "unverified" ? "danger" : "muted"}>
                    {it.category.replace("_", " ")}
                  </Badge>
                  <span>{it.text}</span>
                </li>
              ))}
            </ul>
          ) : <p className="text-xs text-muted-foreground">No structured qualifications extracted from the posting.</p>}
        </CardContent>
      </Card>

      <Card className="lg:col-span-2">
        <CardHeader><CardTitle>AI alignment analysis</CardTitle><CardDescription>Requirement-by-requirement review against résumé v{r.row.version} and the current job description. Cached per version; re-run after approved changes. The result is advice, not a score.</CardDescription></CardHeader>
        <CardContent className="space-y-4">
          <ActionForm action={studioAction} submit="Run alignment analysis">
            <Hidden values={{ intent: "alignment", applicationId: ws.app!.id, artifactId: r.row.id }} />
            <ProviderSelect providers={ws.providers} exclude={["plan"]} />
          </ActionForm>
          {ws.aiAlignment.map((a) => (
            <div key={a.provider} className="space-y-2 rounded-md border p-3 text-sm">
              <p className="text-xs text-muted-foreground">{PROVIDER_LABEL[a.provider] ?? a.provider}, {formatDateTime(a.createdAt.toISOString())}</p>
              <p>{a.result.summary}</p>
              <ul className="space-y-1">{a.result.requirements.map((q, i) => <li key={i}><Badge variant={q.coverage === "strong" ? "success" : q.coverage === "partial" ? "warning" : "danger"}>{q.coverage}</Badge> {q.requirement} <span className="text-xs text-muted-foreground">({q.kind}) {q.evidence}</span></li>)}</ul>
              {a.result.missingQualifications.length ? <><p className="font-medium">Missing qualifications</p><ul className="list-disc pl-5">{a.result.missingQualifications.map((m, i) => <li key={i}>{m}</li>)}</ul></> : null}
              {a.result.terminology.length ? <><p className="font-medium">Terminology</p><ul className="list-disc pl-5">{a.result.terminology.map((t, i) => <li key={i}>{t.term}: {t.supported ? "supported by your evidence" : "not supported, do not add"}{t.note ? ` (${t.note})` : ""}</li>)}</ul></> : null}
              {a.result.suggestions.length ? <><p className="font-medium">Suggestions</p><ul className="list-disc pl-5">{a.result.suggestions.map((t, i) => <li key={i}>{t}</li>)}</ul></> : null}
              {a.result.unsupportedClaims.length ? <><p className="font-medium text-destructive">Unsupported claims</p><ul className="list-disc pl-5">{a.result.unsupportedClaims.map((t, i) => <li key={i}>{t.text}: {t.reason}</li>)}</ul></> : null}
            </div>
          ))}
        </CardContent>
      </Card>
    </div>
  );
}

function Submit({ ws }: { ws: Workspace }) {
  const app = ws.app!;
  const approvedResumes = ws.resumes.filter((v) => v.approvedAt);
  const approvedLetters = ws.letters.filter((v) => v.approvedAt);
  const today = new Date().toLocaleDateString("en-CA", { timeZone: "America/Edmonton" });
  const pinned = app.submittedResumeId ? ws.resumes.find((v) => v.id === app.submittedResumeId) : null;
  const pinnedLetter = app.submittedCoverLetterId ? ws.letters.find((v) => v.id === app.submittedCoverLetterId) : null;
  const next = allowedSubmissionTransitions(app.submissionStatus).filter((s) => s !== "submitted" || app.submittedResumeId);
  return (
    <div className="grid gap-6 lg:grid-cols-2">
      <Card>
        <CardHeader><CardTitle>Apply on the employer&apos;s site</CardTitle><CardDescription>ProRez never submits applications. Download your approved files, apply on the employer&apos;s portal, then record it here.</CardDescription></CardHeader>
        <CardContent className="space-y-3 text-sm">
          {app.applicationUrl ? <Button asChild><a href={app.applicationUrl} target="_blank" rel="noopener noreferrer nofollow">Open application page <ExternalLink /></a></Button> : <p className="text-muted-foreground">No application link recorded.</p>}
          <ActionForm action={studioAction} submit="Save link and requisition ID">
            <Hidden values={{ intent: "links", applicationId: app.id }} />
            <Field label="Application URL"><Input name="applicationUrl" type="url" defaultValue={app.applicationUrl ?? ""} /></Field>
            <Field label="Requisition / job ID"><Input name="requisitionId" defaultValue={app.requisitionId ?? ""} maxLength={120} /></Field>
          </ActionForm>
          <p className="font-medium">Downloads</p>
          {ws.exports.length ? <ul className="space-y-1">{ws.exports.map((f) => <li key={f.id}><a className="underline" href={`/documents/${f.id}/download`}>{f.originalFilename}</a> <span className="text-xs text-muted-foreground">(v{f.meta.artifactVersion})</span></li>)}</ul> : <p className="text-muted-foreground">Approve and export your documents on the Résumé and Cover letter tabs.</p>}
        </CardContent>
      </Card>
      <Card>
        <CardHeader><CardTitle>{pinned ? "Submitted" : "Mark as submitted"}</CardTitle><CardDescription>Records the exact approved versions you sent. They stay unchanged even if you edit the documents later.</CardDescription></CardHeader>
        <CardContent className="space-y-3 text-sm">
          {pinned ? (
            <>
              <p>Applied {app.submittedAt?.toISOString().slice(0, 10)} with résumé v{pinned.version}{pinnedLetter ? ` and cover letter v${pinnedLetter.version}` : " (no cover letter)"}.</p>
              {next.length ? (
                <ActionForm action={studioAction} submit="Update status">
                  <Hidden values={{ intent: "status", applicationId: app.id, expectedStatus: app.submissionStatus, today, submittedOn: app.submittedAt?.toISOString().slice(0, 10) ?? today }} />
                  <Field label="New status"><select name="to" className="h-9 rounded-md border bg-background px-2 text-sm">{next.map((s) => <option key={s} value={s}>{STATUS_LABEL[s]}</option>)}</select></Field>
                  <Field label="Note (optional)"><Input name="note" maxLength={2000} /></Field>
                </ActionForm>
              ) : null}
            </>
          ) : approvedResumes.length ? (
            <ActionForm action={studioAction} submit="Record as submitted">
              <Hidden values={{ intent: "submit", applicationId: app.id, today, applicationUrl: app.applicationUrl ?? "", requisitionId: app.requisitionId ?? "" }} />
              <Field label="Résumé sent"><select name="resumeId" className="h-9 rounded-md border bg-background px-2 text-sm">{approvedResumes.map((v) => <option key={v.id} value={v.id}>Résumé v{v.version}</option>)}</select></Field>
              <Field label="Cover letter sent"><select name="coverLetterId" className="h-9 rounded-md border bg-background px-2 text-sm"><option value="">None</option>{approvedLetters.map((v) => <option key={v.id} value={v.id}>Cover letter v{v.version}</option>)}</select></Field>
              <Field label="Date applied"><Input name="submittedOn" type="date" defaultValue={today} max={today} /></Field>
              <Field label="Note (optional)"><Input name="note" maxLength={2000} /></Field>
            </ActionForm>
          ) : <p className="text-muted-foreground">Approve a résumé version first.</p>}
          <p className="font-medium">History</p>
          <ul className="space-y-1">
            {ws.events.map((e) => <li key={e.id} className="text-xs"><span className="text-muted-foreground">{formatDateTime(e.occurredAt.toISOString())}</span> {e.message ?? `${e.type.replace(/_/g, " ")}${e.toValue ? ` → ${STATUS_LABEL[e.toValue] ?? e.toValue}` : ""}`}{e.source !== "manual" ? ` (${e.source})` : ""}</li>)}
          </ul>
          <p className="text-xs text-muted-foreground">Full tracking (interviews, notes) is on the <Link className="underline" href="/applications">Applications</Link> page.</p>
        </CardContent>
      </Card>
    </div>
  );
}
