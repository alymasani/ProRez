/**
 * Layout tools (M13C). Plain functions over the existing renderer, estimator and
 * PDF measurement; the generation pipeline calls them directly (no agent
 * framework, no model-driven tool loop). Each result says whether it was
 * measured (Chromium DOM with the real fonts, or the rendered PDF) or estimated
 * (calibrated per-template metrics).
 *
 * Conceptual tool            Implementation
 *   get_template_capacity    templateCapacity()
 *   get_available_evidence   lib/intelligence/plan.ts evidenceInventory()
 *   measure_bullet           measureBullet() (estimate) / inspectLayout().bullets (measured)
 *   measure_section          inspectLayout().sections
 *   render_resume            lib/intelligence/pipeline.ts renderAndMeasure()
 *   inspect_layout           inspectLayout()
 *   get_remaining_space      inspectLayout().remainingPx / freeLines
 *   revise_section           the bounded corrective pass (condense / expand) in runGeneration
 */
import type { ResumeContent } from "./content";
import { estimateHeight, metricsFor, pageBudget } from "./fit";
import { toFormat, type Layout } from "./format";
import type { PdfLayout } from "./pdf-layout";
import type { DomMeasurement } from "./pdf";
import { resumeBlocks } from "./render";

export type Basis = "measured" | "estimated";

export interface TemplateCapacity {
  basis: "estimated";
  pages: number;
  /** Usable content height across the pages (px, 96/in) after margins and a small safety margin. */
  usablePx: number;
  perPagePx: number;
  /** Characters of bullet text per line, and bullet line height (px). */
  charsPerLine: number;
  linePx: number;
}

export function templateCapacity(layout: Layout, pages: number): TemplateCapacity {
  const m = metricsFor(layout);
  return { basis: "estimated", pages, usablePx: pageBudget(pages, layout), perPagePx: pageBudget(1, layout), charsPerLine: Math.round(m.cpl), linePx: m.liLine };
}

/** Estimated wrapped lines of one bullet (calibrated characters per line). */
export function measureBullet(text: string, layout: Layout): { lines: number; basis: "estimated"; lastLineFill: number } {
  const cpl = templateCapacity(layout, 1).charsPerLine;
  const lines = Math.max(1, Math.ceil(text.length / cpl));
  return { lines, basis: "estimated", lastLineFill: Math.round(((text.length - (lines - 1) * cpl) / cpl) * 100) / 100 };
}

export interface BulletLayout { entry: string; index: number; text: string; lines: number; lastLineFill: number }
export interface LayoutInspection {
  basis: Basis;
  pages: number; pageTarget: number;
  usablePx: number; occupiedPx: number;
  /** Negative when the content overflows the page target. */
  remainingPx: number;
  linePx: number;
  /** Whole body-text lines free on the target pages (negative = lines over). */
  freeLines: number;
  sections: { heading: string; px: number; share: number }[];
  bullets: BulletLayout[];
  /** Multi-line bullets whose last line is under 25% full: trimming a few words saves a whole line. */
  shortLastLines: BulletLayout[];
  wrappedEntryRows: number;
  orphanedHeadings: string[];
  clippedItems: number | null;
  overlappingItems: number | null;
  status: "overflow" | "underfilled" | "ok";
}

const SHORT_LAST_LINE = 0.25;

/**
 * Combines the DOM measurement (per-line geometry) with the rendered-PDF
 * measurement (pages, orphans, clipping) when available; otherwise estimates.
 */
