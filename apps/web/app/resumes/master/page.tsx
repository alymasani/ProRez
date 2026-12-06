import type { Metadata } from "next";
import Link from "next/link";
import { connection } from "next/server";
import { Suspense } from "react";
import { ArrowLeft } from "lucide-react";
import { ActionForm } from "@/components/action-form";
import { MasterNav } from "@/components/master-nav";
import { PageHeader } from "@/components/page-header";
import { TableSkeleton } from "@/components/page-skeletons";
import { PreviewNotice } from "@/components/states";
import { Field, Hidden } from "@/components/studio/bits";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input, Textarea } from "@/components/ui/input";
import { requireOwner } from "@/lib/auth/session";
import { getPrisma } from "@/lib/db/client";
import { resolveDataSource } from "@/lib/repositories/source";
import { loadMasterPage } from "@/lib/studio/load";
import { formatDates } from "@/lib/studio/master";
import { masterAction } from "./actions";

export const metadata: Metadata = { title: "Master résumé" };

const VERIFY_LABEL = { verified: "Verified", needs_verification: "Needs verification", unverified: "Unverified (AI-assisted)" } as const;

export default function MasterResumePage() {
  return (
    <div className="min-w-0 space-y-6">
      <Button asChild variant="ghost" size="sm" className="-ml-2"><Link href="/resumes"><ArrowLeft /> Resume library</Link></Button>
      <PageHeader title="Master résumé" description="The factual source for every tailored résumé and cover letter. Tailoring can select, order and reword these records; it never adds new facts." />
      <MasterNav active="records" />
      <Suspense fallback={<TableSkeleton label="Loading master résumé…" rows={6} />}><Content /></Suspense>
    </div>
  );
}

