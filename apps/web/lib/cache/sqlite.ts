/**
 * Single-Writer Persistent Local SQLite Foundation (`node:sqlite`, WAL mode) (M20.1E).
 *
 * Architecture (§E):
 *  - ONLY the synchronization worker opens a read-write handle (`openLocalSqlite`).
 *  - The web application and all other consumers open strictly READ-ONLY connections
 *    (`openLocalSqliteReadOnly`, `DatabaseSync(..., { readOnly: true })`) and NEVER
 *    mutate SQLite or copy individual writes into SQLite.
 *  - Never unlinks or replaces an active SQLite file while another process may hold an
 *    open handle: normal refreshes & schema upgrades rebuild transactionally IN-PLACE;
 *    genuine corruption rolls forward to generation N+1 via atomic `.gen.json` pointer.
 *  - All cache flags are disabled by default (`PROREZ_LOCAL_CACHE_ENABLED=false`).
 *  - Supabase PostgreSQL remains the sole authoritative source of truth.
 */
import { createHash, randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { homedir, tmpdir } from "node:os";
import path from "node:path";

export const LOCAL_CACHE_SCHEMA_VERSION = 3;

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
  return path.join(defaultCacheRoot(env), workspaceCacheKey(databaseUrl, userId));
}

export function workspaceCachePath(databaseUrl: string, userId: string, env: Readonly<Record<string, string | undefined>> = process.env): string {
  return path.join(workspaceCacheDir(databaseUrl, userId, env), "evidence-cache.sqlite");
}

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

CREATE TABLE IF NOT EXISTS _cache_domain_revisions (
  user_id TEXT NOT NULL,
  domain TEXT NOT NULL,
  rev INTEGER NOT NULL,
  mode_key TEXT NOT NULL DEFAULT '',
  synced_at TEXT NOT NULL,
  validated_at TEXT NOT NULL,
  PRIMARY KEY (user_id, domain)
);

