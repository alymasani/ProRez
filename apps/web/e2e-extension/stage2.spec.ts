/**
 * M20 Stage 2, OFFLINE (2026-12-14): the extension against a synthetic page that reproduces the live Stage 1
 * patterns (nested SMS consent, same-name attestation checkboxes, Yes/No buttons, CSS-only required markers), an
 * owner-driven second step, stop/restart and M20E pause/resume. Local fixture only: no employer site is contacted,
 * nothing is uploaded or submitted. Synthetic identity and documents.
 */
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { chromium, expect, test, type BrowserContext, type Page, type Worker } from "@playwright/test";
const BACKEND = process.env.E2E_EXTENSION_BACKEND!;
const TSX = path.resolve("node_modules/tsx/dist/cli.mjs");
interface Seeded { packageId: string; resumeId: string; url: string }
interface Inspect { sessions: string[]; submissionStatus: string; events: string[]; packageStatus: string; approvedResumeId: string; assist: { state: string; history: string[] } | null }
const step = <T>(...args: string[]): T => JSON.parse(execFileSync(process.execPath, [TSX, "e2e-extension/db-step.ts", ...args], { encoding: "utf8", env: process.env }).trim().split("\n").at(-1)!) as T;

const FORM = `<!doctype html><html><head><title>Software Engineering Intern - Acme Robotics</title>
<style>._required_x::after{content:"*"} .opt input{opacity:0;position:absolute} label{display:block}</style></head><body>
<h1>Software Engineering Intern</h1><div id="state">{}</div>
<form id="application-form" onsubmit="event.preventDefault(); window.__submits = (window.__submits||0) + 1; report();">
 <div id="step1">
  <div class="field"><label for="first_name">First Name*</label><input id="first_name" name="first_name" required></div>
  <div class="field"><label for="last_name">Last Name*</label><input id="last_name" name="last_name" required></div>
  <div class="field"><label class="_required_x" for="phone">Phone</label><input id="phone" name="phone" type="tel">
   <div class="consent"><div>Check Yes or No to indicate your agreement to receive text messages about your application.</div>
    <div><label class="opt"><input type="radio" name="sms" value="yes">Yes</label><label class="opt"><input type="radio" name="sms" value="no">No</label></div></div></div>
  <fieldset class="field"><label class="_required_x">I certify the information provided in this application is true.</label><div class="opt"><label><input type="checkbox" name="Yes">Yes</label></div></fieldset>
  <fieldset class="field"><label class="_required_x">I understand that false statements may lead to dismissal.</label><div class="opt"><label><input type="checkbox" name="Yes">Yes</label></div></fieldset>
  <div class="field"><label class="_required_x">Do you have a valid driver's licence?</label><div class="yesno"><button type="button" onclick="window.__lic=this.textContent">Yes</button><button type="button" onclick="window.__lic=this.textContent">No</button><input type="checkbox" name="lic" tabindex="-1" style="opacity:0;position:absolute"></div></div>
  <button type="button" id="next" onclick="document.getElementById('step1').hidden=true; document.getElementById('step2').hidden=false; report();">Next</button>
 </div>
 <div id="step2" hidden>
  <div class="field"><label for="school">School*</label><input id="school" name="school" required></div>
  <button type="submit">Submit application</button>
 </div>
</form>
<script>
function report(){ var q=function(s){return document.querySelector(s)}; document.getElementById('state').textContent = JSON.stringify({
  first: q('#first_name').value, last: q('#last_name').value, phone: q('#phone').value, school: q('#school').value,
  sms: (document.querySelector('input[name=sms]:checked')||{}).value||'', certify: document.querySelectorAll('input[name=Yes]')[0].checked, understand: document.querySelectorAll('input[name=Yes]')[1].checked,
  lic: window.__lic||'', licBox: q('input[name=lic]').checked, submits: window.__submits||0, step: q('#step2').hidden ? 1 : 2 }); }
document.addEventListener('input', report); document.addEventListener('change', report); report();
</script></body></html>`;

const work = mkdtempSync(path.join(tmpdir(), "prorez-m20-stage2-"));
let context: BrowserContext;
let sw: Worker;
let seed: Seeded;
const employerWrites: string[] = [];
test.describe.configure({ mode: "serial" });

test.beforeAll(async () => {
  const extDir = path.join(work, "ext");
  execFileSync(process.execPath, [TSX, "scripts/m20/build-extension.mts", "--backend", BACKEND, "--out", extDir], { stdio: "pipe" });
  seed = step<Seeded>("seed", "", "4200777", "noletter");
  context = await chromium.launchPersistentContext(path.join(work, "profile"), { channel: "chromium", headless: true, args: [`--disable-extensions-except=${extDir}`, `--load-extension=${extDir}`] });
  await context.route("https://job-boards.greenhouse.io/**", (route) => {
    if (route.request().method() !== "GET") { employerWrites.push(`${route.request().method()} ${route.request().url()}`); return route.abort(); }
    return route.fulfill({ status: 200, contentType: "text/html", body: FORM });
  });
  sw = context.serviceWorkers()[0] ?? (await context.waitForEvent("serviceworker"));
});
test.afterAll(async () => { await context?.close(); rmSync(work, { recursive: true, force: true }); });

