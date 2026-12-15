/**
 * Deterministic ATS-readability checks (Milestone 6A/6C). No model calls.
 * Content checks run on the structured version; extraction checks run on the
 * exported PDF/DOCX text. These verify that software can read the document;
 * they say nothing about interview chances.
 */
import { displayEmployerName } from "../jobs/employer-display";
import { resumeSections, type LetterContent, type ResumeContent } from "./content";
import { words } from "./master";
import type { DocxCrossValidation } from "./docx";
import type { PdfCrossValidation, PdfInfo } from "./pdf";

export const ATS_SCHEMA_VERSION = 2;
export interface AtsCheck { id: string; label: string; status: "pass" | "warn" | "fail"; detail: string }

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const PHONE = /^\+?[\d\s().-]{7,20}$/;
const ODD_CHARS = /[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}-←-⇿■-◿✀-➿]/u;
/**
 * Genuine placeholder tokens and unconfirmed-draft markers.
 * Carefully avoids matching normal infinitive engineering verb phrases such as
 * "to confirm payment", "to verify signatures", or "to confirm booking".
 */
const PLACEHOLDER_TOKEN = /\b(?:todo|tbd|lorem ipsum|xx+)\b|\?\?|\[[^\]]*\]|\{[^}]*\}/i;
const UNCONFIRMED_MARKER = /\(\s*(?:to confirm|to verify|confirm|verify|tbd|todo|unconfirmed)\s*\)|(?:^|[:;—–-]\s*|\b(?:need|needs|still|yet)\s+)(?:to confirm|to verify)\b|\b(?:to confirm|to verify)\s*(?:[.,;!?)]|$)/i;

/** Returns the exact matched placeholder token/marker, or null when clean. */
export function findPlaceholderMatch(text: string): string | null {
  const m1 = text.match(PLACEHOLDER_TOKEN);
  if (m1) return m1[0];
  const m2 = text.match(UNCONFIRMED_MARKER);
  if (m2) return m2[0].trim();
  return null;
}

const BRANDING = /\b(?:as an ai(?:\s+(?:assistant|model|language model))?|i am an ai\b|as a (?:large )?language model|generated (?:by|with|using) (?:an? ai|chatgpt|openai|claude|anthropic|prorez|a (?:large )?language model)|written (?:by|with|using) (?:an? ai|chatgpt|openai|claude|anthropic|prorez)|created (?:by|with|using) (?:chatgpt|prorez)|ai[- ]generated (?:r[eé]sum[eé]|cover letter|cv)|prorez (?:ai|resume generator|cover letter generator))\b/i;

const check = (id: string, label: string, status: AtsCheck["status"], detail: string): AtsCheck => ({ id, label, status, detail });

