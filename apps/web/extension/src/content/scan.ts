/**
 * Generic DOM scanning → normalized field descriptors. Page content is untrusted: everything is read as text, bounded,
 * and never evaluated. Open shadow roots are traversed (closed ones cannot be, by design). Excluded: hidden/honeypot
 * fields, authentication fields, CAPTCHA widgets, buttons, disabled/read-only controls. Visually hidden file inputs
 * are kept when they belong to an upload area (ATS forms hide the native input behind a button).
 */
import type { ControlKind, FieldDescriptor, FieldOption } from "../../../lib/autofill/protocol";
import { MAX_FIELDS } from "../../../lib/autofill/protocol";
import type { Adapter } from "./adapters";

export type Control = HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement | HTMLElement;
export interface ScannedField { descriptor: FieldDescriptor; elements: Control[] }

const clip = (s: string | null | undefined, n = 300) => (s ?? "").replace(/\s+/g, " ").trim().slice(0, n);
const text = (el: Element | null | undefined) => clip((el as HTMLElement | null)?.innerText ?? el?.textContent ?? "", 500);

/** Elements in document order including open shadow roots. */
export function deepQueryAll(root: ParentNode, selector: string, out: Element[] = []): Element[] {
  root.querySelectorAll(selector).forEach((e) => out.push(e));
  root.querySelectorAll("*").forEach((e) => { if ((e as HTMLElement).shadowRoot) deepQueryAll((e as HTMLElement).shadowRoot!, selector, out); });
  return out;
}

export function isVisible(el: Element): boolean {
  const h = el as HTMLElement;
  if (h.closest("[aria-hidden='true'], [hidden], [inert]")) return false;
  const style = getComputedStyle(h);
  if (style.display === "none" || style.visibility === "hidden" || style.visibility === "collapse" || Number(style.opacity) === 0) return false;
  const r = h.getBoundingClientRect();
  if (r.width < 2 || r.height < 2) return false;
  if (r.right < -100 || r.bottom < -100) return false; // pushed off-screen
  // Clipped to nothing (sr-only style) without being a file input.
  if (style.clip === "rect(0px, 0px, 0px, 0px)" || style.clipPath === "inset(50%)") return false;
  return true;
}

/**
 * Custom-styled radios and checkboxes (live Ashby, Stage 1 2026-12-13) hide the native input (opacity 0 or clipped)
 * and draw a visible label instead; dropping them hid the form's work-authorization and sponsorship questions from the
 * review. Such an input counts as visible only when its own label is visible. Honeypots are excluded before this.
 */
/** Visible sibling Yes/No buttons that drive a hidden checkbox (Ashby). Reported as a custom control, never operated. */
function yesNoButtons(input: Element): HTMLElement[] {
  if (!(input instanceof HTMLInputElement) || input.type !== "checkbox") return [];
  return [...(input.parentElement?.querySelectorAll<HTMLElement>(":scope > button, :scope > [role='button']") ?? [])].filter((b) => /^(yes|no)$/i.test(text(b)) && isVisible(b));
}

export function styledChoiceVisible(el: Element, kind: string | null): boolean {
  if (kind !== "radio_group" && kind !== "checkbox") return false;
  const input = el as HTMLInputElement;
  if (input.closest("[aria-hidden='true'], [hidden], [inert]")) return false;
  const own = [...(input.labels ?? [])];
  const wrap = input.closest("label");
  if (wrap && !own.includes(wrap)) own.push(wrap);
  if (own.some((l) => isVisible(l))) return true;
  // A checkbox driven by visible sibling Yes/No buttons (Ashby): visible so it can be reported, never operated.
  return kind === "checkbox" && yesNoButtons(input).length >= 2;
}

const HONEYPOT = /honey ?pot|\bhp[_-]|leave (this )?(field )?(blank|empty)|do ?not ?fill|bot[_-]?(check|trap|field)|\btrap\b/i;
export const CAPTCHA = ".g-recaptcha, .h-captcha, .cf-turnstile, [class*='captcha' i], [id*='captcha' i], iframe[src*='recaptcha'], iframe[src*='hcaptcha'], iframe[src*='turnstile']";
const AUTH_AC = /\b(current-password|new-password|one-time-code|username|webauthn)\b/;

