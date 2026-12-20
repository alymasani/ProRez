/**
 * Boards-page view of governed sources (lib/ats/source-policy.ts): health
 * state, budget use and a 14-day day-by-day strip per source, to watch whether
 * blocked sources recover. Loaded only when PROREZ_SOURCE_GOVERNOR is set;
 * three bounded queries over the governed providers' boards only.
 */
import type { PrismaClient } from "../generated/prisma/client";
import { budgetDay, type SourceHealthState, type SourceTrafficPolicy } from "../ats/source-policy";
import type { AtsProvider } from "../types";

export type DayOutcome = "ok" | "challenge" | "failed" | "skipped" | "none";

export interface GovernedSource {
  boardId: string;
  employerName: string;
  provider: AtsProvider;
  enabled: boolean;
  /** Null until the source's first sync under the policy. */
  state: SourceHealthState | null;
  stateSince: string | null;
  reason: string | null;
  cooldownUntil: string | null;
  lastSuccessAt: string | null;
  lastFailureAt: string | null;
  lastFailureCode: string | null;
  lastFailureMessage: string | null;
  nextSyncAt: string | null;
  consecutiveFailures: number;
  requestsToday: number;
  requests14d: number;
  newJobs14d: number;
  eligible14d: number;
  days: { day: string; outcome: DayOutcome; requests: number }[];
}

export interface GovernedSourcesView {
  days: string[];
  providers: { provider: AtsProvider; budget: number; usedToday: number; syncsPerDay: number; minRequestGapMs: number; cooldownHours: number; slotHeld: boolean; lastRequestAt: string | null }[];
  states: Record<SourceHealthState | "unknown", number>;
  sources: GovernedSource[];
}

const DAY_MS = 86_400_000;

export async function loadGovernedSources(prisma: PrismaClient, policies: Partial<Record<AtsProvider, SourceTrafficPolicy>>, now = new Date()): Promise<GovernedSourcesView | null> {
  const providers = Object.keys(policies) as AtsProvider[];
  if (providers.length === 0) return null;
  const today = Math.floor(now.getTime() / DAY_MS) * DAY_MS;
  const since = new Date(today - 13 * DAY_MS);
  const days = Array.from({ length: 14 }, (_, i) => new Date(since.getTime() + i * DAY_MS).toISOString().slice(0, 10));

  const [boards, traffic] = await Promise.all([
    prisma.employerBoard.findMany({
      where: { provider: { in: providers }, isDemo: false },
      orderBy: { employerName: "asc" },
      select: {
        id: true, employerName: true, provider: true, enabled: true, lastSuccessAt: true, lastErrorAt: true, lastErrorCode: true, lastErrorMessage: true, nextSyncAt: true, consecutiveFailures: true,
        health: { select: { state: true, stateSince: true, reason: true, cooldownUntil: true, consecutiveFailures: true } },
      },
    }),
    prisma.sourceTraffic.findMany({ where: { provider: { in: providers } } }),
  ]);
  const ids = boards.map((b) => b.id);
  const runs = ids.length
    ? await prisma.$queryRaw<{ board_id: string; day: string; requests: bigint | null; new_jobs: bigint | null; eligible: bigint | null; ok: boolean; challenged: boolean; failed: boolean; skipped: boolean }[]>`
        SELECT r."board_id", to_char(date_trunc('day', r."started_at" AT TIME ZONE 'UTC'), 'YYYY-MM-DD') AS day,
          SUM(r."pages_fetched") AS requests, SUM(r."created" + r."reactivated") AS new_jobs, SUM(r."eligible") AS eligible,
          BOOL_OR(r."status" IN ('succeeded', 'partial')) AS ok,
          BOOL_OR(r."error_code" = 'bot_challenge') AS challenged,
          BOOL_OR(r."status" = 'failed') AS failed,
          BOOL_OR(r."status" = 'skipped') AS skipped
        FROM "board_sync_runs" r
        WHERE r."board_id" = ANY(${ids}::uuid[]) AND r."started_at" >= ${since} AND r."status" <> 'running'
        GROUP BY 1, 2`
    : [];

  const n = (v: bigint | number | null | undefined) => Number(v ?? 0);
  const todayKey = budgetDay(now);
  const iso = (d: Date | null | undefined) => (d ? d.toISOString() : null);
  const states: GovernedSourcesView["states"] = { healthy: 0, degraded: 0, blocked: 0, recovering: 0, manual_only: 0, unknown: 0 };
  const sources: GovernedSource[] = boards.map((b) => {
    const mine = runs.filter((r) => r.board_id === b.id);
    const state = (b.health?.state as SourceHealthState | undefined) ?? null;
    states[state ?? "unknown"]++;
    return {
      boardId: b.id,
      employerName: b.employerName,
      provider: b.provider as AtsProvider,
      enabled: b.enabled,
      state,
      stateSince: iso(b.health?.stateSince),
      reason: b.health?.reason ?? null,
      cooldownUntil: iso(b.health?.cooldownUntil),
      lastSuccessAt: iso(b.lastSuccessAt),
      lastFailureAt: iso(b.lastErrorAt),
      lastFailureCode: b.lastErrorCode,
      lastFailureMessage: b.lastErrorMessage,
      nextSyncAt: iso(b.nextSyncAt),
      consecutiveFailures: b.health?.consecutiveFailures ?? b.consecutiveFailures,
      requestsToday: n(mine.find((r) => r.day === todayKey)?.requests),
      requests14d: mine.reduce((s, r) => s + n(r.requests), 0),
      newJobs14d: mine.reduce((s, r) => s + n(r.new_jobs), 0),
      eligible14d: mine.reduce((s, r) => s + n(r.eligible), 0),
      days: days.map((day) => {
        const r = mine.find((x) => x.day === day);
        const outcome: DayOutcome = !r ? "none" : r.challenged ? "challenge" : r.ok ? "ok" : r.failed ? "failed" : "skipped";
        return { day, outcome, requests: n(r?.requests) };
      }),
    };
  });
  return {
    days,
    providers: providers.map((p) => {
      const t = traffic.find((x) => x.provider === p);
      const policy = policies[p]!;
      return {
        provider: p,
        budget: policy.dailyRequestBudget,
        usedToday: t && t.budgetDay === todayKey ? t.requestsUsed : 0,
        syncsPerDay: policy.syncsPerDay,
        minRequestGapMs: policy.minRequestGapMs,
        cooldownHours: policy.health.blockedCooldownHours,
        slotHeld: !!(t?.leaseOwner && t.leaseExpiresAt && t.leaseExpiresAt > now),
        lastRequestAt: iso(t?.lastRequestAt),
      };
    }),
    states,
    sources,
  };
}
