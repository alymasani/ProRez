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

export const ADAPTERS: Adapter[] = [
  {
    id: "greenhouse",
    matches: (h) => h === "job-boards.greenhouse.io" || h === "boards.greenhouse.io",
    root: (doc) => doc.querySelector("#application-form, form#application_form, form[action*='applications'], #application") ?? doc,
    questionContainer: (el) => closest(el, ".field, .application-question, .select__container, fieldset, [class*='question']"),
    uploadArea: (input) => closest(input, ".file-upload, [class*='upload'], .field, fieldset"),
  },
  {
    id: "lever",
    matches: (h) => h === "jobs.lever.co",
    root: (doc) => doc.querySelector("form#application-form, form.application-form, .application-form form, form[action*='apply']") ?? doc,
    questionContainer: (el) => closest(el, ".application-question, li.application-question, .application-field, fieldset"),
    uploadArea: (input) => closest(input, ".application-question, .resume-upload, [class*='upload']"),
  },
  {
    id: "ashby",
    matches: (h) => h === "jobs.ashbyhq.com",
    root: (doc) => doc.querySelector("form, [class*='ApplicationForm'], [class*='application-form']") ?? doc,
    questionContainer: (el) => closest(el, "[class*='fieldEntry'], [class*='FieldEntry'], [class*='question'], fieldset"),
    uploadArea: (input) => closest(input, "[class*='fileUpload'], [class*='FileUpload'], [class*='upload'], [class*='fieldEntry']"),
  },
];

export function adapterFor(host: string): Adapter | null {
  return ADAPTERS.find((a) => a.matches(host)) ?? null;
}
