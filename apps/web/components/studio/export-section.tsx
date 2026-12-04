"use client";

import type { ReactNode } from "react";
import { ChevronDown } from "lucide-react";
import { ActionForm } from "@/components/action-form";
import { studioAction } from "@/app/jobs/[jobId]/apply/actions";
import type { Workspace } from "@/lib/studio/load";
import { Hidden } from "./bits";
import { TemplateFiles, TemplateInput } from "./template-context";

/** A collapsible step in the rail. Quiet by default; `tone` marks the one that needs attention. */
export function RailSection({ title, hint, open, tone, children }: { title: string; hint?: ReactNode; open?: boolean; tone?: "attention"; children: ReactNode }) {
  return (
    <details open={open} className={`group border-b py-4 last:border-b-0 ${tone === "attention" ? "-mx-3 rounded-md border-b-0 bg-amber-500/10 px-3" : ""}`}>
      <summary className="flex cursor-pointer list-none items-start justify-between gap-3 rounded-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring [&::-webkit-details-marker]:hidden">
        <span>
          <span className="block text-[0.95rem] font-medium leading-6">{title}</span>
          {hint ? <span className="mt-0.5 block text-sm leading-5 text-muted-foreground">{hint}</span> : null}
        </span>
        <ChevronDown aria-hidden className="mt-1 size-4 shrink-0 text-muted-foreground transition-transform group-open:rotate-180 motion-reduce:transition-none" />
      </summary>
      <div className="mt-4 space-y-4">{children}</div>
    </details>
  );
}

export function ExportSection({ ws, kind }: { ws: Workspace; kind: "resume" | "cover_letter" }) {
  const v = kind === "resume" ? ws.resume : ws.letter;
  if (!v || !ws.app) return null;
  const files = ws.exports.filter((e) => e.meta.artifactId === v.row.id);
  const checks = kind === "resume" ? ws.resumeExport : ws.letterExport;
  return (
    <RailSection open={!!v.row.approvedAt} title="Download" hint="PDF with selectable text, and an editable DOCX, of the approved version in the chosen template.">
      {!v.row.approvedAt ? <p className="text-sm text-muted-foreground">Approve this version to export it.</p> : (
        <TemplateFiles
          files={files.map((f) => ({ id: f.id, template: f.meta.template ?? null, node: <><a className="font-medium underline underline-offset-2" href={`/documents/${f.id}/download`}>{f.originalFilename}</a> <span className="text-xs text-muted-foreground">({Math.round(f.sizeBytes / 1024)} KB{f.meta.pages ? `, ${f.meta.pages} page${f.meta.pages === 1 ? "" : "s"}` : ""}{f.meta.template ? "" : ", original layout"})</span></> }))}
          form={
            <ActionForm action={studioAction} submit="Export PDF and DOCX">
              <Hidden values={{ intent: "export", applicationId: ws.app.id, kind, artifactId: v.row.id }} />
              <TemplateInput />
              {kind === "resume" ? <label className="flex items-center gap-2 text-sm"><input type="checkbox" name="dense" /> Slightly smaller text</label> : null}
            </ActionForm>
          }
        />
      )}
      {checks ? <details><summary className="cursor-pointer text-sm">File checks: {checks.checks.filter((c) => c.status === "pass").length} of {checks.checks.length} passed</summary><ul className="mt-2 space-y-0.5 text-sm">{checks.checks.map((c) => <li key={c.id}>{c.status === "pass" ? "✓" : c.status === "warn" ? "!" : "✗"} {c.label}: {c.detail}</li>)}</ul></details> : null}
    </RailSection>
  );
}
