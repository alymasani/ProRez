/** Milestone 3E job-level revalidation: evidence classification and the freshness state machine. */
import { describe, expect, it } from "vitest";
import type { PageResult } from "../discovery/net";
import { fakeSite } from "./__fixtures__/fake";
import { classifyJobPage, DEFAULT_REVALIDATION_CONFIG as CFG, nextFreshness, providerStatusCheck, revalidationConfigFromEnv, type Check, type FreshnessState } from "./revalidate";

const now = new Date("2030-05-01T12:00:00Z");
const url = "https://acme.ca/careers/backend-intern";
const ok = (html: string, finalUrl = url): PageResult => ({ ok: true, url, finalUrl, status: 200, html, redirects: [] });
const fail = (failure: "http_error" | "timeout" | "robots_disallowed" | "network", message: string): PageResult => ({ ok: false, url, failure, message });
const classify = (r: PageResult, title = "Backend Developer Intern") => classifyJobPage({ result: r, title, sourceUrl: url, now });
const ld = (o: object) => `<script type="application/ld+json">${JSON.stringify({ "@type": "JobPosting", title: "Backend Developer Intern", url, ...o })}</script>`;

describe("classifyJobPage", () => {
  it("active evidence: JobPosting data or the title on its own page", () => {
    expect(classify(ok(`<html>${ld({ validThrough: "2030-12-31" })}</html>`))).toMatchObject({ outcome: "active", evidence: "jobposting_present" });
    expect(classify(ok("<main><h1>Backend Developer Intern</h1><p>Apply now</p></main>"))).toMatchObject({ outcome: "active", evidence: "title_present" });
  });

  it("strong closure: explicit messages, HTTP 410, clearly past validThrough", () => {
    expect(classify(ok("<main><h1>Backend Developer Intern</h1><p>This job is no longer accepting applications.</p></main>"))).toMatchObject({ outcome: "closure_signal", strength: "strong", evidence: "closed_message" });
    expect(classify(ok("<main><p>Cette offre n'est plus disponible.</p></main>"))).toMatchObject({ evidence: "closed_message" });
    expect(classify(fail("http_error", "HTTP 410 from acme.ca."))).toMatchObject({ outcome: "closure_signal", strength: "strong", evidence: "http_410" });
    expect(classify(ok(`<html>${ld({ validThrough: "2030-04-01" })}</html>`))).toMatchObject({ outcome: "closure_signal", evidence: "expired_valid_through" });
    // Same-day validThrough is not treated as expired (time zones, stale feeds).
    expect(classify(ok(`<html>${ld({ validThrough: "2030-05-01" })}</html>`)).outcome).toBe("active");
  });

  it("closure words in navigation or footer are ignored", () => {
    expect(classify(ok("<header><nav>Positions filled this year: 40</nav></header><footer>This position has been filled? Contact us.</footer><main><h1>Backend Developer Intern</h1></main>")).outcome).toBe("active");
  });

  it("weak closure: redirected to a page that no longer shows the job", () => {
    expect(classify(ok("<main><h1>All jobs</h1></main>", "https://acme.ca/careers"))).toMatchObject({ outcome: "closure_signal", strength: "weak", evidence: "redirect_to_listing" });
  });

  it("uncertainty, never closure: 404, 5xx, timeouts, network; blocked: robots, 403/429, bot challenges", () => {
    expect(classify(fail("http_error", "HTTP 404 from acme.ca."))).toMatchObject({ outcome: "ambiguous", evidence: "http_404" });
    expect(classify(fail("http_error", "HTTP 503 from acme.ca.")).outcome).toBe("ambiguous");
    expect(classify(fail("timeout", "No response within 10 s.")).outcome).toBe("ambiguous");
    expect(classify(fail("robots_disallowed", "robots.txt disallows /careers.")).outcome).toBe("blocked");
    expect(classify(fail("http_error", "HTTP 403 from acme.ca.")).outcome).toBe("blocked");
    expect(classify(ok("<html><head><title>Just a moment...</title></head></html>"))).toMatchObject({ outcome: "blocked", evidence: "bot_challenge" });
    expect(classify(ok("<main><h1>Something else</h1></main>")).outcome).toBe("ambiguous");
  });
});

