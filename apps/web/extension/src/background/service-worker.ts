/**
 * ProRez Autofill service worker: the only component that talks to the ProRez backend and the only holder of the
 * device token. Session state lives in chrome.storage.session so it survives service-worker suspension (POC E8);
 * the token lives in the extension origin's IndexedDB. Content scripts never receive credentials.
 */
import { CHUNK_BYTES, MAX_DOCUMENT_BYTES, type AttachResult, type DocumentKind, type FieldDescriptor, type FillPlan, type SessionInfo } from "../../../lib/autofill/protocol";
import type { ContentReply, ContentRequest, PanelRequest, PanelState } from "../messages";
import { clearToken, getToken, setToken } from "./keystore";

declare const __PROREZ_BACKEND__: string;
const BACKEND = __PROREZ_BACKEND__;
const SUPPORTED_HOSTS = new Set(["job-boards.greenhouse.io", "boards.greenhouse.io", "jobs.lever.co", "jobs.ashbyhq.com"]);

chrome.sidePanel?.setPanelBehavior?.({ openPanelOnActionClick: true }).catch(() => undefined);

// ---------------------------------------------------------------------------------------------------------------
// Persistent state (chrome.storage.session: trusted contexts only by default)
// ---------------------------------------------------------------------------------------------------------------

interface Stored extends PanelState { boundTabId: number | null; nonce: string; seq: number }
const EMPTY: Stored = { paired: false, backend: BACKEND, tab: null, packages: null, session: null, sessionStatus: "none", sessionMessage: null, fields: [], structure: null, plan: null, results: {}, attachments: {}, contamination: [], blockedSubmits: 0, busy: null, error: null, notice: null, boundTabId: null, nonce: "", seq: 0 };

async function load(): Promise<Stored> {
  const r = await chrome.storage.session.get("state");
  return { ...EMPTY, ...(r.state as Partial<Stored> | undefined) };
}
async function save(s: Stored, broadcast = true) {
  await chrome.storage.session.set({ state: s });
  // The panel answers "state_changed" with a "state" request; that request must not broadcast again (no ping-pong).
  if (broadcast) chrome.runtime.sendMessage({ type: "state_changed" }).catch(() => undefined); // side panel may be closed
}

// One operation at a time (sequence numbers, scans and fills must not interleave).
let queue: Promise<unknown> = Promise.resolve();
const serial = <T>(fn: () => Promise<T>): Promise<T> => { const p = queue.then(fn, fn); queue = p.catch(() => undefined); return p; };

// ---------------------------------------------------------------------------------------------------------------
// Backend client
// ---------------------------------------------------------------------------------------------------------------

class ApiError extends Error { constructor(public code: string, message: string, public status: number) { super(message); } }

async function api<T>(path: string, body: unknown, opts: { auth?: boolean; binary?: boolean } = {}): Promise<T> {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (opts.auth !== false) {
    const token = await getToken();
    if (!token) throw new ApiError("unpaired", "Pair the extension with ProRez first.", 401);
    headers.authorization = `Bearer ${token}`;
  }
  let res: Response;
  try {
    res = await fetch(`${BACKEND}${path}`, { method: "POST", credentials: "omit", cache: "no-store", headers, body: JSON.stringify(body) });
  } catch {
    throw new ApiError("offline", `ProRez is not reachable at ${BACKEND}. Start the web app and try again.`, 0);
  }
  if (opts.binary && res.ok) return res as unknown as T;
  const data = await res.json().catch(() => ({ ok: false, code: "bad_response", message: "Unexpected response from ProRez." }));
  if (!res.ok || data.ok === false) throw new ApiError(data.code ?? "error", data.message ?? `ProRez error ${res.status}`, res.status);
  return data as T;
}

async function apiGet<T>(path: string): Promise<T> {
  const token = await getToken();
  if (!token) throw new ApiError("unpaired", "Pair the extension with ProRez first.", 401);
  let res: Response;
  try {
    res = await fetch(`${BACKEND}${path}`, {
      method: "GET",
      credentials: "omit",
      cache: "no-store",
      headers: { authorization: `Bearer ${token}` },
    });
  } catch {
    throw new ApiError("offline", `ProRez is not reachable at ${BACKEND}.`, 0);
  }
  const data = await res.json().catch(() => ({ ok: false, code: "bad_response", message: "Unexpected response from ProRez." }));
  if (!res.ok || data.ok === false) throw new ApiError(data.code ?? "error", data.message ?? `ProRez error ${res.status}`, res.status);
  return data as T;
}

