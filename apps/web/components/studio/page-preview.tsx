"use client";

import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { FileText, Minus, Plus } from "lucide-react";

const PAGE_W = 816; // 8.5 in at 96 px/in
const PAGE_H = 1056; // 11 in
const GAP = 32; // space between sheets, in page pixels

/** Elements that must stay on the same page as what follows them (headings, entry titles). */
const keepWithNext = (el: Element) => el.tagName === "H2" || el.classList.contains("entry");

/**
 * Splits the document into Letter sheets the way the PDF printer does: an
 * element that would cross a page's bottom margin moves to the next sheet,
 * together with the heading or entry title above it. Runs on the iframe's
 * own DOM (same origin, no scripts inside the frame). Returns the page count.
 */
function paginate(doc: Document, canvasBg: string): number {
  const body = doc.body;
  if (!body) return 1;
  doc.documentElement.style.background = canvasBg;
  body.style.background = "transparent";
  body.style.isolation = "isolate";
  body.querySelectorAll("[data-pp]").forEach((n) => n.remove());
  const style = doc.defaultView?.getComputedStyle(body);
  const marginTop = (style ? parseFloat(style.paddingTop) : 0) || 0;
  const marginBottom = (style ? parseFloat(style.paddingBottom) : 0) || 0;
  const stride = PAGE_H + GAP;
  const atoms: HTMLElement[] = [];
  for (const el of Array.from(body.children) as HTMLElement[]) {
    if (el.tagName === "UL") atoms.push(...(Array.from(el.children) as HTMLElement[]));
    else atoms.push(el);
  }
  for (let i = 0; i < atoms.length; i++) {
    const r = atoms[i].getBoundingClientRect();
    if (r.height === 0 && r.width === 0) continue;
    const page = Math.floor(r.top / stride);
    if (r.bottom <= page * stride + PAGE_H - marginBottom + 0.5) continue;
    // Move this element (and the titles it belongs to) to the top of the next sheet.
    let j = i;
    while (j > 0 && keepWithNext(atoms[j - 1]) && atoms[j - 1].getBoundingClientRect().top > page * stride + marginTop + 1) j--;
    const target = atoms[j];
    const top = target.getBoundingClientRect().top;
    if (top <= page * stride + marginTop + 1) continue; // taller than a page; nothing to gain
    const spacer = doc.createElement(target.tagName === "LI" ? "li" : "div");
    spacer.setAttribute("data-pp", "");
    spacer.setAttribute("aria-hidden", "true");
    spacer.style.cssText = "list-style:none;margin:0;padding:0;border:0;";
    target.before(spacer);
    const want = (page + 1) * stride + marginTop;
    spacer.style.height = `${Math.max(0, want - target.getBoundingClientRect().top)}px`;
    // Margin collapsing can shift the result by a few pixels; correct once.
    const off = want - target.getBoundingClientRect().top;
    if (Math.abs(off) > 0.5) spacer.style.height = `${Math.max(0, parseFloat(spacer.style.height) + off)}px`;
    i = j;
  }
  const last = atoms.at(-1)?.getBoundingClientRect().bottom ?? 0;
  const pages = Math.max(1, Math.floor(Math.max(0, last - 1) / stride) + 1);
  for (let p = 0; p < pages; p++) {
    const sheet = doc.createElement("div");
    sheet.setAttribute("data-pp", "");
    sheet.setAttribute("aria-hidden", "true");
    sheet.style.cssText = `position:absolute;left:0;top:${p * stride}px;width:${PAGE_W}px;height:${PAGE_H}px;background:#fff;z-index:-1;pointer-events:none;box-shadow:0 1px 2px rgba(0,0,0,0.08),0 10px 28px -6px rgba(0,0,0,0.22);border-radius:1px;`;
    body.prepend(sheet);
  }
  body.style.minHeight = `${pages * stride - GAP}px`;
  return pages;
}

const ZOOM_STEPS = [0.55, 0.7, 0.85, 1, 1.15, 1.3] as const;

