/**
 * Skill discovery lane: incremental GitHub skill discovery once per interval (default 24 h). Opt-in:
 * PROREZ_SKILL_DISCOVERY=github (needs migration 20270202000000_skill_discovery). Off by default.
 *
 * Event-free and poll-free: one query at start-up reads when the inventory was last built; after that a single timer
 * fires per interval. A run with nothing changed costs a handful of GitHub GETs (enumeration) and one small database read;
 * changed repositories are re-scanned within PROREZ_SKILL_DISCOVERY_MAX_CALLS. No AI calls.
 */
import { createGithubClient } from "../github/client";
import { connectionByName } from "../github/credentials";
import { parseIdentities } from "../github/identity";
import type { PrismaClient } from "../generated/prisma/client";
import { loadEvidence } from "../studio/master";
import { runSkillDiscovery, DEFAULT_MAX_CALLS } from "./service";
import { createPrismaScanStore } from "./store";

export interface SkillDiscoveryLane { stop(): Promise<void> }
type Log = (event: string, data: Record<string, unknown>) => void;

export function skillDiscoveryConfig(env: Readonly<Record<string, string | undefined>>) {
  if (env.PROREZ_SKILL_DISCOVERY !== "github") return null;
  const hours = Number(env.PROREZ_SKILL_DISCOVERY_INTERVAL_HOURS);
  const calls = Number(env.PROREZ_SKILL_DISCOVERY_MAX_CALLS);
  return {
    intervalMs: Math.max(1, Number.isFinite(hours) && hours > 0 ? hours : 24) * 3_600_000,
    maxCalls: Math.min(4500, Math.max(100, Number.isFinite(calls) && calls > 0 ? calls : DEFAULT_MAX_CALLS)),
    connection: env.PROREZ_SKILL_DISCOVERY_CONNECTION?.trim().toLowerCase() || "personal",
  };
}

/** Milliseconds until the next run: immediately when never built, else interval after the last build (≥ 1 minute). */
export const nextDelay = (last: Date | null, now: Date, intervalMs: number) => (last ? Math.max(60_000, last.getTime() + intervalMs - now.getTime()) : 60_000);

export function startSkillDiscoveryWorker(db: PrismaClient, log: Log, env: Readonly<Record<string, string | undefined>> = process.env): SkillDiscoveryLane | null {
  const cfg = skillDiscoveryConfig(env);
  if (!cfg) return null;
  let timer: NodeJS.Timeout | null = null; let stopped = false; let running: Promise<void> = Promise.resolve();
  const run = async () => {
    const owner = await db.masterResume.findFirst({ orderBy: { updatedAt: "desc" }, select: { userId: true, identities: true } });
    const conn = connectionByName(cfg.connection, env);
    if (!owner || !conn) { log("skill_discovery_skipped", { reason: !owner ? "no_owner" : "no_github_connection" }); return; }
    const linked = await db.repository.findMany({ where: { userId: owner.userId, experienceId: { not: null } }, select: { owner: true, name: true, experience: { select: { id: true, title: true } } } });
    const r = await runSkillDiscovery({
      gh: createGithubClient(conn, (url, init) => fetch(url, init)), store: createPrismaScanStore(db, owner.userId),
      identities: parseIdentities(owner.identities), evidence: await loadEvidence(db, owner.userId),
      links: Object.fromEntries(linked.filter((x) => x.experience).map((x) => [`${x.owner}/${x.name}`, { id: x.experience!.id, title: x.experience!.title }])),
      now: () => new Date(), maxCalls: cfg.maxCalls,
    });
    log("skill_discovery_result", { calls: r.calls, repos: r.repos, scanned: r.scanned, reused: r.reused, deferred: r.deferred, failed: r.failed.length, stoppedBy: r.stoppedBy, rebuilt: r.inventoryRebuilt, proposals: r.inventory?.proposals.length ?? null });
  };
  const schedule = (ms: number) => { if (!stopped) timer = setTimeout(() => { running = run().catch((e) => log("skill_discovery_error", { error: e instanceof Error ? e.message.slice(0, 200) : "error" })).finally(() => schedule(cfg.intervalMs)); }, ms); };
  void db.skillInventory.findFirst({ select: { generatedAt: true }, orderBy: { generatedAt: "desc" } })
    .then((row) => schedule(nextDelay(row?.generatedAt ?? null, new Date(), cfg.intervalMs)))
    .catch((e) => log("skill_discovery_error", { error: e instanceof Error ? e.message.slice(0, 200) : "error" }));
  return { stop: async () => { stopped = true; if (timer) clearTimeout(timer); await running; } };
}
