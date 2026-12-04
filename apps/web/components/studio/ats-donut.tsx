"use client";

import type { AtsAnalysis } from "@/lib/ats/analyze";
import type { CandidateFitReport } from "@/lib/ats/fit";
import type { WritingQualityReport } from "@/lib/ats/quality";

function tone(score: number | null) {
  if (score === null) return { stroke: "stroke-muted-foreground/40", bar: "bg-muted-foreground/40", text: "text-muted-foreground" };
  if (score >= 80) return { stroke: "stroke-emerald-500", bar: "bg-emerald-500", text: "text-emerald-600 dark:text-emerald-400" };
  if (score >= 60) return { stroke: "stroke-amber-500", bar: "bg-amber-500", text: "text-amber-600 dark:text-amber-400" };
  return { stroke: "stroke-rose-500", bar: "bg-rose-500", text: "text-rose-600 dark:text-rose-400" };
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
    <details className="group rounded-md border bg-card/50 px-2.5 py-2">
      <summary className="cursor-pointer list-none [&::-webkit-details-marker]:hidden">
        <div className="flex items-center justify-between gap-2 text-xs">
          <span className="font-medium text-foreground">{label}</span>
          <span className={`tabular-nums font-semibold ${c.text}`}>{valueText}</span>
        </div>
        <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-muted">
          <div
            className={`h-full rounded-full transition-all duration-500 motion-reduce:transition-none ${c.bar}`}
            style={{ width: `${clamped}%` }}
          />
        </div>
      </summary>
      <p className="mt-1.5 text-[11px] leading-relaxed text-muted-foreground">{detail}</p>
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
  const r = 46;
  const c = 2 * Math.PI * r;
  const clamped = score === null ? 0 : Math.max(0, Math.min(100, score));
  const offset = c * (1 - clamped / 100);
  const colors = tone(score);

  const kwTotal = ats.keywords.matched.length + ats.keywords.missing.length;
  const kwPct = ats.metrics.keywords.score;

  return (
    <div className="space-y-3">
      <div className="flex items-center gap-4 rounded-lg border bg-card/70 p-3">
        <div
          role="img"
          aria-label={
            score === null
              ? "ProRez ATS Alignment: not yet scored"
              : `ProRez ATS Alignment: ${score} percent`
          }
          className="relative flex h-28 w-28 shrink-0 items-center justify-center"
        >
          <svg viewBox="0 0 112 112" className="h-full w-full -rotate-90" aria-hidden="true">
            <circle
              cx="56"
              cy="56"
              r={r}
              fill="none"
              strokeWidth="10"
              className="stroke-muted"
            />
            <circle
              cx="56"
              cy="56"
              r={r}
              fill="none"
              strokeWidth="10"
              strokeLinecap="round"
              strokeDasharray={c}
              strokeDashoffset={offset}
              className={`transition-[stroke-dashoffset] duration-500 ease-out motion-reduce:transition-none ${colors.stroke}`}
            />
          </svg>
          <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center text-center">
            <span className={`text-2xl font-bold tabular-nums leading-none ${colors.text}`}>
              {score !== null ? `${score}%` : "—"}
            </span>
            <span className="mt-1 text-[10px] font-medium uppercase tracking-wide text-muted-foreground">
              ATS Align
            </span>
          </div>
        </div>

        <div className="min-w-0 space-y-1">
          <h3 className="text-sm font-semibold leading-tight text-foreground">ProRez ATS Alignment</h3>
          <p className="text-[11px] leading-snug text-muted-foreground">
            Internal estimate from readability, required/preferred coverage, keywords, and evidence depth. Not an employer ATS score.
          </p>
          <p className="text-[11px] text-muted-foreground">
            <span className="font-medium text-foreground">{ats.counts.met}</span> met ·{" "}
            <span className="font-medium text-foreground">{ats.counts.partial}</span> partial ·{" "}
            <span className="font-medium text-foreground">{ats.counts.missing}</span> missing
          </p>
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
