import Link from "next/link";
import type { LucideIcon } from "lucide-react";
import {
  ArrowRight,
  ArrowUpRight,
  BriefcaseBusiness,
  CircleCheck,
  ClipboardCheck,
  Hourglass,
  Plus,
  Send,
  Sparkles,
} from "lucide-react";
import { FitScore } from "@/components/fit-score";
import { FutureAction } from "@/components/future-action";
import { PageHeader } from "@/components/page-header";
import { EmptyState } from "@/components/states";
import { DemoBadge, StatusBadge } from "@/components/status-badge";
import { Button } from "@/components/ui/button";
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { buildActivityFeed } from "@/lib/activity";
import {
  getApplicationRuns,
  getApplications,
  getApprovals,
  getJobsWithMatchesSummary,
  toJobIndex,
} from "@/lib/data";
import { formatDate, formatDateTime, formatPrimaryLocation } from "@/lib/format";
import { DISCOVERY_STATUS, JOB_TYPE_LABELS } from "@/lib/labels";
import { MATCH_THRESHOLD, computeOverviewMetrics } from "@/lib/metrics";

function TelemetryCell({
  label,
  value,
  hint,
  icon: Icon,
  href,
  accent = false,
}: {
  label: string;
  value: number;
  hint: string;
  icon: LucideIcon;
  href: "/jobs" | "/applications";
  accent?: boolean;
}) {
  return (
    <Link
      href={href}
      className="group relative flex flex-col justify-between gap-3 p-4 transition-colors duration-150 outline-none hover:bg-surface-subtle/70 focus-visible:z-10 focus-visible:ring-2 focus-visible:ring-ring/60 focus-visible:ring-inset sm:p-5"
    >
      <div className="flex items-center justify-between gap-2">
        <span className="text-[11px] font-semibold tracking-[0.06em] text-muted-foreground uppercase">
          {label}
        </span>
        <span
          className={`flex size-7 items-center justify-center rounded-md transition-colors ${
            accent
              ? "bg-primary/12 text-primary"
              : "bg-surface-subtle text-muted-foreground group-hover:bg-accent group-hover:text-primary"
          }`}
        >
          <Icon className="size-3.5" aria-hidden="true" />
        </span>
      </div>
      <div className="space-y-1">
        <div className="flex items-baseline justify-between gap-2">
          <p className="font-mono text-[28px] font-semibold tracking-[-0.03em] leading-none text-foreground tabular-nums">
            {value}
          </p>
          <ArrowUpRight
            className="size-3.5 text-muted-foreground/40 transition-all duration-150 group-hover:translate-x-0.5 group-hover:-translate-y-0.5 group-hover:text-primary"
            aria-hidden="true"
          />
        </div>
        <p className="text-[11.5px] leading-snug text-muted-foreground">{hint}</p>
      </div>
    </Link>
  );
}

const TIMELINE_DOT: Record<string, string> = {
  success: "bg-emerald-500",
  info: "bg-sky-500",
  progress: "bg-indigo-500",
  warning: "bg-amber-500",
  danger: "bg-rose-500",
  neutral: "bg-muted-foreground/50",
  muted: "bg-muted-foreground/40",
};

