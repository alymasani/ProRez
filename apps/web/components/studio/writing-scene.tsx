"use client";

/**
 * Shown while a résumé or cover letter is written: a page that writes itself, the step the worker is on, and the time.
 * It sits above the tabs, so it stays in place while the new version loads underneath. Motion is in globals.css (.scene-*).
 */
import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { Check, X } from "lucide-react";
import { ActionForm } from "@/components/action-form";
import { studioAction } from "@/app/jobs/[jobId]/apply/actions";
import { barFill, sceneState, type SceneState } from "@/lib/studio/run-progress";
import { Hidden } from "./bits";
import { useStudioLiveSync } from "./studio-live-sync";

type Doc = "resume" | "letter";
/** [path, kind] of each line on a 60 × 78 page. */
const LINES: Record<Doc, [string, "lead" | "head" | ""][]> = {
  resume: [["M9 11h22", "lead"], ["M9 20h13", "head"], ["M9 27h42", ""], ["M9 34h36", ""], ["M9 44h15", "head"], ["M9 51h42", ""], ["M9 58h39", ""], ["M9 65h28", ""]],
  letter: [["M9 11h16", "lead"], ["M9 22h20", ""], ["M9 32h42", ""], ["M9 39h40", ""], ["M9 46h42", ""], ["M9 53h24", ""], ["M9 65h16", "head"]],
};

function Paper({ doc, phase }: { doc: Doc; phase: SceneState["phase"] }) {
  const state = phase === "queued" || phase === "reading" ? "waiting" : phase === "writing" ? "writing" : phase === "done" ? "done" : phase === "failed" || phase === "cancelled" ? "stopped" : "checking";
  return (
    <svg viewBox="-4 -4 74 90" className="scene-paper h-[104px] w-[86px] shrink-0" data-state={state} aria-hidden="true">
      <path className="scene-leaf" d="M4 0h44l12 12v62a4 4 0 0 1-4 4H4a4 4 0 0 1-4-4V4a4 4 0 0 1 4-4z" />
      {LINES[doc].map(([d, kind], n) => <path key={d} d={d} pathLength={1} className={`scene-line ${kind}`} style={{ "--n": n } as React.CSSProperties} />)}
      {state === "checking" ? <rect className="scene-scan" x="3" y="6" width="54" height="9" rx="2" /> : null}
      {state === "done" ? <g className="scene-stamp"><circle cx="54" cy="70" r="11" /><path d="M49 70.5l3.6 3.6 6.6-7.2" /></g> : null}
    </svg>
  );
}

