import type { Metadata } from "next";
import { connection } from "next/server";
import { Suspense } from "react";
import { ActionForm } from "@/components/action-form";
import { MasterNav } from "@/components/master-nav";
import { PageHeader } from "@/components/page-header";
import { TableSkeleton } from "@/components/page-skeletons";
import { EmptyState, PreviewNotice } from "@/components/states";
import { Field, Hidden } from "@/components/studio/bits";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input, Textarea } from "@/components/ui/input";
import { requireOwner } from "@/lib/auth/session";
import { getPrisma } from "@/lib/db/client";
import { createGithubClient, type RepoInfo } from "@/lib/github/client";
import { connectionByName, describeConnections, loadGithubConnections } from "@/lib/github/credentials";
import { resolveDataSource } from "@/lib/repositories/source";
import { loadRepositories, PROVIDERS, TRANSMISSION_NOTICE, type JobView, type RepositoryView } from "@/lib/repo-ai/workflow";
import { repoAction } from "./actions";

export const metadata: Metadata = { title: "Repositories" };
type Search = Promise<{ discover?: string }>;

export default function RepositoriesPage({ searchParams }: { searchParams: Search }) {
  return (
    <div className="min-w-0 space-y-6">
      <PageHeader title="Repositories" description="Read-only GitHub connections. Everything is off by default: linking, indexing and AI analysis are separate steps, and nothing is sent to an AI provider until you grant it and set a budget." />
      <MasterNav active="repositories" />
      <Suspense fallback={<TableSkeleton label="Loading repositories…" rows={4} />}><Content searchParams={searchParams} /></Suspense>
    </div>
  );
}

const sel = "h-9 w-full rounded-md border bg-background px-2 text-sm";
const tone = (s: string) => (s === "succeeded" || s === "completed" ? "success" : s === "failed" ? "danger" : s === "running" || s === "queued" ? "progress" : "muted") as "success" | "danger" | "progress" | "muted";

async function Content({ searchParams }: { searchParams: Search }) {
  await connection();
  if (resolveDataSource(process.env) !== "database") return <PreviewNotice title="Needs the database">Run ProRez against your database to connect repositories.</PreviewNotice>;
  const { userId } = await requireOwner(); const sp = await searchParams; const db = getPrisma();
  const conns = describeConnections(loadGithubConnections());
  let repos: RepositoryView[]; let experiences: { id: string; title: string }[];
  try { [repos, experiences] = await Promise.all([loadRepositories(db, userId), db.experience.findMany({ where: { userId }, select: { id: true, title: true }, orderBy: { title: "asc" }, take: 200 })]); }
  catch { return <PreviewNotice title="Master Profile tables are not available">The M16 database migration has not been applied to this database yet.</PreviewNotice>; }

  // Discovery is a read-only GET performed on the server with a token the browser never sees.
  let discovered: RepoInfo[] = []; let discoverError: string | null = null;
  if (sp.discover) {
    const c = connectionByName(sp.discover);
    if (!c) discoverError = "Unknown connection.";
    else { try { discovered = await createGithubClient(c, (url, init) => fetch(url, init)).listRepos(1); } catch (e) { discoverError = e instanceof Error ? e.message.slice(0, 160) : "GitHub could not be reached."; } }
  }
  const linked = new Set(repos.map((r) => r.fullName.toLowerCase()));
  const aiWorker = process.env.PROREZ_REPO_AI_ENABLED === "true";

  return (
    <div className="space-y-6">
      <Card>
        <CardHeader><CardTitle>Connections</CardTitle></CardHeader>
        <CardContent className="space-y-3 text-sm">
          {!conns.length ? <p className="text-muted-foreground">No connection configured. Create a fine-grained, read-only GitHub token, then set <code>PROREZ_GITHUB_&lt;NAME&gt;_TOKEN</code> in the server environment (see docs/m16/PILOT.md). Tokens are read on the server only and never shown here.</p> : (
            <ul className="space-y-1">{conns.map((c) => <li key={c.name} className="flex items-center gap-2"><Badge variant="success">configured</Badge><strong>{c.name}</strong>{c.owner ? <span className="text-muted-foreground">({c.owner})</span> : null}<a className="ml-auto text-xs underline" href={`?discover=${encodeURIComponent(c.name)}`}>Discover repositories</a></li>)}</ul>
          )}
          <p className="text-xs text-muted-foreground">AI analysis worker: {aiWorker ? "enabled" : "disabled (PROREZ_REPO_AI_ENABLED is not true). Analyses can be queued but will not run until the worker is enabled."}</p>
        </CardContent>
      </Card>

      {sp.discover ? (
        <Card>
          <CardHeader><CardTitle>Discovered on “{sp.discover}” ({discovered.length})</CardTitle></CardHeader>
          <CardContent className="space-y-2">
            {discoverError ? <p className="text-sm text-rose-700 dark:text-rose-300">{discoverError}</p> : null}
            {discovered.filter((d) => !linked.has(`${d.owner}/${d.name}`.toLowerCase())).slice(0, 40).map((d) => (
              <ActionForm key={`${d.owner}/${d.name}`} action={repoAction} submit="Link" successText="Linked. No indexing or AI has started.">
                <Hidden values={{ intent: "link", connection: sp.discover, owner: d.owner, name: d.name }} />
                <div className="flex flex-wrap items-center gap-2 text-sm">
                  <strong>{d.owner}/{d.name}</strong><Badge variant={d.visibility === "public" ? "outline" : "warning"}>{d.visibility}</Badge>{d.isFork ? <Badge variant="muted">fork</Badge> : null}{d.isArchived ? <Badge variant="muted">archived</Badge> : null}
                  <select name="experienceId" aria-label="Attach to" className="h-8 rounded-md border bg-background px-2 text-xs"><option value="">Attach to a project/experience later</option>{experiences.map((x) => <option key={x.id} value={x.id}>{x.title}</option>)}</select>
                </div>
              </ActionForm>
            ))}
            {!discoverError && !discovered.length ? <p className="text-sm text-muted-foreground">Nothing visible to this token.</p> : null}
          </CardContent>
        </Card>
      ) : null}

      {!repos.length ? <EmptyState title="No repositories linked" description="Discover repositories from a configured connection and link the ones you want ProRez to read." /> : repos.map((r) => <RepoCard key={r.id} r={r} experiences={experiences} aiWorker={aiWorker} />)}
    </div>
  );
}

