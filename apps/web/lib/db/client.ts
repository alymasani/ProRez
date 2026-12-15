import pg from "pg";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "../generated/prisma/client";
import { authMode } from "../auth/mode";
import { attachDiagnosticsIfEnabled } from "./diagnostics";

function poolInt(raw: string | undefined, fallback: number, min: number, max: number): number {
  if (!raw?.trim()) return fallback;
  const n = Number(raw);
  return Number.isInteger(n) && n >= min && n <= max ? n : fallback;
}

/** Creates a Prisma client for a specific connection string (used by tests and scripts). */
export function createPrismaClient(connectionString: string): PrismaClient {
  if (!connectionString) {
    throw new Error("A PostgreSQL connection string is required. Set DATABASE_URL (see .env.example).");
  }
  const pool = new pg.Pool({
    connectionString,
    // Single-owner app: cap pool width to limit Supavisor/PgBouncer authentication churn
    // while keeping enough concurrency for parallel page reads and worker lanes.
    max: poolInt(process.env.PROREZ_DB_POOL_MAX, 5, 1, 20),
    // Fail fast instead of hanging when PostgreSQL (e.g. a restarted Docker
    // container) is unreachable, and drop idle sockets before a NAT/VM
    // network layer silently kills them. Matters most for the long-running
    // sync worker.
    connectionTimeoutMillis: 10_000,
    idleTimeoutMillis: poolInt(process.env.PROREZ_DB_IDLE_MS, 120_000, 10_000, 600_000),
    keepAlive: true,
    // Retire pooled connections on a bounded lifetime so stale server-side pooler
    // closes self-heal (observed 2026-11-24 on the cloud worker), without excessive
    // 5-minute PgBouncer re-authentication churn (M20.1A).
    maxLifetimeSeconds: poolInt(process.env.PROREZ_DB_MAX_LIFETIME_SECONDS, 900, 60, 3600),
  });
  attachDiagnosticsIfEnabled(pool);
  const client = new PrismaClient({
    adapter: new PrismaPg(pool),
  });
  // @prisma/adapter-pg does not close an externally constructed pg.Pool on $disconnect().
  // Since this pool is private to this PrismaClient, close it cleanly on $disconnect() so
  // CLI scripts and tests (e.g. scripts/reset-e2e-db.ts) release sockets and exit promptly.
  const rawDisconnect = client.$disconnect.bind(client);
  let poolEnded = false;
  client.$disconnect = async () => {
    try {
      await rawDisconnect();
    } finally {
      if (!poolEnded) {
        poolEnded = true;
        await pool.end().catch(() => undefined);
      }
    }
  };
  return client;
}

const globalForPrisma = globalThis as unknown as { prorezPrisma?: PrismaClient };

/**
 * Process-wide client for the app, created lazily from DATABASE_URL. Cached on
 * `globalThis` so dev-server hot reloads do not open a new pool each time.
 */
export function getPrisma(): PrismaClient {
  if (!globalForPrisma.prorezPrisma) {
    const url = process.env.DATABASE_URL;
    if (url && authMode(process.env) === "local" && !["localhost", "127.0.0.1", "[::1]"].includes(new URL(url).hostname)) {
      throw new Error("A remote database requires PROREZ_AUTH_MODE=supabase.");
    }
    globalForPrisma.prorezPrisma = createPrismaClient(url ?? "");
  }
  return globalForPrisma.prorezPrisma;
}
