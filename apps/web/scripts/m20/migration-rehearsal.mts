/**
 * M20 migration rehearsal on a throwaway local database (never production): creates prorez_m20_rehearsal on the
 * TEST_DATABASE_URL server (loopback only), applies every migration, checks the M20 objects, cross-user and lineage
 * integrity and row security, verifies no schema drift, rolls M20 back with the documented SQL, re-applies it, and
 * drops the database. Usage: npx tsx scripts/m20/migration-rehearsal.mts
 */
import "dotenv/config";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import pg from "pg";

const base = new URL(process.env.TEST_DATABASE_URL ?? "");
if (!["127.0.0.1", "localhost"].includes(base.hostname)) throw new Error("Loopback test server only.");
const NAME = "prorez_m20_rehearsal";
const admin = new URL(base); admin.pathname = "/postgres";
const target = new URL(base); target.pathname = `/${NAME}`;
const prisma = (...args: string[]) => execFileSync(process.execPath, ["node_modules/prisma/build/index.js", ...args], { encoding: "utf8", env: { ...process.env, DATABASE_URL: target.toString(), DIRECT_URL: "" }, stdio: ["ignore", "pipe", "pipe"] });
const out: Record<string, unknown> = {};

async function q<T = Record<string, unknown>>(c: pg.Client, sql: string, params: unknown[] = []) { return (await c.query(sql, params)).rows as T[]; }
async function inspect(c: pg.Client) {
  const tables = ["extension_devices", "autofill_sessions", "answer_bank_entries", "answer_bank_revisions"];
  const present = await q<{ relname: string; relrowsecurity: boolean }>(c, "SELECT relname, relrowsecurity FROM pg_class WHERE relname = ANY($1) AND relkind = 'r' ORDER BY relname", [tables]);
  const fks = await q<{ conname: string; def: string }>(c, "SELECT conname, pg_get_constraintdef(oid) AS def FROM pg_constraint WHERE contype = 'f' AND conrelid::regclass::text = ANY($1) ORDER BY conname", [tables]);
  const events = await q<{ v: string }>(c, "SELECT unnest(enum_range(NULL::application_event_type))::text AS v");
  return { tables: present, fks: fks.map((f) => `${f.conname}: ${f.def}`), autofillEvents: events.map((e) => e.v).filter((v) => v.startsWith("autofill_")) };
}

