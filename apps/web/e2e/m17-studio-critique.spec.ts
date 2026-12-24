import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import pg from "pg";
import { DB_MODE, resetE2EDatabase } from "./db-reset";

/**
 * M17 browser + PostgreSQL + out-of-process worker (scripted providers, 0 model calls), engine v3 behind its flags:
 * generate (Direct V2.1, no ATS call first) → v1 shown → automatic critique FAILS → "Review failed — retry review"
 * → retry runs only the review → qualification match / file compatibility / verdict / classed recommendation
 * → apply (explicit regression acceptance) → automatic HM-only reassessment → v1 → v2 comparison → approve → export.
 *
 * Run with the flags (the web server and the worker read them):
 *   PROREZ_INTEL_GENERATOR=direct-v2.1 PROREZ_INTEL_REVIEW_ENGINE=v3 npx playwright test -c playwright.db.config.ts e2e/m17-studio-critique.spec.ts
 */
const JOB_ID = "job-e2e-m17-0001";
const OWNER = "00000000-0000-0000-0000-000000000001";
let storeDir = "";

function step(o: { fail?: string[]; recommend?: boolean } = {}): { ran: boolean; calls: string[] } {
  const out = execFileSync(process.execPath, [join(__dirname, "..", "node_modules", "tsx", "dist", "cli.mjs"), "e2e/m17-worker-step.ts"], {
    encoding: "utf8",
    env: { ...process.env, PROREZ_STUDIO_SKIP_PROVIDER_CHECK: "1", M17_FAIL: (o.fail ?? []).join(","), M17_RECOMMEND: o.recommend ? "1" : "0", M14B_STORE_DIR: storeDir },
  });
  return JSON.parse(out.trim().split("\n").pop() ?? "{}");
}
async function q<T extends pg.QueryResultRow>(sql: string, params: unknown[] = []): Promise<T[]> {
  const c = new pg.Client({ connectionString: process.env.E2E_DATABASE_URL });
  await c.connect();
  try { return (await c.query<T>(sql, params)).rows; } finally { await c.end(); }
}
async function queued(timeoutMs = 15_000) {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    const r = await q<{ id: string; task: string }>(`SELECT id, task FROM workflow_runs WHERE status = 'queued' AND task IS NOT NULL`);
    if (r.length) return r;
    await new Promise((x) => setTimeout(x, 150));
  }
  throw new Error("Timed out waiting for a queued workflow_run");
}
async function seed() {
  resetE2EDatabase();
  const c = new pg.Client({ connectionString: process.env.E2E_DATABASE_URL });
  await c.connect();
  await c.query(`INSERT INTO job_postings (id, dedupe_key, company, title, job_type, first_discovered_at, primary_source_id, description, posting_url, updated_at)
     VALUES ($1, 'acme|m17|e2e', 'Acme Analytics', 'Data Engineering Intern', 'internship', now(), 'src-company-site', $2, 'https://jobs.example.com/acme/m17', now())`,
    [JOB_ID, "About the role: build reliable ETL pipelines.\nRequirements:\nExperience with Python and PostgreSQL is required.\nPreferred: Kubernetes.\nYou will build dashboards for internal teams and optimize ETL jobs."]);
  await c.query(`INSERT INTO master_resumes (user_id, full_name, email, phone, location) VALUES ($1, 'Sam Rivera', 'sam@example.com', '+1 403 555 0100', 'Calgary, AB')`, [OWNER]);
  const exp = await c.query(`INSERT INTO experiences (user_id, kind, title, organization, role, location, start_date, end_date, technologies, achievements, source)
     VALUES ($1, 'employment', 'Software Developer Intern', 'Northwind Energy', 'Software Developer Intern', 'Calgary, AB', '2025-05-01', '2025-08-31', ARRAY['Python','PostgreSQL'], ARRAY[]::text[], 'manual') RETURNING id`, [OWNER]);
  const texts = ["Cut report generation time from 2 minutes to 15 seconds by rewriting Python ETL jobs", "Built dashboards on PostgreSQL data used by 3 teams", "Automated nightly data quality checks for the billing tables"];
  for (const [i, t] of texts.entries()) await c.query(`INSERT INTO resume_accomplishments (user_id, experience_id, text, verification, position) VALUES ($1, $2, $3, 'verified', $4)`, [OWNER, exp.rows[0].id, t, i]);
  await c.query(`INSERT INTO experiences (user_id, kind, title, organization, start_date, end_date, source) VALUES ($1, 'education', 'BSc Software Engineering', 'Example University', '2022-09-01', '2027-05-31', 'manual')`, [OWNER]);
  await c.end();
}