const state = async (page: Page) => JSON.parse((await page.textContent("#state")) ?? "{}");
const swState = <T>() => sw.evaluate(async () => (await chrome.storage.session.get("state")).state) as Promise<T>;
async function openPanel(): Promise<Page> {
  const pending = context.waitForEvent("page", (p) => p.url().endsWith("/panel.html"));
  await sw.evaluate(() => chrome.windows.create({ url: chrome.runtime.getURL("panel.html"), type: "popup", width: 420, height: 900 }));
  const panel = await pending;
  await panel.waitForLoadState();
  return panel;
}
async function startAssist(panel: Page, app: Page) {
  await app.bringToFront();
  await panel.getByRole("button", { name: "Find the approved package for this job" }).click();
  await panel.getByRole("button", { name: "Start assistance" }).click();
  await expect(panel.getByRole("heading", { name: /Ready to fill/ })).toBeVisible({ timeout: 30_000 });
}

test("Stage 2 offline: live patterns are never filled, the owner drives the second step, pause/resume keeps the approved documents, nothing is submitted", async () => {
  const settings = await context.newPage();
  await settings.goto(`${BACKEND}/settings/extension`);
  await settings.getByRole("button", { name: "Create pairing code" }).click();
  const code = (await settings.getByTestId("pairing-code").textContent())!.trim();
  await settings.close();

  const app = await context.newPage();
  await app.goto(`${seed.url}#app`);
  await app.waitForSelector("#first_name");
  const panel = await openPanel();
  await panel.getByLabel("Pairing code").fill(code);
  await panel.getByRole("button", { name: "Pair" }).click();
  await expect(panel.getByText("Paired with ProRez.")).toBeVisible();
  await startAssist(panel, app);

  // Step 1 plan: facts fill; consent, attestations and the Yes/No buttons never do.
  type Plan = { plan: { items: { fieldId: string; kind: string }[] }; fields: { id: string; label: string; control: string; required: boolean }[]; structure: { multiStep: { likely: boolean }; access?: { state: string } } };
  const p1 = await swState<Plan>();
  const kind = (re: RegExp) => p1.plan.items.find((i) => re.test(p1.fields.find((f) => f.id === i.fieldId)!.label))?.kind;
  expect({ first: kind(/^First Name/), last: kind(/^Last Name/), phone: kind(/^Phone/), sms: kind(/text messages/), certify: kind(/I certify/), understand: kind(/false statements/), lic: kind(/driver's licence/) })
    .toEqual({ first: "fill", last: "fill", phone: "fill", sms: "sensitive", certify: "sensitive", understand: "sensitive", lic: "manual" });
  expect(p1.fields.find((f) => /I certify/.test(f.label))!.required).toBe(true);
  expect(p1.structure.multiStep.likely).toBe(true);
  expect(p1.structure.access?.state).toBe("form_ready");
  await expect(panel.getByText(/continue on further steps/)).toBeVisible();

  await panel.getByRole("button", { name: "Fill selected fields" }).click();
  await expect.poll(async () => (await state(app)).first, { timeout: 30_000 }).toBe("Sam");
  const s1 = await state(app);
  expect(s1).toMatchObject({ first: "Sam", last: "Rivera", sms: "", certify: false, understand: false, lic: "", licBox: false, submits: 0, step: 1 });

  // The owner (not ProRez) presses Next; a rescan finds step 2. ProRez never advances steps itself.
  await app.click("#next");
  await panel.getByRole("button", { name: "Rescan" }).click();
  await expect.poll(async () => (await swState<Plan>()).fields.some((f) => /^School/.test(f.label)), { timeout: 30_000 }).toBe(true);
  await panel.getByRole("button", { name: "Fill selected fields" }).click();
  await expect.poll(async () => (await state(app)).school, { timeout: 30_000 }).toBe("Example University");
  expect((await state(app)).submits).toBe(0);

  // Stop, then restart: a new session, the same approved documents.
  await panel.getByRole("button", { name: "Stop assistance" }).click();
  await expect(panel.getByText("Assistance stopped. Nothing was submitted.")).toBeVisible();
  await startAssist(panel, app);

  // M20E: leaving the posting (e.g. to sign in) pauses; returning and starting again resumes.
  await app.goto("https://job-boards.greenhouse.io/acmerobotics/jobs/4299998");
  await expect.poll(async () => (await swState<{ sessionStatus: string }>()).sessionStatus, { timeout: 15_000 }).toBe("suspended");
  await expect.poll(() => step<Inspect>("inspect", seed.packageId).assist?.state, { timeout: 15_000 }).toBe("paused");
  await app.goto(`${seed.url}#app`);
  await panel.reload();
  await panel.getByRole("button", { name: "Stop assistance" }).click().catch(() => undefined);
  await startAssist(panel, app);
  const end = step<Inspect>("inspect", seed.packageId);
  expect(end.assist?.history.at(-1)).toBe("form_ready/resumed");
  expect(end.assist?.history).toEqual(expect.arrayContaining(["paused/paused"]));
  expect(end).toMatchObject({ packageStatus: "approved", approvedResumeId: seed.resumeId, submissionStatus: "not_submitted" });
  expect(end.events).not.toContain("submission_recorded");
  expect((await state(app)).submits).toBe(0);
  expect(employerWrites).toEqual([]);
});
