/**
 * Background board-sync worker (Milestone 3B).
 *
 *   npm run worker            # run continuously (Ctrl+C / SIGTERM to stop)
 *   npm run worker -- --once  # sync every board that is due now, then exit
 *   npm run worker -- --revalidate  # run one batch of job-level revalidation checks, then exit
 *
 * Reads DATABASE_URL and PROREZ_WORKER_* / PROREZ_SYNC_* settings from .env
 * (see .env.example and docs/ats-sync.md). Safe to run several copies: boards
 * are claimed atomically with leases, so each due board is synced once. Studio
 * tasks run in one process only (advisory lock, lib/studio/singleton.ts); other
 * copies keep their Studio lane on standby.
 */
import { checkSchemaCompat, describeGaps } from "../lib/db/schema-compat";
import "dotenv/config";
import { composerFromEnv } from "../lib/composition/studio";
import { createPrismaClient } from "../lib/db/client";
import { getDbDiagnostics } from "../lib/db/diagnostics";
import { createEgressMonitor, enqueueEgressThresholdAlert } from "../lib/db/egress-monitor";
import { getEvidenceCacheMetrics } from "../lib/cache/evidence-cache";
import { resolveTransport } from "../lib/ats/http";
import { workerConfigFromEnv } from "../lib/ats/schedule";
import { consoleLogger, drainDueBoards, newWorkerId, startWorker } from "../lib/ats/worker";
import { resolveDataSource } from "../lib/repositories/source";
import { discoveryDepsFromEnv } from "../lib/discovery/factory";
import { extractionLimitsFromEnv } from "../lib/careers/limits";
import { trafficPoliciesFromEnv } from "../lib/ats/source-policy";
import { revalidationConfigFromEnv, runDueRevalidations } from "../lib/careers/revalidate";
import { startCareerAutomation } from "../lib/telegram/worker";
import { startProjectWorker } from "../lib/projects/runner";
import { startStudioWorker } from "../lib/studio/worker";
import { startSingletonLane, transactionPooled } from "../lib/studio/singleton";
import { currentBuildId, INTEL_REVIEW_CONTRACT, STUDIO_TASK_PROTOCOL } from "../lib/studio/protocol";
import { createSafeSiteFetcher } from "../lib/discovery/net";
import { startRepositorySyncWorker } from "../lib/repo-index/worker";
import { startRepositoryAnalysisWorker } from "../lib/repo-ai/worker";
import { startSkillDiscoveryWorker } from "../lib/skill-discovery/worker";
import { createLaneWakeup, type WorkerLane } from "../lib/worker/backoff";
import { PROREZ_WAKE_CHANNEL, startPgWakeupListener } from "../lib/worker/pg-wakeup";

