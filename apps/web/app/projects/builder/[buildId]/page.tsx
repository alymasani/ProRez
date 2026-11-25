import type { Metadata } from "next";
import type { ReactNode } from "react";
import Link from "next/link";
import { Suspense } from "react";
import { connection } from "next/server";
import { notFound } from "next/navigation";
import { ArrowLeft } from "lucide-react";
import { ActionForm } from "@/components/action-form";
import { PageHeader } from "@/components/page-header";
import { TableSkeleton } from "@/components/page-skeletons";
import { PreviewNotice } from "@/components/states";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input, NativeSelect, Textarea } from "@/components/ui/input";
import { AutoRefresh } from "@/components/projects/auto-refresh";
import { requireOwner } from "@/lib/auth/session";
import { getMutationAvailability } from "@/lib/auth/server-actor";
import { getPrisma } from "@/lib/db/client";
import { formatDateTime } from "@/lib/format";
import { EVIDENCE_LABELS } from "@/lib/projects/gap";
import { loadBuild } from "@/lib/projects/load";
import { buildConstraintsSchema } from "@/lib/projects/schemas";
import { BUILD_STATUS_LABELS, isActiveBuild, type BuildStatus } from "@/lib/projects/state";
import { resolveDataSource } from "@/lib/repositories/source";
import { projectBuilderAction } from "../actions";

export const metadata: Metadata = { title: "Project build" };
type Data = NonNullable<Awaited<ReturnType<typeof loadBuild>>>;

export default function BuildPage({ params, searchParams }: PageProps<"/projects/builder/[buildId]">) {
  return (
    <div className="min-w-0 space-y-6">
      <Button asChild variant="ghost" size="sm" className="-ml-2"><Link href="/projects/builder"><ArrowLeft /> AI Project Builder</Link></Button>
      <Suspense fallback={<TableSkeleton label="Loading project…" rows={6} />}><Content params={params} searchParams={searchParams} /></Suspense>
    </div>
  );
}

const Hidden = ({ buildId, intent, extra = {} }: { buildId: string; intent: string; extra?: Record<string, string> }) => (
  <><input type="hidden" name="buildId" value={buildId} /><input type="hidden" name="intent" value={intent} />{Object.entries(extra).map(([k, v]) => <input key={k} type="hidden" name={k} value={v} />)}</>
);
const Field = ({ label, children }: { label: string; children: ReactNode }) => <label className="grid gap-1 text-sm">{label}{children}</label>;
const Pre = ({ children, label }: { children: ReactNode; label: string }) => (
  <pre aria-label={label} className="max-h-80 max-w-full overflow-auto rounded-md border bg-muted/40 p-2 text-xs whitespace-pre-wrap break-words">{children}</pre>
);
const pct = (v: unknown) => (typeof v === "number" ? `${Math.round(v * 100)}%` : "—");

async function Content({ params, searchParams }: { params: PageProps<"/projects/builder/[buildId]">["params"]; searchParams: PageProps<"/projects/builder/[buildId]">["searchParams"] }) {
  await connection();
  if (resolveDataSource(process.env) !== "database") return <PreviewNotice title="Database mode required">The Project Builder needs the database.</PreviewNotice>;
  const { userId } = await requireOwner();
  const { buildId } = await params;
  const sp = await searchParams;
  if (!/^[0-9a-f-]{36}$/.test(buildId)) notFound();
  const data = await loadBuild(getPrisma(), userId, buildId, typeof sp.file === "string" ? sp.file : null);
  if (!data) notFound();
  const { build } = data;
  const status = build.status as BuildStatus;
  const saving = getMutationAvailability().enabled;
  const openTasks = build.tasks.filter((t) => t.status === "queued" || t.status === "running");
  const active = isActiveBuild(status) || openTasks.length > 0 || ["queued", "running", "cancelling"].includes(data.exec?.status ?? "");
  return (
    <div className="min-w-0 space-y-6">
      <AutoRefresh active={active} />
      <PageHeader
        eyebrow={<span className="flex flex-wrap gap-1.5"><Badge variant="secondary">{BUILD_STATUS_LABELS[status]}</Badge><Badge variant="outline">{build.tier}</Badge></span>}
        title={build.title}
        description={build.job ? `${build.job.title} · ${build.job.company}` : "The job was removed; the plan is kept."}
        actions={build.job ? <Button asChild variant="outline"><Link href={`/jobs/${encodeURIComponent(build.job.id)}`}>View job</Link></Button> : null}
      />
      {openTasks.map((t) => <PreviewNotice key={t.id} title={`AI ${t.kind} ${t.status}`}>The desktop worker is generating this with the AI planner. This page refreshes automatically.</PreviewNotice>)}
      {build.tasks.filter((t) => t.status === "failed").slice(0, 1).map((t) => <p key={t.id} role="alert" className="rounded-md border border-destructive/30 bg-destructive/5 p-3 text-sm text-destructive">Last AI {t.kind} failed: {t.error}</p>)}
      <GapSection data={data} saving={saving} />
      <ProposalsSection data={data} saving={saving} />
      <BlueprintSection data={data} saving={saving} />
      <ExecutionSection data={data} saving={saving} />
      <PublicationSection data={data} saving={saving} />
    </div>
  );
}

