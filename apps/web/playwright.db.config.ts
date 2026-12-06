import "dotenv/config";
import { tmpdir } from "node:os";
import path from "node:path";
import { defineConfig } from "@playwright/test";
import baseConfig from "./playwright.config";

const PORT = Number(process.env.E2E_DB_PORT ?? 3211);
const BASE_URL = `http://127.0.0.1:${PORT}`;

// Read by specs (inherited by worker processes) to enable database-only tests.
process.env.E2E_DATA_SOURCE = "database";

/**
 * Runs the e2e suite with pages reading from — and writing to — PostgreSQL.
 * Uses the dedicated E2E_DATABASE_URL (name must end in `_e2e`), which is
 * rebuilt and re-seeded before each persistence test, so development data is
 * never touched. Prerequisite: `npm run db:up`.
 *
 * Order matters (Milestone 3C fix): Playwright starts `webServer` and polls it
 * for readiness BEFORE globalSetup runs, so the e2e database is now rebuilt
 * and migrated inside the webServer command, before `next start` — the first
 * readiness request can no longer hit an un-migrated schema.
 */
export default defineConfig({
  ...baseConfig,
  // Persistence tests share one database, so run one test at a time.
  workers: 1,
  fullyParallel: false,
  use: { ...baseConfig.use, baseURL: BASE_URL },
  webServer: {
    command: `npx tsx scripts/reset-e2e-db.ts && npm run build && npx next start -H 127.0.0.1 -p ${PORT}`,
    url: BASE_URL,
    reuseExistingServer: false,
    timeout: 180_000,
    env: {
      PROREZ_DATA_SOURCE: "database",
      PROREZ_LOCAL_MUTATIONS: "enabled",
      PROREZ_AUTH_MODE: "local",
      PROREZ_STORAGE_BACKEND: "local",
      PROREZ_STORAGE_DIR: path.join(tmpdir(), `prorez-e2e-storage-${process.pid}`),
      PROREZ_TELEGRAM_ENABLED: "false",
      PROREZ_WRITE_FREEZE: "false",
      // Board syncs read recorded responses from e2e/fixtures/ats — never the network.
      PROREZ_ATS_TRANSPORT: "fixtures",
      PROREZ_STUDIO_SKIP_PROVIDER_CHECK: "1",
      PROREZ_INTEL_CONTEXTUAL_ATS: "0",
      // M16I: the DB e2e server reads approved structured evidence (a user with none sees exactly the legacy behaviour). Production default stays "legacy".
      PROREZ_INTEL_EVIDENCE: "structured",
      ...(process.env.PROREZ_NEXT_DIST_DIR ? { PROREZ_NEXT_DIST_DIR: process.env.PROREZ_NEXT_DIST_DIR } : {}),
      DATABASE_URL: process.env.E2E_DATABASE_URL ?? "",
    },
  },
});
