/**
 * Editable DOCX export (Milestone 6C) without third-party packages: a minimal
 * WordprocessingML package (document, styles, numbering, core properties)
 * written with a small ZIP writer on node:zlib. Real paragraphs, real bullet
 * lists and a right tab stop for dates: no tables, text boxes or images.
 * Core properties carry only the title and the candidate's name.
 */
import { crc32, deflateRawSync, inflateRawSync } from "node:zlib";
import { DEFAULT_TEMPLATE, TEMPLATES, type Block, type TemplateId } from "./render";
import { defaultFormat, TEMPLATE_SPECS, textScale, type FormatSettings } from "./format";

const x = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, "");
const run = (text: string, props = "") => `<w:r>${props ? `<w:rPr>${props}</w:rPr>` : ""}<w:t xml:space="preserve">${x(text)}</w:t></w:r>`;

/**
 * Word layout from the shared template spec (lib/studio/format.ts): margins, sizes and spacing in
 * twips / half-points. Word substitutes its own fonts and line breaking, so line wrapping and page
 * fill can differ from the PDF (documented in RESUME_INTELLIGENCE.md §10); content and order do not.
 */
interface Layout {
  margins: { top: number; bottom: number; left: number; right: number }; body: number; resume: boolean; template: TemplateId;
  line: number; h1: number; h2: number; contact: number; sub: number; before: number; after: number; entry: number; bullet: number; indent: number;
}

function paragraph(b: Block, l: Layout): string {
  const textWidth = 12240 - l.margins.left - l.margins.right;
  switch (b.t) {
    case "name": return `<w:p><w:pPr><w:pStyle w:val="Title"/>${centred(l) ? `<w:jc w:val="center"/>` : ""}</w:pPr>${run(b.text)}</w:p>`;
    case "contact": return `<w:p><w:pPr><w:pStyle w:val="Contact"/>${centred(l) ? `<w:jc w:val="center"/>` : ""}</w:pPr>${run(b.parts.join(" | "))}</w:p>`;
    case "heading": return `<w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr>${run(b.text)}</w:p>`;
    case "entry": {
      const tabs = `<w:tabs><w:tab w:val="right" w:pos="${textWidth}"/></w:tabs>`;
      const line1 = `<w:p><w:pPr><w:pStyle w:val="EntryLine"/><w:keepNext/>${tabs}</w:pPr>${run(b.left, "<w:b/>")}${b.leftTail ? `${run(" | ")}${run(b.leftTail, "<w:i/>")}` : ""}${b.right ? `<w:r><w:tab/></w:r>${run(b.right)}` : ""}</w:p>`;
      const line2 = b.subLeft || b.subRight ? `<w:p><w:pPr><w:pStyle w:val="EntrySub"/><w:keepNext/>${tabs}</w:pPr>${run(b.subLeft, "<w:i/>")}${b.subRight ? `<w:r><w:tab/></w:r>${run(b.subRight, "<w:i/>")}` : ""}</w:p>` : "";
      return line1 + line2;
    }
    case "bullet": return `<w:p><w:pPr><w:pStyle w:val="ListBullet"/><w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr></w:pPr>${b.lead ? `${run(`${b.lead}:`, "<w:b/>")}${run(` ${b.text}`)}` : run(b.text)}</w:p>`;
    case "skill": return `<w:p><w:pPr><w:pStyle w:val="Compact"/></w:pPr>${run(b.label, "<w:b/>")}${run(`: ${b.text}`)}</w:p>`;
    case "para": return `<w:p><w:pPr><w:pStyle w:val="${l.resume ? "Compact" : "Normal"}"/></w:pPr>${run(b.text)}</w:p>`;
    case "gap": return `<w:p><w:pPr><w:pStyle w:val="Compact"/></w:pPr></w:p>`;
    // Reference letter layout: 18pt name over a 1.5pt rule, contact left / address right on a right tab.
    case "letterhead": {
      const rows = Math.max(b.left.length, b.right.length);
      const tabs = `<w:tabs><w:tab w:val="right" w:pos="${textWidth}"/></w:tabs>`;
      const lines = Array.from({ length: rows }, (_, i) => `<w:p><w:pPr><w:spacing w:before="0" w:after="0"/>${tabs}</w:pPr>${run(b.left[i] ?? "")}<w:r><w:tab/></w:r>${run(b.right[i] ?? "")}</w:p>`).join("");
      return `<w:p><w:pPr><w:pBdr><w:bottom w:val="single" w:sz="12" w:space="1" w:color="000000"/></w:pBdr><w:spacing w:before="0" w:after="0"/></w:pPr>${run(b.name, `<w:sz w:val="36"/>`)}</w:p>${lines}`;
    }
    case "dateline": return `<w:p><w:pPr><w:spacing w:before="240" w:after="240"/></w:pPr>${run(b.text)}</w:p>`;
    case "position": return `<w:p><w:pPr><w:spacing w:before="0" w:after="240"/></w:pPr>${run(b.text, "<w:b/>")}</w:p>`;
    case "signoff": return `<w:p><w:pPr><w:spacing w:before="240" w:after="240"/></w:pPr>${run(b.closing)}</w:p><w:p><w:pPr><w:spacing w:before="0" w:after="0"/></w:pPr>${run(b.name)}</w:p>${b.affiliation ? `<w:p>${run(b.affiliation)}</w:p>` : ""}`;
  }
}

