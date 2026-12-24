"use client";

/**
 * Version comparison (M12B), functional presentation only. All numbers and
 * verdicts come from lib/intelligence/compare.ts; nothing is claimed while the
 * current version's review is pending.
 */
import { Badge } from "@/components/ui/badge";
import type { FollowUpOutcome } from "@/lib/studio/service";
import type { Verdict, VersionComparison } from "@/lib/intelligence/compare";

const VERDICT: Record<Verdict, { label: string; variant: "success" | "danger" | "outline" | "warning" }> = {
  improved: { label: "improved", variant: "success" },
  regressed: { label: "regressed", variant: "danger" },
  unchanged: { label: "unchanged", variant: "outline" },
  within_noise: { label: "within review noise", variant: "outline" },
  not_comparable: { label: "not directly comparable", variant: "warning" },
  pending: { label: "pending", variant: "outline" },
};

const signed = (n: number | null) => (n === null ? "" : n > 0 ? `+${n}` : String(n));

export function VersionComparisonView({ c }: { c: VersionComparison }) {
  const v = (x: string | null) => (x ? `v${x}` : "an earlier version");
  return (
    <div className="space-y-2">
      <p className="text-muted-foreground">
        {v(c.baseline.version)} (reviewed <span suppressHydrationWarning>{new Date(c.baseline.createdAt).toLocaleString()}</span> by {c.baseline.model}) → {v(c.current.version)}
        {c.current.model ? ` (reviewed by ${c.current.model})` : ""}.
      </p>
      {c.applied.length ? <p><span className="font-medium">Applied in this version:</span> {c.applied.join("; ")}.</p> : null}
      {c.pending ? <p role="status" className="rounded border border-border/70 bg-background/60 p-1.5">{c.pending} No improvement is claimed until then.</p> : null}
      <ul className="space-y-1">
        {c.scores.map((s) => (
          <li key={s.label} className="flex flex-wrap items-baseline justify-between gap-2">
            <span className="font-medium">{s.label}</span>
            <span className="flex items-baseline gap-1.5 font-mono tabular-nums">
              {s.d.before ?? "—"} → {s.d.after ?? "—"}
              {s.d.delta !== null ? <span className={s.d.verdict === "regressed" ? "text-rose-700 dark:text-rose-300" : s.d.verdict === "improved" ? "text-emerald-700 dark:text-emerald-400" : ""}>({signed(s.d.delta)})</span> : null}
              <Badge variant={VERDICT[s.d.verdict].variant}>{VERDICT[s.d.verdict].label}</Badge>
            </span>
          </li>
        ))}
        {c.layout ? (
          <li className="flex flex-wrap items-baseline justify-between gap-2">
            <span className="font-medium">Pages · page used</span>
            <span className="font-mono tabular-nums">{c.layout.pagesBefore} · {Math.round(c.layout.fillBefore * 100)}% → {c.layout.pagesAfter ?? "—"} · {c.layout.fillAfter === null ? "—" : `${Math.round(c.layout.fillAfter * 100)}%`} <span className="text-muted-foreground">({c.layout.basis})</span></span>
          </li>
        ) : null}
        <li className="flex flex-wrap items-baseline justify-between gap-2">
          <span className="font-medium">Unsupported claims (fact guard)</span>
          <span className={`font-mono tabular-nums ${(c.factual.after ?? 0) > (c.factual.before ?? 0) ? "text-rose-700 dark:text-rose-300" : ""}`}>{c.factual.before ?? "n/a"} → {c.factual.after ?? (c.pending ? "—" : "n/a")}</span>
        </li>
      </ul>
      {c.caveats.length ? <p className="rounded border border-amber-500/40 bg-amber-500/10 p-1.5 text-amber-900 dark:text-amber-200">Not directly comparable: {c.caveats.join("; ")}.</p> : null}
      {c.categories.length ? (
        <details>
          <summary className="cursor-pointer font-medium">Category levels ({c.categories.filter((x) => (x.delta ?? 0) > 0).length} up, {c.categories.filter((x) => (x.delta ?? 0) < 0).length} down)</summary>
          <ul className="mt-1 space-y-0.5">
            {c.categories.map((x) => (
              <li key={x.key} className="flex justify-between gap-2">
                <span>{x.label}</span>
                <span className={`font-mono tabular-nums ${(x.delta ?? 0) < 0 ? "text-rose-700 dark:text-rose-300" : (x.delta ?? 0) > 0 ? "text-emerald-700 dark:text-emerald-400" : ""}`}>{x.before ?? "—"} → {x.after ?? "—"}{x.delta ? ` (${signed(x.delta)})` : ""}</span>
              </li>
            ))}
          </ul>
        </details>
      ) : null}
      <p className="text-[10.5px] text-muted-foreground">{c.noiseNote} A lower score never undoes your approved changes; use Undo if you prefer the previous version.</p>
    </div>
  );
}

/** Success message for an action that created an AI version and may have queued its review. */
export function appliedMessage(value: unknown, what = "Applied as a new version."): string {
  const review = (value as { review?: FollowUpOutcome; existing?: boolean } | null)?.review;
  if ((value as { existing?: boolean } | null)?.existing) return "Already applied: showing the version the first submission created.";
  const minor = ((value as { regressions?: { severity: string; message: string }[] } | null)?.regressions ?? []).map((r) => r.message);
  if (minor.length) what = `${what} Predicted trade-offs: ${minor.join(" ")}`;
  if (!review) return what;
  return review.scheduled
    ? `${what} One review of the new version was queued automatically${review.existing ? " (already queued)" : ""}; the before/after comparison appears when it finishes.`
    : `${what} Not reviewed automatically: ${review.reason}. Run the review to measure the result.`;
}