function GapSection({ data, saving }: { data: Data; saving: boolean }) {
  const r = data.report;
  if (!r) return null;
  const groups = (["direct", "strong_transfer", "partial", "missing_evidence", "confirmed_gap", "unknown"] as const).map((k) => ({ k, rows: r.requirements.filter((q) => q.evidence === k) })).filter((g) => g.rows.length);
  return (
    <Card>
      <CardHeader>
        <CardTitle>1 · Skill-gap analysis</CardTitle>
        <CardDescription>Deterministic: the job&apos;s stored description (version {r.job.version}) against your Master Skills (profile version {r.profile.version}: {r.profile.confirmedSkills} confirmed of {r.profile.skills} skills).</CardDescription>
      </CardHeader>
      <CardContent className="space-y-4 text-sm">
        {data.stale ? <p role="alert" className="rounded-md border border-amber-500/30 bg-amber-500/10 p-2">Your skills or the job description changed since this analysis.</p> : null}
        {r.warnings.map((w) => <p key={w} className="text-amber-800 dark:text-amber-300">{w}</p>)}
        <div className="grid gap-3 lg:grid-cols-2">
          {groups.map((g) => (
            <div key={g.k} className="min-w-0 rounded-md border p-2">
              <p className="font-medium">{EVIDENCE_LABELS[g.k]} ({g.rows.length})</p>
              <ul className="mt-1 space-y-1">
                {g.rows.map((q) => <li key={q.id} className="min-w-0"><span className="font-medium">{q.name}</span> <span className="text-xs text-muted-foreground">· {q.priority} · {q.basis}</span></li>)}
              </ul>
            </div>
          ))}
        </div>
        {r.nonProjectRemediable.length ? (
          <div className="rounded-md border p-2">
            <p className="font-medium">Not addressable by a project ({r.nonProjectRemediable.length})</p>
            <ul className="mt-1 list-disc pl-5">{r.nonProjectRemediable.map((n, i) => <li key={i} className="break-words">{n.reason} <span className="text-xs text-muted-foreground">“{n.text.slice(0, 160)}”</span></li>)}</ul>
          </div>
        ) : null}
        {r.priorities.length ? (
          <div className="min-w-0 rounded-md border p-2">
            <p className="font-medium">Prioritised development areas</p>
            <ol className="mt-1 list-decimal pl-5">{r.priorities.slice(0, 8).map((p) => <li key={p.skillId}>{p.name} <span className="text-xs text-muted-foreground">({p.score}) {p.rationale}</span></li>)}</ol>
          </div>
        ) : null}
        {saving ? <ActionForm action={projectBuilderAction} submit="Re-run analysis"><Hidden buildId={data.build.id} intent="reanalyze" /></ActionForm> : null}
      </CardContent>
    </Card>
  );
}