function excluded(el: Control): string | null {
  const i = el as HTMLInputElement;
  const type = (i.type ?? "").toLowerCase();
  if (el instanceof HTMLInputElement && ["hidden", "password", "submit", "button", "reset", "image", "search"].includes(type)) return type;
  if ((el as HTMLInputElement).disabled || (el as HTMLInputElement).readOnly) return "disabled";
  if (el.closest(CAPTCHA) || /captcha|recaptcha|turnstile/i.test(`${i.name ?? ""} ${el.id}`)) return "captcha";
  const ac = (el.getAttribute("autocomplete") ?? "").toLowerCase();
  if (AUTH_AC.test(ac)) return "auth";
  if (/\b(user ?name|login|log ?in|password|passcode|otp|verification code)\b/i.test(`${i.name ?? ""} ${el.id} ${el.getAttribute("aria-label") ?? ""}`)) return "auth";
  if (HONEYPOT.test(`${i.name ?? ""} ${el.id} ${el.className} ${el.getAttribute("aria-label") ?? ""}`)) return "honeypot";
  if (type !== "file" && el.getAttribute("tabindex") === "-1" && !isVisible(el) && yesNoButtons(el).length < 2) return "honeypot";
  return null;
}

function labelsOf(el: Control, adapter: Adapter | null) {
  const out: FieldDescriptor["labels"] = {};
  const labels = (el as HTMLInputElement).labels;
  if (labels?.length) out.html = clip([...labels].map((l) => text(l)).join(" "), 500);
  const by = el.getAttribute("aria-labelledby");
  if (by) out.aria = clip(by.split(/\s+/).map((id) => text(el.ownerDocument.getElementById(id))).join(" "), 500);
  else if (el.getAttribute("aria-label")) out.aria = clip(el.getAttribute("aria-label"), 500);
  const fs = el.closest("fieldset");
  if (fs?.querySelector("legend")) out.legend = text(fs.querySelector("legend"));
  if ((el as HTMLInputElement).placeholder) out.placeholder = clip((el as HTMLInputElement).placeholder, 200);
  const desc = el.getAttribute("aria-describedby");
  if (desc) out.describedBy = clip(desc.split(/\s+/).map((id) => text(el.ownerDocument.getElementById(id))).join(" "), 500);
  if (!out.html && !out.aria && adapter) {
    const q = adapter.questionContainer(el);
    const lab = q?.querySelector("label, .application-label, [class*='label' i], legend");
    if (lab && !lab.contains(el)) out.html = text(lab);
  }
  return out;
}

/** True when a question heading carries a required marker: trailing "*", a required class, or a CSS "*" pseudo-element (Ashby). */
function markedRequired(node: Element | null): boolean {
  if (!node) return false;
  if (/\*\s*$/.test(text(node))) return true;
  if (/(^|[\s_-])required([\s_-]|$)/i.test(typeof node.className === "string" ? node.className : "")) return true;
  if (node.querySelector("[class*='required' i]:not(input):not(select):not(textarea)")) return true;
  try {
    const view = node.ownerDocument.defaultView;
    const after = view?.getComputedStyle(node, "::after").content ?? "";
    if (/\*/.test(after)) return true;
  } catch { /* no layout: ignore */ }
  return false;
}

/** Lowest common ancestor of a set of elements. */
function commonAncestor(els: Element[]): Element | null {
  let a: Element | null = els[0]?.parentElement ?? null;
  while (a && !els.every((e) => a!.contains(e))) a = a.parentElement;
  return a;
}

/**
 * The question of a radio/checkbox group: the nearest ancestor (walking up from the options, no further than
 * the fieldset or adapter question container) that holds non-option text. Returns the text and its element,
 * so a consent group nested inside another field (Ashby SMS consent under "Phone") gets its own text.
 */
