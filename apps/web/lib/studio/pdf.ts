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
  close(): Promise<void>;
}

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
