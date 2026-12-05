/**
 * PDF export and text extraction (Milestone 6C). Printing runs only in the
 * worker (never in a web request): headless Chromium, JavaScript disabled,
 * every network request aborted (the HTML is self-contained), Letter paper.
 * The result has real, selectable text (Chromium embeds font subsets with
 * Unicode maps); extraction with pdf.js (unpdf) verifies that.
 */
import { readFile } from "node:fs/promises";
import path from "node:path";
import { extractPdfNative, type NativePdfInfo } from "./pdf-native";
import { words } from "./master";
import { DEFAULT_TEMPLATE, TEMPLATES, fontFaceCss, type TemplateId } from "./render";

const fontCache = new Map<string, Promise<string>>();
/** @font-face rules with a template's font files inlined (the PDF render has no network). Empty if the files are missing. */
export function inlineFonts(template: TemplateId = DEFAULT_TEMPLATE, root = path.join(/*turbopackIgnore: true*/ process.cwd(), "public", "fonts")): Promise<string> {
  const key = `${root}:${template}`;
  let cached = fontCache.get(key);
  if (!cached) {
    const dir = path.join(root, TEMPLATES[template].dir);
    cached = Promise.all(TEMPLATES[template].files.map(async (f) => [f.file, (await readFile(path.join(dir, f.file))).toString("base64")] as const))
      .then((files) => { const m = new Map<string, string>(files); return fontFaceCss(template, (file) => `data:font/woff2;base64,${m.get(file)}`); })
      .catch(() => "");
    fontCache.set(key, cached);
  }
  return cached;
}

export interface PdfRenderer {
  render(html: string): Promise<Uint8Array>;
  /** DOM measurement of a preview-mode page (M13C): per-line geometry with the real fonts. Optional (test fakes omit it). */
  measure?(html: string): Promise<DomMeasurement>;
  close(): Promise<void>;
}

/** Measured in Chromium with the inlined fonts (CSS px, 96/in). */
export interface DomMeasurement {
  /** Text column width and body line height. */
  contentWidthPx: number; linePx: number;
  /** Height of the content box (all pages stacked, no page breaks). */
  contentHeightPx: number;
  /** One per <li> in document order: rendered line count and how full the last line is (0–1). */
  bullets: { lines: number; lastLineFill: number; heightPx: number }[];
  /** One per section heading: the height from the heading to the next heading (or end). */
  sections: { heading: string; heightPx: number }[];
  /** Entry header rows that wrapped to more than one line (e.g. long technology lists). */
  wrappedEntryRows: number;
  /** M15F: loaded font faces (family + FontFace status) so fallback fonts are detected; absent on older measurements. */
  fonts?: { family: string; status: string }[];
  /** M15F: rows wider than the text column (horizontal overflow). */
  overflowRows?: number;
}

/**
 * Runs in the page's isolated world via evaluate (a string, so bundler helpers such as
 * __name never leak into the browser). Plain JS on purpose.
 */
const DOM_MEASURE_SCRIPT = `(() => {
          const body = document.body;
          const cs = getComputedStyle(body);
          const contentWidthPx = body.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight);
          const top = body.getBoundingClientRect().top + parseFloat(cs.paddingTop);
          const lines = (el) => {
            const r = document.createRange(); r.selectNodeContents(el);
            const rows = [];
            for (const q of Array.from(r.getClientRects())) {
              if (q.width < 0.5) continue;
              const row = rows.find((x) => Math.abs(x.top - q.top) < 3);
              if (row) { row.left = Math.min(row.left, q.left); row.right = Math.max(row.right, q.right); } else rows.push({ top: q.top, left: q.left, right: q.right });
            }
            return rows.sort((a, b) => a.top - b.top);
          };
          const lis = Array.from(document.querySelectorAll("li"));
          const firstLi = lis[0];
          const linePx = firstLi ? parseFloat(getComputedStyle(firstLi).lineHeight) || 13 : parseFloat(cs.lineHeight) || 13;
          const bullets = lis.map((li) => {
            const rows = lines(li); const box = li.getBoundingClientRect();
            const last = rows.at(-1);
            return { lines: rows.length, lastLineFill: last ? Math.min(1, (last.right - box.left) / Math.max(1, box.width)) : 0, heightPx: box.height };
          });
          const h2s = Array.from(document.querySelectorAll("h2"));
          const end = body.getBoundingClientRect().bottom - parseFloat(cs.paddingBottom);
          const sections = h2s.map((h, i) => ({ heading: (h.textContent || "").trim(), heightPx: (h2s[i + 1]?.getBoundingClientRect().top ?? end) - h.getBoundingClientRect().top }));
          const wrappedEntryRows = Array.from(document.querySelectorAll(".entry .row")).filter((row) => lines(row).length > 1).length;
          const fonts = document.fonts ? Array.from(document.fonts).map((f) => ({ family: String(f.family).replace(/["']/g, ""), status: f.status })) : [];
          const right = body.getBoundingClientRect().right - parseFloat(cs.paddingRight) + 1;
          const overflowRows = Array.from(document.querySelectorAll("li, .row, p")).filter((el) => el.getBoundingClientRect().right > right || el.scrollWidth > el.clientWidth + 1).length;
          return { contentWidthPx, linePx, contentHeightPx: end - top, bullets, sections, wrappedEntryRows, fonts, overflowRows };
})()`;

