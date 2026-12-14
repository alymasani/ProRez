/**
 * DOM side of the form-structure report: frames, step signals and submit controls are read here (bounded text only),
 * then summarized by the pure lib/autofill/structure.ts. Used by the content script and the Stage 1 scan harness.
 */
import { classifyAccess, type AccessReport } from "../../../lib/autofill/access";
import type { FormStructure } from "../../../lib/autofill/protocol";
import { multiStepSignals, summarizeStructure } from "../../../lib/autofill/structure";
import type { Adapter } from "./adapters";
import { CAPTCHA, isVisible, scanFields, type ScannedField } from "./scan";

const CODE_FIELD = /\b(otp|one[- ]?time|passcode|verification[ _-]?code|security[ _-]?code|auth[ _-]?code|2fa|mfa)\b/i;
const SSO = /\b(sign in|log in|continue|login) with (google|microsoft|linkedin|apple|sso|indeed|facebook)\b|\bsingle sign[- ]on\b/i;

/** Bounded page signals for the access classifier. Reads input types, labels and visible text only: never values. */
export function readAccess(doc: Document, scanned: ScannedField[], texts: string[], pageText: string): AccessReport {
  const inputs = [...doc.querySelectorAll("input")].slice(0, 500).filter((i) => isVisible(i));
  const passwordFields = inputs.filter((i) => i.type === "password").length;
  const codeFields = inputs.filter((i) => i.type !== "password" && (i.autocomplete === "one-time-code" || CODE_FIELD.test(`${i.name} ${i.id} ${i.getAttribute("aria-label") ?? ""} ${i.placeholder}`))).length;
  const captcha = [...doc.querySelectorAll(CAPTCHA)].slice(0, 20).some((c) => isVisible(c));
  const headings = [...doc.querySelectorAll("h1, h2, h3, legend, [role='heading']")].slice(0, 40).map((h) => ((h as HTMLElement).innerText ?? h.textContent ?? "").slice(0, 120));
  return classifyAccess({
    host: doc.location?.hostname ?? "", passwordFields, codeFields, captcha,
    ssoButtons: texts.filter((t) => SSO.test(t)).length,
    texts: [...headings, ...texts].slice(0, 120), pageText: pageText.slice(0, 4000),
    applicationFields: scanned.length,
  });
}

const FRAME_SKIP = /captcha|turnstile/i;

/** Visible, non-CAPTCHA iframes (ProRez reads and fills the top frame only). Sources are host names only. */
export function embeddedFrames(doc: Document): FormStructure["frames"] {
  const frames = [...doc.querySelectorAll("iframe")].filter((f) => {
    const r = f.getBoundingClientRect();
    return !FRAME_SKIP.test(`${f.src} ${f.title} ${f.className}`) && r.width * r.height > 2000;
  });
  const hosts = frames.map((f) => { try { return new URL(f.src, doc.baseURI).hostname || "(inline)"; } catch { return "(unknown)"; } });
  return { embedded: frames.length, sources: [...new Set(hosts)].slice(0, 10) };
}

export function readStructure(doc: Document, adapter: Adapter | null, scanned: ScannedField[], excluded: Record<string, number>): FormStructure {
  const root = (adapter?.root(doc) ?? doc) as ParentNode;
  const clickables = [...doc.querySelectorAll("button, [role='button'], input[type='button'], input[type='submit'], a[role='button']")].slice(0, 300).filter((b) => isVisible(b));
  const texts = clickables.map((b) => ((b as HTMLInputElement).value && b instanceof HTMLInputElement ? b.value : (b as HTMLElement).innerText ?? b.textContent ?? "").slice(0, 80));
  const stepIndicators = doc.querySelectorAll("[aria-current='step'], [data-automation-id*='progressBar' i], ol[class*='step' i] > li, [class*='stepper' i] [class*='step' i]").length;
  const pageText = (doc.body?.innerText ?? "").slice(0, 20_000);
  const submitControls = [...root.querySelectorAll("button[type='submit'], input[type='submit'], form button:not([type])")].filter((b) => isVisible(b)).length;
  const access = readAccess(doc, scanned, texts, pageText);
  return { ...summarizeStructure({
    provider: adapter?.id ?? null,
    fields: scanned.map((s) => s.descriptor),
    excluded,
    multiStep: multiStepSignals(texts, pageText, stepIndicators),
    frames: embeddedFrames(doc),
    submitControls,
  }), access };
}

/** One read-only scan: descriptors (with element handles) plus the structure report. */
export function scanWithStructure(doc: Document, adapter: Adapter | null): { scanned: ScannedField[]; structure: FormStructure } {
  const excluded: Record<string, number> = {};
  const scanned = scanFields(doc, adapter, excluded);
  return { scanned, structure: readStructure(doc, adapter, scanned, excluded) };
}
