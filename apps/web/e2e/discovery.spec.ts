import { mkdir, writeFile } from "node:fs/promises";
import { source } from "../lib/discovery/__fixtures__/career-manifest";
import { execFileSync } from "node:child_process";
import path from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { DB_MODE, resetE2EDatabase } from "./db-reset";

/** Rows of the Registered boards table (sync history rows also name employers). */
const boardRows = (page: Page) => page.getByRole("table", { name: "Registered boards" }).getByRole("row");

/**
 * Milestone 3C discovery, end to end on the isolated e2e database:
 * Common Crawl import → discovery run (recorded ATS + website responses, no
 * network) → auto-registration with ownership evidence → manual review in the UI.
 */
const appRoot = path.resolve(__dirname, "..");
function discovery(...args: string[]) {
  return execFileSync(path.join(appRoot, "node_modules", ".bin", process.platform === "win32" ? "tsx.cmd" : "tsx"), ["scripts/discovery.ts", ...args], {
    cwd: appRoot,
    env: {
      ...process.env,
      DATABASE_URL: process.env.E2E_DATABASE_URL ?? "",
      PROREZ_DATA_SOURCE: "database",
      PROREZ_ATS_TRANSPORT: "fixtures",
      PROREZ_DISCOVERY_SITE_FIXTURES: path.join(appRoot, "e2e", "fixtures", "discovery", "sites"),
      BRAVE_SEARCH_API_KEY: "",
      TAVILY_API_KEY: "",
    },
    encoding: "utf8",
  });
}

