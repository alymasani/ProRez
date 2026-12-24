"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useRef, useState, type ReactNode } from "react";
import { ChevronDown, Eye, Lock, SlidersHorizontal, Sparkles } from "lucide-react";
import { ActionForm } from "@/components/action-form";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Textarea } from "@/components/ui/input";
import { studioAction } from "@/app/jobs/[jobId]/apply/actions";
import { formatDateTime } from "@/lib/format";
import { QUALITY_MODES, type QualityMode } from "@/lib/intelligence/config";
import { provenanceSummary } from "@/lib/profile/provenance";
import type { ResumeEntry } from "@/lib/studio/content";
import type { EditorSectionId } from "@/lib/studio/diff";
import type { ResumeGenerationViewMeta, Workspace } from "@/lib/studio/load";
import { AtsAssistantPanel } from "./ats-assistant-panel";
import { AutoTextarea } from "./auto-textarea";
import { Field, Hidden, IssueList } from "./bits";
import { ExportSection } from "./export-section";
import { useStudioLiveSync } from "./studio-live-sync";
import { ReviewFormatInput, TemplateInput, TemplatePicker, TemplatedPreview, useFormatStatus } from "./template-context";

const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
const SOURCE_LABEL: Record<string, string> = {
  master: "From your master résumé",
  ai_proposal: "AI proposal you reviewed",
  manual: "Your edit",
  restore: "Restored from an earlier version",
};

function Accordion({
  id,
  title,
  hint,
  open,
  onToggle,
  tone,
  children,
}: {
  id: string;
  title: string;
  hint?: ReactNode;
  open: boolean;
  onToggle: () => void;
  tone?: "attention";
  children: ReactNode;
}) {
  return (
    <section
      id={`studio-sec-${id}`}
      className={`border-b border-border/80 py-3 last:border-b-0 ${
        tone === "attention"
          ? "rounded-lg border border-amber-600/35 bg-amber-500/[0.07] px-3"
          : ""
      }`}
    >
      <button
        type="button"
        aria-expanded={open}
        onClick={onToggle}
        className="group flex w-full items-start justify-between gap-2 rounded-sm py-0.5 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring/60"
      >
        <span className="min-w-0">
          <span className="block text-[13.5px] font-semibold leading-5 text-foreground transition-colors group-hover:text-primary">
            {title}
          </span>
          {hint ? <span className="mt-0.5 block text-[11.5px] leading-4 text-muted-foreground">{hint}</span> : null}
        </span>
        <ChevronDown
          aria-hidden="true"
          className={`mt-0.5 size-4 shrink-0 text-muted-foreground transition-transform duration-150 motion-reduce:transition-none ${open ? "rotate-180" : ""}`}
        />
      </button>
      {children ? <div hidden={!open} className="mt-3 space-y-3">{children}</div> : null}
    </section>
  );
}

