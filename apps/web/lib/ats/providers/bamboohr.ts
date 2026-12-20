/**
 * BambooHR public careers pages (Milestone 3E).
 *   List:   GET https://{tenant}.bamboohr.com/careers/list
 *           → { meta: { totalCount }, result: [{ id, jobOpeningName, departmentLabel,
 *               employmentStatusLabel, location: { city, state }, atsLocation, isRemote, locationType }] }
 *   Detail: GET https://{tenant}.bamboohr.com/careers/{id}/detail
 *           → { result: { jobOpening: { description (HTML), jobOpeningStatus, compensation,
 *               datePosted, location: { city, state, postalCode, addressCountry }, jobOpeningShareUrl } } }
 * These are the JSON endpoints of the public careers page (robots.txt allows
 * all), read through the SSRF-safe site fetcher. The list is not paginated:
 * the snapshot is complete when every item is readable and the count equals
 * `meta.totalCount`. Details are capped per sync; descriptions are enrichment.
 */
import { htmlToText } from "../html";
import { AtsError } from "../http";
import { completeness, MALFORMED_REASON, type AtsAdapter, type ExtractionLimits, type ProviderPosting } from "../types";
import { CANADA_HINT, enrichmentOrder, getJson, pause, siteFrom } from "./hosted";
import { idString, isObject, published, safeUrl, str, timestamp, type Json } from "./util";

export const BAMBOO_DEFAULT_LIMITS: ExtractionLimits = { maxListingPages: 1, maxDetailPages: 60, maxRenders: 0, minIntervalMs: 300 };
const TOKEN = /^[a-z0-9][a-z0-9-]{0,62}$/;

function place(loc: unknown): { text: string | null; country: string | null; region: string | null; city: string | null } {
  if (!isObject(loc)) return { text: null, country: null, region: null, city: null };
  const city = str(loc.city);
  const region = str(loc.state) ?? str(loc.province);
  const country = str(loc.addressCountry) ?? str(loc.country);
  const parts = [city, region, country].filter(Boolean);
  return { text: parts.length ? parts.join(", ") : null, country, region, city };
}

export const bambooHrAdapter: AtsAdapter = {
  provider: "bamboohr",
  documentation: "Public BambooHR careers page JSON ({tenant}.bamboohr.com/careers/list) — see docs/career-sources.md",
  async fetchPostings(boardToken, options) {
    if (!TOKEN.test(boardToken)) throw new AtsError("invalid_board", "The BambooHR company identifier is not valid.");
    const site = siteFrom(options);
    const lim = { ...BAMBOO_DEFAULT_LIMITS, ...options.limits };
    const base = `https://${boardToken}.bamboohr.com/careers`;
    const before = site.requests;
    const data = await getJson(site, `${base}/list`, "The BambooHR careers page", options.signal);
    if (!isObject(data) || !Array.isArray(data.result)) throw new AtsError("invalid_response", "BambooHR response has no result list.");
    const total = isObject(data.meta) && typeof data.meta.totalCount === "number" ? data.meta.totalCount : null;
    const items: { id: string; raw: Json }[] = [];
    let malformed = 0;
    for (const item of data.result) {
      const id = isObject(item) ? idString(item.id) : null;
      if (!isObject(item) || !id || !/^\d{1,12}$/.test(id) || !str(item.jobOpeningName)) {
        malformed++;
        continue;
      }
      items.push({ id, raw: item });
    }

    const details = new Map<string, Json>();
    let detailFailures = 0;
    const order = enrichmentOrder(items, options.enrichedPostingIds, (i) => CANADA_HINT.test(place(i.raw.location).text ?? "") || i.raw.isRemote === true, (i) => str(i.raw.jobOpeningName));
    for (const item of order.slice(0, lim.maxDetailPages)) {
      await pause(lim.minIntervalMs, options.signal);
      try {
        const d = await getJson(site, `${base}/${item.id}/detail`, "A BambooHR job", options.signal);
        const jo = isObject(d) && isObject(d.result) && isObject(d.result.jobOpening) ? d.result.jobOpening : null;
        if (jo) details.set(item.id, jo);
        else detailFailures++;
      } catch (error) {
        if (error instanceof AtsError && (error.code === "cancelled" || error.code === "rate_limited")) throw error;
        detailFailures++;
      }
    }

    const postings: ProviderPosting[] = items.map(({ id, raw }) => {
      const jo = details.get(id) ?? null;
      // A detail that says the opening is no longer open is reported, not imported as open.
      const loc = place(jo?.location ?? raw.location);
      const ats = place(raw.atsLocation);
      const remote = raw.isRemote === true || raw.locationType === "1";
      return {
        postingId: id,
        title: str(raw.jobOpeningName)!,
        url: (jo && safeUrl(jo.jobOpeningShareUrl)) ?? `${base}/${id}`,
        descriptionText: jo ? htmlToText(str(jo.description)) : "",
        descriptionFetched: jo !== null,
        locationTexts: [loc.text, ats.text, remote ? `Remote${loc.country ? `, ${loc.country}` : ""}` : null].filter((x): x is string => !!x),
        structuredLocations: loc.country || loc.region ? [{ country: loc.country, region: loc.region, city: loc.city, remote, hybrid: raw.locationType === "2" ? true : null }] : [],
        workplace: remote ? "remote" : raw.locationType === "2" ? "hybrid" : null,
        employmentType: str(raw.employmentStatusLabel) ?? (jo ? str(jo.employmentStatusLabel) : null),
        department: str(raw.departmentLabel),
        ...published(jo ? timestamp(jo.datePosted) : null, "last_published"),
        metadata: { status: jo ? str(jo.jobOpeningStatus) : null, compensation: jo ? str(jo.compensation) : null, locationType: str(raw.locationType) },
      };
    });
    const warnings: string[] = [];
    if (detailFailures) warnings.push(`${detailFailures} BambooHR job detail${detailFailures === 1 ? "" : "s"} could not be loaded; stored descriptions are kept.`);
    return {
      postings,
      warnings,
      requests: site.requests - before,
      invalidItems: malformed,
      enrichmentDeferred: postings.filter((p) => !p.descriptionFetched).length,
      strategy: "provider_json",
      ...completeness(
        MALFORMED_REASON(malformed),
        total === null && "BambooHR did not report a total, so the list cannot be proven complete.",
        total !== null && total !== data.result.length && `BambooHR reported ${total} openings but returned ${data.result.length}.`,
      ),
    };
  },
};
