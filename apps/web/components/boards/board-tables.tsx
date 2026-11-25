"use client";

import { Fragment, useId, useState, type ReactNode } from "react";
import { Building, ChevronDown, LoaderCircle, Pencil, RefreshCw, Trash2 } from "lucide-react";
import { Pager } from "@/components/pager";
import { EmptyState } from "@/components/states";
import { DemoBadge, StatusBadge } from "@/components/status-badge";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input, NativeSelect } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { strategyLabel } from "@/components/boards/career-url-importer";
import { BOARD_HEALTH, boardHealth, boardSyncState, formatPollInterval, type BoardSyncState } from "@/lib/boards/health";
import { POLL_INTERVAL } from "@/lib/boards/schema";
import { formatDateTime } from "@/lib/format";
import { SOURCE_PROVIDER_LABELS, type StatusMeta } from "@/lib/labels";
import type { Page } from "@/lib/pagination";
import type { BoardSyncRun, EmployerBoard, EmployerBoardWithRun, SyncHistoryRun } from "@/lib/types";
import { cn } from "@/lib/utils";

export const POLL_OPTIONS = [60, 180, 360, 720, 1440];

export interface BoardRowActions {
  saving: boolean;
  syncingId: string | null;
  pendingId: string | null;
  sync(board: EmployerBoard): void;
  toggle(board: EmployerBoard, enabled: boolean): void;
  remove(board: EmployerBoard): void;
  edit(board: EmployerBoard, values: { employerName: string; pollIntervalMinutes: number }): Promise<string | null>;
}

const RUN_STATUS: Record<Exclude<BoardSyncRun["status"], "running">, StatusMeta> = {
  succeeded: { label: "Succeeded", tone: "success" },
  partial: { label: "Partial", tone: "warning" },
  failed: { label: "Failed", tone: "danger" },
  skipped: { label: "Skipped", tone: "muted" },
};

const SYNC_STATE: Record<BoardSyncState, StatusMeta> = {
  scheduled: { label: "Scheduled", tone: "success" },
  running: { label: "Syncing", tone: "neutral" },
  retrying: { label: "Retrying", tone: "warning" },
  paused: { label: "Paused — needs attention", tone: "danger" },
  disabled: { label: "Not scheduled", tone: "muted" },
  demo: { label: "Demo — not scheduled", tone: "muted" },
};

/** Column definitions shown to the user; they match docs/ats-sync.md accounting. */
export const METRIC_DEFINITIONS =
  "Found: distinct postings the source published in that sync, before ProRez filtering. " +
  "Added: new job records created. Updated: existing jobs whose stored content changed. " +
  "Skipped: postings filtered out as outside Canada or not entry-level. " +
  "Postings already known from another source, unchanged postings and save errors are shown in the details; no posting is counted twice.";

const providerLabel = (p: string) => SOURCE_PROVIDER_LABELS[p as keyof typeof SOURCE_PROVIDER_LABELS] ?? p;

function nextSyncText(board: EmployerBoard): ReactNode {
  if (board.syncing) return "running now";
  if (board.nextSyncAt) return <time dateTime={board.nextSyncAt}>{formatDateTime(board.nextSyncAt)}</time>;
  if (!board.enabled) return "not scheduled (disabled)";
  if (board.isDemo) return "never (demo board)";
  return "paused — fix the board, then disable and re-enable it or sync now";
}

const hasCounts = (run: BoardSyncRun | null): run is BoardSyncRun => !!run && run.status !== "running" && run.status !== "skipped";

function Metric({ value, label, tone }: { value: number | null; label: string; tone?: "danger" }) {
  if (value === null) return <span className="text-muted-foreground" aria-label={`${label}: not available`}>—</span>;
  return <span className={cn("tabular-nums", tone === "danger" && value > 0 && "font-medium text-destructive")} aria-label={`${label}: ${value}`}>{value}</span>;
}

function RunStatus({ run }: { run: BoardSyncRun | null }) {
  if (!run) return <span className="text-muted-foreground">Never synced</span>;
  if (run.status === "running") return <span>Sync in progress ({run.trigger === "scheduled" ? "automatic" : "manual"})…</span>;
  return (
    <div className="space-y-0.5">
      <div className="flex flex-wrap items-center gap-1.5">
        <StatusBadge meta={RUN_STATUS[run.status]} srPrefix="Last sync:" />
        <span className="text-xs text-muted-foreground">{run.trigger === "scheduled" ? "Automatic" : "Manual"}</span>
      </div>
      <div className="text-xs text-muted-foreground"><time dateTime={run.startedAt}>{formatDateTime(run.startedAt)}</time></div>
    </div>
  );
}