/** Name and contact centred: Jake's résumé and Classic; Modern and every letter except Classic's keep them left. */
const centred = (l: Layout) => l.template === "classic" || (l.resume && (l.template === "jakes" || l.template === "compact"));

/** Per-template heading, title and accent (mirrors the HTML templates as closely as Word allows). */
const LOOK: Record<TemplateId, { heading: string; border: string; title: string }> = {
  jakes: { heading: "<w:smallCaps/>", border: "000000", title: "<w:b/>" },
  modern: { heading: `<w:b/><w:color w:val="14213D"/>`, border: "A7B0BE", title: `<w:b/><w:color w:val="14213D"/>` },
  classic: { heading: "<w:b/>", border: "111111", title: `<w:spacing w:val="30"/>` },
  minimal: { heading: `<w:b/><w:color w:val="334155"/>`, border: "D4D4D8", title: `<w:b/><w:color w:val="09090B"/>` },
  compact: { heading: `<w:b/><w:caps/><w:color w:val="0F172A"/>`, border: "0F172A", title: `<w:b/><w:color w:val="0F172A"/>` },
};

/**
 * CSS line-height multiplies the font size; Word's "multiple" spacing multiplies the font's own line height (about 1.15 em
 * for Times New Roman). Dividing by it gives Word the PDF's line pitch, so a full one-page résumé or letter stays on one page.
 */
const NATURAL_LINE: Record<string, number> = { "Times New Roman": 1.15, Arial: 1.15, Calibri: 1.22, Garamond: 1.125 };

