import { expect, test, type Page } from "@playwright/test";
import pg from "pg";
import { DB_MODE, resetE2EDatabase } from "./db-reset";

/**
 * Employer Boards layout and pagination (docs/BOARD_RELIABILITY_AUDIT.md):
 * 10 rows per page, independent page parameters, and no page-level horizontal
 * overflow at desktop, narrow desktop, tablet and phone widths.
 */
async function pageOverflow(page: Page) {
  return page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
}

test.describe("employer boards layout", () => {
  test.skip(!DB_MODE, "Requires database mode (npm run test:e2e:db)");
  test.skip(({ isMobile }) => isMobile, "Widths are set explicitly below");

  test.beforeAll(async () => {
    resetE2EDatabase();
    // 14 extra boards with long names so the registry spans two pages.
    const client = new pg.Client({ connectionString: process.env.E2E_DATABASE_URL });
    await client.connect();
    for (let i = 0; i < 14; i++) {
      const token = `layout-board-${String(i).padStart(2, "0")}`;
      await client.query(
        `INSERT INTO employer_boards (id, provider, employer_name, board_token, board_url, enabled, updated_at)
         VALUES (gen_random_uuid(), 'greenhouse', $1, $2, $3, false, now())`,
        [`Zz Layout Employer ${String(i).padStart(2, "0")} With An Exceptionally Long Legal Name Incorporated Holdings`, token, `https://job-boards.greenhouse.io/${token}`],
      );
    }
    await client.end();
  });

  test("pages boards ten at a time without resetting sync history", async ({ page }) => {
    await page.goto("/boards?runsPage=1");
    const pager = page.getByRole("navigation", { name: "Registered board pages" });
    await expect(pager).toContainText(/Showing 1–10 of \d+ boards · Page 1 of 2/);
    const table = page.getByRole("table", { name: "Registered boards" });
    await expect(table.locator("tbody > tr")).toHaveCount(10);
    await expect(pager.getByText("Previous")).toHaveAttribute("aria-disabled", "true");

    await pager.getByRole("link", { name: "Next" }).click();
    await expect(page).toHaveURL(/boardsPage=2/);
    await expect(page).toHaveURL(/runsPage=1/);
    await expect(pager).toContainText(/Showing 11–\d+ of \d+ boards · Page 2 of 2/);
    await expect(table).toContainText("Zz Layout Employer 13");
    await expect(pager.getByText("Next")).toHaveAttribute("aria-disabled", "true");

    // A page past the end is clamped to the last page.
    await page.goto("/boards?boardsPage=99");
    await expect(pager).toContainText("Page 2 of 2");
  });

  for (const width of [1440, 1280, 1024, 768, 390]) {
    test(`no page-level horizontal overflow at ${width}px`, async ({ page }) => {
      await page.setViewportSize({ width, height: 900 });
      await page.goto("/boards?boardsPage=2");
      await expect(page.getByRole("navigation", { name: "Registered board pages" })).toBeVisible();
      expect(await pageOverflow(page)).toBeLessThanOrEqual(0);
      if (width >= 1280) {
        const table = page.getByRole("table", { name: "Registered boards" });
        const fits = await table.evaluate((t) => t.scrollWidth <= (t.parentElement?.clientWidth ?? 0) + 1);
        expect(fits).toBe(true);
        // Long names are truncated with the full text available as a tooltip.
        await expect(table.getByTitle(/Zz Layout Employer 13 With An Exceptionally Long/)).toBeVisible();
      } else {
        await expect(page.getByRole("list", { name: "Registered boards" })).toBeVisible();
      }
    });
  }
});