function UngeneratedResumeWorkspace({ ws, onVersionCreated }: { ws: Workspace; onVersionCreated: () => void }) {
  const [mode, setMode] = useState<QualityMode>(ws.ai.defaultMode);
  const [pageLimit, setPageLimit] = useState<"1" | "2">("1");
  const { trackFromActionResult, liveStatuses } = useStudioLiveSync();
  const formatStatus = useFormatStatus();
  const run = ws.freshGenerateRun;
  const liveStatus = run ? (liveStatuses[run.id] ?? run.status) : null;
  const isRunning = liveStatus === "queued" || liveStatus === "running";
  const codexUnavailable = ws.providers.codex;
  const codexBlocked = mode !== "quick" && !!codexUnavailable;
  const generateDisabled = codexBlocked
    ? codexUnavailable!
    : isRunning
      ? (liveStatus === "queued" ? "A résumé generation is already queued." : "A résumé generation is already running.")
      : formatStatus.saving
        ? "Saving format change…"
        : false;
  const noticeKey = `ungenerated:${ws.app?.id ?? ""}:${run?.id ?? ""}:${liveStatus ?? ""}`;
  const eligibleAccomplishments = ws.evidence.experiences.reduce(
    (sum, ex) => sum + ex.accomplishments.filter((a) => !a.archived && a.verification !== "unverified").length,
    0,
  );
  return (
    <div className="grid gap-6 lg:grid-cols-[minmax(0,1.35fr)_minmax(0,1fr)]" aria-label="Generate job-specific résumé">
      <Card>
        <CardHeader>
          <CardTitle className="flex flex-wrap items-center gap-2">
            Generate a job-specific résumé
            {isRunning ? <Badge variant="info">{liveStatus === "queued" ? "Queued" : "Generating…"}</Badge> : <Badge variant="muted">No résumé yet</Badge>}
          </CardTitle>
          <CardDescription>
            Builds v1 independently from your verified master evidence ({ws.evidence.experiences.length} experience/project record(s), {eligibleAccomplishments} verified accomplishment(s)) and the {ws.job.company} job posting—without starting from a pre-seeded starter draft.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          {run && liveStatus === "failed" && run.errorMessage ? (
            <div role="alert" className="rounded-md border border-rose-500/40 bg-rose-500/10 p-3 text-xs text-rose-800 dark:text-rose-200">
              <p className="font-medium">Previous generation failed</p>
              <p className="mt-1">{run.errorMessage}</p>
            </div>
          ) : null}
          {run && liveStatus === "cancelled" ? (
            <p role="status" className="rounded-md border border-border bg-surface-subtle/60 p-2.5 text-xs text-muted-foreground">
              The previous generation was cancelled before it finished. You can start a new one below.
            </p>
          ) : null}
          <ActionForm
            action={studioAction}
            submit="Generate résumé"
            successText="Queued. Generating your job-specific résumé from master evidence; v1 will load automatically when complete."
            disabled={generateDisabled}
            onSuccess={trackFromActionResult}
            clearNoticeKey={noticeKey}
          >
            <Hidden values={{ intent: "intel_fresh_generate", applicationId: ws.app!.id }} />
            <ReviewFormatInput />
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="Quality mode" hint="Controls which model generates v1 and runs its automatic follow-up review.">
                <select
                  name="mode"
                  value={mode}
                  onChange={(e) => setMode(e.target.value as QualityMode)}
                  className="h-9 w-full rounded-md border border-input bg-card px-2.5 text-xs text-foreground"
                >
                  {QUALITY_MODES.map((m) => (
                    <option key={m} value={m}>{ws.ai.intelModeLabels[m]}</option>
                  ))}
                </select>
              </Field>
              <Field label="Target page limit" hint="Measured against the rendered PDF before saving.">
                <select
                  name="pageLimit"
                  value={pageLimit}
                  onChange={(e) => setPageLimit(e.target.value as "1" | "2")}
                  className="h-9 w-full rounded-md border border-input bg-card px-2.5 text-xs text-foreground"
                >
                  <option value="1">1 page (recommended)</option>
                  <option value="2">2 pages</option>
                </select>
              </Field>
            </div>
            <Field label="Optional tailoring guidance" hint="Focus areas, specific projects to prioritize, or tone constraints (verified evidence only).">
              <Textarea name="instruction" rows={3} maxLength={1500} placeholder="e.g., Highlight data pipelines and distributed systems; omit summary unless it adds value." className="text-xs" />
            </Field>
            <p className="text-[11px] text-muted-foreground">
              Format: {ws.format.describe.application}. Protected fields (employers, titles, dates, education) are locked from your verified master record.
            </p>
          </ActionForm>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Manual drafting (no AI)</CardTitle>
          <CardDescription>
            Prefer to assemble or edit a résumé manually without running an AI model? Start from a deterministic starter draft built from your master résumé.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-3 text-xs text-muted-foreground">
          <p>
            Manual starter drafts are clearly separated from independent AI generation: they are never pre-created automatically and are never used as a hidden input to independent generation.
          </p>
          <ActionForm
            action={studioAction}
            submit="Start manual draft from master résumé"
            successText="Starter draft v1 created from your master résumé."
            onSuccess={onVersionCreated}
          >
            <Hidden values={{ intent: "create_starter_draft", applicationId: ws.app!.id, pageLimit }} />
          </ActionForm>
        </CardContent>
      </Card>
    </div>
  );
}

/** Writes a new version from the owner's whole record; the version on screen is not used and stays in the history. */
function RegenerateForm({ ws, onVersionCreated }: { ws: Workspace; onVersionCreated: () => void }) {
  const { trackFromActionResult, runs } = useStudioLiveSync();
  const formatStatus = useFormatStatus();
  const r = ws.resume!;
  const busy = runs.some((x) => (x.kind === "resume" || x.kind === "changes") && (x.status === "queued" || x.status === "running"));
  const mode = r.intel.defaultMode;
  return (
    <ActionForm
      action={studioAction} submit="Regenerate résumé" primary successText="" clearNoticeKey={`${r.row.id}:${busy}`}
      disabled={mode !== "quick" && ws.providers.codex ? ws.providers.codex : busy ? "A résumé is already being written." : formatStatus.saving ? "Saving format change…" : false}
      onSuccess={(value) => { trackFromActionResult(value); onVersionCreated(); }}
    >
      <Hidden values={{ intent: "intel_fresh_generate", applicationId: ws.app!.id, mode, pageLimit: String(r.content.pageLimit) }} />
      <ReviewFormatInput />
      <details className="text-[12.5px]">
        <summary className="cursor-pointer text-muted-foreground hover:text-foreground">Ask it to focus on something (optional)</summary>
        <input name="instruction" aria-label="What to focus on" maxLength={1500} placeholder="For example: more about cloud work" className="mt-1.5 h-9 w-full rounded-md border border-input bg-background px-2.5 text-[13px] text-foreground placeholder:text-muted-foreground" />
      </details>
    </ActionForm>
  );
}

/**
 * Three-panel Résumé Studio:
 *   LEFT:   Complete résumé editor (contact, summary, experience, projects, education, skills, awards, styles, history, export)
 *   CENTER: Live paginated résumé preview (syncs with edits, zoom controls, saved indicator)
 *   RIGHT:  scores, one list of suggested changes (with the owner's own AI request) and the full report
 *
 * Responsive: on < xl viewports, switches cleanly between Editor | Preview | Scores & changes tabs.
 */
