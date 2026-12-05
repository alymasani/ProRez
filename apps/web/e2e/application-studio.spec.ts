import { expect, test } from "@playwright/test";
import pg from "pg";
import { DB_MODE, resetE2EDatabase } from "./db-reset";

/**
 * Milestone 6 Application Studio in the browser (database mode; no AI provider
 * is called and no worker runs): job → workspace → manual edit → evidence-gated
 * approval → export queued and cancelled → manual submission with pinned version.
 */
const JOB_ID = "job-e2e-studio-0001";
const OWNER = "00000000-0000-0000-0000-000000000001";

test.describe("Application Studio", () => {
  test.skip(!DB_MODE, "Requires database mode (npm run test:e2e:db)");
  test.skip(({ isMobile }) => isMobile, "Mutating flow runs once, on desktop");

  test.beforeEach(async () => {
    resetE2EDatabase();
    const c = new pg.Client({ connectionString: process.env.E2E_DATABASE_URL });
    await c.connect();
    await c.query(
      `INSERT INTO job_postings (id, dedupe_key, company, title, job_type, first_discovered_at, primary_source_id, description, posting_url, updated_at)
       VALUES ($1, 'acme|data|e2e', 'Acme Analytics', 'Data Engineering Intern', 'internship', now(), 'src-company-site', $2, 'https://jobs.example.com/acme/1', now())`,
      [JOB_ID, "About the role: build pipelines.\nRequirements:\nExperience with Python and PostgreSQL is required.\nPreferred: Kubernetes.\nYou will build dashboards for internal teams and maintain ETL jobs over time."],
    );
    await c.query(`INSERT INTO master_resumes (user_id, full_name, email, phone, location) VALUES ($1, 'Sam Rivera', 'sam@example.com', '+1 403 555 0100', 'Calgary, AB')`, [OWNER]);
    const exp = await c.query(`INSERT INTO experiences (user_id, kind, title, organization, role, location, start_date, end_date, technologies, achievements, source)
      VALUES ($1, 'employment', 'Software Developer Intern', 'Northwind Energy', 'Software Developer Intern', 'Calgary, AB', '2025-05-01', '2025-08-31', ARRAY['Python','PostgreSQL'], ARRAY['Cut report generation time from 2 minutes to 15 seconds'], 'manual') RETURNING id`, [OWNER]);
    await c.query(`INSERT INTO resume_accomplishments (user_id, experience_id, text, verification, position) VALUES ($1, $2, 'Cut report generation time from 2 minutes to 15 seconds', 'verified', 0)`, [OWNER, exp.rows[0].id]);
    await c.query(`INSERT INTO experiences (user_id, kind, title, organization, start_date, end_date, source) VALUES ($1, 'education', 'BSc Software Engineering', 'Example University', '2022-09-01', '2027-05-31', 'manual')`, [OWNER]);
    await c.end();
  });

  test("prepares, edits, approves, exports and records a submission without calling AI", async ({ page }) => {
    await page.goto(`/jobs/${JOB_ID}`);
    await page.getByRole("button", { name: "Prepare application" }).click();
    await expect(page).toHaveURL(new RegExp(`/jobs/${JOB_ID}/apply`));
    await expect(page.getByRole("heading", { name: "Data Engineering Intern" })).toBeVisible();
    // Every tab is rendered once and switched in the browser; assertions look at the visible one.
    const panel = page.locator("[data-panel]:visible");
    await expect(panel.getByText("Evidence gaps")).toBeVisible();
    await expect(panel.getByText("not generated yet")).toBeVisible();

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.getByRole("link", { name: "Résumé", exact: true }).click();
    await expect(panel.getByRole("button", { name: "Generate résumé" })).toBeVisible();
    await panel.getByRole("button", { name: "Start manual draft from master résumé" }).click();
    await expect(panel.getByText(/Résumé v1/)).toBeVisible();
    // All 3 panels visible simultaneously on desktop with zero horizontal overflow.
    await expect(panel.getByLabel("Résumé editor")).toBeVisible();
    await expect(panel.getByLabel("Live résumé preview")).toBeVisible();
    await expect(panel.getByLabel("ATS analysis and AI assistant")).toBeVisible();
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth);
    expect(overflow).toBe(false);

    // Resume Intelligence: one overall donut (withheld until a review runs), ATS + hiring-manager scores, readiness, AI assistant controls.
    await expect(panel.getByRole("heading", { name: /Résumé analysis · v1/ })).toBeVisible();
    await expect(panel.getByRole("img", { name: "Overall Resume Score: not available" })).toBeVisible();
    await expect(panel.getByText("ATS Compatibility", { exact: true }).first()).toBeVisible();
    await expect(panel.getByText("Hiring Manager Review", { exact: true }).first()).toBeVisible();
    await expect(panel.getByText(/Overall score withheld/)).toBeVisible();
    await expect(panel.getByText("Readiness", { exact: true })).toBeVisible();
    await expect(panel.getByRole("button", { name: "Run review" })).toBeVisible();
    // M12A: the panel says when reviews run on their own (only after requested AI changes).
    await expect(panel.getByText(/once automatically after each AI change you apply/)).toBeVisible();
    await expect(panel.getByRole("heading", { name: /Custom AI Assistant/ })).toBeVisible();
    await expect(panel.getByRole("button", { name: "Improve my bullets" })).toBeVisible();
    await panel.getByRole("button", { name: "Improve my bullets" }).click();
    await expect(panel.getByLabel("Ask AI to improve")).toHaveValue(/Strengthen accomplishment bullets/);
    await expect(panel.getByRole("button", { name: "Generate tailored proposal" })).toBeVisible();

    // Center preview renders text cleanly; switch to Modern Minimal and Compact Technical without losing content.
    await expect(panel.frameLocator('iframe[title="Résumé preview"]').getByText("Cut report generation time")).toBeVisible();
    await panel.getByRole("radio", { name: "Modern Minimal" }).click();
    await expect(panel.frameLocator('iframe[title="Résumé preview"]').getByText("Cut report generation time")).toBeVisible();
    await panel.getByRole("radio", { name: "Compact Technical" }).click();
    await expect(panel.frameLocator('iframe[title="Résumé preview"]').getByText("Cut report generation time")).toBeVisible();
    // Nothing ran on page load.
    await expect(page.getByText("Running")).toHaveCount(0);

    // Manual edit with an unsupported claim → new version, flagged; approval refused until confirmed.
    await panel.getByRole("button", { name: /Professional summary/ }).click();
    await panel.getByLabel("Summary (leave empty to omit)").fill("Student developer with 9 years of Kubernetes experience.");
    await panel.getByRole("button", { name: "Save as new version", exact: true }).click();
    await expect(panel.getByText(/Résumé v2/)).toBeVisible();
    await expect(panel.getByText(/Kubernetes is not in your skills|Kubernetes is marked/).first()).toBeVisible();
    await panel.getByRole("button", { name: "Approve this version", exact: true }).click();
    await expect(panel.getByRole("alert").filter({ hasText: /must be fixed or confirmed/ })).toBeVisible();

    // Fix it instead: restore v1 (undo) and approve.
    await panel.getByRole("button", { name: /Revision history/ }).click();
    await panel.getByRole("button", { name: "Restore as new version", exact: true }).first().click();
    await expect(panel.getByText(/Résumé v3/)).toBeVisible();
    const approveSubmit = panel.getByRole("button", { name: "Approve this version", exact: true });
    if (!(await approveSubmit.isVisible())) await panel.getByRole("button", { name: /Approve this version/ }).first().click();
    await approveSubmit.click();
    await expect(panel.getByRole("heading", { name: /Résumé v3/ }).getByText("Approved")).toBeVisible();

    // Export is queued for the worker (none runs in this test) and can be cancelled.
    await panel.getByRole("button", { name: "Export PDF and DOCX" }).click();
    await expect(page.getByText("PDF and DOCX export").first()).toBeVisible();
    await page.getByRole("button", { name: "Cancel" }).click();
    await page.reload();
    await expect(page.getByRole("button", { name: "Cancel" })).toHaveCount(0);

    // Manual submission pins the approved version.
    await page.getByRole("link", { name: "Apply & track" }).click();
    await expect(panel.getByRole("link", { name: /Open application page/ })).toHaveAttribute("href", "https://jobs.example.com/acme/1");
    await panel.getByRole("button", { name: "Record as submitted" }).click();
    await expect(panel.getByText(/Applied \d{4}-\d{2}-\d{2} with résumé v3/)).toBeVisible();
    await expect(panel.getByRole("button", { name: "Record as submitted" })).toHaveCount(0);

    await page.goto("/resumes");
    await expect(page.getByText("Tailored résumé versions")).toBeVisible();
    await expect(page.getByText("Submitted").first()).toBeVisible();
  });
});