function ProposalsSection({ data, saving }: { data: Data; saving: boolean }) {
  const { build } = data;
  const c = buildConstraintsSchema.parse(build.constraints ?? {});
  const planning = ["analyzed", "proposals_ready", "proposal_selected", "blueprint_ready"].includes(build.status);
  const latest = data.proposals.length ? data.proposals[0].batch : 0;
  const current = data.proposals.filter((p) => p.batch === latest || p.status === "saved" || p.status === "selected");
  return (
    <Card>
      <CardHeader>
        <CardTitle>2 · Project proposals</CardTitle>
        <CardDescription>Scores are an explainable rubric (relevance, gap coverage, depth, differentiation, feasibility, learning), not a prediction of hiring success. Nothing is built until you approve a blueprint.</CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {saving && planning ? (
          <details className="rounded-md border p-2 text-sm">
            <summary className="cursor-pointer font-medium">Objectives and constraints</summary>
            <ActionForm action={projectBuilderAction} submit="Save constraints">
              <Hidden buildId={build.id} intent="constraints" />
              <Field label="Objectives"><Textarea name="objectives" maxLength={1500} defaultValue={c.objectives} /></Field>
              <div className="grid gap-3 sm:grid-cols-2">
                <Field label="Technologies to include (comma-separated)"><Input name="include" defaultValue={c.includeTechnologies.join(", ")} /></Field>
                <Field label="Technologies to avoid"><Input name="avoid" defaultValue={c.avoidTechnologies.join(", ")} /></Field>
                <Field label="Complexity tier"><NativeSelect name="tier" defaultValue={build.tier}><option value="standard">Standard</option><option value="advanced">Advanced</option><option value="flagship">Flagship</option></NativeSelect></Field>
                <Field label="Novelty"><NativeSelect name="novelty" defaultValue={c.novelty}><option value="prefer_new">Prefer new territory</option><option value="neutral">Neutral</option><option value="allow_reuse">Allow reuse of existing work</option></NativeSelect></Field>
                <Field label="Number of proposals"><Input name="proposalCount" type="number" min={1} max={5} defaultValue={c.proposalCount} /></Field>
              </div>
            </ActionForm>
          </details>
        ) : null}
        {saving && planning ? (
          <div className="flex flex-wrap gap-3">
            <ActionForm action={projectBuilderAction} submit={data.proposals.length ? "Regenerate (local planner)" : "Generate proposals (local planner)"}><Hidden buildId={build.id} intent="ideate" extra={{ provider: "local" }} /></ActionForm>
            <ActionForm action={projectBuilderAction} submit="Generate with AI (Claude Code, uses your plan)" confirmation="Generate proposals with Claude Code? This uses your Claude usage (capped per call)."><Hidden buildId={build.id} intent="ideate" extra={{ provider: "claude-code" }} /></ActionForm>
          </div>
        ) : null}
        {current.length ? (
          <div className="max-w-full overflow-x-auto rounded-md border">
            <table className="w-full min-w-[640px] table-fixed text-xs" aria-label="Proposal comparison">
              <thead className="bg-muted/40 text-left"><tr><th className="p-2">Proposal</th><th className="w-20 p-2">Total</th><th className="w-16 p-2">Rel.</th><th className="w-16 p-2">Gaps</th><th className="w-16 p-2">Depth</th><th className="w-16 p-2">Novel</th><th className="w-16 p-2">Feas.</th><th className="w-16 p-2">Learn</th></tr></thead>
              <tbody>{current.map((p) => (
                <tr key={p.id} className="border-t"><td className="truncate p-2" title={p.title}>{p.title}</td><td className="p-2 font-medium">{p.totalScore}</td>
                  {["jobRelevance", "gapCoverage", "engineeringDepth", "differentiation", "feasibility", "learningValue"].map((k) => <td key={k} className="p-2">{pct(p.scores[k])}</td>)}</tr>
              ))}</tbody>
            </table>
          </div>
        ) : null}
        <ul className="grid gap-4 xl:grid-cols-2">
          {current.map((p) => {
            const novelty = p.scores.novelty as { similarity?: number; title?: string | null; nearDuplicate?: boolean } | undefined;
            const feas = p.scores.feasibility as { issues?: string[] } | undefined;
            const expl = p.scores.explanation as { coveredGaps?: string[]; coveredRequirements?: { name: string; priority: string }[] } | undefined;
            return (
              <li key={p.id} className="min-w-0 space-y-2 rounded-lg border p-3 text-sm">
                <div className="flex flex-wrap items-center gap-1.5"><span className="font-medium">{p.title}</span><Badge variant={p.status === "selected" ? "success" : p.status === "rejected" ? "muted" : "outline"}>{p.status}</Badge><Badge variant="secondary">{p.proposal.runtime}</Badge><Badge variant="outline">{p.provider}</Badge></div>
                <p>{p.proposal.pitch}</p>
                <p className="text-xs text-muted-foreground">Problem: {p.proposal.problem}</p>
                <p className="text-xs"><span className="font-medium">Gaps addressed:</span> {expl?.coveredGaps?.join(", ") || "none of the prioritised gaps"}</p>
                <p className="text-xs"><span className="font-medium">Job requirements touched:</span> {expl?.coveredRequirements?.map((r) => `${r.name} (${r.priority})`).join(", ") || "—"}</p>
                <p className="text-xs"><span className="font-medium">Leverages:</span> {p.proposal.existingSkillsLeveraged.join(", ") || "—"} · <span className="font-medium">New:</span> {p.proposal.newTechnologies.join(", ")}</p>
                <details className="text-xs"><summary className="cursor-pointer">Challenges, architecture, risks</summary>
                  <ul className="mt-1 list-disc pl-5">{p.proposal.challenges.map((x) => <li key={x}>{x}</li>)}</ul>
                  <ul className="mt-1 list-disc pl-5">{p.proposal.architecture.map((x) => <li key={x.name}><span className="font-medium">{x.name}</span>: {x.responsibility}</li>)}</ul>
                  <ul className="mt-1 list-disc pl-5">{p.proposal.risks.map((x) => <li key={x}>Risk: {x}</li>)}</ul>
                </details>
                {novelty?.nearDuplicate ? <p className="text-xs text-amber-800 dark:text-amber-300">Similar to existing work: {novelty.title} ({pct(novelty.similarity)} overlap).</p> : null}
                {feas?.issues?.length ? <p className="text-xs text-amber-800 dark:text-amber-300">{feas.issues.join(" ")}</p> : null}
                {saving && ["proposals_ready", "proposal_selected", "blueprint_ready"].includes(data.build.status) ? (
                  <div className="flex flex-wrap gap-2">
                    {p.status !== "selected" ? <ActionForm action={projectBuilderAction} submit="Select"><Hidden buildId={data.build.id} intent="proposal" extra={{ proposalId: p.id, status: "selected" }} /></ActionForm> : null}
                    {p.status !== "saved" ? <ActionForm action={projectBuilderAction} submit="Save idea"><Hidden buildId={data.build.id} intent="proposal" extra={{ proposalId: p.id, status: "saved" }} /></ActionForm> : null}
                    {p.status !== "rejected" ? <ActionForm action={projectBuilderAction} submit="Reject" danger><Hidden buildId={data.build.id} intent="proposal" extra={{ proposalId: p.id, status: "rejected" }} /></ActionForm> : null}
                  </div>
                ) : null}
              </li>
            );
          })}
        </ul>
      </CardContent>
    </Card>
  );
}

