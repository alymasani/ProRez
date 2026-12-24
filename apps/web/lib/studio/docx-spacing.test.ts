import { describe, expect, it } from "vitest";
import { buildDocx, unzipEntry } from "./docx";
import { TEMPLATE_SPECS } from "./format";

// Word's multiple is of the font's own line height (1.15 em for Times New Roman), not of the font size as in CSS.
describe("Word line pitch", () => {
  it.each(["resume", "cover_letter"] as const)("%s matches the PDF's line height", (kind) => {
    const xml = unzipEntry(buildDocx([{ t: "para", text: "Text" }], { title: "t", author: "a", kind, template: "jakes" }), "word/styles.xml")!.toString("utf8");
    const word = Number(/<w:pPrDefault>.*?w:line="(\d+)"/.exec(xml)![1]) / 240 * 1.15;
    const spec = TEMPLATE_SPECS.jakes;
    expect(word).toBeCloseTo(kind === "resume" ? spec.lineHeight : spec.letterLineHeight, 1);
  });
});
