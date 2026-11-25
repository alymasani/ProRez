import { expect, test } from "@playwright/test";
import { DB_MODE, resetE2EDatabase } from "./db-reset";

test.describe("Milestone 4 persisted personal data", () => {
  test.skip(!DB_MODE, "Uses the disposable PostgreSQL browser-test database");
  test.skip(({ isMobile }) => isMobile, "Mutating flows run once on desktop.");
  test.beforeEach(() => resetE2EDatabase());
  test.afterEach(() => resetE2EDatabase());

  test("shares edited skills, private document history and notification preferences across browser sessions", async ({ page, browser, baseURL }) => {
    await page.goto("/skills");
    await page.getByText("Add a skill", { exact: true }).click();
    await page.getByLabel("Catalogue skill").selectOption("cpp");
    await page.getByRole("combobox", { name: "Verification", exact: true }).last().selectOption("user_confirmed");
    await page.getByRole("spinbutton", { name: "Self-assessed proficiency (1–5)" }).fill("3");
    await page.getByRole("button", { name: "Add skill", exact: true }).click();
    await expect(page.getByRole("heading", { name: "C++", exact: true })).toBeVisible();

    await page.goto("/documents");
    const first = page.locator("form").filter({ has: page.getByLabel("Document title") });
    await first.getByLabel("Document title").fill("Co-op resume");
    await first.getByLabel("File", { exact: true }).setInputFiles({ name: "resume.txt", mimeType: "text/plain", buffer: Buffer.from("Version one") });
    await first.getByRole("button", { name: "Upload document" }).click();
    await expect(page.getByRole("heading", { name: "Co-op resume" })).toBeVisible();
    const second = page.locator("form").filter({ has: page.getByRole("button", { name: "Upload version" }) });
    await second.getByLabel("File", { exact: true }).setInputFiles({ name: "resume.txt", mimeType: "text/plain", buffer: Buffer.from("Version two") });
    await second.getByRole("button", { name: "Upload version" }).click();
    await expect(page.getByRole("link", { name: /Version 2/ })).toBeVisible();

    const other = await browser.newContext({ baseURL, acceptDownloads: true });
    try {
      const session = await other.newPage();
      await session.goto("/skills");
      await expect(session.getByRole("heading", { name: "C++", exact: true })).toBeVisible();
      await session.goto("/documents");
      const link = session.getByRole("link", { name: /Version 1/ });
      const url = await link.getAttribute("href");
      const response = await session.request.get(url!);
      expect(await response.text()).toBe("Version one");
      await session.goto("/notifications");
      await session.getByLabel("Minimum relevance").fill("70");
      await session.getByRole("button", { name: "Save notification settings" }).click();
      await expect(session.getByRole("status")).toHaveText("Saved.");
      await page.goto("/notifications");
      await expect(page.getByLabel("Minimum relevance")).toHaveValue("70");
    } finally {
      await other.close();
    }
  });
});
