/** Real headless-Chromium PDF export + pdf.js extraction (no network; ~2 s). */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { exportChecks } from "./ats";
import { SECTION_TITLES } from "./content";
import { baseResume } from "./master";
import { createChromiumRenderer, crossValidatePdf, extractPdf, inlineFonts, type PdfRenderer } from "./pdf";
import { buildDocx, crossValidateDocx, docxText } from "./docx";
import { TEMPLATE_IDS, TEMPLATES, blocksText, blocksToHtml, letterBlocks, resumeBlocks } from "./render";
import { largeEvidence, sampleEvidence } from "./test-fixtures";

let renderer: PdfRenderer;
beforeAll(async () => { renderer = await createChromiumRenderer(); }, 30_000);
afterAll(async () => { await renderer?.close(); });

describe("PDF export", () => {
  it.each(TEMPLATE_IDS)("%s: produces a one-page PDF with extractable text, correct reading order and no generation metadata", async (template) => {
    const r = baseResume(sampleEvidence(), []);
    const blocks = resumeBlocks(r);
    const fonts = await inlineFonts(template);
    expect(fonts).toContain(TEMPLATES[template].family);
    const pdf = await renderer.render(blocksToHtml(blocks, { title: "Sam Rivera - Resume", kind: "resume", template, fonts }));
    expect(Buffer.from(pdf.subarray(0, 5)).toString()).toBe("%PDF-");
    const info = await extractPdf(pdf);
    const expected = blocksText(blocks);
    const pdfCross = await crossValidatePdf(pdf, expected);
    const docx = buildDocx(blocks, { title: "Sam Rivera - Resume", author: r.header.name, kind: "resume", template });
    const docxCross = await crossValidateDocx(docx, expected);
    const headings = r.sectionOrder.filter((s) => blocks.some((b) => b.t === "heading" && b.text === SECTION_TITLES[s])).map((s) => SECTION_TITLES[s]);
    const checks = exportChecks({ kind: "resume", expected, headings, email: r.header.email, phone: r.header.phone, pageLimit: 1, pdf: info, docx: docxText(docx), pdfCross, docxCross });
    expect(checks.filter((c) => c.status !== "pass")).toEqual([]);
    expect(pdfCross.nativeRecall).toBeGreaterThanOrEqual(0.99);
    expect(pdfCross.unpdfRecall).toBeGreaterThanOrEqual(0.99);
    expect(docxCross.mammothRecall).toBeGreaterThanOrEqual(0.99);
    expect(info.pages).toBe(1);
    expect(info.title).toBe("Sam Rivera - Resume");
  }, 30_000);

  it.each(TEMPLATE_IDS)("%s: cover letter text extracts in order", async (template) => {
    const letter = { kind: "cover_letter" as const, header: { name: "Sam Rivera", headline: "", email: "sam@example.com", phone: "403-555-0100", location: "Calgary, AB", links: [] }, date: "November 30, 2026",
      recipient: { company: "Example Corp", lines: [] }, greeting: "Dear Hiring Manager,", paragraphs: [{ id: "p1", text: "I am applying for the Firmware Engineer role at Example Corp.", sourceIds: [], origin: "ai" as const }, { id: "p2", text: "At Example Labs I built a telemetry pipeline in C++.", sourceIds: [], origin: "ai" as const }],
      closing: "Sincerely,", signature: "Sam Rivera", tone: "formal" as const, length: "standard" as const };
    const blocks = letterBlocks(letter);
    const info = await extractPdf(await renderer.render(blocksToHtml(blocks, { title: "t", kind: "cover_letter", template, fonts: await inlineFonts(template) })));
    const checks = exportChecks({ kind: "cover_letter", expected: blocksText(blocks), headings: [], email: "sam@example.com", phone: "403-555-0100", pageLimit: 1, pdf: info, docx: null });
    expect(checks.filter((c) => c.status !== "pass")).toEqual([]);
  }, 30_000);

  it.each(TEMPLATE_IDS)("%s: a base résumé from a large master record prints on one page", async (template) => {
    const r = baseResume(largeEvidence(template), []);
    const info = await extractPdf(await renderer.render(blocksToHtml(resumeBlocks(r), { title: "t", kind: "resume", template, fonts: await inlineFonts(template) })));
    expect(info.pages).toBe(1);
  }, 30_000);

  it("detects a résumé that overflows its page limit", async () => {
    const r = baseResume(sampleEvidence(), []);
    const long = r.entries[0];
    long.bullets = Array.from({ length: 12 }, (_, i) => ({ id: `b${i}`, text: `Cut report generation time from 2 minutes to 15 seconds by rewriting Python ETL jobs and documenting every step ${"carefully ".repeat(12)}`, sourceIds: [], origin: "manual" as const }));
    r.entries = [long, { ...long, experienceId: "x2" }, { ...long, experienceId: "x3" }];
    const blocks = resumeBlocks(r);
    const info = await extractPdf(await renderer.render(blocksToHtml(blocks, { title: "t", kind: "resume" })));
    expect(info.pages).toBeGreaterThan(1);
    const pages = exportChecks({ kind: "resume", expected: blocksText(blocks), headings: [], email: "", phone: "", pageLimit: 1, pdf: info, docx: null }).find((c) => c.id === "pages");
    expect(pages?.status).toBe("fail");
  }, 30_000);
});
