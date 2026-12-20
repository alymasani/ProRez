/**
 * Adaptive source health and traffic policy (pure: no database, no clock).
 *
 * A provider with a traffic policy (Workday first) is "governed":
 * - one sync at a time across every process, at most one request per
 *   `minRequestGapMs` across all of the provider's sources, and a daily request
 *   budget that pagination, retries and manual syncs all count against
 *   (enforced by lib/ats/source-governor.ts);
 * - each source moves through HEALTHY → DEGRADED → BLOCKED → RECOVERING →
 *   MANUAL_ONLY by the rules in `nextSourceHealth`, which decide when it may be
 *   synced next.
 *
 * Access restrictions (bot challenges, 401/403, robots refusals) are never
 * worked around: a challenge starts a cooldown, an explicit refusal stops
 * automatic syncing. Nothing here assumes request volume caused a block.
 */
import type { AtsProvider } from "../types";
import type { ExtractionLimits } from "./types";

export const SOURCE_HEALTH_STATES = ["healthy", "degraded", "blocked", "recovering", "manual_only"] as const;
export type SourceHealthState = (typeof SOURCE_HEALTH_STATES)[number];

export interface HealthThresholds {
  /** First cooldown after a bot challenge; doubles on each further challenge. */
  blockedCooldownHours: number;
  /** Upper bound of a single cooldown. */
  maxCooldownHours: number;
  /** Challenges in a row (without reaching HEALTHY in between) before automatic syncing stops. */
  manualOnlyAfterBlocks: number;
  /** Consecutive ordinary failures before a HEALTHY source is DEGRADED. */
  degradeAfterFailures: number;
  /** Successful syncs in RECOVERING before the source is HEALTHY again. */
  recoverAfterSuccesses: number;
  /** First retry delay after an ordinary failure; doubles per consecutive failure. */
  retryBaseMinutes: number;
}

export interface SourceTrafficPolicy {
  provider: AtsProvider;
  /** Scheduled syncs per day for a HEALTHY source (staggered fixed slots). */
  syncsPerDay: number;
  degradedSyncsPerDay: number;
  recoveringSyncsPerDay: number;
  /** Minimum gap between any two requests to this provider, across all of its sources. */
  minRequestGapMs: number;
  /** Requests per UTC day across all of the provider's sources (pages, details, robots, retries, manual syncs). */
  dailyRequestBudget: number;
  /** A sync does not start with less budget left than this. */
  minRequestsToStart: number;
  /** In-request retries of transient errors (each attempt is paced and counted). */
  inRequestRetries: number;
  /** A Retry-After longer than this is not waited out: the sync stops and is rescheduled after it. */
  maxRetryAfterWaitMs: number;
  /** How long one sync may hold the provider slot (longer than the provider's sync timeout). */
  slotLeaseMs: number;
  /** Extraction limits for HEALTHY / DEGRADED syncs. */
  limits: Partial<ExtractionLimits>;
  /** Extraction limits for a probe after a cooldown and for RECOVERING syncs. */
  recoveringLimits: Partial<ExtractionLimits>;
  health: HealthThresholds;
}

export const DEFAULT_HEALTH_THRESHOLDS: HealthThresholds = {
  blockedCooldownHours: 72,
  maxCooldownHours: 14 * 24,
  manualOnlyAfterBlocks: 3,
  degradeAfterFailures: 2,
  recoverAfterSuccesses: 2,
  retryBaseMinutes: 30,
};

/**
 * Workday budget, from measured syncs (docs/m22/ADAPTIVE_SOURCE_HEALTH.md):
 * ~10–30 requests per healthy sync with the Canada facet and qualifying-title
 * details, 11 sources × 2 syncs ≈ 440/day if every source were readable;
 * 600 leaves room for manual syncs and retries.
 */