export default async function OverviewPage() {
  const [jobs, approvals, applications, runs] = await Promise.all([
    getJobsWithMatchesSummary(),
    getApprovals(),
    getApplications(),
    getApplicationRuns(),
  ]);
  const jobIndex = toJobIndex(jobs.map((j) => j.job));
  const metrics = computeOverviewMetrics(jobs, approvals, applications);

  const recentJobs = [...jobs]
    .sort((a, b) => b.job.discoveredAt.localeCompare(a.job.discoveredAt))
    .slice(0, 6);
  const pendingApprovals = approvals
    .filter((a) => a.decision === "pending")
    .sort((a, b) => b.requestedAt.localeCompare(a.requestedAt));
  const activity = buildActivityFeed(applications, runs, (id) => jobIndex.get(id));

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="Career intelligence"
        title="Overview"
        description="A snapshot of discovered roles and application progress. All figures below are computed from fictional demo fixtures."
        actions={
          <Button asChild>
            <Link href="/jobs/new">
              <Plus aria-hidden="true" />
              Add a job manually
            </Link>
          </Button>
        }
      />

      {/* Unified Architectural Telemetry Strip */}
      <section aria-labelledby="metrics-heading">
        <h2 id="metrics-heading" className="sr-only">
          Key metrics
        </h2>
        <div className="surface-card grid grid-cols-1 divide-y divide-border/80 overflow-hidden rounded-xl border border-border bg-card sm:grid-cols-2 sm:divide-y-0 lg:grid-cols-5 lg:divide-x">
          <TelemetryCell
            label="Discovered jobs"
            value={metrics.totalDiscovered}
            hint="All postings in demo data"
            icon={BriefcaseBusiness}
            href="/jobs"
          />
          <TelemetryCell
            label="New matching jobs"
            value={metrics.newMatching}
            hint={`New, fit score ≥ ${MATCH_THRESHOLD}`}
            icon={Sparkles}
            href="/jobs"
            accent
          />
          <TelemetryCell
            label="Pending approvals"
            value={metrics.pendingApprovals}
            hint="Awaiting a build decision"
            icon={Hourglass}
            href="/jobs"
          />
          <TelemetryCell
            label="Prepared applications"
            value={metrics.preparedNotSubmitted}
            hint="Materials ready, not submitted"
            icon={ClipboardCheck}
            href="/applications"
          />
          <TelemetryCell
            label="Submitted applications"
            value={metrics.submitted}
            hint="Recorded by the user"
            icon={Send}
            href="/applications"
          />
        </div>
      </section>

      <div className="grid grid-cols-1 gap-6 xl:grid-cols-12">
        <Card className="xl:col-span-7 xl:self-start">
          <CardHeader className="border-b border-border/70 pb-4">
            <CardTitle>Recent job discoveries</CardTitle>
            <CardDescription>Newest postings first.</CardDescription>
            <CardAction>
              <Button asChild variant="ghost" size="sm">
                <Link href="/jobs">
                  View all <ArrowRight />
                </Link>
              </Button>
            </CardAction>
          </CardHeader>
          <CardContent className="pt-1">
            {recentJobs.length === 0 ? (
              <EmptyState title="No jobs discovered yet" />
            ) : (
              <ul className="-mx-2.5 divide-y divide-border/70">
                {recentJobs.map(({ job, match }) => (
                  <li key={job.id}>
                    <Link
                      href={`/jobs/${job.id}`}
                      className="group flex flex-col gap-2.5 rounded-lg px-2.5 py-3 transition-colors duration-150 outline-none hover:bg-surface-subtle/75 focus-visible:ring-2 focus-visible:ring-ring/60 sm:flex-row sm:items-center sm:justify-between"
                    >
                      <div className="min-w-0 space-y-1">
                        <p className="truncate text-[14px] font-semibold tracking-[-0.01em] text-foreground transition-colors group-hover:text-primary">
                          {job.title}
                        </p>
                        <p className="truncate text-[13px] text-muted-foreground">
                          <span className="font-medium text-foreground/80">{job.company}</span> ·{" "}
                          {formatPrimaryLocation(job.locations)}
                        </p>
                        <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                          <StatusBadge meta={DISCOVERY_STATUS[job.discoveryStatus]} srPrefix="Discovery status:" />
                          <span className="font-mono text-[11px] text-muted-foreground">
                            {JOB_TYPE_LABELS[job.jobType]} · Found {formatDate(job.discoveredAt)}
                          </span>
                          <DemoBadge when={job.isDemo} />
                        </div>
                      </div>
                      <FitScore score={match?.fitScore ?? null} className="shrink-0" />
                    </Link>
                  </li>
                ))}
              </ul>
            )}
          </CardContent>
        </Card>

        <div className="flex flex-col gap-6 xl:col-span-5">
          <Card>
            <CardHeader className="border-b border-border/70 pb-4">
              <CardTitle>Pending approvals</CardTitle>
              <CardDescription>
                Jobs awaiting a Full Build, Quick Apply, or Skip decision. Decisions open in a later milestone.
              </CardDescription>
            </CardHeader>
            <CardContent>
              {pendingApprovals.length === 0 ? (
                <EmptyState icon={CircleCheck} title="You're all caught up" />
              ) : (
                <ul className="space-y-2.5">
                  {pendingApprovals.map((approval) => {
                    const job = jobIndex.get(approval.jobId);
                    return (
                      <li
                        key={approval.id}
                        className="space-y-2.5 rounded-lg border border-border/80 bg-surface-subtle/40 p-3 transition-colors hover:border-foreground/20"
                      >
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0">
                            <Link
                              href={`/jobs/${approval.jobId}`}
                              className="block truncate text-[13.5px] font-semibold text-foreground hover:text-primary hover:underline"
                            >
                              {job?.title ?? "Unknown job"}
                            </Link>
                            <p className="truncate text-xs text-muted-foreground">
                              {job?.company} · Requested{" "}
                              <span className="font-mono text-[11px]">{formatDate(approval.requestedAt)}</span>
                            </p>
                          </div>
                          <DemoBadge when={approval.isDemo} />
                        </div>
                        <div className="flex flex-wrap gap-1.5">
                          <FutureAction size="sm">Full Build</FutureAction>
                          <FutureAction size="sm">Quick Apply</FutureAction>
                          <FutureAction size="sm" variant="ghost">Skip</FutureAction>
                        </div>
                      </li>
                    );
                  })}
                </ul>
              )}
            </CardContent>
          </Card>

          <Card>
            <CardHeader className="border-b border-border/70 pb-4">
              <CardTitle>Recent application activity</CardTitle>
              <CardDescription>Generation runs and recorded submissions.</CardDescription>
            </CardHeader>
            <CardContent>
              {activity.length === 0 ? (
                <EmptyState title="No activity yet" />
              ) : (
                <ol className="relative ml-1.5 space-y-4 border-l border-border pl-5">
                  {activity.map((event) => (
                    <li key={event.id} className="relative">
                      <span
                        aria-hidden="true"
                        className={`absolute top-1.5 -left-[25px] size-2 rounded-full ring-4 ring-card ${
                          TIMELINE_DOT[event.status.tone] ?? "bg-border"
                        }`}
                      />
                      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                        <p className="text-[13.5px] font-semibold text-foreground">{event.title}</p>
                        <StatusBadge meta={event.status} />
                      </div>
                      <p className="mt-0.5 text-[13px] text-foreground/80">
                        {event.job ? `${event.job.company} — ${event.job.title}` : "Unknown job"}
                      </p>
                      <p className="mt-0.5 text-xs text-muted-foreground">
                        {event.detail} ·{" "}
                        <time className="font-mono text-[11px]" dateTime={event.at}>
                          {formatDateTime(event.at)}
                        </time>
                      </p>
                    </li>
                  ))}
                </ol>
              )}
            </CardContent>
          </Card>
        </div>
      </div>
    </div>
  );
}
