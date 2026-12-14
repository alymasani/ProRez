/**
 * Simplified Domain-Revision Synchronization Protocol (M20.1 §C / §E / §F).
 *
 * Supersedes the row-level `sync_change_journal` cursor machinery.
 * Uses authoritative domain-level revision counters (`public.sync_revisions(user_id, domain, rev)`)
 * incremented transactionally by PostgreSQL triggers, paired with:
 *  - ONE tiny query (`readAuthoritativeRevisions`) returning all domain revisions for a user.
 *  - Complete atomic domain snapshot refresh ONLY when `authoritativeRev !== localRev`.
 *  - Single-writer SQLite (`worker:cloud` only; `web:cloud` opens read-only connections).
 *  - `DIRECT_URL` `LISTEN/NOTIFY` (`prorez_sync`) registered BEFORE initial reconciliation,
 *    with burst coalescing, reconnect catch-up, and bounded periodic reconciliation.
 */
import type { Prisma, PrismaClient } from "../generated/prisma/client";
import {
  PROREZ_SYNC_CHANNEL,
  PROREZ_WAKE_CHANNEL,
  notifyPgScope,
  startPgWakeupListener,
  type PgWakeupHealth,
  type PgWakeupListener,
  type PgWakeupReason,
} from "../worker/pg-wakeup";

export {
  PROREZ_SYNC_CHANNEL,
  PROREZ_WAKE_CHANNEL,
  notifyPgScope,
  startPgWakeupListener,
  type PgWakeupHealth,
  type PgWakeupListener,
  type PgWakeupReason,
};

export const SYNC_DOMAINS = [
  "evidence",
  "jobs",
  "recommendations",
  "settings",
  "documents",
  "applications",
] as const;

export type SyncDomain = (typeof SYNC_DOMAINS)[number];

type SqlQueryClient = Pick<PrismaClient, "$queryRaw"> | Pick<Prisma.TransactionClient, "$queryRaw">;

export interface AuthoritativeRevisionsResult {
  /** False when the proposed `public.sync_revisions` migration has not yet been applied. */
  available: boolean;
  revisions: Partial<Record<SyncDomain, number>>;
}

function isUndefinedTableError(err: unknown): boolean {
  const code = (err as { code?: string; meta?: { code?: string } } | null)?.code ?? (err as { meta?: { code?: string } } | null)?.meta?.code;
  if (code === "42P01") return true;
  const msg = err instanceof Error ? err.message : String(err);
  return msg.includes("42P01") || /relation ".*sync_revisions" does not exist/i.test(msg);
}

/**
 * Reads ALL authoritative domain revision counters for a user in ONE tiny query (~100 B).
 * Gracefully returns `{ available: false, revisions: {} }` when the `sync_revisions`
 * migration has not yet been applied to the target database.
 */
export async function readAuthoritativeRevisions(
  db: SqlQueryClient,
  userId: string,
): Promise<AuthoritativeRevisionsResult> {
  try {
    const rows = await db.$queryRaw<{ domain: string; rev: string }[]>`
      SELECT domain, rev::text AS rev
      FROM public.sync_revisions
      WHERE user_id = ${userId}::uuid
    `;
    const revisions: Partial<Record<SyncDomain, number>> = {};
    for (const r of rows) {
      if ((SYNC_DOMAINS as readonly string[]).includes(r.domain)) {
        revisions[r.domain as SyncDomain] = Number(r.rev);
      }
    }
    return { available: true, revisions };
  } catch (err) {
    if (isUndefinedTableError(err)) {
      return { available: false, revisions: {} };
    }
    throw err;
  }
}

/**
 * Reads the authoritative revision for one domain (0 if no mutations recorded yet,
 * or `null` if `sync_revisions` table is not installed).
 */
export async function readAuthoritativeDomainRevision(
  db: SqlQueryClient,
  userId: string,
  domain: SyncDomain,
): Promise<number | null> {
  const res = await readAuthoritativeRevisions(db, userId);
  if (!res.available) return null;
  return res.revisions[domain] ?? 0;
}

export interface DomainSyncRunner {
  stop(): Promise<void>;
  reconcileNow(reason?: string): Promise<void>;
  health(): PgWakeupHealth & { syncCycles: number; refreshes: number; lastSyncAt: string | null };
}

/**
 * Runs notification-driven + periodic domain revision reconciliation in the single writer
 * (`worker:cloud`):
 *  1. Commits `LISTEN "prorez_sync"` BEFORE running initial reconciliation (`reconcileOnInitialConnect: true`).
 *  2. Coalesces notification bursts and prevents overlapping concurrent refresh cycles.
 *  3. Reconciles periodically even when notifications are healthy, and catches up on reconnect.
 */
export function startDomainRevisionSyncListener(opts: {
  url: string;
  onReconcile: (scopes: ReadonlySet<string>, reason: PgWakeupReason | "manual") => Promise<boolean>;
  channel?: string;
  coalesceMs?: number;
  reconcileMs?: number;
  log?: (event: string, fields?: Record<string, unknown>) => void;
}): DomainSyncRunner {
  let inFlight: Promise<void> | null = null;
  let pendingFollowup: { scopes: Set<string>; reason: PgWakeupReason | "manual" } | null = null;
  let syncCycles = 0;
  let refreshes = 0;
  let lastSyncAt: string | null = null;

  const runCycle = async (scopes: ReadonlySet<string>, reason: PgWakeupReason | "manual"): Promise<void> => {
    if (inFlight) {
      if (!pendingFollowup) pendingFollowup = { scopes: new Set(scopes), reason };
      else for (const s of scopes) pendingFollowup.scopes.add(s);
      return inFlight;
    }
    inFlight = (async () => {
      try {
        syncCycles += 1;
        const refreshed = await opts.onReconcile(scopes, reason);
        if (refreshed) refreshes += 1;
        lastSyncAt = new Date().toISOString();
      } finally {
        inFlight = null;
        if (pendingFollowup) {
          const next = pendingFollowup;
          pendingFollowup = null;
          void runCycle(next.scopes, next.reason);
        }
      }
    })();
    return inFlight;
  };

  const listener = startPgWakeupListener({
    url: opts.url,
    channel: opts.channel ?? PROREZ_SYNC_CHANNEL,
    coalesceMs: opts.coalesceMs ?? 150,
    reconcileMs: opts.reconcileMs ?? 120_000,
    reconcileOnInitialConnect: true,
    log: opts.log,
    onWakeup: (scopes, reason) => runCycle(scopes, reason),
  });

  return {
    reconcileNow: (reason = "manual") => runCycle(new Set(["all"]), reason === "manual" ? "manual" : "reconcile"),
    health: () => ({ ...listener.health(), syncCycles, refreshes, lastSyncAt }),
    async stop() {
      await listener.stop();
      if (inFlight) await inFlight.catch(() => undefined);
    },
  };
}
