/**
 * Adaptive source health and traffic policy: pure rules and the paced,
 * budgeted transport. Offline (scripted transports, simulated clock).
 */
import { describe, expect, it } from "vitest";
import { AtsError, type HttpTransport } from "./http";
import {
  classifyHealthOutcome,
  cooldownHours,
  INITIAL_HEALTH,
  mayStart,
  nextScheduledSlot,
  nextSourceHealth,
  staggeredSlot,
  trafficPoliciesFromEnv,
  WORKDAY_TRAFFIC_POLICY as P,
  type HealthOutcome,
  type SourceHealthSnapshot,
} from "./source-policy";
import { governTransport } from "./source-governor";
import { workdayAdapter } from "./providers/workday";
import { fakeWorkday, workdayDetail } from "../careers/__fixtures__/fake";

const H = 3_600_000;
const t0 = new Date("2027-02-01T00:00:00Z");
const step = (s: SourceHealthSnapshot, outcome: HealthOutcome, now = t0, extra: { retryAfterMs?: number } = {}) => nextSourceHealth({ current: s, outcome, now, policy: P, sourceId: "board-1", ...extra });

describe("configuration", () => {
  it("is off unless PROREZ_SOURCE_GOVERNOR names a provider; thresholds and budgets are configurable and validated", () => {
    expect(trafficPoliciesFromEnv({})).toEqual({});
    expect(trafficPoliciesFromEnv({ PROREZ_SOURCE_GOVERNOR: "off" })).toEqual({});
    const p = trafficPoliciesFromEnv({ PROREZ_SOURCE_GOVERNOR: "workday", PROREZ_WORKDAY_DAILY_REQUEST_BUDGET: "300", PROREZ_SOURCE_BLOCKED_COOLDOWN_HOURS: "48" }).workday!;
    expect(p).toMatchObject({ dailyRequestBudget: 300, syncsPerDay: 2, minRequestGapMs: 1000, health: { blockedCooldownHours: 48, maxCooldownHours: 336 } });
    expect(() => trafficPoliciesFromEnv({ PROREZ_SOURCE_GOVERNOR: "greenhouse" })).toThrow(/no traffic policy/);
    expect(() => trafficPoliciesFromEnv({ PROREZ_SOURCE_GOVERNOR: "workday", PROREZ_WORKDAY_MIN_REQUEST_GAP_MS: "250" })).toThrow(/between 1000/);
    expect(() => trafficPoliciesFromEnv({ PROREZ_SOURCE_GOVERNOR: "workday", PROREZ_WORKDAY_SYNCS_PER_DAY: "6" })).toThrow();
  });
});

describe("outcome classification separates access restrictions from errors, empty results and parsing failures", () => {
  it.each([
    [{ status: "succeeded", fetched: 3 }, "success"],
    [{ status: "partial", fetched: 0 }, "empty"],
    [{ status: "failed", errorCode: "bot_challenge" }, "challenge"],
    [{ status: "failed", errorCode: "http_error", httpStatus: 403 }, "access_denied"],
    [{ status: "failed", errorCode: "http_error", httpStatus: 401 }, "access_denied"],
    [{ status: "failed", errorCode: "blocked_host" }, "access_denied"],
    [{ status: "failed", errorCode: "http_error", httpStatus: 503 }, "transient"],
    [{ status: "failed", errorCode: "network" }, "transient"],
    [{ status: "failed", errorCode: "timeout" }, "transient"],
    [{ status: "failed", errorCode: "rate_limited" }, "rate_limited"],
    [{ status: "failed", errorCode: "invalid_response" }, "parse"],
    [{ status: "failed", errorCode: "not_found" }, "config"],
    [{ status: "failed", errorCode: "quota_exhausted" }, "budget"],
    [{ status: "failed", errorCode: "cancelled" }, "neutral"],
  ] as const)("%j → %s", (input, expected) => {
    expect(classifyHealthOutcome(input)).toBe(expected);
  });
});

