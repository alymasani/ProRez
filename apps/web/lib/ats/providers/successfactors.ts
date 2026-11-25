/**
 * SAP SuccessFactors Recruiting Marketing (RMK) career sites (Milestone 3E).
 * They run on company domains (careers.example.com, jobs.example.com) and
 * are identified from page markers (lib/careers/platforms.ts). Token = host.
 *
 *   Enumeration: the site's public job sitemap (/sitemap.xml, or a per-locale
 *                /{lang}/jobs/sitemap.xml index) → job pages /job/{slug}/{id}/ or /{lang}/jobs/{id}/{slug}/
 *   Detail:      the public job page (JSON-LD when present, else the RMK job
 *                layout: jobTitle / jobdescription / jobGeoLocation markers)
 * There is no documented public listing API (the OData recruiting APIs need
 * authorisation and are not used). Sitemaps may lag, so a snapshot is NEVER
 * treated as complete: absent jobs are not expired by syncs; job-level
 * revalidation (lib/careers/revalidate.ts) handles closures instead.
 * Sites behind bot challenges (e.g. Cloudflare "Just a moment") are reported
 * as blocked, never bypassed.
 */
import { parseSitemap } from "../../careers/sitemap";
import { AtsError } from "../http";
import type { AtsAdapter, ExtractionLimits, ProviderPosting } from "../types";
import { CANADA_HINT, enrichmentOrder, getXml, isChallengePage, pause, siteFrom } from "./hosted";
import { extractPageJob, type ProfileFields } from "./hosted-pages";
import { published, timestamp } from "./util";
import { decodeEntities, htmlToText } from "../html";

export const SF_DEFAULT_LIMITS: ExtractionLimits = { maxListingPages: 6, maxDetailPages: 40, maxRenders: 0, minIntervalMs: 500 };
const HOST = /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)+$/;
/** RMK job URLs: /job/{slug}/{id}/ or /{lang}/jobs/{id}/{slug}/ */
const JOB_URL = /^\/(?:[a-z]{2}(?:_[A-Z]{2})?\/)?(?:job\/[^/]+\/(\d{4,20})|jobs\/(\d{4,20})\/[^/]+)\/?$/;
export const SF_PROFILE: ProfileFields = {
  description: [/\bclass="[^"]*\bjobdescription\b/i, /data-careersite-propertyid="description"/i, /\bclass="[^"]*\bjobDisplay\b/i],
  title: [/data-careersite-propertyid="title"/i, /<h1\b/i, /\bclass="[^"]*\bjobTitle\b(?!-link)/i],
  location: [/\bclass="[^"]*\bjobGeoLocation\b/i, /data-careersite-propertyid="(?:location|city)"/i, /\bclass="[^"]*\bjobLocation\b/i],
  metaTitle: true,
};

export interface FeedJob {
  id: string;
  title: string;
  url: string;
  description: string;
  location: string | null;
  employer: string | null;
}

const tagText = (item: string, tag: string) => {
  const m = new RegExp(`<${tag.replace(":", "\\:")}>([\\s\\S]*?)</${tag.replace(":", "\\:")}>`, "i").exec(item);
  if (!m) return null;
  return decodeEntities(m[1].replace(/^\s*<!\[CDATA\[|\]\]>\s*$/g, "")).trim() || null;
};

/**
 * RMK sites often serve their /sitemap.xml as a Google-format RSS job feed
 * (seen live): each <item> has title, link, g:id, g:location, g:employer and
 * the full HTML description — no per-job page request needed.
 */
export function parseRmkFeed(xml: string, host: string): FeedJob[] | null {
  if (!/<rss\b/i.test(xml.slice(0, 500))) return null;
  const out: FeedJob[] = [];
  for (const m of xml.matchAll(/<item>([\s\S]*?)<\/item>/gi)) {
    const item = m[1];
    const url = tagText(item, "link");
    const id = tagText(item, "g:id") ?? (url ? successFactorsJobId(url, host) : null);
    const rawTitle = tagText(item, "title");
    if (!url || !id || !/^[A-Za-z0-9_-]{1,40}$/.test(id) || !rawTitle) continue;
    try {
      if (new URL(url).hostname.toLowerCase() !== host) continue;
    } catch {
      continue;
    }
    const location = tagText(item, "g:location");
    // Titles carry the location in parentheses: "Analyst (Toronto, ON, CA)".
    const title = location ? rawTitle.replace(/\s*\([^()]*\)\s*$/, "").trim() || rawTitle : rawTitle;
    out.push({ id, title, url, description: htmlToText(tagText(item, "description") ?? ""), location, employer: tagText(item, "g:employer") });
    if (out.length >= 5000) break;
  }
  return out;
}

export function successFactorsJobId(url: string, host: string): string | null {
  try {
    const u = new URL(url);
    if (u.hostname.toLowerCase() !== host) return null;
    const m = JOB_URL.exec(u.pathname);
    return m ? (m[1] ?? m[2]) : null;
  } catch {
    return null;
  }
}