function styles(l: Layout): string {
  const face = TEMPLATES[l.template].docxFont;
  const look = LOOK[l.template];
  const font = `<w:rFonts w:ascii="${face}" w:hAnsi="${face}" w:cs="${face}" w:eastAsia="${face}"/>`;
  const sz = l.body;
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
<w:docDefaults><w:rPrDefault><w:rPr>${font}<w:sz w:val="${sz}"/><w:szCs w:val="${sz}"/><w:lang w:val="en-CA"/></w:rPr></w:rPrDefault><w:pPrDefault><w:pPr><w:spacing w:after="${l.resume ? 20 : 180}" w:line="${l.line}" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults>
<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:qFormat/></w:style>
<w:style w:type="paragraph" w:styleId="Title"><w:name w:val="Title"/><w:basedOn w:val="Normal"/><w:qFormat/><w:pPr><w:spacing w:after="40"/></w:pPr><w:rPr>${look.title}<w:sz w:val="${l.h1}"/></w:rPr></w:style>
<w:style w:type="paragraph" w:styleId="Contact"><w:name w:val="Contact"/><w:basedOn w:val="Normal"/><w:pPr><w:spacing w:after="80"/></w:pPr><w:rPr><w:sz w:val="${l.contact}"/></w:rPr></w:style>
<w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:qFormat/><w:pPr><w:keepNext/><w:spacing w:before="${l.before}" w:after="${l.after}"/><w:pBdr><w:bottom w:val="single" w:sz="6" w:space="1" w:color="${look.border}"/></w:pBdr><w:outlineLvl w:val="0"/></w:pPr><w:rPr>${look.heading}<w:sz w:val="${l.h2}"/></w:rPr></w:style>
<w:style w:type="paragraph" w:styleId="EntryLine"><w:name w:val="Entry Line"/><w:basedOn w:val="Normal"/><w:pPr><w:spacing w:before="${l.entry}" w:after="0"/><w:ind w:left="${l.indent}"/></w:pPr></w:style>
<w:style w:type="paragraph" w:styleId="EntrySub"><w:name w:val="Entry Subline"/><w:basedOn w:val="EntryLine"/><w:pPr><w:spacing w:before="0" w:after="0"/></w:pPr><w:rPr><w:sz w:val="${l.sub}"/></w:rPr></w:style>
<w:style w:type="paragraph" w:styleId="Compact"><w:name w:val="Compact"/><w:basedOn w:val="Normal"/><w:pPr><w:spacing w:after="${l.bullet}"/><w:ind w:left="${l.indent}"/></w:pPr><w:rPr><w:sz w:val="${l.body}"/></w:rPr></w:style>
<w:style w:type="paragraph" w:styleId="ListBullet"><w:name w:val="List Bullet"/><w:basedOn w:val="Normal"/><w:pPr><w:spacing w:after="${l.bullet}"/><w:ind w:left="${l.indent + 320}" w:hanging="200"/></w:pPr><w:rPr><w:sz w:val="${l.body}"/></w:rPr></w:style>
</w:styles>`;
}

const numbering = (face: string, left: number) => `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:numbering xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:abstractNum w:abstractNumId="0"><w:multiLevelType w:val="singleLevel"/><w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="bullet"/><w:lvlText w:val="•"/><w:lvlJc w:val="left"/><w:pPr><w:ind w:left="${left}" w:hanging="200"/></w:pPr><w:rPr><w:rFonts w:ascii="${face}" w:hAnsi="${face}"/></w:rPr></w:lvl></w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num></w:numbering>`;

export function buildDocx(blocks: readonly Block[], opts: { title: string; author: string; kind: "resume" | "cover_letter"; template?: TemplateId; dense?: boolean; createdAt?: Date; format?: FormatSettings }): Uint8Array {
  const resume = opts.kind === "resume";
  const fmt: FormatSettings = opts.format ?? { ...defaultFormat(opts.template ?? DEFAULT_TEMPLATE), density: opts.dense ? "compact" : "standard" };
  const template = fmt.template;
  const spec = TEMPLATE_SPECS[template];
  const k = textScale(fmt);
  const tw = (inches: number) => Math.round(inches * 1440 * fmt.marginScale);
  const hp = (pt: number) => Math.max(14, Math.round(pt * k * 2));
  const tp = (pt: number) => Math.round(pt * 20);
  const mm = resume ? spec.resumeMarginsIn : spec.letterMarginsIn;
  const l: Layout = {
    margins: { top: tw(mm.top), bottom: tw(mm.bottom), left: tw(mm.left), right: tw(mm.right) }, resume, template,
    body: hp(resume ? spec.bodyPt : spec.letterBodyPt), line: Math.round(240 * ((resume ? spec.lineHeight : spec.letterLineHeight) / NATURAL_LINE[TEMPLATES[template].docxFont]) * fmt.lineSpacing),
    h1: hp(resume ? spec.h1Pt : spec.h1Pt * 0.8), h2: hp(spec.h2Pt), contact: hp(spec.contactPt), sub: hp(spec.subPt),
    before: tp(spec.sectionGapPt * fmt.sectionSpacing * k), after: tp(spec.headingGapPt * fmt.sectionSpacing * k), entry: tp(spec.entryGapPt * k), bullet: tp(spec.bulletGapPt * fmt.bulletSpacing * k),
    indent: Math.round(spec.indentIn * 1440),
  };
  const created = (opts.createdAt ?? new Date()).toISOString().replace(/\.\d{3}Z$/, "Z");
  const document = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${blocks.map((b) => paragraph(b, l)).join("")}<w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="${l.margins.top}" w:right="${l.margins.right}" w:bottom="${l.margins.bottom}" w:left="${l.margins.left}" w:header="0" w:footer="0" w:gutter="0"/></w:sectPr></w:body></w:document>`;
  const files: [string, string][] = [
    ["[Content_Types].xml", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/><Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/><Override PartName="/word/numbering.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.numbering+xml"/><Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/></Types>`],
    ["_rels/.rels", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/></Relationships>`],
    ["word/_rels/document.xml.rels", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/numbering" Target="numbering.xml"/></Relationships>`],
    ["word/document.xml", document],
    ["word/styles.xml", styles(l)],
    ["word/numbering.xml", numbering(TEMPLATES[template].docxFont, l.indent + 320)],
    ["docProps/core.xml", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"><dc:title>${x(opts.title)}</dc:title><dc:creator>${x(opts.author)}</dc:creator><dcterms:created xsi:type="dcterms:W3CDTF">${created}</dcterms:created></cp:coreProperties>`],
  ];
  return zip(files.map(([name, content]) => [name, Buffer.from(content, "utf8")]));
}

// ---------------------------------------------------------------------------
// ZIP (stored entries deflated; DOS timestamp fixed at 1980-01-01)
// ---------------------------------------------------------------------------

export function zip(entries: readonly [string, Buffer][]): Uint8Array {
  const locals: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  for (const [name, data] of entries) {
    const nameBuf = Buffer.from(name, "utf8");
    const compressed = deflateRawSync(data);
    const crc = crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4); local.writeUInt16LE(0x0800, 6); local.writeUInt16LE(8, 8);
    local.writeUInt16LE(0, 10); local.writeUInt16LE(0x21, 12); local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(compressed.length, 18); local.writeUInt32LE(data.length, 22); local.writeUInt16LE(nameBuf.length, 26); local.writeUInt16LE(0, 28);
    locals.push(local, nameBuf, compressed);
    const dir = Buffer.alloc(46);
    dir.writeUInt32LE(0x02014b50, 0); dir.writeUInt16LE(20, 4); dir.writeUInt16LE(20, 6); dir.writeUInt16LE(0x0800, 8); dir.writeUInt16LE(8, 10);
    dir.writeUInt16LE(0, 12); dir.writeUInt16LE(0x21, 14); dir.writeUInt32LE(crc, 16); dir.writeUInt32LE(compressed.length, 20); dir.writeUInt32LE(data.length, 24);
    dir.writeUInt16LE(nameBuf.length, 28); dir.writeUInt32LE(offset, 42);
    central.push(dir, nameBuf);
    offset += 30 + nameBuf.length + compressed.length;
  }
  const centralBuf = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(entries.length, 8); end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(centralBuf.length, 12); end.writeUInt32LE(offset, 16);
  return new Uint8Array(Buffer.concat([...locals, centralBuf, end]));
}

/** Reads one entry from a ZIP (central directory lookup); null when absent. */
export function unzipEntry(bytes: Uint8Array, name: string): Buffer | null {
  const buf = Buffer.from(bytes);
  const eocd = buf.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  if (eocd < 0) return null;
  const count = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  for (let i = 0; i < count && p + 46 <= buf.length; i++) {
    const method = buf.readUInt16LE(p + 10), size = buf.readUInt32LE(p + 20);
    const nameLen = buf.readUInt16LE(p + 28), extra = buf.readUInt16LE(p + 30), comment = buf.readUInt16LE(p + 32), local = buf.readUInt32LE(p + 42);
    const entry = buf.subarray(p + 46, p + 46 + nameLen).toString("utf8");
    if (entry === name) {
      const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
      const data = buf.subarray(start, start + size);
      return method === 8 ? inflateRawSync(data) : method === 0 ? Buffer.from(data) : null;
    }
    p += 46 + nameLen + extra + comment;
  }
  return null;
}

/** Paragraph text of a DOCX (tabs kept as spaces), in document order. */
export function docxText(bytes: Uint8Array): string {
  const xml = unzipEntry(bytes, "word/document.xml")?.toString("utf8");
  if (!xml) throw new Error("Not a DOCX document (word/document.xml missing).");
  const decode = (s: string) => s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, "&");
  return [...xml.matchAll(/<w:p[ >][\s\S]*?<\/w:p>|<w:p\/>/g)].map((m) =>
    [...m[0].matchAll(/<w:t[^>]*>([\s\S]*?)<\/w:t>|<w:tab\/>/g)].map((t) => (t[1] === undefined ? " " : decode(t[1]))).join("")).join("\n");
}

