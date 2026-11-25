"use client";

import { useRouter, useSearchParams } from "next/navigation";
import { useState, useTransition } from "react";
import { ArrowUpRight, Check, RefreshCw, Search, X } from "lucide-react";
import {
  approveCandidateAction,
  approveDirectorySourceAction,
  markCandidateDuplicateAction,
  rejectCandidateAction,
  requestDiscoveryRunAction,
  revalidateCandidateAction,
} from "@/app/boards/actions";
import { ManifestReviewForm } from "@/components/boards/manifest-review-form";
import { EmptyState } from "@/components/states";
import { StatusBadge } from "@/components/status-badge";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input, NativeSelect } from "@/components/ui/input";
import { QUEUE_FILTERS, QUEUE_PROVIDERS, type DiscoveryQueueFilter } from "@/lib/discovery/queue-filters";
import { canManuallyApproveCandidate, supportsManifestSync } from "@/lib/discovery/manifest-policy";
import type { DiscoveryCandidateView, DiscoveryDashboard, DiscoveryLinkView } from "@/lib/discovery/dashboard";
import { formatDateTime } from "@/lib/format";
import type { StatusMeta } from "@/lib/labels";
import { SOURCE_PROVIDER_LABELS } from "@/lib/labels";

const CANDIDATE_STATUS: Record<DiscoveryCandidateView["status"], StatusMeta> = {
  discovered: { label: "Queued", tone: "neutral" },
  validating: { label: "Verifying", tone: "progress" },
  verified: { label: "Verified", tone: "success" },
  pending_review: { label: "Needs review", tone: "warning" },
  unsupported: { label: "Unsupported", tone: "muted" },
  rejected: { label: "Rejected", tone: "muted" },
  registered: { label: "Registered", tone: "info" },
};

const EVIDENCE_LABEL: Record<string, string> = {
  ats_board_response: "Provider API",
  official_site_link: "Company website link",
  official_site_redirect: "Company website redirect",
  search_result: "Search",
  common_crawl: "Common Crawl",
  existing_job_url: "A job you saved",
  existing_board: "Already registered",
  manual_review: "Your review",
};

const SOURCE_LABEL: Record<string, string> = { search: "Search", common_crawl: "Common Crawl", existing_jobs: "Your saved jobs", manual: "Manual" };

const filterKeys = Object.keys(QUEUE_FILTERS) as DiscoveryQueueFilter[];

