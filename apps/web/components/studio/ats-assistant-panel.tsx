"use client";

import { useRef, useState } from "react";
import { CheckCircle2, ChevronDown, Wand2, Wrench } from "lucide-react";
import { ActionForm } from "@/components/action-form";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/input";
import { studioAction } from "@/app/jobs/[jobId]/apply/actions";
import type { EditorSectionId } from "@/lib/studio/diff";
import { buildImprovements } from "@/lib/studio/improvements";
import type { Workspace } from "@/lib/studio/load";
import { resumeProvider } from "@/lib/studio/provider-meta";
import { AiProviderCard } from "./ai-provider-card";
import { AtsDonut } from "./ats-donut";
import { Hidden, IssueList, ProviderSelect, RunRow } from "./bits";

const QUICK_CHIPS: { label: string; scope: string; prompt: string }[] = [
  { label: "Improve my bullets", scope: "all", prompt: "Strengthen accomplishment bullets using action + technical implementation + verified impact from my evidence." },
  { label: "Tailor to job description", scope: "all", prompt: "Prioritize and reword my verified accomplishments to align with this posting's top technical requirements." },
  { label: "Improve ATS alignment", scope: "all", prompt: "Incorporate applicable terminology from the job posting where genuinely supported by my evidence." },
  { label: "Make more concise", scope: "all", prompt: "Tighten bullets to 1-2 crisp lines so the résumé fits cleanly within the page limit without dropping key technical details." },
  { label: "Strengthen technical achievements", scope: "all", prompt: "Emphasize concrete tools, architectures, algorithms, and verified metrics in my strongest projects and roles." },
  { label: "Fix identified weaknesses", scope: "all", prompt: "Address missing supported qualifications and any weak or generic phrasing flagged in the ATS report." },
];

const QUEUED = "Queued. The AI is drafting changes (usually 30–60 s). They will appear under “Proposed AI edits” at the top of this panel; your résumé does not change until you review them and click Apply.";

const SEV_VARIANT = { critical: "danger", high: "danger", medium: "warning", low: "outline" } as const;

/**
 * Right-hand panel: ATS Donut & 4-dimension breakdown, live AI proposal review,
 * actionable Recommended Fixes (auto-marked as Fixed once resolved), and Custom
 * AI Résumé Assistant.
 */
