/**
 * Synchronization of ONE employer board — triggered manually (Sync now) or by
 * the background worker (lib/ats/worker.ts). Both paths run this function, so
 * they share one pipeline and one per-board lock.
 *
 * 1. Claim the board: insert a `running` board_sync_runs row. A partial unique
 *    index allows one running sync per board, so concurrent syncs are refused.
 *    Runs left `running` longer than STALE_RUN_MS (e.g. a crashed process) are
 *    closed as failed first, so a retry is always possible.
 * 2. Fetch every published posting with the provider adapter (outside any
 *    transaction; cancellable; bounded by timeouts).
 * 3. Ingest each posting in its own transaction (idempotent):
 *    - identity = (provider, board token, posting id) on source_observations,
 *      the same identity manual URL submissions record — so a job you saved
 *      by hand is matched, not duplicated;
 *    - otherwise an existing job with the same canonical URL or the same
 *      company + title + location gets another sighting;
 *    - otherwise a new canonical job is created (origin "automatic").
 *    Unchanged postings only refresh last-seen. Changed postings update
 *    provider-derived fields of AUTOMATIC jobs; manually added jobs, notes,
 *    discovery status and applications are never overwritten. Every
 *    description version is kept as an immutable snapshot.
 * 4. Reconcile absences — ONLY when the adapter vouches the catalogue is
 *    complete and every posting was ingested: each active posting not listed
 *    gets `missing_count + 1`; at MISSING_RUNS_TO_INACTIVATE consecutive
 *    absences it becomes inactive (`closed_at`), and an automatic job whose
 *    every sighting is inactive is marked expired (with a history event).
 *    Failed, partial or truncated runs never inactivate or expire anything.
 *    A posting listed again is reactivated (counter reset, job reopened).
 * 5. New and materially changed jobs are evaluated against all enabled profiles.
 * 6. The run and the board record counts, duration, errors and the next
 *    automatic sync time (lib/ats/schedule.ts); a worker's lease is released.
 */
import { assessDescription } from "../jobs/description";
import { randomUUID } from "node:crypto";
import type { Prisma, PrismaClient } from "../generated/prisma/client";
import { buildDedupeKey } from "../jobs/dedupe";
import { JOB_INTAKE_LOCK_KEY, sha256 } from "../jobs/service";
import { normalizeJobUrl } from "../jobs/url";
import { reevaluateJobsInTx } from "../matching/persist";
import { REVALIDATION_EXPIRED_PREFIX } from "../careers/revalidate";
import { fail, prismaErrorCode, type MutationResult } from "../mutations/result";
import type { AtsProvider } from "../types";
import { AtsError, type HttpTransport } from "./http";
import { normalizePosting, type ImportedJob } from "./normalize";
import { ATS_ADAPTERS } from "./registry";
import { nextSyncAfter, type RunOutcome, type WorkerConfig } from "./schedule";
import { classifyHealthOutcome, limitsFor, mayStart, nextSourceHealth, phaseFraction, type SourceTrafficPolicy } from "./source-policy";
import { acquireSlot, governTransport, loadHealth, releaseSlot, saveHealth, type GovernedTransport, type StoredHealth } from "./source-governor";
import type { AtsAdapter, ExtractionLimits, ProviderPosting } from "./types";
import type { SiteFetcher } from "../discovery/net";
import { isManifestCandidate, isManualManifestBoard, manifestNextAllowedAt, manifestPollFloor, manifestRequestLimit, supportsManifestSync } from "../discovery/manifest-policy";
import { manifestTransport } from "./manifest-transport";
import { normalizeManifestPosting } from "./manifest-postings";

type Tx = Prisma.TransactionClient;

export const STALE_RUN_MS = 15 * 60_000;

/** A posting listed by a sync is active: job-level revalidation state is reset (Milestone 3E). */
const LISTED_FRESHNESS = { freshness: "active", closedBy: null, closureSignals: 0, firstClosureSignalAt: null, ambiguousChecks: 0 } as const;
/** Consecutive complete snapshots a posting must be absent from before it is inactivated. */
export const MISSING_RUNS_TO_INACTIVATE = 2;
export const SYNC_TIMEOUT_MS = 120_000;
const MAX_DETAIL_ENTRIES = 200;

export const SOURCE_ID_BY_PROVIDER: Record<AtsProvider, string> = {
  greenhouse: "src-greenhouse",
  lever: "src-lever",
  ashby: "src-ashby",
  smartrecruiters: "src-smartrecruiters",
  workday: "src-workday",
  company_site: "src-company-site",
  bamboohr: "src-bamboohr",
  taleo: "src-taleo",
  successfactors: "src-successfactors",
  avature: "src-avature",
  icims: "src-icims",
};

/** Workday and generic sites are paced and page-by-page, so they get longer. */
export function syncTimeoutFor(provider: AtsProvider): number {
  return provider === "greenhouse" || provider === "lever" || provider === "ashby" || provider === "smartrecruiters" ? SYNC_TIMEOUT_MS : 5 * 60_000;
}

export type SyncTriggerKind = "manual" | "scheduled";

export interface SyncSummary {
  runId: string;
  trigger: SyncTriggerKind;
  /** succeeded: complete snapshot; partial: imported but incomplete (nothing expired). */
  status: "succeeded" | "partial" | "failed" | "skipped";
  /** Whether the provider catalogue was provably complete. */
  complete: boolean;
  fetched: number;
  created: number;
  updated: number;
  unchanged: number;
  reactivated: number;
  /** Active postings absent from this complete snapshot. */
  missing: number;
  /** Newly inactivated postings (absent from two consecutive complete snapshots). */
  closed: number;
  /** Passed the Canadian location and employment-type filters (= fetched − filtered). */
  eligible: number;
  filteredLocation: number;
  filteredEmploymentType: number;
  /** Eligible postings recorded as another sighting of a job already known from another source. */
  duplicate: number;
  /** Provider items dropped as unreadable; not part of `fetched`. */
  invalid: number;
  /** Eligible postings that could not be saved. */
  ingestErrors: number;
  /** Secondary: eligible postings with a missing or incomplete description. */
  enrichmentIncomplete: number;
  skipped: number;
  errorCount: number;
  durationMs: number;
  errorMessage: string | null;
}

