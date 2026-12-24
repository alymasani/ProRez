"use client";

/**
 * The one list of changes for this résumé: each row says what would change; opening it marks up the line and says why the
 * new version is better. Presentation only: which suggestions exist is decided in lib/intelligence/suggestions.ts.
 */
import { ChevronRight } from "lucide-react";
import { useMemo, useState, type ReactNode } from "react";
import { ActionForm } from "@/components/action-form";
import { studioAction } from "@/app/jobs/[jobId]/apply/actions";
import type { ResumeIntelResult } from "@/lib/intelligence/pipeline";
import { applyRecommendations } from "@/lib/intelligence/operations";
import type { Recommendation } from "@/lib/intelligence/review";
import type { ResumeContent } from "@/lib/studio/content";
import { wordDiff } from "@/lib/studio/word-diff";
import { Hidden } from "./bits";
import { appliedMessage } from "./version-comparison";

const REMOVED = "text-muted-foreground line-through decoration-rose-500/70 decoration-[1.5px]";
const ADDED = "rounded-[3px] bg-emerald-500/15 px-0.5 text-foreground";

/** The changed lines, marked up. One edited line is compared word by word; anything else shows what goes and what comes in. */
export function Markup({ before, after }: { before: readonly string[]; after: readonly string[] }) {
  const gone = before.filter((b) => !after.includes(b)), come = after.filter((a) => !before.includes(a));
  const parts = gone.length === 1 && come.length === 1 ? wordDiff(gone[0], come[0]) : null;
  if (!gone.length && !come.length) return <ol className="list-decimal space-y-0.5 pl-4">{after.map((a) => <li key={a}>{a}</li>)}</ol>;
  if (parts) return <p className="leading-relaxed">{parts.map((p, i) => <span key={i}>{p.kind === "same" ? p.text : p.kind === "removed" ? <del className={REMOVED}>{p.text}</del> : <ins className={`${ADDED} no-underline`}>{p.text}</ins>}{" "}</span>)}</p>;
  return (
    <div className="space-y-1.5 leading-relaxed">
      {gone.map((b) => <p key={b}><del className={REMOVED}>{b}</del></p>)}
      {come.map((a) => <p key={a}><ins className={`${ADDED} box-decoration-clone no-underline`}>{a}</ins></p>)}
    </div>
  );
}

/** Which score a change is aimed at, in words. */
const aim = (r: Recommendation) => (r.engines.includes("ats") && r.engines.includes("hiring") ? "Helps both scores" : r.engines.includes("ats") ? "Helps the ATS score" : r.engines.includes("length") ? "Fixes the page length" : "Helps the hiring manager score");

export function SuggestionRow({ title, place, note, select, children }: { title: string; place?: string; note?: string; select?: ReactNode; children: ReactNode }) {
  return (
    <li className="flex items-start gap-2.5 py-2.5">
      <span className="mt-0.5 flex w-4 shrink-0 justify-center">{select}</span>
      <details className="group/s min-w-0 flex-1">
        <summary className="flex cursor-pointer list-none items-start justify-between gap-2 rounded-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring [&::-webkit-details-marker]:hidden">
          <span className="min-w-0">
            <span className="block text-[13px] font-medium leading-snug text-foreground">{title}</span>
            {place || note ? <span className="mt-0.5 block text-[11.5px] text-muted-foreground">{[place, note].filter(Boolean).join(". ")}</span> : null}
          </span>
          <ChevronRight className="mt-0.5 size-4 shrink-0 text-muted-foreground transition-transform duration-150 group-open/s:rotate-90 motion-reduce:transition-none" aria-hidden="true" />
        </summary>
        <div className="mt-2.5 space-y-2.5 text-[12.5px]">{children}</div>
      </details>
    </li>
  );
}

export function Why({ children }: { children: ReactNode }) {
  return <div><p className="font-medium text-foreground">Why it is better</p><p className="mt-0.5 leading-relaxed text-muted-foreground">{children}</p></div>;
}

