/** Read model for the Discovery section of the Boards page (Milestone 3C). */
import type { Prisma, PrismaClient } from "../generated/prisma/client";
import { discoveryConfigFromEnv, searchUnavailableReason } from "./config";
import { SCHEDULE_ID, searchRequestsLast24h, tavilyCreditsThisMonth } from "./run";
import type { AtsProvider } from "../types";
import { QUEUE_FILTERS, type DiscoveryQueueOptions } from "./queue-filters";
import { canadianCareerSources, directoryBoard } from "./source-directory";
import { checkSiteUrl } from "./net";
import { isManifestCandidate } from "./manifest-policy";
import { findOverlaps, OVERLAP_LABELS, type OverlapKind, type SourceIdentity } from "../boards/overlaps";
import { QUEUE_PROVIDERS } from "./queue-filters";

export interface DiscoveryEvidenceView {
  id: string;
  type: string;
  status: "validated" | "unvalidated" | "failed";
  sourceUrl: string | null;
  observedAt: string;
  summary: string | null;
}

export interface DiscoveryCandidateView {
  id: string;
  provider: AtsProvider;
  boardToken: string;
  region: "eu" | null;
  boardUrl: string;
  companyName: string | null;
  companyDomain: string | null;
  ownershipVerified: boolean;
  source: string;
  requiresAccessReview: boolean;
  status: "discovered" | "validating" | "verified" | "pending_review" | "rejected" | "registered" | "unsupported";
  extractionStrategy: string | null;
  statusReason: string | null;
  postingCount: number | null;
  firstDiscoveredAt: string;
  lastVerifiedAt: string | null;
  registeredBoardId: string | null;
  evidence: DiscoveryEvidenceView[];
  /** Related registered boards and other open candidates (lib/boards/overlaps.ts). */
  overlaps: CandidateOverlapView[];
}

export interface CandidateOverlapView {
  kind: OverlapKind;
  label: string;
  /** Set when the other source is a registered board (can be linked as the canonical source). */
  boardId: string | null;
  name: string;
  url: string;
}

export interface DiscoveryRunView {
  id: string;
  source: string;
  trigger: "manual" | "scheduled";
  status: "running" | "succeeded" | "partial" | "failed";
  startedAt: string;
  finishedAt: string | null;
  searchRequests: number;
  searchProvider: string | null;
  searchCredits: number;
  candidateUrls: number;
  uniqueCandidates: number;
  newCandidates: number;
  validated: number;
  registered: number;
  pendingReview: number;
  rejected: number;
  apiErrors: number;
  atsRequests: number;
  siteRequests: number;
  errorMessage: string | null;
}

export interface DiscoveryLinkView {
  id: string;
  employer: string;
  url: string | null;
  provider: string | null;
  reason: string;
  approvable: boolean;
}

export interface DiscoveryDashboard {
  counts: Record<DiscoveryCandidateView["status"], number> & { total: number; autoRegistered: number };
  runs: DiscoveryRunView[];
  nextRunAt: string | null;
  runRequested: boolean;
  scheduledEnabled: boolean;
  intervalHours: number;
  searchStatus: string | null;
  searchRequests24h: number;
  maxRequestsPerDay: number;
  tavilyCreditsThisMonth: number;
  maxCreditsPerMonth: number;
  candidates: DiscoveryCandidateView[];
  links: DiscoveryLinkView[];
  queue: DiscoveryQueueOptions & { total: number; pages: number; directoryCount: number; linkCount: number };
}

const iso = (d: Date) => d.toISOString();

function evidenceSummary(type: string, metadata: unknown): string | null {
  const m = (metadata ?? {}) as Record<string, unknown>;
  switch (type) {
    case "ats_board_response":
      return typeof m.postings === "number" ? `${m.postings} published posting${m.postings === 1 ? "" : "s"}${m.complete === false ? " (listing incomplete)" : ""}` : "Board confirmed by the provider";
    case "official_site_link":
    case "official_site_redirect":
      return Array.isArray(m.attempts) ? `Checked ${String(m.domain)}: ${(m.attempts as { url: string; result: string }[]).map((a) => `${a.url} → ${a.result}`).join("; ")}` : `Company site ${String(m.domain ?? "")}`;
    case "search_result":
      return typeof m.query === "string" ? `Search query: ${m.query}` : null;
    case "common_crawl":
      return `Common Crawl ${String(m.crawl ?? "")} ${String(m.timestamp ?? "")}`.trim();
    case "manual_review":
      if (typeof m.source_id === "string") return `Career manifest observation (${m.source_id})`;
      if (typeof m.accessBasis === "string" && typeof m.reviewer === "string") return `Access reviewed by ${m.reviewer}. ${m.accessBasis}`;
      return `${String(m.decision ?? "")}${m.reason ? `: ${String(m.reason)}` : ""}`;
    case "career_page_extraction":
      return `${typeof m.jobs === "number" ? `${m.jobs} job${m.jobs === 1 ? "" : "s"} extracted` : "Extraction attempted"}${m.strategy ? ` via ${String(m.strategy)}` : ""}${m.complete === true ? " (listing complete)" : m.complete === false ? " (listing not provably complete)" : ""}${Array.isArray(m.diagnostics) && m.diagnostics.length ? ` — ${String(m.diagnostics[0])}` : ""}`;
    case "routed_to_ats":
      return `Careers page leads to ${String(m.target ?? "a supported ATS board")}`;
    default:
      return null;
  }
}

