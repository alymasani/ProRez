/**
 * One Studio lane per database (M17 rollout). Task claiming already gives each task to exactly one worker; this keeps a
 * second worker PROCESS (an old terminal, a second machine, other flags) from running Studio tasks at all, so the
 * generation and critique configuration is the one of a single, known process.
 *
 * A PostgreSQL session advisory lock held on a dedicated connection. It needs a session-mode connection: DIRECT_URL
 * (Supabase session pooler or a direct connection), never the transaction pooler. The lock is released by the server
 * when the connection ends (crash, kill, network loss), and a standby worker takes over on its next attempt.
 *
 * Other lanes (board sync, discovery, Telegram, Project Builder) are designed for several workers and are unaffected.
 */
import pg from "pg";

export const STUDIO_LANE_LOCK = "prorez-studio-lane";
type Log = (event: string, fields?: Record<string, unknown>) => void;

export interface SingletonLane {
  stop(): Promise<void>;
  /** True while this process holds the lock and its lane runs. */
  holding(): boolean;
}

/** A Supabase transaction-pooler URL (session advisory locks do not hold there). */
export function transactionPooled(url: string): boolean {
  try { const u = new URL(url); return u.port === "6543" || u.searchParams.get("pgbouncer") === "true"; } catch { return false; }
}

export function startSingletonLane(opts: {
  url: string;
  start: () => { stop(): Promise<void> };
  log: Log;
  lockName?: string;
  /** Standby retry while another process holds the lock. */
  retryMs?: number;
  /** Liveness probe of the lock connection while holding it. */
  checkMs?: number;
}): SingletonLane {
  const name = opts.lockName ?? STUDIO_LANE_LOCK;
  const retryMs = opts.retryMs ?? 30_000;
  const checkMs = opts.checkMs ?? 15_000;
  let stopped = false, holding = false, standbyLogged = false;
  let client: pg.Client | null = null;
  let lane: { stop(): Promise<void> } | null = null;
  let timer: NodeJS.Timeout | null = null;
  let cycle: Promise<void> = Promise.resolve();

  const release = async (reason: string) => {
    const l = lane; lane = null;
    const c = client; client = null;
    if (holding) opts.log("studio_lane_released", { lock: name, reason });
    holding = false;
    if (timer) { clearTimeout(timer); timer = null; }
    await l?.stop().catch(() => undefined);
    if (c) {
      await c.query("select pg_advisory_unlock(hashtext($1))", [name]).catch(() => undefined);
      await c.end().catch(() => undefined);
    }
  };
  const schedule = (ms: number) => { if (!stopped) timer = setTimeout(() => { cycle = attempt(); }, ms); };
  const lost = (why: string) => {
    if (!holding || stopped) return;
    opts.log("studio_lane_lock_lost", { lock: name, error: why });
    cycle = release("lock connection lost").then(() => schedule(retryMs));
  };
  const probe = () => {
    timer = setTimeout(() => {
      if (!client || stopped) return;
      client.query("select 1").then(() => probe(), (e: unknown) => lost(e instanceof Error ? e.message : String(e)));
    }, checkMs);
  };
  const attempt = async (): Promise<void> => {
    if (stopped) return;
    const c = new pg.Client({ connectionString: opts.url, keepAlive: true, connectionTimeoutMillis: 10_000 });
    c.on("error", (e) => lost(e.message));
    try {
      await c.connect();
      const ok = (await c.query("select pg_try_advisory_lock(hashtext($1)) as ok", [name])).rows[0]?.ok === true;
      if (!ok) {
        await c.end().catch(() => undefined);
        if (!standbyLogged) opts.log("studio_lane_standby", { lock: name, detail: "another worker runs Studio tasks; this one stays on standby", retrySeconds: retryMs / 1000 });
        standbyLogged = true;
        return schedule(retryMs);
      }
      if (stopped) { await c.query("select pg_advisory_unlock(hashtext($1))", [name]).catch(() => undefined); await c.end().catch(() => undefined); return; }
      client = c; holding = true; standbyLogged = false;
      opts.log("studio_lane_acquired", { lock: name, pid: process.pid });
      lane = opts.start();
      probe();
    } catch (e) {
      await c.end().catch(() => undefined);
      opts.log("studio_lane_lock_error", { lock: name, error: e instanceof Error ? e.message.replace(/postgres(ql)?:\/\/\S+/g, "<url>") : String(e) });
      schedule(retryMs);
    }
  };
  // Verified 2026-12-10 against production: through the Supabase TRANSACTION pooler (port 6543) a second session
  // acquired a lock already held, so the lock excludes nothing there. Say so instead of implying exclusivity.
  if (transactionPooled(opts.url)) opts.log("studio_lane_lock_unreliable", { lock: name, detail: "DATABASE_URL is the transaction pooler (6543); set DIRECT_URL (session pooler 5432 or direct) for single-worker enforcement" });
  cycle = attempt();
  return {
    holding: () => holding,
    stop: async () => { stopped = true; if (timer) clearTimeout(timer); await cycle.catch(() => undefined); await release("stopped"); },
  };
}
