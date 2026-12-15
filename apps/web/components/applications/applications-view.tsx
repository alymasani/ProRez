"use client";

import { useLayoutEffect, useMemo, useState } from "react";
import { Columns3, FileText, FolderGit2, ListChecks, Mail, Table2 } from "lucide-react";
import { ApplicationDialog } from "@/components/applications/application-dialog";
import { ApplicationQueuePanel } from "@/components/applications/application-queue-panel";
import { EmptyState } from "@/components/states";
import { DemoBadge, StatusBadge } from "@/components/status-badge";
import { Badge } from "@/components/ui/badge";
import { NativeSelect } from "@/components/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import type { ApplicationRow } from "@/lib/applications/rows";
import type { DashboardApplicationQueue } from "@/lib/quick-apply/assist";
import { formatDate } from "@/lib/format";
import { MODE_LABELS, PREPARATION_STATUS, SUBMISSION_STATUS } from "@/lib/labels";
import { PREPARATION_STATUSES, SUBMISSION_STATUSES, type SubmissionStatus } from "@/lib/types";

type SubmissionFilter = SubmissionStatus | "all";

const COL_DOT: Record<string, string> = {
  not_started: "bg-muted-foreground/45",
  queued: "bg-sky-500",
  generating: "bg-indigo-500",
  ready_for_review: "bg-emerald-500",
  failed: "bg-rose-500",
};

