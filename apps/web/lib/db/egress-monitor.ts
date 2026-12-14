/**
 * Application-estimated database egress monitor & persistent deduplicated
 * threshold alert evaluator (M20.1 §J).
 *
 * Clearly distinguishes application-estimated database response bytes from
 * authoritative Supabase billing measurements. Persists daily UTC counters and
 * alert-tier state to a user-local file so worker restarts never cause alert spam.
 *
 * Alert delivery via Telegram outbox is disabled by default
 * (`PROREZ_EGRESS_ALERTS_ENABLED=true` to opt in).
 */
import { randomBytes } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import type { PrismaClient } from "../generated/prisma/client";
import type { DbDiagnostics, DiagnosticsSnapshot } from "./diagnostics";
import type { EvidenceCacheMetrics } from "../cache/evidence-cache";
import type { PgWakeupHealth } from "../worker/pg-wakeup";
import { enqueueNotification } from "../telegram/outbox";

export type EgressSubsystem =
  | "evidence"
  | "studio"
  | "quick_apply"
  | "ats_sync"
  | "recommendations"
  | "telegram"
  | "projects"
  | "repo_sync"
  | "other";

export type EgressAlertTier = "ok" | "warning" | "high" | "critical";

export interface EgressThresholdsMb {
  warning: number;
  high: number;
  critical: number;
}

export interface PersistedEgressState {
  dateUtc: string;
  accumulatedBytes: number;
  accumulatedQueries: number;
  accumulatedIdleQueries: number;
  bySubsystem: Record<EgressSubsystem, { queries: number; estimatedBytes: number }>;
  highestTierSent: EgressAlertTier;
  lastAlertAt: string | null;
  estimatedBytesAtAlert: number | null;
  updatedAt: string;
}

export interface EgressMonitorReport {
  /** Explicitly separates client-side estimates from Supabase billing meters. */
  source: "application_estimated";
  dateUtc: string;
  estimatedDailyBytes: number;
  estimatedDailyMb: number;
  projectedMonthlyMb: number;
  totalQueries: number;
  idleQueries: number;
  bySubsystem: Record<EgressSubsystem, { queries: number; estimatedBytes: number }>;
  cacheHitRate: number | null;
  syncLagMs: number | null;
  listenerConnected: boolean;
  listenerReconnectCount: number;
  thresholdsMb: EgressThresholdsMb;
  currentTier: EgressAlertTier;
}

export interface EgressAlertDecision {
  shouldAlert: boolean;
  tier: EgressAlertTier;
  dedupeKey: string | null;
  message: string | null;
}

const BYTES_PER_MB = 1024 * 1024;
const TIER_ORDER: Record<EgressAlertTier, number> = { ok: 0, warning: 1, high: 2, critical: 3 };

function emptySubsystems(): Record<EgressSubsystem, { queries: number; estimatedBytes: number }> {
  return {
    evidence: { queries: 0, estimatedBytes: 0 },
    studio: { queries: 0, estimatedBytes: 0 },
    quick_apply: { queries: 0, estimatedBytes: 0 },
    ats_sync: { queries: 0, estimatedBytes: 0 },
    recommendations: { queries: 0, estimatedBytes: 0 },
    telegram: { queries: 0, estimatedBytes: 0 },
    projects: { queries: 0, estimatedBytes: 0 },
    repo_sync: { queries: 0, estimatedBytes: 0 },
    other: { queries: 0, estimatedBytes: 0 },
  };
}

export function egressThresholdsFromEnv(env: Readonly<Record<string, string | undefined>> = process.env): EgressThresholdsMb {
  const num = (v: string | undefined, fallback: number) => {
    const n = Number(v);
    return Number.isFinite(n) && n > 0 ? n : fallback;
  };
  const warning = num(env.PROREZ_EGRESS_WARN_MB, 67);
  const high = Math.max(warning, num(env.PROREZ_EGRESS_HIGH_MB, 100));
  const critical = Math.max(high, num(env.PROREZ_EGRESS_CRIT_MB, 167));
  return { warning, high, critical };
}

export function defaultEgressStatePath(env: Readonly<Record<string, string | undefined>> = process.env): string {
  const explicit = env.PROREZ_EGRESS_STATE_PATH?.trim();
  if (explicit) return path.resolve(explicit);
  if (process.platform === "win32" && env.LOCALAPPDATA) {
    return path.join(env.LOCALAPPDATA, "ProRez", "egress-monitor-state.json");
  }
  return path.join(homedir() || tmpdir(), ".prorez-egress-state.json");
}

