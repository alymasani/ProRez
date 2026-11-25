import { expect, test } from "@playwright/test";
import pg from "pg";
import { DB_MODE, resetE2EDatabase } from "./db-reset";

/**
 * Milestone 5 Project Builder in the browser (database mode, local planner, no AI or GitHub calls):
 * job page → gap analysis → proposals → select → blueprint → approval gate, plus layout checks.
 */
const JOB_ID = "job-e2e-builder-0001";

test.describe("AI Project Builder", () => {
  test.skip(!DB_MODE, "Requires database mode (npm run test:e2e:db)");
  test.skip(({ isMobile }) => isMobile, "Mutating flow runs once, on desktop");

  test.beforeEach(async () => {
    resetE2EDatabase();
    const c = new pg.Client({ connectionString: process.env.E2E_DATABASE_URL });
    await c.connect();
    await c.query(
      `INSERT INTO job_postings (id, dedupe_key, company, title, job_type, first_discovered_at, primary_source_id, description, updated_at)
       VALUES ($1, $2, 'Northwind Systems', 'Backend Developer Intern', 'internship', now(), 'src-company-site', $3, now())`,
      [JOB_ID, "northwind|backend|e2e", "Requirements:\nExperience building REST APIs with TypeScript and Node.js is required.\nMust understand networking and HTTP.\nAutomated testing and CI/CD required.\nPreferred: Docker and Kubernetes.\nBachelor's degree required."],
    );
    await c.end();
  });

  test("plans a project from a real job and enforces approval before building", async ({ page }) => {
    await page.goto(`/jobs/${JOB_ID}`);
    await page.getByRole("button", { name: "Build project for this job" }).click();
    await expect(page).toHaveURL(/\/projects\/builder\/[0-9a-f-]{36}$/);
    await expect(page.getByText("1 · Skill-gap analysis")).toBeVisible();
    await expect(page.getByText("Not addressable by a project")).toBeVisible(); // degree requirement
    // No AI call or proposal happens on page load.
    await expect(page.getByRole("table", { name: "Proposal comparison" })).toHaveCount(0);

    await page.getByRole("button", { name: "Generate proposals (local planner)" }).click();
    const comparison = page.getByRole("table", { name: "Proposal comparison" });
    await expect(comparison.locator("tbody tr")).toHaveCount(3);
    await page.getByRole("button", { name: "Select" }).first().click();
    await expect(page.getByText("Proposal selected")).toBeVisible();

    await page.getByRole("button", { name: "Generate blueprint (local)" }).click();
    await expect(page.getByText(/Version 1 · draft · local/)).toBeVisible();
    await expect(page.getByRole("button", { name: "Start build" })).toHaveCount(0); // not approved yet
    await page.getByRole("button", { name: "Request approval" }).click();
    await expect(page.getByRole("button", { name: "Approve blueprint (immutable)" })).toBeVisible();

    // Approval needs every confirmation: submitting without them is refused by the browser and server.
    await page.getByLabel("GitHub owner").fill("octo-owner");
    for (const label of [/I approve the project concept/, /I approve the technologies/, /External services/, /Allow the local coding agent/]) await page.getByLabel(label).check();
    const registry = page.getByLabel(/Allow package-registry network access/);
    if (await registry.count()) await registry.check();
    await page.getByRole("button", { name: "Approve blueprint (immutable)" }).click();
    await expect(page.getByRole("button", { name: "Start build" })).toBeVisible();
    await expect(page.getByText(/Version 1 · approved/)).toBeVisible();
    // Publication is not offered before a reviewed build exists.
    await expect(page.getByText("5 · GitHub publication")).toHaveCount(0);

    await page.goto("/projects/builder");
    await expect(page.getByRole("list", { name: "Approved" })).toContainText("Backend Developer Intern");
  });

  for (const width of [1440, 390]) {
    test(`builder pages have no horizontal page overflow at ${width}px`, async ({ page }) => {
      await page.setViewportSize({ width, height: 900 });
      await page.goto(`/jobs/${JOB_ID}`);
      await page.getByRole("button", { name: "Build project for this job" }).click();
      await page.getByRole("button", { name: "Generate proposals (local planner)" }).click();
      await expect(page.getByRole("table", { name: "Proposal comparison" })).toBeVisible();
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      expect(overflow).toBeLessThanOrEqual(0);
    });
  }
});