const QUEUE_PAGE_SIZE = 20;
const manifestKey = (id: string) => `career_manifest|${id}`;
const catalogKeys = canadianCareerSources.map((source) => manifestKey(source.id));
const catalogUrls = [...new Set(canadianCareerSources.flatMap((source) => source.canonicalUrl ? [source.url, source.canonicalUrl] : [source.url]))];

function matchesCatalogQuery(source: (typeof canadianCareerSources)[number], query: string): boolean {
  return [source.employer, source.url, source.canonicalUrl, source.provider].some((value) => value?.toLowerCase().includes(query));
}

function toDiscoveryLink(source: (typeof canadianCareerSources)[number]): DiscoveryLinkView {
  const checked = checkSiteUrl(source.url);
  const approvable = !!directoryBoard(source);
  return {
    id: source.id,
    employer: source.employer,
    url: checked.ok ? checked.url.href : null,
    provider: source.provider === "unknown" ? null : source.provider,
    approvable,
    reason: approvable ? "Approve to add this source and schedule its first sync."
      : source.provider === "Workable" ? "ProRez has no Workable adapter."
      : source.reason,
  };
}

export async function loadDiscoveryDashboard(
  prisma: PrismaClient,
  env: Readonly<Record<string, string | undefined>> = process.env,
  queue: DiscoveryQueueOptions = { filter: "review", query: "", page: 1 },
): Promise<DiscoveryDashboard> {
  let config;
  try {
    config = discoveryConfigFromEnv(env);
  } catch {
    config = null;
  }
  const now = new Date();
  const statuses = QUEUE_FILTERS[queue.filter].statuses;
  const provider = queue.provider && (QUEUE_PROVIDERS as readonly string[]).includes(queue.provider) ? queue.provider : null;
  queue = { ...queue, provider };
  // Overlap index over the whole registry and open queue (hundreds of rows; identity columns only).
  const [boardIds, openIds] = await Promise.all([
    prisma.employerBoard.findMany({ select: { id: true, provider: true, boardToken: true, region: true, boardUrl: true, employerName: true } }),
    prisma.discoveryCandidate.findMany({ where: { status: { in: [...QUEUE_FILTERS.review.statuses] } }, select: { id: true, provider: true, boardToken: true, region: true, boardUrl: true, companyName: true } }),
  ]);
  const openSources = openIds.map((c) => ({ ...c, employerName: c.companyName }));
  const overlapsOf = (c: SourceIdentity & { id: string }): CandidateOverlapView[] => [
    ...findOverlaps(c, boardIds).map((o) => ({ kind: o.kind, label: OVERLAP_LABELS[o.kind], boardId: o.other.id, name: o.other.employerName, url: o.other.boardUrl })),
    ...findOverlaps(c, openSources, (o) => o.id === c.id).map((o) => ({ kind: o.kind, label: OVERLAP_LABELS[o.kind], boardId: null, name: o.other.companyName ?? o.other.boardToken, url: o.other.boardUrl })),
  ].filter((o) => o.kind !== "same_employer_distinct_board" || o.boardId === null).slice(0, 6);
  const overlapIds = queue.filter === "overlaps"
    ? openSources.filter((c) => findOverlaps(c, boardIds).some((o) => o.kind !== "same_employer_distinct_board") ||
        findOverlaps(c, openSources, (o) => o.id === c.id).some((o) => o.kind !== "same_employer_distinct_board")).map((c) => c.id)
    : null;
  const match = { contains: queue.query, mode: "insensitive" as const };
  const matchingSources = queue.query ? canadianCareerSources.filter((source) => matchesCatalogQuery(source, queue.query.toLowerCase())) : [];
  const where: Prisma.DiscoveryCandidateWhereInput = {
    ...(statuses.length ? { status: { in: statuses } } : {}),
    ...(provider ? { provider: provider as AtsProvider } : {}),
    ...(overlapIds ? { id: { in: overlapIds } } : {}),
    ...(queue.query ? { OR: [
      { companyName: match }, { boardUrl: match }, { boardToken: match }, { discoveredUrl: match },
      { evidence: { some: { dedupeKey: { in: matchingSources.map((source) => manifestKey(source.id)) } } } },
      { boardUrl: { in: matchingSources.map((source) => source.canonicalUrl ?? source.url) } },
    ] } : {}),
  };
  const [groups, autoRegistered, runs, schedule, used, monthlyCredits, candidateTotal, represented] = await Promise.all([
    prisma.discoveryCandidate.groupBy({ by: ["status"], _count: { _all: true } }),
    prisma.employerBoard.count({ where: { origin: "discovered" } }),
    prisma.discoveryRun.findMany({ orderBy: { startedAt: "desc" }, take: 5 }),
    prisma.discoverySchedule.findUnique({ where: { id: SCHEDULE_ID } }),
    searchRequestsLast24h(prisma, now),
    tavilyCreditsThisMonth(prisma, now),
    queue.filter === "links" ? Promise.resolve(0) : prisma.discoveryCandidate.count({ where }),
    prisma.discoveryCandidate.findMany({
      where: { OR: [
        { boardUrl: { in: catalogUrls } },
        { discoveredUrl: { in: catalogUrls } },
        { evidence: { some: { dedupeKey: { in: catalogKeys } } } },
      ] },
      select: { boardUrl: true, discoveredUrl: true, evidence: {
        where: { dedupeKey: { in: catalogKeys } }, select: { dedupeKey: true },
      } },
    }),
  ]);
  const observed = new Set(represented.flatMap((candidate) => candidate.evidence.map((evidence) => evidence.dedupeKey)));
  const queuedUrls = new Set(represented.flatMap((candidate) => [candidate.boardUrl, candidate.discoveredUrl]));
  const directoryEntries = canadianCareerSources.filter((source) => !observed.has(manifestKey(source.id)) &&
    !queuedUrls.has(source.url) && (!source.canonicalUrl || !queuedUrls.has(source.canonicalUrl)));
  const linkOnly = directoryEntries.filter((source) => !directoryBoard(source));
  const linkCount = linkOnly.length;
  const includeLinks = !provider && (queue.filter === "review" || queue.filter === "all" || queue.filter === "links");
  const links = includeLinks
    ? (queue.filter === "links" ? linkOnly : directoryEntries).filter((source) => !queue.query || matchesCatalogQuery(source, queue.query.toLowerCase()))
    : [];
  const total = candidateTotal + links.length;
  const pages = Math.max(1, Math.ceil(total / QUEUE_PAGE_SIZE));
  const page = Math.min(queue.page, pages);
  const offset = (page - 1) * QUEUE_PAGE_SIZE;
  const candidates = offset < candidateTotal ? await prisma.discoveryCandidate.findMany({
    where, orderBy: [{ updatedAt: "desc" }, { id: "asc" }],
    skip: offset, take: QUEUE_PAGE_SIZE,
    include: { evidence: { orderBy: { observedAt: "desc" }, take: 12 } },
  }) : [];
  const linkOffset = Math.max(0, offset - candidateTotal);
  const pageLinks = links.slice(linkOffset, linkOffset + QUEUE_PAGE_SIZE - candidates.length).map(toDiscoveryLink);
  const counts = { discovered: 0, validating: 0, verified: 0, pending_review: 0, rejected: 0, registered: 0, unsupported: 0, total: 0, autoRegistered };
  for (const g of groups) {
    counts[g.status] = g._count._all;
    counts.total += g._count._all;
  }
  return {
    counts,
    runs: runs.map((r) => ({
      ...r,
      startedAt: iso(r.startedAt),
      finishedAt: r.finishedAt ? iso(r.finishedAt) : null,
    })),
    nextRunAt: schedule?.nextRunAt ? iso(schedule.nextRunAt) : null,
    runRequested: !!schedule?.requestedAt,
    scheduledEnabled: config?.enabled ?? false,
    intervalHours: config?.intervalHours ?? 24,
    searchStatus: config ? searchUnavailableReason(config) : "Discovery settings are invalid; see the worker log.",
    searchRequests24h: used,
    maxRequestsPerDay: config?.maxRequestsPerDay ?? 0,
    tavilyCreditsThisMonth: monthlyCredits,
    maxCreditsPerMonth: config?.maxCreditsPerMonth ?? 0,
    queue: { ...queue, page, total, pages, directoryCount: directoryEntries.length, linkCount },
    links: pageLinks,
    candidates: candidates.map((c) => ({
        id: c.id,
        provider: c.provider as AtsProvider,
        boardToken: c.boardToken,
        region: c.region === "eu" ? "eu" : null,
        boardUrl: c.boardUrl,
        companyName: c.companyName,
        companyDomain: c.companyDomain,
        ownershipVerified: !!c.ownershipVerifiedAt,
        source: c.source,
        requiresAccessReview: isManifestCandidate(c.sourceConfig),
        status: c.status,
        extractionStrategy: c.extractionStrategy,
        statusReason: c.statusReason,
        postingCount: c.postingCount,
        firstDiscoveredAt: iso(c.firstDiscoveredAt),
        lastVerifiedAt: c.lastVerifiedAt ? iso(c.lastVerifiedAt) : null,
        registeredBoardId: c.registeredBoardId,
        evidence: c.evidence.map((e) => ({
          id: e.id,
          type: e.type,
          status: e.status,
          sourceUrl: e.sourceUrl,
          observedAt: iso(e.observedAt),
          summary: evidenceSummary(e.type, e.metadata),
        })),
        overlaps: c.status === "registered" || c.status === "rejected" ? [] : overlapsOf({ ...c, employerName: c.companyName }),
      })),
  };
}
