import Link from "next/link";
import { Calendar, Clock, MapPin } from "lucide-react";
import { FitScore } from "@/components/fit-score";
import { DemoBadge, StatusBadge } from "@/components/status-badge";
import { Badge } from "@/components/ui/badge";
import { formatDate, formatDuration, formatLocation } from "@/lib/format";
import { ARRANGEMENT_LABELS, DISCIPLINE_LABELS, DISCOVERY_STATUS, JOB_TYPE_LABELS } from "@/lib/labels";
import type { JobWithMatch } from "@/lib/types";

export function JobListItem({ item }: { item: JobWithMatch }) {
  const { job, match } = item;
  const arrangements = Array.from(new Set(job.locations.map((l) => l.arrangement)));

  return (
    <li>
      <Link
        href={`/jobs/${job.id}`}
        className="surface-card group relative flex flex-col gap-3 rounded-lg border border-border bg-card px-4 py-3.5 transition-[border-color,background-color,box-shadow] duration-150 outline-none hover:border-primary/45 hover:bg-card hover:shadow-sm focus-visible:ring-2 focus-visible:ring-ring/60 sm:flex-row sm:items-start sm:justify-between"
      >
        <div className="min-w-0 flex-1 space-y-2">
          <div className="flex flex-wrap items-center gap-1.5">
            <StatusBadge meta={DISCOVERY_STATUS[job.discoveryStatus]} srPrefix="Discovery status:" />
            <Badge variant="secondary">{JOB_TYPE_LABELS[job.jobType]}</Badge>
            {arrangements.map((a) => (
              <Badge key={a} variant="outline">
                {ARRANGEMENT_LABELS[a]}
              </Badge>
            ))}
            <DemoBadge when={job.isDemo} />
          </div>

          <div className="space-y-0.5">
            <h3 className="text-[15px] font-semibold tracking-[-0.015em] text-foreground transition-colors group-hover:text-primary">
              {job.title}
            </h3>
            <p className="text-[13.5px] font-medium text-muted-foreground">{job.company}</p>
          </div>

          <dl className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
            <div className="flex items-center gap-1.5">
              <dt className="sr-only">Location</dt>
              <MapPin className="size-3.5 shrink-0 text-muted-foreground/75" aria-hidden="true" />
              <dd>{job.locations.map(formatLocation).join(" · ")}</dd>
            </div>
            <div className="flex items-center gap-1.5">
              <dt className="sr-only">Duration</dt>
              <Clock className="size-3.5 shrink-0 text-muted-foreground/75" aria-hidden="true" />
              <dd>
                {formatDuration(job.durationMonths)}
                {job.term ? ` · ${job.term}` : ""}
              </dd>
            </div>
            <div className="flex items-center gap-1.5">
              <dt className="sr-only">Discovered</dt>
              <Calendar className="size-3.5 shrink-0 text-muted-foreground/75" aria-hidden="true" />
              <dd>
                Found{" "}
                <time className="font-mono text-[11px]" dateTime={job.discoveredAt}>
                  {formatDate(job.discoveredAt)}
                </time>
              </dd>
            </div>
          </dl>

          {job.disciplines.length > 0 ? (
            <p className="text-[11.5px] text-muted-foreground/90">
              {job.disciplines.map((d) => DISCIPLINE_LABELS[d]).join(" · ")}
            </p>
          ) : null}
        </div>

        <div className="flex items-center justify-between gap-2 border-t border-border/60 pt-2.5 sm:flex-col sm:items-end sm:border-t-0 sm:pt-0.5">
          <span className="text-[10px] font-semibold tracking-[0.08em] text-muted-foreground uppercase">
            Fit
          </span>
          <FitScore score={match?.fitScore ?? null} />
        </div>
      </Link>
    </li>
  );
}
