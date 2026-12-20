/**
 * Enforcement of source traffic policies (lib/ats/source-policy.ts) shared by
 * the worker and the web process (manual Sync now), through PostgreSQL:
 *
 * - `acquireSlot` atomically takes the provider's single sync slot (a lease
 *   row in `source_traffic`) if the daily budget allows, so only one sync of
 *   the provider runs at a time anywhere; a crashed holder's lease expires.
 * - `governTransport` paces every request (pages, details, robots.txt and
 *   retry attempts) to at least `minRequestGapMs` apart, counts it against the
 *   allowance taken with the slot, and stops at once after a challenge or an
 *   access refusal: no further request is sent in that sync.
 * - `releaseSlot` adds the requests actually sent to the day's total.
 *
 * Two small writes per sync; nothing is polled.
 */
import type { Prisma, PrismaClient } from "../generated/prisma/client";
import type { SiteFetcher } from "../discovery/net";
import type { AtsProvider } from "../types";
import { AtsError, withRetries, type HttpTransport, type SafeHeaders } from "./http";
import { budgetDay, budgetResetAt, INITIAL_HEALTH, type SourceHealthSnapshot, type SourceHealthState, type SourceTrafficPolicy } from "./source-policy";

type Db = PrismaClient | Prisma.TransactionClient;

export type SlotResult =
  | { ok: true; allowance: number; lastRequestAt: Date | null }
  | { ok: false; reason: "busy"; retryAt: Date }
  | { ok: false; reason: "budget"; retryAt: Date; used: number };

/**
 * Takes the provider's sync slot. `needed` is the least budget a sync should
 * have left to start (the board's last request count, at least the policy floor).
 */
export async function acquireSlot(prisma: Db, input: { policy: SourceTrafficPolicy; owner: string; now: Date; needed: number }): Promise<SlotResult> {
  const { policy, owner, now } = input;
  const day = budgetDay(now);
  const expires = new Date(now.getTime() + policy.slotLeaseMs);
  await prisma.$executeRaw`
    INSERT INTO "source_traffic" ("provider", "budget_day", "requests_used", "updated_at")
    VALUES (${policy.provider}::"source_provider", ${day}, 0, ${now})
    ON CONFLICT ("provider") DO NOTHING`;
  const needed = Math.max(policy.minRequestsToStart, Math.min(input.needed, policy.dailyRequestBudget));
  // One statement: roll the budget over at a new UTC day, then claim only if the lease is free and budget remains.
  const rows = await prisma.$queryRaw<{ requests_used: number; last_request_at: Date | null }[]>`
    UPDATE "source_traffic" SET
      "budget_day" = ${day},
      "requests_used" = CASE WHEN "budget_day" = ${day} THEN "requests_used" ELSE 0 END,
      "lease_owner" = ${owner}, "lease_expires_at" = ${expires}, "updated_at" = ${now}
    WHERE "provider" = ${policy.provider}::"source_provider"
      AND ("lease_owner" IS NULL OR "lease_expires_at" < ${now} OR "lease_owner" = ${owner})
      AND (CASE WHEN "budget_day" = ${day} THEN "requests_used" ELSE 0 END) + ${needed} <= ${policy.dailyRequestBudget}
    RETURNING "requests_used", "last_request_at"`;
  if (rows[0]) return { ok: true, allowance: policy.dailyRequestBudget - rows[0].requests_used, lastRequestAt: rows[0].last_request_at };
  const row = await prisma.sourceTraffic.findUnique({ where: { provider: policy.provider }, select: { budgetDay: true, requestsUsed: true, leaseOwner: true, leaseExpiresAt: true } });
  const used = row && row.budgetDay === day ? row.requestsUsed : 0;
  if (row?.leaseOwner && row.leaseExpiresAt && row.leaseExpiresAt >= now && row.leaseOwner !== owner) {
    return { ok: false, reason: "busy", retryAt: new Date(Math.min(row.leaseExpiresAt.getTime(), now.getTime() + 3 * 60_000)) };
  }
  return { ok: false, reason: "budget", retryAt: budgetResetAt(now), used };
}

