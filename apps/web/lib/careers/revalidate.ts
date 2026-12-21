/**
 * Job-level revalidation (Milestone 3E).
 *
 * Sources that cannot prove a complete listing (company careers pages,
 * SuccessFactors sitemaps, iCIMS, partial Avature/Taleo/Workday snapshots)
 * never expire jobs by absence. Instead, each such sighting's own page is
 * revisited on a schedule and classified from EVIDENCE:
 *
 *   strong closure  HTTP 410 · explicit "no longer accepting applications"-style
 *                   message · JobPosting validThrough in the past
 *   weak closure    redirected to a listing page that no longer shows the job
 *   active          JobPosting data for the job, or its title on its own page
 *   ambiguous       404, 5xx, timeouts, network errors, unexpected pages
 *   blocked         robots.txt, bot challenges, 401/403/429, policy refusals
 *
 * State machine (per sighting; the job is closed only when ALL its sightings are):
 *
 *   active ──2 inconclusive checks──▶ uncertain        (never a closure)
 *   active/uncertain ──closure signal──▶ suspected_closed
 *   suspected_closed ──strong signal ≥ confirmGap after the first──▶ confirmed_closed
 *   any ──active evidence──▶ active   (a revalidation closure is reopened)
 *
 * Weak signals and inconclusive checks never confirm a closure; repeated
 * identical failures of a blocked site are not independent evidence.
 * Complete-snapshot reconciliation (lib/ats/sync.ts) stays authoritative:
 * sightings it closed are not revalidated, and a later sync sighting resets
 * freshness to active.
 */
import type { PrismaClient } from "../generated/prisma/client";
import { htmlToText } from "../ats/html";
import { isChallengePage } from "../ats/providers/hosted";
import type { PageResult, SiteFetcher } from "../discovery/net";
import type { JobFreshness } from "../types";
import { extractJsonLd } from "./jsonld";
import { canonicalJobUrl } from "./static";
import { recognizeAtsUrl } from "../boards/board-url";

/**
 * Provider status endpoints used instead of the HTML page where the page is a
 * client-side shell (BambooHR job pages render nothing server-side). The
 * public detail JSON states the opening's status.
 */
export async function providerStatusCheck(site: SiteFetcher, sourceUrl: string, signal?: AbortSignal): Promise<Check | null> {
  const r = recognizeAtsUrl(sourceUrl);
  if (r?.provider !== "bamboohr" || !r.postingId) return null;
  const res = await site.fetchPage(`https://${r.boardToken}.bamboohr.com/careers/${r.postingId}/detail`, signal, { accept: "json" });
  if (!res.ok) {
    const c = classifyJobPage({ result: res, title: null, sourceUrl, now: new Date() });
    return c.outcome === "closure_signal" ? c : { ...c, outcome: c.outcome === "blocked" ? "blocked" : "ambiguous" };
  }
  try {
    const status = (JSON.parse(res.html ?? "") as { result?: { jobOpening?: { jobOpeningStatus?: unknown } } }).result?.jobOpening?.jobOpeningStatus;
    if (status === "Open") return check("active", "provider_status_open");
    if (typeof status === "string") return check("closure_signal", "provider_status_closed", { strength: "strong", detail: status.slice(0, 80) });
  } catch {
    /* not JSON: inconclusive */
  }
  return check("ambiguous", "no_job_evidence");
}

type Env = Readonly<Record<string, string | undefined>>;

export interface RevalidationConfig {
  enabled: boolean;
  /** Re-check interval for active sightings. */
  intervalHours: number;
  /** Re-check interval for uncertain and suspected sightings. */
  uncertainHours: number;
  /** Minimum time between the first and the confirming strong closure signal. */
  confirmGapHours: number;
  /** Confirmed closures are re-checked rarely, so reopened postings come back. */
  closedRecheckDays: number;
  /** Boards whose last complete snapshot is older than this are revalidated too. */
  staleSnapshotDays: number;
  batchSize: number;
  concurrency: number;
  leaseMs: number;
}

