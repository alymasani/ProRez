import { describe, expect, it } from "vitest";
import { auditQueue, type AuditCandidate } from "./audit";

const now = new Date("2030-01-31T00:00:00Z");
let n = 0;
const cand = (provider: string, boardToken: string, boardUrl: string, over: Partial<AuditCandidate> = {}): AuditCandidate => ({
  id: `c${String(++n).padStart(3, "0")}`, provider, boardToken, boardUrl, region: null, status: "pending_review", statusReason: null,
  companyName: null, source: "search", attempts: 0, ownershipVerifiedAt: null, boardVerifiedAt: null, lastDiscoveredAt: now, manifest: false, ...over,
});

describe("needs-attention audit", () => {
  it("gives every item exactly one category and the counts sum to the total", () => {
    const boards = [{ id: "b1", provider: "ashby", boardToken: "jobber", region: null, boardUrl: "https://jobs.ashbyhq.com/jobber", employerName: "Jobber" }];
    const open = [
      cand("company_site", "acme.ca/careers", "https://acme.ca/careers", { status: "unsupported", companyName: "Acme" }),
      cand("company_site", "acme.ca/students", "https://acme.ca/students", { status: "unsupported", companyName: "Acme Students" }),
      cand("company_site", "getjobber.com/careers", "https://getjobber.com/careers", { status: "unsupported", companyName: "Jobber" }),
      cand("lever", "verified", "https://jobs.lever.co/verified", { status: "verified" }),
      cand("lever", "own", "https://jobs.lever.co/own", { boardVerifiedAt: now }),
      cand("lever", "man", "https://jobs.lever.co/man", { manifest: true }),
      cand("lever", "new", "https://jobs.lever.co/new", { status: "discovered" }),
      cand("lever", "old", "https://jobs.lever.co/old", { status: "discovered", lastDiscoveredAt: new Date("2029-12-01T00:00:00Z") }),
      cand("company_site", "localhost/jobs", "http://localhost/jobs", { status: "unsupported" }),
    ];
    const r = auditQueue(boards, open, [{ id: "d1", employer: "Dir", approvable: false }, { id: "d2", employer: "Dir2", approvable: true }], now);
    expect(r.total).toBe(11);
    expect(Object.values(r.primary).reduce((a, b) => a + b, 0)).toBe(r.total);
    expect(r.primary).toMatchObject({
      unsupported_source: 1, probable_duplicate: 1, cross_provider_overlap: 1, verified_awaiting_registration: 1,
      ownership_pending: 1, manifest_access_review: 1, awaiting_validation: 1, stale_unvalidated: 1, invalid_url: 1,
      directory_link_only: 1, directory_approvable: 1, already_registered: 0, confirmed_duplicate: 0,
    });
    expect(r.overlapFlags.probable_duplicate).toBe(1);
    expect(r.boards.duplicates).toEqual([]);
  });
});
