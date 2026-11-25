"use client";

import { useState, useTransition } from "react";
import { Activity, LoaderCircle, RefreshCw } from "lucide-react";
import { syncBoardAction } from "@/app/boards/actions";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { SOURCE_PROVIDER_LABELS } from "@/lib/labels";
import type { SourceHealth } from "@/lib/monitoring/health";

const pct = (part: number, whole: number) => (whole > 0 ? `${Math.round((part / whole) * 100)}%` : "—");
const secs = (ms: number | null) => (ms === null ? "—" : ms < 1000 ? `${Math.round(ms)} ms` : `${(ms / 1000).toFixed(1)} s`);

function Stat({ label, value, hint }: { label: string; value: string | number; hint?: string }) {
  return (
    <div className="rounded-md border p-3">
      <div className="text-xs text-muted-foreground">{label}</div>
      <div className="text-lg font-semibold tabular-nums">{value}</div>
      {hint ? <div className="text-xs text-muted-foreground">{hint}</div> : null}
    </div>
  );
}

/** Source health and operations (Milestone 3E): overview, provider health, freshness and discovery yield. */
export function SourceHealthPanel({ data, saving }: { data: SourceHealth; saving: { enabled: boolean; reason: string | null } }) {
  const [pending, start] = useTransition();
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const o = data.overview;
  const f = data.freshness;
  return (
    <Card aria-labelledby="source-health-title">
      <CardHeader>
        <CardTitle id="source-health-title" className="flex items-center gap-2">
          <Activity className="size-4" aria-hidden /> Source health
        </CardTitle>
        <CardDescription>How your career sources are doing. Listing completeness (can absent jobs be expired?) and description completeness are tracked separately.</CardDescription>
      </CardHeader>
      <CardContent className="space-y-6">
        <section aria-label="Overview" className="grid grid-cols-2 gap-2 sm:grid-cols-4">
          <Stat label="Companies" value={o.companies} />
          <Stat label="Career sources" value={o.sources} hint={`${o.enabledSources} enabled`} />
          <Stat label="Active jobs" value={o.activeJobs} />
          <Stat label="Need attention" value={o.needsAttention} />
          <Stat label="Awaiting review" value={o.pendingCandidates} />
          <Stat label="Incomplete descriptions" value={o.incompleteDescriptions} hint="sources, last sync" />
          <Stat label="Syncs (7 days)" value={data.sync7d.runs} hint={`${data.sync7d.failed} failed · ${data.sync7d.partial} partial · avg ${secs(data.sync7d.avgDurationMs)}`} />
          <Stat label="Jobs (7 days)" value={`+${data.sync7d.created}`} hint={`${data.sync7d.updated} updated · ${data.sync7d.reactivated} reactivated · ${data.sync7d.closed} closed`} />
        </section>

        {data.attention.length > 0 ? (
          <section aria-label="Sources needing attention" className="space-y-2">
            <h3 className="text-sm font-medium">Needs attention</h3>
            <ul className="divide-y rounded-md border text-sm">
              {data.attention.map((a) => (
                <li key={a.boardId} className="flex flex-wrap items-center justify-between gap-2 p-2">
                  <span>
                    <span className="font-medium">{a.employerName}</span> <span className="text-muted-foreground">({SOURCE_PROVIDER_LABELS[a.provider]})</span>
                    <span className="block text-xs text-muted-foreground">{a.reason}</span>
                  </span>
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={!saving.enabled || pending}
                    title={saving.enabled ? undefined : (saving.reason ?? undefined)}
                    onClick={() => {
                      setBusy(a.boardId);
                      start(async () => {
                        const r = await syncBoardAction(a.boardId);
                        setNotice(r.ok ? `${a.employerName}: ${r.value.status === "failed" ? `still failing — ${r.value.errorMessage ?? "unknown error"}` : `synced (${r.value.status})`}` : r.message);
                        setBusy(null);
                      });
                    }}
                  >
                    {busy === a.boardId ? <LoaderCircle className="animate-spin" /> : <RefreshCw />} Retry now
                  </Button>
                </li>
              ))}
            </ul>
            {notice ? <p role="status" className="text-sm">{notice}</p> : null}
          </section>
        ) : null}

        <section aria-label="Platform health" className="space-y-2">
          <h3 className="text-sm font-medium">Platforms (last 30 days)</h3>
          <div className="overflow-x-auto">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Platform</TableHead>
                  <TableHead className="text-right">Sources</TableHead>
                  <TableHead className="text-right">Syncs</TableHead>
                  <TableHead className="text-right">Succeeded</TableHead>
                  <TableHead className="text-right">Complete listing</TableHead>
                  <TableHead className="text-right">Full descriptions</TableHead>
                  <TableHead className="text-right">Avg time</TableHead>
                  <TableHead>Common problems</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {data.providers.map((p) => (
                  <TableRow key={p.provider}>
                    <TableCell className="font-medium">{SOURCE_PROVIDER_LABELS[p.provider]}</TableCell>
                    <TableCell className="text-right tabular-nums">{p.enabled}/{p.sources}</TableCell>
                    <TableCell className="text-right tabular-nums">{p.runs}</TableCell>
                    <TableCell className="text-right tabular-nums">{pct(p.succeeded + p.partial, p.runs)}</TableCell>
                    <TableCell className="text-right tabular-nums">{pct(p.completeRuns, p.runs)}</TableCell>
                    <TableCell className="text-right tabular-nums">{pct(p.descriptionCompleteRuns, p.runs)}</TableCell>
                    <TableCell className="text-right tabular-nums">{secs(p.avgDurationMs)}</TableCell>
                    <TableCell className="text-xs text-muted-foreground">
                      {p.topErrors.length === 0 ? "none" : p.topErrors.map((e) => `${e.code.replace(/_/g, " ")} ×${e.count}`).join(", ")}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        </section>

        <section aria-label="Job freshness" className="space-y-1 text-sm">
          <h3 className="font-medium">Job freshness</h3>
          <p className="text-muted-foreground">
            {f.active} listed · {f.uncertain} uncertain · {f.suspected_closed} possibly closed · {f.confirmed_closed} closed ({f.closedByRevalidation} confirmed on their own page) · {f.checks24h} page checks in the last 24 hours
          </p>
        </section>

        <section aria-label="Discovery yield" className="space-y-2 text-sm">
          <h3 className="font-medium">Discovery</h3>
          <p className="text-muted-foreground">
            {data.discovery.backlog} candidates waiting{data.discovery.oldestBacklogDays !== null ? ` (oldest ${data.discovery.oldestBacklogDays} days)` : ""} · {data.discovery.credits30d} search credits and {data.discovery.registered30d} registrations in 30 days
            {data.discovery.credits30d > 0 ? ` · ${(data.discovery.registered30d / data.discovery.credits30d).toFixed(2)} registrations per credit` : ""}
          </p>
          {data.discovery.byProvider.length > 0 ? (
            <p className="text-xs text-muted-foreground">
              {data.discovery.byProvider.map((p) => `${SOURCE_PROVIDER_LABELS[p.provider]}: ${p.registered} registered, ${p.pending} to review, ${p.rejected} rejected of ${p.total}`).join(" · ")}
            </p>
          ) : null}
          {data.discovery.queryYield.length > 0 ? (
            <details>
              <summary className="cursor-pointer text-xs">Best-performing search queries</summary>
              <ul className="mt-1 space-y-0.5 text-xs text-muted-foreground">
                {data.discovery.queryYield.map((q) => (
                  <li key={q.text}>
                    <span className="font-mono">{q.text}</span> — {q.verified} verified, {q.registered} registered, {q.credits || q.requests} credits
                  </li>
                ))}
              </ul>
            </details>
          ) : null}
        </section>
      </CardContent>
    </Card>
  );
}