/** Full accounting for one run: every primary disposition, then secondary diagnostics and per-posting details. */
export function RunBreakdown({ run }: { run: BoardSyncRun }) {
  if (run.status === "running") return <p className="text-xs text-muted-foreground">This sync is still running.</p>;
  if (run.status === "skipped") return <p className="text-xs text-muted-foreground">Skipped: another sync of this board was already running.</p>;
  const skipReasons = new Map<string, number>();
  for (const d of run.details) if (d.kind === "skipped") skipReasons.set(d.message, (skipReasons.get(d.message) ?? 0) + 1);
  const rows: [string, ReactNode][] = [
    ["Found (published by the source)", run.fetched],
    ["Added (new jobs)", run.created],
    ["Updated (content changed)", run.updated],
    ["Reactivated (listed again)", run.reactivated],
    ["Unchanged", run.unchanged],
    ["Already known from another source", run.duplicate],
    ["Skipped: outside Canada", run.filteredLocation],
    ["Skipped: not entry-level", run.filteredEmploymentType],
    ["Could not be saved", run.ingestErrors],
  ];
  const secondary: [string, ReactNode][] = [
    ["Listing complete", run.complete === null ? "—" : run.complete ? "Yes (absent jobs may be expired)" : "No (nothing is expired)"],
    ["Missing from this complete listing", run.missing],
    ["Marked inactive", run.closed],
    ["Unreadable items (not counted in Found)", run.invalid],
    ["Incomplete descriptions", run.enrichmentIncomplete],
    ["Duration", run.durationMs !== null ? `${(run.durationMs / 1000).toFixed(1)} s` : "—"],
    ["Finished", run.finishedAt ? formatDateTime(run.finishedAt) : "—"],
  ];
  return (
    <div className="space-y-3 text-xs">
      <div className="grid gap-3 sm:grid-cols-2">
        <dl className="grid grid-cols-[1fr_auto] gap-x-4 gap-y-0.5" aria-label="Posting dispositions">
          {rows.map(([k, v]) => (
            <Fragment key={k}><dt className="text-muted-foreground">{k}</dt><dd className="text-right tabular-nums">{v}</dd></Fragment>
          ))}
        </dl>
        <dl className="grid grid-cols-[1fr_auto] gap-x-4 gap-y-0.5" aria-label="Sync diagnostics">
          {secondary.map(([k, v]) => (
            <Fragment key={k}><dt className="text-muted-foreground">{k}</dt><dd className="text-right tabular-nums">{v}</dd></Fragment>
          ))}
        </dl>
      </div>
      {run.errorMessage ? (
        <p className={cn("break-words", run.status === "failed" ? "text-destructive" : "text-amber-700 dark:text-amber-300")}>{run.errorMessage}</p>
      ) : null}
      {skipReasons.size > 0 ? (
        <div>
          <p className="font-medium">Skip reasons</p>
          <ul className="list-disc pl-5">
            {[...skipReasons].sort((a, b) => b[1] - a[1]).map(([message, count]) => <li key={message} className="break-words">{message} ({count})</li>)}
          </ul>
        </div>
      ) : null}
      {run.details.length > 0 ? (
        <details>
          <summary className="cursor-pointer text-muted-foreground">Skipped, warning and error details ({run.details.length})</summary>
          <ul className="mt-1 max-h-48 list-disc space-y-0.5 overflow-auto pl-5">
            {run.details.map((d, i) => (
              <li key={`${d.postingId}-${i}`} className="break-words">
                {d.kind === "error" ? "Error" : d.kind === "warning" ? "Warning" : "Skipped"}
                {d.postingId ? ` ${d.postingId}` : ""}: {d.message}
              </li>
            ))}
          </ul>
        </details>
      ) : null}
      <p className="text-muted-foreground">
        Sync runs store counts and skip/error details per posting; individual added or updated jobs are not recorded per run.
        See a job&apos;s sightings on its page for when each source listed it.
      </p>
    </div>
  );
}