const nextSeq = async (s: Stored) => { s.seq += 1; await chrome.storage.session.set({ state: s }); return s.seq; };

// ---------------------------------------------------------------------------------------------------------------
// Tab binding
// ---------------------------------------------------------------------------------------------------------------

function inBinding(url: string | undefined, session: SessionInfo | null): boolean {
  if (!url || !session) return false;
  try {
    const u = new URL(url);
    const b = session.binding;
    if (u.origin !== b.origin) return false;
    if (b.pathPrefix === "/embed/job_app") return u.pathname === "/embed/job_app" && u.searchParams.get("token") === b.postingId && (u.searchParams.get("for") ?? "").toLowerCase() === b.boardToken;
    const path = u.pathname.toLowerCase(), prefix = b.pathPrefix.toLowerCase();
    return path === prefix || path.startsWith(`${prefix}/`);
  } catch { return false; }
}

/** The page the owner is looking at: the active tab of the last focused window, ignoring extension pages (when the
 * panel is opened in its own window, e.g. in automated tests, the application tab is the other window's active tab). */
async function activeTab() {
  const own = chrome.runtime.getURL("");
  const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  if (tab && !tab.url?.startsWith(own)) return tab;
  const all = (await chrome.tabs.query({ active: true })).filter((t) => !t.url?.startsWith(own));
  return all.sort((a, b) => (b.lastAccessed ?? 0) - (a.lastAccessed ?? 0))[0] ?? null;
}

/** The bound tab, still on the approved posting (checked locally from the browser's own tab URL). */
async function boundTab(s: Stored): Promise<chrome.tabs.Tab> {
  if (!s.session || s.boundTabId == null || s.sessionStatus !== "active") throw new ApiError("no_session", s.sessionMessage ?? "Start assistance for this application first.", 0);
  const tab = await chrome.tabs.get(s.boundTabId).catch(() => null);
  if (!tab) throw new ApiError("tab_closed", "The application tab was closed.", 0);
  if (!inBinding(tab.url, s.session)) { s.sessionStatus = "suspended"; s.sessionMessage = "This tab is no longer on the approved job's application page."; throw new ApiError("url_mismatch", s.sessionMessage, 0); }
  return tab;
}

async function toContent(tabId: number, msg: ContentRequest): Promise<ContentReply & { formChanged?: boolean }> {
  const r = await chrome.tabs.sendMessage(tabId, msg, { frameId: 0 }).catch((e: unknown) => ({ ok: false as const, error: `The page did not answer (${String((e as Error)?.message ?? e).slice(0, 80)}). Rescan.` }));
  return (r ?? { ok: false, error: "No answer from the page" }) as ContentReply & { formChanged?: boolean };
}

chrome.tabs.onUpdated.addListener((tabId, info) => {
  if (!info.url && info.status !== "loading") return;
  void serial(async () => {
    const s = await load();
    if (s.boundTabId !== tabId || s.sessionStatus !== "active") return;
    // Without host permission for the new site the URL is hidden from us: that alone means "left the posting".
    const url = info.url ?? (await chrome.tabs.get(tabId).catch(() => null))?.url;
    if (!inBinding(url, s.session)) {
      s.sessionStatus = "suspended";
      s.sessionMessage = "You navigated away from the approved job's application page (for example to sign in). Assistance is paused: sign in or verify yourself, return to the application page and press Start again. The same approved documents are used.";
      s.fields = []; s.plan = null;
      // M20E: record "paused" (no URL: it may be hidden from us and may carry tokens).
      if (s.session) await api(`/api/extension/sessions/${s.session.sessionId}/access`, { seq: await nextSeq(s), state: "paused" }).catch(() => undefined);
      await save(s);
    }
  });
});

chrome.tabs.onRemoved.addListener((tabId) => {
  void serial(async () => {
    const s = await load();
    if (s.boundTabId !== tabId || !s.session) return;
    await api(`/api/extension/sessions/${s.session.sessionId}/close`, { seq: await nextSeq(s), reason: "tab closed" }).catch(() => undefined);
    await save({ ...EMPTY, paired: s.paired });
  });
});

// ---------------------------------------------------------------------------------------------------------------
// Operations
// ---------------------------------------------------------------------------------------------------------------

