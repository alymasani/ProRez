"use client";

import { provenanceSummary } from "@/lib/profile/provenance";
import { useRef, useState } from "react";
import { ChevronDown, Sparkles, Wand2 } from "lucide-react";
import { ActionForm } from "@/components/action-form";
import { Textarea } from "@/components/ui/input";
import { studioAction } from "@/app/jobs/[jobId]/apply/actions";
import type { EditorSectionId } from "@/lib/studio/diff";
import type { Workspace } from "@/lib/studio/load";
import { resumeProvider } from "@/lib/studio/provider-meta";
import { AiProviderCard } from "./ai-provider-card";
import { IntelligencePanel } from "./intelligence-panel";
import { Hidden, IssueList, ProviderSelect, RunRow } from "./bits";
import { appliedMessage } from "./version-comparison";

const QUICK_CHIPS: { label: string; scope: string; prompt: string }[] = [
  { label: "Improve my bullets", scope: "all", prompt: "Strengthen accomplishment bullets using action + technical implementation + verified impact from my evidence." },
  { label: "Tailor to job description", scope: "all", prompt: "Prioritize and reword my verified accomplishments to align with this posting's top technical requirements." },
  { label: "Improve ATS alignment", scope: "all", prompt: "Incorporate applicable terminology from the job posting where genuinely supported by my evidence." },
  { label: "Make more concise", scope: "all", prompt: "Tighten bullets to 1-2 crisp lines so the résumé fits cleanly within the page limit without dropping key technical details." },
  { label: "Strengthen technical achievements", scope: "all", prompt: "Emphasize concrete tools, architectures, algorithms, and verified metrics in my strongest projects and roles." },
  { label: "Fix identified weaknesses", scope: "all", prompt: "Address missing supported qualifications and any weak or generic phrasing flagged in the ATS report." },
];

const QUEUED = "Queued. The AI is drafting changes (usually 30–60 s). They will appear under “Proposed AI edits” at the top of this panel; your résumé does not change until you review them and click Apply.";