export interface SyncOptions {
  transport: HttpTransport;
  signal?: AbortSignal;
  now?: () => Date;
  /** Test hook: replace the provider adapter. */
  adapter?: AtsAdapter;
  /** Defaults to "manual". */
  trigger?: SyncTriggerKind;
  /** Set by the worker: the lease it holds on this board, released when the run ends. */
  leaseOwner?: string;
  /** Retry/backoff settings for scheduling the next automatic run. */
  schedule?: Pick<WorkerConfig, "maxRetries" | "retryBaseMs">;
  random?: () => number;
  /** SSRF-safe site fetcher for generic sources (defaults to transport.site()). */
  site?: SiteFetcher;
  /** Per-provider extraction limits (Workday / generic). */
  limits?: Partial<Record<AtsProvider, Partial<ExtractionLimits>>>;
  /** Source traffic policies of governed providers (lib/ats/source-policy.ts; PROREZ_SOURCE_GOVERNOR). */
  trafficPolicies?: Partial<Record<AtsProvider, SourceTrafficPolicy>>;
  /** Test hook: the governor's wait between requests (simulated time). */
  governorSleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
}

type Outcome = "created" | "updated" | "unchanged" | "reactivated" | "duplicate";
/** "warning": imported, but needs attention (e.g. missing or incomplete description). */
type Detail = { postingId: string; kind: "skipped" | "error" | "warning"; message: string };

