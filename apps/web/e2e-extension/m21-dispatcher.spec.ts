/**
 * Real Chromium E2E test of the M21 background extension dispatcher against a synthetic Greenhouse portal.
 * Runs ONLY when E2E_M21_AUTO_SUBMIT=on (keeps default M20 suite strictly no-submit).
 */
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { chromium, expect, test, type BrowserContext, type Worker } from "@playwright/test";

const BACKEND = process.env.E2E_EXTENSION_BACKEND!;
const TSX = path.resolve("node_modules/tsx/dist/cli.mjs");

interface Seeded { packageId: string; applicationId: string; url: string; resumeSize: number; resumeSha: string }
interface Inspect {
  packageStatus: string;
  submissionStatus: string;
  m21Execution: { outcome: string; receiptRef: string | null; provider: string } | null;
}

function step<T>(...args: string[]): T {
  const out = execFileSync(process.execPath, [TSX, "e2e-extension/db-step.ts", ...args], { encoding: "utf8", env: process.env });
  return JSON.parse(out.trim().split("\n").at(-1)!) as T;
}

const SYNTHETIC_GH_HTML = `<!doctype html>
<html>
<head><title>Backend Engineer - Acme Robotics</title></head>
<body>
  <form id="application_form">
    <label for="first_name">First Name *</label><input id="first_name" name="first_name" required />
    <label for="last_name">Last Name *</label><input id="last_name" name="last_name" required />
    <label for="email">Email *</label><input id="email" name="email" type="email" required />
    <label for="phone">Phone *</label><input id="phone" name="phone" type="tel" required />
    <label for="resume">Resume/CV *</label><input id="resume" name="resume" type="file" accept=".pdf" required />
    <button id="submit_app" type="submit">Submit application</button>
  </form>
  <div id="result"></div>
  <script>
    document.getElementById("application_form").addEventListener("submit", function (e) {
      e.preventDefault();
      var fn = document.getElementById("first_name").value.trim();
      var ln = document.getElementById("last_name").value.trim();
      var em = document.getElementById("email").value.trim();
      var file = document.getElementById("resume").files[0];
      if (!fn || !ln || !em || !file) {
        document.getElementById("result").innerHTML = '<div role="alert">Missing required fields or resume</div>';
        return;
      }
      document.getElementById("application_form").style.display = "none";
      document.getElementById("result").innerHTML =
        '<div id="application_confirmation"><h1>Thank you for applying!</h1><p>Confirmation #GH-SYNTH-42</p></div>';
    });
  </script>
</body>
</html>`;

test.describe("M21 Chromium Extension Background Dispatcher (synthetic Greenhouse)", () => {
  test.skip(process.env.E2E_M21_AUTO_SUBMIT !== "on", "Runs only when E2E_M21_AUTO_SUBMIT=on");

  const work = mkdtempSync(path.join(tmpdir(), "prorez-m21-ext-"));
  const extDir = path.join(work, "ext");
  let context: BrowserContext;
  let sw: Worker;
  let seed: Seeded;

  test.beforeAll(async () => {
    execFileSync(process.execPath, [TSX, "scripts/m20/build-extension.mts", "--backend", BACKEND, "--out", extDir], { stdio: "pipe" });
    seed = step<Seeded>("seed", "_", "4900001", "noletter");
    context = await chromium.launchPersistentContext(path.join(work, "profile"), {
      channel: "chromium",
      headless: true,
      args: [`--disable-extensions-except=${extDir}`, `--load-extension=${extDir}`],
    });
    await context.route("https://job-boards.greenhouse.io/**", (route) =>
      route.fulfill({ status: 200, contentType: "text/html", body: SYNTHETIC_GH_HTML }),
    );
    sw = context.serviceWorkers()[0] ?? (await context.waitForEvent("serviceworker"));
  });

  test.afterAll(async () => {
    await context?.close();
    rmSync(work, { recursive: true, force: true });
  });

  test("executes authorized Greenhouse application in a non-disruptive background tab and persists verified confirmation", async () => {
    // 1. Pair extension in Chromium
    const settings = await context.newPage();
    await settings.goto(`${BACKEND}/settings/extension`);
    await settings.getByRole("button", { name: "Create pairing code" }).click();
    const code = (await settings.getByTestId("pairing-code").textContent())!.trim();
    await settings.close();

    const panelPending = context.waitForEvent("page", (p) => p.url().endsWith("/panel.html"));
    await sw.evaluate(() => chrome.windows.create({ url: chrome.runtime.getURL("panel.html"), type: "popup", width: 420, height: 800 }));
    const panel = await panelPending;
    await panel.waitForLoadState();
    await panel.getByLabel("Pairing code").fill(code);
    await panel.getByRole("button", { name: "Pair" }).click();
    await expect(panel.getByText("Paired with ProRez.")).toBeVisible();

    // 2. Load the synthetic Greenhouse fixture in a Playwright-routed tab (100% offline, zero live network),
    //    then bring an unrelated user tab to the foreground to verify non-disruptive background execution.
    const synthEmployerTab = await context.newPage();
    await synthEmployerTab.goto(seed.url);
    await synthEmployerTab.waitForSelector("#first_name");

    const userTab = await context.newPage();
    await userTab.setContent("<h1>User gaming / working tab</h1>");
    await userTab.bringToFront();

    // 3. Grant explicit complete-application Telegram authorization in disposable E2E DB
    const auth = step<{ authorized: boolean }>("m21_authorize", seed.packageId, seed.resumeSha);
    expect(auth.authorized).toBe(true);

    // 4. Trigger background dispatcher poll via the real extension service worker (no local click on employer page)
    await panel.evaluate(() => new Promise((resolve) => chrome.runtime.sendMessage({ type: "m21_poll_now" }, resolve)));

    // 5. Verify authoritative DB recorded verified submission + receipt, and unrelated user tab stayed open
    const inspected = step<Inspect>("inspect", seed.packageId);
    if (inspected.m21Execution?.outcome !== "submitted") {
      throw new Error(`M21 execution did not submit: ${JSON.stringify(inspected.m21Execution)}`);
    }
    expect(inspected.m21Execution).toMatchObject({
      outcome: "submitted",
      provider: "greenhouse",
      receiptRef: "GH-SYNTH-42",
    });
    expect(inspected.packageStatus).toBe("submitted");
    expect(inspected.submissionStatus).toBe("submitted");
    expect(userTab.isClosed()).toBe(false);
  });
});