test.describe("board discovery (database mode)", () => {
  test.skip(!DB_MODE, "Requires database mode (npm run test:e2e:db)");
  test.skip(({ isMobile }) => isMobile, "Mutating flows run once, on desktop");
  test.beforeEach(() => resetE2EDatabase());
  test.afterEach(() => resetE2EDatabase());

  test("imports, verifies, auto-registers with evidence, and supports manual review", async ({ page }) => {
    const imported = discovery("import", "e2e/fixtures/discovery/import.jsonl");
    expect(imported).toMatch(/"newCandidates": 2/);

    await page.goto("/boards");
    const panel = page.getByRole("region", { name: "Board discovery" }).or(page.locator("[aria-labelledby=discovery-title]"));
    const candidates = page.getByRole("list", { name: "Discovery candidates" });
    await expect(candidates.getByText("Queued")).toHaveCount(2);

    const run = discovery("run");
    expect(run).toMatch(/"registered": 1/);
    expect(run).toMatch(/"pendingReview": 1/);

    await page.reload();
    // The verified board is registered, marked as discovered, and scheduled by the 3B worker rules.
    const boardRow = boardRows(page).filter({ hasText: "Harbourline" });
    await expect(boardRow).toContainText("Discovered");
    await expect(boardRow).toContainText("Scheduled");
    await expect(boardRow).toContainText("Verified site: harbourline-prorez-fixture.ca");
    await expect(boardRow.getByRole("button", { name: "Sync Harbourline Greenhouse board now" })).toBeEnabled();

    // The unverified board waits for review, with its evidence visible.
    await expect(panel).toContainText("Needs review");
    // Direct children only: evidence entries are nested list items.
    const row = (text: string) => candidates.locator(":scope > li").filter({ hasText: text });
    const aurora = row("prorez-demo-aurora");
    await expect(aurora).toContainText("Needs review");
    await aurora.getByText(/^Evidence \(/).click();
    await expect(aurora.getByRole("list", { name: /Evidence for/ })).toContainText("Provider API · validated");
    await expect(aurora.getByRole("list", { name: /Evidence for/ })).toContainText("Common Crawl · unvalidated");

    await page.getByRole("button", { name: /^All \(\d+\)$/ }).click();
    const harbour = row("Harbourline");
    await expect(harbour).toContainText("Registered");
    await harbour.getByText(/^Evidence \(/).click();
    await expect(harbour).toContainText("Company website link · validated");

    // Approve the pending candidate and check that its sync is scheduled.
    await page.getByRole("button", { name: /Needs attention/ }).click();
    await aurora.getByLabel(/Employer name for/).fill("Aurora Lattice");
    await aurora.getByRole("button", { name: /^Approve/ }).click();
    await expect(page.getByRole("status").filter({ hasText: "Registered Aurora Lattice" })).toBeVisible();
    await page.reload();
    await expect(boardRows(page).filter({ hasText: "Aurora Lattice" })).toContainText("Discovered");

    // Asking for a run records the request for the worker.
    await page.getByRole("button", { name: "Run discovery now" }).click();
    await expect(page.getByRole("status").filter({ hasText: "Discovery requested" })).toBeVisible();
  });

  test("reviews a manifest candidate from the Boards page with ownership and permission evidence", async ({ page }, testInfo) => {
    const boardUrl = "https://jobs.ashbyhq.com/prorez-demo-aurora";
    const employerDomain = "aurora-lattice-prorez-fixture.ca";
    const file = testInfo.outputPath("career-manifest.json");
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, JSON.stringify({
      manifest_version: "1.0", created_at: new Date().toISOString(), purpose: "Synthetic browser fixture",
      validation_policy: "Fixture only", sources: [source({
        source_id: "prorez-fixture-aurora", company_name: "Aurora Lattice", careers_url: boardUrl, ats_provider: "Ashby",
      })],
    }));
    expect(discovery("career-manifest", file, "--apply")).toMatch(/"newCandidates": 1/);

    await page.goto("/boards");
    const candidate = page.getByRole("list", { name: "Discovery candidates" }).locator(":scope > li").filter({ hasText: boardUrl });
    await candidate.getByText("Add optional ownership and access evidence", { exact: true }).click();
    await candidate.getByLabel("Official employer domain").fill("different-prorez-fixture.ca");
    await candidate.getByLabel("Official careers page URL").fill(`https://${employerDomain}/careers`);
    await candidate.getByLabel("Permission evidence URL").fill(`https://${employerDomain}/fixture-permission`);
    await candidate.getByLabel("Reviewer name").fill("Fixture reviewer");
    await candidate.getByLabel("What does the permission cover?").fill("Synthetic permission for this recorded test feed and posting descriptions.");
    await candidate.getByLabel(/I confirmed that the cited permission/).check();
    await candidate.getByRole("button", { name: "Verify and approve" }).click();
    await expect(page.getByRole("alert").filter({ hasText: "outside the verified employer domain" })).toBeVisible();
    await expect(boardRows(page).filter({ hasText: "Aurora Lattice" })).toHaveCount(0);

    await candidate.getByLabel("Official employer domain").fill(employerDomain);
    await candidate.getByRole("button", { name: "Verify and approve" }).click();
    await expect(page.getByRole("status").filter({ hasText: "Registered Aurora Lattice" })).toBeVisible();
    const board = boardRows(page).filter({ hasText: "Aurora Lattice" });
    await expect(board).toContainText("Scheduled");
    await expect(board).toContainText(employerDomain);
  });

  test("searches the approval queue and approves a manifest source without evidence", async ({ page }, testInfo) => {
    const boardUrl = "https://jobs.ashbyhq.com/prorez-demo-aurora";
    const file = testInfo.outputPath("career-manifest.json");
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, JSON.stringify({
      manifest_version: "1.0", created_at: new Date().toISOString(), purpose: "Synthetic browser fixture",
      validation_policy: "Fixture only", sources: [source({
        source_id: "prorez-fixture-aurora", company_name: "Aurora Lattice", careers_url: boardUrl, ats_provider: "Ashby",
      })],
    }));
    discovery("career-manifest", file, "--apply");
    await page.goto("/boards");
    const search = page.getByRole("searchbox", { name: "Search discovery candidates" });
    await search.fill("Aurora");
    await search.press("Enter");
    await expect(page).toHaveURL(/discoveryQ=Aurora/);
    const candidate = page.getByRole("list", { name: "Discovery candidates" }).locator(":scope > li").filter({ hasText: boardUrl });
    await candidate.getByRole("button", { name: "Approve Aurora Lattice (Ashby)", exact: true }).click();
    await expect(page.getByRole("status").filter({ hasText: "Registered Aurora Lattice" })).toBeVisible();

    const board = boardRows(page).filter({ hasText: "Aurora Lattice" });
    await board.getByRole("button", { name: "Sync Aurora Lattice Ashby board now" }).click();
    await expect(page.getByText(/Synced Aurora Lattice: 1 published, 1 eligible, 1 new/)).toBeVisible();
  });

  test("approves eligible directory entries without importing the manifest first", async ({ page }) => {
    await page.goto("/boards?discoveryQ=careers.atco.com");
    const queue = page.getByRole("list", { name: "Discovery candidates" });
    await queue.getByRole("button", { name: "Approve ATCO", exact: true }).click();
    await expect(page.getByRole("status").filter({ hasText: "Registered ATCO" })).toBeVisible();
    await expect(boardRows(page).filter({ hasText: "ATCO" })).toContainText("Scheduled");

    await page.goto("/boards?discoveryQ=Absorb");
    await queue.getByRole("button", { name: "Approve Absorb Software", exact: true }).click();
    await expect(boardRows(page).filter({ hasText: "Absorb Software" })).toContainText("Scheduled");
  });

  test("finds an unqueued manifest entry in discovery search", async ({ page }) => {
    await page.goto("/boards");
    const search = page.getByRole("searchbox", { name: "Search discovery candidates" });
    await search.fill("Borrowell");
    await search.press("Enter");
    const row = page.getByRole("list", { name: "Discovery candidates" }).locator(":scope > li").filter({ hasText: "Borrowell" });
    await expect(row.getByText("Discovery status: Link only", { exact: true })).toBeVisible();
    await expect(row.getByRole("link", { name: "Open career source" })).toHaveAttribute("href", "https://apply.workable.com/borrowell");
    await expect(row.getByRole("button", { name: /Approve/ })).toHaveCount(0);
  });
});

test.describe("board discovery (fixture mode)", () => {
  test.skip(DB_MODE, "Fixture mode only");
  test("is not shown for demo data", async ({ page }) => {
    await page.goto("/boards");
    await expect(page.getByRole("heading", { name: "Employer boards", level: 1 })).toBeVisible();
    await expect(page.getByText("Board discovery")).toHaveCount(0);
  });
});
