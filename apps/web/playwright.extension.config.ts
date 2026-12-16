import "dotenv/config";
import { tmpdir } from "node:os";
import path from "node:path";
import { defineConfig } from "@playwright/test";

/**
 * M20 extension end-to-end (`npx playwright test -c playwright.extension.config.ts`).
 * A Next.js DEV server in database mode on the disposable E2E_DATABASE_URL (name must end in _e2e; rebuilt first),
 * its own port and Next folder (.next-ext) so it never touches a running dev server, and the built extension loaded in
 * a Chromium persistent context. Employer pages are synthetic fixtures served by Playwright routing: no employer site
 * is contacted. Synthetic data only.
 */
const PORT = Number(process.env.E2E_EXTENSION_PORT ?? 3213);
export const STORAGE_DIR = path.join(tmpdir(), "prorez-e2e-extension-storage");
process.env.E2E_EXTENSION_BACKEND = `http://127.0.0.1:${PORT}`;
process.env.E2E_EXTENSION_STORAGE = STORAGE_DIR;

export default defineConfig({
  testDir: "./e2e-extension",
  testMatch: "*.spec.ts",
  workers: 1,
  fullyParallel: false,
  timeout: 180_000,
  reporter: [["list"]],
  use: { trace: "retain-on-failure" },
  webServer: {
    command: `npx tsx scripts/reset-e2e-db.ts && npx next dev -H 127.0.0.1 -p ${PORT}`,
    url: `http://127.0.0.1:${PORT}/login`,
    reuseExistingServer: false,
    timeout: 240_000,
    env: {
      PROREZ_DATA_SOURCE: "database",
      PROREZ_NEXT_DIST_DIR: ".next-ext",
      PROREZ_LOCAL_MUTATIONS: "enabled",
      PROREZ_AUTH_MODE: "local",
      PROREZ_STORAGE_BACKEND: "local",
      PROREZ_STORAGE_DIR: STORAGE_DIR,
      PROREZ_TELEGRAM_ENABLED: "false",
      PROREZ_WRITE_FREEZE: "false",
      PROREZ_ATS_TRANSPORT: "fixtures",
      PROREZ_EXTENSION_IDS: "bckkegajekbejppafailgbclppmfmbnl",
      PROREZ_M21_AUTHORIZED_APPLY: process.env.E2E_M21_AUTHORIZED_APPLY ?? "off",
      PROREZ_M21_AUTO_SUBMIT: process.env.E2E_M21_AUTO_SUBMIT ?? "off",
      PROREZ_M21_AUTO_SUBMIT_PROVIDERS: process.env.E2E_M21_AUTO_SUBMIT_PROVIDERS ?? "",
      DATABASE_URL: process.env.E2E_DATABASE_URL ?? "",
    },
  },
});