export function ResumeStudio({ ws, base }: { ws: Workspace; base: string }) {
  const router = useRouter();
  const r = ws.resume;
  const [mobilePane, setMobilePane] = useState<"editor" | "preview" | "ats">("preview");
  const [dirtyVersionId, setDirtyVersionId] = useState<string | null>(null);
  const [trackedVersion, setTrackedVersion] = useState<string | null>(r ? `${r.row.id}:${!!r.row.approvedAt}:${r.review.blockingIssues.length}` : null);
  const editorRef = useRef<HTMLDivElement>(null);
  const initialChanged = new Set(r?.recentChanges?.changedSections ?? []);
  const [open, setOpen] = useState<Record<EditorSectionId, boolean>>({
    approve: !!(r && !r.row.approvedAt),
    contact: initialChanged.has("contact"),
    summary: initialChanged.has("summary"),
    experience: true,
    projects: initialChanged.has("projects"),
    education: initialChanged.has("education"),
    skills: initialChanged.has("skills"),
    awards: initialChanged.has("awards"),
    formatting: false,
    history: false,
    export: !!(r && r.row.approvedAt),
  });

  const onVersionCreated = () => {
    if (typeof window !== "undefined" && window.location.search.includes("resume=")) {
      router.replace(base);
    }
  };

  if (!ws.app) return <p className="text-sm text-muted-foreground">No application workspace yet.</p>;
  if (!r) return <UngeneratedResumeWorkspace ws={ws} onVersionCreated={onVersionCreated} />;

  const versionKey = `${r.row.id}:${!!r.row.approvedAt}:${r.review.blockingIssues.length}`;
  if (trackedVersion !== versionKey) {
    setTrackedVersion(versionKey);
    const nextOpen: Partial<Record<EditorSectionId, boolean>> = {};
    for (const sec of r.recentChanges?.changedSections ?? []) nextOpen[sec] = true;
    if (!r.row.approvedAt && r.review.blockingIssues.length > 0 && !open.approve) nextOpen.approve = true;
    else if (r.row.approvedAt && !open.export) nextOpen.export = true;
    if (Object.keys(nextOpen).length) setOpen((prev) => ({ ...prev, ...nextOpen }));
  }

  const unsaved = dirtyVersionId === r.row.id;
  const approved = !!r.row.approvedAt;
  const used = new Set(r.content.entries.map((e) => e.experienceId));
  const exported = ws.exports.some((e) => e.meta.artifactId === r.row.id);
  const current = ws.resumes.find((v) => v.id === r.row.id);
  const fuller = ws.resumes
    .filter((v) => v.id !== r.row.id && current && v.bullets > current.bullets)
    .sort((a, b) => b.bullets - a.bullets)[0];
  const blockingCount = r.review.blockingIssues.length;
  const previousVersion = ws.resumes.length > 1 ? ws.resumes.find((v) => v.id !== r.row.id) : null;
  const addedEntrySet = new Set(r.recentChanges?.addedEntryIds ?? []);
  const addedBulletSet = new Set(r.recentChanges?.addedBulletIds ?? []);
  const updatedBulletSet = new Set(r.recentChanges?.updatedBulletIds ?? []);
  const mergedBulletSet = new Set(r.recentChanges?.mergedBulletIds ?? []);
  const splitBulletSet = new Set(r.recentChanges?.splitBulletIds ?? []);
  const reorderedBulletSet = new Set(r.recentChanges?.reorderedBulletIds ?? []);

  const toggle = (id: EditorSectionId) => setOpen((prev) => ({ ...prev, [id]: !prev[id] }));
  const navigateToSection = (id: EditorSectionId) => {
    setOpen((prev) => ({ ...prev, [id]: true }));
    setMobilePane("editor");
    requestAnimationFrame(() => {
      document.getElementById(`studio-sec-${id}`)?.scrollIntoView({ behavior: "smooth", block: "nearest" });
    });
  };

  const renderEntryFieldsets = (entries: ResumeEntry[]) =>
    entries.map((e, index) => {
      const x = ws.evidence.experiences.find((ex) => ex.id === e.experienceId);
      const unused = x?.accomplishments.filter((a) => !a.archived && !e.bullets.some((b) => b.sourceIds.includes(a.id))) ?? [];
      const entryAdded = addedEntrySet.has(e.experienceId);
      return (
        <fieldset
          key={e.experienceId}
          className={`space-y-2.5 rounded-lg border p-3 ${
            entryAdded
              ? "border-emerald-500/45 bg-emerald-500/[0.04]"
              : "border-border/80 bg-surface-subtle/40"
          }`}
        >
          <input type="hidden" name={`present:${e.experienceId}`} value="1" />
          <legend className="flex flex-wrap items-center gap-1.5 px-1 text-xs font-semibold text-foreground">
            <span>{e.title}</span>
            {e.organization ? <span className="font-normal text-muted-foreground">— {e.organization}</span> : null}
            {entryAdded ? <Badge variant="success">Added</Badge> : null}
            {e.locked ? (
              <Badge variant="secondary">
                <Lock className="size-2.5" aria-hidden="true" /> Locked
              </Badge>
            ) : null}
          </legend>
          <div className="flex flex-wrap items-center gap-3 rounded-md border border-border/60 bg-card px-2.5 py-1.5 text-[11.5px]">
            <label className="flex items-center gap-1.5 font-medium text-foreground">
              <input type="checkbox" name={`inc:${e.experienceId}`} defaultChecked className="accent-primary" /> Include
            </label>
            <label className="flex items-center gap-1.5 text-muted-foreground">
              <input type="checkbox" name={`locke:${e.experienceId}`} defaultChecked={!!e.locked} className="accent-primary" /> Lock entry
            </label>
            <label className="ml-auto flex items-center gap-1.5 text-muted-foreground">
              Order
              <input
                type="number"
                name={`ord:${e.experienceId}`}
                defaultValue={index}
                className="h-6.5 w-12 rounded border border-input bg-background px-1.5 text-center font-mono text-xs tabular-nums"
              />
            </label>
          </div>
          {e.bullets.map((b) => {
            const isAdded = addedBulletSet.has(b.id);
            const isMerged = mergedBulletSet.has(b.id);
            const isSplit = splitBulletSet.has(b.id);
            const isUpdated = updatedBulletSet.has(b.id);
            const isReordered = reorderedBulletSet.has(b.id);
            const changed = isAdded || isUpdated || isReordered;
            const prov = [...new Set(b.sourceIds.map((sid) => provenanceSummary(x?.accomplishments.find((a) => a.id === sid)?.structured)).filter(Boolean))].join(" | ");
            const bulletBadge = isAdded ? "Added" : isMerged ? "Merged" : isSplit ? "Split" : isUpdated ? "Rewritten" : isReordered ? "Reordered" : null;
            return (
              <div
                key={b.id}
                className={`space-y-1.5 ${
                  changed ? "rounded-md border border-emerald-500/40 bg-emerald-500/[0.05] p-2" : ""
                }`}
              >
                <div className="flex items-start gap-2">
                  <input
                    type="checkbox"
                    name={`bi:${e.experienceId}:${b.id}`}
                    defaultChecked
                    aria-label="Keep bullet"
                    className="mt-2 accent-primary"
                  />
                  <AutoTextarea
                    name={`bt:${e.experienceId}:${b.id}`}
                    defaultValue={b.text}
                    aria-label="Bullet text"
                    className="text-xs leading-relaxed"
                  />
                </div>
                <div className="flex flex-wrap items-center justify-between gap-2 pl-5.5">
                  <label className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
                    <input
                      type="checkbox"
                      name={`lockb:${e.experienceId}:${b.id}`}
                      defaultChecked={!!b.locked}
                      className="accent-primary"
                    />{" "}
                    Lock bullet
                  </label>
                  {bulletBadge ? <Badge variant={isAdded ? "success" : "info"}>{bulletBadge}</Badge> : null}
                </div>
                {prov ? <p data-testid="bullet-provenance" className="pl-5.5 text-[10.5px] leading-snug text-muted-foreground">Evidence: {prov}</p> : null}
              </div>
            );
          })}
          {unused.length ? (
            <Field label="Add bullets from master résumé">
              <select
                multiple
                name={`addacc:${e.experienceId}`}
                className="min-h-16 w-full rounded-md border border-input bg-card p-1.5 text-xs"
              >
                {unused.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.verification !== "verified" ? `[${a.verification === "unverified" ? "unverified" : "verify"}] ` : ""}
                    {a.text}
                  </option>
                ))}
              </select>
            </Field>
          ) : null}
          <Field label="Add manual bullets (one per line)">
            <Textarea name={`newb:${e.experienceId}`} rows={1} className="min-h-0 text-xs" placeholder="Optional manual bullet…" />
          </Field>
        </fieldset>
      );
    });

  const experienceEntries = r.content.entries.filter((e) => e.section === "experience");
  const projectEntries = r.content.entries.filter((e) => e.section === "projects");
  const educationEntries = r.content.entries.filter((e) => e.section === "education");
  const unusedExperiences = ws.evidence.experiences.filter((x) => !used.has(x.id));

  const leftEditor = (
    <div
      ref={editorRef}
      className="surface-card space-y-3 rounded-xl border border-border bg-card p-4 xl:max-h-[calc(100vh-8.5rem)] xl:overflow-y-auto"
      aria-label="Résumé editor"
    >
      {/* Version header */}
      <header className="space-y-2 border-b border-border/80 pb-3.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="flex flex-wrap items-center gap-1.5 text-[15px] font-semibold tracking-[-0.015em]">
            <span className="font-mono">Résumé v{r.row.version}</span>
            {approved ? <Badge variant="success">Approved</Badge> : <Badge variant="warning">Draft</Badge>}
            {exported ? <Badge variant="info">Exported</Badge> : null}
            {ws.app.submittedResumeId === r.row.id ? <Badge variant="info">Submitted</Badge> : null}
          </h2>
          {previousVersion ? (
            <ActionForm action={studioAction} submit={`Undo (restore v${previousVersion.version})`} onSuccess={onVersionCreated}>
              <Hidden values={{ intent: "restore", kind: "resume", versionId: previousVersion.id }} />
            </ActionForm>
          ) : null}
        </div>
        <div className="hidden xl:block"><RegenerateForm ws={ws} onVersionCreated={onVersionCreated} /></div>
        <p className="text-xs text-muted-foreground">
          {r.row.baseTemplate === "intel-fresh-v1"
            ? "Generated independently from your master evidence"
            : (SOURCE_LABEL[r.row.source ?? ""] ?? r.row.source)}, {formatDateTime(r.row.createdAt.toISOString())}.{" "}
          {current ? `${count(current.entries, "entry", "entries")}, ${count(current.bullets, "bullet", "bullets")}.` : ""}
        </p>
        {r.generationMeta ? (
          <details className="rounded-md border border-border/70 bg-surface-subtle/40 px-2.5 py-1.5 text-[11px] text-muted-foreground">
            <summary className="cursor-pointer font-medium text-foreground">
              Independent generation provenance · {r.generationMeta.pages.final}/{r.generationMeta.pages.target} page(s)
              {typeof r.generationMeta.pages.fill === "number" ? `, ${Math.round(r.generationMeta.pages.fill * 100)}% used (${r.generationMeta.pages.fillBasis ?? r.generationMeta.pages.basis})` : ""}
            </summary>
            <div className="mt-1.5 space-y-1">
              <p><span className="font-medium text-foreground">Role focus:</span> {r.generationMeta.strategy.roleFocus}</p>
              {r.generationMeta.retention ? (
                <p>
                  <span className="font-medium text-foreground">Evidence retained:</span> {r.generationMeta.retention.counts.included + r.generationMeta.retention.counts.not_planned_included} of {r.generationMeta.retention.counts.inventory} eligible verified accomplishment(s)
                  {r.generationMeta.retention.strongDropped.length ? ` · ${r.generationMeta.retention.strongDropped.length} strong item(s) omitted for space` : ""}.
                </p>
              ) : null}
              {r.generationMeta.inputs ? (
                <p>
                  <span className="font-medium text-foreground">Inputs:</span> {r.generationMeta.model.label} · format {r.generationMeta.inputs.formatKey} · prompt {r.generationMeta.inputs.promptVersion} · no starter draft used.
                </p>
              ) : null}
              {r.generationMeta.gaps.length ? (
                <p><span className="font-medium text-foreground">No supporting evidence found (not proof you lack it):</span> {r.generationMeta.gaps.map((g) => g.requirement).join(", ")}</p>
              ) : null}
              {r.generationMeta.composition ? <CompositionDetails d={r.generationMeta.composition} /> : null}
            </div>
          </details>
        ) : null}
        {fuller ? (
          <p className="text-xs">
            v{fuller.version} has {count(fuller.bullets, "bullet", "bullets")}.{" "}
            <Link className="font-medium text-primary underline underline-offset-2" href={`${base}&resume=${fuller.id}`}>
              Open v{fuller.version}
            </Link>
          </p>
        ) : null}
        {r.stale ? (
          <p className="rounded-md border border-amber-500/30 bg-amber-500/10 px-2.5 py-1.5 text-xs text-amber-800 dark:text-amber-300" role="status">
            Job description changed after this version was created.
          </p>
        ) : null}
      </header>

      {/* Changes added in this version (from AI proposals, Apply Fix, or manual edits) */}
      {r.recentChanges && r.recentChanges.items.length > 0 ? (
        <section
          aria-label="Changes in current version"
          className="space-y-2 rounded-lg border border-emerald-500/35 bg-emerald-500/[0.06] p-3 text-xs"
        >
          <div className="flex flex-wrap items-center justify-between gap-1.5">
            <span className="font-semibold text-foreground">
              {r.row.source === "ai_proposal" ? `AI changes in v${r.row.version}` : `Changes in v${r.row.version}`}
            </span>
            {r.parentVersion ? (
              <Badge variant="success">v{r.parentVersion} → v{r.row.version}</Badge>
            ) : null}
          </div>
          <ul className="space-y-1">
            {r.recentChanges.items.slice(0, 8).map((item, idx) => (
              <li key={`${item.section}-${item.kind}-${idx}`}>
                <button
                  type="button"
                  onClick={() => navigateToSection(item.section)}
                  className="flex w-full items-start gap-2 rounded-md px-2 py-1 text-left transition-colors hover:bg-card/80 focus-visible:outline-2 focus-visible:outline-ring"
                >
                  <Badge variant={item.kind === "removed" ? "warning" : item.kind === "added" ? "success" : "info"} className="mt-0.5 shrink-0">
                    {item.kind === "added"
                      ? "Added"
                      : item.kind === "removed"
                        ? "Removed"
                        : item.kind === "rewritten"
                          ? "Rewritten"
                          : item.kind === "merged"
                            ? "Merged"
                            : item.kind === "split"
                              ? "Split"
                              : item.kind === "reordered"
                                ? "Reordered"
                                : "Updated"}
                  </Badge>
                  <span className="min-w-0">
                    <span className="block font-medium text-foreground">{item.label}</span>
                    <span className="block truncate text-[11px] text-muted-foreground">{item.detail}</span>
                  </span>
                </button>
              </li>
            ))}
          </ul>
          {r.recentChanges.items.length > 8 ? (
            <p className="text-[11px] text-muted-foreground">+{r.recentChanges.items.length - 8} more changes highlighted below.</p>
          ) : null}
        </section>
      ) : null}

      {/* Approve workflow */}
      {!approved ? (
        <Accordion
          id="approve"
          title={blockingCount ? `Confirm & approve (${blockingCount} flagged)` : "Approve this version"}
          hint={blockingCount ? "Fix flagged claims below or confirm each one to approve." : "All claims backed by master records."}
          open={open.approve}
          onToggle={() => toggle("approve")}
          tone={blockingCount ? "attention" : undefined}
        >
          {r.review.atsFailures.length ? (
            <p role="alert" className="text-xs text-destructive">
              Fix before approving: {r.review.atsFailures.map((c) => c.detail).join(" ")}
            </p>
          ) : null}
          {blockingCount > 0 && !r.review.atsFailures.length ? (
            <ActionForm action={studioAction} submit="Confirm all & approve">
              <Hidden values={{ intent: "approve", kind: "resume", versionId: r.row.id }} />
              {r.review.blockingIssues.map((i) => (
                <input key={i.id} type="hidden" name="ack" value={i.id} />
              ))}
            </ActionForm>
          ) : null}
          <ActionForm action={studioAction} submit="Approve this version">
            <Hidden values={{ intent: "approve", kind: "resume", versionId: r.row.id }} />
            <IssueList issues={r.review.issues} acknowledge />
          </ActionForm>
        </Accordion>
      ) : null}

      {/* Unified manual editor form with clean expandable sections */}
      <div
        key={r.row.id}
        onInput={() => setDirtyVersionId(r.row.id)}
        onChange={() => setDirtyVersionId(r.row.id)}
      >
        <p className="mb-1 text-[10.5px] font-semibold tracking-[0.08em] text-muted-foreground uppercase">
          Edit manually
        </p>
        <ActionForm action={studioAction} submit="Save as new version" onSuccess={onVersionCreated}>
          <Hidden values={{ intent: "save_resume", parentId: r.row.id, awardsShown: "1", locksShown: "1" }} />

          <Accordion
            id="contact"
            title="Contact information"
            hint={`${r.content.header.name || "Name"} · ${r.content.header.email || "No email"}`}
            open={open.contact}
            onToggle={() => toggle("contact")}
          >
            <div className="space-y-1 rounded-md border border-border/80 bg-surface-subtle/50 p-3 text-xs">
              <p className="font-semibold text-foreground">{r.content.header.name}</p>
              <p className="text-muted-foreground">
                {[r.content.header.email, r.content.header.phone, r.content.header.location].filter(Boolean).join(" · ") ||
                  "No contact fields set"}
              </p>
              {r.content.header.links.length ? (
                <p className="truncate font-mono text-[11px] text-muted-foreground">
                  {r.content.header.links.map((l) => l.url).join(" · ")}
                </p>
              ) : null}
              <p className="pt-1">
                <Link href="/resumes/master" className="font-medium text-primary underline-offset-2 hover:underline">
                  Edit contact details in Master Résumé →
                </Link>
              </p>
            </div>
          </Accordion>

          <Accordion
            id="summary"
            title={r.recentChanges?.summaryChanged ? "Professional summary (Updated)" : "Professional summary"}
            hint={r.content.summary.text ? `${r.content.summary.text.slice(0, 55)}…` : "Omitted"}
            open={open.summary}
            onToggle={() => toggle("summary")}
          >
            <label className="flex items-center gap-1.5 text-xs text-muted-foreground">
              <input type="checkbox" name="lock:summary" defaultChecked={!!r.content.locks?.summary} className="accent-primary" /> Lock summary during AI edits
            </label>
            <Field label="Summary (leave empty to omit)">
              <AutoTextarea
                name="summary"
                defaultValue={r.content.summary.text}
                className={`text-xs ${r.recentChanges?.summaryChanged ? "border-emerald-500/60 bg-emerald-500/5" : ""}`}
              />
            </Field>
          </Accordion>

          <Accordion
            id="experience"
            title={`Work experience (${experienceEntries.length})`}
            hint="Bullets, inclusion, order, and locks"
            open={open.experience}
            onToggle={() => toggle("experience")}
          >
            {experienceEntries.length ? renderEntryFieldsets(experienceEntries) : <p className="text-xs text-muted-foreground">No work experience entries included.</p>}
          </Accordion>

          <Accordion
            id="projects"
            title={`Projects (${projectEntries.length})`}
            hint="Select and refine relevant engineering projects"
            open={open.projects}
            onToggle={() => toggle("projects")}
          >
            {projectEntries.length ? renderEntryFieldsets(projectEntries) : <p className="text-xs text-muted-foreground">No projects included.</p>}
          </Accordion>

          <Accordion
            id="education"
            title={`Education (${educationEntries.length})`}
            hint="Protected dates, degree, and institution"
            open={open.education}
            onToggle={() => toggle("education")}
          >
            {educationEntries.length ? renderEntryFieldsets(educationEntries) : <p className="text-xs text-muted-foreground">No education entries included.</p>}
          </Accordion>

          <Accordion
            id="skills"
            title={`Technical skills (${r.content.skills.reduce((n, g) => n + g.items.length, 0)})${r.recentChanges?.skillsChanged ? " (Updated)" : ""}`}
            hint={r.recentChanges?.addedSkills.length ? `Added: ${r.recentChanges.addedSkills.join(", ")}` : "Grouped as Group: item, item"}
            open={open.skills}
            onToggle={() => toggle("skills")}
          >
            {r.recentChanges?.addedSkills.length ? (
              <div className="flex flex-wrap items-center gap-1.5 rounded-md border border-emerald-500/35 bg-emerald-500/[0.06] px-2.5 py-1.5 text-[11px]">
                <Badge variant="success">Added</Badge>
                <span className="text-foreground">{r.recentChanges.addedSkills.join(", ")}</span>
              </div>
            ) : null}
            <label className="flex items-center gap-1.5 text-xs text-muted-foreground">
              <input type="checkbox" name="lock:skills" defaultChecked={!!r.content.locks?.skills} className="accent-primary" /> Lock skills during AI edits
            </label>
            <Field label="Technical skills" hint="One group per line, as Group: item, item">
              <AutoTextarea
                name="skills"
                className={`text-xs ${r.recentChanges?.skillsChanged ? "border-emerald-500/60 bg-emerald-500/5" : ""}`}
                defaultValue={r.content.skills.map((g) => `${g.group}: ${g.items.join(", ")}`).join("\n")}
              />
            </Field>
          </Accordion>

          <Accordion
            id="awards"
            title={`Certifications & awards (${r.content.awards.length})`}
            hint={unusedExperiences.length ? `${unusedExperiences.length} extra master item(s) available` : "From master résumé"}
            open={open.awards}
            onToggle={() => toggle("awards")}
          >
            {ws.evidence.awards.length ? (
              <Field label="Awards">
                <div className="grid gap-1.5 text-xs">
                  {ws.evidence.awards.map((a) => (
                    <label key={a.text} className="flex items-start gap-2">
                      <input type="checkbox" name="award" value={a.text} defaultChecked={r.content.awards.includes(a.text)} className="mt-0.5 accent-primary" />
                      <span>
                        {a.text} {a.verification !== "verified" ? <Badge variant="warning">verify</Badge> : null}
                      </span>
                    </label>
                  ))}
                </div>
              </Field>
            ) : <p className="text-xs text-muted-foreground">No awards in master résumé.</p>}

            {unusedExperiences.length ? (
              <Field label="Add entries from your master résumé">
                <div className="grid gap-1.5 text-xs">
                  {unusedExperiences.map((x) => (
                    <label key={x.id} className="flex items-start gap-2">
                      <input type="checkbox" name="addexp" value={x.id} className="mt-0.5 accent-primary" />
                      <span>
                        {x.role || x.title}
                        {x.organization ? `, ${x.organization}` : ""}{" "}
                        <span className="text-muted-foreground">({x.kind}{x.source === "project_builder" ? ", AI-assisted, unverified" : ""})</span>
                      </span>
                    </label>
                  ))}
                </div>
              </Field>
            ) : null}
          </Accordion>

          <Accordion
            id="formatting"
            title="Page limit & section order lock"
            hint={`${r.content.pageLimit} page(s) · ${r.content.locks?.order ? "Order locked" : "Order unlocked"}`}
            open={open.formatting}
            onToggle={() => toggle("formatting")}
          >
            <Field label="Page limit">
              <select name="pageLimit" defaultValue={String(r.content.pageLimit)} className="h-8.5 w-44 rounded-md border border-input bg-card px-2.5 text-xs">
                <option value="1">1 page (recommended)</option>
                <option value="2">2 pages</option>
              </select>
            </Field>
            <label className="flex items-center gap-1.5 text-xs text-muted-foreground">
              <input type="checkbox" name="lock:order" defaultChecked={!!r.content.locks?.order} className="accent-primary" /> Lock section &amp; entry order during AI edits
            </label>
          </Accordion>
        </ActionForm>
      </div>

      {/* Revision History */}
      <Accordion
        id="history"
        title={`Revision history (${ws.resumes.length})`}
        hint="Immutable snapshots; restore any version"
        open={open.history}
        onToggle={() => toggle("history")}
      >
        <ol className="space-y-1.5 text-xs">
          {ws.resumes.map((v) => (
            <li
              key={v.id}
              className={`flex flex-wrap items-center justify-between gap-2 rounded-md border px-2.5 py-2 ${
                v.id === r.row.id ? "border-primary/40 bg-accent/40" : "border-border/80 bg-surface-subtle/40"
              }`}
            >
              <span className="flex flex-wrap items-center gap-1.5">
                <Link
                  className={`font-mono underline-offset-2 hover:underline ${v.id === r.row.id ? "font-semibold text-primary" : "text-foreground"}`}
                  href={`${base}&resume=${v.id}`}
                >
                  v{v.version}
                </Link>
                <span className="text-muted-foreground">{count(v.entries, "entry", "entries")}, {count(v.bullets, "bullet", "bullets")}</span>
                {v.approvedAt ? <Badge variant="success">Approved</Badge> : null}
                {ws.app?.submittedResumeId === v.id ? <Badge variant="info">Submitted</Badge> : null}
              </span>
              {v.id !== ws.resumes[0]?.id ? (
                <ActionForm action={studioAction} submit="Restore as new version" onSuccess={onVersionCreated}>
                  <Hidden values={{ intent: "restore", kind: "resume", versionId: v.id }} />
                </ActionForm>
              ) : null}
            </li>
          ))}
        </ol>
      </Accordion>

      {/* Export PDF & DOCX */}
      <ExportSection ws={ws} kind="resume" />
    </div>
  );

  const centerPreview = (
    <div className="min-w-0 xl:sticky xl:top-4" aria-label="Live résumé preview">
      <TemplatedPreview
        previews={r.previews}
        title="Résumé preview"
        pageLimit={r.content.pageLimit}
        unsaved={unsaved}
        overflowAction={(
          <ActionForm action={studioAction} submit={`Fit to ${r.content.pageLimit} page${r.content.pageLimit === 1 ? "" : "s"} (drops least-relevant bullets, saves a new version)`} onSuccess={onVersionCreated}>
            <Hidden values={{ intent: "fit_page", parentId: r.row.id }} />
            <TemplateInput />
          </ActionForm>
        )}
      />
    </div>
  );

  const rightAssistant = (
    <div
      className="surface-card min-w-0 rounded-xl border border-border bg-card p-4 xl:max-h-[calc(100vh-8.5rem)] xl:overflow-y-auto"
      aria-label="Scores and suggestions"
    >
      <AtsAssistantPanel ws={ws} onNavigateSection={navigateToSection} onVersionCreated={onVersionCreated} />
    </div>
  );

  const pendingProposal = ws.proposal && !ws.proposal.stale && ws.proposal.proposal.changes.length > 0 ? ws.proposal : null;
  const reviewProposal = () => {
    setMobilePane("ats");
    // Wait for the pane to be shown before scrolling to it.
    requestAnimationFrame(() => document.getElementById("ai-proposal")?.scrollIntoView({ behavior: "smooth", block: "start" }));
  };

  return (
    <div className="space-y-4">
      {pendingProposal ? (
        <div
          role="status"
          className="surface-card flex flex-wrap items-center justify-between gap-3 rounded-lg border border-primary/40 bg-accent/60 px-4 py-2.5 text-[13.5px]"
        >
          <span className="flex flex-wrap items-center gap-1.5">
            <Sparkles className="size-4 text-primary" aria-hidden="true" />
            <span className="font-semibold text-foreground">
              AI proposal ready: {pendingProposal.proposal.changes.length} change{pendingProposal.proposal.changes.length === 1 ? "" : "s"}.
            </span>
            <span className="text-muted-foreground">
              Your résumé is unchanged until you review them and click “Apply accepted changes to résumé”.
            </span>
          </span>
          <Button type="button" size="sm" onClick={reviewProposal}>Review changes</Button>
        </div>
      ) : null}

      <TemplatePicker thumbnails={r.previews} columns={5} />

      {/* On wide screens the button is in the version header, next to Undo. */}
      <div className="xl:hidden"><RegenerateForm ws={ws} onVersionCreated={onVersionCreated} /></div>

      {/* Responsive panel switcher for screens narrower than xl */}
      <div
        className="flex items-center gap-1 rounded-lg border border-border bg-surface-subtle p-1 xl:hidden"
        role="tablist"
        aria-label="Studio panels"
      >
        {([
          ["editor", "Editor", SlidersHorizontal],
          ["preview", "Preview", Eye],
          ["ats", "Scores & changes", Sparkles],
        ] as const).map(([id, label, Icon]) => (
          <button
            key={id}
            type="button"
            role="tab"
            aria-selected={mobilePane === id}
            onClick={() => setMobilePane(id)}
            className={`flex flex-1 items-center justify-center gap-1.5 rounded-md px-2.5 py-1.5 text-xs font-medium transition-colors ${
              mobilePane === id
                ? "bg-card text-foreground shadow-xs"
                : "text-muted-foreground hover:text-foreground"
            }`}
          >
            <Icon className="size-3.5" aria-hidden="true" />
            {label}
          </button>
        ))}
      </div>

      {/* 3-panel desktop layout: LEFT Editor, CENTER Preview, RIGHT scores and suggested changes */}
      <div className="grid min-w-0 items-start gap-4 xl:grid-cols-[320px_minmax(0,1fr)_384px] 2xl:grid-cols-[348px_minmax(0,1fr)_420px]">
        <div className={`${mobilePane === "editor" ? "block" : "hidden"} min-w-0 xl:block`}>{leftEditor}</div>
        <div className={`${mobilePane === "preview" ? "block" : "hidden"} min-w-0 xl:block`}>{centerPreview}</div>
        <div className={`${mobilePane === "ats" ? "block" : "hidden"} min-w-0 xl:block`}>{rightAssistant}</div>
      </div>
    </div>
  );
}

