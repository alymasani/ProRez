/**
 * DOM side of the form-structure report: frames, step signals and submit controls are read here (bounded text only),
 * then summarized by the pure lib/autofill/structure.ts. Used by the content script and the Stage 1 scan harness.
 */
import type { FormStructure } from "../../../lib/autofill/protocol";
import { multiStepSignals, summarizeStructure } from "../../../lib/autofill/structure";
import type { Adapter } from "./adapters";
import { isVisible, scanFields, type ScannedField } from "./scan";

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
  return summarizeStructure({
    provider: adapter?.id ?? null,
    fields: scanned.map((s) => s.descriptor),
    excluded,
    multiStep: multiStepSignals(texts, pageText, stepIndicators),
    frames: embeddedFrames(doc),
    submitControls,
  });
}

/** One read-only scan: descriptors (with element handles) plus the structure report. */
export function scanWithStructure(doc: Document, adapter: Adapter | null): { scanned: ScannedField[]; structure: FormStructure } {
  const excluded: Record<string, number> = {};
  const scanned = scanFields(doc, adapter, excluded);
  return { scanned, structure: readStructure(doc, adapter, scanned, excluded) };
}
