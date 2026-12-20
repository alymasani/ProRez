"use client";

import { useState, useTransition } from "react";
import { Gauge, LoaderCircle, Play } from "lucide-react";
import { resumeSourceAction } from "@/app/boards/actions";
import { Button } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { SOURCE_PROVIDER_LABELS } from "@/lib/labels";
import type { DayOutcome, GovernedSourcesView } from "@/lib/monitoring/source-traffic";

const STATE_LABEL: Record<string, string> = { healthy: "Healthy", degraded: "Degraded", blocked: "Blocked", recovering: "Recovering", manual_only: "Manual only", unknown: "Not yet synced" };
const STATE_TONE: Record<string, string> = {
  healthy: "border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300",
  degraded: "border-amber-500/30 bg-amber-500/10 text-amber-700 dark:text-amber-300",
  blocked: "border-rose-500/30 bg-rose-500/10 text-rose-700 dark:text-rose-300",
  recovering: "border-indigo-500/30 bg-indigo-500/10 text-indigo-700 dark:text-indigo-300",
  manual_only: "border-border bg-surface-subtle text-muted-foreground",
  unknown: "border-border bg-surface-subtle text-muted-foreground",
};
const DAY_TONE: Record<DayOutcome, string> = { ok: "bg-emerald-500/70", challenge: "bg-rose-500/70", failed: "bg-amber-500/70", skipped: "bg-muted-foreground/25", none: "bg-border/60" };
const DAY_LABEL: Record<DayOutcome, string> = { ok: "synced", challenge: "bot challenge", failed: "failed", skipped: "skipped (cooldown, budget or busy)", none: "no sync" };