CREATE TABLE IF NOT EXISTS cache_master_resumes (
  user_id TEXT PRIMARY KEY,
  master_version INTEGER NOT NULL,
  evidence_hash TEXT NOT NULL,
  domain_rev INTEGER NOT NULL DEFAULT 0,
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
DROP TABLE IF EXISTS _cache_domain_revisions;
`;

export interface LocalSqliteReader {
  readonly basePath: string;
  readonly filePath: string;
  readonly generation: number;
  readonly readOnly: boolean;
  readonly sqliteVersion: string;
  readonly db: SqliteDatabase;
  getMeta(key: string): string | null;
  getDomainRevision(userId: string, domain: string): { rev: number; modeKey: string; syncedAt: string; validatedAt: string } | null;
  checkIntegrity(): boolean;
  close(): void;
}

export interface LocalSqliteWriter extends LocalSqliteReader {
  readonly readOnly: false;
  readonly rebuilt: boolean;
  transaction<T>(fn: () => T): T;
  setMeta(key: string, value: string): void;
  setDomainRevision(userId: string, domain: string, rev: number, modeKey: string, syncedAt: string, validatedAt?: string): void;
  touchDomainValidated(userId: string, domain: string, validatedAt: string): void;
  checkpointWal(mode?: "PASSIVE" | "TRUNCATE"): { busy: number; log: number; checkpointed: number };
}

/** Backwards-compatible alias for single-writer handle. */
export type LocalSqliteHandle = LocalSqliteWriter;

function configureWriterPragmas(db: SqliteDatabase) {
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
 * Opens a strictly READ-ONLY connection for consumers (`web:cloud` and scripts).
 * NEVER creates files, NEVER writes to SQLite, and returns `null` cleanly if the
 * worker has not yet hydrated the cache or if the schema/workspace does not match.
 */
export function openLocalSqliteReadOnly(basePath: string, opts: { workspaceKey?: string } = {}): LocalSqliteReader | null {
  const { DatabaseSync } = loadNodeSqlite();
  const generation = readGenerationPointer(basePath);
  const activePath = generationFilePath(basePath, generation);
  if (!existsSync(activePath)) return null;

  let db: SqliteDatabase | null = null;
  try {
    db = new DatabaseSync(activePath, { readOnly: true, timeout: 5000 });
    db.exec("PRAGMA busy_timeout = 5000;");
    const hasMeta = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='_cache_meta'").get();
    if (!hasMeta) {
      db.close();
      return null;
    }
    const verRow = db.prepare("SELECT value FROM _cache_meta WHERE key = 'schema_version'").get();
    const wsRow = db.prepare("SELECT value FROM _cache_meta WHERE key = 'workspace_key'").get();
    if (Number(verRow?.value ?? 0) !== LOCAL_CACHE_SCHEMA_VERSION) {
      db.close();
      return null;
    }
    if (opts.workspaceKey && wsRow?.value && String(wsRow.value) !== opts.workspaceKey) {
      db.close();
      return null;
    }
    const sqliteVersion = String(db.prepare("SELECT sqlite_version() AS v").get()?.v ?? "unknown");
    const getMetaStmt = db.prepare("SELECT value FROM _cache_meta WHERE key = ?");
    const getDomRevStmt = db.prepare(
      "SELECT rev, mode_key, synced_at, validated_at FROM _cache_domain_revisions WHERE user_id = ? AND domain = ?",
    );
    const conn = db;
    return {
      basePath,
      filePath: activePath,
      generation,
      readOnly: true,
      sqliteVersion,
      db: conn,
      getMeta(key: string) {
        const row = getMetaStmt.get(key);
        return row ? String(row.value) : null;
      },
      getDomainRevision(userId: string, domain: string) {
        const row = getDomRevStmt.get(userId, domain);
        if (!row) return null;
        return {
          rev: Number(row.rev),
          modeKey: String(row.mode_key),
          syncedAt: String(row.synced_at),
          validatedAt: String(row.validated_at),
        };
      },
      checkIntegrity() {
        try {
          const row = conn.prepare("PRAGMA quick_check(1)").get();
          return Boolean(row && Object.values(row)[0] === "ok");
        } catch {
          return false;
        }
      },
      close() {
        conn.close();
      },
    };
  } catch {
    try {
      db?.close();
    } catch {
      /* ignore */
    }
    return null;
  }
}

/**
 * Opens the SOLE read-write SQLite handle (reserved for the synchronization worker).
 * Handles schema transitions transactionally in-place and genuine corruption via
 * generation roll-forward without ever unlinking an active open file.
 */
export function openLocalSqlite(basePath: string, opts: { workspaceKey?: string } = {}): LocalSqliteWriter {
  const { DatabaseSync } = loadNodeSqlite();
  mkdirSync(path.dirname(basePath), { recursive: true, mode: 0o700 });

  let generation = readGenerationPointer(basePath);
  let activePath = generationFilePath(basePath, generation);
  let rebuilt = false;
  let db: SqliteDatabase | null = null;

  const tryOpenAndPrepare = (targetPath: string): { db: SqliteDatabase; rebuilt: boolean } => {
    const conn = new DatabaseSync(targetPath, { timeout: 5000 });
    try {
      configureWriterPragmas(conn);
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
    if (!isCorruptionError(err)) throw err;
    generation = Math.max(generation, readGenerationPointer(basePath)) + 1;
    activePath = generationFilePath(basePath, generation);
    const fresh = tryOpenAndPrepare(activePath);
    writeGenerationPointer(basePath, generation);
    db = fresh.db;
    rebuilt = true;
  }

  const conn = db;
  const sqliteVersion = String(conn.prepare("SELECT sqlite_version() AS v").get()?.v ?? "unknown");
  const getMetaStmt = conn.prepare("SELECT value FROM _cache_meta WHERE key = ?");
  const setMetaStmt = conn.prepare("INSERT INTO _cache_meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value");
  const getDomRevStmt = conn.prepare(
    "SELECT rev, mode_key, synced_at, validated_at FROM _cache_domain_revisions WHERE user_id = ? AND domain = ?",
  );
  const setDomRevStmt = conn.prepare(
    `INSERT INTO _cache_domain_revisions (user_id, domain, rev, mode_key, synced_at, validated_at)
     VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT(user_id, domain) DO UPDATE SET
       rev = excluded.rev,
       mode_key = excluded.mode_key,
       synced_at = excluded.synced_at,
       validated_at = excluded.validated_at`,
  );
  const touchDomValStmt = conn.prepare(
    "UPDATE _cache_domain_revisions SET validated_at = ? WHERE user_id = ? AND domain = ?",
  );

  let txDepth = 0;

  return {
    basePath,
    filePath: activePath,
    generation,
    readOnly: false,
    sqliteVersion,
    db: conn,
    rebuilt,
    transaction<T>(fn: () => T): T {
      if (txDepth > 0) {
        const sp = `sp_${txDepth}`;
        txDepth += 1;
        conn.exec(`SAVEPOINT ${sp}`);
        try {
          const result = fn();
          conn.exec(`RELEASE SAVEPOINT ${sp}`);
          return result;
        } catch (err) {
          try {
            conn.exec(`ROLLBACK TO SAVEPOINT ${sp}; RELEASE SAVEPOINT ${sp}`);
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
        return runInTx(conn, fn);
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
    getDomainRevision(userId: string, domain: string) {
      const row = getDomRevStmt.get(userId, domain);
      if (!row) return null;
      return {
        rev: Number(row.rev),
        modeKey: String(row.mode_key),
        syncedAt: String(row.synced_at),
        validatedAt: String(row.validated_at),
      };
    },
    setDomainRevision(userId: string, domain: string, rev: number, modeKey: string, syncedAt: string, validatedAt = syncedAt) {
      setDomRevStmt.run(userId, domain, rev, modeKey, syncedAt, validatedAt);
    },
    touchDomainValidated(userId: string, domain: string, validatedAt: string) {
      touchDomValStmt.run(validatedAt, userId, domain);
    },
    checkpointWal(mode: "PASSIVE" | "TRUNCATE" = "PASSIVE") {
      const row = conn.prepare(`PRAGMA wal_checkpoint(${mode})`).get() as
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
        const row = conn.prepare("PRAGMA quick_check(1)").get();
        return Boolean(row && Object.values(row)[0] === "ok");
      } catch {
        return false;
      }
    },
    close() {
      conn.close();
    },
  };
}

/**
 * Transactional in-place rebuild for the single writer (`worker:cloud`).
 * Concurrent read-only consumers keep reading their WAL snapshot without errors.
 */
export function rebuildSqliteTransactional(
  handle: LocalSqliteWriter,
  populate: (h: LocalSqliteWriter) => void,
): LocalSqliteWriter {
  handle.transaction(() => {
    handle.db.exec("DELETE FROM cache_evidence_claims;");
    handle.db.exec("DELETE FROM cache_contributions;");
    handle.db.exec("DELETE FROM cache_accomplishments;");
    handle.db.exec("DELETE FROM cache_experiences;");
    handle.db.exec("DELETE FROM cache_master_resumes;");
    handle.db.exec("DELETE FROM _cache_domain_revisions;");
    populate(handle);
    handle.setMeta("last_rebuilt_at", new Date().toISOString());
  });
  handle.checkpointWal("PASSIVE");
  return handle;
}
