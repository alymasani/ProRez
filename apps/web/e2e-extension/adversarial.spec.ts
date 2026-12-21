/**
 * M20 release-candidate adversarial tests (synthetic fixture, routed employer URL, disposable e2e DB, 0 model calls):
 * hostile page scripts, forged messages from the page, from the page's isolated world and from another extension;
 * the wrong tab; dynamic re-creation, conditional questions, repeated sections, changed options, owner values,
 * unsupported controls and embedded frames; document replacement; tampered chunks and malformed content messages;
 * HTTP-level forgery, replay, malformed and oversized requests; the submission guard's lifetime; device revocation.
 */
import path from "node:path";
import { expect, request, test, type BrowserContext, type Page, type Worker } from "@playwright/test";
import { BACKEND, EXTENSION_ID, buildAttackerExtension, buildExtension, fixtureHtml, formState, launch, openPanel, pairAndStart, proRezWorker, step, swState, workDir, type Seeded } from "./harness";

test.describe.configure({ mode: "serial" });
const work = workDir();
let context: BrowserContext, sw: Worker, app: Page, panel: Page, seed: Seeded, html = "";
const pageWrites: string[] = [];

test.beforeAll(async () => {
  buildExtension(path.join(work, "ext"));
  buildAttackerExtension(path.join(work, "attacker"));
  html = await fixtureHtml("adversarial-form.tsx", "Platform Intern - Acme Robotics");
  seed = step<Seeded>("seed", "-", "4200002", "noletter");
  context = await launch(work, [path.join(work, "ext"), path.join(work, "attacker")]);
  await context.route("https://job-boards.greenhouse.io/**", (route) => {
    if (route.request().method() !== "GET") { pageWrites.push(`${route.request().method()} ${route.request().url()}`); return route.abort(); }
    return route.fulfill({ status: 200, contentType: "text/html", body: html });
  });
  sw = await proRezWorker(context);
  app = await context.newPage();
  await app.goto(seed.url);
  await app.waitForSelector("#full_name");
  panel = await pairAndStart(context, sw, app);
});
test.afterAll(async () => { await context?.close(); });

const kinds = async () => {
  const s = await swState(sw);
  return Object.fromEntries(s.fields.map((f, i) => [`${i}:${f.label}`, s.plan!.items.find((x) => x.fieldId === f.id)!.kind]));
};

test("the plan abstains on ambiguity, keeps owner values, and leaves unsupported and sensitive controls to the owner", async () => {
  const k = Object.entries(await kinds()).map(([l, kind]) => `${l.replace(/^\d+:/, "")} → ${kind}`);
  expect(k).toEqual([
    "Your full name → fill", "Name of hiring company → abstain", "Phone → fill", "Phone extension → abstain", "Country code → abstain",
    "LinkedIn Profile → fill", "City → existing", "Country → abstain", "School → fill", "School → abstain", "Expected graduation date → manual",
    "Company → abstain", "Title → abstain", "Start date → abstain", "Which languages do you know? → manual", "Are you willing to relocate? → fill",
    "Are you legally entitled to work in Canada? → sensitive", "Subscribe to job alerts → sensitive", "Resume → document",
  ]);
  const s = await swState(sw);
  expect(s.plan!.items.find((i) => s.fields.find((f) => f.id === i.fieldId)?.label === "School" && i.kind === "abstain")!.reason).toMatch(/repeated section/);
  expect(s.notice).toMatch(/1 embedded frame/);
  expect(s.fields.some((f) => /Embedded question/.test(f.label))).toBe(false);
});