export function classifySqlSubsystem(fingerprint: string): EgressSubsystem {
  const s = fingerprint.toLowerCase();
  if (/master_resumes|resume_accomplishments|experiences|evidence_claims|contributions|evidence_metrics|claim_sources|evidence_sources|user_skills|skill_evidence|sync_revisions/.test(s)) {
    return "evidence";
  }
  if (/application_packages|autofill_sessions/.test(s)) return "quick_apply";
  if (/workflow_runs|resume_artifacts|cover_letter_artifacts|document_checks/.test(s)) return "studio";
  if (/employer_boards|board_sync_runs|source_observations|job_revalidations|discovery_/.test(s)) return "ats_sync";
  if (/job_recommendations|job_postings|job_locations|recommendation_/.test(s)) return "recommendations";
  if (/notification_outbox|telegram_/.test(s)) return "telegram";
  if (/project_tasks|project_executions|project_builds|project_/.test(s)) return "projects";
  if (/repository_sync_jobs|repository_analyses|repositories/.test(s)) return "repo_sync";
  return "other";
}

export function tierForDailyMb(dailyMb: number, thresholds: EgressThresholdsMb): EgressAlertTier {
  if (dailyMb >= thresholds.critical) return "critical";
  if (dailyMb >= thresholds.high) return "high";
  if (dailyMb >= thresholds.warning) return "warning";
  return "ok";
}

export function utcDateKey(now = new Date()): string {
  return now.toISOString().slice(0, 10);
}

export function loadPersistedEgressState(filePath: string, now = new Date()): PersistedEgressState {
  const today = utcDateKey(now);
  const fresh = (): PersistedEgressState => ({
    dateUtc: today,
    accumulatedBytes: 0,
    accumulatedQueries: 0,
    accumulatedIdleQueries: 0,
    bySubsystem: emptySubsystems(),
    highestTierSent: "ok",
    lastAlertAt: null,
    estimatedBytesAtAlert: null,
    updatedAt: now.toISOString(),
  });
  try {
    const parsed = JSON.parse(readFileSync(filePath, "utf8")) as Partial<PersistedEgressState>;
    if (!parsed || parsed.dateUtc !== today) return fresh();
    return {
      dateUtc: today,
      accumulatedBytes: Number(parsed.accumulatedBytes) || 0,
      accumulatedQueries: Number(parsed.accumulatedQueries) || 0,
      accumulatedIdleQueries: Number(parsed.accumulatedIdleQueries) || 0,
      bySubsystem: { ...emptySubsystems(), ...(parsed.bySubsystem ?? {}) },
      highestTierSent: (parsed.highestTierSent && parsed.highestTierSent in TIER_ORDER ? parsed.highestTierSent : "ok") as EgressAlertTier,
      lastAlertAt: typeof parsed.lastAlertAt === "string" ? parsed.lastAlertAt : null,
      estimatedBytesAtAlert: typeof parsed.estimatedBytesAtAlert === "number" ? parsed.estimatedBytesAtAlert : null,
      updatedAt: typeof parsed.updatedAt === "string" ? parsed.updatedAt : now.toISOString(),
    };
  } catch {
    return fresh();
  }
}

export function savePersistedEgressState(filePath: string, state: PersistedEgressState): void {
  mkdirSync(path.dirname(filePath), { recursive: true, mode: 0o700 });
  const tmp = `${filePath}.tmp.${process.pid}.${randomBytes(4).toString("hex")}`;
  writeFileSync(tmp, JSON.stringify(state, null, 2), { mode: 0o600 });
  try {
    renameSync(tmp, filePath);
  } catch {
    rmSync(tmp, { force: true });
  }
}

export interface EgressMonitor {
  /** Ingests latest delta from `DbDiagnostics` (resetting window counters) and returns a live report + alert decision. */
  sample(opts?: {
    now?: Date;
    cacheMetrics?: EvidenceCacheMetrics | null;
    listenerHealth?: PgWakeupHealth | null;
  }): { report: EgressMonitorReport; alert: EgressAlertDecision; state: PersistedEgressState };
  /** Marks a threshold alert as sent and persists it so worker restarts never duplicate it. */
  recordAlertSent(tier: EgressAlertTier, estimatedBytes: number, now?: Date): void;
  getState(): PersistedEgressState;
}

