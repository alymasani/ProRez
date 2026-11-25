import "dotenv/config";
import { defineConfig } from "prisma/config";

/**
 * Prisma CLI configuration. The CLI does not load `.env` on its own in Prisma 7,
 * hence `dotenv/config` above. DATABASE_URL is optional here so that commands
 * that need no database (`prisma generate`, `prisma validate`) work without one.
 */
const databaseUrl = process.env.DIRECT_URL?.trim() || process.env.DATABASE_URL || "";
const [area, command] = process.argv.slice(2);
if (databaseUrl && ((area === "migrate" && ["deploy", "dev", "reset"].includes(command)) ||
    (area === "db" && ["push", "seed"].includes(command)))) {
  const host = new URL(databaseUrl).hostname;
  if (!["localhost", "127.0.0.1", "[::1]"].includes(host) &&
      !(area === "migrate" && command === "deploy" && process.env.PROREZ_ALLOW_REMOTE_MIGRATIONS === "true")) {
    throw new Error("Remote schema writes require an explicit migrate deploy approval. Reset, seed and development migrations must use loopback.");
  }
}

export default defineConfig({
  schema: "prisma/schema.prisma",
  migrations: {
    path: "prisma/migrations",
    seed: "tsx prisma/seed.ts",
  },
  datasource: {
    url: databaseUrl,
  },
});
