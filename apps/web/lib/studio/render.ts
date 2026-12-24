/**
 * Employer-facing document layout (Milestone 6C). The default template follows
 * the owner's LaTeX résumé (Jake's Résumé): CMU Serif (Computer Modern),
 * small-caps section headings over a rule, bold title with right-aligned dates,
 * an italic second line (organization | technologies … location), compact
 * bullets. "Modern" and "Classic" restyle the same blocks (see TEMPLATES).
 * One block model feeds the HTML preview, the PDF (headless Chromium in the
 * worker) and the DOCX writer. Single column, real text, ligatures off (clean
 * ATS extraction), no images, no generation metadata. All text is escaped.
 */
import { SECTION_TITLES, type LetterContent, type ResumeContent } from "./content";
import { REFERENCE_LETTER_CSS, REFERENCE_MARGIN, referenceLetterBlocks, referenceBodyPt } from "./letter-reference";
import { DEFAULT_TEMPLATE, defaultFormat, isTemplate, marginCss, TEMPLATE_IDS, TEMPLATE_SPECS, textScale, type FormatSettings, type TemplateId } from "./format";

export type Block =
  | { t: "name"; text: string }
  | { t: "contact"; parts: string[] }
  | { t: "heading"; text: string }
  | { t: "entry"; left: string; leftTail: string; right: string; subLeft: string; subRight: string }
  | { t: "bullet"; text: string; lead?: string }
  | { t: "skill"; label: string; text: string }
  | { t: "para"; text: string }
  | { t: "gap" }
  // Cover letter reference layout ("reference-v1", lib/studio/letter-reference.ts)
  | { t: "letterhead"; name: string; left: string[]; right: string[] }
  | { t: "dateline"; text: string }
  | { t: "position"; text: string }
  | { t: "signoff"; closing: string; name: string; affiliation?: string };

/** Section order of the owner's résumé (summary first only when present). */
export const DEFAULT_SECTION_ORDER = ["summary", "education", "experience", "projects", "skills", "awards"] as const;

/** Keeps the leading technologies that fit on one line with the rest of it (layout only; nothing is added). */
export function fitTech(tech: string, room: number): string {
  const items = tech.split(/,\s*/).filter(Boolean);
  const kept: string[] = [];
  for (const item of items) {
    if ([...kept, item].join(", ").length > room) break;
    kept.push(item);
  }
  return kept.join(", ");
}

/** Technologies a single-line ("fit") entry layout would leave out, per entry (reported, never silent). */
export function hiddenTechnologies(c: ResumeContent): { entry: string; hidden: string[] }[] {
  const out: { entry: string; hidden: string[] }[] = [];
  for (const e of c.entries) {
    if (!e.technologies || (e.section !== "projects" && e.section !== "experience")) continue;
    const room = e.section === "projects" ? Math.max(0, 88 - e.title.length - e.dates.length) : Math.max(0, 100 - e.organization.length - e.location.length);
    const kept = fitTech(e.technologies, room).split(/,\s*/).filter(Boolean);
    const all = e.technologies.split(/,\s*/).filter(Boolean);
    if (kept.length < all.length) out.push({ entry: e.title, hidden: all.slice(kept.length) });
  }
  return out;
}

/**
 * Block model of a résumé. `technologies: "full"` (default since M13) renders every
 * technology on the entry line, wrapping when long; "fit" is the pre-M13 single-line
 * truncation, kept only to reproduce documents approved before format snapshots.
 */