export function inspectLayout(content: ResumeContent, layout: Layout, measured: { dom: DomMeasurement | null; pdf: PdfLayout | null; pages: number | null } = { dom: null, pdf: null, pages: null }, underfillBelow = 0.85): LayoutInspection {
  const fmt = toFormat(layout);
  const target = content.pageLimit;
  const usablePx = pageBudget(target, fmt);
  const bulletBlocks: { entry: string; text: string; index: number }[] = [];
  let entry = "", idx = 0;
  for (const b of resumeBlocks(content, { technologies: fmt.technologies, compactSingleBulletProjects: fmt.compactProjects })) {
    if (b.t === "entry") { entry = b.left; idx = 0; }
    if (b.t === "bullet") bulletBlocks.push({ entry, text: b.text, index: idx++ });
  }
  const dom = measured.dom && measured.dom.bullets.length === bulletBlocks.length ? measured.dom : null;
  const est = templateCapacity(fmt, 1);
  const linePx = dom?.linePx ?? est.linePx;
  const occupiedPx = dom?.contentHeightPx ?? estimateHeight(content, fmt);
  const bullets: BulletLayout[] = bulletBlocks.map((b, i) => {
    if (dom) return { ...b, lines: dom.bullets[i].lines, lastLineFill: Math.round(dom.bullets[i].lastLineFill * 100) / 100 };
    const m = measureBullet(b.text, fmt);
    return { ...b, lines: m.lines, lastLineFill: m.lastLineFill };
  });
  const sections = dom
    ? dom.sections.map((s) => ({ heading: s.heading, px: Math.round(s.heightPx), share: Math.round((s.heightPx / Math.max(1, occupiedPx)) * 100) / 100 }))
    : [];
  const pages = measured.pdf?.pages.length ?? measured.pages ?? (occupiedPx <= usablePx ? target : Math.ceil(occupiedPx / est.perPagePx));
  const remainingPx = Math.round(usablePx - occupiedPx);
  const fill = occupiedPx / usablePx;
  return {
    basis: dom || measured.pdf ? "measured" : "estimated",
    pages, pageTarget: target, usablePx: Math.round(usablePx), occupiedPx: Math.round(occupiedPx), remainingPx, linePx: Math.round(linePx * 10) / 10,
    freeLines: Math.floor(remainingPx / linePx),
    sections, bullets,
    shortLastLines: bullets.filter((b) => b.lines > 1 && b.lastLineFill < SHORT_LAST_LINE),
    wrappedEntryRows: dom?.wrappedEntryRows ?? 0,
    orphanedHeadings: measured.pdf?.orphanedHeadings ?? [],
    clippedItems: measured.pdf?.clippedItems ?? null, overlappingItems: measured.pdf?.overlappingItems ?? null,
    status: pages > target || remainingPx < 0 ? "overflow" : fill < underfillBelow ? "underfilled" : "ok",
  };
}

/**
 * Prompt lines for a corrective pass: where lines can be saved cheaply (overflow)
 * or what a new line costs (underfill). `locate` maps bullet text to the draft's
 * locator (e.g. "E2 bullet 3"); bullets it cannot place are skipped.
 */
export function layoutHints(ins: LayoutInspection, kind: "condense" | "expand", locate: (text: string) => string | null, charsPerLine: number): string[] {
  const out: string[] = [];
  const basis = ins.basis === "measured" ? "measured in the rendered page" : "estimated";
  if (ins.sections.length) out.push(`Section heights (${basis}): ${ins.sections.map((s) => `${s.heading} ${Math.round(s.share * 100)}%`).join(", ")}.`);
  out.push(`One bullet line holds about ${charsPerLine} characters; ${kind === "condense" ? `the draft is about ${Math.max(0, -ins.freeLines)} line(s) over` : `about ${Math.max(0, ins.freeLines)} line(s) are free`} (${basis}).`);
  if (kind === "condense") {
    const short = ins.shortLastLines.map((b) => ({ b, loc: locate(b.text) })).filter((x) => x.loc).slice(0, 8);
    if (short.length) out.push(`Bullets whose last line holds only a few words (tightening each by about ${Math.round(charsPerLine * SHORT_LAST_LINE)} characters saves a whole line without losing content): ${short.map((x) => `${x.loc} (${Math.round(x.b.lastLineFill * charsPerLine)} chars on its last line)`).join("; ")}.`);
    const long = ins.bullets.filter((b) => b.lines >= 3).map((b) => locate(b.text)).filter(Boolean).slice(0, 6);
    if (long.length) out.push(`Bullets wrapping to 3+ lines: ${long.join(", ")}.`);
  }
  if (ins.orphanedHeadings.length) out.push(`Headings stranded at the bottom of a page: ${ins.orphanedHeadings.join(", ")}.`);
  return out;
}
