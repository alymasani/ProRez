/**
 * ProRez Autofill content script. Injected on demand (chrome.scripting.executeScript, owner click) into the bound tab's
 * top frame only; no declared content_scripts, no <all_urls>. Holds no credentials and calls no network or privileged
 * API: it only scans, fills, attaches and reports back to the service worker. It never submits the form: while it acts,
 * a capture-phase guard cancels any submit event the page fires (POC E10), and it never clicks submit controls.
 */
import { CHUNK_BYTES, MAX_DOCUMENT_BYTES, type AttachResult, type ContaminationFinding, type FieldResult } from "../../../lib/autofill/protocol";
import type { ContentReply, ContentRequest } from "../messages";
import { adapterFor } from "./adapters";
import { scanFields, type ScannedField } from "./scan";
import { scanWithStructure } from "./structure";
import { applyValue, comboboxReadbackMatches, expectedText, norm, readValue } from "./widgets";

declare global { interface Window { __prorezAutofill?: boolean } }

(() => {
  if (window.__prorezAutofill) return;
  window.__prorezAutofill = true;
  const adapter = adapterFor(location.hostname);
  let nonce = "";
  let fields = new Map<string, ScannedField>();
  let guard = 0;
  let blocked = 0;
  let formChanged = false;
  let observer: MutationObserver | null = null;
  const chunks = new Map<string, string[]>();
  let chunkBytes = 0;
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

  // Submission guard: attached only while ProRez itself fills or attaches (plus a short settle window), removed in
  // `finally` on success, failure or error, and on teardown; navigation discards the page and the guard with it.
  // Outside these windows the owner's own submit is never touched. It cancels `submit` events (button clicks,
  // Enter, form.requestSubmit()); it cannot stop a page's script calling form.submit() (no event fires) or sending
  // fetch/XHR (autosave, immediate uploads): those are page behaviour, reported as a limitation.
  const onSubmit = (e: Event) => { e.preventDefault(); e.stopImmediatePropagation(); blocked++; };
  const setGuard = (on: boolean) => { if (on) window.addEventListener("submit", onSubmit, true); else window.removeEventListener("submit", onSubmit, true); };
  const guarded = async <T>(fn: () => Promise<T>) => {
    if (guard++ === 0) setGuard(true);
    try { return await fn(); } finally { await sleep(150); if (guard > 0 && --guard === 0) setGuard(false); }
  };

  /** Debounced, bounded observer: notes that the form changed (re-scan advised); never rescans by itself. */
  function watch() {
    observer?.disconnect();
    let calls = 0, timer = 0;
    const root = (adapter?.root(document) as Node) ?? document.body;
    observer = new MutationObserver(() => {
      if (++calls > 500) { observer?.disconnect(); formChanged = true; return; }
      clearTimeout(timer);
      timer = window.setTimeout(() => {
        const live = scanFields(document, adapter).length;
        if (live !== fields.size) formChanged = true;
      }, 400);
    });
    observer.observe(root, { childList: true, subtree: true });
  }

  /** Waits until the DOM is quiet (dynamic sections, validation messages) or the bound runs out. */
  async function settle(maxMs = 2000, quietMs = 250) {
    let last = Date.now();
    const mo = new MutationObserver(() => { last = Date.now(); });
    mo.observe(document.body, { childList: true, subtree: true, attributes: true, characterData: true });
    const start = Date.now();
    while (Date.now() - start < maxMs && Date.now() - last < quietMs) await sleep(50);
    mo.disconnect();
  }

  async function fill(items: Extract<ContentRequest, { type: "fill" }>["items"]): Promise<{ results: FieldResult[]; contamination: ContaminationFinding[] }> {
    const before = new Map<string, string>();
    for (const [id, f] of fields) before.set(id, readValue(f.descriptor, f.elements));
    const results: FieldResult[] = [];
    const touched = new Map<string, string>();
    await guarded(async () => {
      for (const it of items) {
        const f = fields.get(it.fieldId);
        if (!f) { results.push({ fieldId: it.fieldId, status: "not_found" }); continue; }
        const current = readValue(f.descriptor, f.elements);
        if (current.trim() && norm(current) !== norm(expectedText(it.value)) && !it.replace) { results.push({ fieldId: it.fieldId, status: "skipped_existing" }); continue; }
        try {
          const status = await applyValue(f.descriptor, f.elements, it.value);
          results.push({ fieldId: it.fieldId, status });
          if (status === "filled_verified" || status === "already_correct") touched.set(it.fieldId, expectedText(it.value));
        } catch (e) {
          results.push({ fieldId: it.fieldId, status: "error", detail: String((e as Error).message ?? e).slice(0, 200) });
        }
        await sleep(30);
      }
      await settle();
    });
    // Read-back after re-render and validation, then a contamination sweep (browser autofill, cascading resets).
    await sleep(500);
    const contamination: ContaminationFinding[] = [];
    for (const r of results) {
      const want = touched.get(r.fieldId);
      if (want === undefined) continue;
      const f = fields.get(r.fieldId)!;
      const got = readValue(f.descriptor, f.elements);
      if (norm(got) !== norm(want) && !(f.descriptor.control === "combobox" && comboboxReadbackMatches(got, want))) { r.status = "readback_mismatch"; r.detail = "The page changed or rejected the value"; }
    }
    for (const [id, f] of fields) {
      if (touched.has(id)) continue;
      const now = readValue(f.descriptor, f.elements);
      if (norm(now) !== norm(before.get(id))) contamination.push({ fieldId: id, expected: (before.get(id) ?? "").slice(0, 80), actual: now.slice(0, 80) });
    }
    return { results, contamination };
  }

  async function attach(m: Extract<ContentRequest, { type: "attach" }>): Promise<AttachResult> {
    const base = { fieldId: m.fieldId, document: m.document };
    const parts = chunks.get(m.transferId) ?? [];
    chunks.delete(m.transferId);
    chunkBytes = [...chunks.values()].reduce((n, p) => n + p.join("").length, 0);
    const f = fields.get(m.fieldId);
    const input = f?.elements[0];
    if (!(input instanceof HTMLInputElement) || input.type !== "file") return { ...base, status: "manual_required", detail: "Upload field not found: attach the file yourself" };
    if (parts.length !== m.count || parts.some((p) => typeof p !== "string") || m.size > MAX_DOCUMENT_BYTES) return { ...base, status: "integrity_failed", detail: "Incomplete transfer" };
    const decoded = parts.map((b64) => Uint8Array.from(atob(b64), (c) => c.charCodeAt(0)));
    const bytes = new Uint8Array(decoded.reduce((n, p) => n + p.length, 0));
    let off = 0; for (const p of decoded) { bytes.set(p, off); off += p.length; }
    const hex = async (b: ArrayBuffer | Uint8Array) => [...new Uint8Array(await crypto.subtle.digest("SHA-256", b as BufferSource))].map((x) => x.toString(16).padStart(2, "0")).join("");
    const digest = await hex(bytes);
    if (bytes.length !== m.size || digest !== m.sha256) return { ...base, status: "integrity_failed", detail: "The file did not arrive intact; nothing was attached", sha256: digest };
    if ((input.files?.length ?? 0) > 0 && !m.replace) return { ...base, status: "skipped_existing", detail: "A file is already selected; confirm to replace it" };
    if (input.accept && !input.accept.split(",").some((a) => { a = a.trim().toLowerCase(); return a === m.mime || (a.startsWith(".") && m.name.toLowerCase().endsWith(a)) || (a.endsWith("/*") && m.mime.startsWith(a.slice(0, -1))); })) {
      return { ...base, status: "manual_required", detail: `This field accepts ${input.accept}` };
    }
    const area = adapter?.uploadArea(input) ?? input.parentElement;
    const errorText = () => [...(area?.querySelectorAll("[role='alert'], .error, [class*='error' i], [class*='invalid' i]") ?? [])].map((e) => (e.textContent ?? "").trim()).filter(Boolean).join(" ").slice(0, 160);
    const errorsBefore = errorText();
    return guarded(async () => {
      const file = new File([bytes], m.name, { type: m.mime });
      const dt = new DataTransfer();
      dt.items.add(file);
      input.files = dt.files;
      input.dispatchEvent(new Event("input", { bubbles: true }));
      input.dispatchEvent(new Event("change", { bubbles: true }));
      await settle(3000, 400);
      const sel = input.files?.[0];
      // FileList may be cleared by sites that upload immediately and swap the input; that is not proof of failure.
      const fileListOk = !!sel && sel.name === m.name && sel.size === m.size && (await hex(await sel.arrayBuffer())) === m.sha256;
      const err = errorText();
      if (err && err !== errorsBefore) return { ...base, status: "rejected" as const, detail: err, sha256: digest };
      const busy = area?.querySelector("[role='progressbar'], [aria-busy='true'], [class*='progress' i], [class*='uploading' i]");
      if (busy) return { ...base, status: "upload_pending" as const, detail: "The site is still uploading: check it finishes before you submit", sha256: digest };
      if (fileListOk) return { ...base, status: "selected" as const, detail: "File selected (exact bytes verified). The site's own acceptance is not verified: check it shows the file before you submit.", sha256: digest };
      return { ...base, status: "uncertain" as const, detail: "The site replaced the upload field; check the page shows the file", sha256: digest };
    });
  }

  chrome.runtime.onMessage.addListener((msg: ContentRequest, sender, reply: (r: ContentReply & { formChanged?: boolean }) => void) => {
    // Only the extension's service worker (no tab) may drive the content script.
    if (sender.id !== chrome.runtime.id || sender.tab) return false;
    (async (): Promise<ContentReply> => {
      switch (msg.type) {
        case "scan": {
          nonce = msg.nonce;
          const { scanned, structure } = scanWithStructure(document, adapter);
          fields = new Map(scanned.map((s) => [s.descriptor.id, s]));
          formChanged = false;
          watch();
          // Fields inside embedded frames are not read or filled (top frame only): the structure report counts visible
          // non-CAPTCHA frames so the owner is told part of the form may be out of reach.
          return { ok: true, fields: scanned.map((s) => s.descriptor), provider: adapter?.id ?? null, embeddedFrames: structure.frames.embedded, structure };
        }
        case "fill": {
          if (msg.nonce !== nonce) return { ok: false, error: "The form was re-scanned; review the new plan" };
          blocked = 0;
          const r = await fill(msg.items);
          return { ok: true, ...r, blockedSubmits: blocked };
        }
        case "chunk": {
          if (msg.nonce !== nonce) return { ok: false, error: "stale" };
          if (chunkBytes + msg.data.length > MAX_DOCUMENT_BYTES * 1.4 || msg.data.length > CHUNK_BYTES * 1.4 || msg.index < 0 || msg.index > 64) return { ok: false, error: "transfer too large" };
          const arr = chunks.get(msg.transferId) ?? [];
          arr[msg.index] = msg.data;
          chunks.set(msg.transferId, arr);
          chunkBytes += msg.data.length;
          return { ok: true };
        }
        case "attach": {
          if (msg.nonce !== nonce) return { ok: false, error: "The form was re-scanned; try again" };
          blocked = 0;
          const a = await attach(msg);
          return { ok: true, attach: a, blockedSubmits: blocked };
        }
        case "m21_submit": {
          if (msg.nonce !== nonce) return { ok: false, error: "Stale scan nonce; refusing to submit." };
          if (document.location.origin !== msg.expectedOrigin) {
            return { ok: true, m21Outcome: "not_submitted", reason: "Origin mismatch right before submit; aborted." };
          }
          const { structure } = scanWithStructure(document, adapter);
          if (structure.access && structure.access.state !== "form_ready") {
            return {
              ok: true,
              m21Outcome: "human_intervention_required",
              reason: `Portal requires human action before submit (${structure.access.state.replace(/_/g, " ")}).`,
            };
          }
          const btn = document.querySelector<HTMLElement>(
            "button[type='submit']:not([disabled]), input[type='submit']:not([disabled]), #submit_app:not([disabled])",
          );
          if (!btn) {
            return { ok: true, m21Outcome: "not_submitted", reason: "No enabled submit button found on the form." };
          }
          // Explicitly authorized M21 submission: suspend accidental-submit guard only for this click.
          setGuard(false);
          btn.click();
          const confirmRe =
            msg.provider === "greenhouse"
              ? /\b(thank you for applying|application (?:has been )?(?:submitted|received)|we(?:'ve| have) received your application)\b/i
              : /\b(your application (?:has been )?submitted|thanks? for applying|application received)\b/i;
          const confirmSel =
            msg.provider === "greenhouse"
              ? "#application_confirmation, [data-qa='confirmation']"
              : "[data-testid='application-confirmation']";
          const deadline = Date.now() + 12_000;
          while (Date.now() < deadline) {
            await sleep(250);
            if (document.location.origin !== msg.expectedOrigin) {
              return { ok: true, m21Outcome: "outcome_unknown", reason: "Origin changed after submit click; manual verification required." };
            }
            const confEl = document.querySelector<HTMLElement>(confirmSel);
            const bodyText = (document.body?.innerText ?? "").slice(0, 4000);
            if (confEl || confirmRe.test(bodyText)) {
              const refMatch = /\b(?:confirmation|reference|application)\s*(?:#|id|code)\s*:?\s*([A-Z0-9-]{4,32})\b/i.exec(
                confEl?.textContent ?? bodyText,
              );
              return {
                ok: true,
                m21Outcome: "submitted",
                reason: `Verified ${msg.provider} submission confirmation on authorized origin.`,
                receiptRef: refMatch?.[1] ?? null,
              };
            }
            const errs = [...document.querySelectorAll<HTMLElement>("[role='alert'], .field_with_errors, [aria-invalid='true']")]
              .map((e) => (e.textContent ?? "").trim())
              .filter(Boolean);
            if (errs.length > 0) {
              return {
                ok: true,
                m21Outcome: "not_submitted",
                reason: `Form validation errors prevented submission: ${errs.slice(0, 2).join("; ").slice(0, 200)}`,
              };
            }
          }
          return {
            ok: true,
            m21Outcome: "outcome_unknown",
            reason: `Submit was clicked on ${msg.provider} but no confirmation signal appeared within 12s (automatic retry locked).`,
          };
        }
        case "teardown": {
          observer?.disconnect(); fields = new Map(); chunks.clear(); chunkBytes = 0; nonce = ""; guard = 0; setGuard(false);
          return { ok: true };
        }
      }
      return { ok: false, error: "unknown request" };
    })().then((r) => reply({ ...r, formChanged }), (e) => reply({ ok: false, error: String((e as Error)?.message ?? e).slice(0, 200) }));
    return true;
  });
})();
