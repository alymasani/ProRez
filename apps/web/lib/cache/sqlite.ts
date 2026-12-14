/**
 * Persistent, rebuildable local SQLite foundation using Node's built-in `node:sqlite`
 * (`DatabaseSync`, SQLite 3.54+ on Node 26) in WAL mode (M20.1C/D).
 *
 * Disabled by default (`PROREZ_LOCAL_CACHE_ENABLED=true` to opt in).
 * - Never stores local DB files inside the Git repository.
 * - Isolates each (database host, port, database name, user) workspace into its own directory.
 * - NEVER unlinks or renames over an active SQLite file while another process may hold an
 *   open connection (critical on Windows WAL):
 *     * Schema/cache refreshes rebuild transactionally IN-PLACE (`BEGIN IMMEDIATE ... COMMIT`).
 *     * Genuine file corruption (`SQLITE_CORRUPT`) rolls forward to a new generation file
 *       (`evidence-cache-g<N+1>.sqlite`) via an atomic pointer file (`current-gen.json`),
 *       leaving old generations untouched for any open readers to finish cleanly.
 * - Supabase PostgreSQL remains the sole authoritative source of truth.
 */
import { createHash, randomBytes } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { homedir, tmpdir } from "node:os";
import path from "node:path";

export const LOCAL_CACHE_SCHEMA_VERSION = 2;

export interface SqliteStatement {
  run(...params: unknown[]): { changes: number | bigint; lastInsertRowid: number | bigint };
  get(...params: unknown[]): Record<string, unknown> | undefined;
  all(...params: unknown[]): Record<string, unknown>[];
}

export interface SqliteDatabase {
  exec(sql: string): void;
  prepare(sql: string): SqliteStatement;
  close(): void;
}

interface NodeSqliteModule {
  DatabaseSync: new (location: string, options?: { open?: boolean; readOnly?: boolean; timeout?: number }) => SqliteDatabase;
}

let cachedModule: NodeSqliteModule | null = null;

/** Loads built-in `node:sqlite` at runtime without bundler static-resolution failures. */
export function loadNodeSqlite(): NodeSqliteModule {
  if (cachedModule) return cachedModule;
  const req = createRequire(import.meta.url);
  const mod = req("node:sqlite") as NodeSqliteModule;
  if (!mod || typeof mod.DatabaseSync !== "function") {
    throw new Error("Built-in node:sqlite DatabaseSync is unavailable in this Node runtime.");
  }
  cachedModule = mod;
  return mod;
}

export function isLocalCacheEnabled(env: Readonly<Record<string, string | undefined>> = process.env): boolean {
  return (env.PROREZ_LOCAL_CACHE_ENABLED ?? "").trim().toLowerCase() === "true";
}

export function isLocalCacheShadowEnabled(env: Readonly<Record<string, string | undefined>> = process.env): boolean {
  return (env.PROREZ_LOCAL_CACHE_SHADOW ?? "").trim().toLowerCase() === "true";
}

/** Stable, non-reversible workspace key isolating distinct DB targets and users. */
export function workspaceCacheKey(databaseUrl: string, userId: string): string {
  let scope = "local";
  try {
    const u = new URL(databaseUrl);
    scope = `${u.hostname.toLowerCase()}:${u.port || "5432"}${u.pathname}`;
  } catch {
    scope = "unknown";
  }
  return createHash("sha256").update(`${scope}|${userId}`).digest("hex").slice(0, 24);
}

/** Resolves a git-excluded, user-local directory for SQLite cache files. */
export function defaultCacheRoot(env: Readonly<Record<string, string | undefined>> = process.env): string {
  const explicit = env.PROREZ_LOCAL_CACHE_DIR?.trim();
  if (explicit) return path.resolve(explicit);
  if (process.platform === "win32" && env.LOCALAPPDATA) {
    return path.join(env.LOCALAPPDATA, "ProRez", "cache");
  }
  return path.join(homedir() || tmpdir(), ".prorez-cache");
}

export function workspaceCacheDir(databaseUrl: string, userId: string, env: Readonly<Record<string, string | undefined>> = process.env): string {
  const key = workspaceCacheKey(databaseUrl, userId);
  return path.join(defaultCacheRoot(env), key);
}

export function workspaceCachePath(databaseUrl: string, userId: string, env: Readonly<Record<string, string | undefined>> = process.env): string {
  return path.join(workspaceCacheDir(databaseUrl, userId, env), "evidence-cache.sqlite");
}

/** Reads current generation number from `current-gen.json` next to `basePath`. */
export function readGenerationPointer(basePath: string): number {
  const ptr = `${basePath}.gen.json`;
  try {
    const raw = JSON.parse(readFileSync(ptr, "utf8")) as { generation?: unknown };
    const n = Number(raw?.generation);
    return Number.isInteger(n) && n >= 0 ? n : 0;
  } catch {
    return 0;
  }
}