export interface DocxCrossValidation {
  valid: boolean;
  xmlText: string;
  mammothText: string;
  xmlRecall: number;
  mammothRecall: number;
  discrepancies: string[];
}

/**
 * Independent DOCX cross-validation: compares our OOXML paragraph extractor
 * against mammoth's independent DOCX parser.
 */
export async function crossValidateDocx(bytes: Uint8Array, expectedText: string): Promise<DocxCrossValidation> {
  const { words } = await import("./master");
  const calc = (gotText: string) => {
    const want = words(expectedText), got = words(gotText.replace(/\s+/g, " "));
    if (!want.size) return 1;
    let n = 0;
    for (const w of want) if (got.has(w)) n++;
    return n / want.size;
  };
  let xmlText = "";
  let mammothText = "";
  const discrepancies: string[] = [];
  let valid = true;
  try {
    xmlText = docxText(bytes);
  } catch (e) {
    valid = false;
    discrepancies.push(`OOXML check failed: ${e instanceof Error ? e.message : String(e)}`);
  }
  try {
    const mammoth = await import("mammoth");
    const res = await mammoth.extractRawText({ buffer: Buffer.from(bytes) });
    mammothText = res.value;
  } catch (e) {
    valid = false;
    discrepancies.push(`Mammoth DOCX parse failed: ${e instanceof Error ? e.message : String(e)}`);
  }
  const xmlRecall = valid ? calc(xmlText) : 0;
  const mammothRecall = valid ? calc(mammothText) : 0;
  if (valid && Math.abs(xmlRecall - mammothRecall) > 0.05) {
    discrepancies.push(`DOCX parser disagreement: ooxml=${Math.round(xmlRecall * 100)}%, mammoth=${Math.round(mammothRecall * 100)}%`);
  }
  return { valid, xmlText, mammothText, xmlRecall, mammothRecall, discrepancies };
}