export async function createChromiumRenderer(): Promise<PdfRenderer> {
  if (process.env.NEXT_RUNTIME) throw new Error("PDF rendering runs in the worker, not in the web server.");
  const mod = "playwright";
  const { chromium } = (await import(/* webpackIgnore: true */ /* turbopackIgnore: true */ mod)) as typeof import("playwright");
  const browser = await chromium.launch({ headless: true, args: ["--disable-dev-shm-usage"] });
  return {
    async render(html) {
      const context = await browser.newContext({ javaScriptEnabled: false, offline: true, acceptDownloads: false, serviceWorkers: "block" });
      try {
        await context.route("**/*", (route) => route.abort());
        const page = await context.newPage();
        await page.setContent(html, { waitUntil: "load", timeout: 20_000 });
        await page.evaluate(() => document.fonts.ready).catch(() => undefined);
        const pdf = await page.pdf({ format: "Letter", printBackground: false, preferCSSPageSize: true, tagged: true, outline: false });
        return new Uint8Array(pdf);
      } finally {
        await context.close();
      }
    },
    async measure(html) {
      // JavaScript stays disabled for the page itself; evaluate() runs in an isolated world.
      const context = await browser.newContext({ javaScriptEnabled: false, offline: true, acceptDownloads: false, serviceWorkers: "block", viewport: { width: 900, height: 1100 } });
      try {
        await context.route("**/*", (route) => route.abort());
        const page = await context.newPage();
        await page.setContent(html, { waitUntil: "load", timeout: 20_000 });
        await page.evaluate(() => document.fonts.ready).catch(() => undefined);
        return (await page.evaluate(DOM_MEASURE_SCRIPT)) as DomMeasurement;
      } finally {
        await context.close();
      }
    },
    close: () => browser.close(),
  };
}

export interface PdfInfo { pages: number; text: string; pageTexts: string[]; producer: string; creator: string; title: string }

export async function extractPdf(bytes: Uint8Array): Promise<PdfInfo> {
  const { extractText, getDocumentProxy, getMeta } = await import("unpdf");
  const doc = await getDocumentProxy(new Uint8Array(bytes));
  const { totalPages, text } = await extractText(doc, { mergePages: false });
  const meta = await getMeta(doc).catch(() => ({ info: {} as Record<string, unknown> }));
  const info = (meta.info ?? {}) as Record<string, unknown>;
  const pageTexts = Array.isArray(text) ? text : [String(text)];
  return { pages: totalPages, text: pageTexts.join("\n"), pageTexts, producer: String(info.Producer ?? ""), creator: String(info.Creator ?? ""), title: String(info.Title ?? "") };
}

export interface PdfCrossValidation {
  unpdf: PdfInfo;
  native: NativePdfInfo;
  unpdfRecall: number;
  nativeRecall: number;
  blankPages: number;
  hyperlinks: string[];
  discrepancies: string[];
}

function wordRecall(expected: string, extracted: string): number {
  const want = words(expected), got = words(extracted.replace(/\s+/g, " "));
  if (!want.size) return 1;
  let n = 0;
  for (const w of want) if (got.has(w)) n++;
  return n / want.size;
}

/**
 * Independent PDF cross-validation: compares pdf.js (unpdf) against our pure
 * native PDF stream/ToUnicode parser without assuming either is infallible.
 */
export async function crossValidatePdf(bytes: Uint8Array, expectedText: string): Promise<PdfCrossValidation> {
  const unpdf = await extractPdf(bytes);
  const native = extractPdfNative(bytes);
  const unpdfRecall = wordRecall(expectedText, unpdf.text);
  const nativeRecall = native.valid ? wordRecall(expectedText, native.text) : 0;
  const blankPages = unpdf.pageTexts.filter((t) => !t.trim()).length;
  const discrepancies: string[] = [];
  if (!native.valid) discrepancies.push(`Native PDF check failed: ${native.errors.join(" ") || "invalid structure"}`);
  if (native.valid && native.pages !== unpdf.pages) discrepancies.push(`Page count disagreement: pdf.js=${unpdf.pages}, native=${native.pages}`);
  if (native.valid && Math.abs(unpdfRecall - nativeRecall) > 0.05) {
    discrepancies.push(`Parser recall disagreement: pdf.js=${Math.round(unpdfRecall * 100)}%, native=${Math.round(nativeRecall * 100)}%`);
  }
  return { unpdf, native, unpdfRecall, nativeRecall, blankPages, hyperlinks: native.hyperlinks, discrepancies };
}
