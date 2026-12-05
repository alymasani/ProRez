"use client";

import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { Check } from "lucide-react";
import { setTemplateAction } from "@/app/jobs/[jobId]/apply/actions";
import { defaultFormat, describeFormat, formatKey, type FormatSettings, type TemplateId } from "@/lib/studio/format";
import { PagePreview } from "./page-preview";

export interface TemplateOption { id: TemplateId; label: string; description: string }

type Density = FormatSettings["density"];
const Ctx = createContext<{
  template: TemplateId; density: Density; currentFormatKey: string; committedFormatKey: string;
  options: readonly TemplateOption[]; choose: (t: TemplateId) => void; setDensity: (d: Density) => void;
  makeDefault: () => void; saving: boolean; error: string | null; writable: boolean;
} | null>(null);

function useTemplate() {
  const c = useContext(Ctx);
  if (!c) throw new Error("TemplateProvider missing");
  return c;
}

/** Exposes current/committed format state for forms that enqueue format-sensitive reviews (LIVE-04). */
export function useFormatStatus() {
  const c = useContext(Ctx);
  if (!c) return { formatKey: "", committedFormatKey: "", saving: false };
  return { formatKey: c.currentFormatKey, committedFormatKey: c.committedFormatKey, saving: c.saving };
}

/**
 * This application's format (template + density), shared by the résumé and cover-letter tabs.
 * Every template's preview is already on the page, so switching is instant; rapid clicks are
 * serialized so the final choice always wins cleanly without overlapping DB writes, and the
 * review panel refreshes once the final format commits (LIVE-04).
 */
export function TemplateProvider({ initial, initialDensity = "standard", applicationId, options, writable, children }: { initial: TemplateId; initialDensity?: Density; applicationId?: string; options: readonly TemplateOption[]; writable: boolean; children: ReactNode }) {
  const router = useRouter();
  const initialKey = formatKey({ ...defaultFormat(initial), density: initialDensity });
  const [override, setOverride] = useState<{ baseKey: string; template: TemplateId; density: Density } | null>(null);
  const [committed, setCommitted] = useState<{ baseKey: string; key: string } | null>(null);
  const [pendingSaves, setPendingSaves] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const latestSeqRef = useRef(0);
  const saveQueueRef = useRef<Promise<void>>(Promise.resolve());
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);

  const saving = pendingSaves > 0;
  const activeOverride = override && (saving || override.baseKey === initialKey) ? override : null;
  const template = activeOverride ? activeOverride.template : initial;
  const density = activeOverride ? activeOverride.density : initialDensity;
  const committedFormatKey = committed && committed.baseKey === initialKey ? committed.key : initialKey;
  const currentFormatKey = formatKey({ ...defaultFormat(template), density });

  const enqueueSave = (t: TemplateId, d: Density, opts: { makeDefault?: boolean } = {}) => {
    setError(null);
    if (!writable) return;
    const seq = ++latestSeqRef.current;
    const capturedBase = initialKey;
    setPendingSaves((n) => n + 1);
    saveQueueRef.current = saveQueueRef.current
      .then(async () => {
        // Coalesce superseded rapid clicks unless the user explicitly requested makeDefault.
        if (!opts.makeDefault && seq !== latestSeqRef.current) return;
        const r = await setTemplateAction(t, { applicationId, density: d, makeDefault: opts.makeDefault });
        if (!mountedRef.current) return;
        if (!r.ok) {
          setError(r.message);
          return;
        }
        if (seq === latestSeqRef.current) {
          setCommitted({ baseKey: capturedBase, key: r.value.formatKey });
          router.refresh();
        }
      })
      .catch(() => {
        if (mountedRef.current) setError("Could not save the format change. Try again.");
      })
      .finally(() => {
        if (mountedRef.current) setPendingSaves((n) => Math.max(0, n - 1));
      });
  };

  const choose = (t: TemplateId) => {
    setOverride({ baseKey: initialKey, template: t, density });
    enqueueSave(t, density);
  };
  const setDensity = (d: Density) => {
    setOverride({ baseKey: initialKey, template, density: d });
    enqueueSave(template, d);
  };
  const makeDefault = () => enqueueSave(template, density, { makeDefault: true });

  return (
    <Ctx.Provider value={{ template, density, currentFormatKey, committedFormatKey, options, choose, setDensity, makeDefault, saving, error, writable }}>
      {children}
    </Ctx.Provider>
  );
}