test("forged messages from the page, its isolated world and another extension change nothing", async () => {
  const before = await swState(sw);
  // 1. The page's own (main-world) script: no runtime messaging to ProRez, no access to its pages or API responses.
  const page = await app.evaluate(async ({ id, backend }) => {
    const out: Record<string, string> = {};
    const c = (globalThis as { chrome?: { runtime?: { sendMessage?: (...a: unknown[]) => Promise<unknown> } } }).chrome;
    try { await c!.runtime!.sendMessage!(id, { type: "stop" }); out.sendMessage = "delivered"; } catch (e) { out.sendMessage = `refused: ${String(e).slice(0, 60)}`; }
    try { await fetch(`chrome-extension://${id}/panel.html`); out.panel = "readable"; } catch { out.panel = "blocked"; }
    try { await fetch(`${backend}/api/extension/match`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ url: location.href }) }); out.api = "readable"; } catch { out.api = "blocked by CORS"; }
    for (const m of [{ type: "fill", fieldIds: ["f0"] }, { type: "attach", fieldId: "f18", document: "resume" }, { source: "prorez", type: "stop" }, { type: "scan", nonce: "x" }]) window.postMessage(m, "*");
    document.dispatchEvent(new CustomEvent("prorez-autofill", { detail: { type: "fill" } }));
    out.idb = String(((await indexedDB.databases?.()) ?? []).some((d) => d.name === "prorez-autofill"));
    return out;
  }, { id: EXTENSION_ID, backend: BACKEND });
  expect(page.sendMessage).toMatch(/^refused/);
  expect(page).toMatchObject({ panel: "blocked", api: "blocked by CORS", idb: "false" });
  // 2. A script in the page's isolated world (where a compromised content script would run).
  const isolated = await sw.evaluate(async (tabId) => {
    const [r] = await chrome.scripting.executeScript({ target: { tabId }, world: "ISOLATED", func: async () => {
      try { const x = await chrome.runtime.sendMessage({ type: "stop" }); return `answered: ${JSON.stringify(x)}`; } catch (e) { return `refused: ${String(e).slice(0, 60)}`; }
    } });
    return r.result as string;
  }, before.boundTabId!);
  expect(isolated).toMatch(/^refused|answered: undefined/);
  // 3. Another installed extension.
  const attacker = context.serviceWorkers().find((w) => !w.url().includes(EXTENSION_ID))!;
  const ext = await attacker.evaluate(async (id) => { try { await chrome.runtime.sendMessage(id, { type: "stop" }); return "delivered"; } catch (e) { return `refused: ${String(e).slice(0, 60)}`; } }, EXTENSION_ID);
  expect(ext).toMatch(/^refused/);
  await app.waitForTimeout(500);
  const after = await swState(sw);
  expect({ status: after.sessionStatus, seq: after.seq, results: after.results }).toEqual({ status: "active", seq: before.seq, results: {} });
  expect((await formState(app)).v).toEqual({ city: "Edmonton" });
});

test("fills only the bound tab; dynamic re-creation is reported, conditional questions need a rescan, owner values stay", async () => {
  // A second tab on the same posting is in front: ProRez still acts only on the tab bound to the session.
  const decoy = await context.newPage();
  await decoy.goto(seed.url);
  await decoy.waitForSelector("#full_name");
  await decoy.bringToFront();
  await panel.getByRole("button", { name: "Fill selected fields" }).click();
  await expect(panel.getByText(/The form changed/)).toBeVisible({ timeout: 30_000 });
  expect((await formState(decoy)).v).toEqual({ city: "Edmonton" });
  await decoy.close();
  const f = await formState(app);
  expect(f.v).toMatchObject({ full_name: "Sam Rivera", phone: "+1 403 555 0100", school0: "Example University", city: "Edmonton" });
  expect(f.v.linkedin ?? "").toBe(""); // its input was re-created by the page mid-fill: not filled, reported
  for (const k of ["hiring_company", "phone_ext", "cc", "country", "school1", "grad_date", "emp_company", "emp_title", "emp_start"]) expect(f.v[k] ?? "", k).toBe("");
  expect({ relocate: f.relocate, entitled: f.entitled, alerts: f.alerts, langs: f.langs, submits: f.submits }).toEqual({ relocate: "yes", entitled: "", alerts: false, langs: [], submits: 0 });
  const s = await swState(sw);
  const statusOf = (label: string) => s.results[s.fields.find((x) => x.label === label)!.id]?.status;
  expect(statusOf("LinkedIn Profile")).toMatch(/not_found|readback_mismatch/);
  expect(statusOf("Your full name")).toBe("filled_verified");
  // Rescan: the conditional question appears (left for the owner) and LinkedIn can now be filled.
  await panel.getByRole("button", { name: "Rescan" }).click();
  await expect.poll(async () => (await kinds())[Object.keys(await kinds()).find((l) => l.endsWith("Which cities would you consider?"))!]).toBe("abstain");
  await panel.getByRole("button", { name: "Fill selected fields" }).click();
  await expect.poll(async () => (await formState(app)).v.linkedin, { timeout: 30_000 }).toBe("https://linkedin.com/in/sam-rivera-example");
  expect((await formState(app)).v.cities ?? "").toBe("");
});