export const DEFAULT_REVALIDATION_CONFIG: RevalidationConfig = {
  enabled: true, intervalHours: 72, uncertainHours: 24, confirmGapHours: 24, closedRecheckDays: 14, staleSnapshotDays: 7, batchSize: 20, concurrency: 2, leaseMs: 10 * 60_000,
};

function intFrom(env: Env, name: string, fallback: number, min: number, max: number): number {
  const raw = env[name];
  if (raw === undefined || raw.trim() === "") return fallback;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < min || n > max) throw new Error(`Invalid ${name} "${raw}": expected a whole number between ${min} and ${max}.`);
  return n;
}

export function revalidationConfigFromEnv(env: Env): RevalidationConfig {
  const flag = (env.PROREZ_REVALIDATION_ENABLED ?? "true").trim().toLowerCase();
  if (!["true", "false", "1", "0", ""].includes(flag)) throw new Error(`Invalid PROREZ_REVALIDATION_ENABLED "${env.PROREZ_REVALIDATION_ENABLED}": use true or false.`);
  return {
    enabled: flag !== "false" && flag !== "0",
    intervalHours: intFrom(env, "PROREZ_REVALIDATION_INTERVAL_HOURS", DEFAULT_REVALIDATION_CONFIG.intervalHours, 6, 720),
    uncertainHours: intFrom(env, "PROREZ_REVALIDATION_UNCERTAIN_HOURS", DEFAULT_REVALIDATION_CONFIG.uncertainHours, 1, 168),
    confirmGapHours: intFrom(env, "PROREZ_REVALIDATION_CONFIRM_GAP_HOURS", DEFAULT_REVALIDATION_CONFIG.confirmGapHours, 1, 336),
    closedRecheckDays: DEFAULT_REVALIDATION_CONFIG.closedRecheckDays,
    staleSnapshotDays: DEFAULT_REVALIDATION_CONFIG.staleSnapshotDays,
    batchSize: intFrom(env, "PROREZ_REVALIDATION_BATCH", DEFAULT_REVALIDATION_CONFIG.batchSize, 1, 500),
    concurrency: intFrom(env, "PROREZ_REVALIDATION_CONCURRENCY", DEFAULT_REVALIDATION_CONFIG.concurrency, 1, 10),
    leaseMs: DEFAULT_REVALIDATION_CONFIG.leaseMs,
  };
}

// ---------------------------------------------------------------------------
// Evidence (pure)
// ---------------------------------------------------------------------------

export type CheckOutcome = "active" | "closure_signal" | "ambiguous" | "blocked";
export interface Check {
  outcome: CheckOutcome;
  evidence: string;
  strength: "strong" | "weak" | null;
  httpStatus: number | null;
  detail: string | null;
}

/** Explicit closure statements (English and French), matched in visible text only. */
const CLOSED_MESSAGE = /\b(?:this (?:job|position|posting|role|requisition|opportunity|vacancy) (?:is |has been )?(?:no longer (?:available|open|active|accepting applications)|closed|filled|expired)|(?:job|position|posting|vacancy) (?:has )?(?:expired|been filled|been closed)|no longer accepting applications|applications? (?:are |is )?(?:now )?closed|(?:the )?job you are looking for (?:is no longer|no longer exists|could not be found)|position has been filled|cette offre (?:n'est plus disponible|a expiré)|ce poste (?:a été pourvu|n'est plus disponible))\b/i;

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

function check(outcome: CheckOutcome, evidence: string, extra: Partial<Check> = {}): Check {
  return { outcome, evidence, strength: null, httpStatus: null, detail: null, ...extra };
}

