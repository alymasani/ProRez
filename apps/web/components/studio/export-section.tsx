"use client";

import type { ReactNode } from "react";
import { ChevronDown, Download } from "lucide-react";
import { ActionForm } from "@/components/action-form";
import { studioAction } from "@/app/jobs/[jobId]/apply/actions";
import type { Workspace } from "@/lib/studio/load";
import { Hidden } from "./bits";
import { ExportFormatChoice, TemplateFiles } from "./template-context";

/** A collapsible step in the rail. Quiet by default; `tone` marks the one that needs attention. */
export function RailSection({
  title,
  hint,
  open,
  tone,
  children,
}: {
  title: string;
  hint?: ReactNode;
  open?: boolean;
  tone?: "attention";
  children: ReactNode;
}) {
  return (
    <details
      open={open}
      className={`group border-b border-border/80 py-3.5 last:border-b-0 ${
        tone === "attention"
          ? "rounded-lg border border-amber-600/30 bg-amber-500/[0.06] px-3"
          : ""
      }`}
    >
      <summary className="flex cursor-pointer list-none items-start justify-between gap-3 rounded-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring [&::-webkit-details-marker]:hidden">
        <span>
          <span className="block text-[13.5px] font-semibold leading-5 text-foreground">{title}</span>
          {hint ? <span className="mt-0.5 block text-xs leading-4 text-muted-foreground">{hint}</span> : null}
        </span>
        <ChevronDown
          aria-hidden="true"
          className="mt-0.5 size-4 shrink-0 text-muted-foreground transition-transform duration-150 group-open:rotate-180 motion-reduce:transition-none"
        />
      </summary>
      <div className="mt-3.5 space-y-3.5">{children}</div>
    </details>
  );
}

export function ExportSection({ ws, kind }: { ws: Workspace; kind: "resume" | "cover_letter" }) {
  const v = kind === "resume" ? ws.resume : ws.letter;
  if (!v || !ws.app) return null;
  const files = ws.exports.filter((e) => e.meta.artifactId === v.row.id);
  const checks = kind === "resume" ? ws.resumeExport : ws.letterExport;
  // For an approved version this is its approval snapshot (or the legacy layout for pre-M13 approvals).
  const approvedFmt = kind === "resume" ? ws.format.resume : ws.format.letter;
  return (
    <RailSection
      open={!!v.row.approvedAt}
      title="Download"
      hint="PDF with selectable text, and an editable DOCX, of the approved version in its approved format."
    >
      {!v.row.approvedAt ? (
        <p className="rounded-md border border-dashed border-border bg-surface-subtle/50 px-3 py-2 text-xs text-muted-foreground">
          Approve this version to export it.
        </p>
      ) : (
        <TemplateFiles
          files={files.map((f) => ({
            id: f.id,
            formatKey: f.meta.formatKey ?? null,
            node: (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-border/80 bg-surface-subtle/60 px-2.5 py-1.5">
                <a
                  className="inline-flex items-center gap-1.5 font-medium text-primary underline-offset-2 hover:underline"
                  href={`/documents/${f.id}/download`}
                >
                  <Download className="size-3.5 shrink-0" aria-hidden="true" />
                  {f.originalFilename}
                </a>
                <span className="font-mono text-[11px] text-muted-foreground tabular-nums">
                  ({Math.round(f.sizeBytes / 1024)} KB
                  {f.meta.pages ? `, ${f.meta.pages} page${f.meta.pages === 1 ? "" : "s"}` : ""}
                  {f.meta.formatKey ? (f.meta.formatOverride ? ", current format" : "") : ", pre-M13 layout"})
                </span>
              </div>
            ),
          }))}
          approved={approvedFmt}
          form={
            <ActionForm action={studioAction} submit="Export PDF and DOCX">
              <Hidden values={{ intent: "export", applicationId: ws.app.id, kind, artifactId: v.row.id }} />
              <ExportFormatChoice approved={approvedFmt} />
            </ActionForm>
          }
        />
      )}
      {checks ? (
        <details className="rounded-md border border-border/80 bg-surface-subtle/40 px-2.5 py-2 text-xs">
          <summary className="cursor-pointer font-medium text-foreground">
            File checks: {checks.checks.filter((c) => c.status === "pass").length} of {checks.checks.length} passed
          </summary>
          <ul className="mt-2 space-y-1 text-xs">
            {checks.checks.map((c) => (
              <li key={c.id} className="flex items-start gap-1.5">
                <span
                  className={
                    c.status === "pass"
                      ? "font-mono text-emerald-600 dark:text-emerald-400"
                      : c.status === "warn"
                        ? "font-mono text-amber-600 dark:text-amber-400"
                        : "font-mono text-rose-600 dark:text-rose-400"
                  }
                >
                  {c.status === "pass" ? "✓" : c.status === "warn" ? "!" : "✗"}
                </span>
                <span>
                  <span className="font-medium text-foreground">{c.label}:</span>{" "}
                  <span className="text-muted-foreground">{c.detail}</span>
                </span>
              </li>
            ))}
          </ul>
        </details>
      ) : null}
    </RailSection>
  );
}
