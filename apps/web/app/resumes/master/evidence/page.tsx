import type { Metadata } from "next";
import Link from "next/link";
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
import { resolveDataSource } from "@/lib/repositories/source";
import { KIND_SEMANTICS, CONTRIBUTION_KINDS } from "@/lib/repo-ai/ownership";
import { listReviewQueue } from "@/lib/repo-ai/service";
import { calibrationSummary, loadContributions, type ContributionView } from "@/lib/repo-ai/workflow";
import { answerAction, classifyAction, reviewAction } from "./actions";
import { BulkBar } from "./bulk-bar";
import { HISTORICAL_TEXT, QUALITY_LABEL_TEXT, STATE_LABEL } from "./labels";

export const metadata: Metadata = { title: "Evidence review" };
type Search = Promise<{ view?: string; subsystem?: string; repo?: string }>;

export default function EvidencePage({ searchParams }: { searchParams: Search }) {
  return (
    <div className="min-w-0 space-y-6">
      <PageHeader title="Evidence review" description="Engineering accomplishments proposed from your repositories. Nothing here reaches a résumé until you approve the facts AND confirm your own role in the work." />
      <MasterNav active="evidence" />
      <Suspense fallback={<TableSkeleton label="Loading evidence…" rows={5} />}><Content searchParams={searchParams} /></Suspense>
    </div>
  );
}

async function Content({ searchParams }: { searchParams: Search }) {
  await connection();
  if (resolveDataSource(process.env) !== "database") return <PreviewNotice title="Needs the database">Run ProRez against your database to review evidence.</PreviewNotice>;
  const { userId } = await requireOwner(); const sp = await searchParams; const db = getPrisma();
  let items: ContributionView[]; let queue: Awaited<ReturnType<typeof listReviewQueue>>; let calib: Awaited<ReturnType<typeof calibrationSummary>>;
  try { [items, queue, calib] = await Promise.all([loadContributions(db, userId, { origin: "ai_extracted" }), listReviewQueue(db, userId), calibrationSummary(db, userId)]); }
  catch { return <PreviewNotice title="Master Profile tables are not available">The M16 database migration has not been applied to this database, so there is no repository evidence to review yet.</PreviewNotice>; }

  const view = sp.view ?? "needs";
  const subsystems = [...new Set(items.map((i) => i.subsystem ?? "(none)"))].sort();
  const shown = items.filter((c) => (view === "all" ? true : view === "historical" ? c.historical !== "current" && c.historical !== "inactive" : view === "approved" ? c.state === "approved" : c.state === "needs_review" || c.state === "extracted" || c.state === "stale"))
    .filter((c) => !sp.subsystem || (c.subsystem ?? "(none)") === sp.subsystem);
  const groups = new Map<string, ContributionView[]>(); for (const c of shown) groups.set(c.subsystem ?? "(no subsystem)", [...(groups.get(c.subsystem ?? "(no subsystem)") ?? []), c]);
  const tab = (v: string, label: string, n: number) => <Link key={v} href={`?view=${v}`} className={`rounded-md border px-2.5 py-1 text-xs ${view === v ? "border-indigo-600/40 bg-indigo-600/10 font-medium" : "text-muted-foreground"}`}>{label} ({n})</Link>;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center gap-2" role="navigation" aria-label="Evidence filters">
        {tab("needs", "Needs review", items.filter((c) => ["needs_review", "extracted", "stale"].includes(c.state)).length)}
        {tab("approved", "Approved", items.filter((c) => c.state === "approved").length)}
        {tab("historical", "Source changes", items.filter((c) => c.historical !== "current" && c.historical !== "inactive").length)}
        {tab("all", "All", items.length)}
        <form className="ml-auto flex items-center gap-1 text-xs"><input type="hidden" name="view" value={view} />
          <select name="subsystem" defaultValue={sp.subsystem ?? ""} aria-label="Subsystem" className="h-8 rounded-md border bg-background px-2"><option value="">All subsystems</option>{subsystems.map((s) => <option key={s}>{s}</option>)}</select>
          <button className="h-8 rounded-md border px-2" type="submit">Filter</button></form>
      </div>

      {queue.questions.length ? (
        <Card>
          <CardHeader><CardTitle>Questions that unblock your evidence ({queue.questions.length})</CardTitle></CardHeader>
          <CardContent className="space-y-4">
            {queue.questions.map((q) => (
              <ActionForm key={q.id} action={answerAction} submit="Save answer" successText="Answer saved as evidence.">
                <Hidden values={{ questionId: q.id }} />
                <p className="text-sm font-medium">{q.prompt}</p>
                {q.suggestion ? <p className="text-xs text-muted-foreground">Repository history suggests: {q.suggestion}. This is a hint, not a decision.</p> : null}
                {q.options.length ? <select name="value" required defaultValue="" className="h-9 w-full rounded-md border bg-background px-2 text-sm"><option value="" disabled>Choose…</option>{q.options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}</select> : null}
                {q.freeText !== "none" ? <Textarea name="text" rows={2} maxLength={1200} required={q.freeText === "required"} placeholder={q.freeText === "required" ? "In your own words (required)" : "Optional detail in your own words"} aria-label="Your answer" /> : null}
                <p className="text-[11px] text-muted-foreground">Applies to {q.contributionIds.length} item(s) in {q.subsystem}. Your answer is stored as an owner statement and is traceable.</p>
              </ActionForm>
            ))}
          </CardContent>
        </Card>
      ) : null}

      {!shown.length ? <EmptyState title="Nothing to show" description={items.length ? "No items match this view." : "No repository evidence yet. Connect a repository, index it, and run an analysis you have authorised."} action={<Link className="text-sm underline" href="/resumes/master/repositories">Repositories</Link>} /> : (
        <div className="space-y-6">
          <BulkBar />
          {[...groups.entries()].map(([sub, list]) => (
            <section key={sub} className="space-y-3" aria-label={sub}>
              <h2 className="text-sm font-semibold">{sub} <span className="font-normal text-muted-foreground">· {list.length}</span></h2>
              {list.map((c) => <ContributionCard key={c.id} c={c} siblings={items.filter((x) => x.id !== c.id && x.experienceId === c.experienceId && x.state !== "rejected")} />)}
            </section>
          ))}
        </div>
      )}
      <p className="text-xs text-muted-foreground">Quality labels recorded: {calib.total}. {calib.note}</p>
    </div>
  );
}

