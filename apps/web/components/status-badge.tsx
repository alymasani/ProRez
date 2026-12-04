import { FlaskConical } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import type { StatusMeta } from "@/lib/labels";
import { cn } from "@/lib/utils";

const DOT: Record<StatusMeta["tone"], string> = {
  neutral: "bg-muted-foreground/60",
  info: "bg-sky-500",
  progress: "bg-indigo-500 animate-pulse motion-reduce:animate-none",
  success: "bg-emerald-500",
  warning: "bg-amber-500",
  danger: "bg-rose-500",
  muted: "bg-muted-foreground/40",
};

export function StatusBadge({
  meta,
  className,
  srPrefix,
}: {
  meta: StatusMeta;
  className?: string;
  /** Screen-reader context, e.g. "Preparation:". */
  srPrefix?: string;
}) {
  return (
    <Badge variant={meta.tone} className={className}>
      <span aria-hidden="true" className={cn("size-1.5 rounded-full", DOT[meta.tone])} />
      {srPrefix ? <span className="sr-only">{srPrefix} </span> : null}
      {meta.label}
    </Badge>
  );
}

/** Marks fictional fixture data. Pass `when={record.isDemo}` so real records never show it. */
export function DemoBadge({
  className,
  label = "Demo",
  when = true,
}: {
  className?: string;
  label?: string;
  when?: boolean;
}) {
  if (!when) return null;
  return (
    <Badge variant="demo" className={className} title="Fictional development fixture — not a real record">
      <FlaskConical aria-hidden="true" />
      {label}
    </Badge>
  );
}
