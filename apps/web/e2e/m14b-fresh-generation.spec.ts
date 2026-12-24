import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import pg from "pg";
import { DB_MODE, resetE2EDatabase } from "./db-reset";

/**
 * M14B C4 End-to-End Browser + PostgreSQL + Real Out-of-Process Worker test:
 * Create clean ungenerated workspace → Generate independent job-specific résumé (no starter draft!)
 * → Out-of-process worker persists V1 + queues auto-review → Browser auto-loads V1 & provenance
 * → Worker completes V1 review → Browser auto-displays Overall/ATS/Hiring scores & recommendations
 * → Apply recommendation → Persist V2 → Worker auto-reviews V2 → Browser displays v1→v2 comparison
 * → Approve V2 → Export verified PDF & DOCX!
 *
 * Uses deterministic fake AI models (zero live paid calls) + real PostgreSQL + real Chromium PDF/DOCX export.
 */
const JOB_ID = "job-e2e-m14b-0001";
const OWNER = "00000000-0000-0000-0000-000000000001";
let storeDir = "";

function runWorkerStep(opts: { level?: number; fail?: boolean } = {}): { ran: boolean; calls: string[] } {
  const out = execFileSync(process.execPath, [join(__dirname, "..", "node_modules", "tsx", "dist", "cli.mjs"), "e2e/m14a-worker-step.ts"], {
    encoding: "utf8",
    env: {
      ...process.env,
      PROREZ_STUDIO_SKIP_PROVIDER_CHECK: "1",
      PROREZ_INTEL_CONTEXTUAL_ATS: "0",
      M14A_FAKE_LEVEL: String(opts.level ?? 3),
      M14A_FAKE_FAIL: opts.fail ? "1" : "0",
      M14B_STORE_DIR: storeDir,
    },
  });
  const line = out.trim().split("\n").pop() ?? "{}";
  return JSON.parse(line) as { ran: boolean; calls: string[] };
}

async function queryDb<T extends pg.QueryResultRow = pg.QueryResultRow>(sql: string, params: unknown[] = []): Promise<T[]> {
  const c = new pg.Client({ connectionString: process.env.E2E_DATABASE_URL });
  await c.connect();
  try {
    const res = await c.query<T>(sql, params);
    return res.rows;
  } finally {
    await c.end();
  }
}

async function waitForQueuedRun(timeoutMs = 15_000): Promise<{ id: string; task: string }[]> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const runs = await queryDb<{ id: string; task: string }>(`SELECT id, task FROM workflow_runs WHERE status = 'queued' AND task IS NOT NULL`);
    if (runs.length > 0) return runs;
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error("Timed out waiting for queued workflow_run");
}

/** Puts a run on a step the way the worker records it; null hands it back to the queue. */
async function setRunStage(id: string, stage: string | null) {
  const c = new pg.Client({ connectionString: process.env.E2E_DATABASE_URL });
  await c.connect();
  await c.query(`UPDATE workflow_runs SET status = $2::run_status, result = $3::jsonb WHERE id = $1`, [id, stage ? "running" : "queued", stage ? JSON.stringify({ progress: { stage, startedAt: new Date(Date.now() - 12_000).toISOString(), typicalMs: 45_000 } }) : null]);
  await c.end();
}