const a = new pg.Client({ connectionString: admin.toString() });
await a.connect();
await a.query(`DROP DATABASE IF EXISTS ${NAME}`);
await a.query(`CREATE DATABASE ${NAME}`);
try {
  out.deploy = prisma("migrate", "deploy").split("\n").filter((l) => /applied|migrations found|All migrations/i.test(l));
  out.status = prisma("migrate", "status").split("\n").filter((l) => /up to date|not yet been applied|following migration/i.test(l));
  try { prisma("migrate", "diff", "--from-config-datasource", "--to-schema", "prisma/schema.prisma", "--exit-code"); out.drift = "none"; }
  catch (e) { out.drift = `DRIFT: ${String((e as { stdout?: string }).stdout ?? e).slice(0, 1500)}`; }
  const c = new pg.Client({ connectionString: target.toString() });
  c.on("error", () => undefined);
  await c.connect();
  out.afterDeploy = await inspect(c);
  // Integrity probes (synthetic rows inside a transaction that is rolled back).
  await c.query("BEGIN");
  const [u1] = await q<{ id: string }>(c, "INSERT INTO app_users (auth_subject, role, email) VALUES ('rh-1', 'owner', 'rh1@example.test') RETURNING id");
  const [u2] = await q<{ id: string }>(c, "INSERT INTO app_users (auth_subject, role, email) VALUES ('rh-2', 'owner', 'rh2@example.test') RETURNING id");
  const [d1] = await q<{ id: string }>(c, "INSERT INTO extension_devices (user_id, status) VALUES ($1, 'active') RETURNING id", [u1.id]);
  const probe = async (label: string, sql: string, params: unknown[]) => {
    await c.query("SAVEPOINT p");
    try { await c.query(sql, params); await c.query("RELEASE SAVEPOINT p"); return `${label}: ACCEPTED`; }
    catch (e) { await c.query("ROLLBACK TO SAVEPOINT p"); return `${label}: refused (${(e as { code?: string }).code} ${String((e as Error).message).slice(0, 90)})`; }
  };
  const [e1] = await q<{ id: string }>(c, "INSERT INTO answer_bank_entries (user_id, intent, question_original, question_normalized, answer_type) VALUES ($1, 'custom', 'Q', 'q', 'text') RETURNING id", [u1.id]);
  out.integrity = [
    await probe("revision of user 1's answer recorded under user 2", "INSERT INTO answer_bank_revisions (entry_id, user_id, version, change, snapshot) VALUES ($1, $2, 1, 'created', '{}')", [e1.id, u2.id]),
    await probe("revision under the same owner", "INSERT INTO answer_bank_revisions (entry_id, user_id, version, change, snapshot) VALUES ($1, $2, 1, 'created', '{}')", [e1.id, u1.id]),
    await probe("session of user 2 on user 1's device", "INSERT INTO autofill_sessions (user_id, device_id, package_id, application_id, job_id, package_revision, approved_resume_id, approved_resume_hash, provider, board_token, posting_id, allowed_origin, allowed_path_prefix, expires_at) VALUES ($1, $2, gen_random_uuid(), 'app-x', 'job-x', 1, 'r', 'h', 'greenhouse', 'b', 'p', 'o', '/p', now())", [u2.id, d1.id]),
    await probe("session pointing at a missing application/job/package", "INSERT INTO autofill_sessions (user_id, device_id, package_id, application_id, job_id, package_revision, approved_resume_id, approved_resume_hash, provider, board_token, posting_id, allowed_origin, allowed_path_prefix, expires_at) VALUES ($1, $2, gen_random_uuid(), 'app-x', 'job-x', 1, 'r', 'h', 'greenhouse', 'b', 'p', 'o', '/p', now())", [u1.id, d1.id]),
    await probe("job-scoped answer without a job", "INSERT INTO answer_bank_entries (user_id, intent, question_original, question_normalized, answer_type, scope) VALUES ($1, 'custom', 'Q', 'q', 'text', 'job')", [u1.id]),
    await probe("confirmed answer without confirmation time", "INSERT INTO answer_bank_entries (user_id, intent, question_original, question_normalized, answer_type, status, answer) VALUES ($1, 'custom', 'Q', 'q', 'text', 'confirmed', '{\"value\":1}')", [u1.id]),
    await probe("device status outside the allowed set", "INSERT INTO extension_devices (user_id, status) VALUES ($1, 'admin')", [u1.id]),
  ];
  await c.query("ROLLBACK");
  // Rollback exactly as documented in the migration header, then re-apply.
  const header = readFileSync("prisma/migrations/20270120000000_m20_autofill/migration.sql", "utf8").split("\n").filter((l) => /^--\s+(DROP|DELETE)/.test(l)).map((l) => l.replace(/^--\s+/, ""));
  for (const stmt of header.join(" ").split(";").map((x) => x.trim()).filter(Boolean)) await c.query(stmt);
  out.afterRollback = await inspect(c);
  // `migrate status` exits non-zero while a migration is pending: that is the expected state here.
  try { out.statusAfterRollback = prisma("migrate", "status"); } catch (e) { out.statusAfterRollback = String((e as { stdout?: string }).stdout ?? "").split("\n").filter((l) => /not yet been applied|20270120000000/i.test(l)); }
  await c.end();
  out.redeploy = prisma("migrate", "deploy").split("\n").filter((l) => /applied|All migrations/i.test(l));
  const c2 = new pg.Client({ connectionString: target.toString() });
  c2.on("error", () => undefined);
  await c2.connect();
  out.afterRedeploy = await inspect(c2);
  await c2.end();
  try { prisma("migrate", "diff", "--from-config-datasource", "--to-schema", "prisma/schema.prisma", "--exit-code"); out.driftAfterRedeploy = "none"; }
  catch (e) { out.driftAfterRedeploy = `DRIFT: ${String((e as { stdout?: string }).stdout ?? e).slice(0, 800)}`; }
} catch (e) {
  out.error = String((e as { stderr?: string }).stderr ?? (e as Error).stack ?? e).slice(0, 2000);
} finally {
  console.log(JSON.stringify(out, null, 1));
  await a.query(`DROP DATABASE IF EXISTS ${NAME} WITH (FORCE)`);
  await a.end();
}
