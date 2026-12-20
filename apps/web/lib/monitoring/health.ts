/**
 * Source health and operational metrics for the Boards page (Milestone 3E).
 * Aggregates only (no raw payloads, credentials or headers). One round of
 * grouped queries; bounded windows (sync runs: 30 days; totals: 7 days).
 */
import type { PrismaClient } from "../generated/prisma/client";
import { SOURCE_PROVIDERS, type AtsProvider, type JobFreshness } from "../types";
import type { GovernedSourcesView } from "./source-traffic";

export interface ProviderHealth {
  provider: AtsProvider;
  sources: number;
  enabled: number;
  runs: number;
  succeeded: number;
  partial: number;
  failed: number;
  /** Runs whose listing snapshot was provably complete. */
  completeRuns: number;
  /** Runs where every eligible posting had a full description. */
  descriptionCompleteRuns: number;
  rateLimited: number;
  blocked: number;
  avgDurationMs: number | null;
  topErrors: { code: string; count: number }[];
}

export interface SourceHealth {
  overview: {
    companies: number;
    sources: number;
    enabledSources: number;
    activeJobs: number;
    needsAttention: number;
    pendingCandidates: number;
    incompleteDescriptions: number;
  };
  providers: ProviderHealth[];
  sync7d: { runs: number; created: number; updated: number; reactivated: number; closed: number; failed: number; partial: number; avgDurationMs: number | null };
  freshness: Record<JobFreshness, number> & { checks24h: number; closedByRevalidation: number };
  discovery: {
    backlog: number;
    oldestBacklogDays: number | null;
    byProvider: { provider: AtsProvider; total: number; registered: number; pending: number; rejected: number }[];
    queryYield: { text: string; credits: number; requests: number; verified: number; registered: number; perCredit: number }[];
    credits30d: number;
    registered30d: number;
  };
  attention: { boardId: string; employerName: string; provider: AtsProvider; reason: string }[];
  /** Governed sources (source traffic policy); absent unless PROREZ_SOURCE_GOVERNOR is set. */
  governed?: GovernedSourcesView | null;
}