/** Releases the slot (only the holder's) and records the requests sent. Safe to call more than once per sync with used=0. */
export function releaseSlot(prisma: PrismaClient, input: { provider: AtsProvider; owner: string; now: Date; used: number; lastRequestAt: Date | null }) {
  const day = budgetDay(input.now);
  return prisma.$executeRaw`
    UPDATE "source_traffic" SET
      "requests_used" = (CASE WHEN "budget_day" = ${day} THEN "requests_used" ELSE 0 END) + ${input.used},
      "budget_day" = ${day},
      "last_request_at" = COALESCE(${input.lastRequestAt}, "last_request_at"),
      "lease_owner" = NULL, "lease_expires_at" = NULL, "updated_at" = ${input.now}
    WHERE "provider" = ${input.provider}::"source_provider" AND "lease_owner" = ${input.owner}`;
}

export interface GovernedTransport extends HttpTransport {
  /** Requests sent (every attempt, including retries and robots.txt). */
  readonly used: number;
  readonly lastRequestAt: Date | null;
}

const STOP_CODES = new Set(["bot_challenge", "blocked_host"]);
const isStop = (e: unknown): e is AtsError => e instanceof AtsError && (STOP_CODES.has(e.code) || e.status === 401 || e.status === 403);

/**
 * Wraps the raw (unretried) transport: each attempt waits for the provider's
 * request gap, is counted, and is refused once the allowance is spent or the
 * source has challenged or refused. Retries (policy.inRequestRetries) sit
 * outside the pacing, so every attempt is paced and counted too.
 */
export function governTransport(
  base: HttpTransport,
  input: {
    policy: SourceTrafficPolicy;
    allowance: number;
    lastRequestAt: Date | null;
    clock?: () => number;
    sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
  },
): GovernedTransport {
  const raw = base.unwrapped ?? base;
  const clock = input.clock ?? Date.now;
  const sleep = input.sleep ?? abortableSleep;
  let used = 0;
  let last = input.lastRequestAt?.getTime() ?? null;
  let stopped: AtsError | null = null;

  async function gate<T>(signal: AbortSignal | undefined, call: () => Promise<T>): Promise<T> {
    if (stopped) throw stopped;
    if (used >= input.allowance) {
      throw new AtsError("quota_exhausted", `The daily ${input.policy.provider} request budget (${input.policy.dailyRequestBudget}) is used up; syncing resumes after it resets at 00:00 UTC.`);
    }
    if (last !== null) {
      const wait = last + input.policy.minRequestGapMs - clock();
      if (wait > 0) await sleep(wait, signal);
    }
    used++;
    last = clock();
    try {
      return await call();
    } catch (error) {
      if (isStop(error)) stopped = error;
      throw error;
    }
  }

  const paced: HttpTransport = {
    getJson: (url, options) => gate(options.signal, () => raw.getJson(url, options)),
    ...(raw.postJson ? { postJson: (url: string, body: unknown, options: { signal?: AbortSignal; timeoutMs?: number; headers?: SafeHeaders }) => gate(options.signal, () => raw.postJson!(url, body, options)) } : {}),
    ...(raw.site
      ? {
          site: (options?: { strictRobots?: boolean; minIntervalMs?: number }): SiteFetcher => {
            const inner = raw.site!(options);
            return {
              get requests() {
                return inner.requests;
              },
              fetchPage: (url, signal, o) => gate(signal, () => inner.fetchPage(url, signal, o)),
              ...(inner.allowed ? { allowed: (url: string, signal?: AbortSignal) => gate(signal, () => inner.allowed!(url, signal)) } : {}),
            };
          },
        }
      : {}),
  };
  const retried = withRetries(paced, { maxRetries: input.policy.inRequestRetries, baseDelayMs: 2_000, maxDelayMs: input.policy.maxRetryAfterWaitMs }, { sleep });
  return {
    ...retried,
    getJsonOnce: retried.getJson,
    get used() {
      return used;
    },
    get lastRequestAt() {
      return last === null ? null : new Date(last);
    },
  };
}

function abortableSleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new AtsError("cancelled", "The sync was cancelled."));
    const t = setTimeout(resolve, ms);
    signal?.addEventListener("abort", () => (clearTimeout(t), reject(new AtsError("cancelled", "The sync was cancelled."))), { once: true });
  });
}

