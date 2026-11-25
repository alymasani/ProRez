import "dotenv/config";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { closeSync, createReadStream, existsSync, openSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import pg from "pg";
import { createPrismaClient } from "../../lib/db/client";
import { createLocalStore, storeFromEnv } from "../../lib/documents/store";

const APP_SCHEMA = "public";
const env = process.env;
const loopback = (url: URL) => ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);

function target(name: string, restore = false) {
  const raw = env[name];
  if (!raw) throw new Error(`Set ${name} for this command.`);
  const url = new URL(raw);
  if (!["postgres:", "postgresql:"].includes(url.protocol)) throw new Error("Expected a PostgreSQL URL.");
  if (restore && (!loopback(url) || !url.pathname.endsWith("_restore"))) {
    throw new Error("A verification restore requires a loopback database ending in _restore.");
  }
  return url;
}

async function inventory(url: URL, dump?: (snapshot: string) => void) {
  const client = new pg.Client({ connectionString: url.href, connectionTimeoutMillis: 10_000 });
  await client.connect();
  try {
    await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
    const read = async (sql: string) => (await client.query(sql)).rows;
    const database = await read("SELECT current_setting('server_version') AS version, pg_database_size(current_database())::text AS size_bytes");
    const schemas = await read("SELECT nspname FROM pg_namespace WHERE nspname NOT LIKE 'pg_%' ORDER BY nspname");
    const extensions = await read("SELECT extname, extversion FROM pg_extension ORDER BY extname");
    const tables = await read("SELECT tablename, rowsecurity FROM pg_tables WHERE schemaname = 'public' ORDER BY tablename");
    const counts: Record<string, string> = {};
    for (const { tablename } of tables) counts[tablename] = (await read(`SELECT count(*)::text AS rows FROM public."${String(tablename).replaceAll('"', '""')}"`))[0].rows;
    const constraints = await read("SELECT c.relname, conname, convalidated, pg_get_constraintdef(k.oid, true) AS definition FROM pg_constraint k JOIN pg_class c ON c.oid = k.conrelid JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public' ORDER BY c.relname, conname");
    const indexes = await read("SELECT tablename, indexname, indexdef FROM pg_indexes WHERE schemaname = 'public' ORDER BY tablename,indexname");
    const sequences = await read("SELECT sequencename, last_value::text FROM pg_sequences WHERE schemaname = 'public' ORDER BY sequencename");
    const migrations = tables.some((t) => t.tablename === "_prisma_migrations")
      ? await read("SELECT migration_name, checksum, finished_at IS NOT NULL AS finished, rolled_back_at IS NOT NULL AS rolled_back FROM public._prisma_migrations ORDER BY migration_name") : [];
    if (dump) {
      const [{ snapshot }] = await read("SELECT pg_export_snapshot() AS snapshot");
      dump(snapshot);
    }
    await client.query("COMMIT");
    return { database, schemas, extensions, tables, counts, constraints, indexes, sequences, migrations };
  } finally {
    await client.end();
  }
}

function pgTool(tool: "pg_dump" | "pg_restore", url: URL, args: string[], file: string) {
  const binary = env.PROREZ_PG_BIN_DIR ? path.resolve(env.PROREZ_PG_BIN_DIR, tool) : tool;
  const { username, password, hostname, port, pathname, searchParams } = url;
  const container = env.PROREZ_PG_DOCKER_CONTAINER;
  if (container && (!loopback(url) || !/^[A-Za-z0-9][A-Za-z0-9_.-]*$/.test(container))) {
    throw new Error("The PostgreSQL Docker client requires a loopback database and a valid container name.");
  }
  const vars = {
    PGHOST: container ? "127.0.0.1" : hostname.replace(/^\[|\]$/g, ""),
    PGPORT: container ? "5432" : (port || "5432"), PGUSER: decodeURIComponent(username),
    PGPASSWORD: decodeURIComponent(password), PGDATABASE: decodeURIComponent(pathname.slice(1)),
    // A CA file in the URL (sslrootcert) means the server certificate is verified, as libpq does.
    PGSSLMODE: searchParams.get("sslmode") ?? (loopback(url) ? "prefer" : searchParams.get("sslrootcert") ? "verify-full" : "require"), PGCONNECT_TIMEOUT: "10",
    ...(searchParams.get("sslrootcert") ? { PGSSLROOTCERT: path.resolve(searchParams.get("sslrootcert")!) } : {}),
  };
  const dumping = tool === "pg_dump";
  const fd = dumping ? openSync(file, "wx", 0o600) : openSync(file, "r");
  try {
    const result = spawnSync(container ? "docker" : binary,
      container ? ["exec", "-i", ...Object.keys(vars).flatMap((key) => ["-e", key]), container, tool, ...args] : args,
      { stdio: dumping ? ["ignore", fd, "inherit"] : [fd, "inherit", "inherit"], env: { ...env, ...vars } });
    if (result.error || result.status !== 0) throw new Error(`${tool} failed. Check the client binary, connection and database output.`);
  } finally { closeSync(fd); }
}