function EditBoardForm({ board, actions, idPrefix }: { board: EmployerBoard; actions: BoardRowActions; idPrefix: string }) {
  const [name, setName] = useState(board.employerName);
  const [poll, setPoll] = useState(board.pollIntervalMinutes);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const options = POLL_OPTIONS.includes(board.pollIntervalMinutes) ? POLL_OPTIONS : [...POLL_OPTIONS, board.pollIntervalMinutes].sort((a, b) => a - b);
  const label = `${board.employerName} ${providerLabel(board.provider)}`;
  return (
    <form
      className="space-y-2"
      aria-label={`Edit ${label} board`}
      onSubmit={async (e) => {
        e.preventDefault();
        setBusy(true);
        setError(await actions.edit(board, { employerName: name, pollIntervalMinutes: poll }));
        setBusy(false);
      }}
    >
      <p className="font-medium">Edit board</p>
      <div className="grid gap-2 sm:grid-cols-[minmax(0,1fr)_auto_auto] sm:items-end">
        <label className="grid gap-1" htmlFor={`${idPrefix}-name`}>
          Display name
          <Input id={`${idPrefix}-name`} value={name} maxLength={120} onChange={(e) => setName(e.target.value)} disabled={!actions.saving || busy} />
        </label>
        <label className="grid gap-1" htmlFor={`${idPrefix}-poll`}>
          Check every
          <NativeSelect id={`${idPrefix}-poll`} value={poll} onChange={(e) => setPoll(Number(e.target.value))} disabled={!actions.saving || busy}>
            {options.map((m) => <option key={m} value={m}>{formatPollInterval(m).replace("every ", "")}</option>)}
          </NativeSelect>
        </label>
        <Button type="submit" size="sm" disabled={!actions.saving || busy || (name.trim() === board.employerName && poll === board.pollIntervalMinutes)}>
          {busy ? <LoaderCircle className="animate-spin" /> : <Pencil />} Save changes
        </Button>
      </div>
      {error ? <p role="alert" className="text-destructive">{error}</p> : null}
      <p className="text-muted-foreground">
        Provider, identifier, region and URL identify the source and cannot be changed: job sightings and sync history depend on them.
        To follow a different source, register it as a new board. Allowed interval: {POLL_INTERVAL.min} minutes to 7 days.
      </p>
    </form>
  );
}

function BoardDetails({ board, actions, idPrefix }: { board: EmployerBoardWithRun; actions: BoardRowActions; idPrefix: string }) {
  return (
    <div className="grid gap-4 text-xs lg:grid-cols-2">
      <div className="min-w-0 space-y-1">
        <p className="font-medium">Source</p>
        <div><span className="text-muted-foreground">Provider:</span> {providerLabel(board.provider)}{board.region === "eu" ? " (EU region)" : ""}</div>
        <div className="break-all"><span className="text-muted-foreground">Identifier:</span> <span className="font-mono">{board.boardToken}</span></div>
        <div className="break-all"><span className="text-muted-foreground">URL:</span>{" "}
          <a href={board.boardUrl} target="_blank" rel="noopener noreferrer" className="font-mono text-primary underline-offset-4 hover:underline">{board.boardUrl}</a>
        </div>
        {board.companyDomain ? <div><span className="text-muted-foreground">Verified site:</span> {board.companyDomain}</div> : null}
        {board.extractionStrategy ? <div><span className="text-muted-foreground">Extraction:</span> {strategyLabel(board.extractionStrategy)}</div> : null}
        <div><span className="text-muted-foreground">Origin:</span> {board.origin === "discovered" ? "Board discovery" : "Added by you"}</div>
        <p className="pt-2 font-medium">Schedule</p>
        <div>Next sync: {nextSyncText(board)}</div>
        <div>Last success: {board.lastSuccessAt ? formatDateTime(board.lastSuccessAt) : "never"}</div>
        <div>Last checked: {board.lastCheckedAt ? formatDateTime(board.lastCheckedAt) : "never"}</div>
        {board.provider === "company_site" || board.provider === "workday" ? (
          <div>Last complete listing: {board.lastCompleteSnapshotAt ? formatDateTime(board.lastCompleteSnapshotAt) : "never (jobs are not expired)"}</div>
        ) : null}
        <div>Active jobs: <span className="font-medium text-foreground">{board.activeJobCount}</span> · {formatPollInterval(board.pollIntervalMinutes)}</div>
        {board.lastErrorMessage ? (
          <p className={cn("break-words pt-1", board.lastErrorCode === "incomplete" ? "text-amber-700 dark:text-amber-300" : "text-destructive")}>
            {board.lastErrorCode === "incomplete" ? "Last sync incomplete" : `${board.consecutiveFailures} failure${board.consecutiveFailures === 1 ? "" : "s"}`}: {board.lastErrorMessage}
          </p>
        ) : null}
      </div>
      <div className="min-w-0 space-y-4">
        <div>
          <p className="mb-1 font-medium">Latest sync</p>
          {board.latestRun ? <RunBreakdown run={board.latestRun} /> : <p className="text-muted-foreground">Never synced.</p>}
        </div>
        {board.isDemo ? null : <EditBoardForm board={board} actions={actions} idPrefix={idPrefix} />}
      </div>
    </div>
  );
}