function Op({ c, intent, submit, children, danger, confirmation, ok }: { c: ContributionView; intent: string; submit: string; children?: React.ReactNode; danger?: boolean; confirmation?: string; ok?: string }) {
  return (
    <ActionForm action={reviewAction} submit={submit} danger={danger} confirmation={confirmation} successText={ok ?? "Done."}>
      <Hidden values={{ intent, contributionId: c.id }} />
      {children}
    </ActionForm>
  );
}
const Row = ({ k, v }: { k: string; v?: string | null }) => (v ? <p className="text-sm"><span className="font-medium">{k}: </span>{v}</p> : null);

function ContributionCard({ c, siblings }: { c: ContributionView; siblings: ContributionView[] }) {
  const h = HISTORICAL_TEXT[c.historical]; const sel = KIND_SEMANTICS[c.involvement === "unknown" ? "unknown" : (CONTRIBUTION_KINDS.find((k) => KIND_SEMANTICS[k].involvement === c.involvement) ?? "unknown")];
  const open = c.claims.filter((x) => x.verification === "needs_review" || x.verification === "extracted");
  const metrics = c.claims.flatMap((x) => x.metrics);
  const sources = c.claims.flatMap((x) => x.sources).filter((s, i, a) => a.findIndex((t) => t.path === s.path && t.lines === s.lines && t.commit === s.commit && t.kind === s.kind) === i);
  const sug = c.detail.suggestion as { suggestedKind?: string; confidence?: string; signals?: string[]; conflicts?: string[] } | null;
  return (
    <Card id={c.id}>
      <CardHeader className="space-y-2">
        <div className="flex items-start gap-2">
          <input type="checkbox" name="select" value={c.id} aria-label={`Select ${c.title}`} className="mt-1.5" />
          <div className="min-w-0 flex-1">
            <CardTitle className="text-base">{c.title}</CardTitle>
            <p className="text-xs text-muted-foreground">{c.experienceTitle}{c.subsystem ? ` · ${c.subsystem}` : ""}{c.repository ? ` · ${c.repository}` : ""}</p>
          </div>
        </div>
        <div className="flex flex-wrap gap-1.5">
          <Badge variant={c.state === "approved" ? "success" : c.state === "rejected" ? "muted" : "progress"}>{STATE_LABEL[c.state] ?? c.state}</Badge>
          <Badge variant="outline">Status: {c.implementationStatus === "unknown" ? "not established" : c.implementationStatus}</Badge>
          <Badge variant="outline">Verification: {c.claims.length - open.length}/{c.claims.length} claims decided</Badge>
          <Badge variant={c.ownership === "unverified_inferred" ? "warning" : "success"}>Your role: {c.ownership === "unverified_inferred" ? "not confirmed" : sel.label}</Badge>
          {c.disclosure !== "public" ? <Badge variant="danger">{c.disclosure}</Badge> : null}
          <Badge variant={c.eligible ? "success" : "warning"} title={c.reason ?? undefined}>{c.eligible ? "Résumé-eligible" : `Not eligible: ${c.reason}`}</Badge>
          {c.quality ? <Badge variant="muted">{QUALITY_LABEL_TEXT[c.quality] ?? c.quality}</Badge> : null}
        </div>
        {c.historical !== "current" ? <p className="rounded-md border bg-surface-subtle/60 p-2 text-xs"><Badge variant={h.tone}>{h.label}</Badge> {h.help}</p> : null}
        {c.detail.conflictsWith ? <p className="text-xs text-amber-800 dark:text-amber-300">A later analysis proposed different content from an earlier item you reviewed; compare before deciding.</p> : null}
      </CardHeader>
      <CardContent className="space-y-3">
        <Row k="Problem" v={c.detail.problem} /><Row k="Implementation" v={c.detail.action} /><Row k="Design decisions" v={c.detail.mechanism} /><Row k="Outcome" v={c.detail.outcome} />
        <Row k="Validation" v={c.detail.validation ? `${c.detail.validation}${c.detail.validationExecuted ? ` (${c.detail.validationExecuted === "recorded" ? "result recorded" : c.detail.validationExecuted === "present" ? "tests exist; no recorded result" : "none found"})` : ""}` : null} />
        {c.detail.technologies.length ? <p className="text-sm"><span className="font-medium">Technologies: </span>{c.detail.technologies.map((t) => `${t.name}${t.evidence === "used_in_source" ? "" : ` (${t.evidence === "declared_only" ? "only declared" : "only documented"})`}`).join(", ")}</p> : null}
        {c.competencies.length ? <p className="text-sm"><span className="font-medium">Competencies (inferred, not proficiency): </span>{c.competencies.join(", ")}</p> : null}
        {metrics.length ? <ul className="text-sm">{metrics.map((m, i) => <li key={i}>{m.name}: <strong>{m.originalText}</strong> <span className="text-xs text-muted-foreground">({m.provenance === "recorded" ? "recorded result" : "stated in documentation, not independently verified"}; {m.qualifier})</span></li>)}</ul> : null}
        {sources.length ? <details><summary className="cursor-pointer text-xs font-medium">Supporting sources ({sources.length})</summary><ul className="mt-1 space-y-0.5 text-xs">{sources.slice(0, 20).map((s, i) => <li key={i}><code>{s.path ?? s.kind}{s.lines ? `:${s.lines}` : ""}</code> {s.commit ? <span className="text-muted-foreground">@{s.commit}</span> : null}</li>)}</ul></details> : null}
        {c.detail.limitations.length || c.detail.inferences.length ? <div className="text-xs text-muted-foreground">{c.detail.limitations.map((l, i) => <p key={i}>Limit: {l}</p>)}{c.detail.inferences.map((l, i) => <p key={`i${i}`}>Model inference (not evidence): {l}</p>)}</div> : null}
        {c.detail.ownerContext.length ? <div className="text-xs"><span className="font-medium">Your notes: </span>{c.detail.ownerContext.map((n, i) => <span key={i}>{n.text} </span>)}</div> : null}
        {sug && sug.suggestedKind && sug.suggestedKind !== "unknown" ? <p className="text-xs text-muted-foreground">Repository history suggests <strong>{KIND_SEMANTICS[sug.suggestedKind as keyof typeof KIND_SEMANTICS]?.label ?? sug.suggestedKind}</strong> ({sug.confidence}). {sug.conflicts?.[0] ?? ""} This does not confirm your role.</p> : null}

        <details className="rounded-md border p-2"><summary className="cursor-pointer text-sm font-medium">Review actions</summary>
          <div className="mt-3 grid gap-4 md:grid-cols-2">
            <div className="space-y-2">
              <p className="text-xs font-medium">1. Facts</p>
              {open.length ? <Op c={c} intent="approve_claims" submit={`Approve ${open.length} open claim(s)`} ok="Claims approved.">{open.map((x) => <Hidden key={x.id} values={{ claimId: x.id }} />)}<ul className="list-disc pl-4 text-xs">{open.map((x) => <li key={x.id}>{x.type}: {x.statement}</li>)}</ul></Op> : <p className="text-xs text-muted-foreground">All claims decided.</p>}
              {open.map((x) => <Op key={x.id} c={c} intent="reject_claims" submit="Reject claim" ok="Claim rejected."><Hidden values={{ claimId: x.id }} /><span className="text-xs">{x.type}: {x.statement.slice(0, 80)}</span></Op>)}
              {c.state !== "approved" && c.state !== "rejected" ? <Op c={c} intent="approve" submit="Approve contribution (facts only)" ok="Approved. Confirm your role to make it eligible." /> : null}
              {c.state === "approved" ? <Op c={c} intent="revoke" submit="Revoke approval" danger confirmation="Withdraw your approval? It stops being used immediately."><Field label="Reason"><Input name="reason" maxLength={300} /></Field></Op> : null}
              {c.state === "rejected" ? <Op c={c} intent="reopen" submit="Reopen" /> : <Op c={c} intent="reject" submit="Reject" danger confirmation="Reject this proposal?"><Field label="Reason"><Input name="reason" maxLength={300} /></Field></Op>}
            </div>
            <div className="space-y-2">
              <p className="text-xs font-medium">2. Your role (separate from the facts)</p>
              <Op c={c} intent="confirm_ownership" submit="Confirm role" ok="Role recorded.">
                <Field label="What did you do?"><select name="kind" required defaultValue="" className="h-9 w-full rounded-md border bg-background px-2 text-sm"><option value="" disabled>Choose…</option>{CONTRIBUTION_KINDS.map((k) => <option key={k} value={k}>{KIND_SEMANTICS[k].label}</option>)}</select></Field>
                <Field label="In your words (required for leadership)"><Textarea name="note" rows={2} maxLength={600} /></Field>
                <p className="text-[11px] text-muted-foreground">Reviewing, maintaining, testing, integrating, designing and implementing are different claims: each limits which verbs a résumé bullet may use.</p>
              </Op>
              <p className="text-xs font-medium">3. Correct or add detail</p>
              <Op c={c} intent="correct" submit="Save correction" ok="Correction saved.">
                <Hidden values={{ implementationChanged: "1", reason: "owner correction" }} />
                <Field label="Implementation"><Textarea name="implementation" rows={3} defaultValue={c.detail.action ?? ""} maxLength={600} /></Field>
                <Field label="Status"><select name="implementationStatus" defaultValue="" className="h-9 w-full rounded-md border bg-background px-2 text-sm"><option value="">Unchanged</option>{["implemented", "tested", "experimental", "planned", "abandoned"].map((s) => <option key={s}>{s}</option>)}</select></Field>
              </Op>
              <Op c={c} intent="add_context" submit="Add context" ok="Context added."><Field label="Context or measured result"><Textarea name="text" rows={2} maxLength={800} required /></Field></Op>
            </div>
            <div className="space-y-2">
              <p className="text-xs font-medium">4. Confidentiality and duplicates</p>
              <Op c={c} intent="set_disclosure" submit="Set disclosure" ok="Disclosure updated. Takes effect immediately."><select name="disclosure" defaultValue={c.disclosure} aria-label="Disclosure" className="h-9 w-full rounded-md border bg-background px-2 text-sm"><option value="public">Public (may appear in résumés)</option><option value="confidential">Confidential (never used)</option><option value="redacted">Redacted</option></select></Op>
              {siblings.length ? <Op c={c} intent="supersede" submit="Mark as duplicate of…" danger confirmation="Retire this item in favour of the one you chose?"><select name="byId" required defaultValue="" aria-label="Replaced by" className="h-9 w-full rounded-md border bg-background px-2 text-sm"><option value="" disabled>Choose the item to keep…</option>{siblings.map((s) => <option key={s.id} value={s.id}>{s.title.slice(0, 70)}</option>)}</select></Op> : null}
            </div>
            <div className="space-y-2">
              <p className="text-xs font-medium">5. Source changes</p>
              {c.historical === "needs_confirmation" || c.historical === "source_changed" || c.historical === "stale_proposal" ? (
                <Op c={c} intent="resolve_stale" submit="Resolve" ok="Resolved.">
                  <select name="resolution" required defaultValue="" aria-label="Resolution" className="h-9 w-full rounded-md border bg-background px-2 text-sm"><option value="" disabled>Choose…</option><option value="keep_historical">Completed work: keep as historical</option><option value="re_review">Re-review the claims</option><option value="supersede">No longer accurate: retire</option></select>
                </Op>
              ) : c.state !== "stale" && c.state !== "rejected" ? <Op c={c} intent="mark_stale" submit="Mark outdated" ok="Marked outdated."><Input name="reason" maxLength={300} aria-label="Reason" placeholder="Why is it outdated?" /></Op> : <p className="text-xs text-muted-foreground">Nothing to resolve.</p>}
              <p className="text-xs font-medium">6. Quality (calibration only)</p>
              <ActionForm action={classifyAction} submit="Record" successText="Recorded for calibration; nothing changes automatically.">
                <Hidden values={{ contributionId: c.id }} />
                <select name="label" required defaultValue={c.quality ?? ""} aria-label="Quality" className="h-9 w-full rounded-md border bg-background px-2 text-sm"><option value="" disabled>How good is this proposal?</option>{Object.entries(QUALITY_LABEL_TEXT).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select>
              </ActionForm>
            </div>
          </div>
        </details>
      </CardContent>
    </Card>
  );
}