// ---------------------------------------------------------------------------
// Health rows
// ---------------------------------------------------------------------------

export interface StoredHealth extends SourceHealthSnapshot {
  lastRequests: number | null;
  exists: boolean;
}

/**
 * The board's health. A board without a row starts HEALTHY, except one that
 * is already failing on a challenge (or the old `rate_limited` label a
 * challenge used to get): it starts BLOCKED with a fresh cooldown, so turning
 * the policy on does not probe challenged sources again.
 */
export async function loadHealth(
  prisma: Db,
  board: { id: string; consecutiveFailures: number; lastErrorCode: string | null },
  policy: SourceTrafficPolicy,
  now: Date,
): Promise<StoredHealth> {
  const row = await prisma.sourceHealth.findUnique({ where: { boardId: board.id } });
  if (row) {
    return {
      exists: true,
      state: row.state as SourceHealthState,
      blockedCount: row.blockedCount,
      recoverySuccesses: row.recoverySuccesses,
      consecutiveFailures: row.consecutiveFailures,
      cooldownUntil: row.cooldownUntil,
      lastRequests: row.lastRequests,
    };
  }
  const challenged = board.lastErrorCode === "bot_challenge" || (board.lastErrorCode === "rate_limited" && board.consecutiveFailures >= 3);
  if (!challenged) return { ...INITIAL_HEALTH, exists: false, lastRequests: null };
  return {
    exists: false,
    state: "blocked",
    blockedCount: 1,
    recoverySuccesses: 0,
    consecutiveFailures: board.consecutiveFailures,
    cooldownUntil: new Date(now.getTime() + policy.health.blockedCooldownHours * 3_600_000),
    lastRequests: null,
  };
}

export function saveHealth(
  prisma: PrismaClient,
  input: { boardId: string; provider: AtsProvider; previous: SourceHealthState | null; next: SourceHealthSnapshot & { reason: string }; outcome: string; lastRequests: number | null; now: Date },
) {
  const data = {
    state: input.next.state,
    reason: input.next.reason.slice(0, 500),
    blockedCount: input.next.blockedCount,
    recoverySuccesses: input.next.recoverySuccesses,
    consecutiveFailures: input.next.consecutiveFailures,
    cooldownUntil: input.next.cooldownUntil,
    lastOutcome: input.outcome,
    ...(input.lastRequests !== null ? { lastRequests: input.lastRequests } : {}),
    ...(input.previous !== input.next.state ? { stateSince: input.now } : {}),
  };
  return prisma.sourceHealth.upsert({
    where: { boardId: input.boardId },
    create: { boardId: input.boardId, provider: input.provider, stateSince: input.now, ...data },
    update: data,
  });
}

/** Owner action: a MANUAL_ONLY board gets one limited probe now (RECOVERING). A cooldown is not cut short. */
export async function resumeSource(prisma: PrismaClient, boardId: string, now: Date): Promise<{ ok: true } | { ok: false; message: string }> {
  const board = await prisma.employerBoard.findUnique({ where: { id: boardId }, select: { id: true, provider: true, enabled: true, isDemo: true } });
  if (!board || !board.enabled || board.isDemo) return { ok: false, message: "Only an enabled board can be resumed." };
  const current = await prisma.sourceHealth.findUnique({ where: { boardId }, select: { state: true, cooldownUntil: true } });
  if (current?.state === "blocked" && current.cooldownUntil && current.cooldownUntil > now) {
    return { ok: false, message: `This source is in a cooldown after a bot-protection challenge until ${current.cooldownUntil.toISOString()}; it is probed automatically after that.` };
  }
  await prisma.$transaction([
    prisma.sourceHealth.upsert({
      where: { boardId },
      create: { boardId, provider: board.provider, state: "recovering", stateSince: now, reason: "Resumed by you: one limited probe.", recoverySuccesses: 0, cooldownUntil: null },
      update: { state: "recovering", stateSince: now, reason: "Resumed by you: one limited probe.", recoverySuccesses: 0, cooldownUntil: null },
    }),
    prisma.employerBoard.update({ where: { id: boardId }, data: { nextSyncAt: now } }),
  ]);
  return { ok: true };
}
