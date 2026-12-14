/**
 * Bounded, privacy-safe PostgreSQL query diagnostics (M20.1A).
 *
 * Disabled by default; enable with `PROREZ_DB_DIAGNOSTICS=true`.
 * Never logs or retains query parameter values, credentials, connection strings,
 * or row contents — only normalized SQL shapes, call counts, row counts,
 * estimated returned payload bytes and timings, capped at `maxEntries`.
 */
import type pg from "pg";

export interface QueryStat {
  fingerprint: string;
  calls: number;
  rowsReturned: number;
  rowsAffected: number;
  estimatedBytes: number;
  totalMs: number;
  errors: number;
}

export interface DiagnosticsSnapshot {
  startedAt: string;
  elapsedMs: number;
  connects: number;
  totalQueries: number;
  totalErrors: number;
  totalRowsReturned: number;
  totalRowsAffected: number;
  totalEstimatedBytes: number;
  overflowed: boolean;
  topByBytes: QueryStat[];
  topByCalls: QueryStat[];
}

export interface DbDiagnostics {
  record(sql: string, result: { rows?: unknown[]; rowCount?: number | null } | null, durationMs: number, error?: boolean): void;
  recordConnect(): void;
  snapshot(topN?: number): DiagnosticsSnapshot;
  reset(): void;
}

const DEFAULT_MAX_ENTRIES = 200;

/** Redacts literals and collapses whitespace so no sensitive values ever enter diagnostics. */
export function normalizeSqlFingerprint(rawSql: string, maxLen = 140): string {
  const collapsed = rawSql
    .replace(/\/\*[\s\S]*?\*\//g, " ")
    .replace(/--[^\n]*/g, " ")
    .replace(/'(?:''|[^'])*'/g, "'?'")
    .replace(/\$\d+/g, "$?")
    .replace(/\b\d+(?:\.\d+)?\b/g, "?")
    .replace(/(\$\?(?:,\s*\$\?)+)/g, "$?,...")
    .replace(/\s+/g, " ")
    .trim();
  return collapsed.length > maxLen ? `${collapsed.slice(0, maxLen - 1)}…` : collapsed;
}

/** Fast, bounded in-memory byte estimate of returned rows without retaining or logging any values. */
export function estimateRowsBytes(rows: readonly unknown[] | undefined, maxDepth = 6): number {
  if (!rows || rows.length === 0) return 0;
  let total = 0;
  for (let i = 0; i < rows.length; i++) {
    total += estimateValueBytes(rows[i], maxDepth);
  }
  return total;
}

function estimateValueBytes(value: unknown, depth: number): number {
  if (value === null || value === undefined) return 4;
  const t = typeof value;
  if (t === "string") return Buffer.byteLength(value as string, "utf8") + 2;
  if (t === "number" || t === "bigint") return 8;
  if (t === "boolean") return 4;
  if (value instanceof Date) return 24;
  if (Buffer.isBuffer(value) || value instanceof Uint8Array) return value.byteLength;
  if (depth <= 0) return 16;
  if (Array.isArray(value)) {
    let bytes = 2;
    for (let i = 0; i < value.length; i++) bytes += estimateValueBytes(value[i], depth - 1) + 1;
    return bytes;
  }
  if (t === "object") {
    let bytes = 2;
    const obj = value as Record<string, unknown>;
    for (const k of Object.keys(obj)) {
      bytes += k.length + 3 + estimateValueBytes(obj[k], depth - 1);
    }
    return bytes;
  }
  return 8;
}

export function createDbDiagnostics(opts: { maxEntries?: number } = {}): DbDiagnostics {
  const maxEntries = Math.max(10, Math.min(1000, opts.maxEntries ?? DEFAULT_MAX_ENTRIES));
  const stats = new Map<string, QueryStat>();
  let startedAt = Date.now();
  let connects = 0;
  let totalQueries = 0;
  let totalErrors = 0;
  let totalRowsReturned = 0;
  let totalRowsAffected = 0;
  let totalEstimatedBytes = 0;
  let overflowed = false;

  const getOrCreate = (fingerprint: string): QueryStat => {
    const existing = stats.get(fingerprint);
    if (existing) return existing;
    if (stats.size >= maxEntries) {
      overflowed = true;
      const bucket = stats.get("(overflow)") ?? {
        fingerprint: "(overflow)", calls: 0, rowsReturned: 0, rowsAffected: 0, estimatedBytes: 0, totalMs: 0, errors: 0,
      };
      stats.set("(overflow)", bucket);
      return bucket;
    }
    const fresh: QueryStat = { fingerprint, calls: 0, rowsReturned: 0, rowsAffected: 0, estimatedBytes: 0, totalMs: 0, errors: 0 };
    stats.set(fingerprint, fresh);
    return fresh;
  };

  return {
    record(sql, result, durationMs, error = false) {
      const fp = normalizeSqlFingerprint(sql);
      const entry = getOrCreate(fp);
      const returned = Array.isArray(result?.rows) ? result.rows.length : 0;
      const affected = typeof result?.rowCount === "number" && result.rowCount > 0 && returned === 0 ? result.rowCount : 0;
      const bytes = returned > 0 ? estimateRowsBytes(result?.rows) : 0;
      entry.calls += 1;
      entry.rowsReturned += returned;
      entry.rowsAffected += affected;
      entry.estimatedBytes += bytes;
      entry.totalMs += Math.max(0, durationMs);
      if (error) entry.errors += 1;
      totalQueries += 1;
      if (error) totalErrors += 1;
      totalRowsReturned += returned;
      totalRowsAffected += affected;
      totalEstimatedBytes += bytes;
    },
    recordConnect() {
      connects += 1;
    },
    snapshot(topN = 10): DiagnosticsSnapshot {
      const all = [...stats.values()].map((s) => ({ ...s, totalMs: Math.round(s.totalMs * 10) / 10 }));
      return {
        startedAt: new Date(startedAt).toISOString(),
        elapsedMs: Math.max(0, Date.now() - startedAt),
        connects,
        totalQueries,
        totalErrors,
        totalRowsReturned,
        totalRowsAffected,
        totalEstimatedBytes,
        overflowed,
        topByBytes: [...all].sort((a, b) => b.estimatedBytes - a.estimatedBytes || b.calls - a.calls).slice(0, topN),
        topByCalls: [...all].sort((a, b) => b.calls - a.calls || b.estimatedBytes - a.estimatedBytes).slice(0, topN),
      };
    },
    reset() {
      stats.clear();
      startedAt = Date.now();
      connects = 0;
      totalQueries = 0;
      totalErrors = 0;
      totalRowsReturned = 0;
      totalRowsAffected = 0;
      totalEstimatedBytes = 0;
      overflowed = false;
    },
  };
}

