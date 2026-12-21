import { describe, expect, it } from "vitest";
import { classifyCoverage, predictFilters, titleOverlap, workdayTenant, type CoverageFacts, type CoverageReference } from "./diagnose";
import { scoreBenchmark } from "./benchmark";
import { recognizeAtsUrl } from "../../boards/board-url";

describe("C19 coverage diagnosis", () => {
  const url = "https://acme.wd3.myworkdayjobs.com/en-US/External/job/Toronto-ON/Software-Developer-Intern_R123";
  const seenAt = new Date("2026-12-18T12:00:00Z");
  const ref: CoverageReference = { externalUrl: url, title: "Software Developer Intern", company: "Acme", locationText: "Toronto, ON", seenAt };
  const facts = (over: Partial<CoverageFacts> = {}): CoverageFacts => ({ recognized: recognizeAtsUrl(url), adapterSupported: true, board: null, siblingBoards: [], candidate: null, job: null, lastRun: null, ...over });
  const board = (over: Partial<NonNullable<CoverageFacts["board"]>> = {}): NonNullable<CoverageFacts["board"]> => ({ id: "b", enabled: true, employerName: "Acme", lastSuccessAt: new Date("2026-12-18T18:00:00Z"), lastErrorCode: null, lastErrorMessage: null, lastCompleteSnapshotAt: null, ...over });
  const run = (over: Partial<NonNullable<CoverageFacts["lastRun"]>> = {}): NonNullable<CoverageFacts["lastRun"]> => ({ status: "succeeded", complete: true, startedAt: new Date("2026-12-18T18:00:00Z"), errorCode: null, entry: null, ...over });
  const job = (over: Partial<NonNullable<CoverageFacts["job"]>> = {}): NonNullable<CoverageFacts["job"]> => ({ id: "j", title: "Software Developer Intern", discoveryStatus: "discovered", closed: false, matchedProfiles: 1, evaluated: true, via: "ats_identity", ...over });
  const reason = (f: CoverageFacts, r: CoverageReference = ref) => classifyCoverage(r, f).reason;

  it("found, closed, merged and unrecommended jobs", () => {
    expect(reason(facts({ job: job() }))).toBe("FOUND");
    expect(reason(facts({ job: job({ closed: true }) }))).toBe("INCORRECT_CLOSED_STATUS");
    expect(reason(facts({ job: job({ title: "Senior Payroll Manager" }) }))).toBe("INCORRECT_DEDUPLICATION");
    expect(reason(facts({ job: job({ matchedProfiles: 0 }) }))).toBe("RECOMMENDATION_FILTERED");
    expect(reason(facts({ job: job({ matchedProfiles: 0, evaluated: false }) }))).toBe("FOUND");
  });

  it("missing employers, missing career sites and unsupported ATSs; proposals only for supported, unrejected sites", () => {
    const missing = classifyCoverage(ref, facts());
    expect(missing).toMatchObject({ reason: "EMPLOYER_NOT_MONITORED", proposeSource: true, provider: "workday", boardToken: "acme.wd3/external", postingId: "software-developer-intern_r123" });
    const site = classifyCoverage(ref, facts({ siblingBoards: [{ boardToken: "acme.wd3/students", employerName: "Acme" }] }));
    expect(site).toMatchObject({ reason: "CAREER_SITE_NOT_MONITORED", proposeSource: true });
    expect(site.detail).toMatch(/acme\.wd3\/students/);
    expect(classifyCoverage(ref, facts({ candidate: { status: "rejected", statusReason: "No such board" } }))).toMatchObject({ reason: "EMPLOYER_NOT_MONITORED", proposeSource: false });
    expect(reason(facts({ adapterSupported: false }))).toBe("ATS_ADAPTER_UNSUPPORTED");
    expect(reason(facts({ recognized: null }), { ...ref, externalUrl: "https://careers.example.com/apply/1" })).toBe("ATS_ADAPTER_UNSUPPORTED");
  });

  it("unavailable sources, recorded filters and failures, predicted filters, incomplete listings, delays and absences", () => {
    expect(reason(facts({ board: board({ lastErrorCode: "bot_challenge", lastSuccessAt: new Date("2026-12-05T00:00:00Z") }) }))).toBe("SOURCE_UNAVAILABLE");
    expect(reason(facts({ board: board({ enabled: false }) }))).toBe("SOURCE_UNAVAILABLE");
    expect(reason(facts({ board: board(), lastRun: run({ entry: { kind: "skipped", message: "No Canadian location" } }) }))).toBe("LOCATION_FILTER_EXCLUDED");
    expect(reason(facts({ board: board(), lastRun: run({ entry: { kind: "skipped", message: "Senior or leadership role" } }) }))).toBe("SOURCE_FILTER_EXCLUDED");
    expect(reason(facts({ board: board(), lastRun: run({ entry: { kind: "error", message: "deadlock" } }) }))).toBe("INGESTION_FAILED");
    const pred = classifyCoverage({ ...ref, title: "Principal Engineer" }, facts({ board: board(), lastRun: run() }));
    expect(pred).toMatchObject({ reason: "SOURCE_FILTER_EXCLUDED", predicted: true });
    expect(classifyCoverage({ ...ref, locationText: "Austin, TX" }, facts({ board: board(), lastRun: run() }))).toMatchObject({ reason: "LOCATION_FILTER_EXCLUDED", predicted: true });
    expect(reason(facts({ board: board({ lastErrorMessage: "Stopped listing after 100 pages of 20." }), lastRun: run({ complete: false, status: "partial", errorCode: "incomplete" }) }))).toBe("PAGINATION_INCOMPLETE");
    expect(reason(facts({ board: board({ lastSuccessAt: new Date("2026-12-18T06:00:00Z") }), lastRun: run({ complete: true }) }))).toBe("DISCOVERY_DELAY");
    expect(reason(facts({ board: board(), lastRun: run({ complete: true }) }))).toBe("POSTING_NOT_AVAILABLE_ON_ATS");
    expect(reason(facts({ board: board(), lastRun: run({ complete: null }) }))).toBe("UNKNOWN");
  });

  it("helpers: Workday tenants, title overlap, deterministic filter prediction", () => {
    expect(workdayTenant("acme.wd3/external")).toBe("acme");
    expect(workdayTenant("wd3.myworkdaysite/acme/careers")).toBe("acme");
    expect(workdayTenant("acme")).toBeNull();
    expect(titleOverlap("Software Developer Intern", "Intern, Software Developer")).toBe(1);
    expect(titleOverlap("Software Developer Intern", "Payroll Manager")).toBe(0);
    expect(predictFilters({ title: "Co-op Student, Firmware", locationText: "Ottawa, ON" })).toEqual({ employment: null, location: null });
    expect(predictFilters({ title: "Director of Sales", locationText: "Remote" }).employment).toMatch(/Senior/);
  });
});

