import Link from "next/link";
import { ActionForm } from "@/components/action-form";
import { Badge } from "@/components/ui/badge";
import { Input, Textarea } from "@/components/ui/input";
import { studioAction } from "@/app/jobs/[jobId]/apply/actions";
import { LETTER_WORD_TARGETS } from "@/lib/studio/content";
import { defaultProvider } from "@/lib/studio/provider-meta";
import { formatDateTime } from "@/lib/format";
import type { Workspace } from "@/lib/studio/load";
import { AiProviderCard } from "./ai-provider-card";
import { Field, Hidden, IssueList, ProviderSelect } from "./bits";
import { TemplateName, TemplatedPreview } from "./template-context";
import { ExportSection, RailSection, Workbench } from "./resume-panel";

const SOURCE_LABEL: Record<string, string> = { ai: "AI draft", ai_paragraph: "Paragraph regenerated", manual: "Your edit", restore: "Restored from an earlier version" };

export function LetterPanel({ ws, base }: { ws: Workspace; base: string }) {
  if (!ws.app) return null;
  const l = ws.letter;
  const prefs = ws.evidence.letterPreferences;
  const approvedResume = ws.resumes.find((v) => v.approvedAt);
  const blockingCount = l?.review.blockingIssues.length ?? 0;

  const generate = (
    <RailSection open={!l} title={l ? "Write a new draft" : "Write a cover letter"} hint="Uses your confirmed evidence and this job's description. Your last tone, length and preferences are filled in.">
      <ActionForm action={studioAction} submit={ws.activeRuns.some((r) => r.task === "cover_letter") ? "A draft is already being written" : "Generate cover letter"}>
        <Hidden values={{ intent: "letter", applicationId: ws.app.id, resumeVersionId: approvedResume?.id ?? ws.resume?.row.id ?? "" }} />
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Tone"><select name="tone" defaultValue={prefs.tone ?? "formal"} className="h-9 rounded-md border bg-background px-2 text-sm"><option value="formal">Formal</option><option value="conversational">Conversational</option><option value="concise">Concise</option></select></Field>
          <Field label="Length"><select name="length" defaultValue={prefs.length ?? "standard"} className="h-9 rounded-md border bg-background px-2 text-sm">{(["short", "standard", "detailed"] as const).map((k) => <option key={k} value={k}>{k[0].toUpperCase() + k.slice(1)}, {LETTER_WORD_TARGETS[k].join("–")} words</option>)}</select></Field>
        </div>
        <Field label="Writing preferences (optional)" hint="For example: mention I'm based in Calgary; avoid the word “passionate”."><Textarea name="instructions" rows={2} defaultValue={prefs.instructions ?? ""} maxLength={1000} /></Field>
        <ProviderSelect providers={ws.providers} exclude={["openai", "plan"]} />
      </ActionForm>
    </RailSection>
  );

  if (!l) {
    return (
      <Workbench
        rail={<div className="space-y-3"><AiProviderCard ws={ws} />{generate}</div>}
        page={<div className="flex min-h-80 items-center justify-center rounded-lg bg-stone-200 p-8 text-center text-sm text-muted-foreground dark:bg-zinc-800">Your letter will appear here, laid out as it prints.</div>}
      />
    );
  }

  const rail = (
    <div>
      <header className="space-y-2 border-b pb-4">
        <h2 className="flex flex-wrap items-center gap-2 text-lg font-semibold leading-7">
          Cover letter v{l.row.version}
          {l.row.approvedAt ? <Badge variant="success">Approved</Badge> : <Badge variant="warning">Draft</Badge>}
        </h2>
        <p className="text-sm text-muted-foreground">{SOURCE_LABEL[l.row.source ?? ""] ?? l.row.source}, {formatDateTime(l.row.createdAt.toISOString())}. {l.row.wordCount} words.</p>
        <p className="text-sm text-muted-foreground">Template: <TemplateName />, matching your résumé (change it on the Résumé tab).</p>
        <details>
          <summary className="cursor-pointer text-sm font-medium underline-offset-2 hover:underline">Version history ({ws.letters.length})</summary>
          <ol className="mt-2 space-y-1.5 text-sm">
            {ws.letters.map((v) => (
              <li key={v.id} className="flex flex-wrap items-center gap-x-2 gap-y-1">
                <Link className={`underline underline-offset-2 ${v.id === l.row.id ? "font-semibold" : ""}`} href={`${base}&letter=${v.id}`}>v{v.version}</Link>
                <span className="text-muted-foreground">{SOURCE_LABEL[v.source ?? ""] ?? v.source}</span>
                {v.approvedAt ? <Badge variant="success">Approved</Badge> : null}
                {v.id !== ws.letters[0]?.id ? <ActionForm action={studioAction} submit="Restore as new version"><Hidden values={{ intent: "restore", kind: "cover_letter", versionId: v.id }} /></ActionForm> : null}
              </li>
            ))}
          </ol>
        </details>
      </header>

      {!l.row.approvedAt ? (
        <RailSection open tone={blockingCount ? "attention" : undefined} title={blockingCount ? `Confirm before approving (${blockingCount})` : "Approve"}
          hint={blockingCount ? "Fix these in the editor or regenerate the paragraph, or confirm each is accurate." : "Numbers and skills all come from your records or the posting."}>
          {l.review.atsFailures.length ? <p role="alert" className="text-sm text-destructive">Fix before approving: {l.review.atsFailures.map((c) => c.detail).join(" ")}</p> : null}
          <ActionForm action={studioAction} submit="Approve this version">
            <Hidden values={{ intent: "approve", kind: "cover_letter", versionId: l.row.id }} />
            <IssueList issues={l.review.issues} acknowledge />
          </ActionForm>
        </RailSection>
      ) : null}

      <RailSection title="Edit" hint="Saving makes a new version.">
        <ActionForm action={studioAction} submit="Save as new version">
          <Hidden values={{ intent: "save_letter", parentId: l.row.id }} />
          <Field label="Greeting"><Input name="greeting" defaultValue={l.content.greeting} /></Field>
          {l.content.paragraphs.map((p, i) => (
            <div key={p.id} className="space-y-1">
              <Field label={`Paragraph ${i + 1}${p.origin === "manual" ? " (edited)" : ""}`}><Textarea name={`p:${i}`} defaultValue={p.text} rows={5} className="text-sm" /></Field>
              <label className="flex items-center gap-2 text-xs"><input type="checkbox" name={`pdel:${i}`} /> Remove this paragraph</label>
            </div>
          ))}
          <Field label="Add a paragraph (optional)"><Textarea name="pnew" rows={2} /></Field>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Closing"><Input name="closing" defaultValue={l.content.closing} /></Field>
            <Field label="Signature"><Input name="signature" defaultValue={l.content.signature} /></Field>
          </div>
        </ActionForm>
      </RailSection>

      <RailSection title="Rewrite one paragraph" hint="Rewrites only the paragraph you choose, without repeating the others.">
        <ActionForm action={studioAction} submit="Regenerate paragraph">
          <Hidden values={{ intent: "regenerate_paragraph", applicationId: ws.app.id, letterVersionId: l.row.id, provider: defaultProvider(ws.providers) }} />
          <Field label="Paragraph"><select name="index" className="h-9 rounded-md border bg-background px-2 text-sm">{l.content.paragraphs.map((_, i) => <option key={i} value={i}>Paragraph {i + 1}</option>)}</select></Field>
          <Field label="What to change (optional)"><Input name="instructions" maxLength={1000} /></Field>
        </ActionForm>
      </RailSection>

      <><AiProviderCard ws={ws} />{generate}</>

      {l.row.approvedAt ? <RailSection title="Checked claims" hint={l.review.issues.length ? `${l.review.issues.length} note(s) from the evidence check.` : "No unsupported claims."}><IssueList issues={l.review.issues} /></RailSection> : null}
      <ExportSection ws={ws} kind="cover_letter" />
    </div>
  );

  return <Workbench rail={rail} page={<TemplatedPreview previews={l.previews} title="Cover letter preview" pageLimit={1} />} />;
}