function BlueprintSection({ data, saving }: { data: Data; saving: boolean }) {
  const { build, blueprint: b } = data;
  if (!build.selectedProposalId && !b) return null;
  const editable = ["proposal_selected", "blueprint_ready"].includes(build.status);
  const current = build.blueprints.find((x) => x.id === build.currentBlueprintId);
  return (
    <Card>
      <CardHeader>
        <CardTitle>3 · Architecture and milestones</CardTitle>
        <CardDescription>{current ? `Version ${current.version} · ${current.status} · ${current.provider}${current.approvedAt ? ` · approved ${formatDateTime(current.approvedAt.toISOString())}` : ""}` : "Generate a blueprint for the selected proposal."}</CardDescription>
      </CardHeader>
      <CardContent className="space-y-4 text-sm">
        {saving && editable ? (
          <div className="flex flex-wrap gap-3">
            <ActionForm action={projectBuilderAction} submit={b ? "Regenerate (local)" : "Generate blueprint (local)"}><Hidden buildId={build.id} intent="blueprint" extra={{ provider: "local" }} /></ActionForm>
            <ActionForm action={projectBuilderAction} submit="Generate with AI" confirmation="Generate the blueprint with Claude Code? This uses your Claude usage.">
              <Hidden buildId={build.id} intent="blueprint" extra={{ provider: "claude-code" }} />
              <Field label="Change request (optional)"><Textarea name="changeRequest" maxLength={1500} /></Field>
            </ActionForm>
          </div>
        ) : null}
        {b ? (
          <>
            <p>{b.summary}</p>
            <div className="grid gap-3 lg:grid-cols-2">
              <div className="min-w-0 rounded-md border p-2"><p className="font-medium">Components</p><ul className="list-disc pl-5">{b.architecture.components.map((c) => <li key={c.name}><span className="font-medium">{c.name}</span>: {c.responsibility}</li>)}</ul></div>
              <div className="min-w-0 rounded-md border p-2"><p className="font-medium">Stack</p><ul className="list-disc pl-5">{b.stack.map((s) => <li key={s.technology}>{s.technology}: {s.purpose}</li>)}</ul><p className="mt-1 text-xs">Network: {b.networkPermission === "registry" ? "package registry for install only" : "none"} · External services: {b.externalServices.join(", ") || "none"}</p></div>
            </div>
            <details className="rounded-md border p-2"><summary className="cursor-pointer font-medium">Architecture details and decisions</summary>
              <dl className="mt-2 grid gap-1">{(["dataFlow", "persistence", "concurrency", "security", "observability", "errorHandling", "recovery", "performance", "deployment"] as const).map((k) => <div key={k}><dt className="inline font-medium">{k}: </dt><dd className="inline">{b.architecture[k]}</dd></div>)}</dl>
              <ul className="mt-2 list-disc pl-5">{b.decisions.map((d) => <li key={d.decision}><span className="font-medium">{d.decision}: {d.choice}</span> (vs {d.alternatives.join(", ")}). {d.tradeoffs} Testing: {d.testing}</li>)}</ul>
            </details>
            <ol className="space-y-2">{b.milestones.map((m, i) => (
              <li key={m.key} className="min-w-0 rounded-md border p-2">
                <p className="font-medium">{i + 1}. {m.title} <span className="font-mono text-xs text-muted-foreground">{m.key}{m.dependsOn.length ? ` ← ${m.dependsOn.join(", ")}` : ""}</span></p>
                <p>{m.objective}</p>
                <p className="text-xs"><span className="font-medium">Acceptance:</span> {m.acceptance.join("; ")}</p>
                <p className="text-xs"><span className="font-medium">Tests:</span> {m.tests.join("; ")}</p>
              </li>
            ))}</ol>
            <p className="text-xs">Commands: {[b.commands.install, b.commands.build, b.commands.lint, b.commands.test].filter(Boolean).map((c) => <code key={c} className="mr-2 rounded bg-muted px-1">{c}</code>)}</p>
            <p className="text-xs">Requirement trace: {b.requirementTrace.map((t) => `${t.skill} → ${t.milestoneKeys.join(", ") || "not planned"}`).join("; ") || "—"}</p>
            {saving && editable ? (
              <details className="rounded-md border p-2"><summary className="cursor-pointer font-medium">Edit blueprint (creates a new version)</summary>
                <ActionForm action={projectBuilderAction} submit="Save new version">
                  <Hidden buildId={build.id} intent="editBlueprint" />
                  <Field label="Change note"><Input name="note" maxLength={500} /></Field>
                  <Field label="Blueprint JSON"><Textarea name="content" className="min-h-64 font-mono text-xs" defaultValue={JSON.stringify(b, null, 2)} /></Field>
                </ActionForm>
              </details>
            ) : null}
            {build.blueprints.length > 1 ? <p className="text-xs text-muted-foreground">History: {build.blueprints.map((v) => `v${v.version} ${v.status} (${v.changeNote || v.provider})`).join(" · ")}</p> : null}
            {saving && build.status === "blueprint_ready" ? <ActionForm action={projectBuilderAction} submit="Request approval"><Hidden buildId={build.id} intent="requestApproval" /></ActionForm> : null}
            {saving && build.status === "awaiting_approval" ? (
              <div className="rounded-md border border-primary/40 p-3">
                <p className="font-medium">Approve this blueprint</p>
                <ActionForm action={projectBuilderAction} submit="Approve blueprint (immutable)">
                  <Hidden buildId={build.id} intent="approve" />
                  {[["confirmScope", "I approve the project concept, scope and milestones."], ["confirmTechnologies", `I approve the technologies: ${b.stack.map((s) => s.technology).join(", ")}.`], ["confirmExternalServices", `External services: ${b.externalServices.join(", ") || "none"}.`], ["confirmExecution", "Allow the local coding agent to write files in an isolated workspace and run builds/tests in the Docker sandbox."]].map(([n, l]) => (
                    <label key={n} className="flex items-start gap-2"><input type="checkbox" name={n} required className="mt-1" /> {l}</label>
                  ))}
                  {b.networkPermission === "registry" ? <label className="flex items-start gap-2"><input type="checkbox" name="allowRegistryNetwork" className="mt-1" /> Allow package-registry network access for the dependency install step only.</label> : null}
                  <div className="grid gap-3 sm:grid-cols-3">
                    <Field label="GitHub owner"><Input name="repoOwner" required defaultValue="" placeholder="your-github-login" /></Field>
                    <Field label="Repository name"><Input name="repoName" required defaultValue={b.title.toLowerCase().replace(/[^a-z0-9]+/g, "-").slice(0, 60).replace(/^-|-$/g, "")} /></Field>
                    <Field label="Visibility"><NativeSelect name="visibility" defaultValue="private"><option value="private">Private</option><option value="public">Public</option></NativeSelect></Field>
                  </div>
                  <p className="text-xs text-muted-foreground">Publishing to GitHub needs a separate approval after review.</p>
                </ActionForm>
              </div>
            ) : null}
          </>
        ) : null}
      </CardContent>
    </Card>
  );
}

