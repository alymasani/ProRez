/** Milestone 3E hosted ATS adapters: recognition, enumeration, details, completeness, refusals. No network. */
import { describe, expect, it } from "vitest";
import { fakeSite } from "../../careers/__fixtures__/fake";
import { canonicalBoardUrl, isTaleoHost, isValidBoardToken, recognizeAtsUrl, recognizeAvaturePath } from "../../boards/board-url";
import { detectPlatform } from "../../careers/platforms";
import { AtsError, assertAllowedUrl, type HttpTransport } from "../http";
import { normalizePosting } from "../normalize";
import { avatureAdapter, avatureResultCount } from "./avature";
import { bambooHrAdapter } from "./bamboohr";
import { isChallengePage } from "./hosted";
import { icimsAdapter } from "./icims";
import { parseRmkFeed, successFactorsAdapter, successFactorsJobId } from "./successfactors";
import { taleoAdapter, taleoDescription, taleoLocations } from "./taleo";

const DESC = "<p>You will build backend services during a 4-month co-op. Responsibilities: write tests and review code.</p><p>Qualifications: TypeScript coursework. Apply with your resume and transcript.</p>";
const noJson: HttpTransport = { getJson: async () => ({}) };
const page = (body: string, head = "") => `<!doctype html><html><head>${head}</head><body>${body}</body></html>`;

describe("hosted ATS URL recognition", () => {
  it("recognises tenants label by label and canonicalises", () => {
    expect(recognizeAtsUrl("https://Vendasta.bamboohr.com/careers/829?source=x")).toMatchObject({ provider: "bamboohr", boardToken: "vendasta", kind: "posting", postingId: "829", canonicalBoardUrl: "https://vendasta.bamboohr.com/careers" });
    expect(recognizeAtsUrl("https://acme.bamboohr.com/jobs/view.php?id=12")).toMatchObject({ provider: "bamboohr", postingId: "12" });
    expect(recognizeAtsUrl("https://edmonton.taleo.net/careersection/2/jobdetail.ftl?job=522882&lang=en")).toMatchObject({ provider: "taleo", boardToken: "edmonton/2", postingId: "522882", canonicalBoardUrl: "https://edmonton.taleo.net/careersection/2/jobsearch.ftl" });
    expect(recognizeAtsUrl("https://careers-acme.icims.com/jobs/1234/software-intern/job")).toMatchObject({ provider: "icims", boardToken: "careers-acme", postingId: "1234" });
    expect(recognizeAtsUrl("https://acme.avature.net/en_US/careers/JobDetail/Software-Intern/4711")).toMatchObject({ provider: "avature", boardToken: "acme.avature.net/careers", postingId: "4711", locale: "en_US" });
    expect(recognizeAvaturePath("https://recruitment.macquarie.com/en_US/careers/JobDetail?jobId=25144")).toMatchObject({ boardToken: "recruitment.macquarie.com/careers", postingId: "25144" });
    expect(recognizeAtsUrl("https://jea.taleo.net/careersection/jobdetail.ftl?job=1")).toBeNull(); // no section (seen live)
    for (const u of ["https://www.bamboohr.com/careers", "https://bamboohr.com.evil.io/careers", "https://acme.tbe.taleo.net/x", "https://tbe.taleo.net/careersection/x/jobsearch.ftl", "https://www.icims.com/jobs/1", "https://acme.icims.com.evil.io/jobs/1", "https://acme.avature.net/careers/About", "https://evil.com/careers/JobDetail/x/1"]) {
      expect(recognizeAtsUrl(u), u).toBeNull();
    }
    expect(isValidBoardToken("edmonton/2", "taleo")).toBe(true);
    expect(isValidBoardToken("edmonton", "taleo")).toBe(false);
    expect(canonicalBoardUrl("successfactors", "careers.example.ca")).toBe("https://careers.example.ca");
  });

  it("allows only Taleo tenant hosts on the JSON transport (POST search)", () => {
    expect(isTaleoHost("edmonton.taleo.net")).toBe(true);
    for (const h of ["taleo.net", "tbe.taleo.net", "a.b.taleo.net", "edmonton.taleo.net.evil.io"]) expect(isTaleoHost(h), h).toBe(false);
    expect(() => assertAllowedUrl("https://edmonton.taleo.net/careersection/rest/jobboard/searchjobs")).not.toThrow();
    expect(() => assertAllowedUrl("https://edmonton.taleo.net.evil.io/x")).toThrow();
  });

  it("detects SuccessFactors, Avature, iCIMS and BambooHR embeds from page content", () => {
    expect(detectPlatform(page('<link href="/platform/css/j2w/min/bootstrapV3.global.responsive.min.css"><div class="rmk-header"></div>'), "https://careers.example.ca/")).toMatchObject({ provider: "successfactors", boardToken: "careers.example.ca" });
    expect(detectPlatform(page('<script src="https://acme.bamboohr.com/js/embed.js" data-domain="acme.bamboohr.com"></script>'), "https://acme.ca/careers")).toMatchObject({ provider: "bamboohr", boardToken: "acme" });
    expect(detectPlatform(page('<iframe src="https://careers-acme.icims.com/jobs/search?ss=1&in_iframe=1"></iframe>'), "https://acme.ca/careers")).toMatchObject({ provider: "icims", boardToken: "careers-acme" });
    expect(detectPlatform(page('<a href="/en_US/careers/SearchJobs">Search jobs</a>'), "https://jobs.acme.ca/")).toMatchObject({ provider: "avature", boardToken: "jobs.acme.ca/careers" });
    expect(detectPlatform(page('<script src="https://jobs.acme.ca/platform/js/j2w/min/j2w.core.min.js"></script>'), "https://www.acme.ca/careers")).toMatchObject({ provider: "successfactors", boardToken: "jobs.acme.ca" });
    expect(detectPlatform(page("<h1>Careers</h1>"), "https://acme.ca/careers")).toBeNull();
  });
});