export const WORKDAY_TRAFFIC_POLICY: SourceTrafficPolicy = {
  provider: "workday",
  syncsPerDay: 2,
  degradedSyncsPerDay: 1,
  recoveringSyncsPerDay: 1,
  minRequestGapMs: 1_000,
  dailyRequestBudget: 600,
  minRequestsToStart: 5,
  inRequestRetries: 1,
  maxRetryAfterWaitMs: 30_000,
  slotLeaseMs: 6 * 60_000,
  limits: { maxDetailPages: 20, detailScope: "qualifying" },
  recoveringLimits: { maxListingPages: 2, maxDetailPages: 3, detailScope: "qualifying" },
  health: DEFAULT_HEALTH_THRESHOLDS,
};

/** Providers that can be governed, with their default policy. Add a provider here to govern it. */
export const DEFAULT_TRAFFIC_POLICIES: Partial<Record<AtsProvider, SourceTrafficPolicy>> = {
  workday: WORKDAY_TRAFFIC_POLICY,
};

type Env = Readonly<Record<string, string | undefined>>;

function intFrom(env: Env, name: string, fallback: number, min: number, max: number): number {
  const raw = env[name];
  if (raw === undefined || raw.trim() === "") return fallback;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < min || n > max) throw new Error(`Invalid ${name} "${raw}": expected a whole number between ${min} and ${max}.`);
  return n;
}

/**
 * Governed providers and their policies. Off unless PROREZ_SOURCE_GOVERNOR
 * names providers (e.g. "workday"); invalid values fail at start-up.
 */
export function trafficPoliciesFromEnv(env: Env): Partial<Record<AtsProvider, SourceTrafficPolicy>> {
  const names = (env.PROREZ_SOURCE_GOVERNOR ?? "").split(",").map((s) => s.trim().toLowerCase()).filter(Boolean);
  const out: Partial<Record<AtsProvider, SourceTrafficPolicy>> = {};
  if (names.length === 0 || names.includes("off")) return out;
  const health: HealthThresholds = {
    blockedCooldownHours: intFrom(env, "PROREZ_SOURCE_BLOCKED_COOLDOWN_HOURS", DEFAULT_HEALTH_THRESHOLDS.blockedCooldownHours, 1, 24 * 30),
    maxCooldownHours: intFrom(env, "PROREZ_SOURCE_MAX_COOLDOWN_HOURS", DEFAULT_HEALTH_THRESHOLDS.maxCooldownHours, 1, 24 * 60),
    manualOnlyAfterBlocks: intFrom(env, "PROREZ_SOURCE_MANUAL_ONLY_AFTER_BLOCKS", DEFAULT_HEALTH_THRESHOLDS.manualOnlyAfterBlocks, 1, 20),
    degradeAfterFailures: intFrom(env, "PROREZ_SOURCE_DEGRADE_AFTER_FAILURES", DEFAULT_HEALTH_THRESHOLDS.degradeAfterFailures, 1, 50),
    recoverAfterSuccesses: intFrom(env, "PROREZ_SOURCE_RECOVER_AFTER_SUCCESSES", DEFAULT_HEALTH_THRESHOLDS.recoverAfterSuccesses, 1, 20),
    retryBaseMinutes: intFrom(env, "PROREZ_SOURCE_RETRY_BASE_MINUTES", DEFAULT_HEALTH_THRESHOLDS.retryBaseMinutes, 1, 24 * 60),
  };
  for (const name of names) {
    const base = DEFAULT_TRAFFIC_POLICIES[name as AtsProvider];
    if (!base) throw new Error(`PROREZ_SOURCE_GOVERNOR: "${name}" has no traffic policy (supported: ${Object.keys(DEFAULT_TRAFFIC_POLICIES).join(", ")}).`);
    const P = `PROREZ_${name.toUpperCase()}`;
    out[base.provider] = {
      ...base,
      syncsPerDay: intFrom(env, `${P}_SYNCS_PER_DAY`, base.syncsPerDay, 1, 4),
      minRequestGapMs: intFrom(env, `${P}_MIN_REQUEST_GAP_MS`, base.minRequestGapMs, 1_000, 60_000),
      dailyRequestBudget: intFrom(env, `${P}_DAILY_REQUEST_BUDGET`, base.dailyRequestBudget, 20, 20_000),
      health,
    };
  }
  return out;
}