export const successFactorsAdapter: AtsAdapter = {
  provider: "successfactors",
  documentation: "Public SuccessFactors Recruiting Marketing career site (job sitemap + job pages) — see docs/career-sources.md",
  async fetchPostings(boardToken, options) {
    if (!HOST.test(boardToken)) throw new AtsError("invalid_board", "The SuccessFactors career-site host is not valid.");
    const site = siteFrom(options);
    const lim = { ...SF_DEFAULT_LIMITS, ...options.limits };
    const before = site.requests;
    const origin = `https://${boardToken}`;

    // --- Enumerate from sitemaps (bounded documents; job sitemaps first), or the RMK RSS job feed
    const jobs = new Map<string, string>(); // id → url
    const feedJobs = new Map<string, FeedJob>();
    const queue = [`${origin}/sitemap.xml`];
    const seen = new Set<string>();
    let readable = 0;
    while (queue.length > 0 && seen.size < lim.maxListingPages) {
      queue.sort((a, b) => Number(/\/jobs?\//.test(b)) - Number(/\/jobs?\//.test(a)) || Number(/\/en/.test(b)) - Number(/\/en/.test(a)));
      const url = queue.shift()!;
      if (seen.has(url)) continue;
      seen.add(url);
      if (seen.size > 1) await pause(lim.minIntervalMs, options.signal);
      const xml = await getXml(site, url, options.signal);
      if (!xml) continue;
      if (isChallengePage(xml)) throw new AtsError("blocked_host", "This SuccessFactors site is protected by a bot challenge; ProRez does not bypass it.");
      readable++;
      const feed = parseRmkFeed(xml, boardToken);
      if (feed) {
        for (const j of feed) if (!feedJobs.has(j.id)) feedJobs.set(j.id, j);
        continue;
      }
      const parsed = parseSitemap(xml);
      if (parsed.kind === "index") {
        for (const u of parsed.urls) if (new URL(u).hostname.toLowerCase() === boardToken) queue.push(u);
        continue;
      }
      for (const u of parsed.urls) {
        const id = successFactorsJobId(u, boardToken);
        // One posting can appear per locale: the id is the identity, first URL wins (English sitemaps sort first).
        if (id && !jobs.has(id)) jobs.set(id, u);
      }
    }
    if (readable === 0) throw new AtsError("not_found", "This site publishes no readable job sitemap, so it cannot be synced as a SuccessFactors site.", 404);

    // Feed items already carry full jobs.
    if (feedJobs.size > 0) {
      const postings: ProviderPosting[] = [...feedJobs.values()].map((j) => ({
        postingId: j.id, title: j.title, url: j.url, descriptionText: j.description, locationTexts: j.location ? [j.location] : [], structuredLocations: [],
        workplace: null, employmentType: null, department: null, publishedAt: null, publishedAtKind: "none", metadata: { extraction: "rmk_feed", employer: j.employer },
      }));
      return {
        postings, warnings: [], requests: site.requests - before, invalidItems: 0, enrichmentDeferred: 0, strategy: "provider_feed",
        sourceCompanyName: [...feedJobs.values()].find((j) => j.employer)?.employer ?? null,
        diagnostics: [`${postings.length} jobs read from the site's RSS job feed.`],
        complete: false,
        incompleteReason: "SuccessFactors job feeds are not provably complete; absent jobs are never expired by syncs (job-level revalidation handles closures).",
      };
    }

    // --- Job pages (capped)
    const items = [...jobs.entries()].map(([id, url]) => ({ id, url }));
    const pages = new Map<string, NonNullable<ReturnType<typeof extractPageJob>>>();
    let failures = 0;
    let blocked = 0;
    for (const item of enrichmentOrder(items, options.enrichedPostingIds, (i) => CANADA_HINT.test(decodeURIComponent(i.url))).slice(0, lim.maxDetailPages)) {
      await pause(lim.minIntervalMs, options.signal);
      const r = await site.fetchPage(item.url, options.signal);
      if (!r.ok || r.html === null) {
        failures++;
        continue;
      }
      if (isChallengePage(r.html)) {
        blocked++;
        continue;
      }
      const job = extractPageJob(r.html, r.finalUrl, SF_PROFILE);
      if (job) pages.set(item.id, job);
      else failures++;
    }
    if (blocked > 0 && pages.size === 0) throw new AtsError("blocked_host", "This SuccessFactors site's job pages are protected by a bot challenge; ProRez does not bypass it.");

    // Without a page, only the URL slug is known: such postings are listed but not imported until read.
    const postings: ProviderPosting[] = [];
    for (const { id, url } of items) {
      const p = pages.get(id);
      if (!p?.title) continue;
      postings.push({
        postingId: id,
        title: p.title,
        url,
        descriptionText: p.description,
        locationTexts: p.locations,
        structuredLocations: p.countries.map((country) => ({ country, region: null, city: null, remote: null, hybrid: null })),
        workplace: null,
        employmentType: p.employmentType,
        department: null,
        ...published(p.datePosted ? timestamp(p.datePosted) : null, "last_published"),
        metadata: { extraction: p.source },
      });
    }
    const warnings: string[] = [];
    if (failures) warnings.push(`${failures} SuccessFactors job page${failures === 1 ? "" : "s"} could not be read.`);
    if (blocked) warnings.push(`${blocked} job page${blocked === 1 ? " was" : "s were"} behind a bot challenge and skipped.`);
    const unread = items.length - pages.size;
    return {
      postings,
      warnings,
      requests: site.requests - before,
      invalidItems: 0,
      enrichmentDeferred: 0,
      strategy: "sitemap",
      diagnostics: [`${items.length} job URLs in the sitemap; ${pages.size} read this sync${unread > 0 ? `; ${unread} not read yet (per-sync limit or failures)` : ""}.`],
      complete: false,
      incompleteReason: "SuccessFactors jobs are enumerated from sitemaps, which can lag; absent jobs are never expired by syncs (job-level revalidation handles closures).",
    };
  },
};