const seconds = (ms: number) => { const s = Math.max(0, Math.round(ms / 1000)); return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${s % 60}s`; };

function Scene({ doc, state, version, href, onClose }: { doc: Doc; state: SceneState; version: string | null; href: string; onClose: () => void }) {
  const { phase, main, current } = state;
  const what = doc === "letter" ? "cover letter" : main?.kind === "changes" ? "suggested changes" : "résumé";
  const working = phase !== "done" && phase !== "failed" && phase !== "cancelled";
  const [now, setNow] = useState<number | null>(null);
  const ref = useRef<HTMLElement>(null);
  // A run started from further down the page: bring its progress into view.
  const runId = main?.id;
  useEffect(() => {
    if (ref.current && ref.current.getBoundingClientRect().top < 0) ref.current.scrollIntoView({ block: "start", behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
  }, [runId]);
  useEffect(() => {
    if (!working) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [working]);
  useEffect(() => {
    if (phase !== "done") return;
    const t = setTimeout(onClose, 12_000);
    return () => clearTimeout(t);
  }, [phase, onClose]);
  const since = Date.parse(current.progress?.startedAt ?? current.createdAt);
  const elapsed = now === null ? 0 : Math.max(0, now - since);
  const typical = current.progress?.typicalMs ?? null;

  const steps: [SceneState["phase"], string][] = [
    ["reading", "Read your record"], ["writing", "Write"], ["checking", "Check the facts"],
    ...(doc === "resume" ? [["fitting", "Fit the page"] as [SceneState["phase"], string]] : []),
    ...(main?.kind === "changes" ? [] : [["reviewing", "Review it"] as [SceneState["phase"], string]]),
  ];
  const at = phase === "done" ? steps.length : steps.findIndex(([id]) => id === phase);
  const title = phase === "queued" ? `Your ${what} ${main?.kind === "changes" ? "are" : "is"} next in line`
    : phase === "reading" ? "Reading your record and the posting"
    : phase === "writing" ? `Writing your ${what}`
    : phase === "checking" ? "Checking every claim against your record"
    : phase === "fitting" ? "Fitting it to the page"
    : phase === "reviewing" ? `${doc === "letter" ? "Letter" : "Résumé"}${version ? ` v${version}` : ""} is written. Reviewing it now`
    : phase === "done" ? (main?.kind === "changes" ? "Your suggested changes are ready" : `${doc === "letter" ? "Cover letter" : "Résumé"}${version ? ` v${version}` : ""} is ready`)
    : phase === "cancelled" ? `Stopped writing your ${what}` : `Your ${what} could not be written`;
  const detail = phase === "queued" ? (elapsed > 45_000 ? "Nothing has picked this up yet. Check that the worker is running." : "It starts as soon as the worker is free.")
    : phase === "done" ? "Your earlier versions are still in the history."
    : phase === "failed" ? `${current.error ?? "The run stopped."} Your earlier versions are unchanged.`
    : phase === "cancelled" ? "Your earlier versions are unchanged."
    : `${seconds(elapsed)}${typical ? (elapsed > typical * 1.6 ? ". This one is taking longer than usual." : `, usually about ${seconds(typical)}`) : ""}`;

  return (
    <section ref={ref} aria-label={`${doc === "letter" ? "Cover letter" : "Résumé"} progress`} data-phase={phase} className="scene surface-card flex scroll-mt-4 items-stretch overflow-hidden rounded-xl border border-border bg-card">
      <div className="studio-canvas flex w-[124px] shrink-0 items-center justify-center border-r border-border max-sm:hidden"><Paper doc={doc} phase={phase} /></div>
      <div className="min-w-0 flex-1 space-y-3 p-4">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <p role="status" className="text-[15px] font-semibold tracking-[-0.01em] text-foreground">{title}</p>
            <p className="mt-0.5 text-[12.5px] tabular-nums text-muted-foreground">{detail}</p>
          </div>
          {working ? (
            <div className="shrink-0"><ActionForm action={studioAction} submit="Cancel" successText="Stopping."><Hidden values={{ intent: "cancel", runId: current.id }} /></ActionForm></div>
          ) : (
            <div className="flex shrink-0 items-center gap-2">
              {phase === "done" && main?.kind !== "changes" ? <Link href={href} className="text-[13px] font-medium text-primary underline-offset-2 hover:underline">Open it</Link> : null}
              <button type="button" onClick={onClose} aria-label="Close" className="rounded p-1 text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"><X className="size-4" aria-hidden="true" /></button>
            </div>
          )}
        </div>
        {phase === "failed" || phase === "cancelled" ? null : (
          <>
            <div className="scene-bar h-1.5 overflow-hidden rounded-full bg-muted" data-working={working} aria-hidden="true"><div className="scene-fill h-full rounded-full bg-primary" style={{ width: `${Math.round(barFill(state, elapsed) * 100)}%` }} /></div>
            <ol className="flex flex-wrap gap-x-4 gap-y-1 text-[12.5px]">
              {steps.map(([id, label], i) => (
                <li key={id} aria-current={i === at ? "step" : undefined} className={`flex items-center gap-1.5 ${i === at ? "font-medium text-foreground" : "text-muted-foreground"}`}>
                  {i < at ? <Check className="size-3.5 text-primary" aria-label="Done:" /> : <span aria-hidden="true" className={`size-1.5 rounded-full ${i === at ? "scene-dot bg-primary" : "bg-border"}`} />}
                  {label}
                </li>
              ))}
            </ol>
          </>
        )}
      </div>
    </section>
  );
}

export function WritingScenes({ versions, hrefs }: { versions: Record<Doc, string | null>; hrefs: Record<Doc, string> }) {
  const { runs } = useStudioLiveSync();
  const [closed, setClosed] = useState<string[]>([]);
  return (["resume", "letter"] as const).map((doc) => {
    const state = sceneState(runs, doc);
    const key = state ? `${state.current.id}:${state.phase}` : "";
    if (!state || closed.includes(key)) return null;
    return <Scene key={doc} doc={doc} state={state} version={versions[doc]} href={hrefs[doc]} onClose={() => setClosed((c) => [...c, key])} />;
  });
}
