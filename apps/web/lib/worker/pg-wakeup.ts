/**
 * Cross-process PostgreSQL LISTEN/NOTIFY wake-up channel (M20.1F / M20.1D §E).
 *
 * - Uses ONE dedicated persistent session-mode connection (`DIRECT_URL`, rejecting
 *   transaction-mode poolers like port 6543 / `pgbouncer=true`).
 * - Registers `LISTEN` BEFORE firing `onConnected` (initial reconciliation / post-reconnect
 *   catch-up), closing any race between registration and snapshot/poll.
 * - Publishes minimal, non-sensitive scope identifiers only (`{"scope":"studio"}`).
 * - Coalesces notification bursts, reconnects with exponential backoff, runs bounded
 *   periodic reconciliation even when healthy, and exposes live listener health.
 * - Notifications are strictly wake-up hints; polling remains the authoritative fallback.
 */
import pg from "pg";
import type { PrismaClient } from "../generated/prisma/client";
import { transactionPooled } from "../studio/singleton";

export const PROREZ_WAKE_CHANNEL = "prorez_wake";
export const PROREZ_SYNC_CHANNEL = "prorez_sync";

export type PgWakeupReason = "notify" | "connect" | "reconnect" | "reconcile";

export interface PgWakeupHealth {
  channel: string;
  connected: boolean;
  connectedAt: string | null;
  disconnectedAt: string | null;
  reconnectCount: number;
  notificationsReceived: number;
  coalescedFlushes: number;
  lastNotifyAt: string | null;
  lastReconcileAt: string | null;
  lastError: string | null;
}

export interface PgWakeupListener {
  stop(): Promise<void>;
  connected(): boolean;
  health(): PgWakeupHealth;
}

/**
 * Emits a lightweight, non-sensitive `pg_notify` signal after an authoritative commit.
 * Fire-and-forget safe: never fails or rolls back the caller's authoritative write.
 */
export async function notifyPgScope(
  db: Pick<PrismaClient, "$executeRaw">,
  channel: string,
  scope: string,
  env: Readonly<Record<string, string | undefined>> = process.env,
): Promise<boolean> {
  if ((env.PROREZ_PG_WAKEUP ?? "").trim().toLowerCase() === "off") return false;
  if (!/^[a-z_][a-z0-9_]*$/i.test(channel) || !/^[a-z0-9_:-]{1,40}$/i.test(scope)) return false;
  try {
    const payload = JSON.stringify({ scope });
    await db.$executeRaw`SELECT pg_notify(${channel}, ${payload})`;
    return true;
  } catch {
    return false;
  }
}

/** Wakes one or more worker lanes across processes (`web:cloud` -> `worker:cloud`). */
export function notifyWorkerLane(
  db: Pick<PrismaClient, "$executeRaw">,
  ...lanes: readonly string[]
): void {
  if (!lanes.length) return;
  for (const lane of lanes) {
    void notifyPgScope(db, PROREZ_WAKE_CHANNEL, lane);
  }
}

/**
 * Maintains ONE dedicated persistent PostgreSQL `LISTEN` connection on a session-mode URL
 * (`DIRECT_URL`), refusing transaction-mode poolers (`port 6543` / `pgbouncer=true`).
 */
