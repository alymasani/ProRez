/**
 * M20 offline vertical slice, end to end:
 *   approved M19 package (seeded in the disposable e2e DB) → owner creates a pairing code in ProRez → the side panel
 *   pairs → finds the package for the exact posting → authorized session → scan of a synthetic employer form →
 *   deterministic plan (profile facts + confirmed Answer Bank) → owner-triggered fill with read-back → exact approved
 *   PDF attached (SHA-256 verified) → Answer Bank learning → service-worker restart → approval withdrawal and navigation
 *   both stop assistance → nothing is ever submitted.
 * Employer pages are local fixtures routed by Playwright (no employer site is contacted). Synthetic data only.
 */
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { build } from "esbuild";
import { chromium, expect, test, type BrowserContext, type Page, type Worker } from "@playwright/test";
const BACKEND = process.env.E2E_EXTENSION_BACKEND!;

const TSX = path.resolve("node_modules/tsx/dist/cli.mjs");
interface Seeded { packageId: string; applicationId: string; url: string; resumeSize: number; resumeSha: string }
interface Inspect { sessions: string[]; submissionStatus: string; events: string[]; answers: { questionNormalized: string; scope: string; status: string }[] }
function step<T>(...args: string[]): T {
  const out = execFileSync(process.execPath, [TSX, "e2e-extension/db-step.ts", ...args], { encoding: "utf8", env: process.env });
  return JSON.parse(out.trim().split("\n").at(-1)!) as T;
}
const work = mkdtempSync(path.join(tmpdir(), "prorez-m20-ext-"));
const extDir = path.join(work, "ext");
let context: BrowserContext;
let sw: Worker;
let seed: Seeded;
let fixtureHtml = "";
const employerWrites: string[] = [];

test.describe.configure({ mode: "serial" });

test.beforeAll(async () => {
  execFileSync(process.execPath, [path.resolve("node_modules/tsx/dist/cli.mjs"), "scripts/m20/build-extension.mts", "--backend", BACKEND, "--out", extDir], { stdio: "pipe" });
  const bundle = await build({ entryPoints: [path.resolve("e2e-extension/fixtures/greenhouse-like.tsx")], bundle: true, write: false, format: "iife", minify: true, define: { "process.env.NODE_ENV": '"production"' }, jsx: "automatic" });
  fixtureHtml = `<!doctype html><html><head><title>Software Engineering Intern - Acme Robotics</title></head><body><div id="root"></div><script>${bundle.outputFiles[0].text}</script></body></html>`;
  seed = step<Seeded>("seed");
  context = await chromium.launchPersistentContext(path.join(work, "profile"), { channel: "chromium", headless: true, args: [`--disable-extensions-except=${extDir}`, `--load-extension=${extDir}`] });
  await context.route("https://job-boards.greenhouse.io/**", (route) => {
    if (route.request().method() !== "GET") { employerWrites.push(`${route.request().method()} ${route.request().url()}`); return route.abort(); }
    return route.fulfill({ status: 200, contentType: "text/html", body: fixtureHtml });
  });
  sw = context.serviceWorkers()[0] ?? (await context.waitForEvent("serviceworker"));
});

test.afterAll(async () => {
  await context?.close();
  rmSync(work, { recursive: true, force: true });
});

const formState = async (page: Page) => JSON.parse((await page.textContent("#state")) ?? "{}");
async function openPanel(): Promise<Page> {
  const pending = context.waitForEvent("page", (p) => p.url().endsWith("/panel.html"));
  await sw.evaluate(() => chrome.windows.create({ url: chrome.runtime.getURL("panel.html"), type: "popup", width: 420, height: 900 }));
  const panel = await pending;
  panel.on("console", (m) => console.log(`[panel] ${m.type()}: ${m.text()}`));
  panel.on("pageerror", (e) => console.log(`[panel] error: ${e.message}`));
  await panel.waitForLoadState();
  return panel;
}