export function ApplicationsView({
  rows,
  writable,
  assistQueue = null,
  autofillEnabled = false,
}: {
  rows: ApplicationRow[];
  writable: boolean;
  assistQueue?: DashboardApplicationQueue | null;
  autofillEnabled?: boolean;
}) {
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [submissionFilter, setSubmissionFilter] = useState<SubmissionFilter>("all");
  const queueActionCount = assistQueue
    ? assistQueue.needs_you.length + assistQueue.paused.length + assistQueue.awaiting_approval.length + assistQueue.ready_to_fill.length + assistQueue.review_before_submitting.length
    : 0;

  // Close the dialog if this route is hidden by <Activity> during navigation.
  useLayoutEffect(() => () => setSelectedId(null), []);

  const visible = useMemo(
    () =>
      submissionFilter === "all"
        ? rows
        : rows.filter((r) => r.application.submissionStatus === submissionFilter),
    [rows, submissionFilter],
  );
  const selected = rows.find((r) => r.application.id === selectedId) ?? null;

  return (
    <>
      <Tabs defaultValue="table" className="space-y-4">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex items-center gap-3">
            <TabsList aria-label="Applications view">
              <TabsTrigger value="table">
                <Table2 aria-hidden="true" /> Table
              </TabsTrigger>
              <TabsTrigger value="board">
                <Columns3 aria-hidden="true" /> Board
              </TabsTrigger>
              {assistQueue ? (
                <TabsTrigger value="queue">
                  <ListChecks aria-hidden="true" /> Queue
                  {queueActionCount > 0 ? (
                    <Badge variant="outline" className="ml-1 px-1.5 py-0 font-mono text-[10px] tabular-nums">
                      {queueActionCount}
                    </Badge>
                  ) : null}
                </TabsTrigger>
              ) : null}
            </TabsList>
            <span className="hidden font-mono text-xs text-muted-foreground tabular-nums sm:inline">
              {visible.length} {visible.length === 1 ? "record" : "records"}
            </span>
          </div>
          <div className="flex items-center gap-2">
            <label htmlFor="submission-filter" className="text-xs font-medium whitespace-nowrap text-muted-foreground">
              Submission
            </label>
            <NativeSelect
              id="submission-filter"
              value={submissionFilter}
              onChange={(e) => setSubmissionFilter(e.target.value as SubmissionFilter)}
              className="w-44"
            >
              <option value="all">All statuses</option>
              {SUBMISSION_STATUSES.map((s) => (
                <option key={s} value={s}>
                  {SUBMISSION_STATUS[s].label}
                </option>
              ))}
            </NativeSelect>
          </div>
        </div>

        <TabsContent value="table">
          {visible.length === 0 ? (
            <EmptyState title="No applications with this status" />
          ) : (
            <div className="surface-card overflow-hidden rounded-xl border border-border bg-card">
              <p className="border-b border-border/80 bg-surface-subtle/60 px-3.5 py-2 text-xs text-muted-foreground md:hidden">
                Scroll the table sideways for submission status, dates, and materials — or use the Board view.
              </p>
              <Table scrollLabel="Applications table">
                <TableHeader>
                  <TableRow className="hover:bg-transparent">
                    <TableHead>Company &amp; position</TableHead>
                    <TableHead>Preparation</TableHead>
                    <TableHead>Submission</TableHead>
                    <TableHead>Applied</TableHead>
                    <TableHead>Materials</TableHead>
                    <TableHead className="min-w-48">Notes</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {visible.map((row) => (
                    <TableRow key={row.application.id}>
                      <TableCell className="min-w-56">
                        <button
                          type="button"
                          onClick={() => setSelectedId(row.application.id)}
                          className="group rounded-sm text-left outline-none focus-visible:ring-2 focus-visible:ring-ring/60"
                        >
                          <span className="block font-semibold text-foreground transition-colors group-hover:text-primary group-hover:underline">
                            {row.job?.title ?? "Unknown job"}
                          </span>
                          <span className="block text-xs text-muted-foreground">
                            {row.job?.company} · {MODE_LABELS[row.application.mode]}
                          </span>
                        </button>
                      </TableCell>
                      <TableCell>
                        <StatusBadge meta={PREPARATION_STATUS[row.application.preparationStatus]} />
                      </TableCell>
                      <TableCell>
                        <StatusBadge meta={SUBMISSION_STATUS[row.application.submissionStatus]} />
                      </TableCell>
                      <TableCell className="font-mono text-xs whitespace-nowrap text-muted-foreground tabular-nums">
                        {formatDate(row.application.submittedAt)}
                      </TableCell>
                      <TableCell>
                        <MaterialIcons row={row} />
                      </TableCell>
                      <TableCell className="max-w-64 text-xs text-muted-foreground">
                        <span className="line-clamp-2">{row.application.notes || "—"}</span>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          )}
        </TabsContent>

        <TabsContent value="board">
          <p className="mb-3 text-xs text-muted-foreground">
            Columns show preparation status. Submission status is shown on each card. Drag-and-drop editing arrives in
            a later milestone.
          </p>
          <div className="-mx-4 overflow-x-auto px-4 pb-2 sm:mx-0 sm:px-0">
            <div className="grid auto-cols-[16.5rem] grid-flow-col gap-3">
              {PREPARATION_STATUSES.map((status) => {
                const cards = visible.filter((r) => r.application.preparationStatus === status);
                return (
                  <section
                    key={status}
                    aria-labelledby={`col-${status}`}
                    className="flex flex-col gap-2.5 rounded-xl border border-border/80 bg-surface-subtle/75 p-2.5"
                  >
                    <header className="flex items-center justify-between px-1 py-0.5">
                      <h3 id={`col-${status}`} className="flex items-center gap-2 text-[13px] font-semibold text-foreground">
                        <span
                          className={`size-2 rounded-full ${COL_DOT[status] ?? "bg-muted-foreground/40"}`}
                          aria-hidden="true"
                        />
                        {PREPARATION_STATUS[status].label}
                      </h3>
                      <Badge variant="muted" className="font-mono text-[10.5px] tabular-nums">
                        {cards.length}
                      </Badge>
                    </header>
                    {cards.length === 0 ? (
                      <p className="rounded-lg border border-dashed border-border bg-card/50 px-3 py-7 text-center text-xs text-muted-foreground">
                        Empty
                      </p>
                    ) : (
                      cards.map((row) => (
                        <button
                          key={row.application.id}
                          type="button"
                          onClick={() => setSelectedId(row.application.id)}
                          className="surface-card group space-y-2.5 rounded-lg border border-border bg-card p-3 text-left transition-[border-color,box-shadow] duration-150 outline-none hover:border-primary/45 hover:shadow-sm focus-visible:ring-2 focus-visible:ring-ring/60"
                        >
                          <div>
                            <p className="text-[13.5px] leading-snug font-semibold text-foreground transition-colors group-hover:text-primary">
                              {row.job?.title}
                            </p>
                            <p className="mt-0.5 text-xs text-muted-foreground">{row.job?.company}</p>
                          </div>
                          <div className="flex flex-wrap items-center gap-1.5">
                            <StatusBadge meta={SUBMISSION_STATUS[row.application.submissionStatus]} srPrefix="Submission:" />
                            <DemoBadge when={row.application.isDemo} />
                          </div>
                          <div className="flex items-center justify-between border-t border-border/60 pt-2">
                            <span className="text-[11.5px] text-muted-foreground">{MODE_LABELS[row.application.mode]}</span>
                            <MaterialIcons row={row} />
                          </div>
                        </button>
                      ))
                    )}
                  </section>
                );
              })}
            </div>
          </div>
        </TabsContent>

        {assistQueue ? (
          <TabsContent value="queue">
            <ApplicationQueuePanel queue={assistQueue} autofillEnabled={autofillEnabled} />
          </TabsContent>
        ) : null}
      </Tabs>

      <ApplicationDialog row={selected} writable={writable} onOpenChange={(open) => !open && setSelectedId(null)} />
    </>
  );
}

function MaterialIcons({ row }: { row: ApplicationRow }) {
  const items = [
    { key: "resume", present: row.resume !== null, icon: FileText, label: "Resume" },
    { key: "cover", present: row.coverLetter !== null, icon: Mail, label: "Cover letter" },
    { key: "project", present: row.project !== null, icon: FolderGit2, label: "Project" },
  ];
  return (
    <ul className="flex items-center gap-1.5" aria-label="Linked materials">
      {items.map(({ key, present, icon: Icon, label }) => (
        <li
          key={key}
          title={`${label}: ${present ? "linked" : "none"}`}
          className={`flex size-6 items-center justify-center rounded-md border ${
            present
              ? "border-primary/25 bg-accent/60 text-primary"
              : "border-transparent bg-surface-subtle/60 text-muted-foreground/35"
          }`}
        >
          <Icon className="size-3.5" aria-hidden="true" />
          <span className="sr-only">
            {label}: {present ? "linked" : "none"}
          </span>
        </li>
      ))}
    </ul>
  );
}
