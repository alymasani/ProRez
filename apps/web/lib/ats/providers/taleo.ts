/**
 * Oracle Taleo Enterprise career sections (Milestone 3E).
 *   Page:   GET  https://{tenant}.taleo.net/careersection/{section}/jobsearch.ftl  (gives the portal id)
 *   List:   POST https://{tenant}.taleo.net/careersection/rest/jobboard/searchjobs?lang=en&portal={id}
 *           → { requisitionList: [{ jobId, contestNo, column: [...] }], pagingData: { pageSize, totalCount } }
 *   Detail: GET  https://{tenant}.taleo.net/careersection/{section}/jobdetail.ftl?job={jobId}&lang=en
 *           → schema.org JobPosting JSON-LD (title, description, hiringOrganization…)
 * These are the endpoints the public career section uses. Only external,
 * unauthenticated career sections are read; robots.txt is checked first. The
 * list is paged; it is complete when every page up to `totalCount` is read
 * and the distinct requisitions reconcile. Taleo Business Edition
 * (tbe.taleo.net) is a different product and is not supported.
 * Column layouts are tenant-configured: the title is the "linked" column;
 * locations come from the detail page (JSON-LD, else the page's location block).
 */
import { decodeEntities, htmlToText } from "../html";
import { AtsError } from "../http";
import { extractJsonLd } from "../../careers/jsonld";
import { completeness, MALFORMED_REASON, type AtsAdapter, type ExtractionLimits, type ProviderPosting } from "../types";
import { CANADA_HINT, enrichmentOrder, getHtml, pause, siteFrom } from "./hosted";
import { expectObject, idString, isObject, published, timestamp } from "./util";

export const TALEO_DEFAULT_LIMITS: ExtractionLimits = { maxListingPages: 40, maxDetailPages: 40, maxRenders: 0, minIntervalMs: 400 };
const TOKEN = /^([a-z0-9][a-z0-9-]{0,62})\/([a-z0-9][a-z0-9._-]{0,80})$/;

/** Locations from the detail page's server-rendered state ("<SPAN class='text'>Edmonton</SPAN>"), when JSON-LD has none. */
export function taleoLocations(html: string): string[] {
  const m = /id="initialHistory"[^>]*value="([^"]*)"/.exec(html);
  if (!m) return [];
  const raw = decodeEntities(m[1]);
  const out = new Set<string>();
  for (const part of raw.split("!|!")) {
    let text = part;
    try {
      text = decodeURIComponent(part);
    } catch {
      /* keep raw */
    }
    for (const s of text.matchAll(/<SPAN class='text'[^>]*>([^<]{2,80})<\/SPAN>/gi)) {
      const v = s[1].replace(/\\:/g, ":").trim();
      if (!/^\(\d+\)$/.test(v) && !/various locations/i.test(v)) out.add(v);
    }
    // Taleo's standard "Country-Region-City" location values ("Canada-Ontario-Toronto").
    const std = /^(Canada|United States|USA|United Kingdom|Mexico|India|Australia|Germany|France|Ireland)-([A-Za-z .'À-ÿ]{2,40})(?:-([A-Za-z .'À-ÿ]{2,40}))?$/.exec(text.trim());
    if (std) out.add([std[3], std[2], std[1]].filter(Boolean).join(", "));
  }
  return [...out].slice(0, 10);
}

/** Description from the detail page's server-rendered state ("!*!"-prefixed HTML blocks), when JSON-LD is absent (seen live). */
export function taleoDescription(html: string): string {
  const m = /id="initialHistory"[^>]*value="([^"]*)"/.exec(html);
  if (!m) return "";
  const blocks: string[] = [];
  for (const part of decodeEntities(m[1]).split("!|!")) {
    let text = part;
    try {
      text = decodeURIComponent(part);
    } catch {
      /* keep raw */
    }
    if (text.startsWith("!*!")) blocks.push(text.slice(3).replace(/\\:/g, ":"));
  }
  // Taleo repeats some blocks (e.g. qualifications); keep the first occurrence.
  return htmlToText([...new Set(blocks)].join("\n")).slice(0, 60_000);
}

