import { expect, test } from "@playwright/test";

test("finds public links across the full Canadian career source directory", async ({ page }) => {
  await page.goto("/boards");

  await expect(page.getByRole("link", { name: "Browse career sources" })).toHaveAttribute("href", "#career-source-directory");
  await page.getByRole("link", { name: "Browse career sources" }).click();

  const directory = page.locator("#career-source-directory");
  await expect(directory.getByRole("heading", { name: "Canadian career source directory" })).toBeVisible();
  await expect(directory.locator("[aria-live=polite]")).toHaveText("Showing 1–12 of 387 sources");
  await directory.getByRole("button", { name: "Next" }).click();
  await expect(directory.locator("[aria-live=polite]")).toHaveText("Showing 13–24 of 387 sources");

  await directory.getByLabel("Coverage").selectOption({ label: "Calgary" });
  await expect(directory.locator("[aria-live=polite]")).toHaveText("Showing 1–12 of 58 sources");
  await directory.getByRole("searchbox", { name: "Find a career source" }).fill("Neo Financial");
  await expect(directory.getByRole("link", { name: "Neo Financial", exact: true })).toHaveAttribute("href", "https://jobs.ashbyhq.com/neofinancial");
  await expect(directory.getByText("Needs review", { exact: true })).toBeVisible();

  await directory.getByLabel("Coverage").selectOption({ label: "All sources" });
  await directory.getByRole("searchbox", { name: "Find a career source" }).fill("LinkedIn Jobs Canada");
  const link = directory.getByRole("link", { name: "LinkedIn Jobs Canada", exact: true });
  await expect(link).toHaveAttribute("href", "https://ca.linkedin.com/jobs");
  await expect(link).toHaveAttribute("rel", "noopener noreferrer");
  await expect(directory.getByText("Link only", { exact: true })).toBeVisible();
});
