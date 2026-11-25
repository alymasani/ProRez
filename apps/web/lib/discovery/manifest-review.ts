import { z } from "zod";
import { normalizeManifestPosting } from "../ats/manifest-postings";
import { canadianLocationPriority } from "../jobs/location-priority";
import { manifestTransport } from "../ats/manifest-transport";
import { AtsError, type HttpTransport } from "../ats/http";
import { ATS_ADAPTERS } from "../ats/registry";
import { recognizeAtsUrl, type RecognizedAtsUrl } from "../boards/board-url";
import type { EvidenceInput } from "./candidates";
import { normalizedManifestUrl, type ManifestRow } from "./career-manifest";
import { isThirdPartyDomain, siteDomain } from "./links";
import { decodeEntities } from "../ats/html";
import { supportsManifestSync } from "./manifest-policy";
import { createSafeSiteFetcher, type SiteFetcher } from "./net";

const httpsUrl = z.string().max(2048).refine((value) => normalizedManifestUrl(value) !== null, "Expected a public HTTPS URL.");
const reviewBase = {
  sourceId: z.string().regex(/^[a-zA-Z0-9_-]{1,80}$/),
  reviewer: z.string().trim().min(1).max(120),
  reviewedAt: z.iso.datetime({ offset: true }),
  policyEvidenceUrls: z.array(httpsUrl).min(1).max(10),
  accessBasis: z.string().trim().min(12).max(1200),
};
export const approvedManifestReviewSchema = z.strictObject({
  ...reviewBase,
  access: z.literal("approved"),
  officialDomain: z.string().trim().regex(/^[\p{L}\p{N}.-]+$/u, "Enter a domain without https:// or a path.").max(253),
  officialCareersUrl: httpsUrl,
  canonicalBoardUrl: httpsUrl,
  minPollMinutes: z.number().int().min(360).max(10_080),
  maxRequestsPerSync: z.number().int().min(1).max(170),
});

const reviewSchema = z.discriminatedUnion("access", [
  z.strictObject({ ...reviewBase, access: z.literal("blocked") }),
  approvedManifestReviewSchema,
]);

type Review = z.infer<typeof reviewSchema>;

export function parseManifestReviews(input: string, now: Date): Map<string, Review> {
  const reviews = z.array(reviewSchema).max(5000).parse(JSON.parse(input));
  const map = new Map<string, Review>();
  for (const review of reviews) {
    if (map.has(review.sourceId)) throw new Error(`Duplicate review for ${review.sourceId}.`);
    if (new Date(review.reviewedAt) > now) throw new Error(`Review for ${review.sourceId} has a future timestamp.`);
    map.set(review.sourceId, review);
  }
  return map;
}

export interface ManifestApproval {
  board: RecognizedAtsUrl;
  companyDomain: string;
  minPollMinutes: number;
  maxRequestsPerSync: number;
  postingCount: number;
  evidence: EvidenceInput[];
}

export interface ManifestVerification {
  status: "approved" | "blocked_by_terms" | "ownership_missing" | "fetch_failed" | "no_eligible_jobs";
  reason: string;
  verifiedAt: string;
  officialDomain?: string;
  proofUrl?: string;
  proofType?: "official_site_link" | "official_site_redirect";
  redirects?: string[];
  livePostingCount?: number;
  eligibleJobs?: {
    postingId: string; url: string | null; title: string; jobType: string; geography: string; descriptionCharacters: number;
  }[];
  excluded?: Map<string, number>;
  retryAfterMs?: number;
}

function sameBoard(url: string, board: RecognizedAtsUrl): boolean {
  const checked = normalizedManifestUrl(url);
  const target = checked && recognizeAtsUrl(checked.href);
  return target?.canonicalBoardUrl === board.canonicalBoardUrl && target.region === board.region;
}