const randomId = () => [...crypto.getRandomValues(new Uint8Array(12))].map((b) => b.toString(16).padStart(2, "0")).join("");
const hex = async (b: ArrayBuffer) => [...new Uint8Array(await crypto.subtle.digest("SHA-256", b))].map((x) => x.toString(16).padStart(2, "0")).join("");

async function refreshTab(s: Stored) {
  const tab = await activeTab();
  let supported = false;
  try { supported = !!tab?.url && SUPPORTED_HOSTS.has(new URL(tab.url).hostname); } catch { /* not a URL we can read */ }
  s.tab = tab?.id != null ? { id: tab.id, url: tab.url ?? null, supported } : null;
  s.paired = !!(await getToken());
}

async function scan(s: Stored) {
  const tab = await boundTab(s);
  await chrome.scripting.executeScript({ target: { tabId: tab.id!, frameIds: [0] }, files: ["content.js"] });
  s.nonce = randomId();
  const r = await toContent(tab.id!, { type: "scan", nonce: s.nonce });
  if (!r.ok || !("fields" in r)) throw new ApiError("scan_failed", r.ok ? "Scan failed" : r.error, 0);
  const data = await api<{ plan: FillPlan }>(`/api/extension/sessions/${s.session!.sessionId}/resolve`, { url: tab.url, seq: await nextSeq(s), fields: r.fields });
  s.fields = r.fields; s.structure = r.structure ?? null; s.plan = data.plan; s.results = {}; s.contamination = [];
  const notes: string[] = [];
  const access = r.structure?.access;
  if (access) {
    // M20E: report what this page is (form, or a sign-in / verification / challenge step). State and reasons only.
    await api(`/api/extension/sessions/${s.session!.sessionId}/access`, { url: tab.url, seq: await nextSeq(s), state: access.state, reasons: access.reasons.slice(0, 6).map((x) => x.slice(0, 120)) }).catch(() => undefined);
    if (access.state !== "form_ready" && access.state !== "no_form") notes.push(`This page needs you first (${access.state.replace(/_/g, " ")}): sign in, register, verify or solve the check yourself in this browser, then rescan. ProRez never handles passwords or codes.`);
  }
  if (r.embeddedFrames) notes.push(`Part of this page is inside ${r.embeddedFrames} embedded frame(s) ProRez does not read or fill: complete those fields yourself.`);
  if (r.structure?.multiStep.likely) notes.push("This application seems to continue on further steps. ProRez never moves to the next step: when you go on, rescan.");
  s.notice = notes.length ? notes.join(" ") : null;
}

async function fill(s: Stored, fieldIds: string[], replace: string[]) {
  const tab = await boundTab(s);
  // Re-validate right before acting (approval withdrawn, revision changed, session expired → refused).
  await api(`/api/extension/sessions/${s.session!.sessionId}/status`, { url: tab.url });
  const want = new Set(fieldIds), rep = new Set(replace);
  const items = (s.plan?.items ?? [])
    .filter((i) => i.value && i.value.kind !== "document" && ((i.kind === "fill" && want.has(i.fieldId)) || (i.kind === "existing" && rep.has(i.fieldId))))
    .map((i) => ({ fieldId: i.fieldId, value: i.value!, replace: i.kind === "existing" }));
  if (!items.length) { s.notice = "Nothing selected to fill."; return; }
  const r = await toContent(tab.id!, { type: "fill", nonce: s.nonce, items });
  if (!r.ok || !("results" in r)) throw new ApiError("fill_failed", r.ok ? "Fill failed" : r.error, 0);
  for (const x of r.results) s.results[x.fieldId] = x;
  s.contamination = r.contamination; s.blockedSubmits += r.blockedSubmits;
  if (r.formChanged) s.notice = "The form changed (new questions may have appeared): rescan before continuing.";
  await api(`/api/extension/sessions/${s.session!.sessionId}/report`, { url: tab.url, seq: await nextSeq(s), fields: r.results, contamination: r.contamination.length, blockedSubmits: r.blockedSubmits });
}