export function resumeBlocks(c: ResumeContent, opts: { technologies?: "full" | "fit"; compactSingleBulletProjects?: boolean } = {}): Block[] {
  const fit = opts.technologies === "fit";
  const compactSingleProjects = opts.compactSingleBulletProjects ?? false;
  const b: Block[] = [{ t: "name", text: c.header.name }];
  const contact = [c.header.phone, c.header.email, c.header.location, ...c.header.links.map((l) => l.url)].filter(Boolean);
  if (contact.length) b.push({ t: "contact", parts: contact });
  for (const section of c.sectionOrder) {
    if (section === "summary") {
      if (!c.summary.text.trim()) continue;
      b.push({ t: "heading", text: SECTION_TITLES.summary }, { t: "para", text: c.summary.text });
    } else if (section === "skills") {
      const groups = c.skills.filter((g) => g.items.length);
      if (!groups.length) continue;
      b.push({ t: "heading", text: SECTION_TITLES.skills });
      for (const g of groups) b.push({ t: "skill", label: g.group, text: g.items.join(", ") });
    } else if (section === "awards") {
      if (!c.awards.length) continue;
      b.push({ t: "heading", text: SECTION_TITLES.awards });
      for (const a of c.awards) b.push({ t: "bullet", text: a });
    } else {
      const entries = c.entries.filter((e) => e.section === section);
      if (!entries.length) continue;
      b.push({ t: "heading", text: SECTION_TITLES[section] });
      for (const e of entries) {
        if (section === "projects") {
          if (compactSingleProjects && e.bullets.length === 1) {
            b.push({ t: "bullet", lead: e.title, text: e.bullets[0].text });
            continue;
          }
          b.push({ t: "entry", left: e.title, leftTail: fit ? fitTech(e.technologies, Math.max(0, 88 - e.title.length - e.dates.length)) : e.technologies, right: e.dates, subLeft: "", subRight: "" });
        } else if (section === "education") {
          const single = !e.bullets.length && !e.location; // certification-style line: "Title … 2024"
          b.push(single
            ? { t: "entry", left: e.title, leftTail: "", right: e.dates, subLeft: "", subRight: "" }
            : { t: "entry", left: e.organization || e.title, leftTail: "", right: e.location, subLeft: e.organization ? e.title : "", subRight: e.dates });
        } else {
          const tech = fit ? fitTech(e.technologies, Math.max(0, 100 - e.organization.length - e.location.length)) : e.technologies;
          b.push({ t: "entry", left: e.title, leftTail: "", right: e.dates, subLeft: [e.organization, tech].filter(Boolean).join(" | "), subRight: e.location });
        }
        for (const bullet of e.bullets) b.push({ t: "bullet", text: bullet.text });
      }
    }
  }
  return b;
}

export function letterBlocks(c: LetterContent): Block[] {
  if (c.layout === "reference-v1") return referenceLetterBlocks(c);
  const contact = [c.header.phone, c.header.email, c.header.location, ...c.header.links.map((l) => l.url)].filter(Boolean);
  const b: Block[] = [{ t: "name", text: c.header.name }];
  if (contact.length) b.push({ t: "contact", parts: contact });
  b.push({ t: "gap" }, { t: "para", text: c.date }, { t: "gap" });
  for (const line of [c.recipient.company, ...c.recipient.lines].filter(Boolean)) b.push({ t: "para", text: line });
  b.push({ t: "gap" }, { t: "para", text: c.greeting });
  for (const p of c.paragraphs) b.push({ t: "para", text: p.text });
  b.push({ t: "para", text: c.closing }, { t: "para", text: c.signature });
  return b;
}

/**
 * Small caps built from real characters (initial at full size, the rest as
 * uppercase at 80%). Synthesized font-variant small caps lose their text
 * mapping in the PDF, and ATS parsers then read only the first letter.
 */
const smallCaps = (text: string) => text.split(/(\s+)/).map((w) => (/\S/.test(w) ? `${esc(w[0].toUpperCase())}<span class="sc">${esc(w.slice(1).toUpperCase())}</span>` : w)).join("");

export const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");

// ---------------------------------------------------------------------------
// Templates: one block model, three layouts. Each is single-column real text
// (ATS-safe); they differ only in type, header and heading treatment.
// ---------------------------------------------------------------------------

export { DEFAULT_TEMPLATE, isTemplate, TEMPLATE_IDS, type TemplateId };

interface FontFile { file: string; weight: number; style: "normal" | "italic" }
interface TemplateDef {
  id: TemplateId; label: string; description: string;
  /** CSS family name of the bundled font, its folder under public/fonts and the files. */
  family: string; dir: string; files: readonly FontFile[]; stack: string;
  /** Word has no bundled fonts; the DOCX uses a close, commonly installed face. */
  docxFont: string;
  heading(text: string): string;
  margins: { resume: string; letter: string };
  resumeCss(pt: (n: number) => string): string;
  letterCss: string;
}