export function SuggestionList({ recs, content, impacts, checkId, version, onApplied }: {
  recs: readonly Recommendation[]; content: ResumeContent; impacts: ResumeIntelResult["impacts"]; checkId: string | null; version: string; onApplied: (value: unknown) => void;
}) {
  const [selected, setSelected] = useState<string[]>([]);
  const preview = useMemo(() => {
    let n = 0;
    return selected.length ? applyRecommendations(content, recs, selected, { idFactory: () => `preview-${n++}` }) : null;
  }, [content, recs, selected]);
  const warnings = selected.flatMap((id) => impacts?.[id]?.regressions.filter((r) => r.severity === "material").map((r) => r.message) ?? []);
  const title = (id: string) => recs.find((r) => r.id === id)?.title ?? id;
  const n = selected.length;
  return (
    <>
      <ul className="divide-y divide-border/70">
        {recs.map((r) => (
          <SuggestionRow
            key={r.id} title={r.title} place={r.section} note={aim(r)}
            select={r.autoApplicable ? <input type="checkbox" className="size-4 accent-primary" aria-label={`Select: ${r.title}`} checked={selected.includes(r.id)} onChange={(e) => setSelected((s) => (e.target.checked ? [...s, r.id] : s.filter((x) => x !== r.id)))} /> : null}
          >
            {r.preview.map((p, i) => <div key={i} className="border-l-2 border-primary/40 pl-3"><Markup before={p.before} after={p.after} /></div>)}
            {r.action && !r.operations.length ? <p>{r.action}</p> : null}
            <Why>{r.why?.trim() || r.explanation}</Why>
            {r.tradeoffs ? <p className="text-muted-foreground"><span className="font-medium text-foreground">Trade-off:</span> {r.tradeoffs}</p> : null}
            {r.dependsOn.length ? <p className="text-muted-foreground">Works best together with “{r.dependsOn.map(title).join("”, “")}”.</p> : null}
            {r.conflictsWith.length ? <p className="text-muted-foreground">Pick this or “{r.conflictsWith.map(title).join("”, “")}”; they change the same lines.</p> : null}
            {impacts?.[r.id]?.regressions.filter((x) => x.severity === "material").map((x) => <p key={x.id} className="text-amber-800 dark:text-amber-300">{x.message}</p>)}
            {r.evidence.length ? <details className="text-[11.5px] text-muted-foreground"><summary className="cursor-pointer">From your record</summary><ul className="mt-1 list-disc space-y-0.5 pl-4">{r.evidence.map((e) => <li key={e.id}>{e.text}</li>)}</ul></details> : null}
          </SuggestionRow>
        ))}
      </ul>
      {preview ? (
        <div className="sticky bottom-0 -mx-1 rounded-lg border border-primary/40 bg-accent p-3 text-xs">
          {preview.ok ? null : <p role="alert" className="mb-2 text-rose-800 dark:text-rose-300">{preview.errors.join(" ")}</p>}
          <ActionForm action={studioAction} submit={`Apply ${n} change${n === 1 ? "" : "s"}`} successText={(v) => appliedMessage(v)} disabled={preview.ok ? false : "Two selected changes edit the same lines. Clear one of them."} onSuccess={(v) => { setSelected([]); onApplied(v); }}>
            <Hidden values={{ intent: "intel_apply", checkId }} />
            {selected.map((id) => <input key={id} type="hidden" name="rec" value={id} />)}
            <p className="text-muted-foreground">Saves a new version and reviews it once. v{version} stays in your history.</p>
            {warnings.length || n > 1 ? (
              <label className="flex items-start gap-2"><input type="checkbox" name="acceptRegressions" value="1" className="mt-0.5 accent-primary" /><span>Apply even if a score or a result drops{warnings.length ? <span className="block text-muted-foreground">{warnings.join(" ")}</span> : null}</span></label>
            ) : null}
          </ActionForm>
        </div>
      ) : null}
    </>
  );
}