function ExecutionSection({ data, saving }: { data: Data; saving: boolean }) {
  const { build, exec } = data;
  const status = build.status as BuildStatus;
  if (!["approved", "queued", "preparing_workspace", "implementing", "testing", "repairing", "awaiting_review", "completed", "failed", "cancelled"].includes(status) || (status === "cancelled" && !exec)) return null;
  const review = data.review;
  const findings = (review?.findings ?? {}) as {
    reasons?: string[]; warnings?: string[]; secrets?: unknown[]; unsafe?: { rule: string; file: string; line: number }[];
    deterministicOutcome?: string;
    independent?: { criteria: { milestone: string; criterion: string; status: string; evidence: string }[]; weakTests: string[]; architectureIssues: string[]; securityConcerns: string[]; limitations: string[]; summary: string };
  };
  const ind = findings.independent;
  return (
    <Card>
      <CardHeader>
        <CardTitle>4 · Implementation, tests and review</CardTitle>
        <CardDescription>{exec ? `Execution ${exec.status} · agent ${exec.agentProvider}${exec.agentModel ? `/${exec.agentModel}` : ""} · milestone ${exec.currentMilestone ?? "—"} (${exec.milestoneIndex} verified) · repairs ${exec.repairs} · cost $${Number((exec.usage as { costUsd?: number }).costUsd ?? 0).toFixed(2)}` : "Queue the approved blueprint to build it on this desktop."}</CardDescription>
      </CardHeader>
      <CardContent className="space-y-4 text-sm">
        {exec?.error ? <p role="alert" className="break-words text-destructive">{exec.error}</p> : null}
        {saving ? (
          <div className="flex flex-wrap gap-3">
            {status === "approved" ? (
              <ActionForm action={projectBuilderAction} submit="Start build">
                <Hidden buildId={build.id} intent="queue" />
                <Field label="Run only the first N milestones (optional)"><Input name="milestoneLimit" type="number" min={1} max={12} className="w-32" /></Field>
              </ActionForm>
            ) : null}
            {exec && ["queued", "running"].includes(exec.status) ? <ActionForm action={projectBuilderAction} submit="Pause after this milestone"><Hidden buildId={build.id} intent="pause" /></ActionForm> : null}
            {exec?.status === "paused" ? <ActionForm action={projectBuilderAction} submit="Resume"><Hidden buildId={build.id} intent="resume" /></ActionForm> : null}
            {exec && ["queued", "running", "paused"].includes(exec.status) ? <ActionForm action={projectBuilderAction} submit="Cancel build" danger confirmation="Cancel this build? The running agent and sandbox are stopped."><Hidden buildId={build.id} intent="cancel" /></ActionForm> : null}
            {["failed", "cancelled"].includes(status) && exec ? <ActionForm action={projectBuilderAction} submit="Retry from last verified milestone"><Hidden buildId={build.id} intent="retry" /></ActionForm> : null}
            {status === "awaiting_review" && exec && data.blueprint && exec.milestoneIndex < data.blueprint.milestones.length ? (
              <ActionForm action={projectBuilderAction} submit={`Continue remaining milestones (${data.blueprint.milestones.length - exec.milestoneIndex})`} confirmation="Continue building the remaining milestones? Verified milestones are kept, and any unapproved publication review is discarded.">
                <Hidden buildId={build.id} intent="continue" />
              </ActionForm>
            ) : null}
            {status === "awaiting_review" ? <ActionForm action={projectBuilderAction} submit="Accept and add to portfolio (AI-assisted, unverified)"><Hidden buildId={build.id} intent="accept" /></ActionForm> : null}
          </div>
        ) : null}
        {review ? (
          <div className="rounded-md border p-2">
            <p className="font-medium">Quality gate: <Badge variant={review.outcome.startsWith("passed") ? "success" : review.outcome === "awaiting_human_review" ? "warning" : "danger"}>{review.outcome.replaceAll("_", " ")}</Badge></p>
            <ul className="mt-1 list-disc pl-5 text-xs">{[...(findings.reasons ?? []), ...(findings.warnings ?? [])].map((x) => <li key={x} className="break-words">{x}</li>)}</ul>
            {findings.unsafe?.length ? <p className="mt-1 text-xs">Unsafe patterns: {findings.unsafe.slice(0, 8).map((u) => `${u.rule} ${u.file}:${u.line}`).join(", ")}</p> : null}
            <p className="mt-1 text-xs">Requirement trace: {(review.trace as { skill: string; status: string }[]).map((t) => `${t.skill}: ${t.status.replaceAll("_", " ")}`).join("; ") || "—"}</p>
            {ind ? (
              <details className="mt-2 text-xs" open>
                <summary className="cursor-pointer font-medium">Independent review (read-only AI reviewer; deterministic gate was {findings.deterministicOutcome?.replaceAll("_", " ")})</summary>
                <p className="mt-1">{ind.summary}</p>
                <ul className="mt-1 list-disc pl-5">{ind.criteria.filter((c) => c.status !== "met").map((c, i) => <li key={i} className="break-words"><span className="font-medium">{c.status.replaceAll("_", " ")}</span> · {c.milestone}: {c.criterion} <span className="text-muted-foreground">({c.evidence})</span></li>)}</ul>
                <p className="mt-1">{ind.criteria.filter((c) => c.status === "met").length}/{ind.criteria.length} acceptance criteria met.</p>
                {[["Weak tests", ind.weakTests], ["Architecture", ind.architectureIssues], ["Security", ind.securityConcerns], ["Undisclosed limitations", ind.limitations]].map(([label, items]) => (items as string[]).length ? (
                  <div key={label as string} className="mt-1"><span className="font-medium">{label as string}:</span><ul className="list-disc pl-5">{(items as string[]).map((x, i) => <li key={i} className="break-words">{x}</li>)}</ul></div>
                ) : null)}
              </details>
            ) : null}
          </div>
        ) : null}
        {saving && exec?.status === "succeeded" && review && !ind ? (
          <ActionForm action={projectBuilderAction} submit="Run independent review (AI, read-only)" confirmation="Run a read-only Claude Code review against the approved blueprint? This uses your Claude usage (capped at $1).">
            <Hidden buildId={build.id} intent="review" />
          </ActionForm>
        ) : null}
        {data.tests.length ? (
          <div className="max-w-full overflow-x-auto rounded-md border">
            <table className="w-full min-w-[560px] table-fixed text-xs" aria-label="Test results">
              <thead className="bg-muted/40 text-left"><tr><th className="p-2">Milestone</th><th className="w-14 p-2">Try</th><th className="w-20 p-2">Step</th><th className="w-14 p-2">Exit</th><th className="w-24 p-2">Pass/Fail</th><th className="w-20 p-2">Time</th></tr></thead>
              <tbody>{data.tests.slice(0, 30).map((t) => (
                <tr key={t.id} className="border-t" title={t.command}><td className="truncate p-2">{t.milestoneKey}</td><td className="p-2">{t.attempt}</td><td className="p-2">{t.step}</td><td className={`p-2 ${t.exitCode === 0 ? "" : "text-destructive"}`}>{t.timedOut ? "timeout" : t.exitCode ?? "—"}</td><td className="p-2">{t.passed ?? "—"}/{t.failed ?? "—"}</td><td className="p-2">{(t.durationMs / 1000).toFixed(1)} s</td></tr>
              ))}</tbody>
            </table>
          </div>
        ) : null}
        {data.tests[0]?.outputTail ? <details><summary className="cursor-pointer text-xs">Latest command output</summary><Pre label="Latest command output">{data.tests[0].outputTail}</Pre></details> : null}
        {data.events.length ? <Pre label="Execution log">{data.events.map((e) => `${formatDateTime(e.at.toISOString())} [${e.level}] ${e.milestone ? `${e.milestone} ` : ""}${e.message}`).join("\n")}</Pre> : null}
        {data.files.length ? (
          <details><summary className="cursor-pointer text-xs">Workspace files ({data.files.length})</summary>
            <ul className="mt-1 grid gap-0.5 text-xs sm:grid-cols-2">{data.files.map((f) => <li key={f} className="truncate"><Link className="font-mono text-primary underline-offset-4 hover:underline" href={`?file=${encodeURIComponent(f)}`} scroll={false}>{f}</Link></li>)}</ul>
          </details>
        ) : null}
        {data.viewed ? <div><p className="font-mono text-xs">{data.viewed.path}</p><Pre label={`File ${data.viewed.path}`}>{data.viewed.content}</Pre></div> : null}
      </CardContent>
    </Card>
  );
}