/** Template choice with a thumbnail of the owner's own résumé in each style. */
export function TemplatePicker({ thumbnails, columns = 2 }: { thumbnails: Record<TemplateId, string>; columns?: 2 | 3 | 5 }) {
  const { template, density, options, choose, setDensity, makeDefault, saving, error, writable } = useTemplate();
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
            For this application: the preview, the PDF and Word files, and your cover letter. Approved versions keep the format they were approved with.{saving ? " Saving…" : ""}
          </span>
        </div>
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <span role="radiogroup" aria-label="Text density" className="inline-flex overflow-hidden rounded-md border border-border">
            {(["standard", "compact"] as const).map((d) => (
              <button key={d} type="button" role="radio" aria-checked={density === d} disabled={!writable} onClick={() => setDensity(d)}
                className={`px-2 py-0.5 ${density === d ? "bg-primary text-primary-foreground" : "bg-card text-muted-foreground hover:text-foreground"}`}>
                {d === "standard" ? "Standard" : "Compact"}
              </button>
            ))}
          </span>
          {writable ? (
            <button type="button" onClick={makeDefault} className="text-muted-foreground underline-offset-2 hover:text-foreground hover:underline">
              Use for new applications
            </button>
          ) : null}
        </div>
      </div>
      {density === "compact" ? <p className="mt-1.5 text-xs text-muted-foreground">Compact density: text and spacing about 6% smaller. Shown in the preview and recorded with each approval and export.</p> : null}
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

/** Sends the chosen template and density with a form (fit to page). */
export function TemplateInput() {
  const { template, density } = useTemplate();
  return <><input type="hidden" name="template" value={template} /><input type="hidden" name="density" value={density} /></>;
}

/** Sends the expected format key when enqueuing a format-sensitive review. */
export function ReviewFormatInput({ approvedFormatKey }: { approvedFormatKey?: string | null }) {
  const { formatKey: currentFormatKey } = useFormatStatus();
  const value = approvedFormatKey ?? currentFormatKey;
  return value ? <input type="hidden" name="expectedFormatKey" value={value} /> : null;
}

/**
 * Export format for an approved version: its approval snapshot by default. When the
 * application's current format differs, the owner can explicitly export with it instead.
 */
export function ExportFormatChoice({ approved }: { approved: FormatSettings }) {
  const { template, density, options } = useTemplate();
  const current: FormatSettings = { ...defaultFormat(template), density };
  const label = (f: FormatSettings) => `${options.find((o) => o.id === f.template)?.label ?? f.template}${describeFormat(f) ? ` (${describeFormat(f)})` : ""}`;
  if (formatKey(current) === formatKey(approved)) return <p className="text-xs text-muted-foreground">Format: {label(approved)}, as approved.</p>;
  return (
    <div className="space-y-1 text-xs text-muted-foreground">
      <p>Approved format: <span className="font-medium text-foreground">{label(approved)}</span>. Current format: {label(current)}.</p>
      <label className="flex items-center gap-2">
        <input type="checkbox" name="useCurrentFormat" value="1" className="accent-primary" /> Export with the current format instead (content unchanged; recorded on the files)
      </label>
    </div>
  );
}

export function TemplateName() {
  const { template, options } = useTemplate();
  return <>{options.find((o) => o.id === template)?.label}</>;
}

/** Shows the files already exported in the approved or current format, or the export form when there are none. */
export function TemplateFiles({ files, form, approved }: { files: { id: string; formatKey: string | null; node: ReactNode }[]; form: ReactNode; approved?: FormatSettings }) {
  const { template, density } = useTemplate();
  const keys = new Set([formatKey({ ...defaultFormat(template), density }), ...(approved ? [formatKey(approved)] : [])]);
  const mine = files.filter((f) => f.formatKey && keys.has(f.formatKey));
  const others = files.filter((f) => !(f.formatKey && keys.has(f.formatKey)));
  return (
    <>
      {mine.length ? <ul className="space-y-1.5 text-xs">{mine.map((f) => <li key={f.id}>{f.node}</li>)}</ul> : form}
      {others.length ? (
        <details className="text-xs">
          <summary className="cursor-pointer font-medium text-muted-foreground hover:text-foreground">
            Files in other formats ({others.length})
          </summary>
          <ul className="mt-1.5 space-y-1">{others.map((f) => <li key={f.id}>{f.node}</li>)}</ul>
        </details>
      ) : null}
    </>
  );
}
