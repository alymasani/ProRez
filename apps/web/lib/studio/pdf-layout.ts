/**
 * Rendered-page layout measurement (M12C). Reads the text positions of the
 * actual PDF that Chromium produced (pdf.js via unpdf) and reports, per page:
 * page size, usable printable area (page minus the template's @page margins),
 * the content's vertical extent, bottom whitespace, vertical utilization,
 * text lines, clipped or overlapping text and headings orphaned at a page end.
 *
 * Everything here is MEASURED on the rendered file. What is not measurable
 * this way (per-bullet wrapping) stays in the estimate (fit.ts) and is labelled
 * as such by its callers. Server/worker only (unpdf).
 */
import { TEMPLATES } from "./render";
import { toFormat, type Layout } from "./format";

export interface PageLayout {
  page: number;
  widthPt: number; heightPt: number;
  /** Usable printable height: page height minus the template's top and bottom margins. */
  usableHeightPt: number;
  /** Top of the first text line and bottom of the last one, measured from the page top (pt). */
  contentTopPt: number; contentBottomPt: number;
  /** Space left between the last text line and the bottom margin (negative = text inside the margin). */
  bottomWhitespacePt: number;
  /** Share of the usable height from the top margin to the last line's bottom (0–1+). */
  utilization: number;
  lines: number;
  lastLine: string;
}

export interface PdfLayout {
  basis: "measured_pdf";
  pages: PageLayout[];
  /** Utilization of the last page (the page whose fill decides "underfilled"). */
  lastPageUtilization: number;
  /** Median distance between consecutive text baselines (pt); converts whitespace into lines. */
  lineHeightPt: number;
  /** Approximate text lines that would still fit on the last page. */
  freeLines: number;
  orphanedHeadings: string[];
  clippedItems: number;
  overlappingItems: number;
  /** Content spills onto a nearly empty extra page (a page break that a small cut would remove). */
  spill: { lines: number } | null;
}

const PT_PER_IN = 72;
const lengthPt = (v: string) => (v.endsWith("in") ? parseFloat(v) * PT_PER_IN : v.endsWith("pt") ? parseFloat(v) : v.endsWith("px") ? parseFloat(v) * 0.75 : parseFloat(v) * PT_PER_IN);

/** Top and bottom @page margins (pt) of a template, from its CSS margin shorthand. */
export function templateMarginsPt(layout: Layout, kind: "resume" | "cover_letter" = "resume"): { top: number; bottom: number } {
  const f = toFormat(layout);
  const parts = (kind === "resume" ? TEMPLATES[f.template].margins.resume : TEMPLATES[f.template].margins.letter).trim().split(/\s+/);
  const top = lengthPt(parts[0]);
  const bottom = lengthPt(parts.length >= 3 ? parts[2] : parts[0]);
  return { top: top * f.marginScale, bottom: bottom * f.marginScale };
}

const norm = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");

interface Item { str: string; x: number; y: number; w: number; h: number }

/**
 * Measures a rendered PDF. `headings` are the section headings in reading
 * order (to find one stranded as a page's last line).
 */
export async function measurePdfLayout(bytes: Uint8Array, opts: { template: Layout; kind?: "resume" | "cover_letter"; headings?: readonly string[] }): Promise<PdfLayout> {
  const { getDocumentProxy } = await import("unpdf");
  const doc = await getDocumentProxy(new Uint8Array(bytes));
  const margins = templateMarginsPt(opts.template, opts.kind ?? "resume");
  const headingKeys = new Map((opts.headings ?? []).map((h) => [norm(h), h]));
  const pages: PageLayout[] = [];
  const gaps: number[] = [];
  const orphaned: string[] = [];
  let clipped = 0, overlapping = 0;

  for (let p = 1; p <= doc.numPages; p++) {
    const page = await doc.getPage(p);
    const view = page.getViewport({ scale: 1 });
    const W = view.width, H = view.height;
    const content = await page.getTextContent();
    const items: Item[] = [];
    for (const raw of content.items as { str?: string; transform?: number[]; width?: number; height?: number }[]) {
      if (!raw.str || !raw.str.trim() || !raw.transform) continue;
      const [a, b, , d, e, f] = raw.transform;
      const h = raw.height || Math.hypot(b, d) || Math.abs(a);
      items.push({ str: raw.str, x: e, y: f, w: raw.width ?? 0, h });
    }
    // Lines: items whose baselines are within 2 pt, top to bottom.
    const sorted = [...items].sort((i, j) => j.y - i.y || i.x - j.x);
    const lines: Item[][] = [];
    for (const it of sorted) {
      const line = lines.find((l) => Math.abs(l[0].y - it.y) < 2);
      if (line) line.push(it); else lines.push([it]);
    }
    lines.sort((l1, l2) => l2[0].y - l1[0].y);
    for (let i = 1; i < lines.length; i++) gaps.push(lines[i - 1][0].y - lines[i][0].y);
    for (const it of items) {
      if (it.x < -1 || it.x + it.w > W + 1 || it.y - it.h * 0.25 < -1 || it.y + it.h > H + 1) clipped++;
    }
    for (const l of lines) {
      const byX = [...l].sort((i, j) => i.x - j.x);
      for (let i = 1; i < byX.length; i++) if (byX[i - 1].x + byX[i - 1].w - byX[i].x > 2 && byX[i - 1].w > 0) overlapping++;
    }
    const usable = H - margins.top - margins.bottom;
    const top = items.length ? Math.max(...items.map((i) => i.y + i.h * 0.8)) : H - margins.top;
    const bottom = items.length ? Math.min(...items.map((i) => i.y - i.h * 0.22)) : H - margins.top;
    const contentBottomPt = H - bottom;
    const lastLine = lines.length ? lines[lines.length - 1].sort((i, j) => i.x - j.x).map((i) => i.str).join(" ").trim() : "";
    pages.push({
      page: p, widthPt: round(W), heightPt: round(H), usableHeightPt: round(usable),
      contentTopPt: round(H - top), contentBottomPt: round(contentBottomPt),
      bottomWhitespacePt: round(H - margins.bottom - contentBottomPt),
      utilization: items.length ? round(Math.max(0, contentBottomPt - margins.top) / usable, 3) : 0,
      lines: lines.length, lastLine: lastLine.slice(0, 120),
    });
    if (p < doc.numPages && lastLine && headingKeys.has(norm(lastLine))) orphaned.push(headingKeys.get(norm(lastLine))!);
  }
  gaps.sort((a, b) => a - b);
  const lineHeightPt = gaps.length ? round(gaps[Math.floor(gaps.length / 2)]) : 12;
  const last = pages.at(-1);
  const lastPageUtilization = last?.utilization ?? 0;
  const freeLines = last ? Math.max(0, Math.floor(last.bottomWhitespacePt / Math.max(6, lineHeightPt))) : 0;
  const spill = pages.length > 1 && last && last.utilization < 0.15 ? { lines: last.lines } : null;
  return { basis: "measured_pdf", pages, lastPageUtilization, lineHeightPt, freeLines, orphanedHeadings: orphaned, clippedItems: clipped, overlappingItems: overlapping, spill };
}

const round = (n: number, d = 1) => Math.round(n * 10 ** d) / 10 ** d;