// ---------------------------------------------------------------------------
// Outcomes
// ---------------------------------------------------------------------------

export type HealthOutcome =
  /** Postings were listed. */
  | "success"
  /** The source answered with no postings: access worked, but this is no evidence of recovery. */
  | "empty"
  /** Bot-protection challenge. */
  | "challenge"
  /** Explicit refusal: HTTP 401/403, robots.txt or the network policy. Never retried automatically. */
  | "access_denied"
  | "rate_limited"
  /** Network errors, timeouts, 5xx and unexpected failures. */
  | "transient"
  /** The source answered, but not in the expected shape. */
  | "parse"
  /** The source does not exist (404, invalid identifier). */
  | "config"
  /** ProRez's own daily budget ran out: not the source's fault. */
  | "budget"
  /** Cancelled or interrupted: says nothing about the source. */
  | "neutral";

export function classifyHealthOutcome(input: { status: "succeeded" | "partial" | "failed"; errorCode?: string | null; httpStatus?: number | null; fetched?: number }): HealthOutcome {
  if (input.status !== "failed") return (input.fetched ?? 0) > 0 ? "success" : "empty";
  switch (input.errorCode) {
    case "bot_challenge":
      return "challenge";
    case "blocked_host":
      return "access_denied";
    case "http_error":
      return input.httpStatus === 401 || input.httpStatus === 403 ? "access_denied" : "transient";
    case "rate_limited":
      return "rate_limited";
    case "invalid_response":
    case "too_large":
      return "parse";
    case "not_found":
    case "invalid_board":
      return "config";
    case "quota_exhausted":
      return "budget";
    case "cancelled":
    case "stale":
      return "neutral";
    default:
      return "transient";
  }
}

// ---------------------------------------------------------------------------
// Scheduling
// ---------------------------------------------------------------------------

const DAY_MS = 86_400_000;

/** Stable 0..1 fraction per source, so sources spread over the day and keep their slot across restarts. */
export function phaseFraction(sourceId: string): number {
  let h = 2166136261;
  for (let i = 0; i < sourceId.length; i++) {
    h ^= sourceId.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0) / 4294967296;
}

/**
 * First fixed slot at or after `earliest`. Slots are `periodMs` apart at a
 * per-source offset from UTC midnight, so each source syncs at most
 * DAY/period times a day and sources do not run back to back.
 */
export function staggeredSlot(sourceId: string, earliest: Date, periodMs: number): Date {
  const phase = Math.floor(phaseFraction(sourceId) * periodMs);
  const dayStart = Math.floor(earliest.getTime() / DAY_MS) * DAY_MS;
  let t = dayStart - periodMs + phase;
  while (t < earliest.getTime()) t += periodMs;
  return new Date(t);
}

export function periodFor(policy: SourceTrafficPolicy, state: SourceHealthState): number {
  const perDay = state === "healthy" ? policy.syncsPerDay : state === "degraded" ? policy.degradedSyncsPerDay : policy.recoveringSyncsPerDay;
  return Math.round(DAY_MS / Math.max(1, perDay));
}

/** Next scheduled sync after a normal run in `state`: the next staggered slot at least half a period away. */
export function nextScheduledSlot(policy: SourceTrafficPolicy, sourceId: string, state: SourceHealthState, now: Date): Date {
  const period = periodFor(policy, state);
  return staggeredSlot(sourceId, new Date(now.getTime() + period / 2), period);
}

/** Start of the next UTC day: when the daily budget resets. */
export function budgetResetAt(now: Date): Date {
  return new Date((Math.floor(now.getTime() / DAY_MS) + 1) * DAY_MS);
}