export async function syncBoard(prisma: PrismaClient, boardId: string, options: SyncOptions): Promise<MutationResult<SyncSummary>> {
  const now = options.now ?? (() => new Date());
  const board = await prisma.employerBoard.findUnique({ where: { id: boardId } });
  if (!board) return fail("not_found", "This board no longer exists.");
  if (!board.enabled) return fail("invalid_transition", "This board is disabled. Enable it before syncing.");
  const trigger = options.trigger ?? "manual";
  const manifest = isManifestCandidate(board.sourceConfig);
  const manualManifest = isManualManifestBoard(board.sourceConfig);
  const pollFloor = manifestPollFloor(board.sourceConfig);
  const requestLimit = manifestRequestLimit(board.sourceConfig);
  const provider = board.provider as AtsProvider;
  const publicManifestApi = (manifest || manualManifest) && supportsManifestSync(provider);
  const adapter = options.adapter ?? ATS_ADAPTERS[provider];
  if (!adapter) return fail("validation", "This provider is not supported for syncing.");
  if (manifest && (!pollFloor || !requestLimit || !supportsManifestSync(provider))) {
    return fail("validation", "This career manifest board needs a valid access review.");
  }

  // --- 0. Source traffic policy (governed providers only): health gate, then the provider's one sync slot.
  const policy = manifest || manualManifest ? undefined : options.trafficPolicies?.[provider];
  let governed: { policy: SourceTrafficPolicy; owner: string; health: StoredHealth; transport: GovernedTransport } | null = null;
  if (policy) {
    const at = now();
    const health = await loadHealth(prisma, board, policy, at);
    const gate = mayStart(health, trigger, at);
    if (!gate.ok) {
      if (!health.exists) {
        await saveHealth(prisma, { boardId, provider, previous: null, next: { ...health, reason: "Already failing on a bot-protection challenge when the traffic policy started: paused for a cooldown." }, outcome: "challenge", lastRequests: null, now: at });
      }
      if (trigger === "manual") return fail("invalid_transition", gate.message);
      return { ok: true, value: await recordSkipped(prisma, board, at, options, undefined, { nextSyncAt: board.enabled ? gate.nextSyncAt : null, code: health.state === "blocked" ? "cooldown" : "manual_only", message: gate.message }) };
    }
    const owner = `${options.leaseOwner ?? "manual"}:${randomUUID().slice(0, 8)}`;
    const slot = await acquireSlot(prisma, { policy, owner, now: at, needed: health.lastRequests ?? policy.minRequestsToStart });
    if (!slot.ok) {
      const message = slot.reason === "busy"
        ? `Another ${provider} sync is running; ${provider} sources sync one at a time.`
        : `The daily ${provider} request budget is used up (${slot.used}/${policy.dailyRequestBudget}); it resets at ${slot.retryAt.toISOString()}.`;
      if (trigger === "manual") return fail(slot.reason === "busy" ? "sync_in_progress" : "invalid_transition", message);
      const spread = Math.floor(phaseFraction(boardId) * (slot.reason === "busy" ? 2 * 60_000 : 3 * 3_600_000));
      return { ok: true, value: await recordSkipped(prisma, board, at, options, undefined, { nextSyncAt: new Date(slot.retryAt.getTime() + spread), code: slot.reason === "busy" ? "provider_busy" : "budget_exhausted", message }) };
    }
    governed = {
      policy,
      owner,
      health,
      transport: governTransport(options.transport, { policy, allowance: slot.allowance, lastRequestAt: slot.lastRequestAt, clock: () => now().getTime(), sleep: options.governorSleep }),
    };
  }
  const releaseUnused = async () => {
    if (governed) await releaseSlot(prisma, { provider, owner: governed.owner, now: now(), used: governed.transport.used, lastRequestAt: governed.transport.lastRequestAt });
  };

  // --- 1. Claim the board
  const startedAt = now();
  await prisma.boardSyncRun.updateMany({
    where: { boardId, status: "running", startedAt: { lt: new Date(startedAt.getTime() - STALE_RUN_MS) } },
    data: { status: "failed", finishedAt: startedAt, durationMs: STALE_RUN_MS, errorCode: "stale", errorMessage: "Run did not finish (process stopped)." },
  });
  let runId: string;
  try {
    const createRun = (db: PrismaClient | Tx) => db.boardSyncRun.create({ data: { id: randomUUID(), boardId, startedAt, trigger }, select: { id: true } });
    if (manifest) {
      const claimed = await prisma.$transaction(async (tx) => {
        await tx.$queryRaw`SELECT "id" FROM "employer_boards" WHERE "id" = ${boardId}::uuid FOR UPDATE`;
        const current = await tx.employerBoard.findUnique({ where: { id: boardId } });
        if (!current?.enabled) return null;
        const floor = manifestNextAllowedAt(current.sourceConfig, current.lastCheckedAt);
        if (!floor) return null;
        const due = floor;
        if (due > startedAt) return { state: "early" as const, due };
        const running = await tx.boardSyncRun.findFirst({ where: { boardId, status: "running" }, select: { id: true } });
        if (running) return { state: "running" as const };
        return { state: "claimed" as const, id: (await createRun(tx)).id };
      });
      if (!claimed) return fail("invalid_transition", "This career manifest board is disabled or needs a valid access review.");
      if (claimed.state === "early") {
        if (trigger === "scheduled") return { ok: true, value: await recordSkipped(prisma, board, startedAt, options, claimed.due) };
        return fail("invalid_transition", `The reviewed polling limit allows the next sync at ${claimed.due.toISOString()}.`);
      }
      if (claimed.state === "running") {
        if (trigger === "manual") return fail("sync_in_progress", "This board is already syncing. Wait for it to finish.");
        return { ok: true, value: await recordSkipped(prisma, board, startedAt, options) };
      }
      runId = claimed.id;
    } else {
      runId = (await createRun(prisma)).id;
    }
  } catch (error) {
    await releaseUnused();
    if (prismaErrorCode(error) !== "P2002") throw error;
    if (trigger === "manual") return fail("sync_in_progress", "This board is already syncing. Wait for it to finish.");
    // Scheduled run collided with a running (usually manual) sync: record it as skipped and look again soon.
    return { ok: true, value: await recordSkipped(prisma, board, startedAt, options) };
  }

  /**
   * Accounting (docs/ats-sync.md). Primary dispositions — each fetched posting
   * lands in exactly one, so they always sum to `fetched`:
   *   created + updated + unchanged + reactivated + duplicate
   *   + filteredLocation + filteredEmploymentType + ingestErrors
   * `skipped` = filteredLocation + filteredEmploymentType (kept for older runs).
   * Secondary diagnostics (overlap the above): missing, closed (inactivated),
   * enrichmentIncomplete. `invalid` items were never fetched as postings.
   */
  const counts = {
    fetched: 0, created: 0, updated: 0, unchanged: 0, reactivated: 0, duplicate: 0,
    filteredLocation: 0, filteredEmploymentType: 0, ingestErrors: 0,
    eligible: 0, skipped: 0, invalid: 0, enrichmentIncomplete: 0,
    missing: 0, closed: 0, errorCount: 0,
  };
  let complete = false;
  const details: Detail[] = [];
  const toEvaluate = new Set<string>();
  const extraction: { strategy: string | null; pages: number } = { strategy: null, pages: 0 };

  const finish = async (
    status: "succeeded" | "partial" | "failed",
    error: { code: string; message: string; retryAfterMs?: number; httpStatus?: number } | null,
  ): Promise<SyncSummary> => {
    const finishedAt = now();
    const durationMs = Math.max(0, finishedAt.getTime() - startedAt.getTime());
    const failures = status === "failed" ? board.consecutiveFailures + 1 : 0;
    const outcome: RunOutcome = status === "failed" ? { status, errorCode: error?.code ?? "unexpected", retryAfterMs: error?.retryAfterMs } : { status };
    // Governed: the health state machine decides the next sync, and every request sent is recorded.
    const healthKind = governed ? classifyHealthOutcome({ status, errorCode: error?.code, httpStatus: error?.httpStatus, fetched: counts.fetched }) : null;
    const transition = governed && healthKind
      ? nextSourceHealth({ current: governed.health, outcome: healthKind, now: finishedAt, policy: governed.policy, sourceId: boardId, retryAfterMs: error?.retryAfterMs, detail: status === "failed" ? error?.message : null })
      : null;
    if (governed) extraction.pages = governed.transport.used;
    const scheduled = transition ? (board.enabled && !board.isDemo ? transition.nextSyncAt : null) : nextSyncAfter({
      outcome,
      now: finishedAt,
      intervalMinutes: board.pollIntervalMinutes,
      consecutiveFailures: failures,
      enabled: board.enabled,
      isDemo: board.isDemo,
      config: options.schedule,
      random: options.random,
    });
    const floorAt = pollFloor ? new Date(finishedAt.getTime() + pollFloor * 60_000) : null;
    const nextSyncAt = scheduled && floorAt && scheduled < floorAt ? floorAt : scheduled;
    await prisma.$transaction([
      prisma.boardSyncRun.update({
        where: { id: runId },
        data: {
          status,
          finishedAt,
          durationMs,
          ...counts,
          complete,
          extractionStrategy: extraction.strategy,
          pagesFetched: extraction.pages,
          // Description enrichment is tracked separately from listing completeness.
          descriptionComplete: status === "failed" ? null : counts.enrichmentIncomplete === 0,
          errorCode: error?.code ?? null,
          errorMessage: error?.message ?? null,
          details: details.slice(0, MAX_DETAIL_ENTRIES),
        },
      }),
      ...releaseLease(prisma, boardId, options.leaseOwner),
      ...(governed && transition && healthKind ? [
        releaseSlot(prisma, { provider, owner: governed.owner, now: finishedAt, used: governed.transport.used, lastRequestAt: governed.transport.lastRequestAt }),
        saveHealth(prisma, { boardId, provider, previous: governed.health.exists ? governed.health.state : null, next: transition, outcome: healthKind, lastRequests: healthKind === "success" || healthKind === "empty" ? governed.transport.used : null, now: finishedAt }),
      ] : []),
      prisma.employerBoard.update({
        where: { id: boardId },
        data:
          status === "failed"
            ? {
                lastCheckedAt: finishedAt,
                consecutiveFailures: { increment: 1 },
                lastErrorAt: finishedAt,
                lastErrorCode: error?.code ?? "unexpected",
                lastErrorMessage: error?.message ?? "Sync failed.",
                nextSyncAt,
                ...(manifest && nextSyncAt && error?.retryAfterMs && board.sourceConfig &&
                    typeof board.sourceConfig === "object" && !Array.isArray(board.sourceConfig) ? {
                  sourceConfig: { ...board.sourceConfig, retryNotBefore: nextSyncAt.toISOString() },
                } : {}),
              }
            : {
                lastCheckedAt: finishedAt,
                lastSuccessAt: finishedAt,
                consecutiveFailures: 0,
                // A partial run is not a failure, but its reason stays visible.
                lastErrorAt: status === "partial" ? finishedAt : null,
                lastErrorCode: status === "partial" ? "incomplete" : null,
                lastErrorMessage: status === "partial" ? (error?.message ?? null) : null,
                nextSyncAt,
                ...(extraction.strategy ? { extractionStrategy: extraction.strategy } : {}),
                ...(status === "succeeded" ? { lastCompleteSnapshotAt: finishedAt } : {}),
              },
      }),
    ]);
    return { runId, trigger, status, complete, ...counts, durationMs, errorMessage: error?.message ?? null };
  };

  try {
    // --- 2. Fetch
    const limit = syncTimeoutFor(provider);
    const signal = options.signal ? AbortSignal.any([options.signal, AbortSignal.timeout(limit)]) : AbortSignal.timeout(limit);
    const boardObs = await boardObservationIndex(prisma, provider, board.boardToken);
    const result = await adapter.fetchPostings(board.boardToken, {
      transport: governed ? governed.transport : publicManifestApi ? manifestTransport(options.transport, manifest ? requestLimit : 170) : options.transport,
      signal,
      region: board.region === "eu" ? "eu" : null,
      includeCompensation: publicManifestApi,
      enrichedPostingIds: boardObs.enriched,
      site: manualManifest && !publicManifestApi
        ? options.transport.site?.({ minIntervalMs: 1000, strictRobots: true }) ?? options.site
        : options.site,
      limits: governed ? { ...options.limits?.[provider], ...limitsFor(governed.policy, governed.health.state) } : options.limits?.[provider],
    });
    extraction.strategy = result.strategy ?? (provider === "workday" ? "workday_cxs" : provider === "company_site" ? null : "ats_api");
    extraction.pages = result.requests;
    for (const d of result.diagnostics ?? []) details.push({ postingId: "", kind: "warning", message: d.slice(0, 300) });
    counts.fetched = result.postings.length;
    counts.invalid = result.invalidItems ?? 0;
    complete = result.complete;
    if (result.enrichmentDeferred) {
      details.push({
        postingId: "",
        kind: "warning",
        message: `Descriptions for ${result.enrichmentDeferred} posting${result.enrichmentDeferred === 1 ? "" : "s"} were deferred by the per-sync request limit; stored descriptions are kept and they are enriched in later syncs.`,
      });
    }
    for (const w of result.warnings) {
      counts.errorCount++;
      details.push({ postingId: "", kind: "error", message: w });
    }

    // --- 3. Ingest
    const seen = new Set<string>();
    const batchedUnchanged: { obsId: string; posting: ProviderPosting; job: ImportedJob; descComplete: boolean }[] = [];
    for (const posting of result.postings) {
      if (signal.aborted) throw new AtsError("cancelled", "The sync was cancelled.");
      seen.add(posting.postingId);
      const normalized = manifest || manualManifest
        ? normalizeManifestPosting(posting, board.employerName)
        : normalizePosting(posting, board.employerName);
      try {
        if (!normalized.ok) {
          counts.skipped++;
          if (normalized.category === "location") counts.filteredLocation++;
          else counts.filteredEmploymentType++;
          details.push({ postingId: posting.postingId, kind: "skipped", message: normalized.reason });
          // Only touch observations that actually exist for this board (eliminates ~99.99% no-op UPDATEs; M20.1A).
          if (boardObs.known.has(posting.postingId.toLowerCase())) {
            await touchIfKnown(prisma, provider, board.boardToken, posting.postingId, now());
          }
          continue;
        }
        // M20.1F batched fast path: an already-active sighting on this board with matching contentHash
        // only needs lastSeenAt/counters refreshed; accumulate and flush in one batched UPDATE.
        const cached = posting.descriptionFetched !== false ? boardObs.active.get(posting.postingId.toLowerCase()) : undefined;
        if (cached && cached.boardId === boardId && cached.contentHash === normalized.job.contentHash) {
          batchedUnchanged.push({ obsId: cached.id, posting, job: normalized.job, descComplete: cached.descComplete });
          continue;
        }
        const outcome = await ingestPosting(prisma, { boardId, provider, boardToken: board.boardToken, posting, job: normalized.job, now: now() });
        counts[outcome.outcome]++;
        counts.eligible++;
        // Imported, but not silently treated as complete: later tailoring depends on the full text.
        const description = assessDescription(outcome.description);
        if (description.status !== "complete") counts.enrichmentIncomplete++;
        if (description.status !== "complete" && outcome.outcome !== "unchanged") {
          details.push({ postingId: posting.postingId, kind: "warning", message: `${normalized.job.title}: ${description.message}` });
        }
        if (outcome.evaluate) toEvaluate.add(outcome.jobId);
      } catch (error) {
        counts.errorCount++;
        counts.ingestErrors++;
        details.push({ postingId: posting.postingId, kind: "error", message: error instanceof Error ? error.message.slice(0, 300) : "Unknown error" });
      }
    }
    if (batchedUnchanged.length > 0) {
      const uniqueIds = [...new Set(batchedUnchanged.map((u) => u.obsId))];
      const touched = await prisma.sourceObservation.updateMany({
        where: { id: { in: uniqueIds }, closedAt: null, freshness: "active", boardId },
        data: { lastSeenAt: now(), missingCount: 0, ambiguousChecks: 0 },
      });
      if (touched.count === uniqueIds.length) {
        for (const u of batchedUnchanged) {
          counts.unchanged++;
          counts.eligible++;
          if (!u.descComplete) counts.enrichmentIncomplete++;
        }
      } else {
        // Concurrent state change on one of the batched rows: fall back to per-posting ingest for exact consistency.
        for (const u of batchedUnchanged) {
          try {
            const outcome = await ingestPosting(prisma, { boardId, provider, boardToken: board.boardToken, posting: u.posting, job: u.job, now: now() });
            counts[outcome.outcome]++;
            counts.eligible++;
            const description = assessDescription(outcome.description);
            if (description.status !== "complete") counts.enrichmentIncomplete++;
            if (description.status !== "complete" && outcome.outcome !== "unchanged") {
              details.push({ postingId: u.posting.postingId, kind: "warning", message: `${u.job.title}: ${description.message}` });
            }
            if (outcome.evaluate) toEvaluate.add(outcome.jobId);
          } catch (error) {
            counts.errorCount++;
            counts.ingestErrors++;
            details.push({ postingId: u.posting.postingId, kind: "error", message: error instanceof Error ? error.message.slice(0, 300) : "Unknown error" });
          }
        }
      }
    }

    // --- 4. Reconcile absences — only for a complete snapshot that was fully ingested.
    const reliable = complete && counts.ingestErrors === 0;
    if (reliable) {
      const missing = await reconcileMissing(prisma, { provider, boardToken: board.boardToken, seen, now: now() });
      counts.missing = missing.missing;
      counts.closed = missing.inactivated;
      missing.expiredJobIds.forEach((id) => toEvaluate.add(id));
    }

    // --- 5. Evaluate new and changed jobs
    if (toEvaluate.size > 0) {
      await prisma.$transaction((tx) => reevaluateJobsInTx(tx, { jobIds: [...toEvaluate] }), { timeout: 60_000 });
    }
    if (reliable) return { ok: true, value: await finish("succeeded", null) };
    const why = !complete
      ? (result.incompleteReason ?? "The provider catalogue could not be confirmed complete.")
      : `${counts.ingestErrors} posting${counts.ingestErrors === 1 ? "" : "s"} could not be saved.`;
    return { ok: true, value: await finish("partial", { code: "incomplete", message: `${why} No postings were marked missing or inactive.` }) };
  } catch (error) {
    const code = error instanceof AtsError ? error.code : "unexpected";
    const message = error instanceof AtsError ? error.message : "The sync failed unexpectedly. Already-imported postings are kept; it is safe to retry.";
    if (!(error instanceof AtsError)) console.error("[ats] sync failed", error);
    counts.errorCount++;
    // Jobs ingested before the failure still deserve evaluation.
    if (toEvaluate.size > 0) {
      await prisma.$transaction((tx) => reevaluateJobsInTx(tx, { jobIds: [...toEvaluate] }), { timeout: 60_000 }).catch(() => undefined);
    }
    return { ok: true, value: await finish("failed", { code, message, retryAfterMs: error instanceof AtsError ? error.retryAfterMs : undefined, httpStatus: error instanceof AtsError ? error.status : undefined }) };
  }
}

