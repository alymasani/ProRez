/**
 * Discovery coverage diagnosis (Workstream C16–C19). Given an opportunity seen
 * through an independent source (a LinkedIn alert whose external link resolves
 * to an employer ATS, or a benchmark reference), decide whether ProRez found
 * it and, if not, why: a missing source, an unavailable source, a scraper gap
 * or downstream filtering. Deterministic and read-only: no network, no model.
 *
 * `gatherCoverageFacts` does a handful of targeted, indexed lookups (board by
 * identity, observation by ATS identity, the latest run's entry for this one
 * posting, sibling career sites of the same tenant). `classifyCoverage` is pure.
 */
import type { PrismaClient, Prisma } from "../../generated/prisma/client";
import { recognizeAtsUrl, type RecognizedAtsUrl } from "../../boards/board-url";
import { ATS_ADAPTERS } from "../../ats/registry";
import { classifyEmployment } from "../../ats/classify";
import { resolveCanadianLocations } from "../../ats/canada";
import { normalizeJobUrl } from "../url";
import type { AtsProvider } from "../../types";

export const COVERAGE_REASONS = [
  "FOUND",
  "EMPLOYER_NOT_MONITORED",
  "CAREER_SITE_NOT_MONITORED",
  "ATS_ADAPTER_UNSUPPORTED",
  "PAGINATION_INCOMPLETE",
  "SOURCE_FILTER_EXCLUDED",
  "LOCATION_FILTER_EXCLUDED",
  "INGESTION_FAILED",
  "INCORRECT_DEDUPLICATION",
  "RECOMMENDATION_FILTERED",
  "DISCOVERY_DELAY",
  "INCORRECT_CLOSED_STATUS",
  "SOURCE_UNAVAILABLE",
  "POSTING_NOT_AVAILABLE_ON_ATS",
  "UNKNOWN",
] as const;
export type CoverageReason = (typeof COVERAGE_REASONS)[number];

/** Which part of the system a reason points at (for diagnostics grouping). */
export const REASON_AREA: Record<CoverageReason, "found" | "source_coverage" | "scraper" | "downstream" | "unknown"> = {
  FOUND: "found",
  EMPLOYER_NOT_MONITORED: "source_coverage",
  CAREER_SITE_NOT_MONITORED: "source_coverage",
  ATS_ADAPTER_UNSUPPORTED: "source_coverage",
  SOURCE_UNAVAILABLE: "source_coverage",
  PAGINATION_INCOMPLETE: "scraper",
  INGESTION_FAILED: "scraper",
  DISCOVERY_DELAY: "scraper",
  INCORRECT_CLOSED_STATUS: "scraper",
  SOURCE_FILTER_EXCLUDED: "downstream",
  LOCATION_FILTER_EXCLUDED: "downstream",
  INCORRECT_DEDUPLICATION: "downstream",
  RECOMMENDATION_FILTERED: "downstream",
  POSTING_NOT_AVAILABLE_ON_ATS: "unknown",
  UNKNOWN: "unknown",
};

export interface CoverageReference {
  /** Verified employer/ATS application URL (never a LinkedIn URL). */
  externalUrl: string;
  title?: string | null;
  company?: string | null;
  locationText?: string | null;
  /** When the independent source showed the posting. */
  seenAt: Date;
}

export interface CoverageFacts {
  recognized: RecognizedAtsUrl | null;
  adapterSupported: boolean;
  board: {
    id: string; enabled: boolean; employerName: string; lastSuccessAt: Date | null; lastErrorCode: string | null;
    lastErrorMessage: string | null; lastCompleteSnapshotAt: Date | null;
  } | null;
  /** Other monitored career sites of the same employer/tenant (Workday: same tenant; any provider: same employer name). */
  siblingBoards: { boardToken: string; employerName: string }[];
  candidate: { status: string; statusReason: string | null } | null;
  /** The job that holds this posting (by ATS identity, else by canonical URL). */
  job: { id: string; title: string; discoveryStatus: string; closed: boolean; matchedProfiles: number; evaluated: boolean; via: "ats_identity" | "canonical_url"; firstDiscoveredAt?: Date | null } | null;
  /** Latest finished run of the board. */
  lastRun: { status: string; complete: boolean | null; startedAt: Date; errorCode: string | null; entry: { kind: string; message: string } | null } | null;
}