export function resumeContentChecks(c: ResumeContent): AtsCheck[] {
  const out: AtsCheck[] = [];
  const h = c.header;
  const contactIssues = [!h.name && "name", !EMAIL.test(h.email) && "email", !PHONE.test(h.phone) && "phone"].filter(Boolean);
  out.push(check("contact", "Contact information", contactIssues.length ? "fail" : h.location ? "pass" : "warn",
    contactIssues.length ? `Missing or malformed: ${contactIssues.join(", ")}.` : h.location ? "Name, email, phone and location present." : "No location (many ATS filters use it)."));

  const present = new Set(c.sectionOrder.filter((s) => s === "summary" ? !!c.summary.text.trim() : s === "skills" ? c.skills.some((g) => g.items.length) : s === "awards" ? c.awards.length > 0 : c.entries.some((e) => e.section === s)));
  const missing = (["education", "skills"] as const).filter((s) => !present.has(s));
  const hasWork = present.has("experience") || present.has("projects");
  out.push(check("headings", "Standard section headings", !hasWork || missing.length ? (hasWork ? "warn" : "fail") : "pass",
    !hasWork ? "No Experience or Projects section." : missing.length ? `Missing: ${missing.join(", ")}.` : `Standard headings: ${[...present].join(", ")}.`));
  const order = c.sectionOrder.filter((s, i, all) => all.indexOf(s) === i && resumeSections.includes(s));
  out.push(check("order", "Section order", order.length === c.sectionOrder.length ? "pass" : "warn", order.length === c.sectionOrder.length ? "Each section appears once." : "A section is listed twice."));

  const structural: string[] = [];
  for (const e of c.entries) {
    if (!e.title && !e.organization) structural.push("an entry without a title");
    if (!e.dates && e.section !== "projects") structural.push(`no dates for "${e.title}"`);
    if (e.section === "experience" && e.bullets.length === 0) structural.push(`no bullets under "${e.title}"`);
  }
  out.push(check("structure", "Document structure", structural.length ? "warn" : "pass", structural.length ? `${structural.slice(0, 4).join("; ")}.` : "Every entry has a title, dates and content."));

  const all = [c.summary.text, ...c.entries.flatMap((e) => [e.title, e.organization, e.dates, e.technologies, ...e.bullets.map((b) => b.text)]), ...c.skills.flatMap((g) => g.items), ...c.awards];
  const long = c.entries.flatMap((e) => e.bullets).filter((b) => b.text.length > 260).length;
  const dupes = duplicates(c.entries.flatMap((e) => e.bullets.map((b) => b.text.trim().toLowerCase())));
  const odd = all.filter((t) => ODD_CHARS.test(t)).length;
  const placeholderHits = all
    .map((text) => ({ text, match: findPlaceholderMatch(text) }))
    .filter((x): x is { text: string; match: string } => x.match !== null);
  out.push(check("formatting", "Formatting risks", odd ? "fail" : long || dupes ? "warn" : "pass",
    odd ? `${odd} item(s) contain symbols or icons that ATS parsers drop.` :
    long ? `${long} bullet(s) are over 260 characters.` : dupes ? `${dupes} duplicated bullet(s).` : "Plain text, standard characters, no formatting defects."));
  out.push(check("placeholders", "No placeholders or unconfirmed markers", placeholderHits.length ? "fail" : "pass",
    placeholderHits.length
      ? `Matched "${placeholderHits[0].match}" in: "${placeholderHits[0].text.slice(0, 180)}".`
      : "No placeholder tokens or unconfirmed markers found."));
  out.push(check("branding", "No tool or AI references", all.some((t) => BRANDING.test(t)) ? "fail" : "pass", all.some((t) => BRANDING.test(t)) ? "Text mentions an AI tool or ProRez." : "None found."));
  return out;
}

export function letterContentChecks(c: LetterContent): AtsCheck[] {
  const text = c.paragraphs.map((p) => p.text).join("\n");
  const contactIssues = [!c.header.name && "name", !EMAIL.test(c.header.email) && "email"].filter(Boolean);
  const rawCompany = c.recipient.company?.trim() ?? "";
  const displayCompany = rawCompany ? displayEmployerName(rawCompany) : "";
  const namesEmployer = Boolean(
    rawCompany && (text.toLowerCase().includes(rawCompany.toLowerCase()) || (displayCompany && text.toLowerCase().includes(displayCompany.toLowerCase()))),
  );
  const placeholderHit = findPlaceholderMatch(text);
  return [
    check("contact", "Contact information", contactIssues.length ? "fail" : "pass", contactIssues.length ? `Missing or malformed: ${contactIssues.join(", ")}.` : "Name and email present."),
    check("employer", "Addressed to the employer", namesEmployer ? "pass" : "warn", namesEmployer ? "Names the employer in the body." : "The body does not name the employer."),
    check("formatting", "Formatting risks", ODD_CHARS.test(text) ? "fail" : "pass", ODD_CHARS.test(text) ? "Contains symbols or icons." : "Plain text, standard characters."),
    check("placeholders", "No placeholders or unconfirmed markers", placeholderHit ? "fail" : "pass", placeholderHit ? `Contains placeholder marker "${placeholderHit}".` : "No placeholders."),
    check("branding", "No tool or AI references", BRANDING.test(text) ? "fail" : "pass", BRANDING.test(text) ? "Text mentions an AI tool or ProRez." : "None found."),
  ];
}

function duplicates(list: readonly string[]): number {
  const seen = new Set<string>(); let n = 0;
  for (const s of list) { if (seen.has(s)) n++; seen.add(s); }
  return n;
}

/** Share of expected words found in the extracted text. */
export function recall(expected: string, extracted: string): number {
  const want = words(expected), got = words(extracted.replace(/\s+/g, " "));
  if (!want.size) return 1;
  let n = 0;
  for (const w of want) if (got.has(w)) n++;
  return n / want.size;
}

