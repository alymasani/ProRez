/**
 * Adaptive source health and traffic policy against real PostgreSQL: the
 * cross-process sync slot, the persisted daily budget, cooldowns, recovery,
 * worker restarts and concurrent workers. Simulated clock; scripted provider
 * responses; no network.
 */
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { AtsError, type HttpTransport } from "@/lib/ats/http";
import { syncBoard } from "@/lib/ats/sync";
import type { AtsAdapter, ExtractionLimits, ProviderPosting } from "@/lib/ats/types";
import { drainDueBoards, type WorkerDeps } from "@/lib/ats/worker";
import { DEFAULT_WORKER_CONFIG } from "@/lib/ats/schedule";
import { acquireSlot, releaseSlot, resumeSource } from "@/lib/ats/source-governor";
import { WORKDAY_TRAFFIC_POLICY, type SourceTrafficPolicy } from "@/lib/ats/source-policy";
import { loadGovernedSources } from "@/lib/monitoring/source-traffic";
import { createTestPrisma, truncateAll } from "./helpers";

const db = createTestPrisma();
afterAll(() => db.$disconnect());

const H = 3_600_000;
let clock = new Date("2030-01-01T12:00:00Z");
const now = () => new Date(clock);
const advance = (ms: number) => (clock = new Date(clock.getTime() + ms));
/** Simulated waits: the governor's pacing advances the test clock. */
const governorSleep = async (ms: number) => void advance(ms);
const policy: SourceTrafficPolicy = { ...WORKDAY_TRAFFIC_POLICY, dailyRequestBudget: 60 };
const policies = { workday: policy };

const posting = (id: string): ProviderPosting => ({
  postingId: id, title: `Software Developer Intern ${id}`, url: `https://acme.wd3.myworkdayjobs.com/External/job/${id}`,
  descriptionText: "A 4-month internship building backend services in Toronto.", locationTexts: ["Toronto, ON"], structuredLocations: [],
  workplace: "hybrid", employmentType: null, department: null, publishedAt: null, publishedAtKind: "none", metadata: {},
});

/**
 * Workday-like adapter: sends `requests` requests through the transport it is
 * given (so the governor paces and counts them) and records what it saw.
 */
function scriptedWorkday() {
  const state = {
    requests: 3,
    respond: (() => ({ ok: true })) as (n: number) => unknown,
    postings: [posting("r1")],
    limitsSeen: [] as Partial<ExtractionLimits>[],
    sent: [] as number[],
    active: 0,
    maxActive: 0,
    holdMs: 0,
  };
  const raw: HttpTransport = {
    async getJson() {
      state.sent.push(clock.getTime());
      const r = state.respond(state.sent.length);
      if (r instanceof Error) throw r;
      return r;
    },
  };
  const adapter: AtsAdapter = {
    provider: "workday",
    documentation: "test",
    async fetchPostings(_token, { transport, limits }) {
      state.limitsSeen.push(limits ?? {});
      state.active++;
      state.maxActive = Math.max(state.maxActive, state.active);
      try {
        if (state.holdMs) await new Promise((r) => setTimeout(r, state.holdMs));
        for (let i = 0; i < state.requests; i++) await transport.getJson(`https://acme.wd3.myworkdayjobs.com/wday/cxs/acme/external/jobs?p=${i}`, {});
        return { postings: structuredClone(state.postings), warnings: [], requests: state.requests, complete: true, incompleteReason: null };
      } finally {
        state.active--;
      }
    },
  };
  return { state, raw, adapter };
}

let seq = 0;
async function addBoard(over: { provider?: "workday" | "greenhouse"; lastErrorCode?: string; consecutiveFailures?: number } = {}) {
  const n = ++seq;
  const provider = over.provider ?? "workday";
  const b = await db.employerBoard.create({
    data: {
      provider, employerName: `Acme ${n}`, boardToken: provider === "workday" ? `acme${n}.wd3/external` : `acme${n}`,
      boardUrl: `https://example.com/${provider}/${n}`, enabled: true, nextSyncAt: now(),
      lastErrorCode: over.lastErrorCode ?? null, consecutiveFailures: over.consecutiveFailures ?? 0,
    },
  });
  return b.id;
}
const health = (id: string) => db.sourceHealth.findUnique({ where: { boardId: id } });
const board = (id: string) => db.employerBoard.findUniqueOrThrow({ where: { id } });
const traffic = () => db.sourceTraffic.findUnique({ where: { provider: "workday" } });
const lastRun = (id: string) => db.boardSyncRun.findFirstOrThrow({ where: { boardId: id }, orderBy: { startedAt: "desc" } });

