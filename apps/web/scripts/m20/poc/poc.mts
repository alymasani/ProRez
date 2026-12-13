/**
 * M20 A3 proof-of-concept experiments (offline, synthetic data only, no employer site is contacted: every
 * https://job-boards.greenhouse.io request is fulfilled locally by Playwright routing).
 *
 * Builds a throwaway MV3 extension in a temp folder, loads it in a Playwright Chromium persistent context and
 * records what actually happens for each question in docs/m20/M20_POC_RESULTS.md. Prints one JSON result.
 *
 * Usage (from apps/web): node node_modules/tsx/dist/cli.mjs scripts/m20/poc/poc.mts
 */
import { createServer } from "node:http";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { build } from "esbuild";
import { chromium, type Worker } from "@playwright/test";

const results: Record<string, unknown> = {};
const record = (k: string, v: unknown) => { results[k] = v; console.error(`[poc] ${k}: ${JSON.stringify(v)}`); };

// ---------------------------------------------------------------------------------------------------------------
// Local "backend" (E2): records the headers the extension service worker actually sends.
// ---------------------------------------------------------------------------------------------------------------
const seen: { origin?: string; cookie?: string; auth?: string; secFetchSite?: string }[] = [];
const backend = createServer((req, res) => {
  seen.push({ origin: req.headers.origin, cookie: req.headers.cookie, auth: req.headers.authorization, secFetchSite: req.headers["sec-fetch-site"] as string | undefined });
  res.setHeader("content-type", "application/json");
  res.setHeader("set-cookie", "probe=1; HttpOnly; SameSite=Lax; Path=/");
  res.end(JSON.stringify({ ok: true }));
});
await new Promise<void>((r) => backend.listen(0, "127.0.0.1", r));
const backendPort = (backend.address() as { port: number }).port;

