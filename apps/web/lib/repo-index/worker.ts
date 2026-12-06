/**
 * Repository sync lane (M16E). Opt-in: PROREZ_REPO_SYNC_ENABLED=true (default off, so a worker running before the M16 migration
 * never queries tables that do not exist). Scheduled polling additionally needs PROREZ_REPO_SYNC_SCHEDULE=on and a per-repository interval.
 *
 * Scheduling and resource policy: one job at a time per worker process (the project runs exactly one worker); manual requests are
 * claimed before scheduled ones; blob reads are sequential with an event-loop yield between files so résumé generation, discovery
 * and application tasks in the same process are not starved; per-repository budgets only tighten hard ceilings.
 */
import { createGithubClient } from "../github/client";
import { loadGithubConnections } from "../github/credentials";
import type { PrismaClient } from "../generated/prisma/client";
import { knownSecretValues } from "../projects/qa";
import { claimNextSyncJob, createPrismaSyncStore, enqueueDueScheduled } from "./prisma-store";
import { processJob, type GithubReader, type SyncDeps } from "./sync";

export interface RepoSyncLane { stop(): Promise<void> }

export function startRepositorySyncWorker(db: PrismaClient, owner: string, log: SyncDeps["log"], env: Readonly<Record<string, string | undefined>> = process.env): RepoSyncLane | null {
  if (env.PROREZ_REPO_SYNC_ENABLED !== "true") return null;
  const pollMs = Math.max(5_000, Number(env.PROREZ_REPO_SYNC_POLL_MS) || 15_000);
  let stopping = false; let current: Promise<unknown> = Promise.resolve(); let lastSchedule = 0;
  const connections = () => loadGithubConnections(env);
  const known = () => [...knownSecretValues(env), ...connections().map((c) => c.token)];
  const reader = (name: string): GithubReader | null => {
    const c = connections().find((x) => x.name === name); if (!c) return null;
    return createGithubClient(c, (url, init) => fetch(url, init)) as unknown as GithubReader;
  };
  const store = createPrismaSyncStore(db, owner);
  const deps: SyncDeps = { store, reader, now: () => new Date(), log, get knownSecrets() { return known(); } };
  const tick = async () => {
    if (stopping) return;
    try {
      const now = new Date();
      if (now.getTime() - lastSchedule > 5 * 60_000) { lastSchedule = now.getTime(); const n = await enqueueDueScheduled(db, now, env); if (n) log("repo_sync_scheduled", { queued: n }); }
      const job = await claimNextSyncJob(db, owner, now);
      if (job) { log("repo_sync_start", { job: job.id, repository: job.repositoryId, trigger: job.trigger, attempt: job.attempts }); const r = await processJob(deps, job); log("repo_sync_result", { job: job.id, result: r }); return true; }
    } catch (e) { log("repo_sync_error", { error: e instanceof Error ? e.message.slice(0, 200) : "error" }); }
    return false;
  };
  const loop = async () => { while (!stopping) { const worked = await tick(); if (!worked && !stopping) await new Promise((r) => setTimeout(r, pollMs)); } };
  current = loop();
  return { stop: async () => { stopping = true; await current; } };
}
