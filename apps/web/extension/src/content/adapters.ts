/**
 * Wave 1 ATS adapters: only provider-specific DOM knowledge lives here (where the form is, where a question's text
 * sits, how an upload area reports errors). Generic scanning and widget primitives are shared. Selectors are written
 * from public markup conventions and MUST be confirmed by authorized read-only inspection of live forms before
 * claiming verified support (see docs/m20/M20_ACCEPTANCE_RESULTS.md).
 */
import type { Provider } from "../../../lib/autofill/protocol";

export interface Adapter {
  id: Provider;
  matches(host: string): boolean;
  /** The application form root (falls back to document). */
  root(doc: Document): ParentNode;
  /** Question container for a control (its text is the question). */
  questionContainer(el: Element): Element | null;
  /** Upload area for a file input (to read errors / progress). */
  uploadArea(input: HTMLInputElement): Element | null;
}

const closest = (el: Element, sel: string) => el.closest(sel);
/** Nearest matching ANCESTOR (never the element itself: Lever's hidden input is class "invisible-resume-upload"). */
const ancestor = (el: Element, sel: string) => el.parentElement?.closest(sel) ?? null;

const CONTROLS = "input:not([type=hidden]), select, textarea, [role='combobox']";
/**
 * The candidate root holding the most user-facing controls, else the document. A page can carry several forms
 * (live Ashby, Stage 1 2026-12-13: the first <form> held one hidden input and the application form came later, so
 * "first match" scanned 0 fields). Counting controls keeps the choice provider-neutral.
 */
export function bestRoot(doc: Document, selector: string): ParentNode {
  let best: Element | null = null, most = 0;
  doc.querySelectorAll(selector).forEach((el) => {
    const n = el.querySelectorAll(CONTROLS).length;
    if (n > most) { best = el; most = n; }
  });
  return best ?? doc;
}

export const ADAPTERS: Adapter[] = [
  {
    id: "greenhouse",
    matches: (h) => h === "job-boards.greenhouse.io" || h === "boards.greenhouse.io",
    root: (doc) => bestRoot(doc, "#application-form, form#application_form, form[action*='applications'], #application"),
    questionContainer: (el) => closest(el, ".field, .application-question, .select__container, fieldset, [class*='question']"),
    uploadArea: (input) => ancestor(input, ".file-upload, [class*='upload'], .field, fieldset"),
  },
  {
    id: "lever",
    matches: (h) => h === "jobs.lever.co",
    root: (doc) => bestRoot(doc, "form#application-form, form.application-form, .application-form form, form[action*='apply']"),
    // The question text lives on li.application-question; the nearer div.application-field holds only the control
    // (live Stage 1 2026-12-13: custom-question cards and radios were read without their question).
    questionContainer: (el) => closest(el, "li.application-question") ?? closest(el, ".application-question, .application-field, fieldset"),
    uploadArea: (input) => ancestor(input, ".visible-resume-upload, .resume-upload, li.application-question, [class*='upload']"),
  },
  {
    id: "ashby",
    matches: (h) => h === "jobs.ashbyhq.com",
    root: (doc) => bestRoot(doc, "form, [class*='ApplicationForm'], [class*='application-form']"),
    questionContainer: (el) => closest(el, "[class*='fieldEntry'], [class*='FieldEntry'], [class*='question'], fieldset"),
    uploadArea: (input) => ancestor(input, "[class*='fileUpload'], [class*='FileUpload'], [class*='upload'], [class*='fieldEntry']"),
  },
];

export function adapterFor(host: string): Adapter | null {
  return ADAPTERS.find((a) => a.matches(host)) ?? null;
}
