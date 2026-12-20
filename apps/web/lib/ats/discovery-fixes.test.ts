/**
 * C16 discovery fixes (Workday Canada facet past the 2,000 cap, qualifying-title
 * detail priority, bot-challenge classification). Offline: fake transports only.
 */
import { describe, expect, it } from "vitest";
import { workdayAdapter, workdayCanadaFacet } from "./providers/workday";
import { AtsError, createFetchTransport, isBotChallenge } from "./http";
import { nextSyncAfter, BOT_CHALLENGE_RETRY_MS } from "./schedule";
import { enrichmentOrder } from "./providers/hosted";
import { titleMayQualify } from "./classify";
import { normalizePosting } from "./normalize";
import { fakeWorkday, workdayDetail } from "../careers/__fixtures__/fake";

const BASE = "https://acme.wd3.myworkdayjobs.com/wday/cxs/acme/external";
const item = (title: string, i: number, loc = "Toronto, ON") => ({ title, externalPath: `/job/x/${title.replace(/\W+/g, "-")}_R${i}`, locationsText: loc, bulletFields: [`R${i}`] });
const listWd = (t: ReturnType<typeof fakeWorkday>, limits = {}, enriched?: Set<string>) =>
  workdayAdapter.fetchPostings("acme.wd3/external", { transport: t, enrichedPostingIds: enriched, limits: { minIntervalMs: 0, maxDetailPages: 0, ...limits } });

describe("C16 Workday: listings beyond Workday's 2,000 cap", () => {
  const usItems = Array.from({ length: 2000 }, (_, i) => item(`Senior Analyst ${i}`, i, "New York, NY"));
  const caInternBeyondCap = item("Software Developer Intern", 9001, "Toronto, ON");
  const caInternWaterloo = item("Software Developer Intern", 9002, "Waterloo, ON");
  const locFacets = [{ facetParameter: "locationMainGroup", values: [{ facetParameter: "locations", descriptor: "Locations", values: [
    { descriptor: "New York, NY", id: "us1", count: 2000 }, { descriptor: "Toronto, ON", id: "to1", count: 1 }, { descriptor: "Waterloo, ON", id: "wa1", count: 1 }, { descriptor: "Dallas, TX", id: "us2", count: 34 },
  ] }] }];

  it("lists the Canadian location facet when the full listing cannot be read completely, including postings past offset 2,000", async () => {
    const t = fakeWorkday({ [BASE]: { total: 2034, items: usItems, facets: locFacets, facetItems: { to1: [caInternBeyondCap], wa1: [caInternWaterloo] } } });
    const r = await listWd(t);
    expect(r.postings.map((p) => p.postingId)).toEqual(expect.arrayContaining(["software-developer-intern_r9001", "software-developer-intern_r9002"]));
    // One unfiltered page (20) + one filtered page: 22 postings, not 2,000.
    expect(t.calls.filter((c) => c.startsWith("POST"))).toHaveLength(2);
    expect(t.calls[1]).toContain(`"appliedFacets":{"locations":["to1","wa1"]}`);
    expect(r.complete).toBe(false); // a filtered listing never proves absences
    expect(r.incompleteReason).toMatch(/Canadian location filter/);
    expect(normalizePosting(r.postings.find((p) => p.postingId.endsWith("9001"))!, "Acme")).toMatchObject({ ok: true });
  });

  it("prefers a country facet; falls back to the full listing when nothing Canadian is offered; small boards are unchanged", async () => {
    const country = [{ facetParameter: "locationCountry", values: [{ descriptor: "United States of America", id: "usa", count: 2000 }, { descriptor: "Canada", id: "a30a87ed25634629aa6c3958aa2b91ea", count: 1 }] }, ...locFacets];
    expect(workdayCanadaFacet(country)).toEqual({ parameter: "locationCountry", ids: ["a30a87ed25634629aa6c3958aa2b91ea"], descriptors: ["Canada"] });
    expect(workdayCanadaFacet(locFacets)).toMatchObject({ parameter: "locations", ids: ["to1", "wa1"] });
    expect(workdayCanadaFacet([{ facetParameter: "locations", values: [{ descriptor: "Austin, TX", id: "x" }] }])).toBeNull();
    expect(workdayCanadaFacet([{ facetParameter: "jobFamilyGroup", values: [{ descriptor: "Toronto, ON", id: "x" }] }])).toBeNull(); // not a location facet
    expect(workdayCanadaFacet([{ facetParameter: "locations", values: [{ descriptor: "Toronto, ON", id: "bad id\"}" }] }])).toBeNull(); // unsafe ids ignored

    const none = fakeWorkday({ [BASE]: { total: 2000, items: usItems, facets: [] } });
    const r = await listWd(none);
    expect(r.postings).toHaveLength(2000);
    expect(r.incompleteReason).toMatch(/at most 2000/);

    const small = fakeWorkday({ [BASE]: { total: 2, items: [caInternBeyondCap, caInternWaterloo], facets: locFacets, facetItems: { to1: [] } } });
    const s = await listWd(small);
    expect(s).toMatchObject({ complete: true });
    expect(small.calls.filter((c) => c.startsWith("POST"))).toHaveLength(1);
  });

  it("reads past the first page of a filtered listing", async () => {
    const many = Array.from({ length: 45 }, (_, i) => item(`Developer Intern ${i}`, 100 + i));
    const t = fakeWorkday({ [BASE]: { total: 5000, items: usItems, facets: locFacets, facetItems: { to1: many } } });
    const r = await listWd(t);
    expect(r.postings.filter((p) => /intern/i.test(p.title))).toHaveLength(45);
  });
});