const when = (iso: string | null) => (iso ? new Date(iso).toLocaleString(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" }) : "—");

/** Governed sources (source traffic policy): state, budget and a 14-day strip per source. */
export function GovernedSources({ view, saving }: { view: GovernedSourcesView; saving: { enabled: boolean; reason: string | null } }) {
  const [pending, start] = useTransition();
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  return (
    <section aria-label="Traffic-managed sources" className="space-y-2.5">
      <h3 className="flex items-center gap-1.5 text-xs font-semibold tracking-[0.06em] text-muted-foreground uppercase">
        <Gauge className="size-3.5 text-primary" aria-hidden="true" /> Traffic-managed sources
      </h3>
      <div className="flex flex-wrap gap-2 text-[12px]">
        {view.providers.map((p) => (
          <span key={p.provider} className="rounded-md border border-border/80 bg-surface-subtle/50 px-2.5 py-1.5 text-muted-foreground">
            <span className="font-semibold text-foreground">{SOURCE_PROVIDER_LABELS[p.provider]}</span>: {p.usedToday}/{p.budget} requests today (UTC) · {p.syncsPerDay} syncs/day per healthy source · ≥{p.minRequestGapMs / 1000} s between requests · {p.cooldownHours} h cooldown after a challenge
            {p.slotHeld ? " · syncing now" : ""}
          </span>
        ))}
        <span className="rounded-md border border-border/80 px-2.5 py-1.5 text-muted-foreground">
          {(["healthy", "recovering", "degraded", "blocked", "manual_only", "unknown"] as const).filter((s) => view.states[s] > 0).map((s) => `${view.states[s]} ${STATE_LABEL[s].toLowerCase()}`).join(" · ")}
        </span>
      </div>
      <div className="overflow-x-auto rounded-lg border border-border">
        <Table>
          <TableHeader>
            <TableRow className="hover:bg-transparent">
              <TableHead>Source</TableHead>
              <TableHead>State</TableHead>
              <TableHead>Last success</TableHead>
              <TableHead>Last failure</TableHead>
              <TableHead>Next allowed sync</TableHead>
              <TableHead className="text-right">Failures</TableHead>
              <TableHead className="text-right">Requests today / 14 d</TableHead>
              <TableHead className="text-right">New jobs 14 d</TableHead>
              <TableHead className="text-right" title="Eligible postings seen per 100 requests, last 14 days">Efficiency</TableHead>
              <TableHead>Last 14 days</TableHead>
              <TableHead />
            </TableRow>
          </TableHeader>
          <TableBody>
            {view.sources.map((s) => {
              const st = s.state ?? "unknown";
              return (
                <TableRow key={s.boardId} className={s.enabled ? undefined : "opacity-60"}>
                  <TableCell className="max-w-[14rem]">
                    <span className="font-medium text-foreground">{s.employerName}</span>
                    {s.reason ? <span className="mt-0.5 block text-[11px] leading-snug text-muted-foreground">{s.reason}</span> : null}
                  </TableCell>
                  <TableCell>
                    <span className={`inline-block rounded-md border px-1.5 py-0.5 text-[11px] font-semibold ${STATE_TONE[st]}`}>{STATE_LABEL[st]}</span>
                    {s.stateSince ? <span className="mt-0.5 block text-[11px] text-muted-foreground">since {when(s.stateSince)}</span> : null}
                  </TableCell>
                  <TableCell className="text-xs tabular-nums">{when(s.lastSuccessAt)}</TableCell>
                  <TableCell className="max-w-[12rem] text-xs">
                    {when(s.lastFailureAt)}
                    {s.lastFailureCode && s.lastFailureCode !== "incomplete" ? <span className="block text-[11px] text-muted-foreground">{s.lastFailureCode.replace(/_/g, " ")}</span> : null}
                  </TableCell>
                  <TableCell className="text-xs tabular-nums">{s.state === "manual_only" ? "manual only" : when(s.nextSyncAt)}</TableCell>
                  <TableCell className="text-right font-mono text-xs tabular-nums">{s.consecutiveFailures}</TableCell>
                  <TableCell className="text-right font-mono text-xs tabular-nums">{s.requestsToday} / {s.requests14d}</TableCell>
                  <TableCell className="text-right font-mono text-xs tabular-nums">{s.newJobs14d}</TableCell>
                  <TableCell className="text-right font-mono text-xs tabular-nums">{s.requests14d > 0 ? (s.eligible14d / s.requests14d * 100).toFixed(0) : "—"}</TableCell>
                  <TableCell>
                    <span className="flex gap-0.5" role="img" aria-label={s.days.map((d) => `${d.day}: ${DAY_LABEL[d.outcome]}`).join("; ")}>
                      {s.days.map((d) => (
                        <span key={d.day} title={`${d.day}: ${DAY_LABEL[d.outcome]}${d.requests ? `, ${d.requests} requests` : ""}`} className={`h-4 w-1.5 rounded-sm ${DAY_TONE[d.outcome]}`} />
                      ))}
                    </span>
                  </TableCell>
                  <TableCell>
                    {s.state === "manual_only" ? (
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={!saving.enabled || pending}
                        title={saving.enabled ? "One limited probe now, then daily limited syncs until it is healthy" : (saving.reason ?? undefined)}
                        onClick={() => {
                          setBusy(s.boardId);
                          start(async () => {
                            const r = await resumeSourceAction(s.boardId);
                            setNotice(r.ok ? `${s.employerName}: resumed; the worker runs one limited probe shortly.` : r.message);
                            setBusy(null);
                          });
                        }}
                      >
                        {busy === s.boardId ? <LoaderCircle className="animate-spin" /> : <Play />} Resume
                      </Button>
                    ) : null}
                  </TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      </div>
      {notice ? <p role="status" className="text-xs text-foreground">{notice}</p> : null}
      <p className="text-[11px] text-muted-foreground">
        Green: synced · red: bot challenge · amber: failed · grey: skipped. A challenged source is never worked around: it waits out its cooldown, then gets one limited probe a day until two succeed.
      </p>
    </section>
  );
}