async function Content() {
  await connection();
  if (resolveDataSource(process.env) !== "database") return <PreviewNotice title="Needs the database">Run ProRez against your database to edit your master résumé.</PreviewNotice>;
  const { userId } = await requireOwner();
  const { evidence } = await loadMasterPage(getPrisma(), userId);
  const h = evidence.header;
  const counts = evidence.experiences.flatMap((x) => x.accomplishments).reduce((m, a) => ({ ...m, [a.verification]: (m[a.verification] ?? 0) + 1 }), {} as Record<string, number>);
  return (
    <div className="space-y-6">
      <div className="grid gap-6 lg:grid-cols-2">
        <Card>
          <CardHeader><CardTitle>Contact and summary</CardTitle><CardDescription>Shown at the top of every document.</CardDescription></CardHeader>
          <CardContent>
            <ActionForm action={masterAction} submit="Save">
              <Hidden values={{ intent: "header" }} />
              <div className="grid gap-3 sm:grid-cols-2">
                <Field label="Full name"><Input name="fullName" defaultValue={h.name} required maxLength={120} /></Field>
                <Field label="Email"><Input name="email" type="email" defaultValue={h.email} maxLength={160} /></Field>
                <Field label="Phone"><Input name="phone" defaultValue={h.phone} maxLength={40} /></Field>
                <Field label="Location"><Input name="location" defaultValue={h.location} maxLength={120} /></Field>
              </div>
              <Field label="Links (one per line)"><Textarea name="links" rows={2} defaultValue={h.links.map((l) => l.url).join("\n")} /></Field>
              <Field label="Default summary (optional)"><Textarea name="summary" rows={3} defaultValue={evidence.summary} maxLength={1200} /></Field>
            </ActionForm>
          </CardContent>
        </Card>
        <Card>
          <CardHeader><CardTitle>Import a master résumé</CardTitle><CardDescription>Markdown or text with &quot;## Experience&quot;, &quot;### Title — Organization&quot; and &quot;- &quot; bullets. Adds missing entries and bullets and updates ⚠ Verify flags. Existing records are never deleted or overwritten.</CardDescription></CardHeader>
          <CardContent className="space-y-3">
            <ActionForm action={masterAction} submit="Import">
              <Hidden values={{ intent: "import" }} />
              <Input type="file" name="file" accept=".md,.txt,text/markdown,text/plain" required />
            </ActionForm>
            <p className="text-sm">{evidence.experiences.length} entries · {counts.verified ?? 0} verified, {counts.needs_verification ?? 0} need verification, {counts.unverified ?? 0} unverified (AI-assisted) accomplishments · {evidence.skills.length} skills (<Link className="underline" href="/skills">Master Skills</Link>)</p>
          </CardContent>
        </Card>
      </div>
      <Card>
        <CardHeader><CardTitle>Tailoring preferences</CardTitle><CardDescription>Guides tone, detail level and preferred terminology during AI tailoring. Never authorizes unverified facts.</CardDescription></CardHeader>
        <CardContent>
          <ActionForm action={masterAction} submit="Save preferences">
            <Hidden values={{ intent: "preferences" }} />
            <div className="grid gap-3 sm:grid-cols-3">
              <Field label="Detail level">
                <select name="detailLevel" defaultValue={evidence.letterPreferences.resumePreferences?.detailLevel ?? "balanced"} className="h-9 w-full rounded-md border bg-background px-2 text-sm">
                  <option value="concise">Concise</option>
                  <option value="balanced">Balanced</option>
                  <option value="detailed">Detailed</option>
                </select>
              </Field>
              <Field label="Bullet length">
                <select name="bulletLength" defaultValue={evidence.letterPreferences.resumePreferences?.bulletLength ?? "standard"} className="h-9 w-full rounded-md border bg-background px-2 text-sm">
                  <option value="short">Short (1 line)</option>
                  <option value="standard">Standard (1–2 lines)</option>
                </select>
              </Field>
              <Field label="Preferred terminology">
                <Input name="terminology" defaultValue={evidence.letterPreferences.resumePreferences?.terminology ?? ""} maxLength={300} placeholder="e.g. RTOS, CI/CD, PostgreSQL" />
              </Field>
            </div>
          </ActionForm>
        </CardContent>
      </Card>
      {evidence.experiences.map((x) => (
        <Card key={x.id}>
          <CardHeader>
            <CardTitle className="flex flex-wrap items-center gap-2">{x.role || x.title}{x.organization ? <span className="font-normal text-muted-foreground">— {x.organization}</span> : null}<Badge variant="secondary">{x.kind}</Badge>{x.source === "project_builder" ? <Badge variant="warning">AI-assisted project</Badge> : null}</CardTitle>
            <CardDescription>{[formatDates(x), x.location, x.technologies.join(", ")].filter(Boolean).join(" · ")}</CardDescription>
          </CardHeader>
          <CardContent className="space-y-3">
            {x.accomplishments.map((a) => (
              <details key={a.id} className="rounded-lg border border-border/80 bg-surface-subtle/40 p-3">
                <summary className="flex cursor-pointer flex-wrap items-center gap-1.5 text-[13.5px] leading-snug">
                  <Badge variant={a.verification === "verified" ? "success" : a.verification === "unverified" ? "danger" : "warning"}>
                    {VERIFY_LABEL[a.verification]}
                  </Badge>
                  {a.archived ? <Badge variant="muted">Archived</Badge> : null}
                  <span className="text-foreground">{a.text}</span>
                </summary>
                <div className="mt-3 border-t border-border/60 pt-3">
                  <ActionForm action={masterAction} submit="Save accomplishment">
                    <Hidden values={{ intent: "update", id: a.id }} />
                    <Field label="Text"><Textarea name="text" defaultValue={a.text} rows={2} maxLength={1000} /></Field>
                    <div className="flex flex-wrap items-end gap-4">
                      <Field label="Verification"><select name="verification" defaultValue={a.verification} disabled={x.source === "project_builder"} className="h-9 rounded-md border border-input bg-card px-2.5 text-xs dark:bg-surface-subtle/60"><option value="verified">Verified</option><option value="needs_verification">Needs verification</option>{x.source === "project_builder" ? <option value="unverified">Unverified</option> : null}</select></Field>
                      <label className="flex items-center gap-2 text-xs text-muted-foreground"><input type="checkbox" name="archived" defaultChecked={a.archived} className="accent-primary" /> Archived (never used)</label>
                    </div>
                    <Field label="Note (what to verify or add)"><Input name="note" defaultValue={a.note} maxLength={1000} /></Field>
                  </ActionForm>
                </div>
              </details>
            ))}
            <details>
              <summary className="cursor-pointer text-sm font-medium">Add an accomplishment</summary>
              <ActionForm action={masterAction} submit="Add" reset>
                <Hidden values={{ intent: "add", experienceId: x.id }} />
                <Field label="Text"><Textarea name="text" rows={2} maxLength={1000} required /></Field>
                <Field label="Verification"><select name="verification" defaultValue="verified" className="h-9 rounded-md border bg-background px-2 text-sm"><option value="verified">Verified</option><option value="needs_verification">Needs verification</option></select></Field>
              </ActionForm>
            </details>
          </CardContent>
        </Card>
      ))}
    </div>
  );
}