/** UTC day key of the daily budget. */
export function budgetDay(now: Date): string {
  return now.toISOString().slice(0, 10);
}

export function cooldownHours(t: HealthThresholds, blockedCount: number): number {
  return Math.min(t.maxCooldownHours, t.blockedCooldownHours * 2 ** Math.max(0, blockedCount - 1));
}

// ---------------------------------------------------------------------------
// State machine
// ---------------------------------------------------------------------------

export interface SourceHealthSnapshot {
  state: SourceHealthState;
  /** Challenges since the source was last HEALTHY. */
  blockedCount: number;
  /** Successful syncs since entering RECOVERING. */
  recoverySuccesses: number;
  /** Ordinary failures in a row. */
  consecutiveFailures: number;
  cooldownUntil: Date | null;
}

export const INITIAL_HEALTH: SourceHealthSnapshot = { state: "healthy", blockedCount: 0, recoverySuccesses: 0, consecutiveFailures: 0, cooldownUntil: null };

export interface HealthTransition extends SourceHealthSnapshot {
  /** When the worker may sync next; null = not automatically. */
  nextSyncAt: Date | null;
  /** One sentence for the dashboard. */
  reason: string;
}

/** Applies one run's outcome. Pure; every rule is unit-tested. */
export function nextSourceHealth(input: {
  current: SourceHealthSnapshot;
  outcome: HealthOutcome;
  now: Date;
  policy: SourceTrafficPolicy;
  sourceId: string;
  retryAfterMs?: number;
  /** Detail for the reason (e.g. the error message). */
  detail?: string | null;
}): HealthTransition {
  const { current, outcome, now, policy, sourceId } = input;
  const t = policy.health;
  const at = (ms: number) => new Date(now.getTime() + ms);
  const slot = (state: SourceHealthState) => nextScheduledSlot(policy, sourceId, state, now);
  const keep = { blockedCount: current.blockedCount, recoverySuccesses: current.recoverySuccesses, consecutiveFailures: current.consecutiveFailures, cooldownUntil: null as Date | null };
  const detail = input.detail ? ` ${input.detail}` : "";
  // A run of a BLOCKED source happens only after its cooldown: it is the recovery probe.
  const inRecovery = current.state === "blocked" || current.state === "recovering" || current.state === "manual_only";

  switch (outcome) {
    case "success": {
      if (!inRecovery) return { state: "healthy", blockedCount: 0, recoverySuccesses: 0, consecutiveFailures: 0, cooldownUntil: null, nextSyncAt: slot("healthy"), reason: "Synced normally." };
      const successes = current.recoverySuccesses + 1;
      if (successes >= t.recoverAfterSuccesses) {
        return { state: "healthy", blockedCount: 0, recoverySuccesses: 0, consecutiveFailures: 0, cooldownUntil: null, nextSyncAt: slot("healthy"), reason: `Recovered after ${successes} successful syncs.` };
      }
      return { state: "recovering", blockedCount: current.blockedCount, recoverySuccesses: successes, consecutiveFailures: 0, cooldownUntil: null, nextSyncAt: slot("recovering"), reason: `Access works again (${successes}/${t.recoverAfterSuccesses} successful syncs before normal syncing).` };
    }
    case "empty": {
      // Access worked, but an empty answer is not counted as recovery.
      const state: SourceHealthState = inRecovery ? "recovering" : current.state;
      return { state, ...keep, consecutiveFailures: 0, nextSyncAt: slot(state), reason: "The source answered with no postings." };
    }
    case "challenge": {
      const blockedCount = current.blockedCount + 1;
      if (blockedCount >= t.manualOnlyAfterBlocks) {
        return { state: "manual_only", blockedCount, recoverySuccesses: 0, consecutiveFailures: current.consecutiveFailures, cooldownUntil: null, nextSyncAt: null, reason: `Bot-protection challenge ${blockedCount} times in a row: automatic syncing stopped. Use LinkedIn alerts or pasted job links, or resume it from the Boards page.${detail}` };
      }
      const hours = cooldownHours(t, blockedCount);
      // Probes of different sources are spread over an hour after the cooldown.
      const cooldownUntil = at(hours * 3_600_000 + Math.floor(phaseFraction(sourceId) * 3_600_000));
      return { state: "blocked", blockedCount, recoverySuccesses: 0, consecutiveFailures: current.consecutiveFailures, cooldownUntil, nextSyncAt: cooldownUntil, reason: `Bot-protection challenge: paused for ${hours} h, then one limited probe.${detail}` };
    }
    case "access_denied":
    case "config":
      return { state: "manual_only", ...keep, recoverySuccesses: 0, nextSyncAt: null, reason: `${outcome === "config" ? "The source was not found" : "The source refused access"}: automatic syncing stopped until you resume it.${detail}` };
    case "rate_limited":
    case "transient":
    case "parse": {
      const failures = current.consecutiveFailures + 1;
      const floor = input.retryAfterMs ?? 0;
      const label = outcome === "rate_limited" ? "Rate-limited" : outcome === "parse" ? "Unreadable response" : "Network or server error";
      if (current.state === "manual_only") return { state: "manual_only", ...keep, consecutiveFailures: failures, nextSyncAt: null, reason: `${label}.${detail}` };
      if (inRecovery) {
        return { state: "recovering", ...keep, consecutiveFailures: failures, nextSyncAt: at(Math.max(floor, periodFor(policy, "recovering"))), reason: `${label} while recovering; next limited probe in a day.${detail}` };
      }
      const state: SourceHealthState = current.state === "degraded" || failures >= t.degradeAfterFailures ? "degraded" : "healthy";
      const backoff = Math.min(periodFor(policy, state), t.retryBaseMinutes * 60_000 * 2 ** (failures - 1));
      return { state, ...keep, consecutiveFailures: failures, nextSyncAt: at(Math.max(floor, backoff)), reason: `${label} (${failures} in a row).${detail}` };
    }
    case "budget":
      return { ...current, cooldownUntil: current.cooldownUntil, nextSyncAt: new Date(budgetResetAt(now).getTime() + Math.floor(phaseFraction(sourceId) * 3 * 3_600_000)), reason: "Daily request budget used up; resumes after it resets." };
    case "neutral":
      return { ...current, nextSyncAt: current.state === "manual_only" ? null : at(t.retryBaseMinutes * 60_000), reason: "Interrupted; retried later." };
  }
}

/** Limits for a run in `state` (a BLOCKED source past its cooldown runs as a recovery probe). */
export function limitsFor(policy: SourceTrafficPolicy, state: SourceHealthState): Partial<ExtractionLimits> {
  return state === "healthy" || state === "degraded" ? policy.limits : policy.recoveringLimits;
}

/**
 * Whether a run may start now. Scheduled runs respect every state; a manual
 * Sync now is refused only during a cooldown (a challenged source is not
 * probed again early). MANUAL_ONLY sources can be synced by hand.
 */
export function mayStart(health: SourceHealthSnapshot, trigger: "manual" | "scheduled", now: Date): { ok: true } | { ok: false; nextSyncAt: Date | null; message: string } {
  if (health.state === "blocked" && health.cooldownUntil && health.cooldownUntil > now) {
    return { ok: false, nextSyncAt: health.cooldownUntil, message: `This source showed a bot-protection challenge; syncing is paused until ${health.cooldownUntil.toISOString()} so it can clear. Use LinkedIn alerts or paste job links meanwhile.` };
  }
  if (health.state === "manual_only" && trigger === "scheduled") {
    return { ok: false, nextSyncAt: null, message: "Automatic syncing is stopped for this source (manual only)." };
  }
  return { ok: true };
}