export interface CoverageDiagnosis {
  reason: CoverageReason;
  area: (typeof REASON_AREA)[CoverageReason];
  detail: string;
  /** True when the reason is a deterministic prediction (the run did not record this posting). */
  predicted: boolean;
  provider: AtsProvider | null;
  boardToken: string | null;
  postingId: string | null;
  jobId: string | null;
  /** The career site can be proposed to discovery (supported provider, not monitored). */
  proposeSource: boolean;
  /** When ProRez first discovered the job (found cases). */
  discoveredAt?: Date | null;
}

/** Workday tenant key: "acme.wd5/external" → "acme"; "wd3.myworkdaysite/acme/site" → "acme". */
export function workdayTenant(token: string): string | null {
  const parts = token.toLowerCase().split("/");
  if (parts.length === 2) return parts[0].split(".")[0] || null;
  if (parts.length === 3 && parts[0].endsWith(".myworkdaysite")) return parts[1] || null;
  return null;
}

const EMPLOYMENT_REASON = /senior|leadership|not an internship|co-op, new-grad|junior role/i;
const UNAVAILABLE_CODES = new Set(["bot_challenge", "rate_limited", "blocked_host", "http_error", "not_found", "network", "timeout", "invalid_response"]);
const PAGINATION_HINT = /stopped listing|stopped after|later pages|short page|cannot be proven complete|canadian location filter|reported \d+ jobs but/i;

function titleTokens(t: string): Set<string> {
  return new Set(t.toLowerCase().replace(/[^a-z0-9 ]+/g, " ").split(/\s+/).filter((w) => w.length > 1 && !["and", "the", "of", "for", "to", "in"].includes(w)));
}
/** Jaccard overlap of title words (0–1). */
export function titleOverlap(a: string, b: string): number {
  const x = titleTokens(a), y = titleTokens(b);
  if (!x.size || !y.size) return 0;
  let inter = 0;
  for (const w of x) if (y.has(w)) inter++;
  return inter / (x.size + y.size - inter);
}

/** What the ingestion filters would do with the reference's own metadata (deterministic; same code as board sync). */
export function predictFilters(ref: Pick<CoverageReference, "title" | "locationText">): { employment: string | null; location: string | null } {
  const employment = ref.title ? classifyEmployment(ref.title, null) : null;
  const location = ref.locationText ? resolveCanadianLocations({ texts: [ref.locationText], structured: [], workplace: null }) : null;
  return {
    employment: employment && !employment.ok ? employment.reason : null,
    location: location && !location.canadian ? location.reason : null,
  };
}