/** Classifies one fetch of a job's own page. */
export function classifyJobPage(input: { result: PageResult; title: string | null; sourceUrl: string; now: Date }): Check {
  const r = input.result;
  if (!r.ok) {
    const status = Number(/HTTP (\d{3})/.exec(r.message)?.[1] ?? 0) || null;
    if (r.failure === "robots_disallowed" || r.failure === "blocked_url" || r.failure === "blocked_address") return check("blocked", r.failure, { detail: r.message.slice(0, 300) });
    if (status === 410) return check("closure_signal", "http_410", { strength: "strong", httpStatus: 410 });
    if (status === 401 || status === 403 || status === 429) return check("blocked", `http_${status}`, { httpStatus: status });
    // 404s are inconclusive: sites move pages, fail temporarily, or need JavaScript.
    return check("ambiguous", status ? `http_${status}` : r.failure, { httpStatus: status, detail: r.message.slice(0, 300) });
  }
  if (r.html === null) {
    // A job URL redirected to its OWN board's root: the board no longer has the posting.
    // Greenhouse marks this explicitly (?error=true) — observed live on closed postings.
    const from = recognizeAtsUrl(input.sourceUrl);
    const to = recognizeAtsUrl(r.atsRedirect);
    if (from && to && from.kind === "posting" && to.kind === "board" && from.provider === to.provider && from.boardToken === to.boardToken) {
      const flagged = /[?&]error=true\b/i.test(r.atsRedirect);
      return check("closure_signal", flagged ? "ats_posting_not_found" : "redirect_to_board", { strength: flagged ? "strong" : "weak", detail: r.atsRedirect.slice(0, 300) });
    }
    return check("ambiguous", "redirect_to_ats_board", { detail: r.atsRedirect.slice(0, 300) });
  }
  if (isChallengePage(r.html)) return check("blocked", "bot_challenge");

  const text = htmlToText(r.html.replace(/<(header|nav|footer)\b[\s\S]*?<\/\1>/gi, " "));
  if (CLOSED_MESSAGE.test(text)) return check("closure_signal", "closed_message", { strength: "strong", detail: CLOSED_MESSAGE.exec(text)?.[0]?.slice(0, 200) ?? null });

  const title = input.title ? norm(input.title) : "";
  const ld = extractJsonLd(r.html, r.finalUrl).jobs;
  const mine = ld.find((j) => (j.url && canonicalJobUrl(j.url) === canonicalJobUrl(input.sourceUrl)) || (title && norm(j.title) === title)) ?? (ld.length === 1 ? ld[0] : null);
  if (mine) {
    const until = mine.validThrough ? Date.parse(mine.validThrough) : NaN;
    // validThrough is often set far ahead or left stale; only a clearly past date (> 1 day) counts.
    if (Number.isFinite(until) && until < input.now.getTime() - 86_400_000) return check("closure_signal", "expired_valid_through", { strength: "strong", detail: mine.validThrough });
    return check("active", "jobposting_present");
  }
  const moved = canonicalJobUrl(r.finalUrl) !== canonicalJobUrl(input.sourceUrl);
  const titleShown = title.length >= 6 && norm(text).includes(title);
  if (titleShown && !moved) return check("active", "title_present");
  if (moved && !titleShown) return check("closure_signal", "redirect_to_listing", { strength: "weak", detail: r.finalUrl.slice(0, 300) });
  return check("ambiguous", "no_job_evidence");
}

// ---------------------------------------------------------------------------
// State machine (pure)
// ---------------------------------------------------------------------------

export interface FreshnessState {
  freshness: JobFreshness;
  closureSignals: number;
  firstClosureSignalAt: Date | null;
  ambiguousChecks: number;
}

export interface Transition extends FreshnessState {
  /** Close the sighting now (confirmed by revalidation). */
  close: boolean;
  /** Reopen a sighting this system had closed. */
  reopen: boolean;
  nextCheckAt: Date;
}