function CompositionDetails({ d }: { d: NonNullable<NonNullable<ResumeGenerationViewMeta["composition"]>> }) {
  const sat = d.objective.perRequirement.filter((x) => x.status === "satisfied").length;
  const part = d.objective.perRequirement.filter((x) => x.status === "partial").length;
  const gap = d.objective.perRequirement.filter((x) => x.status === "gap").length;
  const o = d.layout.outcome;
  return (
    <div className="space-y-1 border-t border-border/60 pt-1.5">
      <p><span className="font-medium text-foreground">Composition ({d.version}):</span> {d.status.explanation}{d.status.flags.length ? ` [${d.status.flags.join(", ").replace(/_/g, " ")}]` : ""}</p>
      <p><span className="font-medium text-foreground">Selected:</span> {d.selected.entries.map((e) => `${e.title} (${e.bullets})`).join(", ")} · from a bank of {d.bank.candidates} validated candidate(s) ({d.bank.source === "ai" ? "writer" : "verified master sentences"}{d.bank.cached ? ", cached" : ""}; {d.bank.rejected} rejected by validation).</p>
      <p><span className="font-medium text-foreground">Requirements ({d.matrix.source}):</span> {sat} demonstrated · {part} partial · {gap} not shown{d.retrieval.gaps.length ? ` · ${d.retrieval.gaps.length} essential with no eligible evidence (not proof you lack it)` : ""}.</p>
      <p><span className="font-medium text-foreground">Internal composition utility</span> (not an ATS, hiring or overall score): F {d.objective.F} = coverage {d.objective.C} · quality {d.objective.A} · corroboration {d.objective.B} − penalties {d.objective.P}.</p>
      {o ? <p><span className="font-medium text-foreground">Layout:</span> {Math.round(o.utilization * 100)}% of usable height ({o.basis === "dom" ? "measured in Chromium" : "estimated"}), {o.attempts.length} local attempt(s), {o.measurements} measurement(s), font {d.layout.font}.</p> : null}
      {d.omitted.length ? <p><span className="font-medium text-foreground">Left out (first {Math.min(4, d.omitted.length)}):</span> {d.omitted.slice(0, 4).map((x) => `“${x.text.slice(0, 60)}…” — ${x.reason}`).join("; ")}</p> : null}
      {d.bank.questions.length ? <p><span className="font-medium text-foreground">Would strengthen with more detail:</span> {d.bank.questions.slice(0, 2).map((q) => q.question).join(" ")}</p> : null}
    </div>
  );
}