describe("BambooHR adapter", () => {
  const list = (items: unknown[], total = items.length) => JSON.stringify({ meta: { totalCount: total }, result: items });
  const item = (id: string, title: string, city = "Toronto", state = "Ontario") => ({ id, jobOpeningName: title, departmentLabel: "Engineering", employmentStatusLabel: "Intern", location: { city, state }, isRemote: null, locationType: "0" });
  const detail = (id: string) => JSON.stringify({ result: { jobOpening: { jobOpeningShareUrl: `https://acme.bamboohr.com/careers/${id}`, jobOpeningStatus: "Open", description: DESC, compensation: "$25/hr", datePosted: "2030-01-10", location: { city: "Toronto", state: "Ontario", addressCountry: "Canada" } } } });

  it("lists, enriches and reconciles with the stated total", async () => {
    const site = fakeSite({ "json:https://acme.bamboohr.com/careers/list": list([item("1", "Software Developer Co-op"), item("2", "Senior Staff Engineer")]), "json:https://acme.bamboohr.com/careers/1/detail": detail("1"), "json:https://acme.bamboohr.com/careers/2/detail": detail("2") });
    const r = await bambooHrAdapter.fetchPostings("acme", { transport: noJson, site, limits: { minIntervalMs: 0 } });
    expect(r).toMatchObject({ complete: true, strategy: "provider_json", invalidItems: 0, enrichmentDeferred: 0 });
    const co = r.postings.find((p) => p.postingId === "1")!;
    expect(co).toMatchObject({ url: "https://acme.bamboohr.com/careers/1", employmentType: "Intern", metadata: { compensation: "$25/hr", status: "Open" } });
    expect(normalizePosting(co, "Acme")).toMatchObject({ ok: true, job: { jobType: "co_op", locations: [{ city: "Toronto", province: "ON" }] } });
  });

  it("a total mismatch or malformed items make the snapshot incomplete; details are capped", async () => {
    const site = fakeSite({ "json:https://acme.bamboohr.com/careers/list": list([item("1", "Dev Intern"), { id: "x" }], 3) });
    const r = await bambooHrAdapter.fetchPostings("acme", { transport: noJson, site, limits: { minIntervalMs: 0, maxDetailPages: 0 } });
    expect(r).toMatchObject({ complete: false, invalidItems: 1, enrichmentDeferred: 1 });
    await expect(bambooHrAdapter.fetchPostings("acme", { transport: noJson, site: fakeSite({ "json:https://acme.bamboohr.com/careers/list": "{}" }) })).rejects.toMatchObject({ code: "invalid_response" });
    await expect(bambooHrAdapter.fetchPostings("acme", { transport: noJson, site: fakeSite({}) })).rejects.toMatchObject({ code: "not_found" });
    await expect(bambooHrAdapter.fetchPostings("acme", { transport: noJson, site: fakeSite({ "json:https://acme.bamboohr.com/careers/list": { failure: "robots_disallowed" } }) })).rejects.toMatchObject({ code: "blocked_host" });
  });
});