export function DiscoveryPanel({ data, saving }: { data: DiscoveryDashboard; saving: { enabled: boolean; reason: string | null } }) {
  const router = useRouter();
  const { filter, query, page, pages, total, directoryCount, linkCount } = data.queue;
  const [notice, setNotice] = useState<{ tone: "success" | "error"; text: string } | null>(null);
  const [pending, startTransition] = useTransition();
  const last = data.runs[0] ?? null;
  const searchParams = useSearchParams();
  const provider = data.queue.provider ?? null;
  function show(nextFilter: DiscoveryQueueFilter, nextQuery: string, nextPage = 1, nextProvider: string | null = provider) {
    // Keep the other sections' state (boardsPage, runsPage) in the URL.
    const params = new URLSearchParams(searchParams.toString());
    for (const key of ["discoveryStatus", "discoveryQ", "discoveryPage", "discoveryProvider"]) params.delete(key);
    if (nextFilter !== "review") params.set("discoveryStatus", nextFilter);
    if (nextQuery) params.set("discoveryQ", nextQuery);
    if (nextProvider) params.set("discoveryProvider", nextProvider);
    if (nextPage > 1) params.set("discoveryPage", String(nextPage));
    const next = params.toString();
    startTransition(() => router.push(next ? `/boards?${next}` : "/boards", { scroll: false }));
  }

  function act(fn: () => Promise<{ ok: boolean; message?: string }>, success: string) {
    setNotice(null);
    startTransition(async () => {
      const result = await fn();
      setNotice(result.ok ? { tone: "success", text: success } : { tone: "error", text: result.message ?? "Something went wrong." });
    });
  }

  const stats: [string, number][] = [
    ["Candidates", data.counts.total + linkCount],
    ["Verified", data.counts.verified + data.counts.registered],
    ["Registered automatically", data.counts.autoRegistered],
    ["Needs review", data.counts.pending_review],
    ["Rejected", data.counts.rejected],
  ];

  return (
    <Card aria-labelledby="discovery-title">
      <CardHeader>
        <CardTitle id="discovery-title">Board discovery</CardTitle>
        <CardDescription>
          ProRez looks for employer boards on the four supported ATS providers (search, your saved jobs, imported Common Crawl lists),
          confirms each board with the provider, and registers it automatically only when the company&apos;s own website links to it.
          Everything else waits here for your review.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-5">
        <dl className="grid grid-cols-2 gap-3 sm:grid-cols-5">
          {stats.map(([label, value]) => (
            <div key={label} className="rounded-lg border p-3">
              <dt className="text-xs text-muted-foreground">{label}</dt>
              <dd className="text-xl font-semibold tabular-nums">{value}</dd>
            </div>
          ))}
        </dl>

        <div className="grid gap-3 text-sm sm:grid-cols-2">
          <div className="space-y-1 rounded-lg border p-3">
            <div>
              Last run:{" "}
              {last ? (
                <>
                  {formatDateTime(last.startedAt)} · {last.trigger === "scheduled" ? "automatic" : "manual"} · {last.status}
                </>
              ) : (
                "never"
              )}
            </div>
            {last ? (
              <div className="text-xs text-muted-foreground">
                {last.uniqueCandidates} boards found ({last.newCandidates} new) · {last.validated} checked · {last.registered} registered ·{" "}
                {last.pendingReview} for review · {last.rejected} rejected
              </div>
            ) : null}
            {last?.errorMessage ? <div className="text-xs text-amber-700 dark:text-amber-300">{last.errorMessage}</div> : null}
            <div>
              Next scheduled run:{" "}
              {data.scheduledEnabled ? (data.nextRunAt ? formatDateTime(data.nextRunAt) : "not scheduled") : "automatic discovery is off (PROREZ_DISCOVERY_ENABLED)"}
            </div>
          </div>
          <div className="space-y-1 rounded-lg border p-3">
            <div>
              Search API: {data.searchRequests24h} of {data.maxRequestsPerDay} requests used in the last 24 hours
            </div>
            <div>
              Tavily: {data.tavilyCreditsThisMonth} of {data.maxCreditsPerMonth} credits used this UTC month
            </div>
            {data.searchStatus ? <div className="text-xs text-muted-foreground">{data.searchStatus}</div> : null}
            {last ? (
              <div className="text-xs text-muted-foreground">
                Last run: {last.searchRequests} search requests · {last.searchCredits} credits
                {last.searchProvider ? ` (${last.searchProvider})` : ""} · {last.atsRequests} provider requests · {last.siteRequests} company sites · {last.apiErrors} errors
              </div>
            ) : null}
            {saving.enabled ? (
              <Button
                size="sm"
                variant="outline"
                className="mt-1"
                disabled={pending || data.runRequested}
                onClick={() => act(requestDiscoveryRunAction, "Discovery requested. The worker (npm run worker) starts it within a minute.")}
              >
                <Search /> {data.runRequested ? "Discovery requested…" : "Run discovery now"}
              </Button>
            ) : null}
          </div>
        </div>

        {notice ? (
          <p role={notice.tone === "error" ? "alert" : "status"} className={notice.tone === "error" ? "text-sm text-destructive" : "text-sm text-emerald-700 dark:text-emerald-300"}>
            {notice.text}
          </p>
        ) : null}

        <form className="flex items-end gap-2" onSubmit={(event) => {
          event.preventDefault();
          const search = new FormData(event.currentTarget).get("query");
          show(filter, typeof search === "string" ? search.trim() : "");
        }}>
          <label className="grid min-w-0 flex-1 gap-1 text-sm">
            Search discovery candidates
            <Input key={query} name="query" type="search" defaultValue={query} maxLength={160} placeholder="Employer or board URL" />
          </label>
          <label className="grid gap-1 text-sm">
            ATS
            <NativeSelect value={provider ?? ""} disabled={pending} onChange={(e) => show(filter, query, 1, e.target.value || null)} aria-label="Filter candidates by ATS">
              <option value="">All ATS types</option>
              {QUEUE_PROVIDERS.map((p) => <option key={p} value={p}>{SOURCE_PROVIDER_LABELS[p]}</option>)}
            </NativeSelect>
          </label>
          <Button type="submit" size="sm" variant="outline" disabled={pending}>Search</Button>
          {query ? <Button type="button" size="sm" variant="ghost" disabled={pending} onClick={() => show(filter, "")}>Clear</Button> : null}
        </form>
        <div className="flex flex-wrap gap-1.5" role="group" aria-label="Filter candidates">
          {filterKeys.map((key) => {
            const option = QUEUE_FILTERS[key];
            const count = key === "overlaps" ? null : key === "links" ? linkCount : key === "all" ? data.counts.total + directoryCount
              : option.statuses.reduce((sum, status) => sum + data.counts[status], key === "review" ? directoryCount : 0);
            return (
              <Button key={key} size="sm" variant={filter === key ? "default" : "ghost"} aria-pressed={filter === key}
                disabled={pending} onClick={() => show(key, query)}>
                {option.label}{count === null ? (filter === key ? ` (${total})` : "") : ` (${count})`}
              </Button>
            );
          })}
        </div>

        {data.candidates.length === 0 && data.links.length === 0 ? (
          <EmptyState icon={Search} title="No matching candidates" description="Search another employer or switch to All to include the entire discovery queue." />
        ) : (
          <ul className="divide-y rounded-lg border text-sm" aria-label="Discovery candidates">
            {data.candidates.map((c) => (
              <CandidateRow key={c.id} c={c} saving={saving.enabled} pending={pending} act={act} />
            ))}
            {data.links.map((source) => (
              <DirectoryRow key={source.id} source={source} approve={saving.enabled && source.approvable
                ? () => act(() => approveDirectorySourceAction(source.id), `Registered ${source.employer}; it is scheduled for syncing.`)
                : undefined} pending={pending} />
            ))}
          </ul>
        )}
        {pages > 1 ? (
          <nav aria-label="Discovery candidate pages" className="flex flex-wrap items-center justify-end gap-2">
            <span className="mr-auto text-sm text-muted-foreground">Page {page} of {pages} · {total} candidates{provider ? ` · ${SOURCE_PROVIDER_LABELS[provider as keyof typeof SOURCE_PROVIDER_LABELS]}` : ""}</span>
            <Button variant="outline" size="sm" disabled={pending || page === 1} onClick={() => show(filter, query, page - 1)}>Previous</Button>
            <Button variant="outline" size="sm" disabled={pending || page === pages} onClick={() => show(filter, query, page + 1)}>Next</Button>
          </nav>
        ) : null}
      </CardContent>
    </Card>
  );
}

