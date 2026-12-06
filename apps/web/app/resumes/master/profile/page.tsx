import type { Metadata } from "next";
import Link from "next/link";
import { connection } from "next/server";
import { Suspense } from "react";
import { MasterNav } from "@/components/master-nav";
import { PageHeader } from "@/components/page-header";
import { TableSkeleton } from "@/components/page-skeletons";
import { EmptyState, PreviewNotice } from "@/components/states";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { requireOwner } from "@/lib/auth/session";
import { getPrisma } from "@/lib/db/client";
import { resolveDataSource } from "@/lib/repositories/source";
import { loadContributions, loadRepositories, type ContributionView, type RepositoryView } from "@/lib/repo-ai/workflow";
import { HISTORICAL_TEXT, STATE_LABEL } from "../evidence/labels";

export const metadata: Metadata = { title: "Master Profile" };

export default function ProfilePage() {
  return (
    <div className="min-w-0 space-y-6">
      <PageHeader title="Master Profile" description="Your verified engineering record: experiences and projects, the contributions inside them, the claims and sources behind each, skills, and quantified results." />
      <MasterNav active="profile" />
      <Suspense fallback={<TableSkeleton label="Loading profile…" rows={5} />}><Content /></Suspense>
    </div>
  );
}

async function Content() {
  await connection();
  if (resolveDataSource(process.env) !== "database") return <PreviewNotice title="Needs the database">Run ProRez against your database to see the Master Profile.</PreviewNotice>;
  const { userId } = await requireOwner(); const db = getPrisma();
  let items: ContributionView[]; let repos: RepositoryView[];
  try { [items, repos] = await Promise.all([loadContributions(db, userId), loadRepositories(db, userId)]); }
  catch { return <PreviewNotice title="Master Profile tables are not available">The M16 database migration has not been applied to this database yet.</PreviewNotice>; }
  if (!items.length && !repos.length) return <EmptyState title="Nothing recorded yet" description="Link a repository and run an analysis you have authorised, or add experience on the Records tab." action={<Link className="text-sm underline" href="/resumes/master/repositories">Repositories</Link>} />;

  const awaiting = items.filter((c) => ["needs_review", "extracted", "stale"].includes(c.state));
  const byExp = new Map<string, ContributionView[]>(); for (const c of items) byExp.set(c.experienceTitle, [...(byExp.get(c.experienceTitle) ?? []), c]);
  const skills = new Map<string, number>(); const comps = new Map<string, number>();
  for (const c of items.filter((x) => x.state === "approved")) { c.skills.forEach((s) => skills.set(s, (skills.get(s) ?? 0) + 1)); c.competencies.forEach((s) => comps.set(s, (comps.get(s) ?? 0) + 1)); }
  const metrics = items.flatMap((c) => c.claims.filter((x) => x.verification === "approved").flatMap((x) => x.metrics.map((m) => ({ ...m, title: c.title, claim: x.statement }))));
  const history = repos.flatMap((r) => r.history.map((j) => ({ ...j, repo: r.fullName }))).sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime()).slice(0, 15);

  return (
    <div className="space-y-6">
      <div className="grid gap-3 sm:grid-cols-4">
        {[["Contributions", items.length], ["Approved", items.filter((c) => c.state === "approved").length], ["Awaiting review", awaiting.length], ["Repositories", repos.length]].map(([k, v]) => <Card key={String(k)}><CardContent className="pt-4"><p className="text-2xl font-semibold">{v}</p><p className="text-xs text-muted-foreground">{k}</p></CardContent></Card>)}
      </div>
      {awaiting.length ? <p className="text-sm"><Link className="underline" href="/resumes/master/evidence">{awaiting.length} item(s) are waiting for your review</Link>. Unreviewed AI proposals never appear in résumés.</p> : null}

      {[...byExp.entries()].map(([title, list]) => (
        <Card key={title}>
          <CardHeader><CardTitle className="text-base">{title}</CardTitle></CardHeader>
          <CardContent className="space-y-3">
            {list.map((c) => (
              <div key={c.id} className="space-y-1 border-b pb-3 last:border-0 last:pb-0">
                <p className="text-sm font-medium">{c.title}</p>
                <div className="flex flex-wrap gap-1.5">
                  <Badge variant={c.state === "approved" ? "success" : "progress"}>{STATE_LABEL[c.state] ?? c.state}</Badge>
                  <Badge variant={c.eligible ? "success" : "warning"} title={c.reason ?? undefined}>{c.eligible ? "Résumé-eligible" : "Not eligible"}</Badge>
                  {c.historical !== "current" ? <Badge variant={HISTORICAL_TEXT[c.historical].tone}>{HISTORICAL_TEXT[c.historical].label}</Badge> : null}
                  {c.subsystem ? <Badge variant="outline">{c.subsystem}</Badge> : null}
                  {c.repository ? <Badge variant="muted">{c.repository}</Badge> : null}
                </div>
                <p className="text-xs text-muted-foreground">{c.claims.length} claim(s) · {new Set(c.claims.flatMap((x) => x.sources.map((s) => s.path ?? s.kind))).size} source(s){c.skills.length ? ` · ${c.skills.slice(0, 6).join(", ")}` : ""}</p>
              </div>
            ))}
          </CardContent>
        </Card>
      ))}

      <div className="grid gap-4 md:grid-cols-2">
        <Card><CardHeader><CardTitle className="text-base">Skills (from approved evidence)</CardTitle></CardHeader><CardContent className="flex flex-wrap gap-1.5">
          {skills.size ? [...skills.entries()].sort((a, b) => b[1] - a[1]).slice(0, 40).map(([s, n]) => <Badge key={s} variant="outline">{s} · {n}</Badge>) : <p className="text-sm text-muted-foreground">None yet.</p>}
        </CardContent></Card>
        <Card><CardHeader><CardTitle className="text-base">Competencies (inferred, not proficiency)</CardTitle></CardHeader><CardContent className="flex flex-wrap gap-1.5">
          {comps.size ? [...comps.entries()].sort((a, b) => b[1] - a[1]).slice(0, 30).map(([s, n]) => <Badge key={s} variant="secondary">{s} · {n}</Badge>) : <p className="text-sm text-muted-foreground">None yet.</p>}
        </CardContent></Card>
      </div>

      <Card><CardHeader><CardTitle className="text-base">Quantified accomplishments</CardTitle></CardHeader><CardContent>
        {metrics.length ? <ul className="space-y-1 text-sm">{metrics.slice(0, 30).map((m, i) => <li key={i}><strong>{m.originalText}</strong> {m.name} <span className="text-xs text-muted-foreground">in “{m.title}” · {m.provenance === "recorded" ? "recorded result" : "stated in documentation, not independently verified"} · {m.qualifier}</span></li>)}</ul> : <p className="text-sm text-muted-foreground">No approved quantified results.</p>}
      </CardContent></Card>

      <Card><CardHeader><CardTitle className="text-base">Repositories</CardTitle></CardHeader><CardContent className="space-y-1 text-sm">
        {repos.length ? repos.map((r) => <p key={r.id}><strong>{r.fullName}</strong> <Badge variant="outline">{r.status}</Badge> <span className="text-xs text-muted-foreground">{r.snapshot ? `indexed ${r.snapshot.files} files` : "not indexed"} · AI grants: {r.grants.length ? r.grants.join(", ") : "none"}</span></p>) : <p className="text-muted-foreground">None linked.</p>}
      </CardContent></Card>

      <Card><CardHeader><CardTitle className="text-base">Sync and analysis history</CardTitle></CardHeader><CardContent>
        {history.length ? <ul className="space-y-0.5 text-xs">{history.map((j) => <li key={j.id}><Badge variant={j.status === "failed" ? "danger" : j.status === "succeeded" ? "success" : "muted"}>{j.status}</Badge> {j.repo} · {j.kind} · {j.createdAt.toISOString().slice(0, 16).replace("T", " ")}{j.note ? ` · ${j.note}` : ""}</li>)}</ul> : <p className="text-sm text-muted-foreground">No runs yet.</p>}
      </CardContent></Card>
    </div>
  );
}