/**
 * Right-hand panel: ATS Donut & 4-dimension breakdown, live AI proposal review,
 * actionable Recommended Fixes (auto-marked as Fixed once resolved), and Custom
 * AI Résumé Assistant.
 */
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
  const [aiScope, setAiScope] = useState("all");
  const [prompt, setPrompt] = useState("");
  const promptRef = useRef<HTMLTextAreaElement>(null);

  if (!r || !app) return null;

  const resumeRuns = ws.activeRuns.filter((x) => x.task === "tailor_resume" || x.task === "regenerate_section");
  const busy = resumeRuns.length > 0;
  const assistantRunning = resumeRuns.some((x) => !(x.payload as { fixKey?: string } | null)?.fixKey);
  const aiRuns = ws.runs.filter((run) => run.task === "tailor_resume" || run.task === "regenerate_section").slice(0, 4);
  const intent = aiScope === "all" ? "tailor" : "regenerate_section";
  const preferredProvider = resumeProvider(ws.providers);

  const loadIntoAssistant = (nextPrompt: string, nextScope = "all") => {
    setAiScope(nextScope);
    setPrompt(nextPrompt);
    promptRef.current?.focus();
  };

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
        <Hidden values={{ intent: scope ? "regenerate_section" : "tailor", applicationId: app.id, baseVersionId: latest.id, provider: ws.proposal.run.provider && ws.proposal.run.provider !== "local" ? ws.proposal.run.provider : preferredProvider, ...(scope ? { scope } : {}), ...(payload.instruction ? { instruction: payload.instruction } : {}) }} />
      </ActionForm>
    );
  })() : null;

  const proposalBox = ws.proposal ? (
    <div id="ai-proposal" key={ws.proposal.run.id} className="scroll-mt-4 space-y-2.5 rounded-lg border border-primary/40 bg-accent/40 p-3">
      <div className="flex flex-wrap items-center justify-between gap-1.5">
        <p className="flex items-center gap-1.5 text-xs font-semibold text-foreground">
          <Sparkles className="size-3.5 text-primary" aria-hidden="true" />
          Proposed AI edits ({ws.proposal.proposal.changes.length})
        </p>
        <span className="font-mono text-[11px] text-muted-foreground">
          From v{ws.resumes.find((v) => v.id === ws.proposal!.baseVersionId)?.version ?? "?"}
        </span>
      </div>
      {ws.proposal.plan?.edits.length ? (
        <details className="rounded-md border border-border/80 bg-card/85 p-2.5 text-[11px]">
          <summary className="cursor-pointer font-medium text-foreground">
            Two-stage edit plan ({ws.proposal.plan.edits.length} edit{ws.proposal.plan.edits.length === 1 ? "" : "s"}) — the edits below were written from it
          </summary>
          <ol className="mt-1.5 list-decimal space-y-1 pl-4 text-muted-foreground">
            {ws.proposal.plan.edits.map((e, i) => (
              <li key={i}><span className="font-medium text-foreground">{e.action} {e.target}</span>: {e.directive}</li>
            ))}
          </ol>
        </details>
      ) : null}
      {ws.proposal.intel ? (
        <details className="rounded-md border border-border/80 bg-card/85 p-2.5 text-[11px]">
          <summary className="cursor-pointer font-medium text-foreground">
            Strategy ({ws.proposal.intel.model.label}) · {ws.proposal.intel.pages.final} / {ws.proposal.intel.pages.target} page(s) {ws.proposal.intel.pages.basis}{typeof ws.proposal.intel.pages.fill === "number" ? ` · ${Math.round(ws.proposal.intel.pages.fill * 100)}% of the page target used (${ws.proposal.intel.pages.fillBasis})` : ""}{ws.proposal.intel.pages.condensed ? " after one condense pass" : ""}
          </summary>
          <div className="mt-1.5 space-y-1 text-muted-foreground">
            <p><span className="font-medium text-foreground">Role focus:</span> {ws.proposal.intel.strategy.roleFocus}</p>
            <p><span className="font-medium text-foreground">Space plan:</span> {ws.proposal.intel.strategy.spacePlan}</p>
            {ws.proposal.intel.strategy.excluded.length ? <p><span className="font-medium text-foreground">Left out:</span> {ws.proposal.intel.strategy.excluded.map((e) => e.why).join("; ")}</p> : null}
            {ws.proposal.intel.strategy.risks.length ? <p><span className="font-medium text-foreground">Handle with care:</span> {ws.proposal.intel.strategy.risks.join("; ")}</p> : null}
            {ws.proposal.intel.pages.unresolved ? <p role="alert" className="text-amber-800 dark:text-amber-300">{ws.proposal.intel.pages.unresolved}</p> : null}
            {ws.proposal.intel.retention ? (
              <p>
                <span className="font-medium text-foreground">Evidence ({ws.proposal.intel.retention.contextual ? "planned from validated requirement matches" : "planned from job ranking"}):</span>{" "}
                {ws.proposal.intel.retention.counts.planned} planned for about {ws.proposal.intel.retention.capacityLines} lines (estimate) · {ws.proposal.intel.retention.counts.included + ws.proposal.intel.retention.counts.not_planned_included} included · {ws.proposal.intel.retention.counts.omitted_space} left out for space · {ws.proposal.intel.retention.counts.omitted_relevance} less relevant
                {ws.proposal.intel.retention.counts.lost_in_revision ? ` · ${ws.proposal.intel.retention.counts.lost_in_revision} dropped by the page-fit pass` : ""}
                {ws.proposal.intel.retention.counts.lost_in_rendering ? ` · ${ws.proposal.intel.retention.counts.lost_in_rendering} not readable in the rendered file` : ""}
                {ws.proposal.intel.retention.strongDropped.length ? ` · planned results not shown: ${ws.proposal.intel.retention.strongDropped.length}` : ""}
              </p>
            ) : null}
            {ws.proposal.intel.atsNote ? <p className="text-amber-800 dark:text-amber-300">{ws.proposal.intel.atsNote}</p> : null}
            {ws.proposal.intel.layout ? (
              <p>
                <span className="font-medium text-foreground">Layout ({ws.proposal.intel.layout.basis}):</span>{" "}
                {ws.proposal.intel.layout.freeLines >= 0 ? `${ws.proposal.intel.layout.freeLines} line(s) free` : `${-ws.proposal.intel.layout.freeLines} line(s) over`}
                {ws.proposal.intel.layout.sections.length ? ` · ${ws.proposal.intel.layout.sections.map((x) => `${x.heading} ${Math.round(x.share * 100)}%`).join(", ")}` : ""}
                {ws.proposal.intel.layout.shortLastLines ? ` · ${ws.proposal.intel.layout.shortLastLines} bullet(s) with a nearly empty last line` : ""}
                {ws.proposal.intel.layout.longBullets ? ` · ${ws.proposal.intel.layout.longBullets} bullet(s) of 3+ lines` : ""}
                {ws.proposal.intel.layout.orphanedHeadings.length ? ` · stranded heading: ${ws.proposal.intel.layout.orphanedHeadings.join(", ")}` : ""}
                {ws.proposal.intel.layout.clippedItems || ws.proposal.intel.layout.overlappingItems ? ` · ${ws.proposal.intel.layout.clippedItems ?? 0} clipped / ${ws.proposal.intel.layout.overlappingItems ?? 0} overlapping item(s)` : ""}
              </p>
            ) : null}
            {ws.proposal.intel.correction?.kind ? <p><span className="font-medium text-foreground">Page-fit pass ({ws.proposal.intel.correction.kind}):</span> {ws.proposal.intel.correction.status.replace(/_/g, " ")}{ws.proposal.intel.correction.reasons.length ? ` — ${ws.proposal.intel.correction.reasons.join("; ")}` : ""}.</p> : null}
          </div>
        </details>
      ) : null}
      {ws.proposal.proposal.dropped.length ? (
        <p className="text-[11px] text-amber-800 dark:text-amber-300">
          {ws.proposal.proposal.dropped.length} suggestion(s) skipped (invalid evidence or locked).
        </p>
      ) : null}
      {ws.proposal.stale ? (
        <div role="status" className="space-y-2 rounded-md border border-amber-500/40 bg-amber-500/10 p-2.5 text-[11px] text-amber-900 dark:text-amber-200">
          <p>This proposal was made from v{ws.resumes.find((v) => v.id === ws.proposal!.baseVersionId)?.version ?? "?"}, but v{latest?.version} has been saved since, so it can no longer be applied safely. Regenerate it from the latest version, or dismiss it.</p>
          {staleRegenerate}
        </div>
      ) : null}
      {ws.proposal.proposal.changes.length === 0 ? (
        <p className="text-xs text-muted-foreground">No changes were proposed.</p>
      ) : ws.proposal.stale ? null : (
        <ActionForm action={studioAction} submit="Apply accepted changes to résumé" successText={(v) => appliedMessage(v, "Applied: a new résumé version was created with the accepted changes.")} onSuccess={onVersionCreated}>
          <Hidden values={{ intent: "apply_proposal", runId: ws.proposal.run.id }} />
          {ws.proposal.proposal.changes.map((c) => (
            <fieldset key={c.id} className="space-y-2 rounded-md border border-border bg-card p-2.5" aria-label={c.title}>
              <legend className="px-1 text-xs font-semibold text-foreground">{c.title}</legend>
              <div className="flex gap-3 text-xs">
                <label className="flex items-center gap-1.5 font-medium text-emerald-700 dark:text-emerald-400">
                  <input type="radio" name={`acc:${c.id}`} value="accept" defaultChecked={!c.issues.some((i) => i.severity === "blocking")} className="accent-primary" /> Accept
                </label>
                <label className="flex items-center gap-1.5 font-medium text-muted-foreground">
                  <input type="radio" name={`acc:${c.id}`} value="reject" defaultChecked={c.issues.some((i) => i.severity === "blocking")} className="accent-primary" /> Reject
                </label>
              </div>
              <p className="text-[11px] leading-snug text-muted-foreground">{c.rationale}</p>
              {c.before.length ? (
                <details className="rounded border border-border/70 bg-surface-subtle/50 px-2 py-1.5">
                  <summary className="cursor-pointer text-[11px] font-medium text-muted-foreground">Before ({c.before.length})</summary>
                  <ul className="mt-1 list-disc pl-4 text-[11px] text-muted-foreground">{c.before.map((b, i) => <li key={i}>{b}</li>)}</ul>
                </details>
              ) : null}
              {c.items ? c.items.map((item, i) => (
                <div key={i} className="space-y-1">
                  <div className="flex items-start gap-1.5">
                    <input type="checkbox" name={`it:${c.id}:${i}`} defaultChecked aria-label="Use this bullet" className="mt-2 accent-primary" />
                    <Textarea name={`tx:${c.id}:${i}`} defaultValue={item.text} rows={2} aria-label="Proposed bullet" className="min-h-0 text-xs" />
                  </div>
                  <p className="pl-5 text-[10.5px] text-muted-foreground">Evidence: {item.sourceIds.map(evidenceText).join(" / ")}</p>
                </div>
              )) : c.type === "summary" ? (
                <Textarea name={`sum:${c.id}`} defaultValue={c.summary?.text} rows={3} className="text-xs" />
              ) : c.type === "skills" ? (
                <Textarea name={`sk:${c.id}`} defaultValue={c.after.join("\n")} rows={3} className="text-xs" />
              ) : (
                <ul className="list-disc pl-4 text-xs">{c.after.length ? c.after.map((a, i) => <li key={i}>{a}</li>) : <li>Removed from this version only</li>}</ul>
              )}
              {c.issues.length ? <IssueList issues={c.issues} /> : null}
            </fieldset>
          ))}
        </ActionForm>
      )}
      <ActionForm action={studioAction} submit="Dismiss proposal">
        <Hidden values={{ intent: "dismiss_proposal", runId: ws.proposal.run.id }} />
      </ActionForm>
    </div>
  ) : null;

  return (
    <div className="min-w-0 space-y-3.5">
      {/* 1. Résumé analysis: Overall / ATS / Hiring Manager Review, readiness, one consolidated recommendation list. */}
      <IntelligencePanel
        intel={r.intel}
        content={r.content}
        applicationId={app.id}
        versionId={r.row.id}
        version={r.row.version}
        codexUnavailable={ws.providers.codex}
        runningGenerate={busy}
      />

      {/* Live AI Proposal Review surfaced right below score breakdown */}
      {proposalBox}

      <AiProviderCard ws={ws} />

      {/* 3. Custom AI Résumé Assistant */}
      <details open aria-label="AI Résumé Assistant" className="group min-w-0 rounded-lg border border-border/80 bg-surface-subtle/35 p-3">
        <summary className="flex cursor-pointer list-none items-start justify-between gap-2 rounded-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring [&::-webkit-details-marker]:hidden">
          <span className="min-w-0">
            <h3 className="flex items-center gap-1.5 text-[13.5px] font-semibold text-foreground">
              <Wand2 className="size-3.5 text-primary" aria-hidden="true" />
              3. Custom AI Assistant
            </h3>
            <span className="mt-0.5 block text-[11px] text-muted-foreground">
              v{r.row.version} · {ws.job.company} — tailor a section or full résumé
            </span>
          </span>
          <ChevronDown aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-muted-foreground transition-transform duration-150 group-open:rotate-180 motion-reduce:transition-none" />
        </summary>

        <div className="mt-3 min-w-0 space-y-3">
          {aiRuns.length ? (
            <div className="space-y-1.5">
              <p className="text-[10.5px] font-semibold tracking-[0.06em] text-muted-foreground uppercase">Recent AI runs</p>
              <ul className="max-h-36 space-y-1.5 overflow-y-auto">
                {aiRuns.map((run) => <RunRow key={run.id} run={run} />)}
              </ul>
            </div>
          ) : null}

          <div className="flex flex-wrap gap-1.5" aria-label="Quick AI actions">
            {QUICK_CHIPS.map((chip) => (
              <button
                key={chip.label}
                type="button"
                onClick={() => loadIntoAssistant(chip.prompt, chip.scope)}
                className="rounded-full border border-border bg-card px-2.5 py-1 text-[11px] font-medium text-muted-foreground shadow-xs transition-colors duration-150 hover:border-primary/45 hover:bg-accent/50 hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
              >
                {chip.label}
              </button>
            ))}
          </div>

          <ActionForm
            action={studioAction}
            submit={assistantRunning ? "AI proposal running…" : aiScope === "all" ? "Generate tailored proposal" : "Improve selected section"}
            successText={QUEUED}
            disabled={busy ? "Wait for the current AI run to finish" : false}
          >
            <Hidden values={{ intent, applicationId: app.id, baseVersionId: r.row.id }} />
            {aiScope !== "all" ? <input type="hidden" name="scope" value={aiScope} /> : null}
            <label className="grid min-w-0 w-full gap-1.5 text-xs">
              <span className="font-medium text-foreground">Target section</span>
              <select
                value={aiScope}
                onChange={(e) => setAiScope(e.target.value)}
                aria-label="Target résumé section for AI"
                className="h-8.5 w-full min-w-0 max-w-full truncate rounded-md border border-input bg-card px-2.5 text-xs shadow-xs outline-none focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/35 dark:bg-surface-subtle/60"
              >
                <option value="all">Full résumé</option>
                <option value="summary">Professional summary</option>
                <option value="skills">Technical skills</option>
                {r.content.entries
                  .filter((e) => e.section !== "education")
                  .map((e) => (
                    <option key={e.experienceId} value={`entry:${e.experienceId}`}>
                      {e.section === "projects" ? "Project" : "Experience"}: {e.title}
                    </option>
                  ))}
              </select>
            </label>
            <label className="grid min-w-0 w-full gap-1.5 text-xs">
              <span className="font-medium text-foreground">Ask AI to improve</span>
              <Textarea
                ref={promptRef}
                name="instruction"
                rows={3}
                maxLength={1500}
                value={prompt}
                onChange={(e) => setPrompt(e.target.value)}
                placeholder="e.g. Improve bullets in my Software Developer Intern experience while emphasizing automation and measurable results."
                className="min-h-0 w-full min-w-0 text-xs leading-relaxed"
              />
            </label>
            <ProviderSelect providers={ws.providers} preferred={preferredProvider} />
          </ActionForm>
        </div>
      </details>
    </div>
  );
}