function deps(s: ReturnType<typeof scriptedWorkday>, owner = "worker-a"): WorkerDeps {
  return { prisma: db, transport: s.raw, config: { ...DEFAULT_WORKER_CONFIG }, owner, log: process.env.SH_DEBUG ? (e, f) => console.log(e, JSON.stringify(f)) : () => undefined, now, adapterFor: (p) => (p === "workday" ? s.adapter : undefined), trafficPolicies: policies, governorSleep };
}
const manual = (s: ReturnType<typeof scriptedWorkday>, id: string) => syncBoard(db, id, { transport: s.raw, adapter: s.adapter, now, trafficPolicies: policies, governorSleep });

beforeEach(async () => {
  await truncateAll(db);
  clock = new Date("2030-01-01T12:00:00Z");
});

describe("healthy sources", () => {
  it("syncs, records every request, and schedules the next sync in its staggered slot at most twice a day", async () => {
    const s = scriptedWorkday();
    const id = await addBoard();
    await drainDueBoards(deps(s));
    expect(await health(id)).toMatchObject({ state: "healthy", lastOutcome: "success", lastRequests: 3 });
    expect((await lastRun(id)).pagesFetched).toBe(3);
    expect(await traffic()).toMatchObject({ requestsUsed: 3, leaseOwner: null, budgetDay: "2030-01-01" });
    const next = (await board(id)).nextSyncAt!.getTime() - clock.getTime();
    expect(next).toBeGreaterThanOrEqual(6 * H);
    expect(next).toBeLessThanOrEqual(18 * H);
    expect(s.state.limitsSeen[0]).toMatchObject({ maxDetailPages: 20, detailScope: "qualifying" });
    // Requests of one sync are at least a second apart.
    expect(s.state.sent[1] - s.state.sent[0]).toBeGreaterThanOrEqual(1000);
  });

  it("keeps the one-second gap across sources: the next source waits for the previous source's last request", async () => {
    const s = scriptedWorkday();
    await addBoard();
    await addBoard();
    await drainDueBoards(deps(s));
    expect(s.state.sent).toHaveLength(6);
    for (let i = 1; i < s.state.sent.length; i++) expect(s.state.sent[i] - s.state.sent[i - 1]).toBeGreaterThanOrEqual(1000);
  });

  it("non-governed providers are unaffected (no health rows, no budget)", async () => {
    const s = scriptedWorkday();
    const gh = await addBoard({ provider: "greenhouse" });
    const greenhouse: AtsAdapter = { provider: "greenhouse", documentation: "t", fetchPostings: async () => ({ postings: [], warnings: [], requests: 1, complete: true, incompleteReason: null }) };
    await drainDueBoards({ ...deps(s), adapterFor: (p) => (p === "greenhouse" ? greenhouse : undefined) });
    expect(await health(gh)).toBeNull();
    expect(await traffic()).toBeNull();
  });
});