describe("scheduling: at most two staggered syncs a day for a healthy source", () => {
  it("slots are fixed per source, 12 h apart, and survive restarts (derived from the id, not memory)", () => {
    const a = staggeredSlot("board-a", t0, 12 * H);
    const b = staggeredSlot("board-b", t0, 12 * H);
    expect(a.getTime()).not.toBe(b.getTime());
    expect(staggeredSlot("board-a", new Date(a.getTime() + 1), 12 * H).getTime() - a.getTime()).toBe(12 * H);
    expect(staggeredSlot("board-a", t0, 12 * H).getTime()).toBe(a.getTime()); // same answer after a "restart"
  });

  it("never schedules more than two syncs in any 24 h, whatever the run times", () => {
    let now = t0;
    const runs: number[] = [];
    for (let i = 0; i < 20; i++) {
      const next = nextScheduledSlot(P, "board-x", "healthy", now);
      runs.push(next.getTime());
      now = new Date(next.getTime() + 7 * 60_000); // the run takes a few minutes
    }
    for (const r of runs) expect(runs.filter((x) => x >= r && x < r + 24 * H).length).toBeLessThanOrEqual(2);
    expect(runs[1] - runs[0]).toBe(12 * H);
  });

  it("eleven sources spread over the day instead of running together", () => {
    const hours = Array.from({ length: 11 }, (_, i) => staggeredSlot(`b${i}-${"x".repeat(i)}`, t0, 12 * H).getUTCHours());
    expect(new Set(hours).size).toBeGreaterThanOrEqual(6);
  });
});

describe("state machine", () => {
  it("HEALTHY → DEGRADED after repeated ordinary failures, with exponential backoff and Retry-After as a floor", () => {
    const f1 = step(INITIAL_HEALTH, "transient");
    expect(f1).toMatchObject({ state: "healthy", consecutiveFailures: 1 });
    expect(f1.nextSyncAt!.getTime() - t0.getTime()).toBe(30 * 60_000);
    const f2 = step(f1, "transient");
    expect(f2).toMatchObject({ state: "degraded", consecutiveFailures: 2 });
    expect(f2.nextSyncAt!.getTime() - t0.getTime()).toBe(60 * 60_000);
    const f6 = [3, 4, 5, 6].reduce((s) => step(s, "parse"), f2 as SourceHealthSnapshot);
    expect(step(f6, "transient").nextSyncAt!.getTime() - t0.getTime()).toBe(24 * H); // capped at the degraded period
    const rl = step(INITIAL_HEALTH, "rate_limited", t0, { retryAfterMs: 5 * H });
    expect(rl.nextSyncAt!.getTime() - t0.getTime()).toBe(5 * H);
    expect(step(f2, "success")).toMatchObject({ state: "healthy", consecutiveFailures: 0 });
  });

  it("a challenge BLOCKS for 72 h, doubling per further challenge, then MANUAL_ONLY; no probe during the cooldown", () => {
    const b1 = step(INITIAL_HEALTH, "challenge");
    expect(b1).toMatchObject({ state: "blocked", blockedCount: 1 });
    const wait = b1.cooldownUntil!.getTime() - t0.getTime();
    expect(wait).toBeGreaterThanOrEqual(72 * H);
    expect(wait).toBeLessThan(73 * H);
    expect(b1.nextSyncAt).toEqual(b1.cooldownUntil);
    expect(mayStart(b1, "scheduled", new Date(t0.getTime() + 71 * H)).ok).toBe(false);
    expect(mayStart(b1, "manual", new Date(t0.getTime() + 71 * H)).ok).toBe(false); // not probed early by hand either
    expect(mayStart(b1, "scheduled", b1.cooldownUntil!).ok).toBe(true);

    const probeAt = b1.cooldownUntil!;
    const b2 = step(b1, "challenge", probeAt);
    expect(b2).toMatchObject({ state: "blocked", blockedCount: 2 });
    expect(b2.cooldownUntil!.getTime() - probeAt.getTime()).toBeGreaterThanOrEqual(144 * H);
    const b3 = step(b2, "challenge", b2.cooldownUntil!);
    expect(b3).toMatchObject({ state: "manual_only", nextSyncAt: null });
    expect(mayStart(b3, "scheduled", new Date("2030-01-01")).ok).toBe(false);
    expect(mayStart(b3, "manual", new Date("2030-01-01")).ok).toBe(true);
    expect(cooldownHours({ ...P.health, blockedCooldownHours: 200 }, 3)).toBe(336);
  });

  it("after the cooldown: RECOVERING with daily limited syncs, HEALTHY after two successes; an empty answer is not recovery", () => {
    const b1 = step(INITIAL_HEALTH, "challenge");
    const r1 = step(b1, "success", b1.cooldownUntil!);
    expect(r1).toMatchObject({ state: "recovering", recoverySuccesses: 1, blockedCount: 1 });
    const gap = r1.nextSyncAt!.getTime() - b1.cooldownUntil!.getTime();
    expect(gap).toBeGreaterThanOrEqual(12 * H);
    expect(gap).toBeLessThanOrEqual(36 * H);
    const e = step(r1, "empty", r1.nextSyncAt!);
    expect(e).toMatchObject({ state: "recovering", recoverySuccesses: 1 });
    const r2 = step(e, "success", e.nextSyncAt!);
    expect(r2).toMatchObject({ state: "healthy", blockedCount: 0, recoverySuccesses: 0 });
    // A challenge while recovering escalates the cooldown.
    expect(step(r1, "challenge", r1.nextSyncAt!)).toMatchObject({ state: "blocked", blockedCount: 2 });
    // A network error while recovering waits a day; it is not a challenge.
    const n = step(r1, "transient", r1.nextSyncAt!);
    expect(n).toMatchObject({ state: "recovering" });
    expect(n.nextSyncAt!.getTime() - r1.nextSyncAt!.getTime()).toBe(24 * H);
  });

  it("explicit access refusals and missing sources stop automatic syncing at once; they are not retried", () => {
    expect(step(INITIAL_HEALTH, "access_denied")).toMatchObject({ state: "manual_only", nextSyncAt: null });
    expect(step(INITIAL_HEALTH, "config")).toMatchObject({ state: "manual_only", nextSyncAt: null });
  });

  it("an exhausted budget or an interruption changes no state", () => {
    const b = step({ ...INITIAL_HEALTH, state: "degraded", consecutiveFailures: 2 }, "budget", new Date("2027-02-01T15:00:00Z"));
    expect(b).toMatchObject({ state: "degraded", consecutiveFailures: 2 });
    expect(b.nextSyncAt!.getTime()).toBeGreaterThanOrEqual(new Date("2027-02-02T00:00:00Z").getTime());
    expect(step(INITIAL_HEALTH, "neutral")).toMatchObject({ state: "healthy", consecutiveFailures: 0 });
  });
});