function BoardActions({ board, actions, compact = false }: { board: EmployerBoard; actions: BoardRowActions; compact?: boolean }) {
  if (!actions.saving) return null;
  const label = `${board.employerName} ${providerLabel(board.provider)}`;
  return (
    <div className="flex items-center justify-end gap-1">
      <Button
        type="button"
        variant="outline"
        size="sm"
        disabled={!board.enabled || actions.syncingId !== null}
        onClick={() => actions.sync(board)}
        aria-label={`Sync ${label} board now`}
        title={board.enabled ? "Sync now" : "Enable the board to sync it"}
      >
        {actions.syncingId === board.id ? <LoaderCircle className="animate-spin" /> : <RefreshCw />}
        <span className={compact ? "" : "sr-only 2xl:not-sr-only"}>{actions.syncingId === board.id ? "Syncing…" : "Sync now"}</span>
      </Button>
      <Button
        type="button"
        variant="ghost"
        size="icon-sm"
        disabled={actions.pendingId === board.id}
        onClick={() => actions.remove(board)}
        aria-label={`Remove ${label} board`}
        title="Remove"
      >
        <Trash2 />
      </Button>
    </div>
  );
}

function EnabledSwitch({ board, actions, id }: { board: EmployerBoard; actions: BoardRowActions; id: string }) {
  return (
    <Switch
      id={id}
      checked={board.enabled}
      disabled={!actions.saving || actions.pendingId === board.id}
      onCheckedChange={(checked) => actions.toggle(board, checked)}
      aria-label={`${board.employerName} ${providerLabel(board.provider)} enabled`}
    />
  );
}

function BoardIdentity({ board }: { board: EmployerBoard }) {
  return (
    <div className="min-w-0">
      <div className="flex min-w-0 items-center gap-1.5 font-medium">
        <span className="truncate" title={board.employerName}>{board.employerName}</span>
        <DemoBadge when={board.isDemo} />
      </div>
      <div className="flex flex-wrap items-center gap-1 pt-0.5">
        <Badge variant="secondary">{providerLabel(board.provider)}</Badge>
        {board.origin === "discovered" ? <Badge variant="info">Discovered</Badge> : null}
        {board.region === "eu" ? <Badge variant="outline">EU</Badge> : null}
      </div>
      <div className="truncate pt-0.5 font-mono text-xs text-muted-foreground" title={board.boardUrl}>{board.boardToken}</div>
      {board.companyDomain ? <div className="truncate text-xs text-muted-foreground" title={board.companyDomain}>Verified site: {board.companyDomain}</div> : null}
    </div>
  );
}

function BoardStatus({ board, actions, switchId }: { board: EmployerBoard; actions: BoardRowActions; switchId: string }) {
  return (
    <div className="space-y-1">
      <div className="flex items-center gap-2">
        <EnabledSwitch board={board} actions={actions} id={switchId} />
        <StatusBadge meta={BOARD_HEALTH[boardHealth(board)]} srPrefix="Health:" />
      </div>
      <StatusBadge meta={SYNC_STATE[boardSyncState({ ...board, running: board.syncing })]} srPrefix="Automatic sync:" />
      {board.lastErrorMessage && board.lastErrorCode !== "incomplete" ? (
        <p className="truncate text-xs text-destructive" title={board.lastErrorMessage}>
          {board.consecutiveFailures} failure{board.consecutiveFailures === 1 ? "" : "s"}: {board.lastErrorMessage}
        </p>
      ) : board.lastErrorCode === "incomplete" ? (
        <p className="truncate text-xs text-amber-700 dark:text-amber-300" title={board.lastErrorMessage ?? undefined}>Last sync incomplete</p>
      ) : null}
    </div>
  );
}