test("offline vertical slice: pair, plan, fill, attach, learn, revalidate, never submit", async () => {
  // 1. Owner creates a pairing code in ProRez (server action, local owner).
  const settings = await context.newPage();
  await settings.goto(`${BACKEND}/settings/extension`);
  await settings.getByRole("button", { name: "Create pairing code" }).click();
  const code = (await settings.getByTestId("pairing-code").textContent())!.trim();
  expect(code).toMatch(/^[A-Z2-9]{5}-[A-Z2-9]{5}$/);
  await settings.close();

  // 2. The employer page (synthetic fixture on the exact posting URL).
  const app = await context.newPage();
  await app.goto(`${seed.url}#app`);
  await app.waitForSelector("#first_name");

  // 3. Side panel: pair, find the package, start.
  const panel = await openPanel();
  await panel.getByLabel("Pairing code").fill(code);
  await panel.getByRole("button", { name: "Pair" }).click();
  await expect(panel.getByText("Paired with ProRez.")).toBeVisible();
  await app.bringToFront();
  await panel.getByRole("button", { name: "Find the approved package for this job" }).click();
  await expect(panel.getByText("Acme Robotics — Software Engineering Intern")).toBeVisible();
  await panel.getByRole("button", { name: "Start assistance" }).click();
  await expect(panel.getByRole("heading", { name: /Ready to fill/ })).toBeVisible({ timeout: 30_000 });

  // The plan: facts and confirmed answers fill; sensitive, ambiguous and other people's fields never do.
  const plan = await sw.evaluate(async () => ((await chrome.storage.session.get("state")).state as { plan: { items: { fieldId: string; kind: string; display: string | null }[] }; fields: { id: string; label: string }[] }));
  const kindOf = (label: string) => plan.plan.items.find((i) => plan.fields.find((f) => f.id === i.fieldId)?.label.startsWith(label))?.kind;
  expect(plan.fields.map((f) => f.label)).not.toEqual(expect.arrayContaining([expect.stringMatching(/password/i)]));
  expect(plan.fields.some((f) => /recaptcha|hp/i.test(f.label))).toBe(false);
  expect({
    first: kindOf("First Name"), last: kindOf("Last Name"), email: kindOf("Email"), phone: kindOf("Phone"), ec: kindOf("Emergency contact phone"),
    city: kindOf("City"), country: kindOf("Country"), linkedin: kindOf("LinkedIn"), company: kindOf("Current company"), school: kindOf("School"),
    grad: kindOf("Graduation year"), eduStart: kindOf("Start date"), relocate: kindOf("Are you willing to relocate?"), why: kindOf("Why do you want"),
    sponsor: kindOf("Will you now or in the future"), gender: kindOf("Please select"), resume: kindOf("Resume/CV"), letter: kindOf("Cover Letter"), consent: kindOf("I certify"),
  }).toEqual({
    first: "fill", last: "fill", email: "existing", phone: "fill", ec: "abstain", city: "fill", country: "fill", linkedin: "fill", company: "abstain", school: "fill",
    grad: "fill", eduStart: "abstain", relocate: "fill", why: "abstain", sponsor: "sensitive", gender: "sensitive", resume: "document", letter: "document", consent: "sensitive",
  });
  await expect(panel.getByText(/Your confirmed answer for exactly this question: No/)).toBeVisible();

  // 4. Fill (owner click). Country is hostile: choosing it calls requestSubmit(); the guard cancels it.
  await panel.getByRole("button", { name: "Fill selected fields" }).click();
  await expect(panel.getByText(/tried to submit the form/)).toBeVisible({ timeout: 30_000 });
  const s1 = await formState(app);
  expect(s1.v).toMatchObject({ first_name: "Sam", last_name: "Rivera", email: "typed.by.owner@example.test", phone: "+1 403 555 0100", city: "Calgary", country: "Canada", school: "Example University", grad: "2027" });
  expect(s1.v.linkedin).toBe("https://linkedin.com/in/sam-rivera-example");
  expect(s1.v.ec ?? "").toBe("");
  expect(s1.v.company ?? "").toBe("");
  expect(s1.v.edu_start ?? "").toBe("");
  expect(s1.relocate).toBe("yes");
  expect({ sponsor: s1.sponsor, consent: s1.consent, gender: s1.v.gender ?? "" }).toEqual({ sponsor: "", consent: false, gender: "" });
  expect(s1.submits).toBe(0);
  // The page rewrote an untouched field when the phone changed: reported as contamination.
  expect(s1.preferred).toBe("Autocompleted by the page");
  await expect(panel.getByText(/changed without ProRez/)).toBeVisible();
  const results = await sw.evaluate(async () => ((await chrome.storage.session.get("state")).state as { results: Record<string, { status: string }> }).results);
  expect(Object.values(results).filter((r) => r.status === "filled_verified").length).toBe(9);
  expect(Object.values(results).some((r) => r.status === "readback_mismatch")).toBe(false);

  // 5. Attach the exact approved résumé PDF (owner click); bytes verified end to end.
  await panel.getByRole("button", { name: "Attach résumé PDF" }).click();
  await expect(panel.getByText(/File selected \(exact bytes verified\)/)).toBeVisible({ timeout: 30_000 });
  const attached = await app.evaluate(async () => { const f = (document.getElementById("resume") as HTMLInputElement).files![0]; const d = await crypto.subtle.digest("SHA-256", await f.arrayBuffer()); return { name: f.name, size: f.size, sha: [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, "0")).join("") }; });
  expect(attached).toEqual({ name: "Sam_Rivera_Resume_Acme_Robotics.pdf", size: seed.resumeSize, sha: seed.resumeSha });
  expect((await formState(app)).files.resume).toBe(`Sam_Rivera_Resume_Acme_Robotics.pdf:${seed.resumeSize}`);

  // 6. Learn: the owner answers the employer-specific question for this employer, then a rescan fills it.
  const whyRow = panel.locator(".field", { hasText: "Why do you want to work at Acme Robotics?" });
  await whyRow.getByLabel("Your answer").fill("I want to build reliable robotics software (synthetic answer).");
  await whyRow.getByLabel("Save for").selectOption("employer");
  await whyRow.getByRole("button", { name: "Save answer" }).click();
  await expect(panel.getByText("Saved to your Answer Bank. Rescan to use it.")).toBeVisible();

  // 7. Service worker suspended and restarted: state and pairing survive.
  const cdp = await context.newCDPSession(app);
  await cdp.send("ServiceWorker.enable");
  await cdp.send("ServiceWorker.stopAllWorkers");
  await panel.getByRole("button", { name: "Rescan" }).click();
  await expect(panel.locator(".field", { hasText: "Why do you want to work at Acme Robotics?" }).getByText("Answer Bank (employer")).toBeVisible({ timeout: 30_000 });
  sw = context.serviceWorkers().at(-1)!;

  // 8. Approval withdrawn in ProRez (e.g. the résumé was edited): the next action is refused and the session ends.
  step("withdraw", seed.packageId);
  await panel.getByRole("button", { name: "Fill selected fields" }).click();
  await expect(panel.getByText(/approval changed/i).first()).toBeVisible({ timeout: 30_000 });
  const after = step<Inspect>("inspect", seed.packageId);
  expect(after.sessions.at(-1)).toBe("invalidated");
  expect(after.answers).toEqual(expect.arrayContaining([expect.objectContaining({ scope: "employer", status: "confirmed" })]));

  // 9. Nothing was submitted anywhere.
  expect((await formState(app)).submits).toBe(0);
  expect(employerWrites).toEqual([]);
  expect(after.submissionStatus).toBe("not_submitted");
  const types = after.events;
  expect(types).toEqual(expect.arrayContaining(["autofill_session_started", "autofill_fields_filled", "autofill_document_attached"]));
  expect(types).not.toContain("submission_recorded");
});

