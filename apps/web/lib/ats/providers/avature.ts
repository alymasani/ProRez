/**
 * Avature career portals (Milestone 3E). Token "{host}/{portal}" — on
 * *.avature.net or a company domain (custom domains are recognised only via
 * a careers page that links to the portal).
 *   List:   GET https://{host}/{portal}/SearchJobs/?jobOffset={n}   (public search page;
 *           job links JobDetail?jobId={id} or /JobDetail/{slug}/{id}; "{N} results")
 *   Detail: GET the JobDetail page (JSON-LD when present, else the portal's
 *           article/field layout: title, field--location, description)
 * No documented public listing API exists; the RSS feed (SearchJobs/feed/)
 * is capped at 20 items, so it is not used for enumeration. The snapshot is
 * complete only when the stated result count is found and every page up to
 * it was read. Some Avature hosts refuse automated TLS clients or show bot
 * challenges: reported as blocked, never bypassed.
 */
import { decodeEntities } from "../html";
import { AtsError } from "../http";
import { recognizeAtsUrl, recognizeAvaturePath } from "../../boards/board-url";
import { completeness, type AtsAdapter, type ExtractionLimits, type ProviderPosting } from "../types";
import { CANADA_HINT, enrichmentOrder, getHtml, isChallengePage, pause, siteFrom } from "./hosted";
import { extractPageJob, type ProfileFields } from "./hosted-pages";
import { published, timestamp } from "./util";
import { anchorText } from "../../careers/static";

export const AVATURE_DEFAULT_LIMITS: ExtractionLimits = { maxListingPages: 80, maxDetailPages: 40, maxRenders: 0, minIntervalMs: 500 };
const TOKEN = /^([a-z0-9][a-z0-9.-]{0,252})\/([A-Za-z0-9._-]+)$/;
export const AVATURE_PROFILE: ProfileFields = {
  description: [/\bclass="article article--details[^"]*"/i, /\bclass="[^"]*\bjob-description\b/i],
  title: [/\bclass="[^"]*\bjob-?title\b/i],
  location: [/\bclass="[^"]*\bfield--location\b[^"]*"[\s\S]{0,600}?class="[^"]*\barticle__content__view__field__value\b/i],
  metaTitle: true,
  allDescriptionSections: true,
};

/** Job links on a SearchJobs page, deduplicated by id. */
export function avatureJobLinks(html: string, pageUrl: string, token: string): Map<string, { url: string; title: string }> {
  const out = new Map<string, { url: string; title: string }>();
  for (const m of html.matchAll(/<a\b[^>]*href="([^"]*JobDetail[^"]*)"[^>]*>([\s\S]{0,600}?)<\/a>/gi)) {
    let abs: string;
    try {
      abs = new URL(decodeEntities(m[1]), pageUrl).toString();
    } catch {
      continue;
    }
    const r = recognizeAvaturePath(abs);
    if (!r || r.boardToken !== token || !r.postingId) continue;
    const title = anchorText(m[2]);
    const prev = out.get(r.postingId);
    if (!prev || (!prev.title && title)) out.set(r.postingId, { url: abs, title });
  }
  return out;
}

export function avatureResultCount(html: string): number | null {
  const m = /([\d][\d,.\s]{0,8})\s*(?:results?|jobs?|résultats|offres)\b/i.exec(html.replace(/<[^>]+>/g, " "));
  if (!m) return null;
  const n = Number(m[1].replace(/[^\d]/g, ""));
  return Number.isFinite(n) ? n : null;
}

