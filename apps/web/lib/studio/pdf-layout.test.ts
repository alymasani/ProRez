/**
 * Rendered-page utilization (M12C) on real Chromium PDFs for every résumé
 * template: measured utilization agrees with the calibrated estimate, an
 * underfilled page, a full page and an overflowing résumé are told apart, and
 * clean templates have no clipped or overlapping text.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { benchmarkEvidence } from "./benchmark-fixtures";
import { SECTION_TITLES, type ResumeContent } from "./content";
import { estimateHeight, pageBudget } from "./fit";
import { baseResume } from "./master";
import { createChromiumRenderer, inlineFonts, type PdfRenderer } from "./pdf";
import { measurePdfLayout, templateMarginsPt } from "./pdf-layout";
import { blocksToHtml, resumeBlocks, TEMPLATE_IDS, type TemplateId } from "./render";

let renderer: PdfRenderer;
beforeAll(async () => { renderer = await createChromiumRenderer(); }, 30_000);
afterAll(async () => { await renderer?.close(); });

const base = baseResume(benchmarkEvidence(), [], 1);
const measure = async (c: ResumeContent, t: TemplateId) =>
  measurePdfLayout(await renderer.render(blocksToHtml(resumeBlocks(c), { title: "t", kind: "resume", template: t, fonts: await inlineFonts(t) })), { template: t, headings: Object.values(SECTION_TITLES) });
const withBullets = (c: ResumeContent, n: number): ResumeContent => ({ ...c, entries: c.entries.map((e) => e.section === "education" ? e : { ...e, bullets: Array.from({ length: n }, (_, i) => ({ ...e.bullets[i % Math.max(1, e.bullets.length)] ?? { id: "x", text: "Built and validated a telemetry decoder", sourceIds: [], origin: "master" as const, locked: false }, id: `${e.experienceId}-${i}` })) }) });

describe("rendered page utilization", () => {
  it("reads the template's printable area", () => {
    expect(templateMarginsPt("jakes")).toEqual({ top: 32.4, bottom: 28.8 });
    expect(templateMarginsPt("compact").top).toBeCloseTo(27.36, 2);
  });

  for (const t of TEMPLATE_IDS) {
    it(`${t}: measured utilization matches the calibrated estimate, with no clipped or overlapping text`, async () => {
      const m = await measure(base, t);
      expect(m.basis).toBe("measured_pdf");
      expect(m.pages).toHaveLength(1);
      expect(m.pages[0]).toMatchObject({ widthPt: 612, heightPt: 792 });
      const estimated = (estimateHeight(base, t) / pageBudget(1, t)) * 0.985;
      expect(Math.abs(m.lastPageUtilization - estimated)).toBeLessThan(0.04);
      expect(m.clippedItems).toBe(0);
      expect(m.overlappingItems).toBe(0);
      expect(m.freeLines).toBeGreaterThan(0);
    }, 30_000);
  }

  it("tells an underfilled page from a full one and detects spill onto an extra page", async () => {
    const sparse = await measure(withBullets(base, 1), "jakes");
    const full = await measure(withBullets(base, 4), "jakes");
    const over = await measure(withBullets(base, 6), "jakes");
    expect(sparse.lastPageUtilization).toBeLessThan(0.7);
    expect(full.pages.length === 1 ? full.lastPageUtilization : 1).toBeGreaterThan(sparse.lastPageUtilization + 0.15);
    expect(over.pages.length).toBeGreaterThan(1);
    expect(over.pages[0].utilization).toBeGreaterThan(0.9);
    expect(over.pages[0].bottomWhitespacePt).toBeGreaterThan(-2);
  }, 60_000);
});