test("documents: an owner-chosen file is not replaced without confirmation; tampered chunks are refused", async () => {
  await panel.getByRole("button", { name: "Attach résumé PDF" }).click();
  await expect.poll(async () => Object.values((await swState(sw)).attachments)[0]?.status, { timeout: 30_000 }).toBe("skipped_existing");
  expect((await formState(app)).files.resume).toBe("owner_chosen_resume.pdf:16");
  // Tampered transfer, sent with the session's own nonce by the service worker itself: the page side re-hashes and refuses.
  const tampered = await sw.evaluate(async () => {
    const st = (await chrome.storage.session.get("state")).state as { nonce: string; boundTabId: number; session: { documents: { kind: string; sha256: string; sizeBytes: number }[] }; fields: { id: string; label: string }[] };
    const doc = st.session.documents.find((d) => d.kind === "resume")!;
    const fieldId = st.fields.find((f) => f.label === "Resume")!.id;
    const send = (m: unknown) => chrome.tabs.sendMessage(st.boundTabId, m, { frameId: 0 });
    const bad = btoa("%PDF-1.4 not the approved bytes".padEnd(doc.sizeBytes, " "));
    await send({ type: "chunk", nonce: st.nonce, transferId: "t1", index: 0, data: bad });
    const attach = await send({ type: "attach", nonce: st.nonce, transferId: "t1", count: 1, sha256: doc.sha256, size: doc.sizeBytes, fieldId, name: "x.pdf", mime: "application/pdf", document: "resume", replace: true });
    const malformed = await Promise.all([
      send({ type: "chunk", nonce: st.nonce, transferId: "t2", index: 0, data: "A".repeat(400_000) }),
      send({ type: "fill", nonce: "forged", items: [] }),
      send({ type: "attach", nonce: st.nonce, transferId: "missing", count: 3, sha256: doc.sha256, size: doc.sizeBytes, fieldId, name: "x.pdf", mime: "application/pdf", document: "resume", replace: true }),
      send({ type: "does-not-exist" }),
    ]);
    return { attach, malformed };
  });
  expect(tampered.attach).toMatchObject({ ok: true, attach: { status: "integrity_failed" } });
  expect(tampered.malformed.map((r: { ok: boolean; error?: string; attach?: { status: string } }) => r.ok ? r.attach?.status : r.error)).toEqual(["transfer too large", "The form was re-scanned; review the new plan", "integrity_failed", "unknown request"]);
  expect((await formState(app)).files.resume).toBe("owner_chosen_resume.pdf:16");
  // With explicit confirmation the exact approved file replaces it.
  await panel.getByLabel("Replace the file already selected").check();
  await panel.getByRole("button", { name: "Attach résumé PDF" }).click();
  await expect.poll(async () => (await formState(app)).files.resume, { timeout: 30_000 }).toBe(`Sam_Rivera_Resume_Acme_Robotics.pdf:${seed.resumeSize}`);
  // Wait for the service worker to finish the operation (report sent, state saved) before the next test.
  await expect.poll(async () => Object.values((await swState(sw)).attachments)[0]?.status, { timeout: 30_000 }).toBe("selected");
});

