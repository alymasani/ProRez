"use client";

import { createContext, useContext, useState, useTransition, type ReactNode } from "react";
import { Check } from "lucide-react";
import { setTemplateAction } from "@/app/jobs/[jobId]/apply/actions";
import type { TemplateId } from "@/lib/studio/render";
import { PagePreview } from "./page-preview";

export interface TemplateOption { id: TemplateId; label: string; description: string }

const Ctx = createContext<{ template: TemplateId; options: readonly TemplateOption[]; choose: (t: TemplateId) => void; saving: boolean; error: string | null } | null>(null);

function useTemplate() {
  const c = useContext(Ctx);
  if (!c) throw new Error("TemplateProvider missing");
  return c;
}

/**
 * The chosen document template, shared by the résumé and cover-letter tabs.
 * Every template's preview is already on the page, so switching is instant;
 * the choice is saved in the background and used for the next export.
 */
export function TemplateProvider({ initial, options, writable, children }: { initial: TemplateId; options: readonly TemplateOption[]; writable: boolean; children: ReactNode }) {
  const [template, setTemplate] = useState(initial);
  const [saving, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const choose = (t: TemplateId) => {
    setTemplate(t);
    setError(null);
    if (!writable) return;
    start(async () => {
      const r = await setTemplateAction(t);
      if (!r.ok) setError(r.message);
    });
  };
  return <Ctx.Provider value={{ template, options, choose, saving, error }}>{children}</Ctx.Provider>;
}

/** Template choice with a thumbnail of the owner's own résumé in each style. */
export function TemplatePicker({ thumbnails, columns = 2 }: { thumbnails: Record<TemplateId, string>; columns?: 2 | 3 | 5 }) {
  const { template, options, choose, saving, error } = useTemplate();
  const gridCols = columns === 5 ? "grid-cols-2 sm:grid-cols-3 lg:grid-cols-5" : columns === 3 ? "grid-cols-2 sm:grid-cols-3" : "grid-cols-2";
  return (
    <fieldset className="surface-card min-w-0 rounded-lg border border-border bg-card p-3.5">
      <legend className="sr-only">Template</legend>
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        <div className="flex flex-wrap items-baseline gap-x-2">
          <span className="text-[11px] font-semibold tracking-[0.07em] text-muted-foreground uppercase">
            Template
          </span>
          <span className="text-xs text-muted-foreground">
            Used for the preview, the PDF and Word files, and your cover letter.{saving ? " Saving…" : ""}
          </span>
        </div>
      </div>
      {error ? <p role="alert" className="mt-1.5 text-xs text-destructive">{error}</p> : null}
      <div
        role="radiogroup"
        aria-label="Résumé template"
        className={`mt-2.5 grid gap-2.5 ${gridCols}`}
      >
        {options.map((o) => {
          const on = o.id === template;
          const leftAligned = o.id === "modern" || o.id === "minimal";
          return (
            <button
              key={o.id}
              type="button"
              role="radio"
              aria-checked={on}
              aria-label={o.label}
              aria-describedby={`tpl-${o.id}`}
              onClick={() => choose(o.id)}
              className={`group min-w-0 overflow-hidden rounded-lg border text-left transition-[border-color,box-shadow,background-color] duration-150 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring motion-reduce:transition-none ${
                on
                  ? "border-primary bg-accent/40 ring-1 ring-primary shadow-xs"
                  : "border-border bg-card hover:border-foreground/25 hover:bg-surface-subtle/50"
              }`}
            >
              <span aria-hidden="true" className="relative block h-16 overflow-hidden border-b border-border/80 bg-white">
                <iframe
                  tabIndex={-1}
                  title=""
                  sandbox="allow-same-origin"
                  srcDoc={thumbnails[o.id]}
                  className={`pointer-events-none absolute top-0 border-0 ${leftAligned ? "-left-2" : "left-1/2"}`}
                  style={{
                    width: 816,
                    height: 1056,
                    transform: leftAligned ? "scale(0.26)" : "translateX(-50%) scale(0.26)",
                    transformOrigin: leftAligned ? "top left" : "top center",
                  }}
                />
                {on ? (
                  <span className="absolute top-1.5 right-1.5 flex size-4 items-center justify-center rounded-full bg-primary text-primary-foreground shadow-xs">
                    <Check className="size-2.5" strokeWidth={3} />
                  </span>
                ) : null}
              </span>
              <span className="block px-2.5 py-2">
                <span className="flex items-center justify-between gap-1 text-xs font-semibold text-foreground">
                  <span className="truncate">{o.label}</span>
                  {on ? <span className="shrink-0 font-mono text-[10px] font-semibold text-primary">Active</span> : null}
                </span>
                <span id={`tpl-${o.id}`} className="mt-0.5 line-clamp-2 text-[11px] leading-snug text-muted-foreground">
                  {o.description}
                </span>
              </span>
            </button>
          );
        })}
      </div>
    </fieldset>
  );
}

/** The page preview in the chosen template. */
export function TemplatedPreview({
  previews,
  title,
  pageLimit,
  unsaved,
  overflowAction,
}: {
  previews: Record<TemplateId, string>;
  title: string;
  pageLimit?: number;
  unsaved?: boolean;
  overflowAction?: ReactNode;
}) {
  const { template, options } = useTemplate();
  const label = options.find((o) => o.id === template)?.label;
  return <PagePreview html={previews[template]} title={title} pageLimit={pageLimit} templateLabel={label} unsaved={unsaved} overflowAction={overflowAction} />;
}

/** Sends the chosen template with a form (export). */
export function TemplateInput() {
  const { template } = useTemplate();
  return <input type="hidden" name="template" value={template} />;
}

export function TemplateName() {
  const { template, options } = useTemplate();
  return <>{options.find((o) => o.id === template)?.label}</>;
}

/** Shows the files already exported in the chosen template, or the export form when there are none. */
export function TemplateFiles({ files, form }: { files: { id: string; template: string | null; node: ReactNode }[]; form: ReactNode }) {
  const { template } = useTemplate();
  const mine = files.filter((f) => (f.template ?? "legacy") === template);
  const others = files.filter((f) => (f.template ?? "legacy") !== template);
  return (
    <>
      {mine.length ? <ul className="space-y-1.5 text-xs">{mine.map((f) => <li key={f.id}>{f.node}</li>)}</ul> : form}
      {others.length ? (
        <details className="text-xs">
          <summary className="cursor-pointer font-medium text-muted-foreground hover:text-foreground">
            Files in other templates ({others.length})
          </summary>
          <ul className="mt-1.5 space-y-1">{others.map((f) => <li key={f.id}>{f.node}</li>)}</ul>
        </details>
      ) : null}
    </>
  );
}