export function AtsAssistantPanel({
  ws,
  onNavigateSection,
  onVersionCreated,
}: {
  ws: Workspace;
  onNavigateSection: (section: EditorSectionId) => void;
  onVersionCreated?: () => void;
}) {
  const r = ws.resume;
  const app = ws.app;
  const [aiScope, setAiScope] = useState("all");
  const [prompt, setPrompt] = useState("");
  const promptRef = useRef<HTMLTextAreaElement>(null);

  if (!r || !app) return null;

  const { cards: rawCards, safeSkills } = buildImprovements({
    content: r.content,
    atsAnalysis: r.atsAnalysis,
    writingQuality: r.writingQuality,
    evidence: ws.evidence,
  });
  const appliedFixSet = new Set(r.appliedFixKeys);
  const cards = rawCards.filter((c) => !appliedFixSet.has(c.key));
  // Which fix card (if any) the running résumé AI task belongs to: only that card says "AI running…".
  const resumeRuns = ws.activeRuns.filter((x) => x.task === "tailor_resume" || x.task === "regenerate_section");
  const busy = resumeRuns.length > 0;
  const runningFix = new Set(resumeRuns.map((x) => String((x.payload as { fixKey?: string } | null)?.fixKey ?? "")).filter(Boolean));
  const assistantRunning = resumeRuns.some((x) => !(x.payload as { fixKey?: string } | null)?.fixKey);
  const aiRuns = ws.runs.filter((run) => run.task === "tailor_resume" || run.task === "regenerate_section").slice(0, 4);
  const intent = aiScope === "all" ? "tailor" : "regenerate_section";
  const preferredProvider = resumeProvider(ws.providers);
  const lunaAvailable = !ws.providers.codex;
  const luna = r.luna;
  const lunaCards = luna.result ? luna.result.recommendations.filter((c) => !appliedFixSet.has(c.key)) : null;
  // The rule-based findings Luna weighs (titles and details only).
  const findings = rawCards.map((c) => `${c.title}: ${c.detail}`.slice(0, 300)).slice(0, 15);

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
      if (a) return `${a.text}${a.verification !== "verified" ? ` [${a.verification === "unverified" ? "unverified" : "verify"}]` : ""}`;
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
    <div id="ai-proposal" key={ws.proposal.run.id} className="scroll-mt-4 space-y-2 rounded-md border border-primary/40 bg-primary/5 p-2.5">
      <div className="flex flex-wrap items-center justify-between gap-1">
        <p className="text-xs font-semibold">
          Proposed AI edits ({ws.proposal.proposal.changes.length})
        </p>
        <span className="text-[11px] text-muted-foreground">
          From v{ws.resumes.find((v) => v.id === ws.proposal!.baseVersionId)?.version ?? "?"}
        </span>
      </div>
      {ws.proposal.plan?.edits.length ? (
        <details className="rounded border bg-background/70 p-2 text-[11px]">
          <summary className="cursor-pointer font-medium">GPT-6 Luna&apos;s plan ({ws.proposal.plan.edits.length} edit{ws.proposal.plan.edits.length === 1 ? "" : "s"}) — the edits below were written from it</summary>
          <ol className="mt-1 list-decimal space-y-1 pl-4 text-muted-foreground">
            {ws.proposal.plan.edits.map((e, i) => (
              <li key={i}><span className="font-medium text-foreground">{e.action} {e.target}</span>: {e.directive}</li>
            ))}
          </ol>
        </details>
      ) : null}
      {ws.proposal.proposal.dropped.length ? (
        <p className="text-[11px] text-amber-700 dark:text-amber-300">
          {ws.proposal.proposal.dropped.length} suggestion(s) skipped (invalid evidence or locked).
        </p>
      ) : null}
      {ws.proposal.stale ? (
        <div role="status" className="space-y-1.5 rounded border border-amber-500/40 bg-amber-500/10 p-2 text-[11px] text-amber-800 dark:text-amber-200">
          <p>This proposal was made from v{ws.resumes.find((v) => v.id === ws.proposal!.baseVersionId)?.version ?? "?"}, but v{latest?.version} has been saved since, so it can no longer be applied safely. Regenerate it from the latest version, or dismiss it.</p>
          {staleRegenerate}
        </div>
      ) : null}
      {ws.proposal.proposal.changes.length === 0 ? (
        <p className="text-xs text-muted-foreground">No changes were proposed.</p>
      ) : ws.proposal.stale ? null : (
        <ActionForm action={studioAction} submit="Apply accepted changes to résumé" successText="Applied: a new résumé version was created with the accepted changes." onSuccess={onVersionCreated}>
          <Hidden values={{ intent: "apply_proposal", runId: ws.proposal.run.id }} />
          {ws.proposal.proposal.changes.map((c) => (
            <fieldset key={c.id} className="space-y-1.5 rounded border bg-background/80 p-2" aria-label={c.title}>
              <legend className="px-1 text-xs font-medium">{c.title}</legend>
              <div className="flex gap-3 text-xs">
                <label className="flex items-center gap-1">
                  <input type="radio" name={`acc:${c.id}`} value="accept" defaultChecked={!c.issues.some((i) => i.severity === "blocking")} /> Accept
                </label>
                <label className="flex items-center gap-1">
                  <input type="radio" name={`acc:${c.id}`} value="reject" defaultChecked={c.issues.some((i) => i.severity === "blocking")} /> Reject
                </label>
              </div>
              <p className="text-[11px] text-muted-foreground">{c.rationale}</p>
              {c.before.length ? (
                <details>
                  <summary className="cursor-pointer text-[11px] font-medium">Before ({c.before.length})</summary>
                  <ul className="mt-1 list-disc pl-4 text-[11px] text-muted-foreground">{c.before.map((b, i) => <li key={i}>{b}</li>)}</ul>
                </details>
              ) : null}
              {c.items ? c.items.map((item, i) => (
                <div key={i} className="space-y-1">
                  <div className="flex items-start gap-1.5">
                    <input type="checkbox" name={`it:${c.id}:${i}`} defaultChecked aria-label="Use this bullet" className="mt-2" />
                    <Textarea name={`tx:${c.id}:${i}`} defaultValue={item.text} rows={2} aria-label="Proposed bullet" className="min-h-0 text-xs" />
                  </div>
                  <p className="pl-5 text-[10px] text-muted-foreground">Evidence: {item.sourceIds.map(evidenceText).join(" / ")}</p>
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
    <div className="min-w-0 space-y-3">
      {/* 1. ATS Score Breakdown */}
      <details open aria-label="ATS score breakdown" className="group min-w-0 rounded-lg border bg-card/50 p-3">
        <summary className="flex cursor-pointer list-none items-start justify-between gap-2 rounded-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring [&::-webkit-details-marker]:hidden">
          <span className="min-w-0">
            <span className="flex flex-wrap items-center gap-1.5">
              <h3 className="text-sm font-semibold">1. ATS Score Breakdown</h3>
              {r.atsDelta !== null && r.atsDelta !== 0 ? (
                <Badge variant={r.atsDelta > 0 ? "success" : "warning"}>
                  {r.atsDelta > 0 ? "+" : ""}{r.atsDelta}% vs v{r.parentVersion}
                </Badge>
              ) : null}
            </span>
            <span className="block text-[11px] text-muted-foreground">Scanned v{r.row.version} · internal ProRez alignment &amp; 4 diagnostic checks</span>
          </span>
          <ChevronDown aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-muted-foreground transition-transform group-open:rotate-180 motion-reduce:transition-none" />
        </summary>
        <div className="mt-3 min-w-0">
          <AtsDonut ats={r.atsAnalysis} quality={r.writingQuality} fit={ws.candidateFit} />
        </div>
      </details>

      {/* Live AI Proposal Review surfaced right below score breakdown */}
      {proposalBox}

      {/* 2. Recommended Fixes: written by GPT-6 Luna for this version; rule-based checks below */}
      <details open aria-label="Areas for improvement" className="group min-w-0 rounded-lg border bg-card/50 p-3">
        <summary className="flex cursor-pointer list-none items-start justify-between gap-2 rounded-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring [&::-webkit-details-marker]:hidden">
          <span className="min-w-0">
            <h3 className="text-sm font-semibold">2. Recommended Fixes{lunaCards ? ` (${lunaCards.length})` : ""}</h3>
            <span className="block text-[11px] text-muted-foreground">{lunaAvailable ? `GPT-6 Luna's review of v${r.row.version} for this job` : "Rule-based checks (GPT-6 Luna is unavailable)"}</span>
          </span>
          <ChevronDown aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-muted-foreground transition-transform group-open:rotate-180 motion-reduce:transition-none" />
        </summary>
        <div className="mt-3 min-w-0 space-y-2.5">
          {r.resolvedFixes.length > 0 ? (
            <div className="space-y-1.5 rounded-md border border-emerald-500/40 bg-emerald-500/10 p-2.5 text-xs">
              <p className="flex items-center gap-1.5 font-semibold text-foreground">
                <CheckCircle2 className="size-3.5 text-emerald-500" aria-hidden="true" />
                Fixed in v{r.row.version} ({r.resolvedFixes.length})
              </p>
              <ul className="space-y-1">
                {r.resolvedFixes.map((fx) => (
                  <li key={fx.key} className="flex flex-wrap items-center justify-between gap-1.5">
                    <span className="text-foreground/90">{fx.title}</span>
                    <Badge variant="success">{fx.via === "ai" ? "Fixed via AI" : "Fixed"}</Badge>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}

          {lunaAvailable ? (
            <>
              {luna.status === "none" ? (
                <div className="space-y-1.5 rounded-md border bg-background/60 p-2.5 text-xs">
                  <p className="text-muted-foreground">GPT-6 Luna reviews this version against the job and writes specific fixes (about 20–60 s; saved for this version).</p>
                  <ActionForm action={studioAction} submit={`Get GPT-6 Luna's fixes for v${r.row.version}`} successText="Queued. GPT-6 Luna is reviewing this version; the fixes appear here.">
                    <Hidden values={{ intent: "recommend", applicationId: app.id, artifactId: r.row.id }} />
                    {findings.map((f, i) => <input key={i} type="hidden" name="finding" value={f} />)}
                  </ActionForm>
                </div>
              ) : luna.status === "running" ? (
                <p role="status" className="rounded-md border bg-background/60 p-2.5 text-xs text-muted-foreground">GPT-6 Luna is reviewing v{r.row.version} against this job (usually under a minute)…</p>
              ) : luna.status === "failed" ? (
                <div className="space-y-1.5 rounded-md border border-amber-500/40 bg-amber-500/10 p-2.5 text-xs">
                  <p>{luna.error ?? "GPT-6 Luna could not review this version."}</p>
                  <ActionForm action={studioAction} submit="Ask GPT-6 Luna again" successText="Queued.">
                    <Hidden values={{ intent: "recommend", applicationId: app.id, artifactId: r.row.id }} />
                    {findings.map((f, i) => <input key={i} type="hidden" name="finding" value={f} />)}
                  </ActionForm>
                </div>
              ) : !lunaCards?.length ? (
                <p className="rounded-md border bg-background/60 p-2.5 text-xs text-muted-foreground">GPT-6 Luna has no further fixes for v{r.row.version}.</p>
              ) : (
                <ul className="space-y-2">
                  {lunaCards.map((card) => (
                    <li key={card.key} className="rounded-md border bg-background/70 p-2.5 text-xs">
                      <div className="flex flex-wrap items-center justify-between gap-1.5">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <Badge variant={SEV_VARIANT[card.severity]}>{card.severity}</Badge>
                          <span className="font-medium text-foreground">{card.title}</span>
                        </div>
                        <span className="text-[11px] text-muted-foreground">{card.sectionLabel}</span>
                      </div>
                      <p className="mt-1 text-muted-foreground">{card.problem}</p>
                      <p className="mt-1 text-[11px] text-foreground/85"><span className="font-medium">Fix:</span> {card.fix}</p>
                      <div className="mt-2 flex flex-wrap items-center gap-1.5">
                        <ActionForm action={studioAction} submit={runningFix.has(card.key) ? "AI running…" : "Improve with AI"} successText={QUEUED} disabled={busy ? "Wait for the current AI run to finish" : false}>
                          <Hidden
                            values={{
                              intent: card.scope === "all" ? "tailor" : "regenerate_section",
                              applicationId: app.id,
                              baseVersionId: r.row.id,
                              provider: preferredProvider,
                              instruction: card.fix,
                              fixKey: card.key,
                              fixTitle: card.title,
                              ...(card.scope !== "all" ? { scope: card.scope } : {}),
                              ...(preferredProvider === "plan" ? { planItem: JSON.stringify(card.planItem) } : {}),
                            }}
                          />
                        </ActionForm>
                        <Button type="button" variant="ghost" size="sm" className="h-7 px-2 text-[11px]" onClick={() => onNavigateSection(card.editorSection)}>
                          <Wrench className="mr-1 size-3" aria-hidden="true" />
                          Edit Section
                        </Button>
                      </div>
                    </li>
                  ))}
                </ul>
              )}
              {luna.result?.gaps.length ? (
                <div className="rounded-md border bg-background/60 p-2.5 text-xs">
                  <p className="font-medium">Not supported by your evidence ({luna.result.gaps.length})</p>
                  <ul className="mt-1 list-disc space-y-0.5 pl-4 text-muted-foreground">
                    {luna.result.gaps.map((g, i) => <li key={i}><span className="text-foreground/90">{g.requirement}</span>{g.note ? ` — ${g.note}` : ""}</li>)}
                  </ul>
                </div>
              ) : null}
              <details className="rounded-md border bg-background/40 p-2 text-xs" open={luna.status !== "ready"}>
                <summary className="cursor-pointer font-medium">Automatic checks ({cards.length}){safeSkills.length ? ` · ${safeSkills.length} one-click skill fix${safeSkills.length === 1 ? "" : "es"}` : ""}</summary>
                <div className="mt-2 space-y-2.5">
          {safeSkills.length >= 2 && !r.content.locks?.skills ? (
            <ActionForm action={studioAction} submit={`Apply ${safeSkills.length} safe fixes`} onSuccess={onVersionCreated}>
              <Hidden values={{ intent: "apply_safe_fix", parentId: r.row.id }} />
              {safeSkills.map((sk) => <input key={sk} type="hidden" name="skill" value={sk} />)}
            </ActionForm>
          ) : null}

          {!cards.length ? (
            <p className="rounded-md border bg-background/60 p-2.5 text-xs text-muted-foreground">
              No open ATS or writing deductions found on v{r.row.version}.
            </p>
          ) : (
            <ul className="space-y-2">
              {cards.map((card) => (
                <li key={card.id} className="rounded-md border bg-background/70 p-2.5 text-xs">
                  <div className="flex flex-wrap items-center justify-between gap-1.5">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <Badge variant={SEV_VARIANT[card.severity]}>{card.severity}</Badge>
                      <span className="font-medium text-foreground">{card.title}</span>
                    </div>
                    <span className="text-[11px] text-muted-foreground">{card.sectionLabel}</span>
                  </div>
                  <p className="mt-1 text-muted-foreground">{card.detail}</p>
                  {card.fixReason ? <p className="mt-1 text-[11px] text-foreground/85">{card.fixReason}</p> : null}
                  <div className="mt-2 flex flex-wrap items-center gap-1.5">
                    {card.safeSkill && !r.content.locks?.skills ? (
                      <ActionForm action={studioAction} submit="Apply Fix" onSuccess={onVersionCreated}>
                        <Hidden values={{ intent: "apply_safe_fix", parentId: r.row.id, skill: card.safeSkill }} />
                      </ActionForm>
                    ) : null}
                    <ActionForm action={studioAction} submit={runningFix.has(card.key) ? "AI running…" : "Improve with AI"} successText={QUEUED} disabled={busy ? "Wait for the current AI run to finish" : false}>
                      <Hidden
                        values={{
                          intent: card.aiScope === "all" ? "tailor" : "regenerate_section",
                          applicationId: app.id,
                          baseVersionId: r.row.id,
                          provider: preferredProvider,
                          instruction: card.aiPrompt,
                          fixKey: card.key,
                          fixTitle: card.title,
                          ...(card.aiScope !== "all" ? { scope: card.aiScope } : {}),
                        }}
                      />
                    </ActionForm>
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      className="h-7 px-2 text-[11px]"
                      onClick={() => onNavigateSection(card.editorSection)}
                    >
                      <Wrench className="mr-1 size-3" aria-hidden="true" />
                      Edit Section
                    </Button>
                  </div>
                </li>
              ))}
            </ul>
          )}
                </div>
              </details>
            </>
          ) : (
            <>
          {safeSkills.length >= 2 && !r.content.locks?.skills ? (
            <ActionForm action={studioAction} submit={`Apply ${safeSkills.length} safe fixes`} onSuccess={onVersionCreated}>
              <Hidden values={{ intent: "apply_safe_fix", parentId: r.row.id }} />
              {safeSkills.map((sk) => <input key={sk} type="hidden" name="skill" value={sk} />)}
            </ActionForm>
          ) : null}

          {!cards.length ? (
            <p className="rounded-md border bg-background/60 p-2.5 text-xs text-muted-foreground">
              No open ATS or writing deductions found on v{r.row.version}.
            </p>
          ) : (
            <ul className="space-y-2">
              {cards.map((card) => (
                <li key={card.id} className="rounded-md border bg-background/70 p-2.5 text-xs">
                  <div className="flex flex-wrap items-center justify-between gap-1.5">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <Badge variant={SEV_VARIANT[card.severity]}>{card.severity}</Badge>
                      <span className="font-medium text-foreground">{card.title}</span>
                    </div>
                    <span className="text-[11px] text-muted-foreground">{card.sectionLabel}</span>
                  </div>
                  <p className="mt-1 text-muted-foreground">{card.detail}</p>
                  {card.fixReason ? <p className="mt-1 text-[11px] text-foreground/85">{card.fixReason}</p> : null}
                  <div className="mt-2 flex flex-wrap items-center gap-1.5">
                    {card.safeSkill && !r.content.locks?.skills ? (
                      <ActionForm action={studioAction} submit="Apply Fix" onSuccess={onVersionCreated}>
                        <Hidden values={{ intent: "apply_safe_fix", parentId: r.row.id, skill: card.safeSkill }} />
                      </ActionForm>
                    ) : null}
                    <ActionForm action={studioAction} submit={runningFix.has(card.key) ? "AI running…" : "Improve with AI"} successText={QUEUED} disabled={busy ? "Wait for the current AI run to finish" : false}>
                      <Hidden
                        values={{
                          intent: card.aiScope === "all" ? "tailor" : "regenerate_section",
                          applicationId: app.id,
                          baseVersionId: r.row.id,
                          provider: preferredProvider,
                          instruction: card.aiPrompt,
                          fixKey: card.key,
                          fixTitle: card.title,
                          ...(card.aiScope !== "all" ? { scope: card.aiScope } : {}),
                        }}
                      />
                    </ActionForm>
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      className="h-7 px-2 text-[11px]"
                      onClick={() => onNavigateSection(card.editorSection)}
                    >
                      <Wrench className="mr-1 size-3" aria-hidden="true" />
                      Edit Section
                    </Button>
                  </div>
                </li>
              ))}
            </ul>
          )}
            </>
          )}
        </div>
      </details>

      <AiProviderCard ws={ws} />

      {/* 3. Custom AI Résumé Assistant */}
      <details open aria-label="AI Résumé Assistant" className="group min-w-0 rounded-lg border bg-card/70 p-3">
        <summary className="flex cursor-pointer list-none items-start justify-between gap-2 rounded-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring [&::-webkit-details-marker]:hidden">
          <span className="min-w-0">
            <h3 className="flex items-center gap-1.5 text-sm font-semibold">
              <Wand2 className="size-4 text-primary" aria-hidden="true" />
              3. Custom AI Assistant
            </h3>
            <span className="block text-[11px] text-muted-foreground">v{r.row.version} · {ws.job.company} — tailor a section or full résumé</span>
          </span>
          <ChevronDown aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-muted-foreground transition-transform group-open:rotate-180 motion-reduce:transition-none" />
        </summary>

        <div className="mt-3 min-w-0 space-y-3">

        {/* Recent AI activity / conversation history */}
        {aiRuns.length ? (
          <div className="space-y-1.5">
            <p className="text-[11px] font-medium text-muted-foreground">Recent AI runs</p>
            <ul className="max-h-36 space-y-1.5 overflow-y-auto">
              {aiRuns.map((run) => <RunRow key={run.id} run={run} />)}
            </ul>
          </div>
        ) : null}

        {/* Quick action chips */}
        <div className="flex flex-wrap gap-1.5" aria-label="Quick AI actions">
          {QUICK_CHIPS.map((chip) => (
            <button
              key={chip.label}
              type="button"
              onClick={() => loadIntoAssistant(chip.prompt, chip.scope)}
              className="rounded-full border bg-background px-2.5 py-1 text-[11px] font-medium text-muted-foreground transition-colors hover:border-primary/50 hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
            >
              {chip.label}
            </button>
          ))}
        </div>

        {/* Prompt + section selector + provider */}
        <ActionForm action={studioAction} submit={assistantRunning ? "AI proposal running…" : aiScope === "all" ? "Generate tailored proposal" : "Improve selected section"} successText={QUEUED} disabled={busy ? "Wait for the current AI run to finish" : false}>
          <Hidden values={{ intent, applicationId: app.id, baseVersionId: r.row.id }} />
          {aiScope !== "all" ? <input type="hidden" name="scope" value={aiScope} /> : null}
          <label className="grid min-w-0 w-full gap-1 text-xs">
            <span className="font-medium">Target section</span>
            <select
              value={aiScope}
              onChange={(e) => setAiScope(e.target.value)}
              aria-label="Target résumé section for AI"
              className="h-8 w-full min-w-0 max-w-full truncate rounded-md border bg-background px-2 text-xs"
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
          <label className="grid min-w-0 w-full gap-1 text-xs">
            <span className="font-medium">Ask AI to improve</span>
            <Textarea
              ref={promptRef}
              name="instruction"
              rows={3}
              maxLength={1500}
              value={prompt}
              onChange={(e) => setPrompt(e.target.value)}
              placeholder="e.g. Improve bullets in my Software Developer Intern experience while emphasizing automation and measurable results."
              className="min-h-0 w-full min-w-0 text-xs"
            />
          </label>
          <ProviderSelect providers={ws.providers} preferred={preferredProvider} />
        </ActionForm>
        </div>
      </details>
    </div>
  );
}