/** Releases the caller's worker lease — never another worker's. */
function releaseLease(prisma: PrismaClient, boardId: string, owner: string | undefined) {
  return owner
    ? [prisma.employerBoard.updateMany({ where: { id: boardId, syncLeaseOwner: owner }, data: { syncLeaseOwner: null, syncLeaseExpiresAt: null } })]
    : [];
}

/** A scheduled run that found the board already syncing: recorded, not run. */
async function recordSkipped(
  prisma: PrismaClient,
  board: { id: string; pollIntervalMinutes: number; consecutiveFailures: number; enabled: boolean; isDemo: boolean },
  at: Date,
  options: SyncOptions,
  due?: Date,
  /** Source traffic policy skip: its own next time (null = not automatically), code and message. */
  policySkip?: { nextSyncAt: Date | null; code: string; message: string },
): Promise<SyncSummary> {
  const message = policySkip?.message ?? (due ? "Skipped: the reviewed polling interval has not elapsed." : "Skipped: another sync of this board was already running.");
  const nextSyncAt = policySkip ? policySkip.nextSyncAt : due ?? nextSyncAfter({
    outcome: { status: "skipped" },
    now: at,
    intervalMinutes: board.pollIntervalMinutes,
    consecutiveFailures: board.consecutiveFailures,
    enabled: board.enabled,
    isDemo: board.isDemo,
    config: options.schedule,
    random: options.random,
  });
  const [run] = await prisma.$transaction([
    prisma.boardSyncRun.create({
      data: { boardId: board.id, trigger: "scheduled", status: "skipped", startedAt: at, finishedAt: at, durationMs: 0, errorCode: policySkip?.code ?? (due ? "polling_limit" : "sync_in_progress"), errorMessage: message },
      select: { id: true },
    }),
    prisma.employerBoard.update({ where: { id: board.id }, data: { nextSyncAt } }),
    ...releaseLease(prisma, board.id, options.leaseOwner),
  ]);
  return {
    runId: run.id, trigger: "scheduled", status: "skipped", complete: false,
    fetched: 0, created: 0, updated: 0, unchanged: 0, reactivated: 0, duplicate: 0,
    filteredLocation: 0, filteredEmploymentType: 0, ingestErrors: 0, eligible: 0, skipped: 0, invalid: 0, enrichmentIncomplete: 0,
    missing: 0, closed: 0, errorCount: 0,
    durationMs: 0, errorMessage: message,
  };
}

