/**
 * Milestone 3E scale and reliability measurements against real PostgreSQL,
 * with simulated sources (no live employer traffic). Prints measured numbers
 * (the engineering report quotes them) and asserts correctness invariants:
 * every due source synced exactly once, no double claims, recovery after outages.
 */
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { AtsError } from "@/lib/ats/http";
import { DEFAULT_WORKER_CONFIG } from "@/lib/ats/schedule";
import type { AtsAdapter, FetchResult, ProviderPosting } from "@/lib/ats/types";
import { drainDueBoards } from "@/lib/ats/worker";
import { fakeWorkday } from "@/lib/careers/__fixtures__/fake";
import { claimRevalidations } from "@/lib/careers/revalidate";
import { claimCandidates } from "@/lib/discovery/verify";
import { loadSourceHealth } from "@/lib/monitoring/health";
import type { AtsProvider } from "@/lib/types";
import { createTestPrisma, truncateAll } from "./helpers";

const db = createTestPrisma();
afterAll(() => db.$disconnect());
const clock = new Date("2030-07-01T12:00:00Z");
const now = () => new Date(clock);
const PROVIDERS: AtsProvider[] = ["greenhouse", "lever", "ashby", "smartrecruiters", "workday", "company_site", "bamboohr", "taleo", "successfactors", "avature"];
const report: Record<string, unknown> = {};
afterAll(() => console.log(`[scale] ${JSON.stringify(report)}`));

const posting = (id: string): ProviderPosting => ({
  postingId: id, title: `Software Developer Co-op ${id}`, url: null, descriptionText: "Build services. Responsibilities: tests. Qualifications: TypeScript. Apply now. ".repeat(5),
  locationTexts: ["Toronto, ON"], structuredLocations: [], workplace: "hybrid", employmentType: null, department: null, publishedAt: null, publishedAtKind: "none", metadata: {},
});
function fakeAdapters(postingsPerBoard: number, fail = false) {
  const calls = new Map<string, number>();
  return {
    calls,
    adapterFor: (provider: AtsProvider): AtsAdapter => ({
      provider, documentation: "test",
      async fetchPostings(token): Promise<FetchResult> {
        calls.set(`${provider}:${token}`, (calls.get(`${provider}:${token}`) ?? 0) + 1);
        if (fail) throw new AtsError("network", "Simulated outage.");
        return { postings: Array.from({ length: postingsPerBoard }, (_, i) => posting(`${token}-${i}`)), warnings: [], requests: 1, complete: true, incompleteReason: null };
      },
    }),
  };
}
const tokenFor = (p: AtsProvider, i: number) =>
  p === "workday" ? `t${i}.wd3/site` : p === "company_site" ? `c${i}.example.ca/careers` : p === "taleo" ? `t${i}/ex` : p === "successfactors" ? `jobs.s${i}.ca` : p === "avature" ? `a${i}.avature.net/careers` : `b${i}`;
async function seedBoards(n: number) {
  const data = Array.from({ length: n }, (_, i) => {
    const provider = PROVIDERS[i % PROVIDERS.length];
    const token = tokenFor(provider, i);
    return { provider, boardToken: token, boardUrl: `https://${provider}.test/${i}`, employerName: `Employer ${i}`, nextSyncAt: now() };
  });
  await db.employerBoard.createMany({ data });
}

beforeEach(() => truncateAll(db));