export async function loadSourceHealth(prisma: PrismaClient, now = new Date()): Promise<SourceHealth> {
  const since30 = new Date(now.getTime() - 30 * 86_400_000);
  const since7 = new Date(now.getTime() - 7 * 86_400_000);
  const since1 = new Date(now.getTime() - 86_400_000);
  const [companies, boards, activeJobs, pending, runRows, errorRows, sync7, sync7Status, freshnessRows, checks24h, closedByReval, candRows, backlog, oldest, queries, credits30d, registered30d, latestRuns] = await Promise.all([
    prisma.company.count(),
    prisma.employerBoard.findMany({ where: { isDemo: false }, select: { id: true, provider: true, enabled: true, employerName: true, consecutiveFailures: true, lastErrorCode: true, lastErrorMessage: true, nextSyncAt: true } }),
    prisma.jobPosting.count({ where: { discoveryStatus: { in: ["discovered", "saved"] }, observations: { some: { boardId: { not: null }, closedAt: null } } } }),
    prisma.discoveryCandidate.count({ where: { status: { in: ["pending_review", "verified"] } } }),
    prisma.$queryRaw<{ provider: AtsProvider; runs: bigint; succeeded: bigint; partial: bigint; failed: bigint; complete: bigint; desc_complete: bigint; rate_limited: bigint; blocked: bigint; avg_ms: number | null }[]>`
      SELECT b."provider", COUNT(*) AS runs,
        COUNT(*) FILTER (WHERE r."status" = 'succeeded') AS succeeded,
        COUNT(*) FILTER (WHERE r."status" = 'partial') AS partial,
        COUNT(*) FILTER (WHERE r."status" = 'failed') AS failed,
        COUNT(*) FILTER (WHERE r."complete") AS complete,
        COUNT(*) FILTER (WHERE r."description_complete") AS desc_complete,
        COUNT(*) FILTER (WHERE r."error_code" = 'rate_limited') AS rate_limited,
        COUNT(*) FILTER (WHERE r."error_code" IN ('blocked_host', 'bot_challenge')) AS blocked,
        AVG(r."duration_ms")::float AS avg_ms
      FROM "board_sync_runs" r JOIN "employer_boards" b ON b."id" = r."board_id"
      WHERE r."started_at" >= ${since30} AND r."status" <> 'running' AND NOT b."is_demo"
      GROUP BY b."provider"`,
    prisma.$queryRaw<{ provider: AtsProvider; code: string; n: bigint }[]>`
      SELECT b."provider", r."error_code" AS code, COUNT(*) AS n
      FROM "board_sync_runs" r JOIN "employer_boards" b ON b."id" = r."board_id"
      WHERE r."started_at" >= ${since30} AND r."error_code" IS NOT NULL AND r."error_code" <> 'incomplete'
      GROUP BY b."provider", r."error_code" ORDER BY n DESC`,
    prisma.boardSyncRun.aggregate({
      where: { startedAt: { gte: since7 }, status: { not: "running" } },
      _count: { _all: true },
      _sum: { created: true, updated: true, reactivated: true, closed: true },
      _avg: { durationMs: true },
    }),
    prisma.boardSyncRun.groupBy({ by: ["status"], where: { startedAt: { gte: since7 }, status: { in: ["failed", "partial"] } }, _count: { _all: true } }),
    prisma.sourceObservation.groupBy({ by: ["freshness"], where: { boardId: { not: null } }, _count: { _all: true } }),
    prisma.jobRevalidation.count({ where: { checkedAt: { gte: since1 } } }),
    prisma.sourceObservation.count({ where: { closedBy: "revalidation" } }),
    prisma.discoveryCandidate.groupBy({ by: ["provider", "status"], _count: { _all: true } }),
    prisma.discoveryCandidate.count({ where: { status: "discovered" } }),
    prisma.discoveryCandidate.findFirst({ where: { status: "discovered" }, orderBy: { firstDiscoveredAt: "asc" }, select: { firstDiscoveredAt: true } }),
    prisma.discoveryQuery.findMany({ where: { runs: { gt: 0 } }, orderBy: [{ registered: "desc" }, { verified: "desc" }], take: 8, select: { text: true, credits: true, requests: true, verified: true, registered: true } }),
    prisma.discoveryRun.aggregate({ where: { startedAt: { gte: since30 } }, _sum: { searchCredits: true } }),
    prisma.discoveryCandidate.count({ where: { status: "registered", approvedAt: { gte: since30 } } }),
    prisma.$queryRaw<{ board_id: string; description_complete: boolean | null }[]>`
      SELECT DISTINCT ON (r."board_id") r."board_id", r."description_complete"
      FROM "board_sync_runs" r WHERE r."status" IN ('succeeded', 'partial') ORDER BY r."board_id", r."started_at" DESC`,
  ]);

  const n = (v: bigint | number | null | undefined) => Number(v ?? 0);
  const providers: ProviderHealth[] = (SOURCE_PROVIDERS.filter((p) => p !== "manual") as AtsProvider[])
    .map((provider) => {
      const r = runRows.find((x) => x.provider === provider);
      const own = boards.filter((b) => b.provider === provider);
      return {
        provider,
        sources: own.length,
        enabled: own.filter((b) => b.enabled).length,
        runs: n(r?.runs), succeeded: n(r?.succeeded), partial: n(r?.partial), failed: n(r?.failed),
        completeRuns: n(r?.complete), descriptionCompleteRuns: n(r?.desc_complete), rateLimited: n(r?.rate_limited), blocked: n(r?.blocked),
        avgDurationMs: r?.avg_ms ?? null,
        topErrors: errorRows.filter((e) => e.provider === provider).slice(0, 3).map((e) => ({ code: e.code, count: n(e.n) })),
      };
    })
    .filter((p) => p.sources > 0 || p.runs > 0);

  const attention = boards
    .filter((b) => b.enabled && (b.consecutiveFailures > 0 || (b.nextSyncAt === null) || (b.lastErrorCode !== null && b.lastErrorCode !== "incomplete")))
    .slice(0, 20)
    .map((b) => ({
      boardId: b.id,
      employerName: b.employerName,
      provider: b.provider as AtsProvider,
      reason: b.nextSyncAt === null ? `Paused: ${b.lastErrorMessage ?? "needs attention"}` : `${b.consecutiveFailures} failed sync${b.consecutiveFailures === 1 ? "" : "s"} in a row${b.lastErrorMessage ? `: ${b.lastErrorMessage}` : ""}`,
    }));

  const fresh = Object.fromEntries(["active", "uncertain", "suspected_closed", "confirmed_closed"].map((f) => [f, n(freshnessRows.find((x) => x.freshness === f)?._count._all)])) as Record<JobFreshness, number>;
  const byProvider = new Map<string, { total: number; registered: number; pending: number; rejected: number }>();
  for (const g of candRows) {
    const e = byProvider.get(g.provider) ?? { total: 0, registered: 0, pending: 0, rejected: 0 };
    e.total += g._count._all;
    if (g.status === "registered") e.registered += g._count._all;
    if (g.status === "pending_review" || g.status === "verified") e.pending += g._count._all;
    if (g.status === "rejected" || g.status === "unsupported") e.rejected += g._count._all;
    byProvider.set(g.provider, e);
  }
  return {
    overview: {
      companies,
      sources: boards.length,
      enabledSources: boards.filter((b) => b.enabled).length,
      activeJobs,
      needsAttention: attention.length,
      pendingCandidates: pending,
      incompleteDescriptions: latestRuns.filter((r) => r.description_complete === false).length,
    },
    providers,
    sync7d: {
      runs: sync7._count._all,
      created: n(sync7._sum.created), updated: n(sync7._sum.updated), reactivated: n(sync7._sum.reactivated), closed: n(sync7._sum.closed),
      failed: n(sync7Status.find((x) => x.status === "failed")?._count._all),
      partial: n(sync7Status.find((x) => x.status === "partial")?._count._all),
      avgDurationMs: sync7._avg.durationMs ?? null,
    },
    freshness: { ...fresh, checks24h, closedByRevalidation: closedByReval },
    discovery: {
      backlog,
      oldestBacklogDays: oldest ? Math.floor((now.getTime() - oldest.firstDiscoveredAt.getTime()) / 86_400_000) : null,
      byProvider: [...byProvider.entries()].map(([provider, v]) => ({ provider: provider as AtsProvider, ...v })).sort((a, b) => b.total - a.total),
      queryYield: queries.map((q) => ({ ...q, perCredit: (q.verified + q.registered) / Math.max(1, q.credits || q.requests) })),
      credits30d: n(credits30d._sum.searchCredits),
      registered30d,
    },
    attention,
  };
}