function DirectoryRow({ source, approve, pending }: { source: DiscoveryLinkView; approve?: () => void; pending: boolean }) {
  return (
    <li className="space-y-1 p-3">
      <div className="flex flex-wrap items-center gap-1.5 font-medium">
        {source.employer}
        {source.provider ? <Badge variant="secondary">{source.provider}</Badge> : null}
        <StatusBadge meta={source.approvable ? CANDIDATE_STATUS.pending_review : { label: "Link only", tone: "muted" }} srPrefix="Discovery status:" />
        {approve ? <Button size="sm" disabled={pending} onClick={approve} aria-label={`Approve ${source.employer}`}><Check /> Approve</Button> : null}
      </div>
      <p className="text-xs text-muted-foreground">{source.reason}</p>
      {source.url ? (
        <a href={source.url} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-xs text-primary underline-offset-4 hover:underline">
          Open career source <ArrowUpRight aria-hidden="true" className="size-3.5" />
        </a>
      ) : null}
    </li>
  );
}

function CandidateRow({
  c,
  saving,
  pending,
  act,
}: {
  c: DiscoveryCandidateView;
  saving: boolean;
  pending: boolean;
  act: (fn: () => Promise<{ ok: boolean; message?: string }>, success: string) => void;
}) {
  const [name, setName] = useState(c.companyName ?? c.boardToken.slice(0, 120));
  const [reason, setReason] = useState("");
  const label = `${c.companyName ?? c.boardToken} (${SOURCE_PROVIDER_LABELS[c.provider]})`;
  const approve = canManuallyApproveCandidate(c.status);
  const status = c.status === "unsupported" && approve
    ? CANDIDATE_STATUS.pending_review
    : CANDIDATE_STATUS[c.status];
  const reject = ["discovered", "pending_review", "verified", "unsupported"].includes(c.status);
  const optionalReview = c.requiresAccessReview && c.status === "pending_review" && supportsManifestSync(c.provider);
  return (
    <li className="space-y-2 p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-1.5 font-medium">
            {c.companyName ?? <span className="font-mono">{c.boardToken}</span>}
            <Badge variant="secondary">{SOURCE_PROVIDER_LABELS[c.provider]}</Badge>
            {c.region ? <Badge variant="outline">EU</Badge> : null}
            <StatusBadge meta={status} srPrefix="Discovery status:" />
          </div>
          <div className="font-mono text-xs break-all text-muted-foreground">{c.boardUrl}</div>
          <div className="text-xs text-muted-foreground">
            Found via {c.requiresAccessReview ? "Canadian career manifest" : SOURCE_LABEL[c.source] ?? c.source} · {formatDateTime(c.firstDiscoveredAt)}
            {c.companyDomain ? ` · ${c.ownershipVerified ? "verified site" : "possible site (unverified)"}: ${c.companyDomain}` : ""}
            {c.postingCount !== null ? ` · ${c.postingCount} postings` : ""}
          </div>
          {c.requiresAccessReview && approve && c.status !== "registered" ? (
            <div className="text-xs">Approve to schedule a sync. Evidence is optional.</div>
          ) : c.statusReason ? <div className="text-xs">{c.statusReason}</div> : null}
          {c.overlaps.length > 0 ? (
            <ul className="mt-1 space-y-1 text-xs" aria-label={`Possible duplicates of ${label}`}>
              {c.overlaps.map((o) => (
                <li key={`${o.kind}-${o.url}`} className="flex flex-wrap items-center gap-1.5">
                  <Badge variant={o.kind === "confirmed_duplicate" ? "danger" : o.kind === "same_employer_distinct_board" ? "outline" : "warning"}>{o.label}</Badge>
                  <span>{o.boardId ? "Registered board" : "Queued candidate"}: {o.name}</span>
                  <span className="max-w-full truncate font-mono text-muted-foreground" title={o.url}>{o.url}</span>
                  {saving && o.boardId && o.kind !== "same_employer_distinct_board" && reject ? (
                    <Button size="sm" variant="outline" className="h-7" disabled={pending}
                      onClick={() => act(() => markCandidateDuplicateAction(c.id, o.boardId!), `Marked ${label} as a duplicate of ${o.name}.`)}
                      aria-label={`Mark ${label} as a duplicate of ${o.name}`}>
                      Mark as duplicate
                    </Button>
                  ) : null}
                </li>
              ))}
            </ul>
          ) : null}
        </div>
        {saving && !c.requiresAccessReview && (c.status === "rejected" || c.status === "pending_review" || c.status === "verified") ? (
          <Button
            size="sm"
            variant="ghost"
            disabled={pending}
            onClick={() => act(() => revalidateCandidateAction(c.id), `Queued ${label} for re-validation.`)}
            aria-label={`Re-validate ${label}`}
          >
            <RefreshCw /> Re-validate
          </Button>
        ) : null}
      </div>

      {saving && (approve || reject) ? (
        <div className="flex flex-col gap-2 rounded-md bg-muted/40 p-2 sm:flex-row sm:items-end">
          {approve ? (
            <>
              <label className="flex-1 text-xs">
                Employer name
                <Input value={name} maxLength={120} onChange={(e) => setName(e.target.value)} aria-label={`Employer name for ${label}`} className="mt-1" />
              </label>
              <Button size="sm" disabled={pending} onClick={() => act(() => approveCandidateAction(c.id, name.trim()), `Registered ${name.trim() || c.companyName || c.boardToken}; it is scheduled for syncing.`)} aria-label={`Approve ${label}`}>
                <Check /> Approve
              </Button>
            </>
          ) : null}
          {reject ? (
            <>
              <label className="flex-1 text-xs">
                Rejection reason (optional)
                <Input value={reason} onChange={(e) => setReason(e.target.value)} aria-label={`Rejection reason for ${label}`} className="mt-1" />
              </label>
              <Button size="sm" variant="outline" disabled={pending} onClick={() => act(() => rejectCandidateAction(c.id, reason), `Rejected ${label}.`)} aria-label={`Reject ${label}`}>
                <X /> Reject
              </Button>
            </>
          ) : null}
        </div>
      ) : null}

      {saving && optionalReview ? <ManifestReviewForm id={c.id} label={label} pending={pending} act={act} /> : null}

      <details className="text-xs">
        <summary className="cursor-pointer text-muted-foreground">Evidence ({c.evidence.length})</summary>
        <ul className="mt-1 space-y-1" aria-label={`Evidence for ${label}`}>
          {c.evidence.map((e) => (
            <li key={e.id} className="flex flex-wrap gap-1.5">
              <Badge variant={e.status === "validated" ? "success" : e.status === "failed" ? "muted" : "outline"}>
                {EVIDENCE_LABEL[e.type] ?? e.type} · {e.status}
              </Badge>
              <span className="text-muted-foreground">{formatDateTime(e.observedAt)}</span>
              {e.summary ? <span>{e.summary}</span> : null}
              {e.sourceUrl ? <span className="font-mono break-all text-muted-foreground">{e.sourceUrl}</span> : null}
            </li>
          ))}
        </ul>
      </details>
    </li>
  );
}
