"use client";

import { provenanceSummary } from "@/lib/profile/provenance";
import { useRef, useState } from "react";
import { ActionForm } from "@/components/action-form";
import { Textarea } from "@/components/ui/input";
import { studioAction } from "@/app/jobs/[jobId]/apply/actions";
import type { EditorSectionId } from "@/lib/studio/diff";
import type { Workspace } from "@/lib/studio/load";
import { IntelligencePanel } from "./intelligence-panel";
import { Hidden, IssueList, RunRow } from "./bits";
import { Markup, SuggestionRow, Why } from "./suggestions";
import { appliedMessage } from "./version-comparison";

const EXAMPLES = [
  { label: "Make it more concise", prompt: "Tighten bullets to one or two crisp lines without dropping key technical details." },
  { label: "Sound more technical", prompt: "Emphasize the concrete tools, architecture and verified results in my strongest work." },
  { label: "Match the posting more closely", prompt: "Reword my verified accomplishments toward this posting's main technical requirements." },
];

const QUEUED = "Queued. The AI is drafting changes (usually 30–60 s). They will appear under “Proposed AI edits” at the top of this panel; your résumé does not change until you review them and click Apply.";

/** Right-hand panel: scores, one list of changes (review suggestions, an AI proposal, the owner's own request) and the full report. */
export function AtsAssistantPanel({
  ws,
  onVersionCreated,
}: {
  ws: Workspace;
  /** Kept for callers; section navigation now happens from the editor. */
  onNavigateSection?: (section: EditorSectionId) => void;
  onVersionCreated?: () => void;
}) {
  const r = ws.resume;
  const app = ws.app;
  const [prompt, setPrompt] = useState("");
  const promptRef = useRef<HTMLTextAreaElement>(null);

  if (!r || !app) return null;

  const resumeRuns = ws.activeRuns.filter((x) => x.task === "tailor_resume" || x.task === "regenerate_section");
  const busy = resumeRuns.length > 0;
  const assistantRunning = resumeRuns.some((x) => !(x.payload as { fixKey?: string } | null)?.fixKey);
  // Only a run that is still going or just failed needs a line here; a finished one shows its changes above.
  const lastRun = ws.runs.find((run) => run.task === "tailor_resume" || run.task === "regenerate_section");
  const shownRun = lastRun && lastRun.status !== "succeeded" && lastRun.status !== "cancelled" ? lastRun : null;

  const evidenceText = (id: string) => {
    if (id.startsWith("exp:")) {
      const x = ws.evidence.experiences.find((e) => e.id === id.slice(4));
      return x ? `Experience: ${x.role || x.title}` : "Unknown";
    }
    for (const x of ws.evidence.experiences) {
      const a = x.accomplishments.find((acc) => acc.id === id);
      if (a) return `${a.text}${a.verification !== "verified" ? ` [${a.verification === "unverified" ? "unverified" : "verify"}]` : ""}${a.structured ? ` (${provenanceSummary(a.structured)})` : ""}`;
    }
    return "Evidence no longer exists";
  };

  const latest = ws.resumes[0];
  const staleRegenerate = ws.proposal?.stale && latest ? (() => {
    const payload = (ws.proposal.run.payload ?? {}) as { instruction?: string; scope?: string };
    const scope = ws.proposal.scope && ws.proposal.scope !== "all" ? ws.proposal.scope : null;
    return (
      <ActionForm action={studioAction} submit={`Regenerate from v${latest.version}`} successText={QUEUED}>
        <Hidden values={{ intent: "intel_generate", applicationId: app.id, baseVersionId: latest.id, mode: r.intel.defaultMode, scope: scope ?? "all", ...(payload.instruction ? { instruction: payload.instruction } : {}) }} />
      </ActionForm>
    );
  })() : null;

  const proposalBox = ws.proposal ? (
    <div id="ai-proposal" key={ws.proposal.run.id} className="mt-2 scroll-mt-4 space-y-2.5">
      <p className="text-[12.5px] text-muted-foreground">
        You asked the AI for changes to v{ws.resumes.find((v) => v.id === ws.proposal!.baseVersionId)?.version ?? "?"}. Untick anything you do not want; nothing is saved until you apply it.
      </p>
      {ws.proposal.stale ? (
        <div role="status" className="space-y-2 rounded-md border border-amber-500/40 bg-amber-500/10 p-2.5 text-xs text-amber-900 dark:text-amber-200">
          <p>v{latest?.version} was saved after these changes were written, so they no longer fit. Regenerate them or dismiss them.</p>
          {staleRegenerate}
        </div>
      ) : null}
      {ws.proposal.intel?.pages.unresolved ? <p role="alert" className="text-xs text-amber-800 dark:text-amber-300">{ws.proposal.intel.pages.unresolved}</p> : null}
      {ws.proposal.proposal.changes.length === 0 ? (
        <p className="text-xs text-muted-foreground">The AI found nothing to change.</p>
      ) : ws.proposal.stale ? null : (
        <ActionForm action={studioAction} submit="Apply accepted changes to résumé" successText={(v) => appliedMessage(v, "Applied: a new résumé version was created with the accepted changes.")} onSuccess={onVersionCreated}>
          <Hidden values={{ intent: "apply_proposal", runId: ws.proposal.run.id }} />
          <ul className="divide-y divide-border/70">
            {ws.proposal.proposal.changes.map((c) => {
              const blocked = c.issues.some((i) => i.severity === "blocking");
              return (
                <SuggestionRow
                  key={c.id} title={c.title} note={blocked ? "Contains something your record does not support" : undefined}
                  select={<input type="checkbox" name={`acc:${c.id}`} value="accept" defaultChecked={!blocked} aria-label={`Accept: ${c.title}`} className="size-4 accent-primary" />}
                >
                  <div className="border-l-2 border-primary/40 pl-3"><Markup before={c.before} after={c.after} /></div>
                  {c.after.length ? null : <p className="text-muted-foreground">Removed from this version only; it stays in your master résumé.</p>}
                  <Why>{c.rationale}</Why>
                  {c.issues.length ? <IssueList issues={c.issues} /> : null}
                  {c.items || c.type === "summary" || c.type === "skills" ? (
                    <details className="text-[11.5px]">
                      <summary className="cursor-pointer text-muted-foreground">Edit the wording</summary>
                      <div className="mt-1.5 space-y-2">
                        {c.items ? c.items.map((item, i) => (
                          <div key={i} className="space-y-1">
                            <div className="flex items-start gap-1.5">
                              <input type="checkbox" name={`it:${c.id}:${i}`} defaultChecked aria-label="Use this bullet" className="mt-2 accent-primary" />
                              <Textarea name={`tx:${c.id}:${i}`} defaultValue={item.text} rows={3} aria-label="Proposed bullet" className="min-h-0 text-xs" />
                            </div>
                            <p className="pl-5 text-muted-foreground">From your record: {item.sourceIds.map(evidenceText).join(" / ")}</p>
                          </div>
                        )) : c.type === "summary" ? (
                          <Textarea name={`sum:${c.id}`} defaultValue={c.summary?.text} rows={3} className="text-xs" />
                        ) : (
                          <Textarea name={`sk:${c.id}`} defaultValue={c.after.join("\n")} rows={4} className="text-xs" />
                        )}
                      </div>
                    </details>
                  ) : null}
                </SuggestionRow>
              );
            })}
          </ul>
        </ActionForm>
      )}
      <ActionForm action={studioAction} submit="Dismiss proposal">
        <Hidden values={{ intent: "dismiss_proposal", runId: ws.proposal.run.id }} />
      </ActionForm>
    </div>
  ) : null;

  const askBox = (
    <div className="mt-4 space-y-2.5 border-t border-border/70 pt-4">
      <h4 className="text-[13px] font-medium text-foreground">Ask for a different change</h4>
      {shownRun ? <ul><RunRow run={shownRun} /></ul> : null}
      <ActionForm action={studioAction} submit={assistantRunning ? "Writing…" : "Ask the AI"} successText="Queued. The changes appear above for you to accept, usually in 1–4 minutes." disabled={ws.providers.codex ?? (busy ? "Wait for the current AI run to finish." : false)}>
        <Hidden values={{ intent: "intel_generate", applicationId: app.id, baseVersionId: r.row.id, mode: r.intel.defaultMode }} />
        <Textarea
          ref={promptRef} name="instruction" rows={3} maxLength={1500} value={prompt} required aria-label="Ask for a different change"
          onChange={(e) => setPrompt(e.target.value)} placeholder="For example: lead the internship with the automation work." className="min-h-0 w-full min-w-0 text-[12.5px] leading-relaxed"
        />
        <div className="flex flex-wrap gap-1.5">
          {EXAMPLES.map((x) => (
            <button key={x.label} type="button" onClick={() => { setPrompt(x.prompt); promptRef.current?.focus(); }} className="rounded-md border border-border px-2 py-1 text-[11.5px] text-muted-foreground transition-colors hover:border-primary/45 hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring">{x.label}</button>
          ))}
        </div>
        <label className="flex min-w-0 items-center gap-2 text-xs">
          <span className="shrink-0 text-muted-foreground">Change</span>
          <select name="scope" defaultValue="all" className="h-8 min-w-0 flex-1 truncate rounded-md border border-input bg-card px-2 text-xs focus-visible:outline-2 focus-visible:outline-ring">
            <option value="all">the whole résumé</option>
            <option value="skills">only technical skills</option>
            {r.content.entries.filter((e) => e.section !== "education").map((e) => <option key={e.experienceId} value={`entry:${e.experienceId}`}>only {e.title}</option>)}
          </select>
        </label>
      </ActionForm>
    </div>
  );

  return (
    <IntelligencePanel
      intel={r.intel} content={r.content} applicationId={app.id} versionId={r.row.id} version={r.row.version}
      codexUnavailable={ws.providers.codex} proposal={proposalBox} ask={askBox}
    />
  );
}