test("the extension API refuses forged, stolen-token-from-the-wrong-origin, malformed, oversized and replayed requests", async () => {
  const st = await swState(sw);
  const token = await sw.evaluate(() => new Promise<string>((resolve, reject) => {
    const r = indexedDB.open("prorez-autofill", 1);
    r.onsuccess = () => { const g = r.result.transaction("kv").objectStore("kv").get("deviceToken"); g.onsuccess = () => resolve(g.result as string); g.onerror = () => reject(g.error); };
    r.onerror = () => reject(r.error);
  }));
  const api = await request.newContext({ baseURL: BACKEND });
  const sid = st.session!.sessionId;
  const EXT = `chrome-extension://${EXTENSION_ID}`;
  const post = (p: string, opts: { origin?: string; token?: string | null; body?: string; type?: string; headers?: Record<string, string> }) =>
    api.post(p, { headers: { ...(opts.origin ? { origin: opts.origin } : {}), ...(opts.token ? { authorization: `Bearer ${opts.token}` } : {}), "content-type": opts.type ?? "application/json", ...opts.headers }, data: opts.body ?? JSON.stringify({ url: seed.url }) });
  const cases: [string, Promise<{ status(): number }>, number][] = [
    ["no origin, no token", post("/api/extension/match", {}), 403],
    ["employer page origin with a stolen token", post("/api/extension/match", { origin: "https://job-boards.greenhouse.io", token }), 403],
    ["other extension origin with a stolen token", post("/api/extension/match", { origin: "chrome-extension://aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", token }), 403],
    ["extension origin, no token", post("/api/extension/match", { origin: EXT }), 401],
    ["extension origin, wrong token", post("/api/extension/match", { origin: EXT, token: "A".repeat(43) }), 401],
    ["text/plain body", post("/api/extension/match", { origin: EXT, token, type: "text/plain" }), 415],
    ["invalid JSON", post("/api/extension/match", { origin: EXT, token, body: "{" }), 400],
    ["unexpected keys", post("/api/extension/match", { origin: EXT, token, body: JSON.stringify({ url: seed.url, userId: "someone-else" }) }), 400],
    ["oversized body", post("/api/extension/match", { origin: EXT, token, body: JSON.stringify({ url: seed.url, pad: "x".repeat(600_000) }) }), 413],
    ["too many fields", post(`/api/extension/sessions/${sid}/resolve`, { origin: EXT, token, body: JSON.stringify({ url: seed.url, seq: st.seq + 1, fields: Array.from({ length: 301 }, (_, i) => ({ id: `f${i}` })) }) }), 400],
    ["unknown session", post("/api/extension/sessions/00000000-0000-4000-8000-000000000000/status", { origin: EXT, token }), 404],
    ["replayed sequence number", post(`/api/extension/sessions/${sid}/document`, { origin: EXT, token, body: JSON.stringify({ url: seed.url, seq: st.seq, kind: "resume", format: "pdf" }) }), 409],
    ["document for another posting URL", post(`/api/extension/sessions/${sid}/document`, { origin: EXT, token, body: JSON.stringify({ url: "https://job-boards.greenhouse.io/acmerobotics/jobs/4299999", seq: st.seq + 50, kind: "resume", format: "pdf" }) }), 409],
    ["a document kind the package does not have", post(`/api/extension/sessions/${sid}/document`, { origin: EXT, token, body: JSON.stringify({ url: seed.url, seq: st.seq + 60, kind: "cover_letter", format: "pdf" }) }), 404],
  ];
  const got: Record<string, number> = {};
  for (const [name, p] of cases) got[name] = (await p).status();
  expect(got).toEqual(Object.fromEntries(cases.map(([n, , s]) => [n, s])));
  const get = await api.get("/api/extension/match", { headers: { origin: EXT, authorization: `Bearer ${token}` } });
  expect(get.status()).toBe(405);
  // Another posting on the same ATS host does not match this package.
  const other = await post("/api/extension/match", { origin: EXT, token, body: JSON.stringify({ url: "https://job-boards.greenhouse.io/acmerobotics/jobs/4299999" }) });
  expect((await other.json()).packages).toEqual([]);
  await api.dispose();
  // A holder of the token AND the extension origin (only the extension itself in a browser) advanced the counter:
  // the extension's next request would be refused as a replay (fails closed). Resync and continue.
  await sw.evaluate(async (n) => { const r = await chrome.storage.session.get("state"); (r.state as { seq: number }).seq = n; await chrome.storage.session.set({ state: r.state }); }, st.seq + 100);
  await panel.getByRole("button", { name: "Rescan" }).click();
  // A scan sends two sequenced requests since M20E: /resolve, then /access (page state). Hence +102, not +101.
  await expect.poll(async () => { const x = await swState(sw); return { status: x.sessionStatus, error: x.error, seq: x.seq }; }).toEqual({ status: "active", error: null, seq: st.seq + 102 });
  // After the resync, replaying the extension's own last sequence number (or an older one) is still refused.
  const api2 = await request.newContext({ baseURL: BACKEND });
  const replay = (seq: number) => api2.post(`/api/extension/sessions/${sid}/document`, { headers: { origin: EXT, authorization: `Bearer ${token}`, "content-type": "application/json" }, data: JSON.stringify({ url: seed.url, seq, kind: "resume", format: "pdf" }) });
  expect((await replay(st.seq + 102)).status()).toBe(409);
  expect((await replay(st.seq + 101)).status()).toBe(409);
  await api2.dispose();
});

test("the submit guard exists only while ProRez acts: the owner's own submit works before, after and after stop", async () => {
  expect(pageWrites).toEqual([]);
  await app.bringToFront();
  await app.getByRole("button", { name: "Submit application" }).click();
  expect((await formState(app)).submits).toBe(1);
  await panel.getByRole("button", { name: "Stop assistance" }).click();
  await expect(panel.getByText("Assistance stopped. Nothing was submitted.")).toBeVisible();
  await app.getByRole("button", { name: "Submit application" }).click();
  expect((await formState(app)).submits).toBe(2);
  const end = step<{ sessions: string[]; submissionStatus: string; events: string[] }>("inspect", seed.packageId);
  expect(end.sessions.at(-1)).toBe("closed");
  expect(end.submissionStatus).toBe("not_submitted"); // a page submit is not a ProRez submission record
  expect(end.events).not.toContain("submission_recorded");
});

test("a device revoked in ProRez can no longer act; the panel asks to pair again", async () => {
  const settings = await context.newPage();
  await settings.goto(`${BACKEND}/settings/extension`);
  // Every paired device of this owner (the other spec paired one too).
  for (let n = await settings.getByRole("button", { name: "Revoke" }).count(); n > 0; n--) {
    await settings.getByRole("button", { name: "Revoke" }).first().click();
    await expect(settings.getByRole("button", { name: "Revoke" })).toHaveCount(n - 1);
  }
  await settings.close();
  await app.bringToFront();
  await panel.getByRole("button", { name: "Find the approved package for this job" }).click();
  await expect(panel.getByRole("heading", { name: "Pair with ProRez" })).toBeVisible({ timeout: 15_000 });
  const panel2 = await openPanel(context, sw);
  await expect(panel2.getByRole("heading", { name: "Pair with ProRez" })).toBeVisible();
});