interface ActiveBoardObs {
  id: string;
  boardId: string | null;
  contentHash: string | null;
  descComplete: boolean;
}

/** Known, enriched, and active unchanged-eligible posting ids of this board in one lightweight query (M20.1A/F). */
async function boardObservationIndex(
  prisma: PrismaClient,
  provider: AtsProvider,
  boardToken: string,
): Promise<{ known: Set<string>; enriched: Set<string>; active: Map<string, ActiveBoardObs> }> {
  const rows = await prisma.$queryRaw<{
    id: string;
    ats_posting_id: string;
    board_id: string | null;
    content_hash: string | null;
    closed_at: Date | null;
    freshness: string;
    has_desc: boolean;
    desc_complete: boolean;
  }[]>`
    SELECT o."id"::text AS "id",
           o."ats_posting_id",
           o."board_id"::text AS "board_id",
           o."content_hash",
           o."closed_at",
           o."freshness"::text AS "freshness",
           (j."description" IS NOT NULL) AS "has_desc",
           (LENGTH(BTRIM(COALESCE(j."description", ''))) >= 300) AS "desc_complete"
    FROM "source_observations" o
    JOIN "job_postings" j ON j."id" = o."job_id"
    WHERE o."ats_provider" = ${provider}::"source_provider"
      AND o."ats_board_token" = ${boardToken}
      AND o."ats_posting_id" IS NOT NULL
  `;
  const known = new Set<string>();
  const enriched = new Set<string>();
  const active = new Map<string, ActiveBoardObs>();
  for (const r of rows) {
    const id = r.ats_posting_id.toLowerCase();
    known.add(id);
    if (r.has_desc) enriched.add(r.ats_posting_id);
    if (r.closed_at === null && r.freshness === "active") {
      active.set(id, { id: r.id, boardId: r.board_id, contentHash: r.content_hash, descComplete: r.desc_complete });
    }
  }
  return { known, enriched, active };
}

