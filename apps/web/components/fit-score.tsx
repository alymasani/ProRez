import { cn } from "@/lib/utils";

function tone(score: number): string {
  if (score >= 85) return "text-emerald-700 dark:text-emerald-400";
  if (score >= 70) return "text-primary";
  if (score >= 55) return "text-amber-700 dark:text-amber-400";
  return "text-muted-foreground";
}

function bar(score: number): string {
  if (score >= 85) return "bg-emerald-500";
  if (score >= 70) return "bg-primary";
  if (score >= 55) return "bg-amber-500";
  return "bg-muted-foreground/50";
}

/** Fit score (0–100). `null` renders an explicit "Not scored" state. */
export function FitScore({ score, className }: { score: number | null; className?: string }) {
  if (score === null) {
    return <span className={cn("font-mono text-[11px] text-muted-foreground", className)}>Not scored</span>;
  }
  return (
    <div className={cn("inline-flex items-center gap-2", className)} title="Fit score">
      <span className={cn("w-7 text-right font-mono text-[13px] font-semibold tabular-nums", tone(score))}>
        {score}
        <span className="sr-only"> out of 100 fit score (demo)</span>
      </span>
      <div className="h-1.5 w-14 overflow-hidden rounded-full bg-muted" aria-hidden="true">
        <div
          className={cn("h-full rounded-full transition-[width] duration-300 motion-reduce:transition-none", bar(score))}
          style={{ width: `${Math.max(0, Math.min(100, score))}%` }}
        />
      </div>
    </div>
  );
}