export function nextFreshness(state: FreshnessState, c: Check, now: Date, cfg: Pick<RevalidationConfig, "intervalHours" | "uncertainHours" | "confirmGapHours" | "closedRecheckDays">, random: () => number = Math.random): Transition {
  const hours = (h: number) => new Date(now.getTime() + Math.round(h * 3_600_000 * (0.9 + random() * 0.2)));
  const at: Record<JobFreshness, Date> = {
    active: hours(cfg.intervalHours),
    uncertain: hours(cfg.uncertainHours),
    suspected_closed: hours(Math.max(cfg.confirmGapHours, cfg.uncertainHours)),
    confirmed_closed: hours(cfg.closedRecheckDays * 24),
  };
  if (c.outcome === "active") {
    return { freshness: "active", closureSignals: 0, firstClosureSignalAt: null, ambiguousChecks: 0, close: false, reopen: state.freshness === "confirmed_closed", nextCheckAt: at.active };
  }
  if (c.outcome === "closure_signal") {
    const first = state.firstClosureSignalAt ?? now;
    const signals = state.closureSignals + 1;
    if (state.freshness === "confirmed_closed") {
      return { ...state, closureSignals: signals, close: false, reopen: false, nextCheckAt: at.confirmed_closed };
    }
    const confirmed = c.strength === "strong" && signals >= 2 && now.getTime() - first.getTime() >= cfg.confirmGapHours * 3_600_000;
    const freshness: JobFreshness = confirmed ? "confirmed_closed" : "suspected_closed";
    return { freshness, closureSignals: signals, firstClosureSignalAt: first, ambiguousChecks: 0, close: confirmed, reopen: false, nextCheckAt: at[freshness] };
  }
  // ambiguous / blocked: never evidence of closure.
  const ambiguous = state.ambiguousChecks + 1;
  const freshness: JobFreshness = state.freshness === "active" && ambiguous >= 2 ? "uncertain" : state.freshness;
  return { ...state, freshness, ambiguousChecks: ambiguous, close: false, reopen: false, nextCheckAt: at[freshness === "active" ? "uncertain" : freshness] };
}

// ---------------------------------------------------------------------------
// Scheduling and persistence (PostgreSQL leases, like board syncs)
// ---------------------------------------------------------------------------

/** Providers whose snapshots are never provably complete: always revalidated. */
export const REVALIDATED_PROVIDERS = ["company_site", "successfactors", "icims"] as const;

/**
 * Atomically claims due sightings. Eligible: on an enabled, non-demo board,
 * with a source URL, not closed by a complete snapshot, and from a source
 * that cannot (or did not recently) prove completeness. Most doubtful first.
 */
export async function claimRevalidations(prisma: PrismaClient, input: { owner: string; now: Date; limit: number; leaseMs: number; staleSnapshotDays: number }): Promise<string[]> {
  if (input.limit <= 0) return [];
  const expires = new Date(input.now.getTime() + input.leaseMs);
  const stale = new Date(input.now.getTime() - input.staleSnapshotDays * 86_400_000);
  const providers = [...REVALIDATED_PROVIDERS] as string[];
  const rows = await prisma.$queryRaw<{ id: string }[]>`
    UPDATE "source_observations" SET "revalidation_lease_owner" = ${input.owner}, "revalidation_lease_expires_at" = ${expires}
    WHERE "id" IN (
      SELECT o."id" FROM "source_observations" o
      JOIN "employer_boards" b ON b."id" = o."board_id"
      WHERE o."source_url" IS NOT NULL AND b."enabled" AND NOT b."is_demo"
        AND b."source_config"->>'canadianCareerManifest' IS DISTINCT FROM 'true'
        AND (b."provider" = 'company_site' OR b."source_config"->>'manualCanadianSource' IS DISTINCT FROM 'true')
        AND (o."next_revalidation_at" IS NULL OR o."next_revalidation_at" <= ${input.now})
        AND (o."revalidation_lease_expires_at" IS NULL OR o."revalidation_lease_expires_at" < ${input.now})
        AND (o."closed_at" IS NULL OR o."closed_by" = 'revalidation')
        AND (b."provider"::text = ANY(${providers}::text[]) OR b."last_complete_snapshot_at" IS NULL OR b."last_complete_snapshot_at" < ${stale})
      ORDER BY CASE o."freshness" WHEN 'suspected_closed' THEN 0 WHEN 'uncertain' THEN 1 WHEN 'active' THEN 2 ELSE 3 END,
               COALESCE(o."last_revalidated_at", o."first_seen_at") ASC, o."id" ASC
      LIMIT ${input.limit}
      FOR UPDATE OF o SKIP LOCKED
    )
    RETURNING "id"`;
  return rows.map((r) => r.id);
}