// ---------------------------------------------------------------------------------------------------------------
// Throwaway extension
// ---------------------------------------------------------------------------------------------------------------
const dir = mkdtempSync(path.join(tmpdir(), "prorez-m20-poc-"));
const extDir = path.join(dir, "ext");
const profileDir = path.join(dir, "profile");
await import("node:fs").then((fs) => fs.mkdirSync(extDir, { recursive: true }));
writeFileSync(path.join(extDir, "manifest.json"), JSON.stringify({
  manifest_version: 3, name: "ProRez M20 POC", version: "0.0.1",
  background: { service_worker: "sw.js" },
  permissions: ["storage", "scripting"],
  host_permissions: ["https://job-boards.greenhouse.io/*", `http://127.0.0.1:${backendPort}/*`],
}));
writeFileSync(path.join(extDir, "sw.js"), `
self.bootId = Math.random().toString(36).slice(2);
self.received = [];
chrome.runtime.onMessage.addListener((msg, sender, reply) => {
  if (msg.op === 'probe-types') {
    const d = (v) => v === null ? 'null' : v === undefined ? 'undefined' : Object.prototype.toString.call(v) + ':' + JSON.stringify(v).slice(0, 60);
    self.received.push({ u8: d(msg.u8), ab: d(msg.ab), blob: d(msg.blob), date: d(msg.date), map: d(msg.map), senderUrl: sender.url, frameId: sender.frameId, tabId: sender.tab && sender.tab.id, origin: sender.origin });
    reply({ ok: true, u8back: new Uint8Array([9, 8, 7]) });
    return false;
  }
  if (msg.op === 'boot') { reply({ bootId: self.bootId }); return false; }
  return false;
});
`);
writeFileSync(path.join(extDir, "content.js"), `
(() => {
  if (window.__pocLoaded) return; window.__pocLoaded = true;
  window.addEventListener('poc-boot', async () => { try { const r = await chrome.runtime.sendMessage({ op: 'boot' }); document.documentElement.dataset.boot = JSON.stringify(r); } catch (e) { document.documentElement.dataset.boot = JSON.stringify({ error: String(e) }); } });
  const proto = (el) => el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : el instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
  const setValue = (el, v) => { Object.getOwnPropertyDescriptor(proto(el), 'value').set.call(el, v); el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true })); };
  const sleep = (ms) => new Promise(r => setTimeout(r, ms));
  let guardOn = false, blocked = 0;
  window.addEventListener('submit', (e) => { if (!guardOn) return; e.preventDefault(); e.stopImmediatePropagation(); blocked++; }, true);
  const chunks = new Map();
  const b64ToBytes = (b64) => { const s = atob(b64); const u = new Uint8Array(s.length); for (let i = 0; i < s.length; i++) u[i] = s.charCodeAt(i); return u; };
  const hex = async (u8) => [...new Uint8Array(await crypto.subtle.digest('SHA-256', u8))].map(b => b.toString(16).padStart(2, '0')).join('');
  chrome.runtime.onMessage.addListener((msg, sender, reply) => {
    (async () => {
      const $ = (s) => document.querySelector(s);
      switch (msg.op) {
        case 'echo-types': return { u8: Object.prototype.toString.call(msg.u8) + ':' + JSON.stringify(msg.u8).slice(0, 60), size: msg.u8 ? Object.keys(msg.u8).length : null, senderId: sender.id };
        case 'text': { const el = $(msg.sel); setValue(el, msg.value); await sleep(50); return { dom: el.value }; }
        case 'select': { const el = $(msg.sel); setValue(el, msg.value); await sleep(50); return { dom: el.value }; }
        case 'radio': { const el = $(msg.sel); el.click(); await sleep(50); return { checked: el.checked }; }
        case 'radio-setter': { const el = $(msg.sel); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'checked').set.call(el, true); el.dispatchEvent(new Event('change', { bubbles: true })); el.dispatchEvent(new Event('input', { bubbles: true })); await sleep(50); return { checked: el.checked }; }
        case 'checkbox': { const el = $(msg.sel); el.click(); await sleep(50); return { checked: el.checked }; }
        case 'combo': { $(msg.sel).click(); for (let i = 0; i < 20 && !document.querySelector('[role=listbox]'); i++) await sleep(25); const opt = [...document.querySelectorAll('[role=option]')].find(o => o.textContent.trim() === msg.value); if (!opt) return { found: false }; opt.click(); await sleep(50); return { found: true, shown: $(msg.sel).textContent }; }
        case 'dynamic': { return { where: !!document.querySelector('#where') }; }
        case 'chunk': { const a = chunks.get(msg.id) || []; a[msg.index] = msg.data; chunks.set(msg.id, a); return { got: msg.index }; }
        case 'attach': {
          const parts = chunks.get(msg.id) || []; chunks.delete(msg.id);
          if (parts.length !== msg.count || parts.some(p => typeof p !== 'string')) return { ok: false, reason: 'missing chunk' };
          const decoded = parts.map(b64ToBytes); const bytes = new Uint8Array(decoded.reduce((n, p) => n + p.length, 0)); { let o = 0; for (const p of decoded) { bytes.set(p, o); o += p.length; } }
          const digest = await hex(bytes);
          if (digest !== msg.sha256) return { ok: false, reason: 'hash mismatch', digest };
          const file = new File([bytes], msg.name, { type: msg.type });
          const dt = new DataTransfer(); dt.items.add(file);
          const input = $(msg.sel); input.files = dt.files;
          input.dispatchEvent(new Event('input', { bubbles: true })); input.dispatchEvent(new Event('change', { bubbles: true }));
          await sleep(100);
          const f = input.files[0];
          return { ok: true, digest, fileListName: f && f.name, fileListSize: f && f.size, readBack: f ? await hex(new Uint8Array(await f.arrayBuffer())) : null };
        }
        case 'hostile': { guardOn = true; blocked = 0; const el = $('#auto-submit'); setValue(el, 'x'); await sleep(100); guardOn = false; return { blocked }; }
        case 'hostile-unguarded': { const el = $('#auto-submit'); setValue(el, ''); setValue(el, 'y'); await sleep(100); return { done: true }; }
        case 'send-types': return await chrome.runtime.sendMessage({ op: 'probe-types', u8: new Uint8Array([1, 2, 3]), ab: new Uint8Array([4, 5]).buffer, blob: new Blob(['hi']), date: new Date(0), map: new Map([[1, 2]]) });
        case 'boot': return await chrome.runtime.sendMessage({ op: 'boot' });
      }
      return { unknown: msg.op };
    })().then(reply, (e) => reply({ error: String(e && e.message || e) }));
    return true;
  });
})();
`);

// React fixture bundle
const bundle = await build({ entryPoints: [path.resolve("scripts/m20/poc/react-fixture.tsx")], bundle: true, write: false, format: "iife", minify: true, define: { "process.env.NODE_ENV": '"production"' }, jsx: "automatic" });
const fixtureHtml = `<!doctype html><html><head><title>POC application</title></head><body><div id="root"></div><script>${bundle.outputFiles[0].text}</script></body></html>`;