function ownerLink(html: string, baseUrl: string, board: RecognizedAtsUrl): boolean {
  const content = html.replace(/<!--[\s\S]*?-->|<(script|style|template)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, "");
  for (const [, element, attrs] of content.matchAll(/<(a|iframe)\s((?:"[^"]*"|'[^']*'|[^"'<>])*)>/gi)) {
    const needed = element.toLowerCase() === "a" ? "href" : "src";
    const attribute = [...attrs.matchAll(/([^\s=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>]+)))?/g)]
      .find(([, name]) => name.toLowerCase() === needed);
    const raw = attribute?.[2] ?? attribute?.[3] ?? attribute?.[4];
    if (!raw) continue;
    try {
      if (sameBoard(new URL(decodeEntities(raw), baseUrl).href, board)) return true;
    } catch {
      // Invalid outbound link.
    }
  }
  return false;
}

function geography(job: { locations: { city: string; province: string | null; arrangement: string }[] }): string {
  const priority = canadianLocationPriority(job);
  if (priority === 0) return "Calgary";
  if (priority === 1) {
    for (const city of ["Cochrane", "Edmonton"]) {
      if (job.locations.some((l) => l.province === "AB" && l.city.toLowerCase() === city.toLowerCase())) return city;
    }
    return "Other Alberta";
  }
  if (job.locations.some((l) => l.arrangement === "remote")) return "Canadian remote";
  return "Rest of Canada";
}