function groupQuestionNode(inputs: HTMLInputElement[], adapter: Adapter | null): { text: string; node: Element | null } {
  const first = inputs[0];
  const limit = first.closest("fieldset, [role='radiogroup'], [role='group']") ?? (adapter?.questionContainer(first) ?? null);
  if (!limit) return { text: "", node: null };
  const optionLabels = inputs.flatMap((i) => [...(i.labels ?? [])]);
  const isOption = (n: Element) => optionLabels.some((o) => o === n || o.contains(n) || n.contains(o));
  const start = (inputs.length > 1 ? commonAncestor(inputs) : first.parentElement) ?? limit;
  for (let box: Element | null = limit.contains(start) ? start : limit; box; box = box === limit ? null : box.parentElement) {
    const legend = box.querySelector(":scope > legend") ?? (box === limit ? box.querySelector("legend") : null);
    if (legend) return { text: text(legend), node: legend };
    const by = box.getAttribute("aria-labelledby");
    if (by) {
      const node = first.ownerDocument.getElementById(by.split(/\s+/)[0]);
      return { text: clip(by.split(/\s+/).map((id) => text(first.ownerDocument.getElementById(id))).join(" ")), node };
    }
    const cand = [...box.querySelectorAll("label, .application-label, [class*='label' i], legend, p, span, div, h3, h4")]
      .find((n) => !isOption(n) && !n.querySelector("input, select, textarea") && text(n).length > 2);
    if (cand) return { text: text(cand), node: cand };
  }
  return { text: "", node: null };
}

/** The question element a field's label came from (for required markers). */
function questionContainerOf(el: Element, adapter: Adapter | null): Element | null {
  return el.closest("fieldset") ?? adapter?.questionContainer(el) ?? null;
}

const GENERIC_OPTION = /^(yes|no|i agree|agree|true|ok|accept|confirm)\.?$/i;

function sectionOf(el: Element): string | null {
  let node: Element | null = el;
  for (let depth = 0; node && depth < 8; depth++, node = node.parentElement) {
    let sib = node.previousElementSibling;
    for (let k = 0; sib && k < 12; k++, sib = sib.previousElementSibling) {
      if (/^H[1-4]$/.test(sib.tagName) || sib.getAttribute("role") === "heading") return text(sib).slice(0, 200);
      const h = sib.querySelector?.("h1, h2, h3, h4, [role='heading']");
      if (h) return text(h).slice(0, 200);
    }
  }
  return null;
}

function controlKind(el: Control): ControlKind | null {
  if (el instanceof HTMLSelectElement) return "select";
  if (el instanceof HTMLTextAreaElement) return "textarea";
  if (el instanceof HTMLInputElement) {
    const t = el.type.toLowerCase();
    if (t === "radio") return "radio_group";
    if (t === "checkbox") return "checkbox";
    if (t === "file") return "file";
    if (el.getAttribute("role") === "combobox" || el.getAttribute("aria-autocomplete") === "list") return "combobox";
    if (["email", "tel", "url", "number", "date", "month"].includes(t)) return t as ControlKind;
    return "text";
  }
  if (el.getAttribute("role") === "combobox") return "combobox";
  return null;
}

const optionLabel = (o: HTMLInputElement) => clip([...(o.labels ?? [])].map((l) => text(l)).join(" ") || o.getAttribute("aria-label") || o.value, 200);

function comboOptions(el: Element): FieldOption[] {
  const id = el.getAttribute("aria-controls") ?? el.getAttribute("aria-owns");
  const list = id ? el.ownerDocument.getElementById(id) : null;
  if (list) {
    const opts = [...list.querySelectorAll("[role='option']")].slice(0, 250)
      .map((o) => ({ value: clip(o.getAttribute("data-value") ?? text(o), 200), label: text(o).slice(0, 200) }))
      .filter((o) => o.label.length > 0);
    if (opts.length) return opts;
  }
  const datalistId = el.getAttribute("list");
  if (datalistId) {
    const dl = el.ownerDocument.getElementById(datalistId);
    if (dl) {
      const opts = [...dl.querySelectorAll("option")].slice(0, 250)
        .map((o) => {
          const val = clip(o.getAttribute("value") ?? text(o), 200);
          const lbl = clip(o.getAttribute("label") ?? text(o) ?? val, 200);
          return { value: val, label: lbl };
        })
        .filter((o) => o.label.length > 0);
      if (opts.length) return opts;
    }
  }
  // Greenhouse react-select (D11): read-only inspection of already-mounted menu options or a backing <select>,
  // without clicking, focusing, or opening the widget.
  const shell = el.closest(".select__container, .select-shell, [class*='select__container']");
  if (shell) {
    const menuOpts = [...shell.querySelectorAll(".select__menu [role='option'], .select__menu [class*='select__option'], [role='listbox'] [role='option']")]
      .slice(0, 250)
      .map((o) => ({ value: clip(o.getAttribute("data-value") ?? text(o), 200), label: text(o).slice(0, 200) }))
      .filter((o) => o.label.length > 0);
    if (menuOpts.length) return menuOpts;
    const backing = shell.querySelector("select");
    if (backing) {
      const opts = [...backing.options].slice(0, 250)
        .map((o) => ({ value: clip(o.value, 200), label: clip(o.text, 200) }))
        .filter((o) => o.label.length > 0 && !(o.value === "" && /^(select|choose|--)/i.test(o.label)));
      if (opts.length) return opts;
    }
  }
  return [];
}

