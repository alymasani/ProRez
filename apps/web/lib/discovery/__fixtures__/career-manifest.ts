import type { CareerSource } from "../career-manifest";
import type { SiteFetcher } from "../net";

export const PROOF = "https://manifest-fixture.ca/careers";
export const BOARD = "https://job-boards.greenhouse.io/manifestfixture";
export const API = "https://boards-api.greenhouse.io/v1/boards/manifestfixture/jobs?content=true";
export const NOW = new Date("2026-11-23T20:00:00Z");

export function source(overrides: Partial<CareerSource> = {}): CareerSource {
  return {
    source_id: "fixture-greenhouse",
    company_name: "Manifest Fixture",
    official_domain: null,
    official_website: null,
    careers_url: BOARD,
    source_type: "ats_board",
    ats_provider: "Greenhouse",
    board_identifier: null,
    career_site_identifier: null,
    geographic_scope: ["Canada", "Calgary"],
    geographic_relevance: "Calgary employers",
    role_categories: ["software_engineering", "firmware"],
    role_relevance_assessment: "",
    early_career_relevance: "",
    integration_strategy: "",
    verification_status: "directory_observed",
    current_job_evidence: "",
    job_evidence_url: null,
    source_evidence_url: "https://directory.invalid-for-testing.com/boards",
    ownership_evidence_url: null,
    discovery_timestamp: NOW.toISOString(),
    last_verification_timestamp: null,
    integration_priority: 100,
    technical_limitations: "",
    notes: "",
    ...overrides,
  };
}

export const approvalReview = {
  sourceId: source().source_id, access: "approved" as const, reviewer: "Fixture reviewer", reviewedAt: NOW.toISOString(),
  accessBasis: "Synthetic test approval for read-only API and employer proof page.",
  policyEvidenceUrls: ["https://manifest-fixture.ca/fixture-policy"],
  officialDomain: "manifest-fixture.ca", officialCareersUrl: PROOF, canonicalBoardUrl: BOARD,
  minPollMinutes: 1440, maxRequestsPerSync: 2,
};

export function fixtureSite(html: string = `<a href="${BOARD}">Open roles</a>`): SiteFetcher {
  return {
    requests: 0,
    fetchPage: async (url) => ({ ok: true, url, finalUrl: url, status: 200, html, redirects: [] }),
    allowed: async () => ({ ok: true }),
  };
}

export const DESCRIPTION = [
  "<h2>Responsibilities:</h2><ul><li>Build software and maintain automated tests for our Canadian products.</li>",
  "<li>Write production code, design APIs, and document changes with our team.</li></ul>",
  "<h2>Qualifications:</h2><ul><li>Currently enrolled in a software engineering degree and eligible for the work term.</li>",
  "<li>Experience in JavaScript or Python through coursework and the ability to debug a shared application.</li></ul>",
].join("");

export function jobFixture(id: number, title = "Software Developer Co-op", location = "Calgary, AB", content = DESCRIPTION) {
  return { id, title, content, location: { name: location }, absolute_url: `${BOARD}/jobs/${id}` };
}
