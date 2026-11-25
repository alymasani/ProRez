import { describe, expect, it } from "vitest";
import { fakeTransport } from "../ats/__fixtures__/transport";
import { AtsError } from "../ats/http";
import { API, BOARD, NOW, approvalReview, fixtureSite, jobFixture, source } from "./__fixtures__/career-manifest";
import { classifyManifest, normalizedManifestUrl, parseCareerManifest } from "./career-manifest";
import { parseManifestReviews, verifyManifestRow } from "./manifest-review";

describe("career manifest intake", () => {
  it("reads both formats, including Unicode, empty nullable fields, quoted newlines and arrays", () => {
    const row = source({ company_name: "École, \"Lévis\"", notes: "No evidence\nObserve again", ats_provider: "future-provider" });
    const json = JSON.stringify({ manifest_version: "1.0", created_at: NOW.toISOString(), purpose: "", validation_policy: "", sources: [row] });
    expect(parseCareerManifest(json, "json")).toEqual([row]);
    const cells = Object.values(row).map((value) => (value === null ? "" : `"${String(Array.isArray(value) ? JSON.stringify(value) : value).replace(/"/g, '""')}"`));
    const csv = `\uFEFF${Object.keys(row).join(",")}\r\n${cells.join(",")}\r\n`;
    expect(parseCareerManifest(csv, "csv")).toEqual([row]);
    expect(classifyManifest([row])[0]).toMatchObject({ disposition: "pending_evidence", recognized: { provider: "greenhouse" } });
  });

  it("validates complete rows, URL hints, raw paths and distinct employers", () => {
    const rows = classifyManifest([
      source(),
      source({ source_id: "same-board", careers_url: "https://boards.greenhouse.io/%6Danifestfixture/jobs/2?utm_source=tracking" }),
      source({ source_id: "another", company_name: "Manifest Fixture", careers_url: `${BOARD}-students` }),
      source({ source_id: "link-only", careers_url: "https://www.indeed.com/jobs", source_type: "aggregator_or_directory" }),
      source({ source_id: "private", careers_url: "https://127.0.0.1/" }),
      source({ source_id: "evidence", ownership_evidence_url: "https://example.net:8443/" }),
      source({ source_id: "long", notes: "x".repeat(2001) }),
      source({ careers_url: `${BOARD}-other` }),
      source({ source_id: "wd", careers_url: "https://tenant.wd1.myworkdayjobs.com/en-US/Students" }),
    ]);
    expect(rows.map((r) => r.disposition)).toEqual(["pending_evidence", "duplicate", "pending_evidence", "policy_restricted", "bad_url", "bad_url", "parse_failed", "parse_failed", "unsupported"]);
    expect(rows[1]).toMatchObject({ duplicateOf: 1, recognized: { canonicalBoardUrl: BOARD } });
    expect(normalizedManifestUrl("https://École.ca/Careers/?site=Students&utm_campaign=x#openings")?.href).toBe("https://xn--cole-9oa.ca/Careers/?site=Students");
    for (const url of ["http://example.net/", "https://a@example.net/", "https://[::1]/", "https://2130706433/", "https://wrong.local/", "https://example.net/%xy", "https:example.net"]) {
      expect(normalizedManifestUrl(url)).toBeNull();
    }
  });
});

describe("career manifest live stages using fixtures", () => {
  const row = classifyManifest([source()])[0];
  const check = (responses: Record<string, unknown>, html?: string) => {
    const { transport, requested } = fakeTransport(responses);
    return {
      requested,
      result: verifyManifestRow(row, approvalReview, { transport, now: NOW, employerSite: fixtureSite(html), apiSite: fixtureSite() }),
    };
  };

  it("never calls the provider for a third-party embed lookalike or cross-domain redirect", async () => {
    const mismatch = check({}, `<a data-href="${BOARD}" title=' href="${BOARD}" '>directory link</a><!-- <a href="${BOARD}">ignored</a> -->`);
    expect((await mismatch.result).verification.status).toBe("ownership_missing");
    expect(mismatch.requested).toEqual([]);
    const { transport, requested } = fakeTransport({});
    const site = fixtureSite();
    site.fetchPage = async (url) => ({ url, ok: true, finalUrl: url, status: 302, html: null, atsRedirect: BOARD, redirects: ["https://unreviewed.ca/careers", BOARD] });
    const result = await verifyManifestRow(row, approvalReview, { transport, now: NOW, employerSite: site, apiSite: fixtureSite() });
    expect(result.verification.status).toBe("ownership_missing");
    expect(requested).toEqual([]);
  });

  it("ranks Canadian coverage and excludes US collisions, senior roles and nonsoftware roles", async () => {
    const { result } = check({ [API]: { jobs: [
      jobFixture(1, "Software Engineer Intern", "Remote - Canada"),
      jobFixture(2, "Software Engineer Intern", "Vancouver, WA"),
      jobFixture(3, "Software Developer Co-op", "Calgary, Alberta"),
      jobFixture(4, "Software Developer Co-op", "Cochrane, AB"),
      jobFixture(5, "Senior Software Engineer Intern", "Calgary, AB"),
      jobFixture(6, "Mechanical Engineering Intern", "Edmonton, AB", "Inspect and repair passenger vehicles. ".repeat(20)),
      jobFixture(7, "Firmware Engineer Intern", "Edmonton, AB"),
      jobFixture(8, "Software Engineer Intern", "Remote"),
      jobFixture(9, "Software Engineer Intern", "Calgary, AB", ""),
    ] } });
    const output = await result;
    expect(output.approval).toMatchObject({ companyDomain: "manifest-fixture.ca", postingCount: 9 });
    expect(output.verification.eligibleJobs?.map((job) => job.geography)).toEqual(["Calgary", "Cochrane", "Edmonton", "Canadian remote"]);
    expect(output.verification.excluded?.size).toBeGreaterThanOrEqual(4);
  });

  it("distinguishes empty, malformed, no eligible roles and throttled feeds", async () => {
    expect((await check({ [API]: { jobs: [] } }).result).verification.status).toBe("approved");
    expect((await check({ [API]: { jobs: [{}] } }).result).verification.status).toBe("fetch_failed");
    expect((await check({ [API]: { jobs: [jobFixture(1, "Staff Developer")] } }).result).verification.status).toBe("no_eligible_jobs");
    const outcome = await check({ [API]: () => { throw new AtsError("rate_limited", "Too many requests", 429, 9_000); } }).result;
    expect(outcome.verification).toMatchObject({ status: "fetch_failed", retryAfterMs: 9_000 });
  });

  it("refuses an explicitly blocked review without fetching its proof or feed", async () => {
    const [review] = parseManifestReviews(JSON.stringify([{
      sourceId: source().source_id, reviewer: "Fixture", reviewedAt: NOW.toISOString(), access: "blocked",
      accessBasis: "Employer does not authorize scheduled polling.",
      policyEvidenceUrls: ["https://manifest-fixture.ca/policy"],
    }]), NOW).values();
    const site = fixtureSite();
    site.fetchPage = async () => { throw new Error("Forbidden request"); };
    const result = await verifyManifestRow(row, review, { transport: fakeTransport({}).transport, now: NOW, employerSite: site });
    expect(result.verification.status).toBe("blocked_by_terms");
  });
});