describe("C16 Workday: capped detail requests are not starved by postings that are always filtered", () => {
  it("qualifying titles get details first, even when many unqualified postings are not yet enriched", async () => {
    const senior = Array.from({ length: 70 }, (_, i) => item(`Senior Software Engineer ${i}`, i, "2 Locations"));
    const intern = item("Software Engineering Intern", 999, "2 Locations"); // listing gives no location: only the detail says Toronto
    const path = intern.externalPath;
    const t = fakeWorkday({ [BASE]: { total: 71, items: [...senior, intern], details: { [path]: workdayDetail({ title: intern.title, location: "Toronto, ON" }) } } });
    const r = await listWd(t, { maxDetailPages: 5 });
    expect(t.calls.filter((c) => c.startsWith("GET"))[0]).toBe(`GET ${BASE}${path}`);
    const p = r.postings.find((x) => x.postingId.endsWith("_r999"))!;
    expect(normalizePosting(p, "Acme")).toMatchObject({ ok: true });
  });

  it("identical titles with distinct requisitions stay distinct postings", async () => {
    const t = fakeWorkday({ [BASE]: { total: 2, items: [item("Software Developer Intern", 1), item("Software Developer Intern", 2)] } });
    const r = await listWd(t);
    expect(new Set(r.postings.map((p) => p.postingId)).size).toBe(2);
    expect(r.postings.map((p) => p.metadata?.requisitionId)).toEqual(["R1", "R2"]);
  });

  it("the shared hosted ordering puts qualifying titles first", () => {
    const items = [{ id: "a", t: "Senior Manager" }, { id: "b", t: "Data Intern" }, { id: "c", t: "Junior Developer" }];
    expect(enrichmentOrder(items, new Set(["c"]), () => false, (i) => i.t).map((i) => i.id)).toEqual(["b", "c", "a"]);
    expect(enrichmentOrder(items, undefined).map((i) => i.id)).toEqual(["a", "b", "c"]); // no titles: previous behaviour
    expect(titleMayQualify("Software Developer Co-op")).toBe(true);
    expect(titleMayQualify("Staff Engineer")).toBe(false);
  });
});

describe("C16 bot-protection challenges are reported, never retried as rate limits", () => {
  const headers = (h: Record<string, string>) => new Headers(h);
  it("recognises Cloudflare challenges", () => {
    expect(isBotChallenge(429, headers({ "cf-mitigated": "challenge", "content-type": "text/html" }))).toBe(true);
    expect(isBotChallenge(403, headers({ server: "cloudflare", "content-type": "text/html; charset=UTF-8" }))).toBe(true);
    expect(isBotChallenge(429, headers({ "content-type": "application/json" }))).toBe(false);
    expect(isBotChallenge(200, headers({ "cf-mitigated": "challenge" }))).toBe(false);
  });

  it("the transport maps a challenge to bot_challenge and a real 429 to rate_limited", async () => {
    const respond = (status: number, h: Record<string, string>) => (async () => new Response("<html>Just a moment</html>", { status, headers: h })) as unknown as typeof fetch;
    const challenged = createFetchTransport(respond(429, { "cf-mitigated": "challenge", "content-type": "text/html", server: "cloudflare" }));
    await expect(challenged.postJson!(`${BASE}/jobs`, {}, {})).rejects.toMatchObject({ code: "bot_challenge", status: 429 });
    const limited = createFetchTransport(respond(429, { "content-type": "application/json", "retry-after": "30" }));
    await expect(limited.getJson(`${BASE}/jobs`, {})).rejects.toMatchObject({ code: "rate_limited", retryAfterMs: 30_000 });
  });

  it("schedules a challenged board once a day instead of pausing or backing off for minutes", () => {
    const now = new Date("2026-12-18T00:00:00Z");
    const next = nextSyncAfter({ outcome: { status: "failed", errorCode: "bot_challenge" }, now, intervalMinutes: 360, consecutiveFailures: 1, enabled: true, isDemo: false, random: () => 0.5 });
    expect(next!.getTime() - now.getTime()).toBeGreaterThanOrEqual(BOT_CHALLENGE_RETRY_MS);
    const rl = nextSyncAfter({ outcome: { status: "failed", errorCode: "rate_limited" }, now, intervalMinutes: 360, consecutiveFailures: 1, enabled: true, isDemo: false, random: () => 0.5 });
    expect(rl!.getTime() - now.getTime()).toBeLessThan(BOT_CHALLENGE_RETRY_MS);
    expect(new AtsError("bot_challenge", "x").code).toBe("bot_challenge");
  });
});