async function main() {
  if (process.env.PROREZ_WRITE_FREEZE === "true") throw new Error("The worker is paused for database cutover.");
  if (resolveDataSource(process.env) !== "database") {
    throw new Error("The sync worker needs PROREZ_DATA_SOURCE=database (fixture mode has nothing to sync).");
  }
  const config = workerConfigFromEnv(process.env);
  const prisma = createPrismaClient(process.env.DATABASE_URL ?? "");
  const transport = resolveTransport(process.env);
  const owner = newWorkerId();
  // Validates PROREZ_DISCOVERY_* at start-up; discovery runs only when enabled or requested.
  const discovery = discoveryDepsFromEnv(prisma, process.env, consoleLogger);
  const limits = extractionLimitsFromEnv(process.env);
  // Off unless PROREZ_SOURCE_GOVERNOR names providers (needs migration 20270201000000_source_health).
  const trafficPolicies = trafficPoliciesFromEnv(process.env);
  if (Object.keys(trafficPolicies).length) consoleLogger("source_governor", { providers: Object.keys(trafficPolicies).join(","), budgets: Object.values(trafficPolicies).map((p) => `${p!.provider}=${p!.dailyRequestBudget}/day`).join(",") });
  const revalidationConfig = revalidationConfigFromEnv(process.env);
  const revalidation = { config: revalidationConfig, site: () => transport.site?.() ?? createSafeSiteFetcher({ minIntervalMs: 1000 }) };
  const deps = { prisma, transport, config, owner, log: consoleLogger, discovery, limits, revalidation, trafficPolicies };

  if (process.argv.includes("--revalidate")) {
    // One revalidation batch now (job-level freshness checks), then exit.
    const results = await runDueRevalidations({ prisma, site: revalidation.site(), config: { ...revalidationConfig, enabled: true }, owner });
    consoleLogger("revalidation_once_done", { checked: results.length, closed: results.filter((r) => r.closed).length, reopened: results.filter((r) => r.reopened).length });
    await prisma.$disconnect();
    return;
  }

  if (process.argv.includes("--once")) {
    consoleLogger("worker_once", { owner });
    const results = await drainDueBoards(deps);
    consoleLogger("worker_once_done", { synced: results.length });
    await prisma.$disconnect();
    return;
  }

  const wakeup = createLaneWakeup<WorkerLane>();
  const directUrl = process.env.DIRECT_URL?.trim() || "";
  const validLanes = new Set<WorkerLane>(["boards", "automation", "packages", "delivery", "studio", "projects", "repoSync", "repoAi"]);
  // Cross-process LISTEN/NOTIFY wake-up on session-mode DIRECT_URL so tasks enqueued by `web:cloud`
  // wake backed-off worker lanes in ~100-200ms while keeping polling as the authoritative fallback.
  const pgWakeup = process.env.PROREZ_PG_WAKEUP !== "off" && directUrl && !transactionPooled(directUrl)
    ? startPgWakeupListener({
        url: directUrl,
        channel: PROREZ_WAKE_CHANNEL,
        coalesceMs: 100,
        reconcileMs: 5 * 60_000,
        log: (event, fields) => consoleLogger(event, fields ?? {}),
        onWakeup: (scopes) => {
          if (scopes.has("all")) {
            wakeup.notify("studio", "packages", "delivery", "projects", "repoSync", "repoAi", "automation");
            return;
          }
          for (const s of scopes) {
            if (validLanes.has(s as WorkerLane)) wakeup.notify(s as WorkerLane);
          }
        },
      })
    : null;
  const isEventDriven = () => Boolean(pgWakeup?.connected());
  const worker = startWorker({ ...deps, onJobsChanged: () => wakeup.notify("automation") });
  const career = startCareerAutomation(prisma, owner, consoleLogger, { wakeup, isEventDriven });
  // Milestone 5 Project Builder lane: planning tasks, sandboxed executions, publication (acts only on queued work).
  const projects = process.env.PROREZ_PROJECT_BUILDER_ENABLED === "false" ? null : startProjectWorker(prisma, owner, consoleLogger, { wakeup });
  // Milestone 6 Application Studio lane: user-initiated tailoring, cover letters, alignment, PDF/DOCX export.
  // One Studio lane per database (advisory lock on a session connection: DIRECT_URL, else DATABASE_URL). A second
  // worker process keeps every other lane and stays on standby for Studio; PROREZ_STUDIO_SINGLETON=off disables this.
  const studioDeps = { wakeup, isEventDriven, onTaskFinished: () => wakeup.notify("packages") };
  const studio = process.env.PROREZ_STUDIO_ENABLED === "false" ? null
    : process.env.PROREZ_STUDIO_SINGLETON === "off" ? startStudioWorker(prisma, owner, consoleLogger, studioDeps)
    : startSingletonLane({ url: process.env.DIRECT_URL?.trim() || process.env.DATABASE_URL || "", start: () => startStudioWorker(prisma, owner, consoleLogger, studioDeps), log: consoleLogger });
  // M16E repository sync lane: opt-in (PROREZ_REPO_SYNC_ENABLED=true); scheduled polling needs PROREZ_REPO_SYNC_SCHEDULE=on.
  const repoSync = startRepositorySyncWorker(prisma, owner, consoleLogger, process.env, { wakeup });
  const repoAi = startRepositoryAnalysisWorker(prisma, owner, consoleLogger, process.env, { wakeup });
  // Stage 2 GitHub skill discovery: opt-in (PROREZ_SKILL_DISCOVERY=github; needs migration 20270202000000_skill_discovery). One timer per interval, no polling.
  const skillDiscovery = startSkillDiscoveryWorker(prisma, consoleLogger, process.env);
  const startedAt = new Date().toISOString();
  // Start-up schema report (logged; AI tasks are also gated per run, cached). Never blocks the other lanes.
  void checkSchemaCompat(prisma).then((r) => consoleLogger("schema_compat", { ok: r.ok, essential: describeGaps(r.essential) || "ok", optional: describeGaps(r.optional) || "ok", note: r.unavailable ?? null }))
    .catch((e) => consoleLogger("schema_compat", { ok: null, note: `check failed: ${e instanceof Error ? e.message.slice(0, 160) : String(e)}` }));
  consoleLogger("worker_ready", { owner, pid: process.pid, protocol: STUDIO_TASK_PROTOCOL, buildId: currentBuildId(), reviewContract: INTEL_REVIEW_CONTRACT, composer: composerFromEnv(), startedAt });
  const diag = getDbDiagnostics();
  const egressMonitor = diag ? createEgressMonitor({ diag }) : null;
  const heartbeat = setInterval(() => {
    consoleLogger("worker_heartbeat", { owner, pid: process.pid, protocol: STUDIO_TASK_PROTOCOL, buildId: currentBuildId(), startedAt, pgWakeupConnected: isEventDriven() });
    if (egressMonitor) {
      const { report, alert } = egressMonitor.sample({
        cacheMetrics: getEvidenceCacheMetrics(),
        listenerHealth: pgWakeup?.health() ?? null,
      });
      consoleLogger("egress_monitor", {
        source: report.source,
        dateUtc: report.dateUtc,
        dailyMb: report.estimatedDailyMb,
        projectedMonthlyMb: report.projectedMonthlyMb,
        queries: report.totalQueries,
        idleQueries: report.idleQueries,
        tier: report.currentTier,
        listenerConnected: report.listenerConnected,
      });
      if (alert.shouldAlert && process.env.PROREZ_EGRESS_ALERTS_ENABLED === "true") {
        void prisma.appUser.findFirst({ where: { role: "owner" }, select: { id: true } })
          .then((u) => (u ? enqueueEgressThresholdAlert(prisma, u.id, egressMonitor, alert, report.estimatedDailyBytes) : false))
          .catch(() => undefined);
      }
    }
  }, 5 * 60_000);
  heartbeat.unref?.();
  let signals = 0;
  const shutdown = (signal: string) => {
    signals++;
    if (signals > 1) process.exit(1); // second Ctrl+C: leave now; leases expire on their own
    clearInterval(heartbeat);
    consoleLogger("signal", { signal, owner, pid: process.pid });
    void Promise.all([pgWakeup?.stop(), worker.stop(), career.stop(), projects?.stop(), studio?.stop(), repoSync?.stop(), repoAi?.stop(), skillDiscovery?.stop()]).finally(() => prisma.$disconnect().finally(() => process.exit(0)));
  };
  process.on("SIGINT", () => shutdown("SIGINT"));
  process.on("SIGTERM", () => shutdown("SIGTERM"));
}

main().catch((error: unknown) => {
  console.error(`[worker] fatal: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
});