describe("freshness state machine", () => {
  const start: FreshnessState = { freshness: "active", closureSignals: 0, firstClosureSignalAt: null, ambiguousChecks: 0 };
  const strong: Check = { outcome: "closure_signal", evidence: "closed_message", strength: "strong", httpStatus: null, detail: null };
  const weak: Check = { ...strong, evidence: "redirect_to_listing", strength: "weak" };
  const amb: Check = { outcome: "ambiguous", evidence: "http_404", strength: null, httpStatus: 404, detail: null };
  const active: Check = { outcome: "active", evidence: "title_present", strength: null, httpStatus: null, detail: null };
  const hours = (h: number) => new Date(now.getTime() + h * 3_600_000);
  const fixed = () => 0.5;

  it("first strong signal → suspected; an independent strong signal ≥ confirm gap later → confirmed (close)", () => {
    const a = nextFreshness(start, strong, now, CFG, fixed);
    expect(a).toMatchObject({ freshness: "suspected_closed", closureSignals: 1, close: false });
    const tooSoon = nextFreshness(a, strong, hours(2), CFG, fixed);
    expect(tooSoon).toMatchObject({ freshness: "suspected_closed", close: false });
    const b = nextFreshness(a, strong, hours(25), CFG, fixed);
    expect(b).toMatchObject({ freshness: "confirmed_closed", close: true });
  });

  it("weak signals and inconclusive checks never confirm a closure", () => {
    let s: FreshnessState = start;
    for (let i = 0; i < 10; i++) s = nextFreshness(s, weak, hours(i * 48), CFG, fixed);
    expect(s.freshness).toBe("suspected_closed");
    let u: FreshnessState = start;
    for (let i = 0; i < 20; i++) u = nextFreshness(u, amb, hours(i * 24), CFG, fixed);
    expect(u.freshness).toBe("uncertain");
    expect(nextFreshness(start, amb, now, CFG, fixed).freshness).toBe("active"); // one failure is not even uncertainty
  });

  it("active evidence restores active and reopens a revalidation closure", () => {
    const closed: FreshnessState = { freshness: "confirmed_closed", closureSignals: 2, firstClosureSignalAt: now, ambiguousChecks: 0 };
    expect(nextFreshness(closed, active, hours(300), CFG, fixed)).toMatchObject({ freshness: "active", reopen: true, closureSignals: 0 });
    expect(nextFreshness({ ...start, freshness: "suspected_closed", closureSignals: 1, firstClosureSignalAt: now }, active, hours(5), CFG, fixed)).toMatchObject({ freshness: "active", reopen: false });
  });

  it("schedules doubtful sightings sooner than active ones, and closed ones rarely", () => {
    const a = nextFreshness(start, active, now, CFG, fixed).nextCheckAt.getTime() - now.getTime();
    const s = nextFreshness(start, strong, now, CFG, fixed).nextCheckAt.getTime() - now.getTime();
    expect(s).toBeLessThan(a);
    expect(a).toBe(CFG.intervalHours * 3_600_000);
  });

  it("configuration is validated", () => {
    expect(revalidationConfigFromEnv({})).toMatchObject({ enabled: true, intervalHours: 72 });
    expect(revalidationConfigFromEnv({ PROREZ_REVALIDATION_ENABLED: "false" }).enabled).toBe(false);
    expect(() => revalidationConfigFromEnv({ PROREZ_REVALIDATION_INTERVAL_HOURS: "1" })).toThrow(/between 6 and 720/);
  });
});

describe("ATS-aware evidence (seen live, Milestone 3E)", () => {
  it("a job URL redirected to its own board root is a closure signal; ?error=true makes it strong", () => {
    const job = "https://job-boards.greenhouse.io/acme/jobs/123";
    const redirect = (to: string): PageResult => ({ ok: true, url: job, finalUrl: job, status: 302, html: null, redirects: [to], atsRedirect: to });
    expect(classifyJobPage({ result: redirect("https://job-boards.greenhouse.io/acme?error=true"), title: null, sourceUrl: job, now })).toMatchObject({ outcome: "closure_signal", strength: "strong", evidence: "ats_posting_not_found" });
    expect(classifyJobPage({ result: redirect("https://job-boards.greenhouse.io/acme"), title: null, sourceUrl: job, now })).toMatchObject({ strength: "weak", evidence: "redirect_to_board" });
    // A redirect to a different board is not evidence about this posting.
    expect(classifyJobPage({ result: redirect("https://job-boards.greenhouse.io/other"), title: null, sourceUrl: job, now }).outcome).toBe("ambiguous");
  });

  it("BambooHR job pages are client-side shells: the public detail JSON states the status", async () => {
    const site = fakeSite({
      "json:https://acme.bamboohr.com/careers/7/detail": JSON.stringify({ result: { jobOpening: { jobOpeningStatus: "Open" } } }),
      "json:https://acme.bamboohr.com/careers/8/detail": JSON.stringify({ result: { jobOpening: { jobOpeningStatus: "Filled" } } }),
    });
    expect(await providerStatusCheck(site, "https://acme.bamboohr.com/careers/7")).toMatchObject({ outcome: "active", evidence: "provider_status_open" });
    expect(await providerStatusCheck(site, "https://acme.bamboohr.com/careers/8")).toMatchObject({ outcome: "closure_signal", strength: "strong" });
    expect(await providerStatusCheck(site, "https://acme.bamboohr.com/careers/9")).toMatchObject({ outcome: "ambiguous" });
    expect(await providerStatusCheck(site, "https://acme.ca/careers/9")).toBeNull();
  });
});