export function createEgressMonitor(opts: {
  diag: Pick<DbDiagnostics, "snapshot" | "reset">;
  statePath?: string;
  thresholds?: EgressThresholdsMb;
  env?: Readonly<Record<string, string | undefined>>;
}): EgressMonitor {
  const env = opts.env ?? process.env;
  const statePath = opts.statePath ?? defaultEgressStatePath(env);
  const thresholds = opts.thresholds ?? egressThresholdsFromEnv(env);
  let state = loadPersistedEgressState(statePath);

  const rolloverIfNeeded = (now: Date) => {
    const today = utcDateKey(now);
    if (state.dateUtc !== today) {
      state = loadPersistedEgressState(statePath, now);
    }
  };

  const ingestSnapshot = (snap: DiagnosticsSnapshot, now: Date) => {
    rolloverIfNeeded(now);
    state.accumulatedBytes += snap.totalEstimatedBytes;
    state.accumulatedQueries += snap.totalQueries;
    // Collect all unique stats from topByCalls (up to 500 entries covers full bounded map)
    for (const q of snap.topByCalls) {
      const sub = classifySqlSubsystem(q.fingerprint);
      state.bySubsystem[sub].queries += q.calls;
      state.bySubsystem[sub].estimatedBytes += q.estimatedBytes;
      if (q.rowsReturned === 0 && q.rowsAffected === 0) {
        state.accumulatedIdleQueries += q.calls;
      }
    }
    state.updatedAt = now.toISOString();
    savePersistedEgressState(statePath, state);
  };

  return {
    sample(sampleOpts = {}) {
      const now = sampleOpts.now ?? new Date();
      const snap = opts.diag.snapshot(500);
      opts.diag.reset();
      ingestSnapshot(snap, now);

      const dailyMb = Number((state.accumulatedBytes / BYTES_PER_MB).toFixed(2));
      // Extrapolate monthly usage conservatively using elapsed UTC day fraction (floor 15 min)
      const startOfUtcDayMs = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
      const elapsedDayFraction = Math.max(15 / 1440, (now.getTime() - startOfUtcDayMs) / 86_400_000);
      const projectedMonthlyMb = Number(((dailyMb / elapsedDayFraction) * 30).toFixed(1));

      const cm = sampleOpts.cacheMetrics ?? null;
      const cacheTotal = cm ? cm.hits + cm.misses + cm.fencedAuthoritativeReads : 0;
      const cacheHitRate = cacheTotal > 0 ? Number((cm!.hits / cacheTotal).toFixed(4)) : null;

      const lh = sampleOpts.listenerHealth ?? null;
      const currentTier = tierForDailyMb(dailyMb, thresholds);

      const report: EgressMonitorReport = {
        source: "application_estimated",
        dateUtc: state.dateUtc,
        estimatedDailyBytes: state.accumulatedBytes,
        estimatedDailyMb: dailyMb,
        projectedMonthlyMb,
        totalQueries: state.accumulatedQueries,
        idleQueries: state.accumulatedIdleQueries,
        bySubsystem: structuredClone(state.bySubsystem),
        cacheHitRate,
        syncLagMs: cm?.lastSyncLagMs ?? null,
        listenerConnected: lh?.connected ?? false,
        listenerReconnectCount: lh?.reconnectCount ?? 0,
        thresholdsMb: thresholds,
        currentTier,
      };

      const shouldAlert = TIER_ORDER[currentTier] > TIER_ORDER[state.highestTierSent];
      const topSub = Object.entries(state.bySubsystem)
        .sort((a, b) => b[1].estimatedBytes - a[1].estimatedBytes)[0];
      const topSummary = topSub && topSub[1].estimatedBytes > 0
        ? `${topSub[0]} (${(topSub[1].estimatedBytes / BYTES_PER_MB).toFixed(1)} MB)`
        : "n/a";

      const alert: EgressAlertDecision = shouldAlert
        ? {
            shouldAlert: true,
            tier: currentTier,
            dedupeKey: `egress-alert:${state.dateUtc}:${currentTier}`,
            message:
              `ProRez DB egress ${currentTier.toUpperCase()} (${state.dateUtc} UTC, application-estimated — check Supabase dashboard for billed egress): ` +
              `${dailyMb} MB today (threshold ${thresholds[currentTier as keyof EgressThresholdsMb]} MB, projected ~${projectedMonthlyMb} MB/mo), ` +
              `${state.accumulatedQueries} queries (${state.accumulatedIdleQueries} idle), top subsystem: ${topSummary}.`,
          }
        : { shouldAlert: false, tier: currentTier, dedupeKey: null, message: null };

      return { report, alert, state: structuredClone(state) };
    },
    recordAlertSent(tier, estimatedBytes, now = new Date()) {
      rolloverIfNeeded(now);
      if (TIER_ORDER[tier] > TIER_ORDER[state.highestTierSent]) {
        state.highestTierSent = tier;
        state.lastAlertAt = now.toISOString();
        state.estimatedBytesAtAlert = estimatedBytes;
        state.updatedAt = now.toISOString();
        savePersistedEgressState(statePath, state);
      }
    },
    getState: () => structuredClone(state),
  };
}

/**
 * Enqueues a deduplicated egress threshold alert into `notification_outbox` ONLY when
 * `PROREZ_EGRESS_ALERTS_ENABLED=true` (default OFF). Never sends live Telegram requests directly.
 */
export async function enqueueEgressThresholdAlert(
  db: PrismaClient,
  userId: string,
  monitor: EgressMonitor,
  alert: EgressAlertDecision,
  estimatedBytes: number,
  env: Readonly<Record<string, string | undefined>> = process.env,
): Promise<boolean> {
  if (!alert.shouldAlert || !alert.dedupeKey || !alert.message) return false;
  if ((env.PROREZ_EGRESS_ALERTS_ENABLED ?? "").trim().toLowerCase() !== "true") return false;
  const inserted = await enqueueNotification(db, {
    userId,
    type: "command_reply",
    dedupeKey: alert.dedupeKey,
    text: alert.message,
  });
  monitor.recordAlertSent(alert.tier, estimatedBytes);
  return inserted;
}