export const avatureAdapter: AtsAdapter = {
  provider: "avature",
  documentation: "Public Avature career portal (SearchJobs + JobDetail pages) — see docs/career-sources.md",
  async fetchPostings(boardToken, options) {
    const m = TOKEN.exec(boardToken);
    if (!m) throw new AtsError("invalid_board", "The Avature portal identifier is not valid.");
    const site = siteFrom(options);
    const lim = { ...AVATURE_DEFAULT_LIMITS, ...options.limits };
    const before = site.requests;
    // Portals often redirect to a localised path (/careers → /en_US/careers): follow a redirect to the SAME portal.
    let base = `https://${boardToken}/SearchJobs/`;
    const probe = await site.fetchPage(`${base}?jobOffset=0`, options.signal);
    if (probe.ok && probe.html === null) {
      const target = recognizeAvaturePath(probe.atsRedirect) ?? recognizeAtsUrl(probe.atsRedirect);
      if (target?.provider === "avature" && target.boardToken === boardToken) {
        const u = new URL(probe.atsRedirect);
        base = `${u.origin}${u.pathname.replace(/\/?$/, "/")}`;
      }
    }

    const links = new Map<string, { url: string; title: string }>();
    let total: number | null = null;
    let truncated = false;
    let pageSize = 0;
    let gap = false;
    let pageFailed = false;
    for (let page = 0, offset = 0; ; page++) {
      if (page >= lim.maxListingPages) {
        truncated = true;
        break;
      }
      if (page > 0) await pause(lim.minIntervalMs, options.signal);
      let html: string;
      let url: string;
      try {
        ({ html, url } = await getHtml(site, `${base}?jobOffset=${offset}`, "The Avature career portal", options.signal));
      } catch (error) {
        // The first page decides whether the portal is readable; a later failure only ends enumeration.
        if (page === 0 || (error instanceof AtsError && error.code === "cancelled")) throw error;
        pageFailed = true;
        break;
      }
      if (page === 0) total = avatureResultCount(html);
      const found = avatureJobLinks(html, url, boardToken);
      const fresh = [...found.keys()].filter((id) => !links.has(id)).length;
      for (const [id, v] of found) if (!links.has(id)) links.set(id, v);
      if (page === 0) pageSize = found.size;
      if (found.size === 0 || fresh === 0) break;
      offset += found.size;
      if (total !== null && links.size >= total) break;
      if (found.size < pageSize) break; // last page
      if (pageSize > 0 && found.size !== pageSize) gap = true;
    }
    if (links.size === 0 && total !== 0) {
      throw new AtsError("invalid_response", "No job links were found on this Avature portal's search page.");
    }

    const items = [...links.entries()].map(([id, v]) => ({ id, ...v }));
    const pages = new Map<string, NonNullable<ReturnType<typeof extractPageJob>>>();
    let failures = 0;
    for (const item of enrichmentOrder(items, options.enrichedPostingIds, (i) => CANADA_HINT.test(i.title), (i) => i.title).slice(0, lim.maxDetailPages)) {
      await pause(lim.minIntervalMs, options.signal);
      const r = await site.fetchPage(item.url, options.signal);
      if (!r.ok || r.html === null || isChallengePage(r.html)) {
        failures++;
        continue;
      }
      const job = extractPageJob(r.html, r.finalUrl, AVATURE_PROFILE);
      if (job) pages.set(item.id, job);
      else failures++;
    }

    const postings: ProviderPosting[] = items
      .map((i) => {
        const p = pages.get(i.id);
        const title = p?.title ?? i.title;
        if (!title) return null;
        return {
          postingId: i.id,
          title,
          url: i.url,
          descriptionText: p?.description ?? "",
          descriptionFetched: !!p,
          locationTexts: p?.locations ?? [],
          structuredLocations: (p?.countries ?? []).map((country) => ({ country, region: null, city: null, remote: null, hybrid: null })),
          workplace: null,
          employmentType: p?.employmentType ?? null,
          department: null,
          ...published(p?.datePosted ? timestamp(p.datePosted) : null, "last_published"),
          metadata: { extraction: p?.source ?? "listing" },
        } satisfies ProviderPosting;
      })
      .filter((p): p is NonNullable<typeof p> => p !== null);
    const untitled = items.length - postings.length;
    const warnings = failures ? [`${failures} Avature job page${failures === 1 ? "" : "s"} could not be read.`] : [];
    return {
      postings,
      warnings,
      requests: site.requests - before,
      invalidItems: untitled,
      enrichmentDeferred: postings.filter((p) => p.descriptionFetched === false).length,
      strategy: "provider_feed",
      ...completeness(
        truncated && `Stopped after ${lim.maxListingPages} search pages.`,
        total === null && "The portal does not state a result count, so the listing cannot be proven complete.",
        total !== null && !truncated && links.size !== total && `The portal states ${total} results but ${links.size} distinct jobs were listed.`,
        gap && "Search pages had inconsistent sizes.",
        pageFailed && "A later search page could not be read.",
        untitled > 0 && `${untitled} listed jobs had no readable title.`,
      ),
    };
  },
};