/** Remote databases must be reached with a VERIFIED TLS connection (CA file + verify-full). */
function requireVerifiedTls(url: URL, name: string) {
  const ca = url.searchParams.get("sslrootcert");
  if (url.searchParams.get("sslmode") !== "verify-full" || !ca || !existsSync(ca)) {
    throw new Error(`${name} must include sslmode=verify-full and sslrootcert=<path to Supabase's CA certificate file>.`);
  }
}

/**
 * Supabase Data API hardening: browser roles (anon/authenticated) must reach nothing.
 * Idempotent. `check` only reports. Needs a direct/session connection, and a remote Supabase host.
 */
async function harden(url: URL, apply: boolean) {
  if (!/\.supabase\.(co|com)$/.test(url.hostname)) throw new Error("harden applies to Supabase databases only.");
  requireVerifiedTls(url, "DIRECT_URL");
  const client = new pg.Client({ connectionString: url.href, connectionTimeoutMillis: 10_000 });
  await client.connect();
  try {
    const roles = (await client.query("SELECT rolname FROM pg_roles WHERE rolname IN ('anon','authenticated')")).rows.map((r) => r.rolname as string);
    if (apply) {
      await client.query("BEGIN");
      await client.query('ALTER TABLE public."_prisma_migrations" ENABLE ROW LEVEL SECURITY');
      for (const role of roles) {
        await client.query(`REVOKE ALL ON ALL TABLES IN SCHEMA public FROM ${role}`);
        await client.query(`REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM ${role}`);
        await client.query(`REVOKE ALL ON ALL FUNCTIONS IN SCHEMA public FROM ${role}`);
        await client.query(`ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON TABLES FROM ${role}`);
        await client.query(`ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON SEQUENCES FROM ${role}`);
        await client.query(`ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON FUNCTIONS FROM ${role}`);
      }
      await client.query("COMMIT");
    }
    const noRls = (await client.query("SELECT tablename FROM pg_tables WHERE schemaname='public' AND NOT rowsecurity")).rows.map((r) => r.tablename);
    const exposed: string[] = [];
    for (const role of roles) {
      const rows = (await client.query("SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND c.relkind IN ('r','p','v') AND (has_table_privilege($1, c.oid, 'SELECT') OR has_table_privilege($1, c.oid, 'INSERT') OR has_table_privilege($1, c.oid, 'UPDATE') OR has_table_privilege($1, c.oid, 'DELETE'))", [role])).rows;
      exposed.push(...rows.map((r) => `${role}:${r.relname}`));
    }
    console.log(JSON.stringify({ browserRolesPresent: roles, tablesWithoutRowSecurity: noRls, tablesReachableByBrowserRoles: exposed }, null, 2));
    if (noRls.length || exposed.length) throw new Error(apply ? "Hardening did not remove all Data API exposure." : "Data API exposure found. Run harden --confirm.");
    console.log("Data API hardening verified: row security everywhere and no browser-role table privileges.");
  } finally {
    await client.end();
  }
}

async function checksum(file: string) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest("hex");
}

async function restore(url: URL, file: string) {
  const expected = JSON.parse(await readFile(`${file}.json`, "utf8")) as { sha256: string; snapshot: Awaited<ReturnType<typeof inventory>> };
  if (await checksum(file) !== expected.sha256) throw new Error("Backup hash does not match.");
  if ((await inventory(url)).tables.length) throw new Error("Restore target already has application tables. Use a fresh database.");
  pgTool("pg_restore", url, ["--dbname", decodeURIComponent(url.pathname.slice(1)), "--schema", APP_SCHEMA, "--no-owner", "--no-privileges", "--single-transaction", "--exit-on-error"], file);
  const actual = await inventory(url);
  for (const key of ["tables", "counts", "constraints", "indexes", "sequences", "migrations"] as const) {
    if (JSON.stringify(actual[key]) !== JSON.stringify(expected.snapshot[key])) throw new Error(`Restore verification failed for ${key}.`);
  }
  console.log("Restore verified against the backup inventory.");
}

