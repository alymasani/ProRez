/**
 * M20 Wave 1 Stage 1 live scan-only inspection (owner-approved posting list only).
 *   node node_modules/tsx/dist/cli.mjs scripts/m20/stage1-scan.mts plan <urls.json>        # prints the approval hash, 0 network
 *   PROREZ_M20_STAGE1_APPROVED=<hash> node node_modules/tsx/dist/cli.mjs scripts/m20/stage1-scan.mts run <urls.json> [--headed]
 * <urls.json>: ["https://job-boards.greenhouse.io/<board>/jobs/<id>", ...]. Output (git-ignored):
 * docs/m20/private/stage1/<timestamp>/{scan.json,matrix.md,<n>-<provider>-<board>.png}. Read-only: no typing, clicking, uploads or submission;
 * non-GET requests are aborted; synthetic facts only; no ProRez backend or candidate data.
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { chromium } from "@playwright/test";
import { approvalHash, bundleInspector, matrixRow, scanPage } from "./stage1-core";

const [mode, file, ...rest] = process.argv.slice(2);
if (!mode || !file) { console.error("usage: stage1-scan.mts plan|run <urls.json> [--headed]"); process.exit(2); }
const urls = (JSON.parse(readFileSync(file, "utf8")) as string[]).map((u) => u.trim()).filter(Boolean);
for (const u of urls) {
  const h = new URL(u).hostname;
  if (!["job-boards.greenhouse.io", "boards.greenhouse.io", "jobs.lever.co", "jobs.ashbyhq.com"].includes(h)) { console.error(`refused: ${u} is not a Wave 1 ATS host`); process.exit(2); }
}
const hash = approvalHash(urls);
if (mode === "plan") { console.log(JSON.stringify({ urls, approvalHash: hash }, null, 2)); process.exit(0); }
if (mode !== "run") { console.error("mode must be plan or run"); process.exit(2); }
if (process.env.PROREZ_M20_STAGE1_APPROVED !== hash) { console.error(`refused: set PROREZ_M20_STAGE1_APPROVED=${hash} after the owner approves exactly this list`); process.exit(3); }

const out = path.resolve("docs/m20/private/stage1", new Date().toISOString().replace(/[:.]/g, "-"));
mkdirSync(out, { recursive: true });
const bundle = await bundleInspector();
const browser = await chromium.launch({ headless: !rest.includes("--headed") });
const results = [];
for (const url of urls) {
  const context = await browser.newContext({ bypassCSP: false, serviceWorkers: "block" });
  const page = await context.newPage();
  const r = await scanPage(page, url, bundle, { settleMs: 1500 });
  // Screenshot of the untouched page (nothing is filled), kept with the private results.
  const shot = `${results.length + 1}-${new URL(url).hostname.split(".")[0]}-${new URL(url).pathname.split("/")[1]}.png`;
  if (r.ok) await page.screenshot({ path: path.join(out, shot), fullPage: true, timeout: 20_000 }).then(() => Object.assign(r, { screenshot: shot })).catch(() => undefined);
  results.push(r);
  console.log(matrixRow(r));
  await context.close();
}
await browser.close();
writeFileSync(path.join(out, "scan.json"), JSON.stringify({ approvalHash: hash, at: new Date().toISOString(), results }, null, 2));
writeFileSync(path.join(out, "matrix.md"), ["| Posting | Provider | Result |", "|---|---|---|", ...results.map(matrixRow)].join("\n") + "\n");
console.log(JSON.stringify({ out, pages: results.length, ok: results.filter((r) => r.ok).length }));