export interface RevalidateDeps {
  prisma: PrismaClient;
  site: SiteFetcher;
  config: RevalidationConfig;
  owner: string;
  now?: () => Date;
  random?: () => number;
  signal?: AbortSignal;
}

export interface RevalidationResult {
  observationId: string;
  outcome: CheckOutcome;
  evidence: string;
  before: JobFreshness;
  after: JobFreshness;
  closed: boolean;
  reopened: boolean;
}

/** Message prefix shared with lib/ats/sync.ts (reopen detection). */
export const REVALIDATION_EXPIRED_PREFIX = "Closed on the source:";

/** Checks one claimed sighting and records the result. Never throws for site problems. */
export async function revalidateObservation(deps: RevalidateDeps, observationId: string): Promise<RevalidationResult | null> {
  const { prisma } = deps;
  const now = deps.now ?? (() => new Date());
  const o = await prisma.sourceObservation.findUnique({
    where: { id: observationId },
    select: { id: true, jobId: true, sourceUrl: true, rawTitle: true, freshness: true, closureSignals: true, firstClosureSignalAt: true, ambiguousChecks: true, closedAt: true, closedBy: true, revalidationLeaseOwner: true, job: { select: { title: true } } },
  });
  if (!o || !o.sourceUrl || o.revalidationLeaseOwner !== deps.owner) return null;
  const started = Date.now();
  const c =
    (await providerStatusCheck(deps.site, o.sourceUrl, deps.signal)) ??
    classifyJobPage({ result: await deps.site.fetchPage(o.sourceUrl, deps.signal), title: o.rawTitle ?? o.job.title, sourceUrl: o.sourceUrl, now: now() });
  const t = nextFreshness({ freshness: o.freshness, closureSignals: o.closureSignals, firstClosureSignalAt: o.firstClosureSignalAt, ambiguousChecks: o.ambiguousChecks }, c, now(), deps.config, deps.random);
  const at = now();
  const reopen = t.reopen && o.closedBy === "revalidation";
  await prisma.$transaction(async (tx) => {
    const updated = await tx.sourceObservation.updateMany({
      where: { id: o.id, revalidationLeaseOwner: deps.owner },
      data: {
        freshness: t.freshness,
        ...(t.freshness !== o.freshness ? { freshnessChangedAt: at } : {}),
        closureSignals: t.closureSignals,
        firstClosureSignalAt: t.firstClosureSignalAt,
        ambiguousChecks: t.ambiguousChecks,
        lastRevalidatedAt: at,
        nextRevalidationAt: t.nextCheckAt,
        revalidationLeaseOwner: null,
        revalidationLeaseExpiresAt: null,
        ...(t.close && !o.closedAt ? { closedAt: at, closedBy: "revalidation" } : {}),
        ...(reopen ? { closedAt: null, closedBy: null, missingCount: 0, lastSeenAt: at } : {}),
        ...(c.outcome === "active" && !o.closedAt ? { lastSeenAt: at } : {}),
      },
    });
    if (updated.count === 0) return; // lease lost: another worker owns it now
    await tx.jobRevalidation.create({
      data: { observationId: o.id, checkedAt: at, outcome: c.outcome, evidence: c.evidence, httpStatus: c.httpStatus, detail: c.detail, freshnessBefore: o.freshness, freshnessAfter: t.freshness, durationMs: Date.now() - started },
    });
    // A LinkedIn sighting is never authoritative: the employer posting's closure expires the job (Workstream C).
    const job = await tx.jobPosting.findUnique({ where: { id: o.jobId }, select: { origin: true, discoveryStatus: true, observations: { where: { closedAt: null, sourceId: { not: "src-linkedin" } }, select: { id: true } } } });
    if (!job || job.origin !== "automatic") return;
    if (t.close && job.observations.length === 0 && (job.discoveryStatus === "discovered" || job.discoveryStatus === "saved")) {
      await tx.jobPosting.update({ where: { id: o.jobId }, data: { discoveryStatus: "expired" } });
      await tx.jobEvent.create({ data: { jobId: o.jobId, type: "discovery_status_changed", fromValue: job.discoveryStatus, toValue: "expired", message: `${REVALIDATION_EXPIRED_PREFIX} ${c.evidence.replace(/_/g, " ")} (confirmed on two checks).`, occurredAt: at } });
    }
    if (reopen && job.discoveryStatus === "expired") {
      const last = await tx.jobEvent.findFirst({ where: { jobId: o.jobId, type: "discovery_status_changed", toValue: "expired" }, orderBy: { occurredAt: "desc" }, select: { fromValue: true, message: true } });
      if (last?.message?.startsWith(REVALIDATION_EXPIRED_PREFIX)) {
        const to = last.fromValue === "saved" ? "saved" : "discovered";
        await tx.jobPosting.update({ where: { id: o.jobId }, data: { discoveryStatus: to } });
        await tx.jobEvent.create({ data: { jobId: o.jobId, type: "discovery_status_changed", fromValue: "expired", toValue: to, message: "The posting is open again on the source.", occurredAt: at } });
      }
    }
  });
  return { observationId: o.id, outcome: c.outcome, evidence: c.evidence, before: o.freshness, after: t.freshness, closed: t.close, reopened: reopen };
}