function sqlTextOf(queryArg: unknown): string {
  if (typeof queryArg === "string") return queryArg;
  if (queryArg && typeof queryArg === "object" && "text" in queryArg && typeof (queryArg as { text?: unknown }).text === "string") {
    return (queryArg as { text: string }).text;
  }
  return "(unknown)";
}

function wrapQueryFn<T extends { query: (...args: unknown[]) => unknown }>(target: T, diag: DbDiagnostics) {
  const original = target.query.bind(target);
  target.query = ((...args: unknown[]) => {
    const sql = sqlTextOf(args[0]);
    const started = performance.now();
    // Callback-style pg queries (rare in Prisma, handled safely).
    const last = args[args.length - 1];
    if (typeof last === "function") {
      const cb = last as (err: unknown, res?: { rows?: unknown[]; rowCount?: number | null }) => void;
      args[args.length - 1] = (err: unknown, res?: { rows?: unknown[]; rowCount?: number | null }) => {
        diag.record(sql, err ? null : (res ?? null), performance.now() - started, Boolean(err));
        cb(err, res);
      };
      return original(...args);
    }
    const ret = original(...args);
    if (ret && typeof (ret as Promise<unknown>).then === "function") {
      return (ret as Promise<{ rows?: unknown[]; rowCount?: number | null }>).then(
        (res) => {
          diag.record(sql, res ?? null, performance.now() - started, false);
          return res;
        },
        (err) => {
          diag.record(sql, null, performance.now() - started, true);
          throw err;
        },
      );
    }
    return ret;
  }) as T["query"];
}

const INSTRUMENTED_CLIENT = Symbol("prorezDbDiagClient");

/**
 * Instruments a `pg.Pool` in place without altering SQL, parameters, or return values.
 * Because `pg.Pool.prototype.query` internally checks out a client via `pool.connect()`
 * and delegates to `client.query()`, wrapping each client exactly once guarantees every
 * query (standalone or transactional) is recorded once and never double-counted.
 */
export function instrumentPool(pool: pg.Pool, diag: DbDiagnostics): DbDiagnostics {
  const wrapClient = (client: unknown) => {
    if (client && typeof client === "object" && "query" in client && typeof (client as { query?: unknown }).query === "function" && !(INSTRUMENTED_CLIENT in client)) {
      (client as Record<symbol, boolean>)[INSTRUMENTED_CLIENT] = true;
      wrapQueryFn(client as { query: (...a: unknown[]) => unknown }, diag);
    }
    return client;
  };
  pool.on("connect", (client?: unknown) => {
    diag.recordConnect();
    wrapClient(client);
  });
  const origConnect = pool.connect.bind(pool) as (...args: unknown[]) => unknown;
  pool.connect = ((...args: unknown[]) => {
    const last = args[args.length - 1];
    if (typeof last === "function") {
      const cb = last as (err: unknown, client: unknown, done: unknown) => void;
      args[args.length - 1] = (err: unknown, client: unknown, done: unknown) => {
        cb(err, err ? client : wrapClient(client), done);
      };
      return origConnect(...args);
    }
    const ret = origConnect(...args);
    if (ret && typeof (ret as Promise<unknown>).then === "function") {
      return (ret as Promise<unknown>).then((client) => wrapClient(client));
    }
    return ret;
  }) as typeof pool.connect;
  return diag;
}

const globalForDiag = globalThis as unknown as { prorezDbDiag?: DbDiagnostics };

export function getDbDiagnostics(): DbDiagnostics | null {
  return globalForDiag.prorezDbDiag ?? null;
}

export function attachDiagnosticsIfEnabled(pool: pg.Pool, env: Readonly<Record<string, string | undefined>> = process.env): DbDiagnostics | null {
  if ((env.PROREZ_DB_DIAGNOSTICS ?? "").trim().toLowerCase() !== "true") return null;
  const diag = globalForDiag.prorezDbDiag ?? createDbDiagnostics();
  globalForDiag.prorezDbDiag = diag;
  instrumentPool(pool, diag);
  const intervalSec = Number(env.PROREZ_DB_DIAGNOSTICS_INTERVAL_SECONDS ?? 300);
  if (Number.isFinite(intervalSec) && intervalSec >= 10) {
    const timer = setInterval(() => {
      const snap = diag.snapshot(5);
      console.log(`[db-diag] elapsedMs=${snap.elapsedMs} connects=${snap.connects} queries=${snap.totalQueries} rowsRet=${snap.totalRowsReturned} rowsAff=${snap.totalRowsAffected} estBytes=${snap.totalEstimatedBytes} errors=${snap.totalErrors}`);
    }, Math.floor(intervalSec) * 1000);
    timer.unref?.();
  }
  return diag;
}