function comboCurrentValue(el: Element): string {
  const raw = el instanceof HTMLInputElement ? el.value : text(el);
  if (raw.trim()) return raw;
  const shell = el.closest(".select__container, .select-shell, .select__control, [class*='select__container']");
  if (!shell) return "";
  const single = shell.querySelector(".select__single-value, [class*='singleValue']");
  if (single) return text(single);
  const multi = [...shell.querySelectorAll(".select__multi-value__label, [class*='multiValueLabel']")].map(text).filter(Boolean);
  return multi.join(", ");
}

/** Scans the form. Returns descriptors plus the element handles (kept only inside the content script). */
export function scanFields(doc: Document, adapter: Adapter | null, stats?: Record<string, number>): ScannedField[] {
  const skip = (why: string) => { if (stats) stats[why] = (stats[why] ?? 0) + 1; };
  const root = adapter?.root(doc) ?? doc;
  const raw = deepQueryAll(root, "input, select, textarea, [role='combobox']") as Control[];
  const out: ScannedField[] = [];
  const seenEls = new Set<Element>();
  let n = 0;
  for (const el of raw) {
    if (out.length >= MAX_FIELDS) break;
    if (seenEls.has(el)) continue;
    // A combobox wrapper and its inner input are one field.
    if (el.getAttribute("role") === "combobox" && !(el instanceof HTMLInputElement)) el.querySelectorAll("input").forEach((i) => seenEls.add(i));
    if (el instanceof HTMLInputElement && el.closest("[role='combobox']") && el.closest("[role='combobox']") !== el) continue;
    const kind = controlKind(el);
    if (!kind) continue;
    const why = excluded(el);
    if (why) { skip(why); continue; }
    const isFile = kind === "file";
    const area = isFile && adapter ? adapter.uploadArea(el as HTMLInputElement) : null;
    if (!isFile && !isVisible(el) && !styledChoiceVisible(el, kind)) { skip("hidden"); continue; }
    if (isFile && !isVisible(el) && !(area && isVisible(area))) { skip("hidden"); continue; }
    const input = el as HTMLInputElement;
    let elements: Control[] = [el];
    let control: ControlKind = kind;
    let options: FieldOption[] = [];
    let label = "";
    let currentValue: string | null = null;
    let hasValue = false;
    const labels = labelsOf(el, adapter);
    let questionNode: Element | null = null;
    if (kind === "radio_group" || kind === "checkbox") {
      const name = input.name;
      const scope = input.form ?? root;
      // Same name AND same question container: Ashby reuses names such as "Yes" across separate attestation questions.
      const home = questionContainerOf(input, adapter);
      const group = name ? ([...(scope as ParentNode).querySelectorAll(`input[type='${input.type}']`)] as HTMLInputElement[])
        .filter((x) => x.name === name && !excluded(x) && !seenEls.has(x) && questionContainerOf(x, adapter) === home) : [input];
      if (!group.includes(input)) group.unshift(input);
      group.forEach((g) => seenEls.add(g));
      if (kind === "checkbox" && group.length > 1) control = "checkbox_group";
      // Ashby-style Yes/No button pair backed by a hidden checkbox: report it, never operate it.
      const yesNo = kind === "checkbox" && group.length === 1 ? yesNoButtons(input) : [];
      if (yesNo.length >= 2) control = "custom";
      if (control === "custom") {
        const q = groupQuestionNode([input], adapter);
        questionNode = q.node;
        label = q.text || labels.html || labels.aria || "";
        options = yesNo.map((b) => ({ value: text(b), label: text(b) }));
        const pressed = yesNo.filter((b) => b.getAttribute("aria-pressed") === "true" || /\b(active|selected)\b/i.test(b.className));
        hasValue = pressed.length > 0 || input.checked;
        currentValue = pressed.length ? text(pressed[0]) : null;
      } else if (control !== "checkbox") {
        elements = group;
        options = group.map((g) => ({ value: clip(g.value, 200), label: optionLabel(g) }));
        const q = groupQuestionNode(group, adapter);
        questionNode = q.node;
        label = q.text || labels.legend || labels.html || "";
        const checked = group.filter((g) => g.checked);
        hasValue = checked.length > 0;
        currentValue = checked.length ? checked.map(optionLabel).join(", ") : null;
      } else {
        const own = labels.html || labels.aria || "";
        const q = groupQuestionNode([input], adapter);
        // A lone checkbox labelled only "Yes"/"I agree" takes its question from the container.
        if (!own || GENERIC_OPTION.test(own.trim())) { label = q.text ? (own ? `${q.text} — ${own}` : q.text) : own; questionNode = q.node; }
        else label = own;
        hasValue = input.checked;
        currentValue = input.checked ? "checked" : null;
      }
    } else if (kind === "select") {
      const s = el as HTMLSelectElement;
      options = [...s.options].slice(0, 250).map((o) => ({ value: clip(o.value, 200), label: clip(o.text, 200) }));
      const sel = s.selectedOptions[0];
      hasValue = !!sel && sel.value !== "" && s.selectedIndex > 0;
      currentValue = hasValue ? clip(sel.text, 500) : null;
    } else if (kind === "file") {
      hasValue = (input.files?.length ?? 0) > 0;
      currentValue = hasValue ? clip(input.files![0].name, 200) : null;
      if (!labels.html && !labels.aria && area) labels.html = text(area.querySelector("label, [class*='label' i], legend") ?? area).slice(0, 200);
    } else if (kind === "combobox") {
      options = comboOptions(el);
      const v = comboCurrentValue(el);
      hasValue = !!v && !/^(select|choose|start typing)/i.test(v);
      currentValue = hasValue ? clip(v, 500) : null;
    } else {
      const v = (el as HTMLInputElement | HTMLTextAreaElement).value ?? "";
      hasValue = v.trim().length > 0;
      currentValue = hasValue ? clip(v, 500) : null;
    }
    label = clip(label || labels.html || labels.aria || labels.legend || labels.placeholder || "", 500);
    if (!label && !input.name && !el.id) { skip("unlabelled"); continue; } // nothing to identify it by
    seenEls.add(el);
    const name = (input.name ?? null) || null;
    const rep = name?.match(/^(.*?)\[(\d+)\]/);
    const max = (el as HTMLInputElement).maxLength;
    out.push({
      elements,
      descriptor: {
        id: `f${n++}`, control, label, labels, name: name ? clip(name, 200) : null, domId: el.id ? clip(el.id, 200) : null,
        autocomplete: clip(el.getAttribute("autocomplete"), 60) || null, section: sectionOf(el), options,
        required: !!((el as HTMLInputElement).required || el.getAttribute("aria-required") === "true" || /\*\s*$/.test(label)
          || elements.some((e) => (e as HTMLInputElement).required || e.getAttribute("aria-required") === "true")
          || (questionNode ? markedRequired(questionNode) : [...((el as HTMLInputElement).labels ?? [])].some((l) => markedRequired(l)))),
        maxLength: typeof max === "number" && max > 0 && max < 1_000_000 ? max : null,
        hasValue, currentValue, providerKey: name ? clip(name, 200) : el.id ? clip(el.id, 200) : null,
        repeat: rep ? { group: clip(rep[1], 100), index: Number(rep[2]) } : null,
        accept: kind === "file" ? clip(input.accept, 200) || null : null,
      },
    });
  }
  return out;
}