export const taleoAdapter: AtsAdapter = {
  provider: "taleo",
  documentation: "Public Taleo Enterprise career section (REST job board + JobPosting JSON-LD) — see docs/career-sources.md",
  async fetchPostings(boardToken, options) {
    const m = TOKEN.exec(boardToken);
    if (!m) throw new AtsError("invalid_board", "The Taleo career-section identifier is not valid.");
    const [, tenant, section] = m;
    const { transport, signal, timeoutMs } = options;
    if (!transport.postJson) throw new AtsError("blocked_host", "This transport cannot read Taleo career sections.");
    const site = siteFrom(options);
    const lim = { ...TALEO_DEFAULT_LIMITS, ...options.limits };
    const host = `https://${tenant}.taleo.net`;
    const startRequests = site.requests;
    let requests = 0;

    // The page also proves the section is public (and robots-permitted) before any REST call.
    const page = await getHtml(site, `${host}/careersection/${section}/jobsearch.ftl?lang=en`, "The Taleo career section", signal);
    const portal = /[?&;]portal=(\d{3,20})/.exec(page.html)?.[1] ?? /"portal"\s*:\s*"?(\d{3,20})/.exec(page.html)?.[1];
    if (!portal) throw new AtsError("invalid_response", "This Taleo career section does not expose its public job board.");
    if (/careerSectionUnAvailable|login\.jsf|requires you to sign in/i.test(page.html) && !/jobsearch/i.test(page.url)) {
      throw new AtsError("blocked_host", "This Taleo career section requires signing in.");
    }

    const byId = new Map<string, { id: string; title: string; contestNo: string | null; columns: string[] }>();
    let total: number | null = null;
    let malformed = 0;
    let truncated = false;
    let shortPage = false;
    for (let pageNo = 1; ; pageNo++) {
      if (pageNo > lim.maxListingPages) {
        truncated = true;
        break;
      }
      if (pageNo > 1) await pause(lim.minIntervalMs, signal);
      const data = expectObject(
        await transport.postJson(`${host}/careersection/rest/jobboard/searchjobs?lang=en&portal=${portal}`, {
          multilineEnabled: false,
          sortingSelection: { sortBySelectionParam: "3", ascendingSortingOrder: "false" },
          fieldData: { fields: { KEYWORD: "", LOCATION: "" }, valid: true },
          filterSelectionParam: { searchFilterSelections: [] },
          advancedSearchFiltersSelectionParam: { searchFilterSelections: [] },
          pageNo,
        }, { signal, timeoutMs, headers: { tz: "GMT-05:00" } }),
        "Taleo",
      );
      requests++;
      if (data.careerSectionUnAvailable === true) throw new AtsError("not_found", "This Taleo career section is unavailable.", 404);
      if (!Array.isArray(data.requisitionList) || !isObject(data.pagingData)) throw new AtsError("invalid_response", "Taleo response has no requisition list.");
      const pageSize = typeof data.pagingData.pageSize === "number" ? data.pagingData.pageSize : 25;
      if (typeof data.pagingData.totalCount === "number") total = data.pagingData.totalCount;
      for (const item of data.requisitionList) {
        const id = isObject(item) ? idString(item.jobId) : null;
        const cols = isObject(item) && Array.isArray(item.column) ? item.column.map((c) => (typeof c === "string" ? c : "")) : [];
        const linked = isObject(item) && typeof item.linkedColumn === "number" ? item.linkedColumn : 0;
        const title = (cols[linked] ?? "").trim();
        if (!id || !/^[A-Za-z0-9_-]{1,40}$/.test(id) || !title) {
          malformed++;
          continue;
        }
        if (!byId.has(id)) byId.set(id, { id, title, contestNo: isObject(item) ? idString(item.contestNo) : null, columns: cols.slice(0, 8) });
      }
      if (pageNo * pageSize >= (total ?? 0)) break;
      if (data.requisitionList.length < pageSize) {
        shortPage = true;
        break;
      }
    }

    // Details (description + locations), capped and prioritised.
    const items = [...byId.values()];
    const details = new Map<string, { description: string; locations: string[]; country: string | null; employment: string | null; date: string | null; org: string | null }>();
    let detailFailures = 0;
    for (const item of enrichmentOrder(items, options.enrichedPostingIds, (i) => CANADA_HINT.test(i.columns.join(" ")), (i) => i.title).slice(0, lim.maxDetailPages)) {
      await pause(lim.minIntervalMs, signal);
      try {
        const d = await getHtml(site, `${host}/careersection/${section}/jobdetail.ftl?job=${encodeURIComponent(item.id)}&lang=en`, "A Taleo job", signal);
        const ld = extractJsonLd(d.html, d.url).jobs[0];
        const fromLd = ld?.locations ?? [];
        details.set(item.id, {
          description: ld?.description || taleoDescription(d.html),
          locations: fromLd.length ? fromLd : taleoLocations(d.html),
          country: ld?.countries[0] ?? null,
          employment: ld?.employmentType ?? null,
          date: ld?.datePosted ?? null,
          org: ld?.hiringOrganization ?? null,
        });
      } catch (error) {
        if (error instanceof AtsError && (error.code === "cancelled" || error.code === "rate_limited")) throw error;
        detailFailures++;
      }
    }

    const postings: ProviderPosting[] = items.map((i) => {
      const d = details.get(i.id) ?? null;
      return {
        postingId: i.id,
        title: i.title,
        url: `${host}/careersection/${section}/jobdetail.ftl?job=${encodeURIComponent(i.id)}&lang=en`,
        descriptionText: d ? htmlToText(d.description) : "",
        descriptionFetched: d !== null,
        locationTexts: d?.locations ?? [],
        structuredLocations: d?.country ? [{ country: d.country, region: null, city: null, remote: null, hybrid: null }] : [],
        workplace: null,
        employmentType: d?.employment ?? null,
        department: null,
        ...published(d?.date ? timestamp(d.date) : null, "last_published"),
        metadata: { requisitionNumber: i.contestNo, columns: i.columns, hiringOrganization: d?.org ?? null },
      };
    });
    const warnings: string[] = [];
    if (detailFailures) warnings.push(`${detailFailures} Taleo job detail${detailFailures === 1 ? "" : "s"} could not be loaded; stored descriptions are kept.`);
    return {
      postings,
      warnings,
      requests: requests + (site.requests - startRequests),
      invalidItems: malformed,
      enrichmentDeferred: postings.filter((p) => !p.descriptionFetched).length,
      strategy: "provider_json",
      sourceCompanyName: [...details.values()].find((d) => d.org)?.org ?? null,
      ...completeness(
        MALFORMED_REASON(malformed),
        truncated && `Stopped listing after ${lim.maxListingPages} pages.`,
        shortPage && "Taleo returned a short page before the reported total.",
        total === null && "Taleo did not report a total.",
        total !== null && !truncated && !shortPage && malformed === 0 && byId.size !== total && `Taleo reported ${total} jobs but ${byId.size} distinct requisitions were listed.`,
      ),
    };
  },
};