export function classifyCoverage(ref: CoverageReference, f: CoverageFacts): CoverageDiagnosis {
  const r = f.recognized;
  const base = { provider: r?.provider ?? null, boardToken: r?.boardToken ?? null, postingId: r?.postingId?.toLowerCase() ?? null, jobId: f.job?.id ?? null, predicted: false, proposeSource: false, discoveredAt: f.job?.firstDiscoveredAt ?? null };
  const out = (reason: CoverageReason, detail: string, extra: Partial<CoverageDiagnosis> = {}): CoverageDiagnosis => ({ ...base, reason, area: REASON_AREA[reason], detail, ...extra });

  // Found: is it visible, open and matched?
  if (f.job) {
    if (f.job.closed) return out("INCORRECT_CLOSED_STATUS", `ProRez has this job but marks it closed/expired, while the independent source still lists it (seen ${ref.seenAt.toISOString().slice(0, 10)}). Revalidate before trusting either.`);
    if (ref.title && titleOverlap(ref.title, f.job.title) < 0.34) return out("INCORRECT_DEDUPLICATION", `The posting is attached to a job titled "${f.job.title.slice(0, 80)}", which does not match "${ref.title.slice(0, 80)}".`);
    if (f.job.evaluated && f.job.matchedProfiles === 0) return out("RECOMMENDATION_FILTERED", "Ingested, but no enabled search profile matches it, so it is not recommended.");
    return out("FOUND", f.job.discoveryStatus === "dismissed" ? "Found; the owner dismissed it." : `Found (${f.job.via === "ats_identity" ? "same ATS posting" : "same canonical URL"}).`);
  }

  if (!r) return out("ATS_ADAPTER_UNSUPPORTED", "The external link is not a recognised ATS or career-site URL.");
  if (!f.adapterSupported) return out("ATS_ADAPTER_UNSUPPORTED", `ProRez has no enumeration adapter for ${r.provider}.`);

  if (!f.board) {
    const cand = f.candidate ? ` Discovery candidate status: ${f.candidate.status}${f.candidate.statusReason ? ` (${f.candidate.statusReason.slice(0, 120)})` : ""}.` : "";
    const propose = !f.candidate || ["discovered", "verified", "pending_review"].includes(f.candidate.status) || f.candidate.status === "validating";
    if (f.siblingBoards.length) {
      return out("CAREER_SITE_NOT_MONITORED", `This career site (${r.boardToken}) is not monitored, but ${f.siblingBoards.length} other site${f.siblingBoards.length === 1 ? "" : "s"} of the same employer ${f.siblingBoards.length === 1 ? "is" : "are"} (${f.siblingBoards.slice(0, 3).map((b) => b.boardToken).join(", ")}).${cand}`, { proposeSource: propose });
    }
    return out("EMPLOYER_NOT_MONITORED", `No monitored career site for this employer (${r.provider} ${r.boardToken}).${cand}`, { proposeSource: propose });
  }

  const b = f.board;
  if (!b.enabled) return out("SOURCE_UNAVAILABLE", "The career site is registered but disabled.");
  const unavailable = b.lastErrorCode && UNAVAILABLE_CODES.has(b.lastErrorCode) && (!b.lastSuccessAt || b.lastSuccessAt < ref.seenAt);
  if (unavailable) {
    return out("SOURCE_UNAVAILABLE", `The career site has not synced successfully since ${b.lastSuccessAt ? b.lastSuccessAt.toISOString().slice(0, 10) : "it was added"}: ${b.lastErrorCode}${b.lastErrorMessage ? ` — ${b.lastErrorMessage.slice(0, 160)}` : ""}.`);
  }

  const entry = f.lastRun?.entry;
  if (entry?.kind === "skipped") return out(EMPLOYMENT_REASON.test(entry.message) ? "SOURCE_FILTER_EXCLUDED" : "LOCATION_FILTER_EXCLUDED", `The last sync listed it and filtered it: ${entry.message.slice(0, 200)}`);
  if (entry?.kind === "error") return out("INGESTION_FAILED", `The last sync listed it but could not store it: ${entry.message.slice(0, 200)}`);

  const predicted = predictFilters(ref);
  if (predicted.employment) return out("SOURCE_FILTER_EXCLUDED", `Its title would be filtered at ingestion: ${predicted.employment}.`, { predicted: true });
  if (predicted.location) return out("LOCATION_FILTER_EXCLUDED", `Its location would be filtered at ingestion: ${predicted.location}.`, { predicted: true });

  if (f.lastRun && f.lastRun.complete === false && (f.lastRun.errorCode === "incomplete" || PAGINATION_HINT.test(b.lastErrorMessage ?? ""))) {
    return out("PAGINATION_INCOMPLETE", `The last sync could not read the whole listing: ${(b.lastErrorMessage ?? "incomplete").slice(0, 200)}`);
  }
  if (!b.lastSuccessAt || b.lastSuccessAt < ref.seenAt) return out("DISCOVERY_DELAY", `The career site last synced ${b.lastSuccessAt ? b.lastSuccessAt.toISOString().slice(0, 16).replace("T", " ") : "never"}, before the posting was seen.`);
  if (f.lastRun?.complete) return out("POSTING_NOT_AVAILABLE_ON_ATS", "A complete sync after the posting was seen did not list it: it may be closed, unlisted or on another career site.");
  return out("UNKNOWN", "Listed by the independent source; not found in ProRez and no recorded cause.");
}