export function startPgWakeupListener(opts: {
  url: string;
  channel: string;
  onWakeup: (scopes: ReadonlySet<string>, reason: PgWakeupReason) => void | Promise<void>;
  /** Optional callback fired immediately AFTER `LISTEN` succeeds (before initial reconciliation). */
  onConnected?: (isReconnect: boolean) => void | Promise<void>;
  /** Fire `onWakeup(Set(['all']), 'connect')` immediately after initial `LISTEN` registration. Default false. */
  reconcileOnInitialConnect?: boolean;
  log?: (event: string, fields?: Record<string, unknown>) => void;
  coalesceMs?: number;
  reconcileMs?: number;
  baseReconnectMs?: number;
  maxReconnectMs?: number;
  keepAliveMs?: number;
}): PgWakeupListener {
  if (!/^[a-z_][a-z0-9_]*$/i.test(opts.channel)) {
    throw new Error(`Invalid LISTEN channel name: ${opts.channel}`);
  }
  if (transactionPooled(opts.url)) {
    throw new Error("PostgreSQL LISTEN requires a session-mode connection (DIRECT_URL), not a transaction pooler (port 6543 / pgbouncer=true).");
  }

  const coalesceMs = Math.max(10, opts.coalesceMs ?? 150);
  const reconcileMs = Math.max(1_000, opts.reconcileMs ?? 5 * 60_000);
  const baseReconnectMs = Math.max(200, opts.baseReconnectMs ?? 1_000);
  const maxReconnectMs = Math.max(baseReconnectMs, opts.maxReconnectMs ?? 60_000);
  const keepAliveMs = Math.max(5_000, opts.keepAliveMs ?? 30_000);

  let stopped = false;
  let isConnected = false;
  let hadConnectedOnce = false;
  let client: pg.Client | null = null;
  let reconnectTimer: NodeJS.Timeout | null = null;
  let keepAliveTimer: NodeJS.Timeout | null = null;
  let coalesceTimer: NodeJS.Timeout | null = null;
  let reconcileTimer: NodeJS.Timeout | null = null;
  let reconnectDelay = baseReconnectMs;
  const pendingScopes = new Set<string>();

  const stats: PgWakeupHealth = {
    channel: opts.channel,
    connected: false,
    connectedAt: null,
    disconnectedAt: null,
    reconnectCount: 0,
    notificationsReceived: 0,
    coalescedFlushes: 0,
    lastNotifyAt: null,
    lastReconcileAt: null,
    lastError: null,
  };

  const flushWake = (reason: PgWakeupReason) => {
    if (stopped) return;
    const batch = new Set(pendingScopes);
    pendingScopes.clear();
    if (batch.size === 0) batch.add("all");
    if (reason === "notify") stats.coalescedFlushes += 1;
    if (reason === "reconcile" || reason === "connect" || reason === "reconnect") {
      stats.lastReconcileAt = new Date().toISOString();
    }
    void Promise.resolve(opts.onWakeup(batch, reason)).catch((e) => {
      const msg = e instanceof Error ? e.message.slice(0, 160) : String(e);
      stats.lastError = msg;
      opts.log?.("pg_wakeup_handler_error", { channel: opts.channel, error: msg });
    });
  };

  const scheduleCoalesced = (scope: string) => {
    stats.notificationsReceived += 1;
    stats.lastNotifyAt = new Date().toISOString();
    pendingScopes.add(scope);
    if (coalesceTimer) return;
    coalesceTimer = setTimeout(() => {
      coalesceTimer = null;
      flushWake("notify");
    }, coalesceMs);
    coalesceTimer.unref?.();
  };

  const parseScope = (payload: string | undefined): string => {
    if (!payload) return "all";
    try {
      const parsed = JSON.parse(payload) as { scope?: unknown; lane?: unknown };
      const raw = typeof parsed?.scope === "string" ? parsed.scope : typeof parsed?.lane === "string" ? parsed.lane : null;
      if (raw && /^[a-z0-9_:-]{1,40}$/i.test(raw)) return raw;
    } catch {
      if (/^[a-z0-9_:-]{1,40}$/i.test(payload.trim())) return payload.trim();
    }
    return "all";
  };

  const cleanupClient = async () => {
    if (isConnected) stats.disconnectedAt = new Date().toISOString();
    isConnected = false;
    stats.connected = false;
    if (keepAliveTimer) {
      clearTimeout(keepAliveTimer);
      keepAliveTimer = null;
    }
    const c = client;
    client = null;
    if (c) await c.end().catch(() => undefined);
  };

  const scheduleReconnect = (reason: string) => {
    if (stopped || reconnectTimer) return;
    const safeReason = reason.replace(/postgres(ql)?:\/\/\S+/g, "<url>").slice(0, 160);
    stats.lastError = safeReason;
    const wait = reconnectDelay;
    reconnectDelay = Math.min(maxReconnectMs, reconnectDelay * 2);
    opts.log?.("pg_wakeup_reconnecting", { channel: opts.channel, reason: safeReason, waitMs: wait });
    reconnectTimer = setTimeout(() => {
      reconnectTimer = null;
      void connect();
    }, wait);
    reconnectTimer.unref?.();
  };

  const scheduleKeepAlive = () => {
    if (stopped || !client) return;
    keepAliveTimer = setTimeout(() => {
      if (stopped || !client) return;
      client.query("SELECT 1").then(
        () => scheduleKeepAlive(),
        (e: unknown) => {
          void cleanupClient().then(() => scheduleReconnect(e instanceof Error ? e.message : String(e)));
        },
      );
    }, keepAliveMs);
    keepAliveTimer.unref?.();
  };

  const connect = async () => {
    if (stopped) return;
    const c = new pg.Client({ connectionString: opts.url, keepAlive: true, connectionTimeoutMillis: 10_000 });
    c.on("error", (e) => {
      if (client === c) void cleanupClient().then(() => scheduleReconnect(e.message));
    });
    c.on("end", () => {
      if (client === c && !stopped) void cleanupClient().then(() => scheduleReconnect("connection ended"));
    });
    c.on("notification", (msg) => {
      if (msg.channel === opts.channel) scheduleCoalesced(parseScope(msg.payload));
    });
    try {
      await c.connect();
      // Commit LISTEN registration BEFORE running initial reconciliation or reconnect catch-up.
      await c.query(`LISTEN "${opts.channel}"`);
      if (stopped) {
        await c.end().catch(() => undefined);
        return;
      }
      client = c;
      isConnected = true;
      stats.connected = true;
      stats.connectedAt = new Date().toISOString();
      stats.lastError = null;
      reconnectDelay = baseReconnectMs;
      const isReconnect = hadConnectedOnce;
      if (isReconnect) stats.reconnectCount += 1;
      hadConnectedOnce = true;
      opts.log?.("pg_wakeup_connected", { channel: opts.channel, reconnect: isReconnect });
      scheduleKeepAlive();
      if (opts.onConnected) {
        void Promise.resolve(opts.onConnected(isReconnect)).catch((e) => {
          stats.lastError = e instanceof Error ? e.message.slice(0, 160) : String(e);
        });
      }
      if (isReconnect) {
        pendingScopes.add("all");
        flushWake("reconnect");
      } else if (opts.reconcileOnInitialConnect) {
        pendingScopes.add("all");
        flushWake("connect");
      }
    } catch (e) {
      await c.end().catch(() => undefined);
      scheduleReconnect(e instanceof Error ? e.message : String(e));
    }
  };

  reconcileTimer = setInterval(() => {
    if (!stopped) flushWake("reconcile");
  }, reconcileMs);
  reconcileTimer.unref?.();

  void connect();

  return {
    connected: () => isConnected,
    health: () => ({ ...stats }),
    async stop() {
      stopped = true;
      if (reconnectTimer) clearTimeout(reconnectTimer);
      if (keepAliveTimer) clearTimeout(keepAliveTimer);
      if (coalesceTimer) clearTimeout(coalesceTimer);
      if (reconcileTimer) clearInterval(reconcileTimer);
      await cleanupClient();
    },
  };
}
