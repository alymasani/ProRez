/**
 * Discovery recall benchmark (C20): scores diagnoses of a reference sample of
 * opportunities found independently (initially LinkedIn jobs that link to
 * Workday). A measured sample, not proof of complete coverage; raw job counts
 * are deliberately not a metric.
 */
import { COVERAGE_REASONS, REASON_AREA, type CoverageDiagnosis, type CoverageReason } from "./diagnose";

export interface BenchmarkReference {
  employer: string;
  title: string;
  externalUrl: string;
  requisitionId?: string | null;
  locationText?: string | null;
  /** When the reference source showed it (ISO). */
  seenAt: string;
  /** Optional: when the employer posted it (ISO), for latency. */
  postedAt?: string | null;
  /** Owner-verified that the posting is open on the employer site at `seenAt`. */
  available?: boolean;
}

export interface BenchmarkRow { ref: BenchmarkReference; diagnosis: CoverageDiagnosis }

/** Discovered = ProRez holds the job, whatever happened downstream. */
const DISCOVERED: readonly CoverageReason[] = ["FOUND", "RECOMMENDATION_FILTERED", "INCORRECT_DEDUPLICATION", "INCORRECT_CLOSED_STATUS"];
const SITE_UNMONITORED: readonly CoverageReason[] = ["EMPLOYER_NOT_MONITORED", "CAREER_SITE_NOT_MONITORED", "ATS_ADAPTER_UNSUPPORTED"];

const rate = (n: number, d: number) => (d ? Math.round((n / d) * 1000) / 1000 : null);

export function scoreBenchmark(rows: readonly BenchmarkRow[]) {
  const usable = rows.filter((r) => r.ref.available !== false);
  const reasons = Object.fromEntries(COVERAGE_REASONS.map((c) => [c, 0])) as Record<CoverageReason, number>;
  for (const r of usable) reasons[r.diagnosis.reason]++;
  const byArea: Record<string, number> = {};
  for (const r of usable) byArea[REASON_AREA[r.diagnosis.reason]] = (byArea[REASON_AREA[r.diagnosis.reason]] ?? 0) + 1;

  const discovered = usable.filter((r) => DISCOVERED.includes(r.diagnosis.reason));
  const employers = new Map<string, boolean>();
  const sites = new Map<string, boolean>();
  for (const r of usable) {
    const emp = r.ref.employer.trim().toLowerCase();
    // An employer counts as covered when any of its sites is monitored (only CAREER_SITE_NOT_MONITORED proves that).
    const employerCovered = !["EMPLOYER_NOT_MONITORED", "ATS_ADAPTER_UNSUPPORTED"].includes(r.diagnosis.reason);
    employers.set(emp, (employers.get(emp) ?? false) || employerCovered);
    const site = r.diagnosis.provider && r.diagnosis.boardToken ? `${r.diagnosis.provider}:${r.diagnosis.boardToken}` : `unrecognized:${r.ref.externalUrl}`;
    sites.set(site, !SITE_UNMONITORED.includes(r.diagnosis.reason));
  }
  const monitored = usable.filter((r) => !SITE_UNMONITORED.includes(r.diagnosis.reason));
  const listedByMonitored = monitored.filter((r) => !["SOURCE_UNAVAILABLE", "PAGINATION_INCOMPLETE", "DISCOVERY_DELAY", "POSTING_NOT_AVAILABLE_ON_ATS", "UNKNOWN"].includes(r.diagnosis.reason));
  const ingested = listedByMonitored.filter((r) => DISCOVERED.includes(r.diagnosis.reason));
  const latencies = discovered
    .map((r) => (r.diagnosis.discoveredAt && r.ref.postedAt ? (r.diagnosis.discoveredAt.getTime() - Date.parse(r.ref.postedAt)) / 3_600_000 : null))
    .filter((h): h is number => h !== null && Number.isFinite(h))
    .sort((a, b) => a - b);
  const unavailableSites = new Set(usable.filter((r) => r.diagnosis.reason === "SOURCE_UNAVAILABLE").map((r) => `${r.diagnosis.provider}:${r.diagnosis.boardToken}`));
  const monitoredSites = new Set(monitored.map((r) => `${r.diagnosis.provider}:${r.diagnosis.boardToken}`));

  return {
    references: rows.length,
    scored: usable.length,
    excludedUnavailable: rows.length - usable.length,
    discoveryRecall: rate(discovered.length, usable.length),
    employerCoverage: rate([...employers.values()].filter(Boolean).length, employers.size),
    careerSiteCoverage: rate([...sites.values()].filter(Boolean).length, sites.size),
    /** Of postings a monitored, reachable site listed (or should have), how many became jobs. */
    ingestionSuccess: rate(ingested.length, listedByMonitored.length),
    incorrectFilteringRate: rate(reasons.SOURCE_FILTER_EXCLUDED + reasons.LOCATION_FILTER_EXCLUDED, usable.length),
    incorrectDeduplicationRate: rate(reasons.INCORRECT_DEDUPLICATION, discovered.length),
    recommendationFilteredRate: rate(reasons.RECOMMENDATION_FILTERED, discovered.length),
    /** References ProRez lacked: candidates for incremental relevant coverage. */
    incrementalOpportunities: usable.length - discovered.length,
    discoveryLatencyHours: latencies.length ? { median: latencies[Math.floor(latencies.length / 2)], max: latencies[latencies.length - 1], n: latencies.length } : null,
    sourceReliability: rate(monitoredSites.size - [...unavailableSites].filter((s) => monitoredSites.has(s)).length, monitoredSites.size),
    reasons,
    byArea,
  };
}
