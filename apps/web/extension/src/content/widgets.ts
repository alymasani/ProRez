/**
 * Widget primitives. Values are set through the native property setters plus ordinary input/change events, which
 * React, Vue and plain forms all observe (POC E3/E4). Radios and checkboxes are changed by click(): the POC showed the
 * `checked` setter updates the DOM but NOT React state. Every operation is verified by reading the DOM back; nothing
 * relies on private framework internals, synthetic "trusted" events, keyboard simulation or debugger access.
 * Elements that could submit the form are never clicked.
 */
import type { FieldDescriptor, FillStatus, FillValue } from "../../../lib/autofill/protocol";
import { regionAliases } from "../../../lib/autofill/application-profile";
import type { Control } from "./scan";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
export const norm = (s: string | null | undefined) => (s ?? "").normalize("NFKD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

function nativeSetter(el: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement) {
  const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : el instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
  return Object.getOwnPropertyDescriptor(proto, "value")!.set!;
}

export function setValue(el: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement, value: string) {
  el.focus({ preventScroll: true });
  nativeSetter(el).call(el, value);
  el.dispatchEvent(new Event("input", { bubbles: true }));
  el.dispatchEvent(new Event("change", { bubbles: true }));
  el.blur();
}

const isSubmitter = (el: Element) => !!el.closest("button[type='submit'], input[type='submit'], input[type='image'], button:not([type])");

function optionLabelOf(i: HTMLInputElement) {
  return [...(i.labels ?? [])].map((l) => l.textContent ?? "").join(" ") || i.getAttribute("aria-label") || i.value;
}

const PLACEHOLDER_RE = /^(select\b.*|choose\b.*|--+|none)$/i;

function readReactSelectSingleValue(el: Control): string | null {
  const container =
    el.closest(".select-shell, .select__control, [class*='select__container'], [class*='react-select']") ??
    el.parentElement;
  if (!container) return null;
  const single = container.querySelector<HTMLElement>(".select__single-value, [class*='singleValue']");
  if (!single) return null;
  const text = (single.textContent ?? "").trim();
  return text && !PLACEHOLDER_RE.test(text) ? text : "";
}

/** Current value as text, as the owner would see it. */
export function readValue(d: FieldDescriptor, els: Control[]): string {
  const el = els[0];
  if (d.control === "radio_group") return els.filter((e) => (e as HTMLInputElement).checked).map((e) => optionLabelOf(e as HTMLInputElement)).join(", ");
  if (d.control === "checkbox") return (el as HTMLInputElement).checked ? "checked" : "";
  if (el instanceof HTMLSelectElement) {
    // A placeholder option ("Select...", empty value or disabled) is not an answer.
    const o = el.selectedIndex >= 0 ? el.options[el.selectedIndex] : null;
    return o && o.value !== "" && !o.disabled ? o.text : "";
  }
  if (d.control === "combobox") {
    const rs = readReactSelectSingleValue(el);
    if (rs !== null) return rs;
    const i = el instanceof HTMLInputElement ? el : el.querySelector("input");
    const raw = (i?.value || (el as HTMLElement).innerText || "").trim();
    return PLACEHOLDER_RE.test(raw) ? "" : raw;
  }
  if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) return el.value;
  return "";
}

const CAREER_SITE_VALUE_RE = /^(company|employer) (career|careers) (page|site)$|^(company|employer) website$|^careers? (page|site)$/;
const CAREER_SITE_OPTION_RE = /^(?:\w+ s )?(?:career|careers) (?:site|page)$|^(?:company|employer) (?:career|careers) (?:site|page)$|^(?:company|employer) website$|^careers? (?:site|page)$/;

function candidateTargets(option: string): { exact: Set<string>; careerSite: boolean } {
  const exact = new Set<string>([norm(option)]);
  for (const a of regionAliases(option)) exact.add(norm(a));
  return { exact, careerSite: CAREER_SITE_VALUE_RE.test(norm(option)) };
}

function optionMatches(label: string, target: { exact: Set<string>; careerSite: boolean }): boolean {
  const n = norm(label);
  if (!n) return false;
  if (target.exact.has(n)) return true;
  if (target.careerSite && CAREER_SITE_OPTION_RE.test(n)) return true;
  return false;
}

export function comboboxReadbackMatches(got: string, want: string): boolean {
  if (!got) return false;
  const g = norm(got);
  const w = norm(want);
  if (g === w || g.includes(w)) return true;
  return optionMatches(got, candidateTargets(want));
}

/**
 * Authorized dynamic dropdown primitive (Greenhouse react-select & standard ARIA comboboxes).
 * Called ONLY during an owner-authorized fill — never during passive scan/preflight.
 * - Revalidates page origin/URL before and during interaction.
 * - Opens the menu FIRST without typing so canonical aliases (e.g. "AB" -> "Alberta",
 *   "Company Career Page" -> "Affirm’s Career Site") are never filtered out by react-select.
 * - Falls back to typing filter text only when no options mount on open (async comboboxes).
 * - Requires an exact, unambiguous single option match (abstains on 0 or >1 matches).
 * - Presses Escape on miss/ambiguity and verifies read-back after selection.
 */