function PublicationSection({ data, saving }: { data: Data; saving: boolean }) {
  const { build } = data;
  if (!["awaiting_review", "completed"].includes(build.status)) return null;
  const pub = build.publication;
  const approval = (build.currentBlueprint?.approval ?? {}) as { repository?: { owner: string; name: string; visibility: string } };
  const repo = approval.repository;
  const finalTest = data.tests.find((t) => t.milestoneKey === "final" && t.step === "test");
  return (
    <Card>
      <CardHeader>
        <CardTitle>5 · GitHub publication</CardTitle>
        <CardDescription>Publishing creates a repository under your GitHub account with the exact reviewed commit. Private unless you choose otherwise; needs a separate, explicit approval.</CardDescription>
      </CardHeader>
      <CardContent className="space-y-3 text-sm">
        {pub?.status === "published" ? <p>Published: <a className="text-primary underline" href={pub.repoUrl ?? "#"} target="_blank" rel="noopener noreferrer">{pub.repoUrl}</a> (commit {pub.pushedCommit?.slice(0, 10)})</p> : null}
        {pub?.error ? <p role="alert" className="break-words text-destructive">{pub.error}</p> : null}
        {saving && (!pub || ["awaiting_approval", "failed"].includes(pub.status)) ? (
          <ActionForm action={projectBuilderAction} submit={pub ? "Update publication details" : "Prepare publication review"}>
            <Hidden buildId={build.id} intent="preparePublication" />
            <div className="grid gap-3 sm:grid-cols-3">
              <Field label="Owner"><Input name="owner" required defaultValue={pub?.owner ?? repo?.owner ?? ""} /></Field>
              <Field label="Repository"><Input name="repoName" required defaultValue={pub?.repoName ?? repo?.name ?? ""} /></Field>
              <Field label="Visibility"><NativeSelect name="visibility" defaultValue={pub?.visibility ?? repo?.visibility ?? "private"}><option value="private">Private</option><option value="public">Public</option></NativeSelect></Field>
            </div>
          </ActionForm>
        ) : null}
        {pub && ["awaiting_approval", "failed"].includes(pub.status) ? (
          <div className="space-y-2 rounded-md border border-primary/40 p-3">
            <p className="font-medium">Review before publishing</p>
            <ul className="list-disc pl-5 text-xs">
              <li>Destination: {pub.owner}/{pub.repoName} ({pub.visibility})</li>
              <li>Files: {data.files.length} (dependency caches and .env files are excluded by .gitignore)</li>
              <li>Final tests: {finalTest ? `${finalTest.passed ?? 0} passed, ${finalTest.failed ?? 0} failed` : "not run"} · Quality gate: {data.review?.outcome ?? "not run"}</li>
              <li>Security: {((data.review?.findings as { secrets?: unknown[] } | undefined)?.secrets ?? []).length} secret-scan finding(s); scanned again before push</li>
              <li>Limitations: {data.blueprint?.limitations.join("; ")}</li>
              <li>License: none chosen (add a LICENSE file before publishing if you want one)</li>
            </ul>
            {saving ? (
              <ActionForm action={projectBuilderAction} submit="Approve and publish" confirmation={`Publish ${pub.owner}/${pub.repoName} to GitHub as ${pub.visibility}?`}>
                <Hidden buildId={build.id} intent="approvePublication" />
                <Field label={`Type ${pub.owner}/${pub.repoName} to confirm`}><Input name="typedName" required autoComplete="off" /></Field>
                {pub.visibility === "public" ? <label className="flex items-start gap-2"><input type="checkbox" name="confirmPublic" className="mt-1" /> I understand this repository will be public.</label> : null}
              </ActionForm>
            ) : null}
          </div>
        ) : null}
        {pub && ["approved", "publishing"].includes(pub.status) ? <p>Publishing on the desktop worker…</p> : null}
      </CardContent>
    </Card>
  );
}
