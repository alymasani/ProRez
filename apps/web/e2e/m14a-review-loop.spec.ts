import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import pg from "pg";
import { DB_MODE, resetE2EDatabase } from "./db-reset";

/**
 * M14A LIVE-07 Browser + PostgreSQL + Real Out-of-Process Worker E2E regression tests:
 * Verifies the full live Resume Studio review loop with ZERO manual reloads:
 * - Open app → Run review → Queue task → Execute worker → Auto-display current results
 * - Unsaved editor draft survives automatic live refresh
 * - Apply recommendation → Save v2 → Auto-review v2 → Auto-display v1→v2 comparison
 * - Rapid format switching, template change mid-run + cache reuse, failed/cancelled runs,
 *   legacy incompatible review diagnosis, and live cover letter review completion.
 *
 * Uses deterministic fake AI models (zero live paid calls) + real PostgreSQL + real Chromium PDF layout measurement.
 */
const JOB_ID = "job-e2e-m14a-0001";
const OWNER = "00000000-0000-0000-0000-000000000001";

function runWorkerStep(opts: { level?: number; letterLevel?: number; fail?: boolean } = {}): { ran: boolean; calls: string[] } {
  const out = execFileSync(process.execPath, [join(__dirname, "..", "node_modules", "tsx", "dist", "cli.mjs"), "e2e/m14a-worker-step.ts"], {
    encoding: "utf8",
    env: {
      ...process.env,
      PROREZ_STUDIO_SKIP_PROVIDER_CHECK: "1",
      PROREZ_INTEL_CONTEXTUAL_ATS: "0",
      M14A_FAKE_LEVEL: String(opts.level ?? 3),
      M14A_FAKE_LETTER_LEVEL: String(opts.letterLevel ?? 4),
      M14A_FAKE_FAIL: opts.fail ? "1" : "0",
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

async function seedJobAndMaster() {
  resetE2EDatabase();
  const c = new pg.Client({ connectionString: process.env.E2E_DATABASE_URL });
  await c.connect();
  await c.query(
    `INSERT INTO job_postings (id, dedupe_key, company, title, job_type, first_discovered_at, primary_source_id, description, posting_url, updated_at)
     VALUES ($1, 'acme|m14a|e2e', 'Acme Analytics', 'Data Engineering Intern', 'internship', now(), 'src-company-site', $2, 'https://jobs.example.com/acme/m14a', now())`,
    [JOB_ID, "About the role: build reliable data pipelines.\nRequirements:\nExperience with Python and PostgreSQL is required.\nPreferred: Kubernetes.\nYou will build dashboards for internal teams and optimize ETL jobs."],
  );
  await c.query(`INSERT INTO master_resumes (user_id, full_name, email, phone, location) VALUES ($1, 'Sam Rivera', 'sam@example.com', '+1 403 555 0100', 'Calgary, AB')`, [OWNER]);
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

async function waitForQueuedRun(timeoutMs = 15_000): Promise<{ id: string }[]> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const runs = await queryDb<{ id: string }>(`SELECT id FROM workflow_runs WHERE status = 'queued' AND task IS NOT NULL`);
    if (runs.length > 0) return runs;
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error("Timed out waiting for queued workflow_run");
}

test.describe("M14A live review loop E2E", () => {
  test.skip(!DB_MODE, "Requires database mode (playwright.db.config.ts)");
  test.skip(({ isMobile }) => isMobile, "Mutating E2E flow runs once on desktop");
  test.describe.configure({ timeout: 120_000 });

  test.beforeEach(async () => {
    await seedJobAndMaster();
  });

  test("full live review loop without manual reload, preserves unsaved editor text, applies recommendation, auto-reviews v2, and displays comparison", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`/jobs/${JOB_ID}`);
    await page.getByRole("button", { name: "Prepare application" }).click();
    await expect(page).toHaveURL(new RegExp(`/jobs/${JOB_ID}/apply`));

    await page.getByRole("link", { name: "Résumé", exact: true }).click();
    const panel = page.locator("[data-panel]:visible");
    await panel.getByRole("button", { name: "Start manual draft from master résumé" }).click();
    const intel = panel.getByRole("region", { name: "Resume intelligence" });
    await intel.getByTestId("full-report").locator("> summary").click();
    await expect(intel.getByRole("heading", { name: "How v1 scores" })).toBeVisible();
    await expect(intel.getByRole("img", { name: "Overall Resume Score: not available" })).toBeVisible();

    // Enter unsaved text in the Resume Editor before running the review.
    await panel.getByRole("button", { name: /Professional summary/ }).click();
    const summaryBox = panel.getByLabel("Summary (leave empty to omit)");
    const unsavedText = "UNSAVED DRAFT SUMMARY TEXT — MUST SURVIVE LIVE REFRESH";
    await summaryBox.fill(unsavedText);

    // Click Run review → task queued, NO manual browser reload.
    await intel.getByRole("button", { name: "Run review" }).click();
    await expect(intel.getByText(/Queued|Running/)).toBeVisible();
    await waitForQueuedRun();

    // Execute the out-of-process worker while the browser polls /apply/status.
    const step1 = runWorkerStep({ level: 3 });
    expect(step1.ran).toBe(true);
    expect(step1.calls).toEqual(["review"]);

    // WITHOUT reloading the browser, all required current results appear automatically!
    await expect(intel.getByText("Current", { exact: true })).toBeVisible({ timeout: 15_000 });
    await expect(intel.getByRole("img", { name: /Overall Resume Score: \d+ percent/ })).toBeVisible();
    await expect(intel.getByText("60%").first()).toBeVisible(); // Hiring Manager Review (level 3 = 60%)
    await expect(intel.getByText(/gpt-6\.2-sol \(medium\)/).first()).toBeVisible();
    await expect(intel.getByText(/codex/).first()).toBeVisible();
    await expect(intel.getByText(/measured on the rendered PDF/).first()).toBeVisible();
    await expect(intel.getByText("Lead with the ETL speed-up")).toBeVisible();
    // Stale "Queued. The review usually takes..." notice cleared automatically on completion.
    await expect(intel.getByText(/Queued\. The review usually takes/)).toHaveCount(0);

    // Unsaved editor changes survived the automatic refresh intact!
    await expect(summaryBox).toHaveValue(unsavedText);

    // Apply the actionable recommendation → creates v2 and queues automatic follow-up review.
    await intel.getByRole("checkbox", { name: "Select: Lead with the ETL speed-up" }).check();
    await intel.getByRole("button", { name: "Apply 1 change" }).click();
    await expect(intel.getByRole("heading", { name: "How v2 scores" })).toBeVisible({ timeout: 15_000 });
    await waitForQueuedRun();

    // Execute worker on v2's automatic review with higher score (level 4 = 80%).
    const step2 = runWorkerStep({ level: 4 });
    expect(step2.ran).toBe(true);
    expect(step2.calls).toEqual(["review"]);

    // WITHOUT reloading, v2 automatically displays Current + 80% + v1 → v2 comparison!
    await expect(intel.getByText("Current", { exact: true })).toBeVisible({ timeout: 15_000 });
    await expect(intel.getByText("80%").first()).toBeVisible();
    await expect(intel.getByText("Compared with the previous reviewed version")).toBeVisible();
    await expect(intel.getByText(/v1 → v2/)).toBeVisible();
  });

  test("handles rapid format switching, template change mid-run with cache reuse, failed/cancelled reviews, legacy incompatible review, and cover letter review completion", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`/jobs/${JOB_ID}`);
    await page.getByRole("button", { name: "Prepare application" }).click();
    await expect(page).toHaveURL(new RegExp(`/jobs/${JOB_ID}/apply`));

    await page.getByRole("link", { name: "Résumé", exact: true }).click();
    const panel = page.locator("[data-panel]:visible");
    await panel.getByRole("button", { name: "Start manual draft from master résumé" }).click();
    const intel = panel.getByRole("region", { name: "Resume intelligence" });
    await intel.getByTestId("full-report").locator("> summary").click();

    // Rapid format switching settles cleanly on Jake's Résumé.
    await panel.getByRole("radio", { name: "Classic", exact: true }).click();
    await panel.getByRole("radio", { name: "Modern Minimal", exact: true }).click();
    await panel.getByRole("radio", { name: "Compact Technical", exact: true }).click();
    await panel.getByRole("radio", { name: "Jake's Résumé", exact: true }).click();
    await expect(panel.getByRole("radio", { name: "Jake's Résumé", exact: true })).toHaveAttribute("aria-checked", "true");
    await expect(panel.getByText(/Saving…/)).toHaveCount(0, { timeout: 10_000 });

    // Start review under Jake's Résumé, then switch template to Modern BEFORE worker runs.
    await intel.getByRole("button", { name: "Run review" }).click();
    await waitForQueuedRun();
    await panel.getByRole("radio", { name: "Modern", exact: true }).click();
    await expect(panel.getByText(/Saving…/)).toHaveCount(0, { timeout: 10_000 });

    const step1 = runWorkerStep({ level: 4 });
    expect(step1.calls).toEqual(["review"]);

    // Under Modern, review is honestly stale with exact format mismatch reason.
    await expect(intel.getByText("Stale", { exact: true })).toBeVisible({ timeout: 15_000 });
    await expect(intel.getByText(/jakes/)).toBeVisible();
    await expect(intel.getByText(/modern/)).toBeVisible();
    await expect(intel.getByRole("img", { name: "Overall Resume Score: not available" })).toBeVisible();

    // Switching back to Jake's Résumé restores Current from cache with 0 extra AI calls.
    await panel.getByRole("radio", { name: "Jake's Résumé", exact: true }).click();
    await expect(intel.getByText("Current", { exact: true })).toBeVisible({ timeout: 15_000 });

    // Failed review (on uncached Modern format so cache isn't hit) shows explicit Failed state + error message.
    await panel.getByRole("radio", { name: "Modern", exact: true }).click();
    await expect(panel.getByText(/Saving…/)).toHaveCount(0, { timeout: 10_000 });
    await expect(intel.getByText("Stale", { exact: true })).toBeVisible({ timeout: 15_000 });
    await intel.getByRole("button", { name: "Re-run review" }).click();
    await waitForQueuedRun();
    runWorkerStep({ fail: true });
    await expect(intel.getByText("Failed", { exact: true })).toBeVisible({ timeout: 15_000 });
    await expect(intel.getByText(/simulated e2e provider outage/)).toBeVisible();

    // Cancelled review shows explicit Cancelled status after cancellation.
    await intel.getByRole("button", { name: "Re-run review" }).click();
    const [queuedForCancel] = await waitForQueuedRun();
    await queryDb(
      `UPDATE workflow_runs SET status = 'cancelled', finished_at = now(), error_message = 'Cancelled before it started.' WHERE id = $1`,
      [queuedForCancel.id],
    );
    await expect(intel.getByText(/previous review was cancelled/i)).toBeVisible({ timeout: 15_000 });

    // Seed a cover letter version and verify live cover letter review completion without reload.
    const [app] = await queryDb<{ id: string }>(`SELECT id FROM applications WHERE job_id = $1 AND user_id = $2`, [JOB_ID, OWNER]);
    const [v1] = await queryDb<{ id: string; job_description_hash: string | null }>(`SELECT id, job_description_hash FROM resume_artifacts WHERE application_id = $1`, [app.id]);
    await queryDb(
      `INSERT INTO cover_letter_artifacts (id, application_id, job_id, user_id, version, title, generation_status, base_template, tone, word_count, source, content_hash, job_description_hash, content)
       VALUES ($1, $2, $3, $4, '1', 'Cover letter v1', 'ready', 'studio-v1', 'formal', 45, 'manual', 'cl-e2e-hash', $5, $6::jsonb)`,
      [
        "cl-e2e-m14a-1",
        app.id,
        JOB_ID,
        OWNER,
        v1.job_description_hash ?? "",
        JSON.stringify({
          kind: "cover_letter",
          header: { name: "Sam Rivera", headline: "", email: "sam@example.com", phone: "+1 403 555 0100", location: "Calgary, AB", links: [] },
          date: "December 5, 2026",
          recipient: { company: "Acme Analytics", lines: [] },
          greeting: "Dear Hiring Team,",
          paragraphs: [
            { id: "p-1", text: "I am applying for the Data Engineering Intern role at Acme Analytics to work on Python and PostgreSQL pipelines.", origin: "manual", sourceIds: [] },
            { id: "p-2", text: "At Northwind Energy I cut report generation time from 2 minutes to 15 seconds by rewriting Python ETL jobs.", origin: "manual", sourceIds: [] },
          ],
          closing: "Sincerely,",
          signature: "Sam Rivera",
          tone: "formal",
          length: "standard",
        }),
      ],
    );

    await page.goto(`/jobs/${JOB_ID}/apply?tab=letter`);
    const letterPanel = page.locator("[data-panel]:visible").getByRole("region", { name: "Cover letter intelligence" });
    await expect(letterPanel.getByRole("heading", { name: /Cover letter analysis · v1/ })).toBeVisible();
    await letterPanel.getByRole("button", { name: "Run letter review" }).click();
    await waitForQueuedRun();
    const letterStep = runWorkerStep({ letterLevel: 4 });
    expect(letterStep.calls).toEqual(["letter-review"]);

    // WITHOUT reload, cover letter review automatically displays Current + 80% score.
    await expect(letterPanel.getByText("Current", { exact: true })).toBeVisible({ timeout: 15_000 });
    await expect(letterPanel.getByRole("img", { name: "Cover Letter Score: 80 percent" })).toBeVisible();

    // Legacy incompatible check row (live incident reproduction): shows incompatible_engine, NOT template change.
    const [validCheck] = await queryDb<{ id: string; job_description_hash: string; result: Record<string, unknown> }>(
      `SELECT id, job_description_hash, result FROM document_checks WHERE artifact_id = $1 AND provider LIKE 'intel:review:%' LIMIT 1`,
      [v1.id],
    );
    const legacyResult = structuredClone(validCheck.result);
    (legacyResult.versions as Record<string, unknown>).prompt = "hiring-review-v1";
    (legacyResult.versions as Record<string, unknown>).template = "classic";
    ((legacyResult.hiring as Record<string, unknown>).rubric as Record<string, unknown>).id = "hiring-review-v1";
    legacyResult.cacheKey = "legacy-pre-m12-e2e";
    await queryDb(`DELETE FROM document_checks WHERE artifact_id = $1 AND provider LIKE 'intel:review:%'`, [v1.id]);
    await queryDb(
      `INSERT INTO document_checks (id, user_id, application_id, artifact_kind, artifact_id, kind, provider, job_description_hash, schema_version, result)
       VALUES (gen_random_uuid(), $1, $2, 'resume', $3, 'alignment', 'intel:review:legacy-pre-m12-e2e', $4, 1, $5::jsonb)`,
      [OWNER, app.id, v1.id, validCheck.job_description_hash, JSON.stringify(legacyResult)],
    );

    await page.goto(`/jobs/${JOB_ID}/apply?tab=resume`);
    const legacyIntel = page.locator("[data-panel]:visible").getByRole("region", { name: "Resume intelligence" });
    await expect(legacyIntel.getByText("Stale", { exact: true })).toBeVisible();
    await expect(legacyIntel.getByText(/older|earlier version of the review|re-run/i).first()).toBeVisible();
    await expect(legacyIntel.getByText(/the template or format changed/i)).toHaveCount(0);
  });
});