describe("scale (simulated sources)", () => {
  it("1,000 sources, 4 concurrent workers: every due source synced exactly once", { timeout: 300_000 }, async () => {
    await seedBoards(1000);
    const fakes = fakeAdapters(0);
    const config = { ...DEFAULT_WORKER_CONFIG, concurrency: 8, perProviderConcurrency: 2 };
    const t0 = Date.now();
    const results = await Promise.all(["w1", "w2", "w3", "w4"].map((owner) => drainDueBoards({ prisma: db, transport: fakeWorkday({}), config, owner, now, log: () => undefined, adapterFor: fakes.adapterFor })));
    const ms = Date.now() - t0;
    const synced = results.flat();
    expect(synced).toHaveLength(1000);
    expect([...fakes.calls.values()].every((n) => n === 1)).toBe(true);
    expect(await db.employerBoard.count({ where: { syncLeaseOwner: { not: null } } })).toBe(0);
    expect(await db.employerBoard.count({ where: { nextSyncAt: { lte: now() } } })).toBe(0);
    report.sources1000 = { ms, sourcesPerSecond: Math.round((1000 / ms) * 1000 * 10) / 10, perWorker: results.map((r) => r.length) };
  });

  it("100 sources × 20 postings: ingestion throughput, idempotent on re-sync", { timeout: 300_000 }, async () => {
    await seedBoards(100);
    const fakes = fakeAdapters(20);
    const config = { ...DEFAULT_WORKER_CONFIG, concurrency: 6, perProviderConcurrency: 2 };
    const mem0 = process.memoryUsage().heapUsed;
    const t0 = Date.now();
    const results = (await Promise.all(["w1", "w2"].map((owner) => drainDueBoards({ prisma: db, transport: fakeWorkday({}), config, owner, now, log: () => undefined, adapterFor: fakes.adapterFor })))).flat();
    const ms = Date.now() - t0;
    expect(results.reduce((a, r) => a + r.created, 0)).toBe(2000);
    expect(await db.jobPosting.count()).toBe(2000);
    // Second pass (made due again): no duplicates, everything unchanged.
    await db.employerBoard.updateMany({ data: { nextSyncAt: now() } });
    const t1 = Date.now();
    const again = await drainDueBoards({ prisma: db, transport: fakeWorkday({}), config, owner: "w3", now, log: () => undefined, adapterFor: fakes.adapterFor });
    const ms2 = Date.now() - t1;
    expect(again.reduce((a, r) => a + r.unchanged, 0)).toBe(2000);
    expect(await db.jobPosting.count()).toBe(2000);
    report.ingest100x20 = { firstSyncMs: ms, postingsPerSecond: Math.round((2000 / ms) * 1000), resyncMs: ms2, unchangedPerSecond: Math.round((2000 / ms2) * 1000), heapDeltaMb: Math.round((process.memoryUsage().heapUsed - mem0) / 1e6) };
  });

  it("provider outage: failures back off without hammering, then recover", { timeout: 120_000 }, async () => {
    await seedBoards(50);
    const down = fakeAdapters(0, true);
    const config = { ...DEFAULT_WORKER_CONFIG, concurrency: 8, perProviderConcurrency: 2 };
    const failed = await drainDueBoards({ prisma: db, transport: fakeWorkday({}), config, owner: "w1", now, log: () => undefined, adapterFor: down.adapterFor });
    expect(failed.every((r) => r.status === "failed")).toBe(true);
    const boards = await db.employerBoard.findMany({ select: { nextSyncAt: true, consecutiveFailures: true } });
    expect(boards.every((b) => b.consecutiveFailures === 1 && b.nextSyncAt! > now())).toBe(true);
    // Nothing is due again immediately (no retry storm).
    expect(await drainDueBoards({ prisma: db, transport: fakeWorkday({}), config, owner: "w1", now, log: () => undefined, adapterFor: down.adapterFor })).toHaveLength(0);
    // Provider back: once due, every source recovers in one pass.
    const later = new Date(Math.max(...boards.map((b) => b.nextSyncAt!.getTime())) + 1000);
    const up = fakeAdapters(1);
    const t0 = Date.now();
    const recovered = await drainDueBoards({ prisma: db, transport: fakeWorkday({}), config, owner: "w2", now: () => later, log: () => undefined, adapterFor: up.adapterFor });
    expect(recovered.every((r) => r.status === "succeeded")).toBe(true);
    expect(await db.employerBoard.count({ where: { consecutiveFailures: 0 } })).toBe(50);
    report.outageRecovery = { sources: 50, firstRetryAfterMinutes: Math.round((Math.min(...boards.map((b) => b.nextSyncAt!.getTime())) - now().getTime()) / 60_000), recoveryMs: Date.now() - t0 };
  });

  it("hundreds of discovery candidates and revalidation claims: disjoint concurrent claims, fast", { timeout: 120_000 }, async () => {
    await db.discoveryCandidate.createMany({
      data: Array.from({ length: 500 }, (_, i) => ({ provider: "greenhouse" as const, boardToken: `cand${i}`, boardUrl: `https://job-boards.greenhouse.io/cand${i}`, discoveredUrl: `https://job-boards.greenhouse.io/cand${i}`, source: "search" as const, firstDiscoveredAt: new Date(now().getTime() - i * 1000), lastDiscoveredAt: now() })),
    });
    const t0 = Date.now();
    const claims = await Promise.all(Array.from({ length: 5 }, () => claimCandidates(db, { limit: 100, now: now(), leaseMs: 60_000 })));
    const candidateMs = Date.now() - t0;
    expect(new Set(claims.flat()).size).toBe(500);

    await seedBoards(10);
    const boards = await db.employerBoard.findMany({ where: { provider: "company_site" }, select: { id: true } });
    const job = await db.jobPosting.create({ data: { id: "j", dedupeKey: "k", company: "C", title: "T", jobType: "co_op", disciplines: [], summary: "", responsibilities: [], qualifications: [], firstDiscoveredAt: now(), discoveryStatus: "discovered", origin: "automatic", primarySourceId: "src-company-site" } });
    await db.sourceObservation.createMany({
      data: Array.from({ length: 1000 }, (_, i) => ({ jobId: job.id, sourceId: "src-company-site", boardId: boards[0].id, externalId: `x${i}`, sourceUrl: `https://c0.example.ca/careers/${i}`, atsProvider: "company_site" as const, atsBoardToken: "c0.example.ca/careers", atsPostingId: `u:${i}`, firstSeenAt: now(), lastSeenAt: now() })),
    });
    const t1 = Date.now();
    const rev = await Promise.all(Array.from({ length: 4 }, (_, w) => claimRevalidations(db, { owner: `w${w}`, now: now(), limit: 250, leaseMs: 60_000, staleSnapshotDays: 7 })));
    const revMs = Date.now() - t1;
    expect(new Set(rev.flat()).size).toBe(1000);
    const t2 = Date.now();
    const health = await loadSourceHealth(db, now());
    report.claims = { candidates500Ms: candidateMs, revalidation1000Ms: revMs, healthQueryMs: Date.now() - t2 };
    expect(health.overview.sources).toBe(10);
  });
});