describe("access challenges, cooldown and recovery", () => {
  it("a challenge stops the sync at the first answer, blocks for 72 h, survives a worker restart, then recovers in limited syncs", async () => {
    const s = scriptedWorkday();
    s.state.respond = () => new AtsError("bot_challenge", "challenge", 429);
    const id = await addBoard();
    await drainDueBoards(deps(s));
    expect(s.state.sent).toHaveLength(1); // no retry, no second request
    const h = await health(id);
    expect(h).toMatchObject({ state: "blocked", blockedCount: 1 });
    expect((await board(id)).nextSyncAt).toEqual(h!.cooldownUntil);
    expect(h!.cooldownUntil!.getTime() - clock.getTime()).toBeGreaterThanOrEqual(72 * H);

    // During the cooldown: a new worker process (restart) syncs nothing; Sync now is refused without a request.
    advance(71 * H);
    await drainDueBoards(deps(s, "worker-b"));
    const refused = await manual(s, id);
    expect(refused).toMatchObject({ ok: false, code: "invalid_transition" });
    expect(s.state.sent).toHaveLength(1);

    // After it: one limited probe.
    s.state.respond = () => ({ ok: true });
    clock = new Date(h!.cooldownUntil!.getTime() + 1);
    await drainDueBoards(deps(s, "worker-c"));
    expect(s.state.limitsSeen.at(-1)).toMatchObject({ maxListingPages: 2, maxDetailPages: 3 });
    expect(await health(id)).toMatchObject({ state: "recovering", recoverySuccesses: 1 });
    clock = new Date((await board(id)).nextSyncAt!.getTime() + 1);
    await drainDueBoards(deps(s, "worker-c"));
    expect(await health(id)).toMatchObject({ state: "healthy", blockedCount: 0 });
  });

  it("a source already failing on a challenge when the policy starts is paused without probing it", async () => {
    const s = scriptedWorkday();
    const id = await addBoard({ lastErrorCode: "rate_limited", consecutiveFailures: 12 });
    await drainDueBoards(deps(s));
    expect(s.state.sent).toHaveLength(0);
    expect(await health(id)).toMatchObject({ state: "blocked", blockedCount: 1 });
    expect(await lastRun(id)).toMatchObject({ status: "skipped", errorCode: "cooldown" });
    expect((await board(id)).nextSyncAt!.getTime() - clock.getTime()).toBeGreaterThanOrEqual(72 * H);
  });

  it("an explicit refusal (403) stops automatic syncing at once; resuming gives one limited probe", async () => {
    const s = scriptedWorkday();
    s.state.respond = () => new AtsError("http_error", "refused", 403);
    const id = await addBoard();
    await drainDueBoards(deps(s));
    expect(s.state.sent).toHaveLength(1);
    expect(await health(id)).toMatchObject({ state: "manual_only" });
    expect((await board(id)).nextSyncAt).toBeNull();
    advance(30 * 24 * H);
    await drainDueBoards(deps(s));
    expect(s.state.sent).toHaveLength(1);
    expect(await resumeSource(db, id, now())).toEqual({ ok: true });
    s.state.respond = () => ({ ok: true });
    await drainDueBoards(deps(s));
    expect(await health(id)).toMatchObject({ state: "recovering", recoverySuccesses: 1 });
  });

  it("ordinary failures degrade with backoff and do not block", async () => {
    const s = scriptedWorkday();
    s.state.respond = () => new AtsError("network", "reset");
    const id = await addBoard();
    await drainDueBoards(deps(s));
    expect(s.state.sent).toHaveLength(2); // one paced retry
    expect(await health(id)).toMatchObject({ state: "healthy", consecutiveFailures: 1 });
    clock = new Date((await board(id)).nextSyncAt!.getTime() + 1);
    await drainDueBoards(deps(s));
    expect(await health(id)).toMatchObject({ state: "degraded", consecutiveFailures: 2 });
  });
});

describe("daily request budget", () => {
  it("counts manual syncs, retries and pagination together and refuses to start without enough budget left", async () => {
    const s = scriptedWorkday();
    s.state.requests = 25;
    const a = await addBoard();
    const b = await addBoard();
    expect(await manual(s, a)).toMatchObject({ ok: true });
    await drainDueBoards(deps(s)); // b: 25 more → 50 of 60
    expect((await traffic())!.requestsUsed).toBe(50);
    // a's last sync used 25: it does not start with 10 left.
    advance(1000);
    const refused = await manual(s, a);
    expect(refused).toMatchObject({ ok: false });
    if (!refused.ok) expect(refused.message).toMatch(/budget is used up \(50\/60\)/);
    await db.employerBoard.update({ where: { id: b }, data: { nextSyncAt: now() } });
    await drainDueBoards(deps(s));
    expect(await lastRun(b)).toMatchObject({ status: "skipped", errorCode: "budget_exhausted" });
    expect((await board(b)).nextSyncAt!.getTime()).toBeGreaterThanOrEqual(new Date("2030-01-02T00:00:00Z").getTime());
    expect(s.state.sent).toHaveLength(50);

    // A new UTC day resets it (state is in the database, so a restarted worker sees the same).
    clock = new Date("2030-01-02T05:00:00Z");
    expect(await manual(s, a)).toMatchObject({ ok: true });
    expect(await traffic()).toMatchObject({ budgetDay: "2030-01-02", requestsUsed: 25 });
  });

  it("a sync that runs out of budget mid-way stops, changes no health state and resumes after the reset", async () => {
    const s = scriptedWorkday();
    s.state.requests = 70;
    const id = await addBoard();
    await drainDueBoards(deps(s));
    expect(s.state.sent).toHaveLength(60);
    expect(await lastRun(id)).toMatchObject({ status: "failed", errorCode: "quota_exhausted", pagesFetched: 60 });
    expect(await health(id)).toMatchObject({ state: "healthy", lastOutcome: "budget" });
    expect((await traffic())!.requestsUsed).toBe(60);
    expect((await board(id)).nextSyncAt!.getTime()).toBeGreaterThanOrEqual(new Date("2030-01-02T00:00:00Z").getTime());
  });
});

