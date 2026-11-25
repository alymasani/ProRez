import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "../generated/prisma/client";
import { authMode } from "../auth/mode";

/** Creates a Prisma client for a specific connection string (used by tests and scripts). */
export function createPrismaClient(connectionString: string): PrismaClient {
  if (!connectionString) {
    throw new Error("A PostgreSQL connection string is required. Set DATABASE_URL (see .env.example).");
  }
  return new PrismaClient({
    adapter: new PrismaPg({
      connectionString,
      // Fail fast instead of hanging when PostgreSQL (e.g. a restarted Docker
      // container) is unreachable, and drop idle sockets before a NAT/VM
      // network layer silently kills them. Matters most for the long-running
      // sync worker.
      connectionTimeoutMillis: 10_000,
      idleTimeoutMillis: 60_000,
      keepAlive: true,
      // Retire every pooled connection after 5 minutes. Supabase's pooler can
      // close server sides that the pool keeps handing out ("Server has closed
      // the connection" on every query); a bounded lifetime self-heals instead
      // of failing for hours (observed 2026-11-24 on the cloud worker).
      maxLifetimeSeconds: 300,
    }),
  });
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
