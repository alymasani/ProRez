/**
 * Corrected PostgreSQL → Local SQLite Synchronization Protocol (M20.1D).
 *
 * KEY CORRECTNESS GUARANTEES (addressing M20.1 §4 mandatory audit findings):
 * 1. Never assumes `BIGSERIAL` sequence order or `xid8` order is commit order.
 * 2. Uses a lexicographic `(txid, seq)` cursor gated by `txid < pg_snapshot_xmin(pg_current_snapshot())`
 *    instead of `seq`-only advancement, so an earlier-assigned higher `txid` with a lower `seq`
 *    (TxB committing after TxA) can NEVER be permanently skipped.
 * 3. Treats journal entries strictly as entity invalidation signals — always re-fetching current
 *    authoritative entity state (or deleting if absent) inside a consistent read snapshot so
 *    late/reordered journal entries can NEVER overwrite newer committed entity state.
 * 4. Re-exports the single battle-tested persistent `DIRECT_URL` `LISTEN/NOTIFY` listener from
 *    `lib/worker/pg-wakeup.ts`.
 */
import type pg from "pg";
export {
  PROREZ_SYNC_CHANNEL,
  PROREZ_WAKE_CHANNEL,
  notifyPgScope,
  startPgWakeupListener,
  type PgWakeupHealth,
  type PgWakeupListener,
  type PgWakeupReason,
} from "../worker/pg-wakeup";

export interface SyncCursor {
  /** Highest `xid8` transaction id fully consumed (stored as decimal string for exact 64-bit precision). */
  txid: string;
  /** Highest `seq` consumed within `txid`. */
  seq: string;
}

export interface JournalEntry {
  seq: string;
  txid: string;
  tableName: string;
  entityId: string;
  op: "upsert" | "delete";
}

export interface JournalBatchResult {
  entries: JournalEntry[];
  /** Distinct invalidated entity keys (`tableName:entityId`) coalesced from this batch. */
  invalidations: { tableName: string; entityId: string; sawDelete: boolean }[];
  nextCursor: SyncCursor;
  snapshotXmin: string;
  /** True when the caller's cursor is older than `minRetainedTxid` and a full resnapshot is required. */
  expired: boolean;
}

/** Compares two unsigned 64-bit decimal strings (`xid8` or `BIGSERIAL`). */
export function compareUint64(a: string, b: string): -1 | 0 | 1 {
  const ba = BigInt(a);
  const bb = BigInt(b);
  return ba < bb ? -1 : ba > bb ? 1 : 0;
}

/**
 * Captures the exact safe starting cursor inside an active `REPEATABLE READ READ ONLY`
 * initial-snapshot transaction.
 *
 * Every transaction with `txid < snap_xmin` is already committed and visible in this snapshot.
 * Any transaction with `txid >= snap_xmin` (including transactions still in flight during the
 * snapshot) will be scanned on incremental sync because `cursor = { txid: snap_xmin - 1, seq: MAX_INT64 }`
 * strictly precedes every `(txid >= snap_xmin, any seq)`.
 */
export async function captureSnapshotCursor(
  client: Pick<pg.Client, "query">,
): Promise<{ cursor: SyncCursor; snapshotXmin: string }> {
  const res = await client.query<{ xmin: string }>("SELECT pg_snapshot_xmin(pg_current_snapshot())::text AS xmin");
  const snapshotXmin = res.rows[0].xmin;
  const floorTxid = BigInt(snapshotXmin) > BigInt(0) ? (BigInt(snapshotXmin) - BigInt(1)).toString() : "0";
  return {
    snapshotXmin,
    cursor: { txid: floorTxid, seq: "9223372036854775807" },
  };
}

/**
 * Fetches one transaction-complete, visibility-safe batch from a PostgreSQL change journal
 * using the lexicographic `(txid, seq)` cursor gated by `txid < pg_snapshot_xmin(pg_current_snapshot())`.
 *
 * Because `txid < cur_xmin` guarantees NO transaction with `txid < cur_xmin` is still in flight,
 * ordering by `(txid ASC, seq ASC)` can never leave behind a late-committing transaction with
 * a lower `seq` and higher `txid`.
 */
export async function fetchSafeJournalBatch(
  client: Pick<pg.Client, "query">,
  opts: {
    journalTable: string;
    cursor: SyncCursor;
    limit?: number;
    minRetainedTxid?: string | null;
  },
): Promise<JournalBatchResult> {
  if (!/^[a-z_][a-z0-9_]*$/i.test(opts.journalTable)) {
    throw new Error(`Invalid journal table name: ${opts.journalTable}`);
  }
  const limit = Math.max(1, Math.min(2000, opts.limit ?? 500));
  const xminRes = await client.query<{ xmin: string }>("SELECT pg_snapshot_xmin(pg_current_snapshot())::text AS xmin");
  const snapshotXmin = xminRes.rows[0].xmin;

  if (opts.minRetainedTxid && compareUint64(opts.cursor.txid, opts.minRetainedTxid) < 0) {
    return {
      entries: [],
      invalidations: [],
      nextCursor: opts.cursor,
      snapshotXmin,
      expired: true,
    };
  }

  const res = await client.query<{
    seq: string;
    txid: string;
    table_name: string;
    entity_id: string;
    op: "upsert" | "delete";
  }>(
    `SELECT seq::text AS seq, txid::text AS txid, table_name, entity_id, op
     FROM "${opts.journalTable}"
     WHERE txid < $1::xid8
       AND (txid > $2::xid8 OR (txid = $2::xid8 AND seq > $3::bigint))
     ORDER BY txid ASC, seq ASC
     LIMIT $4`,
    [snapshotXmin, opts.cursor.txid, opts.cursor.seq, limit],
  );

  const entries: JournalEntry[] = res.rows.map((r) => ({
    seq: r.seq,
    txid: r.txid,
    tableName: r.table_name,
    entityId: r.entity_id,
    op: r.op,
  }));

  // Coalesce multiple invalidations for the same (tableName, entityId); authoritative re-fetch
  // determines final state so reordered events never overwrite newer entity data.
  const byKey = new Map<string, { tableName: string; entityId: string; sawDelete: boolean }>();
  for (const e of entries) {
    const key = `${e.tableName}\0${e.entityId}`;
    const existing = byKey.get(key);
    if (!existing) byKey.set(key, { tableName: e.tableName, entityId: e.entityId, sawDelete: e.op === "delete" });
    else if (e.op === "delete") existing.sawDelete = true;
  }

  const last = entries.at(-1);
  const nextCursor: SyncCursor = last ? { txid: last.txid, seq: last.seq } : opts.cursor;

  return {
    entries,
    invalidations: [...byKey.values()],
    nextCursor,
    snapshotXmin,
    expired: false,
  };
}