test.describe("M17 Studio: Direct generation + automatic critique (engine v3)", () => {
  test.skip(!DB_MODE, "Requires database mode (playwright.db.config.ts)");
  test.skip(process.env.PROREZ_INTEL_REVIEW_ENGINE !== "v3" || process.env.PROREZ_INTEL_GENERATOR !== "direct-v2.1", "Runs only with PROREZ_INTEL_GENERATOR=direct-v2.1 and PROREZ_INTEL_REVIEW_ENGINE=v3");
  test.skip(({ isMobile }) => isMobile, "Mutating flow runs once on desktop");
  test.describe.configure({ timeout: 150_000 });
  test.beforeEach(async () => { storeDir = mkdtempSync(join(tmpdir(), "prorez-m17-e2e-")); await seed(); });
  test.afterEach(() => { if (storeDir) rmSync(storeDir, { recursive: true, force: true }); });

  test("generate → critique fails → retry review only → v3 panel → apply → HM-only reassessment → compare → approve → export", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`/jobs/${JOB_ID}`);
    await page.getByRole("button", { name: "Prepare application" }).click();
    await expect(page).toHaveURL(new RegExp(`/jobs/${JOB_ID}/apply`));
    const panel = page.locator("[data-panel]:visible");
    await page.getByRole("link", { name: "Résumé", exact: true }).click();
    await panel.getByRole("button", { name: "Generate résumé", exact: true }).click();
    expect((await queued())[0].task).toBe("tailor_resume");

    const gen = step();
    expect(gen.ran).toBe(true);
    expect(gen.calls.length).toBeGreaterThan(0);
    expect(gen.calls.every((c) => c === "generate")).toBe(true); // S1: no interpretation before generation
    await expect(panel.getByRole("heading", { name: /Résumé v1/ })).toBeVisible({ timeout: 20_000 }); // shown before any critique

    // Automatic critique: the ATS interpretation succeeds, the hiring-manager call fails.
    await queued();
    expect(step({ fail: ["hm"] }).calls).toEqual(["ats", "hm"]);
    const intel = panel.getByRole("region", { name: "Resume intelligence" });
    await intel.getByTestId("full-report").locator("> summary").click();
    await expect(intel.getByText(/Review failed — retry review/)).toBeVisible({ timeout: 20_000 });
    await expect(panel.getByRole("heading", { name: /Résumé v1/ })).toBeVisible();

    // Retry: the review only (no generation, interpretation reused).
    await intel.getByRole("button", { name: "Retry review" }).click();
    expect((await queued())[0].task).toBe("alignment");
    expect(step({ recommend: true }).calls).toEqual(["hm"]);
    await expect(intel.getByText("Current", { exact: true })).toBeVisible({ timeout: 20_000 });
    await expect(intel.getByTestId("v3-qualification")).toContainText("Qualification match");
    await expect(intel.getByTestId("v3-file")).toContainText("File compatibility");
    await expect(intel.getByTestId("v3-verdict")).toContainText("Ready after fixes");
    await expect(intel.getByText(/Overall = 40% Qualification match \+ 60% Hiring Manager Review/)).toBeVisible();
    // Each score is a ring; what it measures shows on hover or keyboard focus.
    const ats = intel.getByRole("button", { name: /^ATS: \d+ percent, minimum 75 percent$/ });
    await expect(intel.getByRole("tooltip")).toHaveCount(0);
    await ats.hover();
    await expect(intel.getByRole("tooltip")).toContainText("Can software read it");
    if (process.env.E2E_SHOTS) await panel.getByLabel("Scores and suggestions").screenshot({ path: `${process.env.E2E_SHOTS}/rings.png` });
    await intel.getByRole("button", { name: /^Hiring manager/ }).focus();
    await expect(intel.getByRole("tooltip")).toContainText("Would a person reading it");
    await page.keyboard.press("Escape");
    await expect(intel.getByRole("tooltip")).toHaveCount(0);
    await expect(intel.getByText("Remove the weakest bullet")).toBeVisible();
    const recItem = intel.locator("li", { hasText: "Remove the weakest bullet" });
    // The row says what changes; opening it shows the edit and why it is better.
    await expect(recItem.getByText("Why it is better")).toBeHidden();
    await recItem.locator("summary").first().click();
    await expect(recItem.getByText("Why it is better")).toBeVisible();
    if (process.env.E2E_SHOTS) await panel.getByLabel("Scores and suggestions").screenshot({ path: `${process.env.E2E_SHOTS}/panel-report.png` });
    if (process.env.E2E_SHOTS) { await intel.getByTestId("full-report").locator("> summary").click(); await page.screenshot({ path: `${process.env.E2E_SHOTS}/studio.png` }); await panel.getByLabel("Scores and suggestions").screenshot({ path: `${process.env.E2E_SHOTS}/panel.png` }); await intel.getByTestId("full-report").locator("> summary").click(); }

    // Apply with the owner's explicit regression acceptance (the removed bullet carries a result).
    await intel.getByLabel("Select: Remove the weakest bullet").check();
    await intel.getByLabel(/Apply even if a score/).check();
    await intel.getByRole("button", { name: "Apply 1 change" }).click();
    await expect(panel.getByRole("heading", { name: /Résumé v2/ })).toBeVisible({ timeout: 20_000 });
    await queued();
    expect(step().calls).toEqual(["hm"]); // reassessment: HM only, interpretation cached
    await expect(intel.getByText(/v1 → v2/)).toBeVisible({ timeout: 20_000 });
    await expect(intel.getByText("Current", { exact: true })).toBeVisible();
    await expect(intel.getByText("Qualification match (provisional)", { exact: true }).first()).toBeVisible();
    // qualification-v3: record coverage and the rubric with its calibration status, under the qualification line.
    await expect(intel.getByTestId("v3-coverage")).toContainText("Scored with qualification-v3.2, provisional");

    // Readiness: the reviewer's verdict for v2, independent of approval and export (live-run defect: export said "ready to submit").
    const submission = intel.getByTestId("submission-state");
    await expect(submission).toHaveAttribute("data-status", "ready_after_fixes");
    await expect(submission).toContainText("Approved: no");

    const approve = panel.getByRole("button", { name: "Approve this version", exact: true });
    if (!(await approve.isVisible())) await panel.getByRole("button", { name: /Approve this version/ }).first().click();
    await approve.click();
    await expect(panel.getByRole("heading", { name: /Résumé v2/ }).getByText("Approved")).toBeVisible({ timeout: 15_000 });
    await expect(submission).toContainText("Approved: yes");
    await expect(submission).toHaveAttribute("data-status", "ready_after_fixes");
    const exportBtn = panel.getByRole("button", { name: "Export PDF and DOCX" });
    if (!(await exportBtn.isVisible())) await panel.getByRole("button", { name: /Export PDF/ }).first().click();
    await exportBtn.click();
    expect((await queued())[0].task).toBe("export");
    expect(step().calls).toEqual([]);
    await expect(panel.getByRole("heading", { name: /Résumé v2/ }).getByText("Exported")).toBeVisible({ timeout: 20_000 });
    await expect(submission).toContainText("Exported: yes");
    await expect(submission).toHaveAttribute("data-status", "ready_after_fixes");
    await expect(intel.getByText("ready to submit", { exact: true })).toHaveCount(0);
  });
});
