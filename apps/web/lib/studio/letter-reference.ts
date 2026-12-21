/**
 * Cover Letter Studio V2 default template "reference-v1": a faithful reproduction of the owner's reference PDF
 * (Cover_Letter_MANCITY.pdf; the BMW letter uses the identical layout at 11pt), measured with pdfjs on 2026-12-18:
 *
 *   page        US Letter 612 x 792 pt; left/right margins 36 pt (0.5 in); text width 540 pt
 *   font        Times New Roman throughout (regular; bold for the position title)
 *   name        18 pt, left, baseline 48 pt from the top; a 1.5 pt black rule directly beneath (top 52 pt), full width
 *   contact     two-column table under the rule: email + phone left; address lines right-aligned; 12 pt (BMW 11 pt)
 *   date        one blank line below, "June 4th, 2026" with a superscript ordinal
 *   position    one blank line below, bold
 *   salutation  one blank line below; body paragraphs justified, 1.15 leading, one blank line between paragraphs
 *   sign-off    "Sincerely," then the name at 18 pt as the signature line, then the name at body size
 *
 * The body steps down from 12 pt to 11 pt (as in the BMW letter) for longer letters so the page stays single.
 * Times New Roman is not bundled (licence): the PDF renders with the installed face (present on Windows), falling
 * back to Tinos / Liberation Serif (metric-compatible) and then Times.
 *
 * Content never comes from the reference letters: only the owner's verified header and the generated letter.
 */
import type { LetterContent } from "./content";
import type { Block } from "./render";

export const REFERENCE_LAYOUT = "reference-v1" as const;
/** Rollout flag: PROREZ_LETTER_TEMPLATE=reference pins new letters to reference-v1. Off: unchanged (résumé-matched). */
export const referenceTemplateEnabled = (env: Record<string, string | undefined> = process.env) => env.PROREZ_LETTER_TEMPLATE === "reference";
/** Above this many body words the body is set at 11 pt (the BMW letter's size) to keep one page. */
export const REFERENCE_LONG_LETTER_WORDS = 360;

const LINK_LABEL = (url: string) => url.replace(/^https?:\/\//i, "").replace(/\/$/, "");

export function referenceLetterBlocks(c: LetterContent): Block[] {
  const left = [c.header.email, c.header.phone].filter(Boolean);
  const right = [c.header.location, ...c.header.links.map((l) => LINK_LABEL(l.url))].filter(Boolean);
  const b: Block[] = [{ t: "letterhead", name: c.header.name, left, right }, { t: "dateline", text: c.date }];
  if (c.position) b.push({ t: "position", text: c.position });
  b.push({ t: "para", text: c.greeting });
  for (const p of c.paragraphs) b.push({ t: "para", text: p.text });
  b.push({ t: "signoff", closing: c.closing, name: c.signature || c.header.name });
  return b;
}

/** Body size from the letter length: 12 pt, or 11 pt for long letters. */
export function referenceBodyPt(blocks: readonly Block[]): number {
  const words = blocks.filter((b) => b.t === "para").reduce((n, b) => n + (b.t === "para" ? b.text.split(/\s+/).filter(Boolean).length : 0), 0);
  return words > REFERENCE_LONG_LETTER_WORDS ? 11 : 12;
}

/** "June 4th, 2026" → June 4<sup>th</sup>, 2026 (only a day-of-month ordinal is raised). */
export function withOrdinal(text: string, esc: (s: string) => string): string {
  const m = text.match(/^(.*?\b\d{1,2})(st|nd|rd|th)(\b.*)$/);
  return m ? `${esc(m[1])}<sup>${m[2]}</sup>${esc(m[3])}` : esc(text);
}

/** Long-form date with an ordinal day, as in the reference ("December 18th, 2026"). */
export function referenceDate(d: Date): string {
  const day = d.getUTCDate();
  const suffix = day >= 11 && day <= 13 ? "th" : ({ 1: "st", 2: "nd", 3: "rd" } as Record<number, string>)[day % 10] ?? "th";
  const month = d.toLocaleString("en-US", { month: "long", timeZone: "UTC" });
  return `${month} ${day}${suffix}, ${d.getUTCFullYear()}`;
}

/** Top 33 pt puts the 18 pt name's baseline at 48 pt as in the reference; sides 0.5 in. */
export const REFERENCE_MARGIN = "33pt 36pt 32pt";

export const REFERENCE_LETTER_CSS = (bodyPt: number) => {
  const lead = 1.15;
  const blank = `${(bodyPt * lead).toFixed(2)}pt`;
  return [
    `body{font-family:"Times New Roman",Tinos,"Liberation Serif",Times,serif;font-size:${bodyPt}pt;line-height:${lead};color:#000;font-variant-ligatures:none}`,
    `h1.lh-name{font-size:18pt;font-weight:400;line-height:1;margin:0;padding:0 0 3pt;border-bottom:1.5pt solid #000}`,
    `table.lh{width:100%;border-collapse:collapse;margin:0}table.lh td{vertical-align:top;padding:0;font-size:${bodyPt}pt}td.lh-r{text-align:right}`,
    `p{margin:0}.ref-date{margin:${blank} 0 0}.ref-date sup{font-size:65%;line-height:0}.ref-pos{margin:${blank} 0 0}`,
    `.para{margin:${blank} 0 0;text-align:justify;text-justify:inter-word;hyphens:manual}`,
    `.ref-sign{margin:${blank} 0 0;break-inside:avoid}.ref-sign .sig{font-size:18pt;line-height:1;margin:${(bodyPt * 1.25).toFixed(1)}pt 0 2pt}`,
  ].join("");
};