// ---------------------------------------------------------------------------------------------------------------
// Run
// ---------------------------------------------------------------------------------------------------------------
const context = await chromium.launchPersistentContext(profileDir, {
  channel: "chromium", headless: true,
  args: [`--disable-extensions-except=${extDir}`, `--load-extension=${extDir}`],
});
let exitCode = 0;
try {
  let [sw] = context.serviceWorkers();
  if (!sw) sw = await context.waitForEvent("serviceworker", { timeout: 15_000 });
  record("E1_mv3_unpacked_loads", { ok: true, url: sw.url().replace(/^chrome-extension:\/\/[a-p]{32}/, "chrome-extension://<id>") });

  await context.route("https://job-boards.greenhouse.io/**", (route) => route.fulfill({ status: 200, contentType: "text/html", body: fixtureHtml }));
  const page = await context.newPage();
  await page.goto("https://job-boards.greenhouse.io/pocco/jobs/123");
  await page.waitForSelector("#first");

  // Inject on demand (no declared content_scripts): chrome.scripting.executeScript from the service worker.
  const inject = (w: Worker) => w.evaluate(async () => {
    const [tab] = await chrome.tabs.query({ url: "https://job-boards.greenhouse.io/*" });
    await chrome.scripting.executeScript({ target: { tabId: tab.id! }, files: ["content.js"] });
    return tab.id!;
  });
  const tabId = await inject(sw);
  const send = async (msg: Record<string, unknown>) => (await sw.evaluate(([id, m]) => chrome.tabs.sendMessage(id as number, m), [tabId, msg] as const)) as Record<string, unknown>;
  const state = async () => JSON.parse((await page.textContent("#state")) ?? "{}");

  // E2 local backend
  const fetched = await sw.evaluate(async (port) => { const r = await fetch(`http://127.0.0.1:${port}/probe`, { method: "POST", headers: { authorization: "Bearer test", "content-type": "application/json" }, body: "{}" }); const r2 = await fetch(`http://127.0.0.1:${port}/probe2`); return { status: r.status, body: await r.json(), second: r2.status }; }, backendPort);
  record("E2_sw_to_local_backend", { fetched, headersSeen: seen.map((s) => ({ ...s, origin: s.origin?.replace(/[a-p]{32}/, "<id>"), auth: s.auth ? "present" : "absent" })) });

  // Messaging serialization (both directions)
  const fromContent = await send({ op: "send-types" });
  const swSaw = await sw.evaluate(() => (self as unknown as { received: unknown[] }).received);
  const toContent = await send({ op: "echo-types", u8: new Uint8Array([1, 2, 3]) } as never);
  const u8FromSw = await sw.evaluate(async (id) => chrome.tabs.sendMessage(id, { op: "echo-types", u8: new Uint8Array(2_000_000) }), tabId);
  record("E7_messaging_serialization", { contentToSw: swSaw, swReplyToContent: fromContent, testHarnessToContent: toContent, swToContentLargeU8: u8FromSw });

  // E3 controlled inputs
  const t = await send({ op: "text", sel: "#first", value: "Synthetic" });
  const ta = await send({ op: "text", sel: "#about", value: "Line one\nLine two" });
  const st1 = await state();
  record("E3_react_controlled_text", { dom: t.dom, textarea: ta.dom, reactState: { first: st1.first, about: st1.about } });

  // E4 widgets
  const sel = await send({ op: "select", sel: "#country", value: "Canada" });
  const rSetter = await send({ op: "radio-setter", sel: "input[name=relocate][value=no]" });
  const stSetter = await state();
  const rClick = await send({ op: "radio", sel: "input[name=relocate][value=yes]" });
  const cb = await send({ op: "checkbox", sel: "#terms" });
  const combo = await send({ op: "combo", sel: "#combo", value: "University of Calgary" });
  const st2 = await state();
  record("E4_widgets", { select: { dom: sel.dom, react: st2.country }, radioViaCheckedSetter: { domChecked: rSetter.checked, react: stSetter.relocate }, radioViaClick: { domChecked: rClick.checked, react: st2.relocate }, checkboxViaClick: { domChecked: cb.checked, react: st2.terms }, customCombobox: { ...combo, react: st2.combo } });

  // E5 dynamic: selecting "yes" rendered a conditional field
  record("E5_dynamic_field_appears", await send({ op: "dynamic" }));

  // E6 + E7 file attach with chunked base64 transfer and hash verification
  const att = await sw.evaluate(async (id) => {
    const size = 1_500_000;
    const bytes = new Uint8Array(size);
    for (let i = 0; i < size; i += 65536) crypto.getRandomValues(bytes.subarray(i, Math.min(size, i + 65536)));
    bytes.set(new TextEncoder().encode("%PDF-1.7\n"), 0);
    const sha = [...new Uint8Array(await crypto.subtle.digest("SHA-256", bytes))].map((b) => b.toString(16).padStart(2, "0")).join("");
    const CH = 256 * 1024; // raw bytes per chunk (base64 ≈ 342 KB per message)
    const t0 = performance.now();
    let count = 0;
    for (let off = 0; off < size; off += CH) {
      const part = bytes.subarray(off, Math.min(size, off + CH));
      let s = ""; for (let i = 0; i < part.length; i++) s += String.fromCharCode(part[i]);
      await chrome.tabs.sendMessage(id, { op: "chunk", id: "doc1", index: count++, data: btoa(s) });
    }
    const r = await chrome.tabs.sendMessage(id, { op: "attach", id: "doc1", count, sha256: sha, sel: "#resume", name: "Synthetic_Resume.pdf", type: "application/pdf" });
    // Corrupt transfer: one chunk altered → must be refused.
    await chrome.tabs.sendMessage(id, { op: "chunk", id: "doc2", index: 0, data: btoa("%PDF-corrupt") });
    const bad = await chrome.tabs.sendMessage(id, { op: "attach", id: "doc2", count: 1, sha256: sha, sel: "#resume", name: "x.pdf", type: "application/pdf" });
    return { expected: sha, chunks: count, ms: Math.round(performance.now() - t0), result: r, corrupt: bad };
  }, tabId);
  const st3 = await state();
  record("E6_file_attach_datatransfer", { ...att, reactSawFiles: st3.files });

  // E10 submission prevention
  const before = (await state()).submits;
  const hostile = await send({ op: "hostile" });
  const afterGuard = (await state()).submits;
  await send({ op: "hostile-unguarded" });
  const afterUnguarded = (await state()).submits;
  record("E10_submit_guard", { blockedDuringFill: hostile.blocked, submitsBefore: before, submitsAfterGuardedFill: afterGuard, submitsAfterUnguardedControl: afterUnguarded });

  // E8 service worker suspension and recovery
  await sw.evaluate(() => chrome.storage.session.set({ binding: { tabId: 1, sessionId: "s-1" } }));
  console.error("[poc-debug] e8 start"); const boot1 = await send({ op: "boot" }); console.error("[poc-debug] boot1", JSON.stringify(boot1));
  const cdp = await context.newCDPSession(page);
  let stopped: string;
  try { console.error("[poc-debug] cdp"); await Promise.race([cdp.send("ServiceWorker.enable"), new Promise((_, j) => setTimeout(() => j(new Error("enable timeout")), 5000))]); console.error("[poc-debug] enabled"); await Promise.race([cdp.send("ServiceWorker.stopAllWorkers"), new Promise((_, j) => setTimeout(() => j(new Error("stop timeout")), 5000))]); stopped = "ServiceWorker.stopAllWorkers sent"; } catch (e) { stopped = `failed: ${(e as Error).message}`; }
  await page.waitForTimeout(1500);
  const nextSw = context.waitForEvent("serviceworker", { timeout: 15_000 }).catch(() => null);
  await page.evaluate(() => { delete document.documentElement.dataset.boot; window.dispatchEvent(new Event("poc-boot")); });
  await page.waitForFunction(() => !!document.documentElement.dataset.boot, undefined, { timeout: 15_000 });
  const boot2 = JSON.parse((await page.evaluate(() => document.documentElement.dataset.boot)) ?? "{}");
  const swNew = await nextSw;
  const sw2 = swNew ?? context.serviceWorkers().at(-1)!;
  const session = await sw2.evaluate(() => chrome.storage.session.get("binding"));
  const globalsAfter = await sw2.evaluate(() => (self as unknown as { received: unknown[] }).received.length);
  record("E8_sw_suspension", { stopped, bootBefore: boot1, bootAfter: boot2, restarted: (boot1 as { bootId?: string }).bootId !== (boot2 as { bootId?: string }).bootId, sessionStorageSurvived: session, inMemoryGlobalsAfterRestart: globalsAfter });

  record("E9_playwright_persistent_context", { ok: true, headless: true, channel: "chromium" });
} catch (e) {
  exitCode = 1;
  record("FAILED", (e as Error).stack ?? String(e));
} finally {
  await context.close();
  backend.close();
  rmSync(dir, { recursive: true, force: true });
}
console.log(JSON.stringify(results, null, 2));
process.exit(exitCode);
