/**
 * Browser steps for the live Studio acceptance (clicks the real UI at http://127.0.0.1:3310; makes no model call itself).
 *   generate | snap <name> | apply <title>[|<title>...] [--accept-regressions] | approve | export
 * Screenshots and the intelligence panel text go to docs/m16/m16j/private/affirm/studio/live/ui/.
 */
import { chromium, type Page } from "@playwright/test";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

const BASE = process.env.PROREZ_UI_BASE || "http://127.0.0.1:3310", JOB = process.env.PROREZ_UI_JOB || "job-29c9d070-90d4-482b-8c43-f7fa0f4f4c18";
const OUT = process.env.PROREZ_UI_OUT || "docs/m16/m16j/private/affirm/studio/live/ui";
const [cmd, arg, flag] = process.argv.slice(2);
mkdirSync(OUT, { recursive: true });
const stamp = () => new Date().toISOString().replace(/[:.]/g, "-");

async function open(page: Page) {
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto(`${BASE}/jobs/${JOB}/apply?tab=resume`, { timeout: 180_000 });
  for (const role of ["tab", "link", "button"] as const) {
    const tab = page.getByRole(role, { name: "Résumé", exact: true }).first();
    if (await tab.isVisible().catch(() => false)) { await tab.click(); break; }
  }
  await page.waitForTimeout(1500);
  return page.locator("[data-panel]:visible");
}
async function snap(page: Page, name: string) {
  await page.screenshot({ path: path.join(OUT, `${stamp()}-${name}.png`), fullPage: true });
  const intel = page.getByRole("region", { name: "Resume intelligence" });
  const text = (await intel.isVisible().catch(() => false)) ? await intel.innerText() : "(no intelligence panel)";
  const heading = await page.getByRole("heading", { name: /Résumé v\d/ }).first().innerText().catch(() => "(no version heading)");
  writeFileSync(path.join(OUT, `${stamp()}-${name}.txt`), `${heading}\n\n${text}`);
  console.log(`${heading}\n---\n${text}`);
}

(async () => {
  const browser = await chromium.launch();
  // PROREZ_UI_STATE: a Playwright storage state (session cookies) from a manual sign-in, for an instance that uses accounts.
  const context = await browser.newContext(process.env.PROREZ_UI_STATE ? { storageState: process.env.PROREZ_UI_STATE } : {});
  const page = await context.newPage();
  try {
    const panel = await open(page);
    const intel = panel.getByRole("region", { name: "Resume intelligence" });
    if (cmd === "generate") {
      // "Generate résumé" on a first version; "Generate fresh résumé" once the application has versions.
      await panel.getByRole("button", { name: /^Generate (fresh )?résumé$/ }).first().click();
      await page.waitForTimeout(3000);
      await snap(page, "generate-queued");
    } else if (cmd === "snap") {
      await snap(page, arg || "snap");
    } else if (cmd === "apply") {
      for (const t of (arg ?? "").split("|").filter(Boolean)) await intel.getByLabel(`Select: ${t}`).check();
      if (flag === "--accept-regressions") await intel.getByLabel(/Apply despite these regressions/).check();
      await snap(page, "apply-selected");
      await intel.getByRole("button", { name: /Apply \d+ change\(s\) as a new version/ }).click();
      await panel.getByRole("heading", { name: new RegExp(`Résumé v${process.env.PROREZ_UI_NEXT || 2}`) }).waitFor({ timeout: 60_000 });
      await snap(page, "applied");
    } else if (cmd === "approve") {
      const approve = panel.getByRole("button", { name: "Approve this version", exact: true });
      if (!(await approve.isVisible())) await panel.getByRole("button", { name: /Approve this version/ }).first().click();
      await approve.click();
      await panel.getByRole("heading", { name: /Résumé v\d/ }).getByText("Approved").waitFor({ timeout: 30_000 });
      await snap(page, "approved");
    } else if (cmd === "export") {
      const btn = panel.getByRole("button", { name: "Export PDF and DOCX" });
      if (!(await btn.isVisible())) await panel.getByRole("button", { name: /Export PDF/ }).first().click();
      await btn.click();
      await panel.getByRole("heading", { name: /Résumé v\d/ }).getByText("Exported").waitFor({ timeout: 180_000 });
      await snap(page, "exported");
    } else throw new Error("usage: generate | snap <name> | apply <titles> [--accept-regressions] | approve | export");
  } finally { await browser.close(); }
})().catch((e) => { console.error(e instanceof Error ? e.message : e); process.exit(1); });