async function fillCombobox(d: FieldDescriptor, el: Control, option: string): Promise<FillStatus> {
  const target = candidateTargets(option);
  const current = readValue(d, [el]);
  if (current && optionMatches(current, target)) return "already_correct";

  const doc = el.ownerDocument;
  const startOrigin = doc.location?.origin ?? "";
  const startHref = doc.location?.href ?? "";
  const input = el instanceof HTMLInputElement ? el : (el.querySelector("input") as HTMLInputElement | null);
  const control =
    (el.closest(".select__control, [class*='select__control']") as HTMLElement | null) ??
    (el as HTMLElement);
  if (isSubmitter(control) || (input && isSubmitter(input))) return "unsupported";

  const closeMenu = () => {
    if (input) {
      nativeSetter(input).call(input, "");
      input.dispatchEvent(new Event("input", { bubbles: true }));
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
      input.blur();
    }
    doc.body.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  };

  const readOptions = (): HTMLElement[] => {
    const id = el.getAttribute("aria-controls") ?? el.getAttribute("aria-owns") ?? input?.getAttribute("aria-controls") ?? input?.getAttribute("aria-owns");
    const list = id ? doc.getElementById(id) : null;
    const container = el.closest(".select-shell, .select__container, [class*='select-shell'], [class*='select__container'], [class*='react-select']");
    const scope = list ?? container ?? doc;
    return [...scope.querySelectorAll<HTMLElement>("[role='option'], .select__option, [id*='-option-']")].filter(
      (o) => o.getAttribute("aria-disabled") !== "true",
    );
  };

  // Step 1: Open react-select / ARIA combobox menu WITHOUT typing so client-side filtering cannot hide aliases.
  control.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
  control.click();
  if (input) {
    input.focus({ preventScroll: true });
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
  }

  let matches: HTMLElement[] = [];
  let sawAnyOption = false;
  for (let i = 0; i < 16 && matches.length === 0; i++) {
    await sleep(50);
    if ((doc.location?.origin ?? "") !== startOrigin || (doc.location?.href ?? "") !== startHref) {
      closeMenu();
      return "error";
    }
    const opts = readOptions();
    if (opts.length > 0) sawAnyOption = true;
    matches = opts.filter((o) => optionMatches(o.textContent ?? "", target));
  }

  // Step 2: Only type the value if no options mounted on open (async/remote comboboxes).
  if (matches.length === 0 && !sawAnyOption && input) {
    nativeSetter(input).call(input, option);
    input.dispatchEvent(new Event("input", { bubbles: true }));
    input.dispatchEvent(new Event("change", { bubbles: true }));
    for (let i = 0; i < 24 && matches.length === 0; i++) {
      await sleep(50);
      if ((doc.location?.origin ?? "") !== startOrigin || (doc.location?.href ?? "") !== startHref) {
        closeMenu();
        return "error";
      }
      const opts = readOptions();
      matches = opts.filter((o) => optionMatches(o.textContent ?? "", target));
    }
  }

  // Strictly require an exact, unambiguous single match.
  if (matches.length !== 1 || isSubmitter(matches[0])) {
    closeMenu();
    return "option_missing";
  }

  matches[0].dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
  matches[0].click();
  await sleep(120);
  if (input) input.blur();

  const after = readValue(d, [el]);
  if (after && optionMatches(after, target)) return "filled_verified";
  if (after && norm(after).includes(norm(option))) return "filled_verified";
  return "readback_mismatch";
}

/** Applies one value. Returns the status before read-back (read-back happens after all fields settle). */
export async function applyValue(d: FieldDescriptor, els: Control[], value: FillValue): Promise<FillStatus> {
  const el = els[0];
  if (!el.isConnected) return "not_found";
  if (value.kind === "text") {
    if (!(el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement)) return "unsupported";
    if (norm(el.value) === norm(value.text)) return "already_correct";
    setValue(el, value.text);
    return "filled_verified";
  }
  if (value.kind === "option") {
    if (el instanceof HTMLSelectElement) {
      const opt = [...el.options].find((o) => norm(o.text) === norm(value.option));
      if (!opt) return "option_missing";
      if (el.value === opt.value && el.selectedIndex === opt.index) return "already_correct";
      setValue(el, opt.value);
      return "filled_verified";
    }
    if (d.control === "radio_group") {
      const target = (els as HTMLInputElement[]).find((r) => norm(optionLabelOf(r)) === norm(value.option));
      if (!target) return "option_missing";
      if (target.checked) return "already_correct";
      if (isSubmitter(target)) return "unsupported";
      target.click();
      return "filled_verified";
    }
    if (d.control === "combobox") return fillCombobox(d, el, value.option);
    return "unsupported";
  }
  return "unsupported"; // checkboxes (consent-like) and documents are never handled here
}

/** Expected read-back text for a value (radio/select compare by option label). */
export const expectedText = (value: FillValue) => (value.kind === "text" ? value.text : value.kind === "option" ? value.option : "");