async function attach(s: Stored, fieldId: string, kind: DocumentKind, replace: boolean): Promise<AttachResult> {
  const tab = await boundTab(s);
  const doc = s.session!.documents.find((d) => d.kind === kind && d.format === "pdf");
  if (!doc) return { fieldId, document: kind, status: "manual_required", detail: "No exported approved PDF: export it in ProRez, or attach it yourself" };
  const res = await api<Response>(`/api/extension/sessions/${s.session!.sessionId}/document`, { url: tab.url, seq: await nextSeq(s), kind, format: "pdf" }, { binary: true });
  const buf = await res.arrayBuffer();
  const digest = await hex(buf);
  // Three-way check: bytes received == server header == hash bound to the session at creation.
  if (buf.byteLength > MAX_DOCUMENT_BYTES || buf.byteLength !== doc.sizeBytes || digest !== doc.sha256 || res.headers.get("x-prorez-sha256") !== doc.sha256) {
    return { fieldId, document: kind, status: "integrity_failed", detail: "The downloaded file did not match the approved file; nothing was attached", sha256: digest };
  }
  const bytes = new Uint8Array(buf);
  const transferId = randomId();
  let count = 0;
  for (let off = 0; off < bytes.length; off += CHUNK_BYTES) {
    const part = bytes.subarray(off, Math.min(bytes.length, off + CHUNK_BYTES));
    let bin = ""; for (let i = 0; i < part.length; i++) bin += String.fromCharCode(part[i]);
    const r = await toContent(tab.id!, { type: "chunk", nonce: s.nonce, transferId, index: count++, data: btoa(bin) });
    if (!r.ok) return { fieldId, document: kind, status: "integrity_failed", detail: r.error };
  }
  const r = await toContent(tab.id!, { type: "attach", nonce: s.nonce, transferId, count, sha256: doc.sha256, size: doc.sizeBytes, fieldId, name: doc.filename, mime: doc.mimeType, document: kind, replace });
  if (!r.ok || !("attach" in r)) throw new ApiError("attach_failed", r.ok ? "Attach failed" : r.error, 0);
  s.blockedSubmits += r.blockedSubmits;
  await api(`/api/extension/sessions/${s.session!.sessionId}/report`, { url: tab.url, seq: await nextSeq(s), attachments: [r.attach], blockedSubmits: r.blockedSubmits });
  return r.attach;
}

async function handle(req: PanelRequest): Promise<void> {
  const s = await load();
  s.error = null;
  await refreshTab(s);
  try {
    switch (req.type) {
      case "state": break;
      case "pair": {
        const r = await api<{ token: string }>("/api/extension/pair", { code: req.code, label: "Chromium extension" }, { auth: false });
        await setToken(r.token);
        s.paired = true; s.notice = "Paired with ProRez.";
        break;
      }
      case "unpair": {
        await clearToken();
        Object.assign(s, { ...EMPTY, paired: false, tab: s.tab, notice: "Unpaired. Revoke the device in ProRez too if you no longer use it." });
        break;
      }
      case "match": {
        if (!s.tab?.url) throw new ApiError("unsupported", "Open a Greenhouse, Lever or Ashby application page.", 0);
        const r = await api<{ supported: boolean; packages: Stored["packages"] }>("/api/extension/match", { url: s.tab.url });
        s.packages = r.supported ? r.packages : [];
        if (!r.supported) s.notice = "This page is not a supported application page (Wave 1: Greenhouse, Lever, Ashby).";
        break;
      }
      case "start": {
        if (!s.tab?.url || s.tab.id == null) throw new ApiError("unsupported", "No application tab.", 0);
        const r = await api<{ session: SessionInfo }>("/api/extension/sessions", { packageId: req.packageId, url: s.tab.url, tabId: s.tab.id, frameId: 0 });
        Object.assign(s, { session: r.session, boundTabId: s.tab.id, sessionStatus: "active", sessionMessage: null, seq: 0, fields: [], structure: null, plan: null, results: {}, attachments: {}, contamination: [], blockedSubmits: 0 });
        await scan(s);
        break;
      }
      case "scan": await scan(s); break;
      case "fill": await fill(s, req.fieldIds, req.replace); break;
      case "attach": { const a = await attach(s, req.fieldId, req.document, req.replace); s.attachments[req.fieldId] = a; break; }
      case "save_answer": {
        const tab = await boundTab(s);
        const d = s.fields.find((f: FieldDescriptor) => f.id === req.fieldId);
        if (!d) throw new ApiError("not_found", "Rescan first.", 0);
        await api(`/api/extension/sessions/${s.session!.sessionId}/answers`, { url: tab.url, seq: await nextSeq(s), question: d.label, answer: req.answer, scope: req.scope, options: d.options.map((o) => o.label) });
        s.notice = "Saved to your Answer Bank. Rescan to use it.";
        break;
      }
      case "m21_poll_now": {
        await m21PollAndExecute();
        break;
      }
      case "stop": {
        if (s.boundTabId != null) await toContent(s.boundTabId, { type: "teardown" }).catch(() => undefined);
        if (s.session) await api(`/api/extension/sessions/${s.session.sessionId}/close`, { seq: await nextSeq(s), reason: "stopped by owner" }).catch(() => undefined);
        Object.assign(s, { ...EMPTY, paired: s.paired, tab: s.tab, notice: "Assistance stopped. Nothing was submitted." });
        break;
      }
    }
  } catch (e) {
    const err = e as ApiError;
    s.error = err.message ?? String(e);
    if (["session_ended", "session_expired", "approval_changed", "package_gone", "url_mismatch", "job_mismatch"].includes(err.code)) {
      s.sessionStatus = err.code === "url_mismatch" ? "suspended" : "ended";
      s.sessionMessage = err.message;
    }
    if (err.code === "unauthenticated" || err.code === "device_expired") { await clearToken(); s.paired = false; }
  }
  await save(s, req.type !== "state");
}

