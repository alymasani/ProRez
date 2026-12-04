"use client";

import { ChevronDown } from "lucide-react";
import type { AtsAnalysis } from "@/lib/ats/analyze";
import type { CandidateFitReport } from "@/lib/ats/fit";
import type { WritingQualityReport } from "@/lib/ats/quality";

function tone(score: number | null) {
  if (score === null) return { stroke: "stroke-muted-foreground/35", bar: "bg-muted-foreground/35", text: "text-muted-foreground" };
  if (score >= 80) return { stroke: "stroke-emerald-500", bar: "bg-emerald-500", text: "text-emerald-700 dark:text-emerald-400" };
  if (score >= 60) return { stroke: "stroke-amber-500", bar: "bg-amber-500", text: "text-amber-700 dark:text-amber-400" };
  return { stroke: "stroke-rose-500", bar: "bg-rose-500", text: "text-rose-700 dark:text-rose-400" };
}

function Meter({
  label,
  valueText,
  pct,
  detail,
}: {
  label: string;
  valueText: string;
  pct: number | null;
  detail: string;
}) {
  const c = tone(pct);
  const clamped = pct === null ? 0 : Math.max(0, Math.min(100, pct));
  return (
    <details className="group rounded-md border border-border/80 bg-surface-subtle/50 px-3 py-2 transition-colors hover:border-foreground/20">
      <summary className="cursor-pointer list-none [&::-webkit-details-marker]:hidden">
        <div className="flex items-center justify-between gap-2 text-xs">
          <span className="flex items-center gap-1 font-medium text-foreground">
            {label}
            <ChevronDown className="size-3 text-muted-foreground/70 transition-transform group-open:rotate-180 motion-reduce:transition-none" aria-hidden="true" />
          </span>
          <span className={`font-mono text-[11.5px] font-semibold tabular-nums ${c.text}`}>{valueText}</span>
        </div>
        <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-muted">
          <div
            className={`h-full rounded-full transition-[width] duration-500 ease-out motion-reduce:transition-none ${c.bar}`}
            style={{ width: `${clamped}%` }}
          />
        </div>
      </summary>
      <p className="mt-2 border-t border-border/60 pt-1.5 text-[11px] leading-relaxed text-muted-foreground">
        {detail}
      </p>
    </details>
  );
}

/**
 * Accessible SVG donut chart for ProRez ATS Alignment plus the 4 supporting
 * diagnostic meters underneath (Readability, Writing Quality, Candidate Fit,
 * Keyword Matching). Zero external chart dependencies.
 */
export function AtsDonut({
  ats,
  quality,
  fit,
}: {
  ats: AtsAnalysis;
  quality: WritingQualityReport;
  fit: CandidateFitReport;
}) {
  const score = ats.index;
  const r = 45;
  const c = 2 * Math.PI * r;
  const clamped = score === null ? 0 : Math.max(0, Math.min(100, score));
  const offset = c * (1 - clamped / 100);
  const colors = tone(score);

  const kwTotal = ats.keywords.matched.length + ats.keywords.missing.length;
  const kwPct = ats.metrics.keywords.score;

  return (
    <div className="space-y-3">
      <div className="flex items-center gap-3.5 rounded-lg border border-border/80 bg-surface-subtle/50 p-3">
        <div
          role="img"
          aria-label={
            score === null
              ? "ProRez ATS Alignment: not yet scored"
              : `ProRez ATS Alignment: ${score} percent`
          }
          className="relative flex size-[104px] shrink-0 items-center justify-center"
        >
          <svg viewBox="0 0 112 112" className="h-full w-full -rotate-90" aria-hidden="true">
            <circle
              cx="56"
              cy="56"
              r={r}
              fill="none"
              strokeWidth="8.5"
              className="stroke-muted"
            />
            <circle
              cx="56"
              cy="56"
              r={r}
              fill="none"
              strokeWidth="8.5"
              strokeLinecap="round"
              strokeDasharray={c}
              strokeDashoffset={offset}
              className={`transition-[stroke-dashoffset] duration-500 ease-out motion-reduce:transition-none ${colors.stroke}`}
            />
          </svg>
          <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center text-center">
            <span className={`font-mono text-[22px] font-bold tracking-tight tabular-nums leading-none ${colors.text}`}>
              {score !== null ? `${score}%` : "—"}
            </span>
            <span className="mt-1 text-[9.5px] font-semibold tracking-[0.08em] text-muted-foreground uppercase">
              ATS Align
            </span>
          </div>
        </div>

        <div className="min-w-0 space-y-1.5">
          <h3 className="text-[13.5px] font-semibold tracking-[-0.01em] leading-tight text-foreground">
            ProRez ATS Alignment
          </h3>
          <p className="text-[11px] leading-snug text-muted-foreground">
            Internal estimate from readability, required/preferred coverage, keywords, and evidence depth. Not an employer ATS score.
          </p>
          <div className="flex flex-wrap items-center gap-1.5 pt-0.5 font-mono text-[11px] tabular-nums">
            <span className="rounded-sm bg-emerald-500/10 px-1.5 py-0.5 font-medium text-emerald-800 dark:text-emerald-300">
              {ats.counts.met} met
            </span>
            <span className="rounded-sm bg-amber-500/10 px-1.5 py-0.5 font-medium text-amber-800 dark:text-amber-300">
              {ats.counts.partial} partial
            </span>
            <span className="rounded-sm bg-rose-500/10 px-1.5 py-0.5 font-medium text-rose-800 dark:text-rose-300">
              {ats.counts.missing} missing
            </span>
          </div>
        </div>
      </div>

      <div className="grid gap-2 sm:grid-cols-2 xl:grid-cols-1 2xl:grid-cols-2">
        <Meter
          label="ATS Readability"
          valueText={ats.metrics.parsing.score !== null ? `${ats.metrics.parsing.score}%` : "—"}
          pct={ats.metrics.parsing.score}
          detail={ats.metrics.parsing.detail}
        />
        <Meter
          label="Writing Quality"
          valueText={`${quality.score}%`}
          pct={quality.score}
          detail={
            quality.deductions.length
              ? quality.deductions.map((d) => d.detail).slice(0, 2).join(" ")
              : "Strong action verbs, concrete specificity, and clean conciseness."
          }
        />
        <Meter
          label="Candidate Fit"
          valueText={fit.score !== null ? `${fit.score}%` : "—"}
          pct={fit.score}
          detail={`Independent of résumé wording: ${fit.counts.verified_match} verified match(es), ${fit.counts.transferable} transferable, ${fit.counts.missing} missing in master records.`}
        />
        <Meter
          label="Keyword Matching"
          valueText={kwTotal ? `${ats.keywords.matched.length}/${kwTotal}${kwPct !== null ? ` (${kwPct}%)` : ""}` : "—"}
          pct={kwPct}
          detail={
            kwTotal
              ? `Matched: ${ats.keywords.matched.slice(0, 6).join(", ") || "none"}. Missing: ${ats.keywords.missing.slice(0, 6).join(", ") || "none"}.`
              : ats.metrics.keywords.detail
          }
        />
      </div>
    </div>
  );
}