/**
 * The document as it prints, one sheet per page with a gap between them,
 * scaled to the column width or user zoom. The iframe runs no scripts
 * (sandbox without allow-scripts); allow-same-origin only lets this
 * component lay out the sheets.
 */
export function PagePreview({
  html,
  title,
  pageLimit,
  templateLabel,
  unsaved,
  overflowAction,
}: {
  html: string;
  title: string;
  pageLimit?: number;
  templateLabel?: string;
  unsaved?: boolean;
  /** Shown under the warning when the document runs past its page limit (e.g. a "Fit to page" form). */
  overflowAction?: ReactNode;
}) {
  const scroller = useRef<HTMLDivElement>(null);
  const frame = useRef<HTMLIFrameElement>(null);
  const [fitScale, setFitScale] = useState(0.65);
  const [zoomMode, setZoomMode] = useState<"fit" | number>("fit");
  const [pages, setPages] = useState(1);
  const [visible, setVisible] = useState(false);
  const [current, setCurrent] = useState(1);

  const scale = zoomMode === "fit" ? fitScale : zoomMode;

  const layout = useCallback(() => {
    const doc = frame.current?.contentDocument;
    if (!doc?.body || doc.readyState !== "complete") return;
    // Match the iframe canvas background to transparent so the drafting-board canvas shows cleanly around sheets.
    const canvasBg = "transparent";
    if (scroller.current && scroller.current.clientWidth > 0) {
      setPages(paginate(doc, canvasBg));
    } else {
      doc.documentElement.style.background = canvasBg;
    }
    setVisible(true);
  }, []);

  useEffect(() => {
    const mo = new MutationObserver(() => layout());
    mo.observe(document.documentElement, { attributes: true, attributeFilter: ["class"] });
    return () => mo.disconnect();
  }, [layout]);

  useEffect(() => {
    const el = scroller.current;
    if (!el) return;
    let wasHidden = el.clientWidth === 0;
    const updateWidth = (width: number) => {
      if (width <= 0) {
        wasHidden = true;
        return;
      }
      const usable = Math.max(240, width - 40);
      setFitScale(Math.min(1.15, usable / PAGE_W));
      if (wasHidden) {
        wasHidden = false;
        layout();
      }
    };
    updateWidth(el.clientWidth);
    const ro = new ResizeObserver(([e]) => updateWidth(e.contentRect.width));
    ro.observe(el);
    return () => ro.disconnect();
  }, [layout]);

  // Re-run layout when html changes and guarantee the frame never remains stuck hidden.
  useEffect(() => {
    const doc = frame.current?.contentDocument;
    if (doc?.body && doc.readyState === "complete") {
      void (doc.fonts?.ready ?? Promise.resolve()).then(layout);
    }
    const failsafe = setTimeout(() => setVisible(true), 250);
    return () => clearTimeout(failsafe);
  }, [html, layout]);

  const onLoad = () => {
    const doc = frame.current?.contentDocument;
    if (!doc) return;
    void (doc.fonts?.ready ?? Promise.resolve()).then(layout);
  };

  const stride = (PAGE_H + GAP) * scale;
  const scaledW = Math.round(PAGE_W * scale);
  const totalH = Math.round((pages * (PAGE_H + GAP) - GAP) * scale);
  const over = pageLimit !== undefined && pages > pageLimit;

  const stepZoom = (dir: -1 | 1) => {
    const cur = scale;
    const next = dir === 1
      ? ZOOM_STEPS.find((z) => z > cur + 0.03) ?? ZOOM_STEPS[ZOOM_STEPS.length - 1]
      : [...ZOOM_STEPS].reverse().find((z) => z < cur - 0.03) ?? ZOOM_STEPS[0];
    setZoomMode(next);
  };

  return (
    <figure className="surface-card m-0 flex flex-col overflow-hidden rounded-xl border border-border bg-card">
      {/* Studio Canvas Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border bg-surface-subtle/80 px-3.5 py-2 text-xs">
        <div className="flex flex-wrap items-center gap-2">
          {templateLabel ? (
            <span className="inline-flex items-center gap-1.5 font-semibold text-foreground">
              <FileText className="size-3.5 text-primary" aria-hidden="true" />
              {templateLabel}
            </span>
          ) : null}
          <span
            className={`inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-[11px] font-medium ${
              unsaved
                ? "border-amber-600/25 bg-amber-500/10 text-amber-800 dark:text-amber-300"
                : "border-emerald-600/25 bg-emerald-500/10 text-emerald-800 dark:text-emerald-300"
            }`}
          >
            <span
              className={`size-1.5 rounded-full ${unsaved ? "bg-amber-500" : "bg-emerald-500"}`}
              aria-hidden="true"
            />
            {unsaved ? "Unsaved edits" : "Saved"}
          </span>
          <span className="font-mono text-[11px] text-muted-foreground tabular-nums">
            {pages > 1 ? `Page ${current} of ${pages}` : "1 page"}
          </span>
        </div>

        <div
          className="inline-flex items-center rounded-md border border-border bg-card p-0.5 shadow-xs"
          role="group"
          aria-label="Preview zoom controls"
        >
          <button
            type="button"
            onClick={() => stepZoom(-1)}
            aria-label="Zoom out"
            className="inline-flex size-6 items-center justify-center rounded-sm text-muted-foreground transition-colors hover:bg-surface-subtle hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
          >
            <Minus className="size-3" />
          </button>
          <span className="min-w-[3.1rem] text-center font-mono text-[11px] font-medium text-foreground tabular-nums">
            {Math.round(scale * 100)}%
          </span>
          <button
            type="button"
            onClick={() => stepZoom(1)}
            aria-label="Zoom in"
            className="inline-flex size-6 items-center justify-center rounded-sm text-muted-foreground transition-colors hover:bg-surface-subtle hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
          >
            <Plus className="size-3" />
          </button>
          <span className="mx-0.5 h-3.5 w-px bg-border" aria-hidden="true" />
          <button
            type="button"
            onClick={() => setZoomMode("fit")}
            aria-pressed={zoomMode === "fit"}
            className={`rounded-sm px-2 py-0.5 text-[11px] font-medium transition-colors ${
              zoomMode === "fit"
                ? "bg-primary text-primary-foreground"
                : "text-muted-foreground hover:bg-surface-subtle hover:text-foreground"
            }`}
          >
            Fit
          </button>
        </div>
      </div>

      {/* Drafting Board Viewport */}
      <div
        ref={scroller}
        onScroll={(e) => setCurrent(Math.min(pages, Math.floor((e.currentTarget.scrollTop + stride * 0.4) / stride) + 1))}
        tabIndex={0}
        aria-label={`${title}, ${pages} page${pages === 1 ? "" : "s"}; scroll to read`}
        className="studio-canvas overflow-auto overscroll-contain p-4 focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-ring sm:p-5"
        style={{ maxHeight: "calc(100vh - 11.5rem)", minHeight: "28rem" }}
      >
        <div style={{ width: scaledW, height: totalH }} className="relative mx-auto">
          <iframe
            ref={frame}
            title={title}
            sandbox="allow-same-origin"
            srcDoc={html}
            onLoad={onLoad}
            style={{
              width: PAGE_W,
              height: pages * (PAGE_H + GAP),
              transform: `scale(${scale})`,
              transformOrigin: "top left",
            }}
            className={`absolute top-0 left-0 border-0 bg-transparent transition-opacity duration-150 motion-reduce:transition-none ${
              visible ? "opacity-100" : "opacity-0"
            }`}
          />
        </div>
      </div>

      {/* Footer status strip */}
      <figcaption className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1.5 border-t border-border bg-surface-subtle/60 px-3.5 py-2 text-[11.5px] text-muted-foreground">
        <span>Live print layout — matches exported PDF and DOCX content.</span>
        {over ? (
          <span role="status" className="font-medium text-amber-800 dark:text-amber-300">
            Runs to {pages} pages (limit {pageLimit}). Trim bullets or switch to Compact Technical.
          </span>
        ) : null}
      </figcaption>
      {over && overflowAction ? (
        <div className="border-t border-amber-500/25 bg-amber-500/[0.06] px-3.5 py-2.5">{overflowAction}</div>
      ) : null}
    </figure>
  );
}
