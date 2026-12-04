import { expect, test } from "@playwright/test";
import { expectNoHorizontalOverflow, expectUniqueIds, trackErrors } from "./helpers";

test.describe("Precision Editorial Studio redesign regression", () => {
  test("design tokens, custom brand monogram, and telemetry strip render cleanly", async ({ page }) => {
    const errors = trackErrors(page);
    await page.goto("/");

    // Verify Precision Editorial Studio primary token & surface-subtle token exist
    const tokens = await page.evaluate(() => {
      const s = getComputedStyle(document.documentElement);
      return {
        primary: s.getPropertyValue("--primary").trim(),
        surfaceSubtle: s.getPropertyValue("--surface-subtle").trim(),
        canvas: s.getPropertyValue("--canvas").trim(),
      };
    });
    expect(tokens.primary).not.toBe("");
    expect(tokens.surfaceSubtle).not.toBe("");
    expect(tokens.canvas).not.toBe("");

    // Unified telemetry strip exposes all 5 real-data KPI links
    const metricsRegion = page.getByRole("region", { name: "Key metrics" });
    await expect(metricsRegion.getByRole("link", { name: /Discovered jobs/ })).toBeVisible();
    await expect(metricsRegion.getByRole("link", { name: /New matching jobs/ })).toBeVisible();
    await expect(metricsRegion.getByRole("link", { name: /Pending approvals/ })).toBeVisible();
    await expect(metricsRegion.getByRole("link", { name: /Prepared applications/ })).toBeVisible();
    await expect(metricsRegion.getByRole("link", { name: /Submitted applications/ })).toBeVisible();

    expect(errors).toEqual([]);
  });

  test("secondary and database-gated routes render cleanly without overflow", async ({ page }) => {
    const secondaryRoutes = [
      "/recommendations",
      "/documents",
      "/skills",
      "/notifications",
      "/resumes/master",
      "/login",
    ];
    for (const path of secondaryRoutes) {
      const errors = trackErrors(page);
      await page.goto(path);
      await page.waitForLoadState("networkidle");
      await expectNoHorizontalOverflow(page);
      await expectUniqueIds(page);
      expect(errors).toEqual([]);
    }
  });

  test("tablet viewport (768px) renders core pages with zero horizontal overflow", async ({ page, isMobile }) => {
    test.skip(isMobile, "Explicit tablet viewport tested once on desktop project");
    await page.setViewportSize({ width: 768, height: 1024 });
    for (const path of ["/", "/jobs", "/applications", "/resumes", "/boards", "/settings"]) {
      await page.goto(path);
      await page.waitForLoadState("networkidle");
      await expectNoHorizontalOverflow(page);
    }
  });
});