/** Atomically updates generation pointer without deleting or touching any active SQLite file. */
export function writeGenerationPointer(basePath: string, generation: number): void {
  const ptr = `${basePath}.gen.json`;
  mkdirSync(path.dirname(ptr), { recursive: true, mode: 0o700 });
  const tmp = `${ptr}.tmp.${process.pid}.${randomBytes(4).toString("hex")}`;
  writeFileSync(tmp, JSON.stringify({ generation, updatedAt: new Date().toISOString() }), { mode: 0o600 });
  try {
    renameSync(tmp, ptr);
  } catch {
    rmSync(tmp, { force: true });
  }
}

export function generationFilePath(basePath: string, generation: number): string {
  if (generation <= 0) return basePath;
  const parsed = path.parse(basePath);
  return path.join(parsed.dir, `${parsed.name}-g${generation}${parsed.ext || ".sqlite"}`);
}

const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS _cache_meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS _cache_metrics (
  metric TEXT PRIMARY KEY,
  value INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS cache_master_resumes (
  user_id TEXT PRIMARY KEY,
  master_version INTEGER NOT NULL,
  evidence_hash TEXT NOT NULL,
  domain_revision INTEGER NOT NULL DEFAULT 0,
  header_json TEXT NOT NULL,
  summary TEXT NOT NULL,
  awards_json TEXT NOT NULL,
  letter_preferences_json TEXT NOT NULL,
  skills_json TEXT NOT NULL,
  synced_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS cache_experiences (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  position_order INTEGER NOT NULL,
  kind TEXT NOT NULL,
  title TEXT NOT NULL,
  organization TEXT,
  role TEXT,
  location TEXT,
  start_date TEXT,
  end_date TEXT,
  is_current INTEGER NOT NULL,
  description TEXT NOT NULL,
  technologies_json TEXT NOT NULL,
  source TEXT NOT NULL,
  attribution TEXT
);
CREATE INDEX IF NOT EXISTS cache_experiences_user_idx ON cache_experiences (user_id, position_order);

CREATE TABLE IF NOT EXISTS cache_accomplishments (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  experience_id TEXT NOT NULL,
  position_order INTEGER NOT NULL,
  text TEXT NOT NULL,
  verification TEXT NOT NULL,
  note TEXT NOT NULL,
  archived INTEGER NOT NULL,
  position INTEGER NOT NULL,
  structured_json TEXT,
  FOREIGN KEY (experience_id) REFERENCES cache_experiences(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS cache_accomplishments_exp_idx ON cache_accomplishments (user_id, experience_id, position_order);

CREATE TABLE IF NOT EXISTS cache_contributions (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  experience_id TEXT,
  legacy_accomplishment_id TEXT,
  state TEXT NOT NULL,
  disclosure TEXT NOT NULL,
  payload_json TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS cache_contributions_user_idx ON cache_contributions (user_id, experience_id);

CREATE TABLE IF NOT EXISTS cache_evidence_claims (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  contribution_id TEXT NOT NULL,
  verification TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  FOREIGN KEY (contribution_id) REFERENCES cache_contributions(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS cache_evidence_claims_contrib_idx ON cache_evidence_claims (user_id, contribution_id);
`;

const DROP_CACHE_TABLES_SQL = `
DROP TABLE IF EXISTS cache_evidence_claims;
DROP TABLE IF EXISTS cache_contributions;
DROP TABLE IF EXISTS cache_accomplishments;
DROP TABLE IF EXISTS cache_experiences;
DROP TABLE IF EXISTS cache_master_resumes;
`;

export interface LocalSqliteHandle {
  readonly basePath: string;
  readonly filePath: string;
  readonly generation: number;
  readonly sqliteVersion: string;
  readonly db: SqliteDatabase;
  readonly rebuilt: boolean;
  transaction<T>(fn: () => T): T;
  getMeta(key: string): string | null;
  setMeta(key: string, value: string): void;
  incrementMetric(metric: string, delta?: number): void;
  getMetrics(): Record<string, number>;
  checkpointWal(mode?: "PASSIVE" | "TRUNCATE"): { busy: number; log: number; checkpointed: number };
  checkIntegrity(): boolean;
  close(): void;
}

function configurePragmas(db: SqliteDatabase) {
  db.exec("PRAGMA busy_timeout = 5000;");
  db.exec("PRAGMA journal_mode = WAL;");
  db.exec("PRAGMA synchronous = NORMAL;");
  db.exec("PRAGMA foreign_keys = ON;");
  db.exec("PRAGMA temp_store = MEMORY;");
  db.exec("PRAGMA wal_autocheckpoint = 1000;");
}

function runInTx<T>(db: SqliteDatabase, fn: () => T): T {
  db.exec("BEGIN IMMEDIATE");
  try {
    const result = fn();
    db.exec("COMMIT");
    return result;
  } catch (err) {
    try {
      db.exec("ROLLBACK");
    } catch {
      /* ignore */
    }
    throw err;
  }
}

function initializeSchemaInTx(db: SqliteDatabase, workspaceKey?: string, forceRebuild = false) {
  runInTx(db, () => {
    if (forceRebuild) {
      db.exec(DROP_CACHE_TABLES_SQL);
      db.exec("DELETE FROM _cache_meta;");
    }
    db.exec(SCHEMA_SQL);
    const now = new Date().toISOString();
    const upsertMeta = db.prepare(
      "INSERT INTO _cache_meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
    );
    upsertMeta.run("schema_version", String(LOCAL_CACHE_SCHEMA_VERSION));
    upsertMeta.run("updated_at", now);
    if (workspaceKey) upsertMeta.run("workspace_key", workspaceKey);
  });
}

function isCorruptionError(err: unknown): boolean {
  const msg = (err instanceof Error ? err.message : String(err)).toLowerCase();
  return (
    msg.includes("not a database") ||
    msg.includes("malformed") ||
    msg.includes("corrupt") ||
    msg.includes("quick_check failed") ||
    msg.includes("disk image")
  );
}

/**
 * Opens (or transactionally migrates / generation-recovers) a persistent WAL-mode SQLite
 * cache file WITHOUT ever unlinking or replacing an active file open in another process.
 */
export function openLocalSqlite(basePath: string, opts: { workspaceKey?: string } = {}): LocalSqliteHandle {
  const { DatabaseSync } = loadNodeSqlite();
  mkdirSync(path.dirname(basePath), { recursive: true, mode: 0o700 });

  let generation = readGenerationPointer(basePath);
  let activePath = generationFilePath(basePath, generation);
  let rebuilt = false;
  let db: SqliteDatabase | null = null;

  const tryOpenAndPrepare = (targetPath: string): { db: SqliteDatabase; rebuilt: boolean } => {
    const conn = new DatabaseSync(targetPath, { timeout: 5000 });
    try {
      configurePragmas(conn);
      const integrity = conn.prepare("PRAGMA quick_check(1)").get();
      const ok = integrity && Object.values(integrity)[0] === "ok";
      if (!ok) throw new Error("SQLite quick_check failed");

      let didRebuild = false;
      const hasMeta = conn.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='_cache_meta'").get();
      if (!hasMeta) {
        initializeSchemaInTx(conn, opts.workspaceKey, false);
      } else {
        const verRow = conn.prepare("SELECT value FROM _cache_meta WHERE key = 'schema_version'").get();
        const wsRow = conn.prepare("SELECT value FROM _cache_meta WHERE key = 'workspace_key'").get();
        const ver = Number(verRow?.value ?? 0);
        const wsMismatch = Boolean(opts.workspaceKey && wsRow?.value && String(wsRow.value) !== opts.workspaceKey);
        if (ver !== LOCAL_CACHE_SCHEMA_VERSION || wsMismatch) {
          // Schema-version transition or workspace mismatch: rebuild transactionally IN-PLACE
          // without ever unlinking or renaming the file while another process may hold it open!
          initializeSchemaInTx(conn, opts.workspaceKey, true);
          didRebuild = true;
        }
      }
      return { db: conn, rebuilt: didRebuild };
    } catch (err) {
      try {
        conn.close();
      } catch {
        /* ignore */
      }
      throw err;
    }
  };

  try {
    const opened = tryOpenAndPrepare(activePath);
    db = opened.db;
    rebuilt = opened.rebuilt;
  } catch (err) {
    if (!isCorruptionError(err)) {
      throw err;
    }
    // Genuine file corruption: roll forward to a clean new generation file via atomic pointer
    // instead of unlinking the corrupted file (which may still be open on Windows).
    generation = Math.max(generation, readGenerationPointer(basePath)) + 1;
    activePath = generationFilePath(basePath, generation);
    const fresh = tryOpenAndPrepare(activePath);
    writeGenerationPointer(basePath, generation);
    db = fresh.db;
    rebuilt = true;
  }

  const verQuery = db.prepare("SELECT sqlite_version() AS v").get();
  const sqliteVersion = String(verQuery?.v ?? "unknown");

  const getMetaStmt = db.prepare("SELECT value FROM _cache_meta WHERE key = ?");
  const setMetaStmt = db.prepare("INSERT INTO _cache_meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value");
  const incMetricStmt = db.prepare(
    "INSERT INTO _cache_metrics (metric, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(metric) DO UPDATE SET value = value + excluded.value, updated_at = excluded.updated_at",
  );
  const allMetricsStmt = db.prepare("SELECT metric, value FROM _cache_metrics");

  let txDepth = 0;

  const handle: LocalSqliteHandle = {
    basePath,
    filePath: activePath,
    generation,
    sqliteVersion,
    db,
    rebuilt,
    transaction<T>(fn: () => T): T {
      if (txDepth > 0) {
        const sp = `sp_${txDepth}`;
        txDepth += 1;
        db!.exec(`SAVEPOINT ${sp}`);
        try {
          const result = fn();
          db!.exec(`RELEASE SAVEPOINT ${sp}`);
          return result;
        } catch (err) {
          try {
            db!.exec(`ROLLBACK TO SAVEPOINT ${sp}; RELEASE SAVEPOINT ${sp}`);
          } catch {
            /* ignore */
          }
          throw err;
        } finally {
          txDepth -= 1;
        }
      }
      txDepth = 1;
      try {
        return runInTx(db!, fn);
      } finally {
        txDepth = 0;
      }
    },
    getMeta(key: string) {
      const row = getMetaStmt.get(key);
      return row ? String(row.value) : null;
    },
    setMeta(key: string, value: string) {
      setMetaStmt.run(key, value);
    },
    incrementMetric(metric: string, delta = 1) {
      incMetricStmt.run(metric, delta, new Date().toISOString());
    },
    getMetrics() {
      const out: Record<string, number> = {};
      for (const r of allMetricsStmt.all()) out[String(r.metric)] = Number(r.value);
      return out;
    },
    checkpointWal(mode: "PASSIVE" | "TRUNCATE" = "PASSIVE") {
      const row = db!.prepare(`PRAGMA wal_checkpoint(${mode})`).get() as
        | { busy?: number; log?: number; checkpointed?: number }
        | undefined;
      return {
        busy: Number(row?.busy ?? 0),
        log: Number(row?.log ?? 0),
        checkpointed: Number(row?.checkpointed ?? 0),
      };
    },
    checkIntegrity() {
      try {
        const row = db!.prepare("PRAGMA quick_check(1)").get();
        return Boolean(row && Object.values(row)[0] === "ok");
      } catch {
        return false;
      }
    },
    close() {
      db!.close();
    },
  };

  if (rebuilt) handle.incrementMetric("rebuilds", 1);
  return handle;
}

/**
 * Concurrency-safe rebuild helper (M20.1D §D):
 * Rebuilds cache state transactionally IN-PLACE inside `BEGIN IMMEDIATE ... COMMIT`
 * so concurrent readers in other processes (`web:cloud` / `worker:cloud`) never hit
 * unlinked or renamed files on Windows, then runs a non-blocking PASSIVE WAL checkpoint.
 */
export function rebuildSqliteTransactional(
  handle: LocalSqliteHandle,
  populate: (h: LocalSqliteHandle) => void,
): LocalSqliteHandle {
  handle.transaction(() => {
    handle.db.exec("DELETE FROM cache_evidence_claims;");
    handle.db.exec("DELETE FROM cache_contributions;");
    handle.db.exec("DELETE FROM cache_accomplishments;");
    handle.db.exec("DELETE FROM cache_experiences;");
    handle.db.exec("DELETE FROM cache_master_resumes;");
    populate(handle);
    handle.setMeta("last_rebuilt_at", new Date().toISOString());
  });
  handle.incrementMetric("rebuilds", 1);
  handle.checkpointWal("PASSIVE");
  return handle;
}

/**
 * Generation-switched clean rebuild for cases requiring a brand-new SQLite file
 * (never deletes or unlinks the previous generation file while readers may be open).
 */
export function atomicRebuildSqlite(
  basePath: string,
  populate: (handle: LocalSqliteHandle) => void,
  opts: { workspaceKey?: string } = {},
): LocalSqliteHandle {
  const nextGen = readGenerationPointer(basePath) + 1;
  const nextPath = generationFilePath(basePath, nextGen);
  const staged = openLocalSqlite(nextPath, opts);
  try {
    staged.transaction(() => {
      populate(staged);
      staged.setMeta("last_rebuilt_at", new Date().toISOString());
    });
    if (!staged.checkIntegrity()) throw new Error("Generation SQLite integrity check failed");
    staged.checkpointWal("TRUNCATE");
    writeGenerationPointer(basePath, nextGen);
    staged.close();
    return openLocalSqlite(basePath, opts);
  } catch (err) {
    try {
      staged.close();
    } catch {
      /* ignore */
    }
    throw err;
  }
}