describe("C20 recall benchmark scoring", () => {
  it("computes recall, coverage, filtering and dedup rates from diagnoses (not raw counts)", () => {
    const seenAt = "2026-12-18T12:00:00Z";
    const d = (reason: string, token: string, extra = {}) => ({
      reason, area: "found", detail: "", predicted: false, provider: "workday", boardToken: token, postingId: "p", jobId: null, proposeSource: false, ...extra,
    }) as unknown as ReturnType<typeof classifyCoverage>;
    const ref = (employer: string, available = true) => ({ employer, title: "Intern", externalUrl: "https://x.wd1.myworkdayjobs.com/s/job/a/b_R1", seenAt, postedAt: "2026-12-17T12:00:00Z", available });
    const m = scoreBenchmark([
      { ref: ref("A"), diagnosis: d("FOUND", "a.wd1/s", { discoveredAt: new Date("2026-12-17T18:00:00Z") }) },
      { ref: ref("A"), diagnosis: d("RECOMMENDATION_FILTERED", "a.wd1/s", { discoveredAt: new Date("2026-12-18T00:00:00Z") }) },
      { ref: ref("B"), diagnosis: d("SOURCE_UNAVAILABLE", "b.wd1/s") },
      { ref: ref("C"), diagnosis: d("EMPLOYER_NOT_MONITORED", "c.wd1/s") },
      { ref: ref("D"), diagnosis: d("CAREER_SITE_NOT_MONITORED", "d.wd1/students") },
      { ref: ref("E"), diagnosis: d("LOCATION_FILTER_EXCLUDED", "e.wd1/s") },
      { ref: ref("F", false), diagnosis: d("POSTING_NOT_AVAILABLE_ON_ATS", "f.wd1/s") },
    ]);
    expect(m).toMatchObject({ references: 7, scored: 6, excludedUnavailable: 1, discoveryRecall: 0.333, incrementalOpportunities: 4 });
    expect(m.employerCoverage).toBe(0.8); // A, B, D, E covered; C not
    expect(m.careerSiteCoverage).toBe(0.6); // a, b, e monitored of 5 sites
    expect(m.incorrectFilteringRate).toBe(0.167);
    expect(m.recommendationFilteredRate).toBe(0.5);
    expect(m.sourceReliability).toBe(0.667);
    expect(m.discoveryLatencyHours).toMatchObject({ n: 2, max: 12 });
    expect(m.byArea).toMatchObject({ found: 1, downstream: 2, source_coverage: 3 });
  });
});