const METRIC_COLS: { key: "fetched" | "created" | "updated" | "skipped" | "errorCount"; label: string; danger?: boolean }[] = [
  { key: "fetched", label: "Found" },
  { key: "created", label: "Added" },
  { key: "updated", label: "Updated" },
  { key: "skipped", label: "Skipped" },
  { key: "errorCount", label: "Errors", danger: true },
];

export function RegisteredBoardsCard({ data, actions }: { data: Page<EmployerBoardWithRun>; actions: BoardRowActions }) {
  const [open, setOpen] = useState<string | null>(null);
  const uid = useId();
  return (
    <Card>
      <CardHeader>
        <CardTitle>Registered boards</CardTitle>
        <CardDescription>
          Enabled boards are synced automatically by the background worker (<code className="text-xs">npm run worker</code>) at their
          check interval; <span className="font-medium">Sync now</span> runs one immediately. Only Canadian internship, co-op, new-grad and
          junior postings are imported. Counts are from each board&apos;s latest sync.
        </CardDescription>
      </CardHeader>
      <CardContent>
        <details className="mb-3 text-xs text-muted-foreground">
          <summary className="cursor-pointer">What the numbers mean</summary>
          <p className="pt-1">{METRIC_DEFINITIONS}</p>
        </details>
        {data.total === 0 ? (
          <EmptyState icon={Building} title="No boards registered" description="Add an employer's board below." />
        ) : (
          <>
            {/* Desktop: fixed-layout table that always fits its container (no horizontal scrolling). */}
            <div className="hidden rounded-lg border xl:block">
              <table className="w-full table-fixed text-sm" aria-label="Registered boards">
                <colgroup>
                  <col />
                  <col className="w-48" />
                  <col className="w-40" />
                  {METRIC_COLS.map((c) => <col key={c.key} className="w-[4.75rem]" />)}
                  <col className="w-32 2xl:w-40" />
                </colgroup>
                <thead className="border-b bg-muted/40 text-xs text-muted-foreground">
                  <tr>
                    <th scope="col" className="px-3 py-2 text-left font-medium">Employer</th>
                    <th scope="col" className="px-3 py-2 text-left font-medium">Status</th>
                    <th scope="col" className="px-3 py-2 text-left font-medium">Last sync</th>
                    {METRIC_COLS.map((c) => <th key={c.key} scope="col" className="px-2 py-2 text-right font-medium">{c.label}</th>)}
                    <th scope="col" className="px-3 py-2 text-right font-medium"><span className="sr-only">Actions</span></th>
                  </tr>
                </thead>
                <tbody>
                  {data.items.map((board) => {
                    const run = board.latestRun;
                    const expanded = open === board.id;
                    const detailsId = `${uid}-details-${board.id}`;
                    return (
                      <Fragment key={board.id}>
                        <tr className="border-b align-top last:border-0 hover:bg-muted/30">
                          <td className="px-3 py-2.5"><BoardIdentity board={board} /></td>
                          <td className="px-3 py-2.5"><BoardStatus board={board} actions={actions} switchId={`${uid}-t-${board.id}`} /></td>
                          <td className="px-3 py-2.5"><RunStatus run={run} /></td>
                          {METRIC_COLS.map((c) => (
                            <td key={c.key} className="px-2 py-2.5 text-right">
                              <Metric value={hasCounts(run) ? run[c.key] : null} label={c.label} tone={c.danger ? "danger" : undefined} />
                            </td>
                          ))}
                          <td className="px-3 py-2.5">
                            <div className="flex items-center justify-end gap-1">
                              <BoardActions board={board} actions={actions} />
                              <Button
                                type="button"
                                variant="ghost"
                                size="icon-sm"
                                aria-expanded={expanded}
                                aria-controls={detailsId}
                                aria-label={`${expanded ? "Hide" : "Show"} details for ${board.employerName} ${providerLabel(board.provider)}`}
                                title="Details"
                                onClick={() => setOpen(expanded ? null : board.id)}
                              >
                                <ChevronDown className={cn("transition-transform", expanded && "rotate-180")} />
                              </Button>
                            </div>
                          </td>
                        </tr>
                        {expanded ? (
                          <tr id={detailsId} className="border-b bg-muted/20 last:border-0">
                            <td colSpan={4 + METRIC_COLS.length} className="px-3 py-3">
                              <BoardDetails board={board} actions={actions} idPrefix={`${uid}-te-${board.id}`} />
                            </td>
                          </tr>
                        ) : null}
                      </Fragment>
                    );
                  })}
                </tbody>
              </table>
            </div>

            {/* Below 1280px: stacked cards, no table. */}
            <ul className="space-y-3 xl:hidden" aria-label="Registered boards">
              {data.items.map((board) => {
                const run = board.latestRun;
                return (
                  <li key={board.id} className="rounded-lg border p-3">
                    <div className="flex items-start justify-between gap-2">
                      <BoardIdentity board={board} />
                      <BoardActions board={board} actions={actions} compact />
                    </div>
                    <div className="mt-2 grid gap-2 sm:grid-cols-2">
                      <BoardStatus board={board} actions={actions} switchId={`${uid}-c-${board.id}`} />
                      <RunStatus run={run} />
                    </div>
                    <dl className="mt-2 grid grid-cols-5 gap-1 rounded-md bg-muted/40 p-2 text-center text-xs">
                      {METRIC_COLS.map((c) => (
                        <div key={c.key} className="min-w-0">
                          <dt className="truncate text-muted-foreground">{c.label}</dt>
                          <dd className="font-medium"><Metric value={hasCounts(run) ? run[c.key] : null} label={c.label} tone={c.danger ? "danger" : undefined} /></dd>
                        </div>
                      ))}
                    </dl>
                    <details className="mt-2">
                      <summary className="cursor-pointer text-xs text-muted-foreground">Details, latest sync and edit</summary>
                      <div className="pt-2"><BoardDetails board={board} actions={actions} idPrefix={`${uid}-ce-${board.id}`} /></div>
                    </details>
                  </li>
                );
              })}
            </ul>
            <Pager param="boardsPage" page={data.page} pages={data.pages} total={data.total} pageSize={data.pageSize} noun="boards" label="Registered board pages" />
          </>
        )}
      </CardContent>
    </Card>
  );
}