describe("Taleo adapter", () => {
  const rest = (pages: Record<number, unknown>): HttpTransport & { bodies: unknown[]; headers: unknown[] } => {
    const bodies: unknown[] = [];
    const headers: unknown[] = [];
    return {
      bodies,
      headers,
      getJson: async () => ({}),
      async postJson(url, body, options) {
        bodies.push(body);
        headers.push(options.headers);
        const p = pages[(body as { pageNo: number }).pageNo];
        if (p instanceof Error) throw p;
        return p ?? { requisitionList: [], pagingData: { pageSize: 2, totalCount: 0 } };
      },
    };
  };
  const req = (id: string, title: string) => ({ jobId: id, contestNo: `C${id}`, column: [title, "Permanent"], linkedColumn: 0 });
  const searchPage = fakeSite({
    "https://edm.taleo.net/careersection/2/jobsearch.ftl?lang=en": page('<form action="/careersection/rest/jobboard/searchjobs?lang=en&portal=101381138"></form>'),
    "https://edm.taleo.net/careersection/2/jobdetail.ftl?job=1&lang=en": page("", `<script type="application/ld+json">${JSON.stringify({ "@type": "JobPosting", title: "Software Developer Co-op", description: DESC, hiringOrganization: "City of Edm", jobLocation: [{ "@type": "Place", address: { addressLocality: "Edmonton", addressRegion: "AB", addressCountry: "CA" } }] })}</script>`),
  });

  it("pages through the REST job board, reads JSON-LD details and reconciles with totalCount", async () => {
    const t = rest({ 1: { requisitionList: [req("1", "Software Developer Co-op"), req("2", "Lifeguard")], pagingData: { pageSize: 2, totalCount: 3 } }, 2: { requisitionList: [req("3", "Analyst")], pagingData: { pageSize: 2, totalCount: 3 } } });
    const r = await taleoAdapter.fetchPostings("edm/2", { transport: { ...t, site: () => searchPage }, limits: { minIntervalMs: 0, maxDetailPages: 1 } });
    expect(r).toMatchObject({ complete: true, strategy: "provider_json", sourceCompanyName: "City of Edm" });
    expect(r.postings.map((p) => p.postingId)).toEqual(["1", "2", "3"]);
    expect(t.headers[0]).toEqual({ tz: "GMT-05:00" });
    expect(normalizePosting(r.postings[0], "City of Edmonton")).toMatchObject({ ok: true, job: { locations: [{ city: "Edmonton", province: "AB" }] } });
  });

  it("a short page or a missing portal id are reported (seen live: totals that do not reconcile)", async () => {
    const t = rest({ 1: { requisitionList: [req("1", "A")], pagingData: { pageSize: 2, totalCount: 3 } } });
    const r = await taleoAdapter.fetchPostings("edm/2", { transport: { ...t, site: () => searchPage }, limits: { minIntervalMs: 0, maxDetailPages: 0 } });
    expect(r.complete).toBe(false);
    expect(r.incompleteReason).toMatch(/short page/);
    const noPortal = fakeSite({ "https://edm.taleo.net/careersection/2/jobsearch.ftl?lang=en": page("<h1>Jobs</h1>") });
    await expect(taleoAdapter.fetchPostings("edm/2", { transport: { ...t, site: () => noPortal } })).rejects.toMatchObject({ code: "invalid_response" });
    await expect(taleoAdapter.fetchPostings("edm/2", { transport: { ...rest({ 1: new AtsError("rate_limited", "slow", 429) }), site: () => searchPage }, limits: { minIntervalMs: 0 } })).rejects.toMatchObject({ code: "rate_limited" });
  });

  it("reads the description from the detail page state when JSON-LD has none (seen live)", () => {
    const enc = encodeURIComponent("!*!<p>You will design bridges.</p>");
    expect(taleoDescription(`<input id="initialHistory" value="x!|!${enc}!|!${enc}!|!y">`)).toBe("You will design bridges.");
    expect(taleoDescription("<html></html>")).toBe("");
    expect(taleoLocations(`<input id="initialHistory" value="a!|!Canada-Ontario-Toronto!|!b">`)).toEqual(["Toronto, Ontario, Canada"]);
  });

  it("reads locations from the detail page state when JSON-LD has none", () => {
    expect(taleoLocations(`<input id="initialHistory" value="x!|!%3CSPAN class='text'%3EVarious Locations%3C/SPAN%3E%3CSPAN class='text'%3E(190)%3C/SPAN%3E%3CSPAN class='text'%3EEdmonton%3C/SPAN%3E">`)).toEqual(["Edmonton"]);
  });
});

