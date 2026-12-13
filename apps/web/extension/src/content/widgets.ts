/**
 * Widget primitives. Values are set through the native property setters plus ordinary input/change events, which
 * React, Vue and plain forms all observe (POC E3/E4). Radios and checkboxes are changed by click(): the POC showed the
 * `checked` setter updates the DOM but NOT React state. Every operation is verified by reading the DOM back; nothing
 * relies on private framework internals, synthetic "trusted" events, keyboard simulation or debugger access.
 * Elements that could submit the form are never clicked.
 */
import type { FieldDescriptor, FillStatus, FillValue } from "../../../lib/autofill/protocol";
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
  if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) return el.value;
  if (d.control === "combobox") { const i = el.querySelector("input"); return (i?.value || (el as HTMLElement).innerText || "").trim(); }
  return "";
}

async function fillCombobox(el: Control, option: string): Promise<FillStatus> {
  const input = el instanceof HTMLInputElement ? el : (el.querySelector("input") as HTMLInputElement | null);
  const opener = el as HTMLElement;
  if (isSubmitter(opener)) return "unsupported";
  opener.click();
  if (input) setValue(input, option);
  let match: HTMLElement | undefined;
  for (let i = 0; i < 40 && !match; i++) {
    await sleep(50);
    const id = el.getAttribute("aria-controls") ?? el.getAttribute("aria-owns") ?? input?.getAttribute("aria-controls");
    const list = id ? el.ownerDocument.getElementById(id) : null;
    const opts = [...(list ?? el.ownerDocument).querySelectorAll<HTMLElement>("[role='option']")];
    match = opts.find((o) => norm(o.textContent) === norm(option));
  }
  if (!match || isSubmitter(match)) {
    if (input) setValue(input, "");
    el.ownerDocument.body.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    return "option_missing";
  }
  match.click();
  await sleep(80);
  return "filled_verified";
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
    if (d.control === "combobox") return fillCombobox(el, value.option);
    return "unsupported";
  }
  return "unsupported"; // checkboxes (consent-like) and documents are never handled here
}

/** Expected read-back text for a value (radio/select compare by option label). */
export const expectedText = (value: FillValue) => (value.kind === "text" ? value.text : value.kind === "option" ? value.option : "");