chrome.runtime.onMessage.addListener((msg: PanelRequest, sender, reply) => {
  // Only this extension's own panel page. Content scripts report the web page's URL as sender.url, so the exact
  // extension URL check excludes them (the panel may also be opened as a tab/window, which sets sender.tab).
  if (sender.id !== chrome.runtime.id || sender.url?.split(/[?#]/)[0] !== chrome.runtime.getURL("panel.html")) return false;
  if (!msg || typeof msg !== "object" || typeof (msg as { type?: unknown }).type !== "string" || (msg as { type: string }).type === "state_changed") return false;
  void serial(() => handle(msg)).then(async () => reply(await load()), async () => reply(await load()));
  return true;
});

// ---------------------------------------------------------------------------------------------------------------
// M21 Non-Disruptive Background Execution Dispatcher (chrome.alarms, adaptive 1m -> 5m idle backoff)
// ---------------------------------------------------------------------------------------------------------------

const M21_ALARM = "prorez-m21-poll";
const M21_ACTIVE_PERIOD_MIN = 1;
const M21_IDLE_PERIOD_MIN = 5;
let m21Polling = false;

interface M21PendingJob {
  packageId: string;
  provider: "greenhouse" | "ashby" | "lever";
  postingUrl: string;
  authorizationId: string;
  nonce: string;
}

interface M21ClaimedExecution {
  attemptId: string;
  packageId: string;
  provider: "greenhouse" | "ashby" | "lever";
  postingUrl: string;
  authorizationId: string;
  snapshot: { destinationOrigin: string | null; documents: { resumeFileSha256: string | null; coverLetterFileSha256: string | null } };
}

function scheduleM21Alarm(periodInMinutes: number) {
  chrome.alarms?.create(M21_ALARM, { delayInMinutes: periodInMinutes, periodInMinutes });
}

async function waitForTabComplete(tabId: number, timeoutMs = 20_000): Promise<chrome.tabs.Tab | null> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const tab = await chrome.tabs.get(tabId).catch(() => null);
    if (!tab) return null;
    if (tab.status === "complete") return tab;
    await new Promise((r) => setTimeout(r, 250));
  }
  return chrome.tabs.get(tabId).catch(() => null);
}

async function m21PollAndExecute(): Promise<void> {
  if (m21Polling) return;
  if (!(await getToken())) return;
  m21Polling = true;
  let foundWork = false;
  try {
    const pending = await apiGet<{ ok: true; enabled: boolean; jobs: M21PendingJob[] }>("/api/extension/m21/pending");
    if (!pending.enabled || !pending.jobs.length) return;
    foundWork = true;
    const job = pending.jobs[0];
    if (job.provider !== "greenhouse" && job.provider !== "ashby") return;

    const claimed = await api<{ ok: true; execution: M21ClaimedExecution }>("/api/extension/m21/claim", {
      packageId: job.packageId,
      authorizationId: job.authorizationId,
      nonce: job.nonce,
    });
    const exec = claimed.execution;
    let createdTabId: number | null = null;
    let submitDispatched = false;

    const reportComplete = async (
      outcome: "submitted" | "not_submitted" | "outcome_unknown" | "human_intervention_required",
      reason: string,
      receiptRef?: string | null,
    ) => {
      await api("/api/extension/m21/complete", {
        packageId: exec.packageId,
        attemptId: exec.attemptId,
        authorizationId: exec.authorizationId,
        provider: exec.provider,
        outcome,
        reason,
        receiptRef: receiptRef ?? null,
      }).catch(() => undefined);
    };

    try {
      // Non-disruptive tab selection: reuse matching tab or open in background (active: false), never stealing focus.
      const existingTabs = await chrome.tabs.query({ url: `${exec.postingUrl.split("?")[0]}*` }).catch(() => []);
      let tab = existingTabs[0] ?? null;
      if (!tab) {
        tab = await chrome.tabs.create({ url: exec.postingUrl, active: false });
        createdTabId = tab.id ?? null;
      }
      if (tab.id == null) {
        await reportComplete("not_submitted", "Could not create background tab for employer portal.");
        return;
      }
      const loaded = await waitForTabComplete(tab.id);
      if (!loaded?.url) {
        await reportComplete("not_submitted", "Background employer portal tab did not finish loading.");
        return;
      }

      // Bind a standard M20 session on this background tab to fill & attach exact approved artifacts.
      const sessionRes = await api<{ session: SessionInfo }>("/api/extension/sessions", {
        packageId: exec.packageId,
        url: loaded.url,
        tabId: tab.id,
        frameId: 0,
      });
      const bgState: Stored = {
        ...EMPTY,
        paired: true,
        session: sessionRes.session,
        boundTabId: tab.id,
        sessionStatus: "active",
      };
      await scan(bgState);
      if (bgState.structure?.access && bgState.structure.access.state !== "form_ready") {
        await reportComplete(
          "human_intervention_required",
          `Employer portal requires owner intervention (${bgState.structure.access.state.replace(/_/g, " ")}).`,
        );
        // Keep tab open when owner intervention is genuinely needed.
        createdTabId = null;
        return;
      }

      const fillableIds = (bgState.plan?.items ?? []).filter((i) => i.kind === "fill").map((i) => i.fieldId);
      if (fillableIds.length) await fill(bgState, fillableIds, []);

      const docItems = (bgState.plan?.items ?? []).filter((i) => i.kind === "document" && i.value?.kind === "document");
      for (const d of docItems) {
        const docKind = d.value!.kind === "document" ? d.value!.document : "resume";
        const att = await attach(bgState, d.fieldId, docKind, false);
        if (att.status === "integrity_failed" || att.status === "rejected" || att.status === "manual_required") {
          await reportComplete("not_submitted", `Attachment failed before submit (${docKind}: ${att.detail ?? att.status}).`);
          return;
        }
      }

      // Re-validate session right before submitting (catches mid-execution revocation or drift).
      await api(`/api/extension/sessions/${bgState.session!.sessionId}/status`, { url: loaded.url });

      submitDispatched = true;
      const expectedOrigin = exec.snapshot.destinationOrigin ?? new URL(exec.postingUrl).origin;
      const subReply = await toContent(tab.id, {
        type: "m21_submit",
        nonce: bgState.nonce,
        provider: exec.provider as "greenhouse" | "ashby",
        expectedOrigin,
      });
      if (!subReply.ok || !("m21Outcome" in subReply)) {
        await reportComplete(
          "outcome_unknown",
          `Submission reply lost after click (${subReply.ok ? "missing outcome" : subReply.error}); verify on employer portal.`,
        );
        return;
      }
      if (subReply.m21Outcome === "human_intervention_required") createdTabId = null;
      await reportComplete(subReply.m21Outcome, subReply.reason, subReply.receiptRef);
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      await reportComplete(
        submitDispatched ? "outcome_unknown" : "not_submitted",
        submitDispatched
          ? `Interrupted after submit click (${msg.slice(0, 180)}); manual verification required.`
          : `Failed before submit (${msg.slice(0, 180)}).`,
      );
    } finally {
      // Never close an unrelated or pre-existing user tab; only close a background tab we created.
      if (createdTabId != null) await chrome.tabs.remove(createdTabId).catch(() => undefined);
    }
  } catch {
    // Offline or unpaired: fail silently and back off to idle polling.
  } finally {
    m21Polling = false;
    scheduleM21Alarm(foundWork ? M21_ACTIVE_PERIOD_MIN : M21_IDLE_PERIOD_MIN);
  }
}

chrome.runtime.onInstalled.addListener(() => scheduleM21Alarm(M21_IDLE_PERIOD_MIN));
chrome.runtime.onStartup.addListener(() => scheduleM21Alarm(M21_IDLE_PERIOD_MIN));
chrome.alarms?.onAlarm.addListener((alarm) => {
  if (alarm.name === M21_ALARM) void serial(() => m21PollAndExecute());
});