describe("SuccessFactors adapter", () => {
  const job = (title: string, loc = "Toronto, ON, CA") => page(`<h1>${title}</h1><span class="jobGeoLocation">${loc}</span><span class="jobdescription">${DESC.repeat(2)}</span>`, `<meta property="og:title" content="${title}">`);

  it("enumerates job sitemaps, reads job pages, dedupes locales, and is never complete", async () => {
    const site = fakeSite({
      "xml:https://careers.example.ca/sitemap.xml": "<sitemapindex><sitemap><loc>https://careers.example.ca/en/jobs/sitemap.xml</loc></sitemap><sitemap><loc>https://careers.example.ca/fr/jobs/sitemap.xml</loc></sitemap></sitemapindex>",
      "xml:https://careers.example.ca/en/jobs/sitemap.xml": "<urlset><url><loc>https://careers.example.ca/job/Toronto-Software-Developer-Co-op/1234501/</loc></url><url><loc>https://careers.example.ca/about</loc></url></urlset>",
      "xml:https://careers.example.ca/fr/jobs/sitemap.xml": "<urlset><url><loc>https://careers.example.ca/job/Toronto-Developpeur/1234501/</loc></url></urlset>",
      "https://careers.example.ca/job/Toronto-Software-Developer-Co-op/1234501": job("Software Developer Co-op"),
    });
    const r = await successFactorsAdapter.fetchPostings("careers.example.ca", { transport: noJson, site, limits: { minIntervalMs: 0 } });
    expect(r).toMatchObject({ complete: false, strategy: "sitemap" });
    expect(r.postings).toHaveLength(1);
    expect(r.postings[0]).toMatchObject({ postingId: "1234501", title: "Software Developer Co-op", locationTexts: ["Toronto, ON, CA"] });
    expect(successFactorsJobId("https://careers.example.ca/en/jobs/744000163353600/slug/", "careers.example.ca")).toBe("744000163353600");
    expect(successFactorsJobId("https://other.ca/job/x/1234501/", "careers.example.ca")).toBeNull();
  });

  it("reads RMK RSS job feeds served as /sitemap.xml (seen live): full jobs without page requests", async () => {
    const feed = `<?xml version="1.0"?><rss version="2.0" xmlns:g="http://base.google.com/ns/1.0"><channel>
      <item><title>Software Developer Co-op (Toronto, ON, CA)</title><link>https://jobs.acme.ca/job/Toronto-Software-Developer-Co-op/1234501/</link><g:id>1234501</g:id><g:location>Toronto, ON, CA</g:location><g:employer>Acme</g:employer><description><![CDATA[${DESC.replace(/</g, "&lt;").replace(/>/g, "&gt;")}]]></description></item>
      <item><title>Elsewhere</title><link>https://evil.example/job/x/99/</link><g:id>99</g:id></item>
    </channel></rss>`;
    expect(parseRmkFeed("<urlset></urlset>", "jobs.acme.ca")).toBeNull();
    const jobs = parseRmkFeed(feed, "jobs.acme.ca")!;
    expect(jobs).toHaveLength(1);
    expect(jobs[0]).toMatchObject({ id: "1234501", title: "Software Developer Co-op", location: "Toronto, ON, CA", employer: "Acme" });
    const r = await successFactorsAdapter.fetchPostings("jobs.acme.ca", { transport: noJson, site: fakeSite({ "xml:https://jobs.acme.ca/sitemap.xml": feed }) });
    expect(r).toMatchObject({ complete: false, strategy: "provider_feed", sourceCompanyName: "Acme" });
    expect(normalizePosting(r.postings[0], "Acme")).toMatchObject({ ok: true, job: { jobType: "co_op" } });
  });

  it("bot challenges are reported as blocked, never bypassed", async () => {
    const challenge = page("<p>Checking your browser</p>", "<title>Just a moment...</title>");
    expect(isChallengePage(challenge)).toBe(true);
    const site = fakeSite({
      "xml:https://jobs.example.com/sitemap.xml": "<urlset><url><loc>https://jobs.example.com/job/x/1234501/</loc></url></urlset>",
      "https://jobs.example.com/job/x/1234501": challenge,
    });
    await expect(successFactorsAdapter.fetchPostings("jobs.example.com", { transport: noJson, site, limits: { minIntervalMs: 0 } })).rejects.toMatchObject({ code: "blocked_host" });
    await expect(successFactorsAdapter.fetchPostings("jobs.example.com", { transport: noJson, site: fakeSite({}) })).rejects.toMatchObject({ code: "not_found" });
  });
});