const identity = (provider: AtsProvider, boardToken: string, postingId: string) => ({
  atsProvider: provider,
  atsBoardToken: boardToken,
  atsPostingId: postingId.toLowerCase(),
});

async function touchIfKnown(prisma: PrismaClient, provider: AtsProvider, boardToken: string, postingId: string, at: Date) {
  await prisma.sourceObservation.updateMany({ where: identity(provider, boardToken, postingId), data: { lastSeenAt: at, closedAt: null, missingCount: 0, ...LISTED_FRESHNESS } });
}

interface IngestInput {
  boardId: string;
  provider: AtsProvider;
  boardToken: string;
  posting: ProviderPosting;
  job: ImportedJob;
  now: Date;
}

export async function ingestPosting(
  prisma: PrismaClient,
  input: IngestInput,
): Promise<{ outcome: Outcome; jobId: string; evaluate: boolean; description: string | null }> {
  const { provider, boardToken, posting, now } = input;
  let job = input.job;
  const id = identity(provider, boardToken, posting.postingId);
  const canonicalUrl = job.url ? safeCanonical(job.url) : null;
  const observationFields = {
    boardId: input.boardId,
    sourceUrl: job.url,
    rawTitle: posting.title.slice(0, 300),
    payload: { provider, metadata: posting.metadata, employmentType: posting.employmentType, department: posting.department, normalization: job.notes } as Prisma.InputJsonObject,
    providerPublishedAt: posting.publishedAt ? new Date(posting.publishedAt) : null,
    publishedAtKind: posting.publishedAt ? posting.publishedAtKind : "none",
    contentHash: input.job.contentHash,
    // Listed now: active, absence counter reset, job-level doubts cleared (a listing is active evidence).
    closedAt: null,
    missingCount: 0,
    lastSeenAt: now,
    ...LISTED_FRESHNESS,
  };

  // Fast path (Milestone 3E performance): an active sighting whose content is
  // unchanged only needs "seen now". No job can be created or merged here, so
  // the global intake lock is not needed; a conditional UPDATE keeps it atomic
  // (if anything changed concurrently, the full path below runs instead).
  if (posting.descriptionFetched !== false) {
    const touched = await prisma.sourceObservation.updateMany({
      where: { ...id, contentHash: job.contentHash, closedAt: null, freshness: "active", boardId: input.boardId },
      data: { lastSeenAt: now, missingCount: 0, ambiguousChecks: 0 },
    });
    if (touched.count === 1) {
      const known = await prisma.sourceObservation.findUnique({ where: { atsProvider_atsBoardToken_atsPostingId: id }, select: { jobId: true, job: { select: { description: true } } } });
      if (known) return { outcome: "unchanged", jobId: known.jobId, evaluate: false, description: known.job.description };
    }
  }

  return prisma.$transaction(
    async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(${JOB_INTAKE_LOCK_KEY})`;
      const existing = await tx.sourceObservation.findUnique({
        where: { atsProvider_atsBoardToken_atsPostingId: id },
        include: { job: { select: { id: true, origin: true, description: true, dedupeKey: true, discoveryStatus: true } } },
      });

      // --- Known posting
      if (existing) {
        if (posting.descriptionFetched === false && existing.job.description) {
          // Description not loaded this run (request cap): normalise the posting
          // again WITH the stored description, so every derived field (term,
          // duration, summary) and the content hash match a fully enriched run —
          // nothing is blanked and nothing flips back and forth between runs.
          const renormalized = normalizePosting({ ...posting, descriptionText: existing.job.description, descriptionFetched: true }, job.company);
          if (renormalized.ok) {
            job = renormalized.job;
            observationFields.contentHash = job.contentHash;
          }
        }
        const changed = existing.contentHash !== job.contentHash;
        await tx.sourceObservation.update({
          where: { id: existing.id },
          data: {
            ...observationFields,
            sourceId: existing.sourceId === "src-manual" ? existing.sourceId : SOURCE_ID_BY_PROVIDER[provider],
            // Keep the first publication time we saw.
            providerPublishedAt: existing.providerPublishedAt ?? observationFields.providerPublishedAt,
            publishedAtKind: existing.providerPublishedAt ? existing.publishedAtKind : observationFields.publishedAtKind,
          },
        });
        const reopened = await reopenIfExpiredBySync(tx, existing.jobId, existing.job.discoveryStatus, provider, now);
        // Same identity as before; it was inactive and is listed again.
        const wasInactive = existing.closedAt !== null;
        const description = job.description ?? existing.job.description;
        if (!changed) return { outcome: wasInactive ? ("reactivated" as const) : ("unchanged" as const), jobId: existing.jobId, evaluate: reopened, description };
        if (existing.job.origin === "automatic") {
          await applyProviderDetails(tx, existing.jobId, existing.job, job, provider, now);
          return { outcome: wasInactive ? ("reactivated" as const) : ("updated" as const), jobId: existing.jobId, evaluate: true, description };
        }
        // Manually added: keep the user's details; record that the source changed.
        await tx.jobEvent.create({
          data: {
            jobId: existing.jobId,
            type: "sighting_added",
            toValue: provider,
            message: `The ${provider} posting changed. Your manually entered details were kept.`,
            occurredAt: now,
          },
        });
        return { outcome: wasInactive ? ("reactivated" as const) : ("updated" as const), jobId: existing.jobId, evaluate: reopened, description };
      }

      // --- Same job seen elsewhere (canonical URL or company + title + location)
      const dedupeKey = buildDedupeKey(job.company, job.title, job.locations[0] ?? null);
      const urlOwner = canonicalUrl
        ? await tx.sourceObservation.findUnique({ where: { canonicalUrl }, select: { jobId: true } })
        : null;
      const sameIdentity = urlOwner ? null : await tx.jobPosting.findUnique({ where: { dedupeKey }, select: { id: true } });
      const matchJobId = urlOwner?.jobId ?? sameIdentity?.id ?? null;

      const observationCreate = {
        ...observationFields,
        sourceId: SOURCE_ID_BY_PROVIDER[provider],
        externalId: `${boardToken}:${posting.postingId}`,
        ...id,
        canonicalUrl: urlOwner ? null : canonicalUrl,
        firstSeenAt: now,
      };

      if (matchJobId) {
        await tx.sourceObservation.create({ data: { ...observationCreate, jobId: matchJobId } });
        await tx.jobEvent.create({
          data: {
            jobId: matchJobId,
            type: "sighting_added",
            toValue: provider,
            message: urlOwner
              ? `Also listed on the ${provider} board (same URL).`
              : `Also listed on the ${provider} board (same company, title and location).`,
            occurredAt: now,
          },
        });
        // Another sighting of a job already known from another source or URL.
        return { outcome: "duplicate" as const, jobId: matchJobId, evaluate: false, description: job.description };
      }

      // --- New canonical job
      const jobId = `job-${randomUUID()}`;
      await tx.jobPosting.create({
        data: {
          id: jobId,
          dedupeKey,
          company: job.company,
          title: job.title,
          jobType: job.jobType,
          durationMonths: job.durationMonths,
          term: job.term,
          disciplines: job.disciplines,
          summary: job.summary,
          description: job.description,
          responsibilities: [],
          qualifications: [],
          postingUrl: job.url,
          postedAt: posting.publishedAtKind === "first_published" && posting.publishedAt ? new Date(posting.publishedAt) : null,
          firstDiscoveredAt: now,
          discoveryStatus: "discovered",
          origin: "automatic",
          primarySourceId: SOURCE_ID_BY_PROVIDER[provider],
          createdAt: now,
          locations: { create: job.locations.map((l, position) => ({ position, ...l })) },
          observations: { create: observationCreate },
          descriptionSnapshots: job.description
            ? { create: { content: job.description, contentHash: sha256(job.description), source: "source_import", capturedAt: now } }
            : undefined,
          events: {
            create: {
              type: "created",
              toValue: "discovered",
              message: `Discovered on the ${provider} board. ${job.notes.classification}.${job.notes.arrangementInferred ? " Work arrangement not stated; matching treats it as unknown." : ""}`,
              occurredAt: now,
            },
          },
        },
      });
      return { outcome: "created" as const, jobId, evaluate: true, description: job.description };
    },
    { timeout: 30_000 },
  );
}

async function applyProviderDetails(
  tx: Tx,
  jobId: string,
  current: { description: string | null; dedupeKey: string },
  job: ImportedJob,
  provider: AtsProvider,
  now: Date,
) {
  const dedupeKey = buildDedupeKey(job.company, job.title, job.locations[0] ?? null);
  const keyFree = dedupeKey === current.dedupeKey || !(await tx.jobPosting.findUnique({ where: { dedupeKey }, select: { id: true } }));
  await tx.jobPosting.update({
    where: { id: jobId },
    // Provider-derived fields only. Notes, status, salary and applications are never touched.
    data: {
      ...(keyFree ? { dedupeKey } : {}),
      company: job.company,
      title: job.title,
      jobType: job.jobType,
      durationMonths: job.durationMonths,
      term: job.term,
      disciplines: job.disciplines,
      summary: job.summary,
      description: job.description ?? current.description,
      postingUrl: job.url,
      version: { increment: 1 },
    },
  });
  await tx.jobLocation.deleteMany({ where: { jobId } });
  await tx.jobLocation.createMany({ data: job.locations.map((l, position) => ({ jobId, position, ...l })) });
  if (job.description && job.description !== current.description) {
    await tx.jobDescriptionSnapshot.createMany({
      data: [{ jobId, content: job.description, contentHash: sha256(job.description), source: "source_import", capturedAt: now }],
      skipDuplicates: true,
    });
  }
  await tx.jobEvent.create({
    data: { jobId, type: "details_updated", message: `Updated from the ${provider} posting; earlier descriptions are kept.`, occurredAt: now },
  });
}

/**
 * After a COMPLETE snapshot: every active posting of this board that was not
 * listed is one absence closer to inactive. At MISSING_RUNS_TO_INACTIVATE
 * consecutive absences it is inactivated (`closed_at`); an automatic job whose
 * every sighting is then inactive is expired. Nothing is ever deleted.
 */
async function reconcileMissing(
  prisma: PrismaClient,
  input: { provider: AtsProvider; boardToken: string; seen: Set<string>; now: Date },
): Promise<{ missing: number; inactivated: number; expiredJobIds: string[] }> {
  const active = await prisma.sourceObservation.findMany({
    where: { atsProvider: input.provider, atsBoardToken: input.boardToken, closedAt: null },
    select: { id: true, atsPostingId: true },
  });
  const seenLower = new Set([...input.seen].map((s) => s.toLowerCase()));
  const absentIds = active.filter((o) => o.atsPostingId && !seenLower.has(o.atsPostingId)).map((o) => o.id);
  if (absentIds.length === 0) return { missing: 0, inactivated: 0, expiredJobIds: [] };

  return prisma.$transaction(async (tx) => {
    await tx.sourceObservation.updateMany({ where: { id: { in: absentIds } }, data: { missingCount: { increment: 1 } } });
    const toInactivate = await tx.sourceObservation.findMany({
      where: { id: { in: absentIds }, closedAt: null, missingCount: { gte: MISSING_RUNS_TO_INACTIVATE } },
      select: { id: true, jobId: true },
    });
    if (toInactivate.length > 0) {
      await tx.sourceObservation.updateMany({ where: { id: { in: toInactivate.map((o) => o.id) } }, data: { closedAt: input.now, closedBy: "snapshot", freshness: "confirmed_closed", freshnessChangedAt: input.now } });
    }
    const expired: string[] = [];
    for (const jobId of new Set(toInactivate.map((m) => m.jobId))) {
      const job = await tx.jobPosting.findUnique({
        where: { id: jobId },
        // A LinkedIn sighting is never authoritative: when the employer's own posting closes, the job expires (Workstream C).
        select: { origin: true, discoveryStatus: true, observations: { where: { closedAt: null, sourceId: { not: "src-linkedin" } }, select: { id: true } } },
      });
      if (!job || job.origin !== "automatic" || job.observations.length > 0) continue;
      if (job.discoveryStatus !== "discovered" && job.discoveryStatus !== "saved") continue;
      await tx.jobPosting.update({ where: { id: jobId }, data: { discoveryStatus: "expired" } });
      await tx.jobEvent.create({
        data: {
          jobId,
          type: "discovery_status_changed",
          fromValue: job.discoveryStatus,
          toValue: "expired",
          message: `No longer listed on the ${input.provider} board.`,
          occurredAt: input.now,
        },
      });
      expired.push(jobId);
    }
    return { missing: absentIds.length, inactivated: toInactivate.length, expiredJobIds: expired };
  });
}

/** A posting that reappears after the sync expired its job is reopened (only if the sync expired it). */
async function reopenIfExpiredBySync(tx: Tx, jobId: string, status: string, provider: AtsProvider, now: Date): Promise<boolean> {
  if (status !== "expired") return false;
  const last = await tx.jobEvent.findFirst({
    where: { jobId, type: "discovery_status_changed", toValue: "expired" },
    orderBy: { occurredAt: "desc" },
    select: { fromValue: true, message: true },
  });
  // Reopen closures made by syncs, or by job-level revalidation (lib/careers/revalidate.ts).
  if (!last?.message?.startsWith("No longer listed on the") && !last?.message?.startsWith(REVALIDATION_EXPIRED_PREFIX)) return false;
  const to = last.fromValue === "saved" ? "saved" : "discovered";
  await tx.jobPosting.update({ where: { id: jobId }, data: { discoveryStatus: to } });
  await tx.jobEvent.create({
    data: { jobId, type: "discovery_status_changed", fromValue: "expired", toValue: to, message: `Listed again on the ${provider} board.`, occurredAt: now },
  });
  return true;
}

function safeCanonical(url: string): string | null {
  try {
    return normalizeJobUrl(url);
  } catch {
    return null;
  }
}
