import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  // Override default ignores of eslint-config-next.
  globalIgnores([
    // Default ignores of eslint-config-next:
    ".next/**",
    // Isolated test/dev build folders (PROREZ_NEXT_DIST_DIR, e.g. .next-render).
    ".next-*/**",
    "out/**",
    "build/**",
    "next-env.d.ts",
    // Generated Prisma client (npm run db:generate).
    "lib/generated/**",
    // M20 extension build output (scripts/m20/build-extension.mts).
    "extension/dist/**",
    // Owner-only private research scripts (git-ignored; never part of the app or its checks).
    "docs/**/private/**",
  ]),
]);

export default eslintConfig;