test("navigation to another job on the same ATS host suspends assistance", async () => {
  step("restore", seed.packageId);
  const app = context.pages().find((p) => p.url().startsWith(seed.url)) ?? (await context.newPage());
  await app.goto(`${seed.url}#app`);
  await app.bringToFront();
  const panel = context.pages().find((p) => p.url().endsWith("/panel.html")) ?? (await openPanel());
  await panel.reload();
  await panel.getByRole("button", { name: "Stop assistance" }).click().catch(() => undefined);
  await panel.getByRole("button", { name: "Find the approved package for this job" }).click();
  await panel.getByRole("button", { name: "Start assistance" }).click();
  await expect(panel.getByRole("heading", { name: /Ready to fill/ })).toBeVisible({ timeout: 30_000 });
  await app.goto("https://job-boards.greenhouse.io/acmerobotics/jobs/4299999");
  await expect.poll(async () => (await sw.evaluate(async () => ((await chrome.storage.session.get("state")).state as { sessionStatus: string }).sessionStatus)), { timeout: 15_000 }).toBe("suspended");
  await panel.reload();
  await expect(panel.getByText(/navigated away from the approved job/)).toBeVisible();
  await panel.getByRole("button", { name: "Stop assistance" }).click();
  await expect(panel.getByText("Assistance stopped. Nothing was submitted.")).toBeVisible();
  const end = step<Inspect>("inspect", seed.packageId);
  expect(end.sessions.at(-1)).toBe("closed");
  expect(end.submissionStatus).toBe("not_submitted");
});
