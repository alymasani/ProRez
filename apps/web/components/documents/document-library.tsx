"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import { Download, FileText, Mail, Search, SearchX } from "lucide-react";
import { FutureAction } from "@/components/future-action";
import { EmptyState } from "@/components/states";
import { DemoBadge, StatusBadge } from "@/components/status-badge";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardFooter, CardHeader } from "@/components/ui/card";
import { Input, NativeSelect } from "@/components/ui/input";
import { formatDate } from "@/lib/format";
import { GENERATION_STATUS } from "@/lib/labels";
import type { DocumentArtifact, GenerationStatus } from "@/lib/types";

export interface DocumentItem {
  artifact: DocumentArtifact;
  /** Display info for the associated job, resolved on the server. */
  job: { id: string; title: string; company: string } | null;
}

type StatusFilter = GenerationStatus | "all";

export function DocumentLibrary({ items, noun }: { items: DocumentItem[]; noun: string }) {
  const [query, setQuery] = useState("");
  const [status, setStatus] = useState<StatusFilter>("all");

  const visible = useMemo(() => {
    const q = query.trim().toLowerCase();
    return items
      .filter(({ artifact }) => status === "all" || artifact.generationStatus === status)
      .filter(({ artifact, job }) =>
        !q
          ? true
          : [artifact.title, artifact.version, job?.company ?? "", job?.title ?? ""].join(" ").toLowerCase().includes(q),
      )
      .sort((a, b) => b.artifact.createdAt.localeCompare(a.artifact.createdAt));
  }, [items, query, status]);

  return (
    <div className="space-y-4">
      <div className="surface-card flex flex-col gap-2.5 rounded-xl border border-border bg-card p-3 sm:flex-row sm:items-center">
        <div className="relative flex-1">
          <Search
            className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground"
            aria-hidden="true"
          />
          <Input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={`Search ${noun}s by title, company, or version`}
            aria-label={`Search ${noun}s`}
            className="border-transparent bg-surface-subtle/70 pl-9 shadow-none hover:border-border focus-visible:bg-card"
          />
        </div>
        <label htmlFor="doc-status" className="sr-only">
          Generation status
        </label>
        <NativeSelect
          id="doc-status"
          value={status}
          onChange={(e) => setStatus(e.target.value as StatusFilter)}
          className="sm:w-48"
        >
          <option value="all">All statuses</option>
          {(Object.keys(GENERATION_STATUS) as GenerationStatus[]).map((s) => (
            <option key={s} value={s}>
              {GENERATION_STATUS[s].label}
            </option>
          ))}
        </NativeSelect>
      </div>

      <p className="px-0.5 text-[13px] text-muted-foreground tabular-nums" aria-live="polite">
        <span className="font-mono font-semibold text-foreground">{visible.length}</span> of {items.length} demo {noun}s
      </p>

      {visible.length === 0 ? (
        <EmptyState icon={SearchX} title={`No ${noun}s match`} description="Try a different search or status." />
      ) : (
        <ul className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-3">
          {visible.map((item) => (
            <li key={item.artifact.id}>
              <DocumentCard item={item} />
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function DocumentCard({ item }: { item: DocumentItem }) {
  const { artifact, job } = item;
  const Icon = artifact.kind === "resume" ? FileText : Mail;
  const meta =
    artifact.kind === "resume"
      ? artifact.pageCount !== null
        ? `${artifact.pageCount} page${artifact.pageCount === 1 ? "" : "s"}`
        : null
      : [artifact.wordCount !== null ? `${artifact.wordCount} words` : null, `${artifact.tone} tone`]
          .filter(Boolean)
          .join(" · ");

  return (
    <Card className="h-full gap-4 transition-[border-color,box-shadow] duration-150 hover:border-foreground/20 hover:shadow-sm">
      <CardHeader className="grid-cols-[auto_1fr] gap-x-3">
        <span className="row-span-2 flex size-9 items-center justify-center rounded-lg border border-primary/20 bg-accent/65 text-primary">
          <Icon className="size-4" aria-hidden="true" />
        </span>
        <h3 className="text-[14.5px] leading-snug font-semibold tracking-[-0.01em] text-foreground">
          {artifact.title}
        </h3>
        <p className="text-xs text-muted-foreground">
          <span className="rounded bg-surface-subtle px-1 py-0.5 font-mono text-[11px]">{artifact.version}</span> · Created{" "}
          <time className="font-mono text-[11px]" dateTime={artifact.createdAt}>
            {formatDate(artifact.createdAt)}
          </time>
        </p>
      </CardHeader>
      <CardContent className="flex-1 space-y-3">
        <div className="flex flex-wrap items-center gap-1.5">
          <StatusBadge meta={GENERATION_STATUS[artifact.generationStatus]} srPrefix="Generation status:" />
          <DemoBadge when={artifact.isDemo} />
        </div>
        <dl className="space-y-2 text-[13px]">
          <div>
            <dt className="text-[10.5px] font-semibold tracking-[0.06em] text-muted-foreground uppercase">
              Associated job
            </dt>
            <dd className="mt-0.5">
              {job ? (
                <Link href={`/jobs/${job.id}`} className="font-medium text-foreground underline-offset-2 hover:text-primary hover:underline">
                  {job.company} — {job.title}
                </Link>
              ) : (
                <span className="text-muted-foreground">Base document (no job)</span>
              )}
            </dd>
          </div>
          <div>
            <dt className="text-[10.5px] font-semibold tracking-[0.06em] text-muted-foreground uppercase">
              Template
            </dt>
            <dd className="mt-0.5 text-foreground">
              {artifact.baseTemplate}
              {meta ? <span className="text-muted-foreground"> · {meta}</span> : null}
            </dd>
          </div>
        </dl>
        {artifact.kind === "resume" && artifact.highlightedSkills.length > 0 ? (
          <ul className="flex flex-wrap gap-1 pt-0.5" aria-label="Highlighted skills">
            {artifact.highlightedSkills.map((s) => (
              <li key={s}>
                <Badge variant="secondary">{s}</Badge>
              </li>
            ))}
          </ul>
        ) : null}
      </CardContent>
      <CardFooter className="border-t border-border/70 pt-3.5">
        <FutureAction reason="Downloads become available once documents are generated in a later milestone">
          <Download /> Download
        </FutureAction>
      </CardFooter>
    </Card>
  );
}