const NO_LIGATURES = `font-variant-ligatures:none;font-feature-settings:"liga" 0,"clig" 0;font-kerning:normal`;
const STRUCTURE = `.entry{break-inside:avoid;break-after:avoid}.row{display:flex;justify-content:space-between;align-items:baseline;gap:14pt;margin:0}.row .r{white-space:nowrap;text-align:right}h2{break-after:avoid}li{break-inside:avoid}`;

export const TEMPLATES: Record<TemplateId, TemplateDef> = {
  jakes: {
    id: "jakes", label: "Jake's Résumé", description: "The LaTeX classic: Computer Modern, small-caps headings over a rule.",
    family: "CMU Serif", dir: "cmu-serif", stack: `"CMU Serif","Latin Modern Roman","Computer Modern",Georgia,serif`, docxFont: "Times New Roman",
    files: [
      { file: "cmu-serif-500-roman.woff2", weight: 400, style: "normal" },
      { file: "cmu-serif-500-italic.woff2", weight: 400, style: "italic" },
      { file: "cmu-serif-700-roman.woff2", weight: 700, style: "normal" },
      { file: "cmu-serif-700-italic.woff2", weight: 700, style: "italic" },
    ],
    heading: smallCaps,
    margins: { resume: "0.45in 0.5in 0.4in", letter: "0.9in 1in" },
    resumeCss: (pt) => `body{font-size:${pt(10.6)};line-height:1.2;color:#000}`
      + `h1{font-size:${pt(25)};font-weight:700;text-align:center;margin:0;line-height:1.1}`
      + `.contact{text-align:center;font-size:${pt(9.6)};margin:1pt 0 2pt}.contact span{text-decoration:underline;text-decoration-thickness:0.5pt;text-underline-offset:1.5pt}.contact span:first-child,.contact span:nth-child(3){text-decoration:none}`
      + `h2{font-size:${pt(12.4)};font-weight:400;letter-spacing:.01em;border-bottom:0.6pt solid #000;margin:${pt(7)} 0 ${pt(3.5)};padding:0 0 1pt}`
      + `h2 .sc{font-size:80%}.entry{margin:${pt(2.5)} 0 0 0.11in}`
      + `.row.sub{font-size:${pt(9.6)};font-style:italic}.row .l i{font-size:${pt(9.8)}}`
      + `ul{margin:${pt(1.5)} 0 0 0.11in;padding-left:0.22in}li{font-size:${pt(9.9)};line-height:1.22;margin:0 0 ${pt(0.8)}}li::marker{font-size:${pt(10)}}`
      + `.skill{margin:0 0 ${pt(0.6)} 0.11in;font-size:${pt(9.9)}}.para{margin:${pt(1)} 0.11in 0;font-size:${pt(9.9)}}`,
    letterCss: `body{font-size:11.5pt;line-height:1.42;color:#000}h1{font-size:20pt;font-weight:700;margin:0 0 2pt}.contact{font-size:10pt;margin:0 0 6pt}.contact span{text-decoration:underline;text-underline-offset:1.5pt}.contact span:first-child{text-decoration:none}`,
  },
  modern: {
    id: "modern", label: "Modern", description: "Clean sans serif, name on the left, navy headings with a light rule.",
    family: "Source Sans 3", dir: "source-sans-3", stack: `"Source Sans 3","Source Sans Pro",Arial,Helvetica,sans-serif`, docxFont: "Calibri",
    files: [
      { file: "source-sans-3-latin-400-normal.woff2", weight: 400, style: "normal" },
      { file: "source-sans-3-latin-400-italic.woff2", weight: 400, style: "italic" },
      { file: "source-sans-3-latin-600-normal.woff2", weight: 600, style: "normal" },
      { file: "source-sans-3-latin-600-italic.woff2", weight: 600, style: "italic" },
    ],
    heading: esc,
    margins: { resume: "0.5in 0.55in 0.45in", letter: "0.9in 1in" },
    resumeCss: (pt) => `body{font-size:${pt(10.3)};line-height:1.27;color:#1b1f24}b{font-weight:600}`
      + `h1{font-size:${pt(23)};font-weight:600;letter-spacing:-.005em;margin:0;line-height:1.05;color:#14213d}`
      + `.contact{font-size:${pt(9.5)};margin:${pt(3)} 0 ${pt(2)};color:#3a4250}`
      + `h2{font-size:${pt(11)};font-weight:600;color:#14213d;letter-spacing:.02em;border-bottom:0.75pt solid #a7b0be;margin:${pt(9)} 0 ${pt(3)};padding:0 0 ${pt(1.5)}}`
      + `.entry{margin:${pt(3.5)} 0 0}.row .r{color:#3a4250;font-size:${pt(9.7)}}.row .l i{font-style:normal;color:#3a4250;font-size:${pt(9.7)}}`
      + `.row.sub{font-size:${pt(9.7)};color:#3a4250}`
      + `ul{margin:${pt(1.5)} 0 0;padding-left:0.2in}li{font-size:${pt(10)};line-height:1.27;margin:0 0 ${pt(1)}}li::marker{color:#14213d}`
      + `.skill{margin:0 0 ${pt(1)};font-size:${pt(10)}}.para{margin:${pt(1)} 0 0;font-size:${pt(10)}}`,
    letterCss: `body{font-size:11pt;line-height:1.45;color:#1b1f24}h1{font-size:20pt;font-weight:600;color:#14213d;margin:0 0 3pt}.contact{font-size:9.5pt;color:#3a4250;margin:0 0 6pt;padding-bottom:8pt;border-bottom:0.75pt solid #a7b0be}`,
  },
  classic: {
    id: "classic", label: "Classic", description: "Garamond, centred letter-spaced name, headings that run into a hairline.",
    family: "EB Garamond", dir: "eb-garamond", stack: `"EB Garamond",Garamond,"Times New Roman",serif`, docxFont: "Garamond",
    files: [
      { file: "eb-garamond-latin-400-normal.woff2", weight: 400, style: "normal" },
      { file: "eb-garamond-latin-400-italic.woff2", weight: 400, style: "italic" },
      { file: "eb-garamond-latin-600-normal.woff2", weight: 600, style: "normal" },
      { file: "eb-garamond-latin-600-italic.woff2", weight: 600, style: "italic" },
    ],
    heading: esc,
    margins: { resume: "0.5in 0.6in 0.45in", letter: "0.9in 1in" },
    resumeCss: (pt) => `body{font-size:${pt(11.2)};line-height:1.2;color:#111}b{font-weight:600}`
      + `h1{font-size:${pt(26)};font-weight:400;letter-spacing:.06em;text-align:center;margin:0;line-height:1.05}`
      + `.contact{text-align:center;font-size:${pt(10.4)};margin:${pt(2)} 0 ${pt(2)}}`
      + `h2{display:flex;align-items:baseline;gap:7pt;font-size:${pt(12.6)};font-weight:600;margin:${pt(8)} 0 ${pt(2.5)}}h2::after{content:"";flex:1;border-bottom:0.5pt solid #111;transform:translateY(-3pt)}`
      + `.entry{margin:${pt(3)} 0 0}.row .r{font-style:italic}.row.sub{font-size:${pt(10.6)};font-style:italic}.row .l i{font-size:${pt(10.6)}}`
      + `ul{margin:${pt(1)} 0 0;padding-left:0.22in}li{font-size:${pt(10.8)};line-height:1.2;margin:0 0 ${pt(0.8)}}`
      + `.skill{margin:0 0 ${pt(0.8)};font-size:${pt(10.8)}}.para{margin:${pt(1)} 0 0;font-size:${pt(10.8)}}`,
    letterCss: `body{font-size:12pt;line-height:1.4;color:#111}h1{font-size:22pt;font-weight:400;letter-spacing:.06em;text-align:center;margin:0 0 2pt}.contact{text-align:center;font-size:10.5pt;margin:0 0 8pt}`,
  },
  minimal: {
    id: "minimal", label: "Modern Minimal", description: "Monochrome sans serif, subtle left-accent headings and clean whitespace.",
    family: "Source Sans 3", dir: "source-sans-3", stack: `"Source Sans 3","Source Sans Pro",Arial,Helvetica,sans-serif`, docxFont: "Arial",
    files: [
      { file: "source-sans-3-latin-400-normal.woff2", weight: 400, style: "normal" },
      { file: "source-sans-3-latin-400-italic.woff2", weight: 400, style: "italic" },
      { file: "source-sans-3-latin-600-normal.woff2", weight: 600, style: "normal" },
      { file: "source-sans-3-latin-600-italic.woff2", weight: 600, style: "italic" },
    ],
    heading: esc,
    margins: { resume: "0.5in 0.55in 0.45in", letter: "0.9in 1in" },
    resumeCss: (pt) => `body{font-size:${pt(10.2)};line-height:1.28;color:#18181b}b{font-weight:600}`
      + `h1{font-size:${pt(22)};font-weight:600;letter-spacing:-.01em;margin:0;line-height:1.08;color:#09090b}`
      + `.contact{font-size:${pt(9.3)};margin:${pt(3)} 0 ${pt(6)};padding-bottom:${pt(4)};border-bottom:0.5pt solid #d4d4d8;color:#52525b}`
      + `h2{font-size:${pt(10.8)};font-weight:600;color:#18181b;letter-spacing:.03em;border-left:2.2pt solid #334155;padding-left:${pt(6)};margin:${pt(9)} 0 ${pt(3.5)}}`
      + `.entry{margin:${pt(4)} 0 0}.row .r{color:#52525b;font-size:${pt(9.5)}}.row .l i{font-style:normal;color:#52525b;font-size:${pt(9.5)}}`
      + `.row.sub{font-size:${pt(9.5)};color:#52525b}`
      + `ul{margin:${pt(1.5)} 0 0;padding-left:0.18in}li{font-size:${pt(9.9)};line-height:1.28;margin:0 0 ${pt(1)}}li::marker{color:#52525b}`
      + `.skill{margin:0 0 ${pt(1)};font-size:${pt(9.9)}}.para{margin:${pt(1)} 0 0;font-size:${pt(9.9)}}`,
    letterCss: `body{font-size:11pt;line-height:1.45;color:#18181b}h1{font-size:19.5pt;font-weight:600;color:#09090b;margin:0 0 3pt}.contact{font-size:9.5pt;color:#52525b;margin:0 0 8pt;padding-bottom:8pt;border-bottom:0.5pt solid #d4d4d8}`,
  },
  compact: {
    id: "compact", label: "Compact Technical", description: "High-density engineering layout with uppercase rules for tight 1-page fits.",
    family: "Source Sans 3", dir: "source-sans-3", stack: `"Source Sans 3","Source Sans Pro",Arial,Helvetica,sans-serif`, docxFont: "Calibri",
    files: [
      { file: "source-sans-3-latin-400-normal.woff2", weight: 400, style: "normal" },
      { file: "source-sans-3-latin-400-italic.woff2", weight: 400, style: "italic" },
      { file: "source-sans-3-latin-600-normal.woff2", weight: 600, style: "normal" },
      { file: "source-sans-3-latin-600-italic.woff2", weight: 600, style: "italic" },
    ],
    heading: (t) => esc(t.toUpperCase()),
    margins: { resume: "0.38in 0.45in 0.35in", letter: "0.85in 0.95in" },
    resumeCss: (pt) => `body{font-size:${pt(9.8)};line-height:1.16;color:#111827}b{font-weight:600}`
      + `h1{font-size:${pt(20.5)};font-weight:600;text-align:center;margin:0;line-height:1.05;color:#0f172a}`
      + `.contact{text-align:center;font-size:${pt(9.1)};margin:${pt(2)} 0 ${pt(3)};color:#334155}`
      + `h2{font-size:${pt(10.2)};font-weight:600;color:#0f172a;letter-spacing:.06em;border-top:0.5pt solid #cbd5e1;border-bottom:0.8pt solid #0f172a;margin:${pt(6)} 0 ${pt(2.5)};padding:${pt(1.2)} 0}`
      + `.entry{margin:${pt(2.2)} 0 0}.row .r{color:#334155;font-size:${pt(9.2)}}.row .l i{font-style:normal;color:#334155;font-size:${pt(9.2)}}`
      + `.row.sub{font-size:${pt(9.2)};color:#334155}`
      + `ul{margin:${pt(1)} 0 0;padding-left:0.18in}li{font-size:${pt(9.5)};line-height:1.16;margin:0 0 ${pt(0.6)}}li::marker{color:#334155}`
      + `.skill{margin:0 0 ${pt(0.6)};font-size:${pt(9.5)}}.para{margin:${pt(0.8)} 0 0;font-size:${pt(9.5)}}`,
    letterCss: `body{font-size:10.5pt;line-height:1.38;color:#111827}h1{font-size:19pt;font-weight:600;color:#0f172a;margin:0 0 2pt}.contact{font-size:9.3pt;color:#334155;margin:0 0 8pt;padding-bottom:6pt;border-bottom:0.8pt solid #0f172a}`,
  },
};