export async function verifyManifestRow(
  row: Pick<ManifestRow, "recognized"> & { source: Pick<NonNullable<ManifestRow["source"]>, "company_name"> | null },
  review: Review,
  deps: { transport: HttpTransport; now: Date; employerSite?: SiteFetcher; apiSite?: SiteFetcher },
): Promise<{ verification: ManifestVerification; approval?: ManifestApproval }> {
  const verifiedAt = deps.now.toISOString();
  const fail = (status: ManifestVerification["status"], reason: string, extra: Partial<ManifestVerification> = {}) =>
    ({ verification: { status, reason, verifiedAt, ...extra } });
  if (review.access === "blocked") return fail("blocked_by_terms", review.accessBasis);
  const board = row.recognized;
  const domainUrl = normalizedManifestUrl(`https://${review.officialDomain}`);
  const proof = normalizedManifestUrl(review.officialCareersUrl);
  if (!board || !supportsManifestSync(board.provider) || review.canonicalBoardUrl !== board.canonicalBoardUrl) {
    return fail("ownership_missing", "Review does not identify this exact supported board URL.");
  }
  const domain = domainUrl && siteDomain(domainUrl.hostname);
  // Use the reviewer's verified domain rather than the manifest's domain hint.
  const ownsHost = (host: string) => !!domain && (host === domain || host.endsWith(`.${domain}`));
  if (!domain || isThirdPartyDomain(domain) || !proof || !ownsHost(proof.hostname)) {
    return fail("ownership_missing", "The proof page is outside the verified employer domain.");
  }
  const fixtureSite = deps.transport.manifestApiSite ? deps.transport.site?.() : undefined;
  const site = deps.employerSite ?? fixtureSite ?? createSafeSiteFetcher({ allowHost: ownsHost, minIntervalMs: 1000, strictRobots: true });
  const signal = AbortSignal.timeout(90_000);
  const page = await site.fetchPage(proof.href, signal);
  if (!page.ok) return fail("fetch_failed", page.message, { officialDomain: domain });
  const final = normalizedManifestUrl(page.finalUrl);
  const redirects = page.redirects;
  const isRedirect = page.html === null;
  if (!final || !ownsHost(final.hostname) || redirects.slice(0, isRedirect ? -1 : undefined).some((url) => {
    const redirect = normalizedManifestUrl(url);
    return !redirect || !ownsHost(redirect.hostname);
  })) {
    return fail("ownership_missing", "Ownership proof crossed an unreviewed domain.", { officialDomain: domain, redirects });
  }
  const found = isRedirect ? sameBoard(page.atsRedirect, board) : ownerLink(page.html, page.finalUrl, board);
  if (!found) return fail("ownership_missing", "The verified employer page has no link or redirect to the exact ATS board.", { officialDomain: domain, redirects });
  const proofType = isRedirect ? "official_site_redirect" : "official_site_link";

  const evidence = { officialDomain: domain, proofUrl: page.finalUrl, proofType, redirects } satisfies Partial<ManifestVerification>;
  const adapter = ATS_ADAPTERS[board.provider];
  try {
    const result = await adapter.fetchPostings(board.boardToken, {
      transport: manifestTransport(deps.transport, review.maxRequestsPerSync, deps.apiSite),
      signal, region: board.region, includeCompensation: true,
    });
    if (!result.complete || result.enrichmentDeferred || result.postings.some((posting) => posting.descriptionFetched === false)) {
      return fail("fetch_failed", result.incompleteReason ?? result.warnings[0] ?? "The provider could not supply every posting description.", evidence);
    }
    const eligible: { priority: number; summary: NonNullable<ManifestVerification["eligibleJobs"]>[number] }[] = [];
    const excluded = new Map<string, number>();
    for (const posting of result.postings) {
      const normalized = normalizeManifestPosting(posting, row.source?.company_name ?? "");
      if (!normalized.ok) {
        excluded.set(normalized.reason, (excluded.get(normalized.reason) ?? 0) + 1);
        continue;
      }
      const job = normalized.job;
      eligible.push({
        priority: canadianLocationPriority(job),
        summary: {
          postingId: job.postingId, url: job.url, title: job.title, jobType: job.jobType,
          geography: geography(job), descriptionCharacters: job.description?.length ?? 0,
        },
      });
    }
    const live = { ...evidence, livePostingCount: result.postings.length, eligibleJobs: eligible.sort((a, b) => a.priority - b.priority).map((job) => job.summary), excluded };
    if (result.postings.length > 0 && eligible.length === 0) {
      return fail("no_eligible_jobs", "The live board currently has no Canadian early-career software posting with a usable description.", live);
    }
    return {
      verification: {
        ...live, verifiedAt, status: "approved",
        reason: result.postings.length === 0 ? "Employer-owned approved feed currently has an empty catalogue." : "Employer ownership, permitted access and live eligible postings confirmed.",
      },
      approval: {
        board, companyDomain: domain, minPollMinutes: review.minPollMinutes, maxRequestsPerSync: review.maxRequestsPerSync,
        postingCount: result.postings.length,
        evidence: [
          { type: proofType, status: "validated", sourceUrl: page.finalUrl, observedAt: deps.now, metadata: { domain, redirects, canonicalBoardUrl: board.canonicalBoardUrl } },
          { type: "ats_board_response", status: "validated", sourceUrl: board.canonicalBoardUrl, observedAt: deps.now, metadata: { postings: result.postings.length, eligibleCount: eligible.length } },
          {
            type: "manual_review", status: "validated", sourceUrl: review.policyEvidenceUrls[0], observedAt: deps.now,
            dedupeKey: "career_manifest|access_review",
            metadata: { ...review, providerDocumentation: adapter.documentation },
          },
        ],
      },
    };
  } catch (error) {
    if (!(error instanceof AtsError)) throw error;
    return fail("fetch_failed", error.message, { ...evidence, retryAfterMs: error.retryAfterMs ?? (error.status === 429 ? 60 * 60_000 : undefined) });
  }
}

export function approvedReviewsForRows(rows: ManifestRow[], reviews: ReadonlyMap<string, Review>) {
  return rows.filter((row): row is ManifestRow & { source: NonNullable<ManifestRow["source"]> } => {
    return row.source !== null && reviews.has(row.source.source_id) &&
      (row.disposition === "pending_evidence" || row.disposition === "policy_restricted" || row.disposition === "unsupported");
  }).sort((a, b) => b.source.integration_priority - a.source.integration_priority || a.row - b.row);
}