async function copyStorage(dir: string, upload: boolean) {
  const url = target("DATABASE_URL");
  const prisma = createPrismaClient(url.href);
  const backup = createLocalStore(dir);
  const primary = storeFromEnv();
  const source = upload ? backup : primary;
  const dest = upload ? primary : backup;
  try {
    let cursor: string | undefined;
    for (;;) {
      const rows: { id: string; storageKey: string; mimeType: string; sha256: string }[] = await prisma.careerDocumentVersion.findMany({
        orderBy: { id: "asc" }, take: 100, ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
        select: { id: true, storageKey: true, mimeType: true, sha256: true },
      });
      for (const row of rows) {
        const hash = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
        const bytes = await source.get(row.storageKey);
        if (hash(bytes) !== row.sha256) throw new Error(`Checksum mismatch for document version ${row.id}.`);
        const existing = await dest.get(row.storageKey).catch((error: { code?: string; status?: number }) => {
          if (error.code === "ENOENT" || error.status === 404) return null;
          throw error;
        });
        if (existing) {
          if (hash(existing) !== row.sha256) throw new Error(`A different object already exists for version ${row.id}.`);
        } else {
          await dest.put(row.storageKey, bytes, row.mimeType);
          if (hash(await dest.get(row.storageKey)) !== row.sha256) throw new Error(`Copy verification failed for version ${row.id}.`);
        }
      }
      if (rows.length < 100) break;
      cursor = rows.at(-1)?.id;
    }
  } finally { await prisma.$disconnect(); }
  console.log("All document objects referenced by the database were verified.");
}

async function main() {
  const [command, arg, confirmation] = process.argv.slice(2);
  if (command === "inventory") {
    const data = await inventory(target(arg ?? "DATABASE_URL"));
    console.log(JSON.stringify(data, null, 2));
    return;
  }
  if (!arg) throw new Error("Usage: db:maintenance inventory | backup <new-directory> | restore-verify <dump> | cutover <dump> --confirm | harden <ENV_VAR> [--confirm] | storage-backup <directory> | storage-restore <directory> --confirm");
  if (command === "backup") {
    const url = target(env.DIRECT_URL ? "DIRECT_URL" : "DATABASE_URL");
    await mkdir(arg, { mode: 0o700 });
    const dump = path.join(arg, "prorez.dump");
    const snapshot = await inventory(url, (id) => pgTool("pg_dump", url,
      ["--schema", APP_SCHEMA, "--format", "custom", "--no-owner", "--no-privileges", "--snapshot", id], dump));
    await writeFile(`${dump}.json`, JSON.stringify({ snapshot, sha256: await checksum(dump) }, null, 2), { mode: 0o600, flag: "wx" });
  } else if (command === "restore-verify") {
    await restore(target("RESTORE_DATABASE_URL", true), arg);
  } else if (command === "cutover") {
    if (confirmation !== "--confirm" || env.PROREZ_WRITE_FREEZE !== "true") throw new Error("Cutover requires --confirm and PROREZ_WRITE_FREEZE=true.");
    const destination = target("CUTOVER_DATABASE_URL");
    if (!/\.supabase\.(co|com)$/.test(destination.hostname) || destination.port === "6543") throw new Error("Use a Supabase direct or session-pooler connection for cutover.");
    requireVerifiedTls(destination, "CUTOVER_DATABASE_URL");
    await restore(destination, arg);
  } else if (command === "harden") {
    // `harden <DIRECT_URL-variable-name> [--confirm]`; without --confirm it only checks.
    await harden(target(arg), confirmation === "--confirm");
  } else if (command === "storage-backup" || command === "storage-restore") {
    if (command === "storage-restore" && confirmation !== "--confirm") throw new Error("Storage restore requires --confirm.");
    await mkdir(arg, { recursive: true, mode: 0o700 });
    await copyStorage(arg, command === "storage-restore");
  } else throw new Error("Unknown maintenance command.");
}

void main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : "Maintenance failed.");
  process.exitCode = 1;
});
