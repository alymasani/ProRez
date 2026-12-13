/**
 * Rehearsal of 20270125000000_ai_usage_telemetry on a throwaway loopback database (never production).
 * Creates prorez_tel_rehearsal on the TEST_DATABASE_URL server, applies every migration, checks the new columns and
 * indexes, row security and ownership keys, round-trips the Prisma client, rolls the migration back with the SQL below,
 * repeats the round trip on the rolled-back schema (= production today), re-applies, and drops the database.
 * Usage (from apps/web): node --env-file=.env node_modules/tsx/dist/cli.mjs scripts/telemetry-migration-rehearsal.mts
 */
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { PrismaPg } from "@prisma/adapter-pg";
import pg from "pg";
import { PrismaClient } from "../lib/generated/prisma/client";

const MIGRATION = "20270125000000_ai_usage_telemetry";
const base = new URL(process.env.TEST_DATABASE_URL ?? "");
if (!["127.0.0.1", "localhost"].includes(base.hostname)) throw new Error("Loopback test server only.");
const NAME = "prorez_tel_rehearsal";
const admin = new URL(base); admin.pathname = "/postgres";
const target = new URL(base); target.pathname = `/${NAME}`;
const prisma = (...args: string[]) => execFileSync(process.execPath, ["node_modules/prisma/build/index.js", ...args], { encoding: "utf8", env: { ...process.env, DATABASE_URL: target.toString(), DIRECT_URL: "" }, stdio: ["ignore", "pipe", "pipe"] });
const cols = [...readFileSync(`prisma/migrations/${MIGRATION}/migration.sql`, "utf8").matchAll(/ADD COLUMN IF NOT EXISTS "(\w+)"/g)].map((m) => m[1]);
/** The documented rollback: the two partial indexes, then the columns. No data depends on them (nothing writes them yet). */
const ROLLBACK = `DROP INDEX IF EXISTS "project_ai_usage_benchmark_idx"; DROP INDEX IF EXISTS "project_ai_usage_operation_created_idx";
ALTER TABLE "project_ai_usage" ${cols.map((c) => `DROP COLUMN IF EXISTS "${c}"`).join(", ")};`;
const out: Record<string, unknown> = { columnsInMigration: cols.length };

async function inspect(c: pg.Client) {
  const n = (await c.query("SELECT count(*)::int n FROM information_schema.columns WHERE table_name = 'project_ai_usage'")).rows[0].n;
  const added = (await c.query("SELECT count(*)::int n FROM information_schema.columns WHERE table_name = 'project_ai_usage' AND column_name = ANY($1)", [cols])).rows[0].n;
  const idx = (await c.query("SELECT indexname FROM pg_indexes WHERE tablename = 'project_ai_usage' ORDER BY 1")).rows.map((r) => r.indexname);
  const rls = (await c.query("SELECT relrowsecurity rls, relforcerowsecurity forced FROM pg_class WHERE relname = 'project_ai_usage'")).rows[0];
  const fks = (await c.query("SELECT pg_get_constraintdef(oid) def FROM pg_constraint WHERE conrelid = 'project_ai_usage'::regclass AND contype = 'f' ORDER BY 1")).rows.map((r) => r.def);
  return { columns: n, telemetryColumns: added, indexes: idx, rls, fks };
}
async function roundTrip(label: string) {
  const db = new PrismaClient({ adapter: new PrismaPg({ connectionString: target.toString() }) });
  try {
    const [u] = await db.$queryRawUnsafe<{ id: string }[]>("INSERT INTO app_users (auth_subject, role, email) VALUES ($1, 'owner', $2) RETURNING id", `tel-${label}`, `tel-${label}@example.test`);
    await db.projectAiUsage.create({ data: { userId: u.id, purpose: "rehearsal", provider: "codex", model: "gpt-6.3-astra", inputTokens: 1, outputTokens: 1, costUsd: 0 } });
    const read = await db.projectAiUsage.findFirst({ where: { userId: u.id } });
    return `${label}: create + read ok (${read ? "row found" : "missing"})`;
  } catch (e) { return `${label}: FAILED ${String((e as Error).message).split("\n").slice(-1)[0]}`; }
  finally { await db.$disconnect(); }
}

const a = new pg.Client({ connectionString: admin.toString() });
await a.connect();
await a.query(`DROP DATABASE IF EXISTS ${NAME}`);
await a.query(`CREATE DATABASE ${NAME}`);
try {
  out.deploy = prisma("migrate", "deploy").split("\n").filter((l) => /applied|All migrations/i.test(l));
  const c = new pg.Client({ connectionString: target.toString() });
  c.on("error", () => undefined);
  await c.connect();
  out.afterDeploy = await inspect(c);
  out.roundTripMigrated = await roundTrip("migrated");
  await c.query(ROLLBACK);
  // Prisma marks only failed migrations as rolled back; a manual rollback removes the history row so deploy re-applies it.
  await c.query("DELETE FROM _prisma_migrations WHERE migration_name = $1", [MIGRATION]);
  out.afterRollback = await inspect(c);
  out.roundTripRolledBack = await roundTrip("rolled-back");
  out.redeploy = prisma("migrate", "deploy").split("\n").filter((l) => /applied|All migrations/i.test(l));
  out.afterRedeploy = await inspect(c);
  out.status = prisma("migrate", "status").split("\n").filter((l) => /up to date|not yet been applied/i.test(l));
  await c.end();
} catch (e) {
  out.error = String((e as { stderr?: string }).stderr || (e as Error).message).slice(0, 1500);
} finally {
  await a.query(`DROP DATABASE IF EXISTS ${NAME} WITH (FORCE)`);
  await a.end();
}
console.log(JSON.stringify(out, null, 2));