describe("Avature adapter", () => {
  const listing = (ids: number[], total: number) => page(`<div>${total} results</div>${ids.map((id) => `<a href="/en_US/careers/JobDetail?jobId=${id}">Software Developer Intern ${id}</a>`).join("")}`);
  const detail = (title: string) => page(`<h1>Acme Home Page</h1><article class="article article--details js_collapsible"><div>${DESC}</div></article><div class="article__content__view__field field--location"><div class="article__content__view__field__label">Location</div><div class="article__content__view__field__value">Toronto, ON</div></div>`, `<meta property="og:title" content="${title}">`);

  it("pages the public search by jobOffset, reads job pages, and reconciles with the stated count", async () => {
    const site = fakeSite({
      "https://jobs.acme.ca/careers/SearchJobs/?jobOffset=0": listing([1, 2], 3),
      "https://jobs.acme.ca/careers/SearchJobs/?jobOffset=2": listing([3], 3),
      "https://jobs.acme.ca/en_US/careers/JobDetail?jobId=1": detail("Software Developer Intern"),
    });
    const r = await avatureAdapter.fetchPostings("jobs.acme.ca/careers", { transport: noJson, site, limits: { minIntervalMs: 0, maxDetailPages: 1 } });
    expect(r).toMatchObject({ complete: true, strategy: "provider_feed" });
    expect(r.postings.map((p) => p.postingId)).toEqual(["1", "2", "3"]);
    expect(r.postings[0]).toMatchObject({ title: "Software Developer Intern", locationTexts: ["Toronto, ON"], descriptionFetched: true });
    expect(avatureResultCount("<span>1,234 results</span>")).toBe(1234);
  });

  it("without a stated count the listing is not provably complete", async () => {
    const site = fakeSite({ "https://jobs.acme.ca/careers/SearchJobs/?jobOffset=0": page('<a href="/careers/JobDetail/Dev/7">Developer Intern</a>') });
    expect((await avatureAdapter.fetchPostings("jobs.acme.ca/careers", { transport: noJson, site, limits: { minIntervalMs: 0, maxDetailPages: 0 } })).complete).toBe(false);
  });
});

describe("iCIMS adapter", () => {
  it("respects robots.txt disallow (the live default) before any request", async () => {
    const site = { ...fakeSite({}), allowed: async () => ({ ok: false as const, failure: "robots_disallowed" as const, message: "robots.txt disallows /jobs/search." }) };
    await expect(icimsAdapter.fetchPostings("careers-acme", { transport: noJson, site })).rejects.toThrow(/disallows automated access in robots\.txt/);
    expect(site.calls).toEqual([]);
  });

  it("reads a permitted portal conservatively and never claims completeness", async () => {
    const site = fakeSite({
      "https://careers-acme.icims.com/jobs/search?ss=1&in_iframe=1&pr=0": page('<a href="https://careers-acme.icims.com/jobs/1234/software-developer-co-op/job">Software Developer Co-op</a>'),
      "https://careers-acme.icims.com/jobs/1234/software-developer-co-op/job?in_iframe=1": page("", `<script type="application/ld+json">${JSON.stringify({ "@type": "JobPosting", title: "Software Developer Co-op", description: DESC, jobLocation: { address: { addressLocality: "Toronto", addressRegion: "ON", addressCountry: "CA" } } })}</script>`),
    });
    const r = await icimsAdapter.fetchPostings("careers-acme", { transport: noJson, site, limits: { minIntervalMs: 0 } });
    expect(r).toMatchObject({ complete: false });
    expect(r.postings.map((p) => p.postingId)).toEqual(["1234"]);
  });
});
