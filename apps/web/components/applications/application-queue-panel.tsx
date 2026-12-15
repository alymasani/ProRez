"use client";

import Link from "next/link";
import { AlertTriangle, CheckCircle2, Clock, ExternalLink, FileCheck2, PauseCircle, ShieldAlert } from "lucide-react";
import { EmptyState } from "@/components/states";
import { Badge } from "@/components/ui/badge";
import type { DashboardApplicationQueue, DashboardQueueGroup, DashboardQueueItem } from "@/lib/quick-apply/assist";

interface SectionSpec {
  group: DashboardQueueGroup;
  title: string;
  description: string;
  badgeClass: string;
  icon: typeof ShieldAlert;
}

const SECTIONS: SectionSpec[] = [
  {
    group: "needs_you",
    title: "Blocked — needs you on the employer's site",
    description: "Sign-in, account creation, email/MFA verification or a CAPTCHA check. Complete it in your own browser; ProRez resumes with the same approved documents.",
    badgeClass: "border-amber-500/40 bg-amber-500/10 text-amber-700 dark:text-amber-300",
    icon: ShieldAlert,
  },
  {
    group: "paused",
    title: "Paused",
    description: "You navigated away from the employer form (for example during an SSO redirect). Return to the posting and resume without regenerating documents.",
    badgeClass: "border-sky-500/40 bg-sky-500/10 text-sky-700 dark:text-sky-300",
    icon: PauseCircle,
  },
  {
    group: "awaiting_approval",
    title: "Awaiting approval",
    description: "Packages being prepared or ready for your review before any employer disclosure or autofill.",
    badgeClass: "border-indigo-500/40 bg-indigo-500/10 text-indigo-700 dark:text-indigo-300",
    icon: Clock,
  },
  {
    group: "ready_to_fill",
    title: "Ready to fill",
    description: "Approved packages with pinned document versions ready for your browser session.",
    badgeClass: "border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300",
    icon: FileCheck2,
  },
  {
    group: "review_before_submitting",
    title: "Review before submitting",
    description: "Fields filled; review remaining or sensitive fields on the employer's site and submit yourself.",
    badgeClass: "border-violet-500/40 bg-violet-500/10 text-violet-700 dark:text-violet-300",
    icon: AlertTriangle,
  },
  {
    group: "submitted",
    title: "Submitted",
    description: "Applications you confirmed as submitted with pinned document versions.",
    badgeClass: "border-border bg-surface-subtle text-muted-foreground",
    icon: CheckCircle2,
  },
];

export function ApplicationQueuePanel({
  queue,
  autofillEnabled,
}: {
  queue: DashboardApplicationQueue;
  autofillEnabled: boolean;
}) {
  const total = SECTIONS.reduce((n, s) => n + queue[s.group].length, 0);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border/80 bg-surface-subtle/60 px-3.5 py-2.5 text-xs text-muted-foreground">
        <span>
          Application queue reads your Quick Apply packages directly. ProRez never stores employer passwords, reads cookies, collects MFA codes, or submits automatically.
        </span>
        <Badge variant="outline" className="font-mono text-[11px]">
          {autofillEnabled ? "Autofill extension: enabled" : "Autofill extension: off"}
        </Badge>
      </div>

      {total === 0 ? (
        <EmptyState
          title="No application packages in the queue yet"
          description="Prepare a Quick Apply package from a job or Telegram alert to track readiness, pauses, employer authentication blockers, and approvals here."
        />
      ) : (
        <div className="grid gap-4 lg:grid-cols-2">
          {SECTIONS.map((spec) => {
            const items = queue[spec.group];
            if (items.length === 0 && spec.group === "submitted") return null;
            const Icon = spec.icon;
            return (
              <section
                key={spec.group}
                aria-label={spec.title}
                className="surface-card flex flex-col gap-3 rounded-xl border border-border bg-card p-4"
              >
                <div className="flex items-start justify-between gap-2 border-b border-border/70 pb-2.5">
                  <div className="space-y-0.5">
                    <h3 className="flex items-center gap-2 text-sm font-semibold text-foreground">
                      <Icon className="size-4 text-muted-foreground" aria-hidden="true" />
                      {spec.title}
                    </h3>
                    <p className="text-xs text-muted-foreground">{spec.description}</p>
                  </div>
                  <Badge variant="outline" className={`shrink-0 font-mono text-xs tabular-nums ${spec.badgeClass}`}>
                    {items.length}
                  </Badge>
                </div>

                {items.length === 0 ? (
                  <p className="py-2 text-xs text-muted-foreground">None right now.</p>
                ) : (
                  <ul className="space-y-2.5">
                    {items.map((item) => (
                      <QueueCard key={item.packageId} item={item} />
                    ))}
                  </ul>
                )}
              </section>
            );
          })}
        </div>
      )}
    </div>
  );
}

function QueueCard({ item }: { item: DashboardQueueItem }) {
  return (
    <li className="rounded-lg border border-border/80 bg-surface-subtle/40 p-3 text-xs">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <Link
            href={`/jobs/${encodeURIComponent(item.jobId)}/apply`}
            className="block truncate font-semibold text-foreground hover:text-primary hover:underline"
          >
            {item.title}
          </Link>
          <p className="truncate text-muted-foreground">{item.company}</p>
        </div>
        <Badge variant="outline" className="shrink-0 font-mono text-[10.5px]">
          {item.state.replace(/_/g, " ")}
        </Badge>
      </div>
      <p className="mt-1.5 text-muted-foreground">{item.stateLabel}</p>
      {item.reason ? <p className="mt-1 text-[11px] text-muted-foreground/80">Detail: {item.reason}</p> : null}
      <div className="mt-2.5 flex flex-wrap items-center gap-3 border-t border-border/60 pt-2">
        <Link
          href={`/jobs/${encodeURIComponent(item.jobId)}/apply`}
          className="font-medium text-primary hover:underline"
        >
          Open package
        </Link>
        {item.postingUrl ? (
          <a
            href={item.postingUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1 text-muted-foreground hover:text-foreground hover:underline"
          >
            Employer page
            <ExternalLink className="size-3" aria-hidden="true" />
          </a>
        ) : null}
      </div>
    </li>
  );
}