export function SyncHistoryCard({ data }: { data: Page<SyncHistoryRun> }) {
  const [open, setOpen] = useState<string | null>(null);
  const uid = useId();
  if (data.total === 0) return null;
  const name = (run: SyncHistoryRun) => `${run.employerName} (${providerLabel(run.provider)})`;
  const duration = (run: BoardSyncRun) => (run.durationMs !== null ? `${(run.durationMs / 1000).toFixed(1)} s` : "—");
  return (
    <Card>
      <CardHeader>
        <CardTitle>Sync history</CardTitle>
        <CardDescription>
          Manual and automatic syncs of all boards, newest first. A posting is marked inactive only after two consecutive complete syncs no
          longer list it. Times are shown in your local time zone.
        </CardDescription>
      </CardHeader>
      <CardContent>
        <div className="hidden rounded-lg border xl:block">
          <table className="w-full table-fixed text-sm" aria-label="Sync history">
            <colgroup>
              <col />
              <col className="w-52" />
              <col className="w-20" />
              <col className="w-36" />
              {METRIC_COLS.map((c) => <col key={c.key} className="w-[4.75rem]" />)}
              <col className="w-12" />
            </colgroup>
            <thead className="border-b bg-muted/40 text-xs text-muted-foreground">
              <tr>
                <th scope="col" className="px-3 py-2 text-left font-medium">Source</th>
                <th scope="col" className="px-3 py-2 text-left font-medium">Started</th>
                <th scope="col" className="px-2 py-2 text-right font-medium">Duration</th>
                <th scope="col" className="px-3 py-2 text-left font-medium">Status</th>
                {METRIC_COLS.map((c) => <th key={c.key} scope="col" className="px-2 py-2 text-right font-medium">{c.label}</th>)}
                <th scope="col" className="px-2 py-2"><span className="sr-only">Details</span></th>
              </tr>
            </thead>
            <tbody>
              {data.items.map((run) => {
                const expanded = open === run.id;
                const detailsId = `${uid}-run-${run.id}`;
                return (
                  <Fragment key={run.id}>
                    <tr className="border-b align-top last:border-0 hover:bg-muted/30">
                      <td className="truncate px-3 py-2.5 font-medium" title={name(run)}>{name(run)}</td>
                      <td className="px-3 py-2.5 text-xs text-muted-foreground"><time dateTime={run.startedAt}>{formatDateTime(run.startedAt)}</time></td>
                      <td className="px-2 py-2.5 text-right text-xs tabular-nums">{duration(run)}</td>
                      <td className="px-3 py-2.5">
                        {run.status === "running" ? <span className="text-xs">Running…</span> : <StatusBadge meta={RUN_STATUS[run.status]} srPrefix="Sync:" />}
                        <div className="text-xs text-muted-foreground">{run.trigger === "scheduled" ? "Automatic" : "Manual"}</div>
                      </td>
                      {METRIC_COLS.map((c) => (
                        <td key={c.key} className="px-2 py-2.5 text-right">
                          <Metric value={hasCounts(run) ? run[c.key] : null} label={c.label} tone={c.danger ? "danger" : undefined} />
                        </td>
                      ))}
                      <td className="px-2 py-2.5 text-right">
                        <Button type="button" variant="ghost" size="icon-sm" aria-expanded={expanded} aria-controls={detailsId}
                          aria-label={`${expanded ? "Hide" : "Show"} details for the ${name(run)} sync of ${formatDateTime(run.startedAt)}`}
                          onClick={() => setOpen(expanded ? null : run.id)}>
                          <ChevronDown className={cn("transition-transform", expanded && "rotate-180")} />
                        </Button>
                      </td>
                    </tr>
                    {run.errorMessage && !expanded ? (
                      <tr className="border-b last:border-0">
                        <td colSpan={5 + METRIC_COLS.length} className={cn("truncate px-3 pb-2 text-xs", run.status === "failed" ? "text-destructive" : "text-amber-700 dark:text-amber-300")} title={run.errorMessage}>
                          {run.errorMessage}
                        </td>
                      </tr>
                    ) : null}
                    {expanded ? (
                      <tr id={detailsId} className="border-b bg-muted/20 last:border-0">
                        <td colSpan={5 + METRIC_COLS.length} className="px-3 py-3"><RunBreakdown run={run} /></td>
                      </tr>
                    ) : null}
                  </Fragment>
                );
              })}
            </tbody>
          </table>
        </div>

        <ul className="space-y-3 xl:hidden" aria-label="Sync history">
          {data.items.map((run) => (
            <li key={run.id} className="rounded-lg border p-3 text-sm">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="min-w-0 truncate font-medium" title={name(run)}>{name(run)}</span>
                {run.status === "running" ? <span className="text-xs">Running…</span> : <StatusBadge meta={RUN_STATUS[run.status]} srPrefix="Sync:" />}
              </div>
              <div className="text-xs text-muted-foreground">
                {run.trigger === "scheduled" ? "Automatic" : "Manual"} · <time dateTime={run.startedAt}>{formatDateTime(run.startedAt)}</time> · {duration(run)}
              </div>
              <dl className="mt-2 grid grid-cols-5 gap-1 rounded-md bg-muted/40 p-2 text-center text-xs">
                {METRIC_COLS.map((c) => (
                  <div key={c.key} className="min-w-0">
                    <dt className="truncate text-muted-foreground">{c.label}</dt>
                    <dd className="font-medium"><Metric value={hasCounts(run) ? run[c.key] : null} label={c.label} tone={c.danger ? "danger" : undefined} /></dd>
                  </div>
                ))}
              </dl>
              <details className="mt-2">
                <summary className="cursor-pointer text-xs text-muted-foreground">Sync details</summary>
                <div className="pt-2"><RunBreakdown run={run} /></div>
              </details>
            </li>
          ))}
        </ul>
        <Pager param="runsPage" page={data.page} pages={data.pages} total={data.total} pageSize={data.pageSize} noun="syncs" label="Sync history pages" />
      </CardContent>
    </Card>
  );
}

