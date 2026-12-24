/** Cover Letter Studio V2 reference template ("reference-v1"): blocks, flag, date, and a real Chromium render. */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { LetterContent } from "./content";
import { letterContentSchema } from "./content";
import { buildDocx, docxText } from "./docx";
import { createChromiumRenderer, extractPdf, type PdfRenderer } from "./pdf";
import { blocksText, blocksToHtml, letterBlocks } from "./render";
import { REFERENCE_LONG_LETTER_WORDS, referenceBodyPt, referenceDate, referenceTemplateEnabled } from "./letter-reference";

// Realistic prose (average English word length), so page-fill checks match real letters.
const PROSE = "At my internship I rebuilt a slow automation into smaller child flows so each part could be tested on its own and the whole run took seconds instead of minutes. I learned to read the logs before guessing and to write down what I expected to happen first.".split(" ");
const para = (id: string, words: number) => ({ id, text: Array.from({ length: words }, (_, i) => PROSE[i % PROSE.length]).join(" ") + ".", sourceIds: [], origin: "ai" as const });
const letter = (paragraphs: LetterContent["paragraphs"], extra: Partial<LetterContent> = {}): LetterContent => ({
  kind: "cover_letter", header: { name: "Sam Rivera", headline: "", email: "sam@example.com", phone: "403-555-0100", location: "Calgary, AB", links: [{ label: "GitHub", url: "https://github.com/example" }] },
  date: "December 18th, 2026", recipient: { company: "Example Corp", lines: [] }, greeting: "Dear Hiring Manager,", paragraphs, closing: "Sincerely,", signature: "Sam Rivera",
  tone: "conversational", length: "standard", layout: "reference-v1", position: "Software Developer Intern", ...extra,
});

describe("reference letter template", () => {
  it("is off unless PROREZ_LETTER_TEMPLATE=reference", () => {
    expect(referenceTemplateEnabled({})).toBe(false);
    expect(referenceTemplateEnabled({ PROREZ_LETTER_TEMPLATE: "reference" })).toBe(true);
  });

  it("letters without a layout keep the existing blocks (old versions render unchanged)", () => {
    const old = letter([para("p1", 40)], { layout: undefined, position: undefined });
    delete old.layout; delete old.position;
    expect(letterContentSchema.safeParse(old).success).toBe(true);
    expect(letterBlocks(old).some((b) => b.t === "letterhead")).toBe(false);
  });

  it("builds letterhead, date, position, salutation, body and sign-off in reading order", () => {
    const b = letterBlocks(letter([para("p1", 40), para("p2", 40)]));
    expect(b.map((x) => x.t)).toEqual(["letterhead", "dateline", "position", "para", "para", "para", "signoff"]);
    expect(b[0]).toMatchObject({ name: "Sam Rivera", left: ["sam@example.com", "403-555-0100"], right: ["Calgary, AB", "github.com/example"] });
    expect(blocksText(b)).toContain("Software Developer Intern");
  });

  it("signs once, with the owner's line under the name", () => {
    const text = blocksText(letterBlocks(letter([para("p1", 40)], { affiliation: "Student of Example School" })));
    expect(text.endsWith("Sincerely,\nSam Rivera\nStudent of Example School")).toBe(true);
    expect(text.match(/Sam Rivera/g)).toHaveLength(2);
    expect(blocksText(letterBlocks(letter([para("p1", 40)]))).endsWith("Sincerely,\nSam Rivera")).toBe(true);
  });

  it("formats ordinal dates inline, as both reference PDFs print them", () => {
    expect(referenceDate(new Date("2026-06-04T12:00:00Z"))).toBe("June 4th, 2026");
    expect(referenceDate(new Date("2026-12-01T12:00:00Z"))).toBe("December 1st, 2026");
    expect(referenceDate(new Date("2026-12-22T12:00:00Z"))).toBe("December 22nd, 2026");
    expect(referenceDate(new Date("2026-12-13T12:00:00Z"))).toBe("December 13th, 2026");
    expect(blocksToHtml(letterBlocks(letter([para("p1", 20)])), { title: "t", kind: "cover_letter" })).toContain('<p class="ref-date">December 18th, 2026</p>');
  });

  it("steps the body from 12 pt to 11 pt for long letters", () => {
    expect(referenceBodyPt(letterBlocks(letter([para("p1", 120), para("p2", 120)])))).toBe(12);
    expect(referenceBodyPt(letterBlocks(letter([para("p1", 200), para("p2", REFERENCE_LONG_LETTER_WORDS - 150)])))).toBe(11);
  });

  it("DOCX keeps every line of the reference layout", async () => {
    const b = letterBlocks(letter([para("p1", 40)]));
    const text = await docxText(buildDocx(b, { title: "Sam Rivera - Cover Letter", author: "Sam Rivera", kind: "cover_letter" }));
    for (const s of ["Sam Rivera", "sam@example.com", "Calgary, AB", "December 18th, 2026", "Software Developer Intern", "Dear Hiring Manager,", "Sincerely,"]) expect(text).toContain(s);
  });
});

describe("reference letter PDF (headless Chromium)", () => {
  let renderer: PdfRenderer;
  beforeAll(async () => { renderer = await createChromiumRenderer(); }, 30_000);
  afterAll(async () => { await renderer?.close(); });

  // Up to the 'detailed' target (450 words) plus a 4-paragraph standard letter.
  it.each([[4, 70], [4, 90], [5, 90]])("%i paragraphs of %i words stay on one page with extractable text", async (n, words) => {
    const c = letter(Array.from({ length: n }, (_, i) => para(`p${i}`, words)));
    const blocks = letterBlocks(c);
    const info = await extractPdf(await renderer.render(blocksToHtml(blocks, { title: "Sam Rivera - Cover Letter", kind: "cover_letter" })));
    expect(info.pages).toBe(1);
    for (const s of ["Sam Rivera", "sam@example.com", "403-555-0100", "Software Developer Intern", "Dear Hiring Manager,", "Sincerely,"]) expect(info.text).toContain(s);
    expect(info.text.indexOf("Dear Hiring Manager")).toBeLessThan(info.text.indexOf("Sincerely"));
  }, 30_000);
});
