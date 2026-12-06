import { createHash } from "node:crypto";
import { expect, test } from "@playwright/test";
import pg from "pg";
import { DB_MODE, resetE2EDatabase } from "./db-reset";

/**
 * M16I: approved structured evidence appears in the Resume Studio with its provenance (involvement, ownership, verification, metrics, sources),
 * a confidential or unapproved contribution never appears, and legacy bullets show no provenance. Synthetic evidence only; no AI call.
 * Requires PROREZ_INTEL_EVIDENCE=structured on the server (set in playwright.db.config.ts).
 */
const JOB_ID = "job-e2e-m16i-0001";
const OWNER = "00000000-0000-0000-0000-000000000001";
const sha = (s: string) => createHash("sha256").update(s).digest("hex");
const GOOD = "Built a Kafka ingestion pipeline for plant telemetry";
const SECRET = "Built a confidential-client scheduler for MARK-CONFIDENTIAL";

async function seed() {
  resetE2EDatabase();
  const c = new pg.Client({ connectionString: process.env.E2E_DATABASE_URL });
  await c.connect();
  await c.query(
    `INSERT INTO job_postings (id, dedupe_key, company, title, job_type, first_discovered_at, primary_source_id, description, posting_url, updated_at)
     VALUES ($1, 'acme|m16i|e2e', 'Acme Analytics', 'Data Engineering Intern', 'internship', now(), 'src-company-site', 'Requirements: Python and Kafka. You will build ingestion pipelines.', 'https://jobs.example.com/acme/m16i', now())`, [JOB_ID]);
  await c.query(`INSERT INTO master_resumes (user_id, full_name, email, phone, location) VALUES ($1, 'Sam Rivera', 'sam@example.com', '+1 403 555 0100', 'Calgary, AB')`, [OWNER]);
  await c.query(`INSERT INTO skills (id, name, category) VALUES ('kafka', 'Kafka', 'data') ON CONFLICT DO NOTHING`);
  const exp = await c.query(`INSERT INTO experiences (user_id, kind, title, organization, role, location, start_date, end_date, technologies, achievements, source) VALUES ($1, 'employment', 'Software Developer Intern', 'Northwind Energy', 'Software Developer Intern', 'Calgary, AB', '2025-05-01', '2025-08-31', ARRAY['Python'], ARRAY[]::text[], 'manual') RETURNING id`, [OWNER]);
  const expId = exp.rows[0].id as string;
  await c.query(`INSERT INTO resume_accomplishments (user_id, experience_id, text, verification, position) VALUES ($1, $2, 'Cut report generation time from 2 minutes to 15 seconds by rewriting Python ETL jobs', 'verified', 0)`, [OWNER, expId]);
  await c.query(`INSERT INTO experiences (user_id, kind, title, organization, start_date, end_date, source) VALUES ($1, 'education', 'BSc Software Engineering', 'Example University', '2022-09-01', '2027-05-31', 'manual')`, [OWNER]);
  const repo = await c.query(`INSERT INTO repositories (user_id, github_repo_id, owner, name, visibility, experience_id, disclosure) VALUES ($1, 424242, 'o', 'telemetry', 'public', $2, 'allowed') RETURNING id`, [OWNER, expId]);
  for (const [text, disclosure] of [[GOOD, "public"], [SECRET, "confidential"]] as const) {
    const k = await c.query(`INSERT INTO contributions (user_id, experience_id, title, origin, state, ownership, involvement, implementation_status, disclosure, source_status, canonical_text, detail) VALUES ($1, $2, $3, 'owner_entered', 'approved', 'owner_confirmed', 'implemented', 'implemented', $4, 'current', $5, $6) RETURNING id`, [OWNER, expId, text.slice(0, 30), disclosure, text, JSON.stringify({ mechanism: "consumer-group rebalancing" })]);
    const cl = await c.query(`INSERT INTO evidence_claims (user_id, contribution_id, claim_type, statement, statement_hash, verification, verified_by, limitations) VALUES ($1, $2, 'action', $3, $4, 'approved', 'owner', ARRAY[]::text[]) RETURNING id`, [OWNER, k.rows[0].id, text, sha(text)]);
    if (disclosure === "public") {
      await c.query(`INSERT INTO evidence_metrics (user_id, claim_id, name, unit, baseline_low, baseline_high, result_low, result_high, qualifier, original_text, attribution) VALUES ($1, $2, 'throughput', 'events/s', 1000, 1000, 5000, 5000, 'exact', '1k to 5k events/s', 'personal')`, [OWNER, cl.rows[0].id]);
      await c.query(`INSERT INTO contribution_skills (user_id, contribution_id, skill_id, role, level) VALUES ($1, $2, 'kafka', 'library', 'direct')`, [OWNER, k.rows[0].id]);
      const src = await c.query(`INSERT INTO evidence_sources (user_id, kind, repository_id, commit_sha, path, content_hash, trust, source_key) VALUES ($1, 'file', $3, $4, 'src/ingest.ts', $2, 'deterministic', 'k1') RETURNING id`, [OWNER, sha("src/ingest.ts"), repo.rows[0].id, "a".repeat(40)]);
      await c.query(`INSERT INTO claim_sources (user_id, claim_id, source_id, role) VALUES ($1, $2, $3, 'supports')`, [OWNER, cl.rows[0].id, src.rows[0].id]);
    }
  }
  await c.end();
}

test.describe("M16I Studio provenance", () => {
  test.skip(!DB_MODE, "Requires database mode (playwright.db.config.ts)");
  test.skip(({ isMobile }) => isMobile, "Runs once on desktop");
  test.describe.configure({ timeout: 90_000 });
  test.beforeEach(seed);

  test("a draft from the master record shows provenance for approved structured evidence only", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`/jobs/${JOB_ID}`);
    await page.getByRole("button", { name: "Prepare application" }).click();
    await page.getByRole("link", { name: "Résumé", exact: true }).click();
    const panel = page.locator("[data-panel]:visible");
    await panel.getByRole("button", { name: "Start manual draft from master résumé" }).click();
    await expect(panel.getByRole("heading", { name: /Résumé v1/ })).toBeVisible({ timeout: 30_000 });
    const prov = panel.getByTestId("bullet-provenance");
    await expect(prov).toHaveCount(1);
    await expect(prov.first()).toContainText("owner approved");
    await expect(prov.first()).toContainText("implemented");
    await expect(prov.first()).toContainText("1k to 5k events/s");
    await expect(prov.first()).toContainText("ingest.ts");
    await expect(panel.locator("textarea").filter({ hasText: GOOD })).toHaveCount(1);
    await expect(page.getByText("MARK-CONFIDENTIAL")).toHaveCount(0);
    await expect(panel.locator("textarea").filter({ hasText: "Cut report generation time" })).toHaveCount(1); // legacy bullet, no provenance
  });
});