/** Targeted, read-only fact gathering (≤6 small indexed queries). */
export async function gatherCoverageFacts(db: PrismaClient | Prisma.TransactionClient, ref: CoverageReference): Promise<CoverageFacts> {
  const recognized = recognizeAtsUrl(ref.externalUrl);
  const facts: CoverageFacts = { recognized, adapterSupported: false, board: null, siblingBoards: [], candidate: null, job: null, lastRun: null };
  let canonical: string | null = null;
  try { canonical = normalizeJobUrl(ref.externalUrl); } catch { canonical = null; }

  // The job, by ATS identity first, else by canonical URL.
  let obs: { jobId: string; via: "ats_identity" | "canonical_url" } | null = null;
  if (recognized?.postingId) {
    const o = await db.sourceObservation.findFirst({ where: { atsProvider: recognized.provider, atsBoardToken: recognized.boardToken, atsPostingId: recognized.postingId.toLowerCase() }, select: { jobId: true } });
    if (o) obs = { jobId: o.jobId, via: "ats_identity" };
  }
  if (!obs && canonical) {
    const o = await db.sourceObservation.findFirst({ where: { canonicalUrl: canonical, sourceId: { not: "src-linkedin" } }, select: { jobId: true } });
    if (o) obs = { jobId: o.jobId, via: "canonical_url" };
  }
  if (obs) {
    const j = await db.jobPosting.findUnique({
      where: { id: obs.jobId },
      select: { id: true, title: true, discoveryStatus: true, firstDiscoveredAt: true, observations: { where: { sourceId: { not: "src-linkedin" } }, select: { closedAt: true } }, profileEvaluation: { select: { jobId: true, _count: { select: { matches: true } } } } },
    });
    if (j) {
      const own = j.observations;
      facts.job = {
        id: j.id, title: j.title, discoveryStatus: j.discoveryStatus, via: obs.via, firstDiscoveredAt: j.firstDiscoveredAt,
        closed: j.discoveryStatus === "expired" || (own.length > 0 && own.every((o) => o.closedAt !== null)),
        evaluated: !!j.profileEvaluation, matchedProfiles: j.profileEvaluation?._count.matches ?? 0,
      };
    }
  }
  if (!recognized) return facts;
  facts.adapterSupported = recognized.provider in ATS_ADAPTERS;

  const board = await db.employerBoard.findFirst({
    where: { provider: recognized.provider, boardToken: recognized.boardToken, isDemo: false },
    select: { id: true, enabled: true, employerName: true, lastSuccessAt: true, lastErrorCode: true, lastErrorMessage: true, lastCompleteSnapshotAt: true },
  });
  facts.board = board;
  if (board) {
    const run = await db.boardSyncRun.findFirst({ where: { boardId: board.id, status: { in: ["succeeded", "partial", "failed"] } }, orderBy: { startedAt: "desc" }, select: { id: true, status: true, complete: true, startedAt: true, errorCode: true } });
    if (run) {
      let entry: { kind: string; message: string } | null = null;
      if (recognized.postingId) {
        // Only this posting's entry leaves the database (details hold ≤200 entries).
        const rows = await db.$queryRaw<{ e: { kind?: string; message?: string } | null }[]>`
          SELECT e FROM board_sync_runs r, jsonb_array_elements(CASE WHEN jsonb_typeof(r.details::jsonb) = 'array' THEN r.details::jsonb ELSE '[]'::jsonb END) e
          WHERE r.id = ${run.id}::uuid AND lower(e->>'postingId') = ${recognized.postingId.toLowerCase()} LIMIT 1`;
        const e = rows[0]?.e;
        if (e && typeof e.kind === "string") entry = { kind: e.kind, message: String(e.message ?? "") };
      }
      facts.lastRun = { status: run.status, complete: run.complete, startedAt: run.startedAt, errorCode: run.errorCode, entry };
    }
  } else {
    const tenant = recognized.provider === "workday" ? workdayTenant(recognized.boardToken) : null;
    const or: Prisma.EmployerBoardWhereInput[] = [];
    if (tenant) or.push({ provider: "workday", boardToken: { startsWith: `${tenant}.` } }, { provider: "workday", boardToken: { contains: `.myworkdaysite/${tenant}/` } });
    if (ref.company?.trim()) or.push({ employerName: { equals: ref.company.trim(), mode: "insensitive" } });
    if (or.length) facts.siblingBoards = await db.employerBoard.findMany({ where: { isDemo: false, OR: or }, select: { boardToken: true, employerName: true }, take: 10 });
    facts.candidate = await db.discoveryCandidate.findFirst({ where: { provider: recognized.provider, boardToken: recognized.boardToken }, select: { status: true, statusReason: true } });
  }
  return facts;
}

export async function diagnoseCoverage(db: PrismaClient | Prisma.TransactionClient, ref: CoverageReference): Promise<CoverageDiagnosis> {
  return classifyCoverage(ref, await gatherCoverageFacts(db, ref));
}