async function seedJobAndMaster() {
  resetE2EDatabase();
  const c = new pg.Client({ connectionString: process.env.E2E_DATABASE_URL });
  await c.connect();
  await c.query(
    `INSERT INTO job_postings (id, dedupe_key, company, title, job_type, first_discovered_at, primary_source_id, description, posting_url, updated_at)
     VALUES ($1, 'acme|m14b|e2e', 'Acme Analytics', 'Data Engineering Intern', 'internship', now(), 'src-company-site', $2, 'https://jobs.example.com/acme/m14b', now())`,
    [JOB_ID, "About the role: build reliable ETL pipelines.\nRequirements:\nExperience with Python and PostgreSQL is required.\nPreferred: Kubernetes.\nYou will build dashboards for internal teams and optimize ETL jobs."],
  );
  await c.query(`INSERT INTO master_resumes (user_id, full_name, email, phone, location) VALUES ($1, 'Sam Rivera', 'sam@example.com', '+1 403 555 0100', 'Calgary, AB')`, [OWNER]);
  await c.query(`INSERT INTO skills (id, name, category) VALUES ('sk-py', 'Python', 'language'), ('sk-pg', 'PostgreSQL', 'database') ON CONFLICT DO NOTHING`);
  await c.query(`INSERT INTO user_skills (user_id, skill_id, verification, self_proficiency) VALUES ($1, 'sk-py', 'user_confirmed', 4), ($1, 'sk-pg', 'user_confirmed', 4)`, [OWNER]);
  const exp = await c.query(
    `INSERT INTO experiences (user_id, kind, title, organization, role, location, start_date, end_date, technologies, achievements, source)
     VALUES ($1, 'employment', 'Software Developer Intern', 'Northwind Energy', 'Software Developer Intern', 'Calgary, AB', '2025-05-01', '2025-08-31', ARRAY['Python','PostgreSQL'], ARRAY['Cut report generation time from 2 minutes to 15 seconds by rewriting Python ETL jobs', 'Built dashboards on PostgreSQL data used by 3 teams'], 'manual') RETURNING id`,
    [OWNER],
  );
  await c.query(`INSERT INTO resume_accomplishments (user_id, experience_id, text, verification, position) VALUES ($1, $2, 'Cut report generation time from 2 minutes to 15 seconds by rewriting Python ETL jobs', 'verified', 0)`, [OWNER, exp.rows[0].id]);
  await c.query(`INSERT INTO resume_accomplishments (user_id, experience_id, text, verification, position) VALUES ($1, $2, 'Built dashboards on PostgreSQL data used by 3 teams', 'verified', 1)`, [OWNER, exp.rows[0].id]);
  await c.query(`INSERT INTO experiences (user_id, kind, title, organization, start_date, end_date, source) VALUES ($1, 'education', 'BSc Software Engineering', 'Example University', '2022-09-01', '2027-05-31', 'manual')`, [OWNER]);
  await c.end();
}

