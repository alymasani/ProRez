"use client";

import { useState, useTransition } from "react";
import { LoaderCircle, RefreshCw } from "lucide-react";
import { recheckJobAction } from "@/app/jobs/actions";
import { StatusBadge } from "@/components/status-badge";
import { Button } from "@/components/ui/button";
import { formatDateTime } from "@/lib/format";
import type { StatusMeta } from "@/lib/labels";
import type { JobSourceRecord } from "@/lib/types";

/** Plain-language freshness (Milestone 3E): what ProRez knows about whether the posting is still open. */
export function freshnessMeta(s: Pick<JobSourceRecord, "freshness" | "closedAt" | "closedBy">): StatusMeta {
  if (s.closedAt && s.closedBy === "revalidation") return { label: "Closed (confirmed on its page)", tone: "muted" };
  if (s.closedAt) return { label: "No longer listed", tone: "muted" };
  switch (s.freshness) {
    case "uncertain":
      return { label: "Status uncertain", tone: "warning" };
    case "suspected_closed":
      return { label: "Possibly closed", tone: "warning" };
    default:
      return { label: "Listed", tone: "success" };
  }
}

const EVIDENCE: Record<string, string> = {
  jobposting_present: "job data present on its page",
  title_present: "posting shown on its page",
  closed_message: "the page says the job is closed",
  http_410: "the page was removed (HTTP 410)",
  expired_valid_through: "the posting's expiry date has passed",
  redirect_to_listing: "the link now leads to a general jobs page",
  http_404: "page not found (not treated as closed)",
  bot_challenge: "the site showed a bot check (not bypassed)",
  robots_disallowed: "the site does not allow automated checks",
  timeout: "no response",
  network: "could not connect",
  no_job_evidence: "no clear evidence either way",
  redirect_to_ats_board: "the link now leads to a job board",
};

export function SightingFreshness({ sighting, jobId, canRecheck }: { sighting: JobSourceRecord; jobId: string; canRecheck: boolean }) {
  const [pending, start] = useTransition();
  const [message, setMessage] = useState<string | null>(null);
  const revalidated = sighting.checks.length > 0 || sighting.nextRevalidationAt !== null;
  return (
    <div className="space-y-1 text-xs">
      {revalidated ? (
        <div className="text-muted-foreground">
          {sighting.lastRevalidatedAt ? `Last checked ${formatDateTime(sighting.lastRevalidatedAt)}` : "Not checked yet"}
          {sighting.nextRevalidationAt ? ` · next check ${formatDateTime(sighting.nextRevalidationAt)}` : ""}
        </div>
      ) : null}
      {sighting.checks.length > 0 ? (
        <ul aria-label="Recent checks" className="space-y-0.5 text-muted-foreground">
          {sighting.checks.slice(0, 3).map((c) => (
            <li key={c.checkedAt}>
              {formatDateTime(c.checkedAt)}: {c.evidence ? (EVIDENCE[c.evidence] ?? c.evidence.replace(/_/g, " ")) : c.outcome.replace("_", " ")}
            </li>
          ))}
        </ul>
      ) : null}
      {canRecheck ? (
        <div className="flex items-center gap-2">
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={pending}
            onClick={() =>
              start(async () => {
                const r = await recheckJobAction(jobId);
                setMessage(r.ok ? (r.value.queued > 0 ? "Queued: the worker re-checks it shortly." : "This posting is tracked by complete board syncs, so no page check is needed.") : r.message);
              })
            }
          >
            {pending ? <LoaderCircle className="animate-spin" /> : <RefreshCw />} Re-check now
          </Button>
          {message ? <span role="status">{message}</span> : null}
        </div>
      ) : null}
    </div>
  );
}

export function FreshnessBadge({ sighting }: { sighting: JobSourceRecord }) {
  return <StatusBadge meta={freshnessMeta(sighting)} />;
}