/** @font-face rules for a template; `src` maps a font file to a URL (preview) or data: URL (PDF in the worker). */
export function fontFaceCss(template: TemplateId, src: (file: string) => string): string {
  const t = TEMPLATES[template];
  return t.files.map((f) => `@font-face{font-family:"${t.family}";font-weight:${f.weight};font-style:${f.style};font-display:block;src:url("${src(f.file)}") format("woff2")}`).join("");
}
export const previewFonts = (template: TemplateId) => fontFaceCss(template, (file) => `/fonts/${TEMPLATES[template].dir}/${file}`);

export function blocksToHtml(blocks: readonly Block[], opts: { title: string; kind: "resume" | "cover_letter"; template?: TemplateId; dense?: boolean; preview?: boolean; fonts?: string; format?: FormatSettings }): string {
  const fmt: FormatSettings = opts.format ?? { ...defaultFormat(opts.template ?? DEFAULT_TEMPLATE), density: opts.dense ? "compact" : "standard" };
  const t = TEMPLATES[fmt.template];
  const letter = opts.kind === "cover_letter";
  const body: string[] = [];
  let list: string[] = [];
  const flush = () => { if (list.length) { body.push(`<ul>${list.join("")}</ul>`); list = []; } };
  for (const b of blocks) {
    if (b.t !== "bullet") flush();
    switch (b.t) {
      case "name": body.push(`<h1>${esc(b.text)}</h1>`); break;
      case "contact": body.push(`<p class="contact">${b.parts.map((p) => `<span>${esc(p)}</span>`).join(" | ")}</p>`); break;
      case "heading": body.push(`<h2>${t.heading(b.text)}</h2>`); break;
      case "entry":
        body.push(`<div class="entry"><p class="row"><span class="l"><b>${esc(b.left)}</b>${b.leftTail ? ` | <i>${esc(b.leftTail)}</i>` : ""}</span><span class="r">${esc(b.right)}</span></p>${b.subLeft || b.subRight ? `<p class="row sub"><span class="l">${esc(b.subLeft)}</span><span class="r">${esc(b.subRight)}</span></p>` : ""}</div>`);
        break;
      case "bullet": list.push(`<li>${b.lead ? `<b>${esc(b.lead)}:</b> ` : ""}${esc(b.text)}</li>`); break;
      case "skill": body.push(`<p class="skill"><b>${esc(b.label)}</b>: ${esc(b.text)}</p>`); break;
      case "para": body.push(`<p class="para">${esc(b.text)}</p>`); break;
      case "gap": body.push(`<div class="gap"></div>`); break;
      case "letterhead":
        body.push(`<h1 class="lh-name">${esc(b.name)}</h1><table class="lh"><tr><td class="lh-l">${b.left.map((x) => `<div>${esc(x)}</div>`).join("")}</td><td class="lh-r">${b.right.map((x) => `<div>${esc(x)}</div>`).join("")}</td></tr></table>`);
        break;
      // The reference letters print the ordinal inline at body size and baseline ("June 4th, 2026", measured with pdf.js).
      case "dateline": body.push(`<p class="ref-date">${esc(b.text)}</p>`); break;
      case "position": body.push(`<p class="ref-pos"><b>${esc(b.text)}</b></p>`); break;
      case "signoff": body.push(`<div class="ref-sign"><p>${esc(b.closing)}</p><p class="sig">${esc(b.name)}</p>${b.affiliation ? `<p>${esc(b.affiliation)}</p>` : ""}</div>`); break;
    }
  }
  flush();
  const k = textScale(fmt);
  const pt = (n: number) => `${(n * k).toFixed(2)}pt`;
  const spec = TEMPLATE_SPECS[t.id];
  const reference = letter && blocks.some((b) => b.t === "letterhead");
  const margin = reference ? REFERENCE_MARGIN : fmt.marginScale === 1 ? (letter ? t.margins.letter : t.margins.resume) : marginCss(letter ? spec.letterMarginsIn : spec.resumeMarginsIn, fmt.marginScale);
  const base = `@page{size:Letter;margin:${margin}}body{font-family:${t.stack};${NO_LIGATURES};margin:0}`;
  const css = reference
    ? `@page{size:Letter;margin:${margin}}body{margin:0}${REFERENCE_LETTER_CSS(referenceBodyPt(blocks))}`
    : letter
      ? `${base}${t.letterCss}.para{margin:0 0 9pt;text-align:left}.gap{height:4pt}`
      : `${base}${STRUCTURE}${t.resumeCss(pt)}${formatOverrides(fmt, spec, pt)}`;
  // Screen preview: the page at Letter width with the print margins on a transparent background; the
  // preview component splits it into sheets (components/studio/page-preview.tsx).
  const preview = opts.preview ? `@media screen{html{background:transparent;overflow:hidden}body{width:8.5in;box-sizing:border-box;padding:${margin};margin:0;background:transparent;position:relative}}` : "";
  const fonts = opts.fonts ?? (opts.preview ? previewFonts(t.id) : "");
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; font-src 'self' data:"><title>${esc(opts.title)}</title><style>${fonts}${css}${preview}</style></head><body>${body.join("")}</body></html>`;
}

