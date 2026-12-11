import Link from "next/link";
import { FileText } from "lucide-react";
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
import { LetterIntelligencePanel } from "./letter-intelligence-panel";
import { LetterSettingsSection } from "./letter-settings-section";
import { QUALITY_MODES, QUALITY_MODE_LABEL } from "@/lib/intelligence/config";

const SOURCE_LABEL: Record<string, string> = {
  ai: "AI draft",
  ai_paragraph: "Paragraph regenerated",
  manual: "Your edit",
  restore: "Restored from an earlier version",
};

export function LetterPanel({ ws, base }: { ws: Workspace; base: string }) {
  if (!ws.app) return null;
  const l = ws.letter;
  const prefs = ws.evidence.letterPreferences;
  const approvedResume = ws.resumes.find((v) => v.approvedAt);
  const blockingCount = l?.review.blockingIssues.length ?? 0;

  const generate = (
    <RailSection
      open={!l}
      title={l ? "Write a new draft" : "Write a cover letter"}
      hint="Uses your confirmed evidence and this job's description. Your last tone, length and preferences are filled in."
    >
      <ActionForm
        action={studioAction}
        submit={ws.activeRuns.some((r) => r.task === "cover_letter") ? "A draft is already being written" : "Generate cover letter"}
      >
        <Hidden values={{ intent: "letter", applicationId: ws.app.id, resumeVersionId: approvedResume?.id ?? ws.resume?.row.id ?? "" }} />
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Tone">
            <select name="tone" defaultValue={prefs.tone ?? "formal"} className="h-9 rounded-md border border-input bg-card px-2.5 text-xs shadow-xs dark:bg-surface-subtle/60">
              <option value="formal">Formal</option>
              <option value="conversational">Conversational</option>
              <option value="concise">Concise</option>
            </select>
          </Field>
          <Field label="Length">
            <select name="length" defaultValue={prefs.length ?? "standard"} className="h-9 rounded-md border border-input bg-card px-2.5 text-xs shadow-xs dark:bg-surface-subtle/60">
              {(["short", "standard", "detailed"] as const).map((k) => (
                <option key={k} value={k}>
                  {k[0].toUpperCase() + k.slice(1)}, {LETTER_WORD_TARGETS[k].join("–")} words
                </option>
              ))}
            </select>
          </Field>
        </div>
        <Field label="Writing preferences (optional)" hint="For example: mention I'm based in Calgary; avoid the word “passionate”.">
          <Textarea name="instructions" rows={2} defaultValue={prefs.instructions ?? ""} maxLength={1000} className="min-h-0 text-xs" />
        </Field>
        <Field label="Quality" hint="Standard uses the legacy AI worker below. Professional and Deep use the configured Codex CLI intelligence model; Quick uses the configured lower-cost mode.">
          <select name="mode" defaultValue="standard" className="h-9 rounded-md border border-input bg-card px-2.5 text-xs shadow-xs dark:bg-surface-subtle/60">
            <option value="standard">Standard (existing writer)</option>
            {QUALITY_MODES.map((m) => <option key={m} value={m}>{QUALITY_MODE_LABEL[m]}</option>)}
          </select>
        </Field>
        <ProviderSelect providers={ws.providers} exclude={["openai", "plan"]} />
      </ActionForm>
    </RailSection>
  );

  if (!l) {
    return (
      <Workbench
        rail={
          <div className="surface-card space-y-3 rounded-xl border border-border bg-card p-4">
            <AiProviderCard ws={ws} />
            <LetterSettingsSection ws={ws} />
            {generate}
          </div>
        }
        page={
          <div className="studio-canvas flex min-h-[28rem] flex-col items-center justify-center gap-3 rounded-xl border border-border p-10 text-center">
            <div className="flex size-11 items-center justify-center rounded-lg border border-border bg-card text-muted-foreground shadow-xs">
              <FileText className="size-5" aria-hidden="true" />
            </div>
            <p className="max-w-xs text-sm font-medium text-foreground">
              Your letter will appear here, laid out as it prints.
            </p>
            <p className="max-w-xs text-xs text-muted-foreground">
              Generate a tailored draft from the inspector rail on the right.
            </p>
          </div>
        }
      />
    );
  }

  const rail = (
    <div className="surface-card space-y-1 rounded-xl border border-border bg-card p-4">
      <header className="space-y-2 border-b border-border/80 pb-3.5">
        <h2 className="flex flex-wrap items-center gap-2 text-[15px] font-semibold tracking-[-0.015em] leading-6">
          <span className="font-mono">Cover letter v{l.row.version}</span>
          {l.row.approvedAt ? <Badge variant="success">Approved</Badge> : <Badge variant="warning">Draft</Badge>}
        </h2>
        <p className="text-xs text-muted-foreground" data-testid="letter-readiness">
          <span className="font-medium text-foreground">Package:</span> {ws.letterPackage.message}
        </p>
        <p className="text-xs text-muted-foreground">
          {SOURCE_LABEL[l.row.source ?? ""] ?? l.row.source}, {formatDateTime(l.row.createdAt.toISOString())}.{" "}
          <span className="font-mono tabular-nums">{l.row.wordCount}</span> words.
        </p>
        <p className="text-xs text-muted-foreground">
          Template: <span className="font-medium text-foreground"><TemplateName /></span>, matching your résumé (change it on the Résumé tab).
        </p>
        <details className="pt-1">
          <summary className="cursor-pointer text-xs font-medium text-foreground underline-offset-2 hover:underline">
            Version history ({ws.letters.length})
          </summary>
          <ol className="mt-2 space-y-1.5 text-xs">
            {ws.letters.map((v) => (
              <li
                key={v.id}
                className={`flex flex-wrap items-center justify-between gap-2 rounded-md border px-2.5 py-1.5 ${
                  v.id === l.row.id ? "border-primary/40 bg-accent/40" : "border-border/80 bg-surface-subtle/40"
                }`}
              >
                <span className="flex flex-wrap items-center gap-1.5">
                  <Link className={`font-mono underline-offset-2 hover:underline ${v.id === l.row.id ? "font-semibold text-primary" : ""}`} href={`${base}&letter=${v.id}`}>
                    v{v.version}
                  </Link>
                  <span className="text-muted-foreground">{SOURCE_LABEL[v.source ?? ""] ?? v.source}</span>
                  {v.approvedAt ? <Badge variant="success">Approved</Badge> : null}
                </span>
                {v.id !== ws.letters[0]?.id ? (
                  <ActionForm action={studioAction} submit="Restore as new version">
                    <Hidden values={{ intent: "restore", kind: "cover_letter", versionId: v.id }} />
                  </ActionForm>
                ) : null}
              </li>
            ))}
          </ol>
        </details>
      </header>

      <div className="py-3">
        <LetterIntelligencePanel intel={l.intel} content={l.content} applicationId={ws.app.id} versionId={l.row.id} version={l.row.version} resumeVersionId={ws.resume?.row.id ?? null} codexUnavailable={ws.providers.codex} />
      </div>

      {!l.row.approvedAt ? (
        <RailSection
          open
          tone={blockingCount ? "attention" : undefined}
          title={blockingCount ? `Confirm before approving (${blockingCount})` : "Approve"}
          hint={blockingCount ? "Fix these in the editor or regenerate the paragraph, or confirm each is accurate." : "Numbers and skills all come from your records or the posting."}
        >
          {l.review.atsFailures.length ? (
            <p role="alert" className="text-xs text-destructive">
              Fix before approving: {l.review.atsFailures.map((c) => c.detail).join(" ")}
            </p>
          ) : null}
          <ActionForm action={studioAction} submit="Approve this version">
            <Hidden values={{ intent: "approve", kind: "cover_letter", versionId: l.row.id }} />
            <IssueList issues={l.review.issues} acknowledge />
          </ActionForm>
        </RailSection>
      ) : null}

      <RailSection title="Edit" hint="Saving makes a new version.">
        <ActionForm action={studioAction} submit="Save as new version">
          <Hidden values={{ intent: "save_letter", parentId: l.row.id }} />
          <Field label="Greeting"><Input name="greeting" defaultValue={l.content.greeting} className="text-xs" /></Field>
          {l.content.paragraphs.map((p, i) => (
            <div key={p.id} className="space-y-1.5 rounded-md border border-border/70 bg-surface-subtle/40 p-2.5">
              <Field label={`Paragraph ${i + 1}${p.origin === "manual" ? " (edited)" : ""}`}>
                <Textarea name={`p:${i}`} defaultValue={p.text} rows={5} className="text-xs leading-relaxed" />
              </Field>
              <label className="flex items-center gap-2 text-[11.5px] text-muted-foreground">
                <input type="checkbox" name={`pdel:${i}`} className="accent-primary" /> Remove this paragraph
              </label>
            </div>
          ))}
          <Field label="Add a paragraph (optional)"><Textarea name="pnew" rows={2} className="min-h-0 text-xs" /></Field>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Closing"><Input name="closing" defaultValue={l.content.closing} className="text-xs" /></Field>
            <Field label="Signature"><Input name="signature" defaultValue={l.content.signature} className="text-xs" /></Field>
          </div>
        </ActionForm>
      </RailSection>

      <RailSection title="Rewrite one paragraph" hint="Rewrites only the paragraph you choose, without repeating the others.">
        <ActionForm action={studioAction} submit="Regenerate paragraph">
          <Hidden values={{ intent: "regenerate_paragraph", applicationId: ws.app.id, letterVersionId: l.row.id, provider: defaultProvider(ws.providers) }} />
          <Field label="Paragraph">
            <select name="index" className="h-9 rounded-md border border-input bg-card px-2.5 text-xs shadow-xs dark:bg-surface-subtle/60">
              {l.content.paragraphs.map((_, i) => <option key={i} value={i}>Paragraph {i + 1}</option>)}
            </select>
          </Field>
          <Field label="What to change (optional)"><Input name="instructions" maxLength={1000} className="text-xs" /></Field>
        </ActionForm>
      </RailSection>

      <div className="py-2"><AiProviderCard ws={ws} /></div>
      <LetterSettingsSection ws={ws} />
      {generate}

      {l.row.approvedAt ? (
        <RailSection title="Checked claims" hint={l.review.issues.length ? `${l.review.issues.length} note(s) from the evidence check.` : "No unsupported claims."}>
          <IssueList issues={l.review.issues} />
        </RailSection>
      ) : null}
      <ExportSection ws={ws} kind="cover_letter" />
    </div>
  );

  return <Workbench rail={rail} page={<TemplatedPreview previews={l.previews} title="Cover letter preview" pageLimit={1} />} />;
}