/** Scripted raw transport that records the simulated time of each attempt. */
function scripted(respond: (n: number, url: string) => unknown) {
  let clock = 0;
  const times: number[] = [];
  const raw: HttpTransport = {
    async getJson(url) {
      times.push(clock);
      const r = respond(times.length, url);
      if (r instanceof Error) throw r;
      return r;
    },
    async postJson(url) {
      times.push(clock);
      const r = respond(times.length, url);
      if (r instanceof Error) throw r;
      return r;
    },
  };
  const sleep = async (ms: number) => {
    clock += ms;
  };
  return { raw, times, clock: () => clock, sleep, advance: (ms: number) => (clock += ms) };
}

describe("governed transport", () => {
  it("spaces every request at least 1 s apart, including the first after the previous sync's last request", async () => {
    const s = scripted(() => ({ ok: true }));
    const g = governTransport(s.raw, { policy: P, allowance: 100, lastRequestAt: new Date(-400), clock: s.clock, sleep: s.sleep });
    for (let i = 0; i < 5; i++) await g.getJson("https://x.wd1.myworkdayjobs.com/a", {});
    expect(s.times).toEqual([600, 1600, 2600, 3600, 4600]);
    expect(g.used).toBe(5);
  });

  it("retries are paced and counted against the budget; the budget stops the sync", async () => {
    const s = scripted((n) => (n === 1 ? new AtsError("network", "reset") : { ok: true }));
    const g = governTransport(s.raw, { policy: P, allowance: 3, lastRequestAt: null, clock: s.clock, sleep: s.sleep });
    await g.getJson("https://x.wd1.myworkdayjobs.com/a", {});
    expect(g.used).toBe(2); // the failed attempt and its retry
    expect(s.times[1] - s.times[0]).toBeGreaterThanOrEqual(1000);
    await g.getJson("https://x.wd1.myworkdayjobs.com/b", {});
    await expect(g.getJson("https://x.wd1.myworkdayjobs.com/c", {})).rejects.toMatchObject({ code: "quota_exhausted" });
    expect(s.times).toHaveLength(3);
  });

  it("honours a short Retry-After and gives up on a long one (the scheduler waits it out)", async () => {
    const short = scripted((n) => (n === 1 ? new AtsError("rate_limited", "slow down", 429, 20_000) : { ok: true }));
    const g = governTransport(short.raw, { policy: P, allowance: 10, lastRequestAt: null, clock: short.clock, sleep: short.sleep });
    await g.getJson("https://x.wd1.myworkdayjobs.com/a", {});
    expect(short.times[1] - short.times[0]).toBeGreaterThanOrEqual(20_000);
    const long = scripted(() => new AtsError("rate_limited", "slow down", 429, 3_600_000));
    const g2 = governTransport(long.raw, { policy: P, allowance: 10, lastRequestAt: null, clock: long.clock, sleep: long.sleep });
    await expect(g2.getJson("https://x.wd1.myworkdayjobs.com/a", {})).rejects.toMatchObject({ code: "rate_limited", retryAfterMs: 3_600_000 });
    expect(long.times).toHaveLength(1);
  });

  it("stops immediately on a challenge or an access refusal: no retry, no further request", async () => {
    for (const err of [new AtsError("bot_challenge", "challenge", 429), new AtsError("http_error", "refused", 403)]) {
      const s = scripted(() => err);
      const g = governTransport(s.raw, { policy: P, allowance: 50, lastRequestAt: null, clock: s.clock, sleep: s.sleep });
      await expect(g.getJson("https://x.wd1.myworkdayjobs.com/a", {})).rejects.toBe(err);
      await expect(g.postJson!("https://x.wd1.myworkdayjobs.com/b", {}, {})).rejects.toBe(err);
      expect(s.times).toHaveLength(1);
    }
  });

  it("a Workday sync that meets a challenge on a detail page sends nothing after it", async () => {
    const BASE = "https://acme.wd3.myworkdayjobs.com/wday/cxs/acme/external";
    const items = Array.from({ length: 6 }, (_, i) => ({ title: `Software Intern ${i}`, externalPath: `/job/x/Software-Intern_R${i}`, locationsText: "Toronto, ON", bulletFields: [`R${i}`] }));
    const fake = fakeWorkday({ [BASE]: { total: 6, items, details: { [items[0].externalPath]: workdayDetail({ title: "Software Intern 0", location: "Toronto, ON" }) } } });
    let gets = 0;
    const raw: HttpTransport = {
      postJson: fake.postJson,
      async getJson(url, o) {
        gets++;
        if (gets === 2) throw new AtsError("bot_challenge", "challenge", 429);
        return fake.getJson(url, o);
      },
    };
    const s = scripted(() => null);
    const g = governTransport(raw, { policy: P, allowance: 50, lastRequestAt: null, clock: s.clock, sleep: s.sleep });
    await expect(workdayAdapter.fetchPostings("acme.wd3/external", { transport: g, limits: { minIntervalMs: 0, maxDetailPages: 6 } })).rejects.toMatchObject({ code: "bot_challenge" });
    expect(gets).toBe(2);
    expect(g.used).toBe(3); // listing page + two details
  });

  it("under the policy, titles that cannot qualify get no detail request", async () => {
    const BASE = "https://acme.wd3.myworkdayjobs.com/wday/cxs/acme/external";
    const items = [
      { title: "Senior Staff Engineer", externalPath: "/job/x/Senior_R1", locationsText: "2 Locations", bulletFields: ["R1"] },
      { title: "Software Developer Intern", externalPath: "/job/x/Intern_R2", locationsText: "2 Locations", bulletFields: ["R2"] },
    ];
    const fake = fakeWorkday({ [BASE]: { total: 2, items, details: { "/job/x/Intern_R2": workdayDetail({ title: "Software Developer Intern", location: "Toronto, ON" }) } } });
    await workdayAdapter.fetchPostings("acme.wd3/external", { transport: fake, limits: { minIntervalMs: 0, ...P.limits } });
    expect(fake.calls.filter((c) => c.startsWith("GET"))).toEqual([`GET ${BASE}/job/x/Intern_R2`]);
  });
});