function JobLine({ j, label }: { j: JobView | null; label: string }) {
  if (!j) return <p className="text-xs text-muted-foreground">{label}: not run</p>;
  const pct = j.total ? Math.round(((j.done ?? 0) / j.total) * 100) : null;
  return (
    <div className="space-y-1 text-xs">
      <p><strong>{label}:</strong> <Badge variant={tone(j.status)}>{j.status}</Badge>{j.phase ? ` ${j.phase}` : ""}{pct !== null ? ` ${pct}%` : ""} <span className="text-muted-foreground">{j.createdAt.toISOString().slice(0, 16).replace("T", " ")} UTC</span></p>
      {j.note ? <p className="text-muted-foreground">{j.note}</p> : null}
      {j.kind === "analyze" && Object.keys(j.usage).length ? <p className="text-muted-foreground">Usage: {Object.entries(j.usage).filter(([, v]) => typeof v === "number" || typeof v === "string").map(([k, v]) => `${k} ${v}`).join(" · ")}</p> : null}
    </div>
  );
}

function RepoCard({ r, experiences, aiWorker }: { r: RepositoryView; experiences: { id: string; title: string }[]; aiWorker: boolean }) {
  const active = (j: JobView | null) => j && (j.status === "queued" || j.status === "running");
  const retryable = r.history.find((j) => j.status === "failed");
  return (
    <Card>
      <CardHeader className="space-y-2">
        <CardTitle className="text-base">{r.fullName}</CardTitle>
        <div className="flex flex-wrap gap-1.5">
          <Badge variant={r.visibility === "public" ? "outline" : "warning"}>{r.visibility}</Badge>
          <Badge variant={r.status === "linked" ? "success" : "muted"}>{r.status}</Badge>
          <Badge variant={r.health === "ok" ? "success" : "danger"} title={r.healthDetail ?? undefined}>health: {r.health}</Badge>
          <Badge variant="outline">connection: {r.connection}</Badge>
          <Badge variant="outline">branch: {r.branch ?? r.defaultBranch ?? "default"}</Badge>
          <Badge variant={r.disclosure === "allowed" ? "success" : r.disclosure === "denied" ? "danger" : "warning"}>disclosure: {r.disclosure}</Badge>
          <Badge variant={r.grants.length ? "progress" : "muted"}>AI grants: {r.grants.length ? r.grants.join(", ") : "none"}</Badge>
        </div>
        <p className="text-xs text-muted-foreground">{r.experienceTitle ? `Linked to: ${r.experienceTitle}` : "Not linked to a project or experience yet."}{r.snapshot ? ` · Indexed ${r.snapshot.files} files at ${r.snapshot.commitSha.slice(0, 10)} (${r.snapshot.status})` : " · Not indexed"}</p>
        {r.snapshot?.limitations.length ? <p className="text-xs text-muted-foreground">Limits: {r.snapshot.limitations.join("; ")}</p> : null}
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="grid gap-3 md:grid-cols-2"><JobLine j={r.indexing} label="Indexing (local, no AI)" /><JobLine j={r.analysis} label="AI analysis" /></div>
        <div className="flex flex-wrap gap-2">
          <ActionForm action={repoAction} submit={active(r.indexing) ? "Indexing…" : "Index now"} disabled={!!active(r.indexing) || r.status !== "linked"} successText="Indexing queued."><Hidden values={{ intent: "index", repositoryId: r.id }} /></ActionForm>
          {[r.indexing, r.analysis].filter(active).map((j) => <ActionForm key={j!.id} action={repoAction} submit={`Cancel ${j!.kind === "analyze" ? "analysis" : "indexing"}`} danger confirmation="Cancel this job?" successText="Cancellation requested."><Hidden values={{ intent: "cancel", jobId: j!.id }} /></ActionForm>)}
          {retryable ? <ActionForm action={repoAction} submit={`Retry failed ${retryable.kind === "analyze" ? "analysis" : "indexing"}`} successText="Retry queued."><Hidden values={{ intent: "retry", jobId: retryable.id }} /></ActionForm> : null}
        </div>

        <details className="rounded-md border p-2"><summary className="cursor-pointer text-sm font-medium">Settings</summary>
          <div className="mt-3">
            <ActionForm action={repoAction} submit="Save settings" successText="Settings saved.">
              <Hidden values={{ intent: "configure", repositoryId: r.id }} />
              <div className="grid gap-3 md:grid-cols-2">
                <Field label="Branch"><Input name="branch" defaultValue={r.branch ?? ""} placeholder={r.defaultBranch ?? "default branch"} maxLength={120} /></Field>
                <Field label="Linked project / experience"><select name="experienceId" defaultValue={r.experienceId ?? ""} className={sel}><option value="">None</option>{experiences.map((x) => <option key={x.id} value={x.id}>{x.title}</option>)}</select></Field>
                <Field label="Disclosure" hint="Denied or undecided repositories are never sent to AI and never used in résumés."><select name="disclosure" defaultValue={r.disclosure} className={sel}><option value="undecided">Undecided</option><option value="allowed">Allowed</option><option value="denied">Denied</option></select></Field>
                <Field label="Status"><select name="status" defaultValue={r.status === "disconnected" ? "linked" : r.status} className={sel}><option value="linked">Linked</option><option value="paused">Paused</option><option value="excluded">Excluded</option></select></Field>
              </div>
              <Field label="Excluded paths (one glob per line)" hint="Excluded files are neither indexed nor sent anywhere."><Textarea name="excludeGlobs" rows={3} defaultValue={r.excludeGlobs.join("\n")} maxLength={8000} /></Field>
              <Field label="Subsystem map" hint="One subsystem per line: name: pattern, pattern. Overlaps resolve to the most specific pattern. Save, then press Index now to regroup the repository; the saved grouping is what analysis uses."><Textarea name="subsystemMap" rows={6} defaultValue={r.subsystemMapText} maxLength={20000} placeholder={"composition: apps/web/lib/composition/**\nrendering: apps/web/lib/studio/render.ts, apps/web/lib/studio/pdf*.ts"} /></Field>
            </ActionForm>
          </div>
        </details>

        <details className="rounded-md border p-2"><summary className="cursor-pointer text-sm font-medium">AI consent and analysis</summary>
          <div className="mt-3 space-y-4">
            <p className="rounded-md border bg-surface-subtle/60 p-2 text-xs">{TRANSMISSION_NOTICE}</p>
            <div className="grid gap-3 md:grid-cols-2">
              {PROVIDERS.map((p) => {
                const granted = r.grants.includes(p);
                return (
                  <ActionForm key={p} action={repoAction} submit={granted ? `Revoke ${p}` : `Grant ${p}`} danger={granted} confirmation={granted ? `Revoke ${p}? Cached results from it are discarded.` : undefined} successText={granted ? "Revoked." : "Granted for this repository."}>
                    <Hidden values={{ intent: "consent", repositoryId: r.id, provider: p, grant: granted ? "revoke" : "grant" }} />
                    <p className="text-sm font-medium">{p} <Badge variant={granted ? "progress" : "muted"}>{granted ? "granted" : "not granted"}</Badge></p>
                    {!granted ? <label className="flex items-start gap-2 text-xs"><input type="checkbox" name="acknowledge" value="yes" required className="mt-0.5" /> I understand what may be sent to {p}.</label> : null}
                  </ActionForm>
                );
              })}
            </div>
            <ActionForm action={repoAction} submit={active(r.analysis) ? "Analysis running…" : "Analyse with AI"} disabled={!!active(r.analysis) || !r.grants.length || r.disclosure !== "allowed" || !r.snapshot} successText="Analysis queued. No call is made until the worker picks it up.">
              <Hidden values={{ intent: "analyze", repositoryId: r.id }} />
              <p className="text-sm font-medium">Analyse (requires disclosure Allowed, an index and at least one granted provider)</p>
              <fieldset className="flex flex-wrap gap-3 text-sm"><legend className="sr-only">Providers</legend>{r.grants.map((p) => <label key={p} className="flex items-center gap-1"><input type="checkbox" name="providers" value={p} /> {p}</label>)}</fieldset>
              <fieldset className="space-y-1 text-sm"><legend className="text-xs font-medium">Subsystems to analyse (explicit; nothing is analysed that you do not tick)</legend>
                {r.subsystems.length ? <div className="grid gap-1 md:grid-cols-2">{r.subsystems.map((x) => <label key={x.name} className="flex items-center gap-2"><input type="checkbox" name="subsystems" value={x.name} /> <span>{x.name}</span><span className="text-xs text-muted-foreground">{x.files} files · {x.basis}</span></label>)}</div> : <p className="text-xs text-muted-foreground">Index the repository first: subsystems appear after indexing.</p>}
              </fieldset>
              <div className="grid gap-3 md:grid-cols-4">
                <Field label="Max calls"><Input name="maxCalls" type="number" min={1} required placeholder="e.g. 10" /></Field>
                <Field label="Max input tokens"><Input name="maxInputTokens" type="number" min={1} required /></Field>
                <Field label="Max output tokens"><Input name="maxOutputTokens" type="number" min={1} required /></Field>
                <Field label="Max cost (USD)"><Input name="maxCostUsd" type="number" min={0.0001} step="any" required /></Field>
              </div>
              <label className="flex items-start gap-2 text-xs"><input type="checkbox" name="acknowledge" value="yes" required className="mt-0.5" /> Selected repository excerpts may be sent to the providers I ticked, within this budget.</label>
              {!aiWorker ? <p className="text-xs text-muted-foreground">The AI worker is disabled, so this will wait in the queue.</p> : null}
            </ActionForm>
          </div>
        </details>

        {r.history.length ? <details><summary className="cursor-pointer text-xs font-medium">Sync and analysis history ({r.history.length})</summary><ul className="mt-1 space-y-0.5 text-xs">{r.history.map((j) => <li key={j.id}><Badge variant={tone(j.status)}>{j.status}</Badge> {j.kind} · {j.trigger} · attempt {j.attempts} · {j.createdAt.toISOString().slice(0, 16).replace("T", " ")}{j.note ? ` · ${j.note}` : ""}</li>)}</ul></details> : null}

        <ActionForm action={repoAction} submit="Disconnect and revoke" danger confirmation="Disconnect this repository? Every AI grant is revoked, cached analyses are discarded and scheduled sync stops. Approved evidence stays." successText="Disconnected.">
          <Hidden values={{ intent: "disconnect", repositoryId: r.id }} />
        </ActionForm>
      </CardContent>
    </Card>
  );
}