/** CSS appended for non-default spacing settings (nothing for the defaults, so calibrated layouts are unchanged). */
function formatOverrides(f: FormatSettings, spec: (typeof TEMPLATE_SPECS)[TemplateId], pt: (n: number) => string): string {
  let css = "";
  if (f.lineSpacing !== 1) css += `body{line-height:${+(1.2 * f.lineSpacing).toFixed(3)}}li{line-height:${+(spec.lineHeight * f.lineSpacing).toFixed(3)}}`;
  if (f.sectionSpacing !== 1) css += `h2{margin-top:${pt(spec.sectionGapPt * f.sectionSpacing)};margin-bottom:${pt(spec.headingGapPt * f.sectionSpacing)}}`;
  if (f.bulletSpacing !== 1) css += `li{margin-bottom:${pt(spec.bulletGapPt * f.bulletSpacing)}}`;
  return css;
}

export const documentTitle = (name: string, kind: "resume" | "cover_letter", company: string) =>
  `${name || "Candidate"} - ${kind === "resume" ? "Resume" : "Cover Letter"}${company ? ` - ${company}` : ""}`;

export const exportFilename = (name: string, kind: "resume" | "cover_letter", company: string, ext: "pdf" | "docx") =>
  `${[name || "Candidate", kind === "resume" ? "Resume" : "Cover_Letter", company].filter(Boolean).join("_").replace(/[^\p{L}\p{N}]+/gu, "_").replace(/^_|_$/g, "").slice(0, 120)}.${ext}`;

/** Visible text of blocks in reading order (what extraction should return). */
export function blocksText(blocks: readonly Block[]): string {
  return blocks.map((b) => {
    switch (b.t) {
      case "name": case "heading": case "para": return b.text;
      case "bullet": return b.lead ? `${b.lead}: ${b.text}` : b.text;
      case "contact": return b.parts.join(" | ");
      case "entry": return [b.left, b.leftTail, b.right, b.subLeft, b.subRight].filter(Boolean).join(" ");
      case "skill": return `${b.label}: ${b.text}`;
      case "letterhead": return [b.name, ...b.left, ...b.right].join("\n");
      case "dateline": case "position": return b.text;
      case "signoff": return [b.closing, b.name, b.affiliation].filter(Boolean).join("\n");
      default: return "";
    }
  }).filter(Boolean).join("\n");
}