describe("one Workday sync at a time across processes", () => {
  it("two workers draining at once never run two governed syncs together", async () => {
    const s = scriptedWorkday();
    s.state.holdMs = 150;
    const ids = [await addBoard(), await addBoard(), await addBoard()];
    await Promise.all([drainDueBoards(deps(s, "worker-a")), drainDueBoards(deps(s, "worker-b"))]);
    expect(s.state.maxActive).toBe(1);
    const runs = await db.boardSyncRun.findMany({ where: { boardId: { in: ids } } });
    expect(runs.filter((r) => r.status === "succeeded").length).toBeGreaterThanOrEqual(1);
    for (const r of runs.filter((x) => x.status === "skipped")) expect(r.errorCode).toBe("provider_busy");
    expect((await traffic())!.leaseOwner).toBeNull();
  });

  it("a manual Sync now while the worker holds the slot is refused; a crashed holder's slot is reclaimed after its lease", async () => {
    const s = scriptedWorkday();
    const id = await addBoard();
    const held = await acquireSlot(db, { policy, owner: "crashed-worker", now: now(), needed: 5 });
    expect(held.ok).toBe(true);
    expect(await manual(s, id)).toMatchObject({ ok: false, code: "sync_in_progress" });
    expect(await acquireSlot(db, { policy, owner: "other", now: now(), needed: 5 })).toMatchObject({ ok: false, reason: "busy" });
    advance(policy.slotLeaseMs + 1000);
    expect(await manual(s, id)).toMatchObject({ ok: true });
    // Releasing with someone else's owner id changes nothing.
    await releaseSlot(db, { provider: "workday", owner: "crashed-worker", now: now(), used: 99, lastRequestAt: null });
    expect((await traffic())!.requestsUsed).toBe(3);
  });

  it("concurrent claims of the slot: exactly one wins", async () => {
    const results = await Promise.all(Array.from({ length: 6 }, (_, i) => acquireSlot(db, { policy, owner: `p${i}`, now: now(), needed: 5 })));
    expect(results.filter((r) => r.ok)).toHaveLength(1);
  });
});

describe("dashboard view", () => {
  it("shows state, failure, next allowed sync, budget use and the 14-day strip; a cooldown cannot be cut short by Resume", async () => {
    const s = scriptedWorkday();
    const ok = await addBoard();
    await drainDueBoards(deps(s));
    s.state.respond = () => new AtsError("bot_challenge", "Workday answered with a bot-protection challenge (HTTP 429).", 429);
    const blocked = await addBoard();
    advance(60_000);
    await drainDueBoards(deps(s));
    const v = (await loadGovernedSources(db, policies, now()))!;
    expect(v.providers[0]).toMatchObject({ provider: "workday", budget: 60, usedToday: 4, slotHeld: false });
    expect(v.states).toMatchObject({ healthy: 1, blocked: 1 });
    const b = v.sources.find((x) => x.boardId === blocked)!;
    expect(b).toMatchObject({ state: "blocked", lastFailureCode: "bot_challenge", requestsToday: 1, newJobs14d: 0 });
    expect(b.days.at(-1)).toEqual({ day: "2030-01-01", outcome: "challenge", requests: 1 });
    expect(b.nextSyncAt).toBe(b.cooldownUntil);
    const h = v.sources.find((x) => x.boardId === ok)!;
    expect(h).toMatchObject({ state: "healthy", requestsToday: 3, newJobs14d: 1, eligible14d: 1 });
    expect(h.days).toHaveLength(14);
    expect(await resumeSource(db, blocked, now())).toMatchObject({ ok: false });
    expect(await loadGovernedSources(db, {}, now())).toBeNull();
  });
});