test.describe("M14B independent resume generation E2E", () => {
  test.skip(!DB_MODE, "Requires database mode (playwright.db.config.ts)");
  test.skip(({ isMobile }) => isMobile, "Mutating E2E flow runs once on desktop");
  test.describe.configure({ timeout: 120_000 });

  test.beforeEach(async () => {
    storeDir = mkdtempSync(join(tmpdir(), "prorez-m14b-e2e-"));
    await seedJobAndMaster();
  });

  test.afterEach(() => {
    if (storeDir) rmSync(storeDir, { recursive: true, force: true });
  });

  test("clean ungenerated workspace → generate independent v1 → auto-review → apply recommendation → auto-reassess v2 → comparison → approve → export PDF & DOCX (zero manual reloads)", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`/jobs/${JOB_ID}`);
    await page.getByRole("button", { name: "Prepare application" }).click();
    await expect(page).toHaveURL(new RegExp(`/jobs/${JOB_ID}/apply`));

    // Overview shows clean ungenerated state (0 pre-seeded resumes!)
    const panel = page.locator("[data-panel]:visible");
    await expect(panel.getByText("not generated yet")).toBeVisible();

    // Résumé tab shows independent generation form + separate manual starter draft option
    await page.getByRole("link", { name: "Résumé", exact: true }).click();
    await expect(panel.getByText("Generate a job-specific résumé")).toBeVisible();
    await expect(panel.getByRole("button", { name: "Start manual draft from master résumé" })).toBeVisible();

    // Trigger Operation 1: Generate independent V1 directly from master evidence
    await panel.getByRole("button", { name: "Generate résumé", exact: true }).click();
    const [genQueued] = await waitForQueuedRun();
    expect(genQueued.task).toBe("tailor_resume");
    const scene = page.getByRole("region", { name: "Résumé progress" });
    await expect(scene.getByRole("status")).toHaveText("Your résumé is next in line");
    // The step shown is the one the worker recorded.
    await setRunStage(genQueued.id, "writing");
    await expect(scene.getByRole("status")).toHaveText("Writing your résumé", { timeout: 10_000 });
    await expect(scene.locator("[aria-current=step]")).toHaveText("Write");
    if (process.env.E2E_SHOTS) { await page.waitForTimeout(2500); await page.screenshot({ path: `${process.env.E2E_SHOTS}/scene.png` }); }
    await setRunStage(genQueued.id, null);

    // Out-of-process worker generates V1 & atomically queues V1 auto-review
    const genStep = runWorkerStep();
    expect(genStep.ran).toBe(true);
    expect(genStep.calls).toContain("fresh_generate");

    // Browser automatically loads V1 without manual reload!
    await expect(panel.getByRole("heading", { name: /Résumé v1/ })).toBeVisible({ timeout: 20_000 });
    await expect(panel.getByText(/Generated independently from your master evidence/)).toBeVisible();
    await expect(panel.getByText(/Independent generation provenance/)).toBeVisible();

    await expect(scene.getByRole("status")).toHaveText("Résumé v1 is written. Reviewing it now");
    // Out-of-process worker completes the automatically queued V1 review
    await waitForQueuedRun();
    const rev1 = runWorkerStep({ level: 3 });
    expect(rev1.calls).toEqual(["review"]);
    await expect(scene.getByRole("status")).toHaveText("Résumé v1 is ready", { timeout: 15_000 });
    if (process.env.E2E_SHOTS) { await page.waitForTimeout(900); await page.screenshot({ path: `${process.env.E2E_SHOTS}/scene-done.png` }); }

    // Browser automatically displays V1 review scores & recommendation
    const intel = panel.getByRole("region", { name: "Resume intelligence" });
    await intel.getByTestId("full-report").locator("> summary").click();
    await expect(intel.getByText("Current", { exact: true })).toBeVisible({ timeout: 20_000 });
    await expect(intel.getByRole("img", { name: /Overall Resume Score: \d+ percent/ })).toBeVisible();
    await expect(intel.getByText("Lead with the ETL speed-up")).toBeVisible();

    // A fresh generation and a request to change this version are separate actions
    await expect(panel.getByRole("button", { name: "Regenerate résumé" })).toBeVisible();
    // It sits with the version on screen, not above the templates.
    await expect(panel.getByLabel("Résumé editor").getByRole("button", { name: "Regenerate résumé" })).toBeVisible();
    if (process.env.E2E_SHOTS) { await panel.getByLabel("Résumé editor").evaluate((e) => e.scrollIntoView({ block: "start" })); await page.screenshot({ path: `${process.env.E2E_SHOTS}/regen.png` }); }
    await expect(intel.getByRole("button", { name: "Ask the AI" })).toBeVisible();

    // Apply recommendation -> persists V2 & automatically queues V2 review
    await intel.getByLabel("Select: Lead with the ETL speed-up").check();
    await intel.getByRole("button", { name: "Apply 1 change" }).click();
    await expect(panel.getByRole("heading", { name: /Résumé v2/ })).toBeVisible({ timeout: 20_000 });

    // Worker completes V2 auto-review with improved level 5
    await waitForQueuedRun();
    const rev2 = runWorkerStep({ level: 5 });
    expect(rev2.calls).toEqual(["review"]);

    // Browser automatically shows v1 -> v2 comparison
    await expect(intel.getByText(/v1 → v2/)).toBeVisible({ timeout: 20_000 });
    await expect(intel.getByText("Current", { exact: true })).toBeVisible();

    // Approve V2 & export real PDF and DOCX via worker
    const approveBtn = panel.getByRole("button", { name: "Approve this version", exact: true });
    if (!(await approveBtn.isVisible())) await panel.getByRole("button", { name: /Approve this version/ }).first().click();
    await approveBtn.click();
    await expect(panel.getByRole("heading", { name: /Résumé v2/ }).getByText("Approved")).toBeVisible({ timeout: 15_000 });

    const exportBtn = panel.getByRole("button", { name: "Export PDF and DOCX" });
    if (!(await exportBtn.isVisible())) await panel.getByRole("button", { name: /Export PDF/ }).first().click();
    await exportBtn.click();
    const [expQueued] = await waitForQueuedRun();
    expect(expQueued.task).toBe("export");

    const expStep = runWorkerStep();
    expect(expStep.ran).toBe(true);
    await expect(panel.getByRole("heading", { name: /Résumé v2/ }).getByText("Exported")).toBeVisible({ timeout: 20_000 });
  });
});