/**
 * Checks on exported files: text extraction, reading order, contact details,
 * page count and metadata. `expected` is the block text in reading order;
 * `headings` the section headings in order.
 */
export function exportChecks(input: {
  kind: "resume" | "cover_letter"; expected: string; headings: string[]; email: string; phone: string; pageLimit: number;
  pdf: PdfInfo | null; docx: string | null; pdfCross?: PdfCrossValidation | null; docxCross?: DocxCrossValidation | null;
}): AtsCheck[] {
  const out: AtsCheck[] = [];
  if (input.pdf) {
    const r = recall(input.expected, input.pdf.text);
    out.push(check("pdf_text", "PDF text extraction", r >= 0.97 ? "pass" : r >= 0.85 ? "warn" : "fail", `${Math.round(r * 100)}% of the document's words were extracted as text.`));
    const flat = input.pdf.text.replace(/\s+/g, " ").toLowerCase();
    let last = -1, inOrder = true;
    for (const h of input.headings) {
      const at = flat.indexOf(h.toLowerCase(), last + 1);
      if (at < 0 || at < last) { inOrder = false; break; }
      last = at;
    }
    out.push(check("reading_order", "Reading order", inOrder ? "pass" : "fail", inOrder ? "Sections extract in the intended order." : "Section headings extract out of order or are missing."));
    const contactOk = (!input.email || flat.includes(input.email.toLowerCase())) && (!input.phone || flat.replace(/\D/g, "").includes(input.phone.replace(/\D/g, "")));
    out.push(check("pdf_contact", "Contact details readable", contactOk ? "pass" : "fail", contactOk ? "Email and phone extract as text." : "Email or phone did not extract."));
    out.push(check("pages", "Page count", input.pdf.pages <= input.pageLimit ? "pass" : "fail", `${input.pdf.pages} page(s); limit ${input.pageLimit}.`));
    out.push(check("ligatures", "Character encoding", /[ﬀ-ﬆ�]/.test(input.pdf.text) ? "warn" : "pass", /[ﬀ-ﬆ�]/.test(input.pdf.text) ? "Ligature or replacement characters in extracted text." : "Characters extract cleanly."));
    const meta = `${input.pdf.producer} ${input.pdf.creator} ${input.pdf.title}`;
    out.push(check("metadata", "File metadata", BRANDING.test(meta) ? "fail" : "pass", BRANDING.test(meta) ? "Metadata mentions an AI tool or ProRez." : "No generation metadata."));
  }
  if (input.pdfCross) {
    const c = input.pdfCross;
    const blank = c.blankPages > 0;
    const ok = c.native.valid && !blank && c.nativeRecall >= 0.97 && c.discrepancies.length === 0;
    out.push(check(
      "pdf_cross_check",
      "Independent PDF cross-check",
      !c.native.valid || blank ? "fail" : ok ? "pass" : "warn",
      !c.native.valid ? c.native.errors.join(" ")
        : blank ? `${c.blankPages} blank page(s) detected.`
        : c.discrepancies.length ? c.discrepancies.join("; ")
        : `Both pdf.js (${Math.round(c.unpdfRecall * 100)}%) and native PDF parser (${Math.round(c.nativeRecall * 100)}%) agree.`,
    ));
  }
  if (input.docx !== null) {
    const r = recall(input.expected, input.docx);
    out.push(check("docx_text", "DOCX text", r >= 0.97 ? "pass" : "fail", `${Math.round(r * 100)}% of the document's words are present as editable text.`));
  }
  if (input.docxCross) {
    const d = input.docxCross;
    const ok = d.valid && d.mammothRecall >= 0.97 && d.discrepancies.length === 0;
    out.push(check(
      "docx_cross_check",
      "Independent DOCX cross-check",
      !d.valid ? "fail" : ok ? "pass" : "warn",
      !d.valid ? d.discrepancies.join("; ")
        : d.discrepancies.length ? d.discrepancies.join("; ")
        : `Both OOXML (${Math.round(d.xmlRecall * 100)}%) and mammoth (${Math.round(d.mammothRecall * 100)}%) extracted text cleanly.`,
    ));
  }
  return out;
}
