import { defineConfig } from "@playwright/test";

/**
 * M20 Stage 1 scan harness, offline (`npm run test:e2e:stage1`). Synthetic Greenhouse-, Lever- and Ashby-like pages are
 * served by Playwright routing on the real host names; every other request is refused. No server, database, extension
 * session or employer site is involved.
 */
export default defineConfig({
  testDir: "./e2e-stage1",
  testMatch: "*.spec.ts",
  workers: 1,
  timeout: 60_000,
  reporter: [["list"]],
  use: { headless: true, serviceWorkers: "block" },
});