/** One bounded batch: claim, then check with limited concurrency (per-host pacing is in the site fetcher). */
export async function runDueRevalidations(deps: RevalidateDeps): Promise<RevalidationResult[]> {
  const now = deps.now ?? (() => new Date());
  const ids = await claimRevalidations(deps.prisma, { owner: deps.owner, now: now(), limit: deps.config.batchSize, leaseMs: deps.config.leaseMs, staleSnapshotDays: deps.config.staleSnapshotDays });
  const queue = [...ids];
  const results: RevalidationResult[] = [];
  await Promise.all(
    Array.from({ length: Math.min(deps.config.concurrency, queue.length) }, async () => {
      for (let id = queue.shift(); id; id = queue.shift()) {
        if (deps.signal?.aborted) break;
        try {
          const r = await revalidateObservation(deps, id);
          if (r) results.push(r);
        } catch {
          // Release so a later batch retries; the lease would also expire on its own.
          await deps.prisma.sourceObservation.updateMany({ where: { id, revalidationLeaseOwner: deps.owner }, data: { revalidationLeaseOwner: null, revalidationLeaseExpiresAt: null, nextRevalidationAt: new Date(now().getTime() + 3_600_000) } });
        }
      }
    }),
  );
  return results;
}

/** "Re-check now" for one job's sightings (Boards/Job page action). */
export async function requestRevalidation(prisma: PrismaClient, jobId: string, now = new Date()): Promise<number> {
  const r = await prisma.sourceObservation.updateMany({ where: { jobId, sourceUrl: { not: null }, boardId: { not: null }, OR: [{ closedAt: null }, { closedBy: "revalidation" }] }, data: { nextRevalidationAt: now } });
  return r.count;
}
