/**
 * iCIMS career portals (Milestone 3E). Token = portal label ({portal}.icims.com).
 *
 * iCIMS-hosted portals publish robots.txt "Disallow: /" (verified live on
 * 2026-11-23), so ProRez does NOT read them: the robots check below runs
 * first and reports the portal as blocked. Partner job feeds require an
 * iCIMS agreement and are not used. If a portal's robots.txt permits access,
 * the public portal is read conservatively:
 *   List:   /jobs/search?ss=1&in_iframe=1&pr={page}   (job links /jobs/{id}/{slug}/job)
 *   Detail: /jobs/{id}/{slug}/job?in_iframe=1          (JobPosting JSON-LD, else page heuristics)
 * Pagination is not provable, so snapshots are never complete.
 * Employers that embed iCIMS on their own domain may still publish JobPosting
 * data there, which the generic parser reads.
 */
import { AtsError } from "../http";
import type { AtsAdapter, ExtractionLimits, ProviderPosting } from "../types";
import { enrichmentOrder, getHtml, isChallengePage, pause, siteFrom } from "./hosted";
import { extractPageJob } from "./hosted-pages";
import { published, timestamp } from "./util";
import { anchorText } from "../../careers/static";
import { decodeEntities } from "../html";

export const ICIMS_DEFAULT_LIMITS: ExtractionLimits = { maxListingPages: 10, maxDetailPages: 30, maxRenders: 0, minIntervalMs: 1000 };
const TOKEN = /^[a-z0-9][a-z0-9-]{0,62}$/;

export const icimsAdapter: AtsAdapter = {
  provider: "icims",
  documentation: "iCIMS portal (robots.txt honoured; most portals disallow automated access) — see docs/career-sources.md",
  async fetchPostings(boardToken, options) {
    if (!TOKEN.test(boardToken)) throw new AtsError("invalid_board", "The iCIMS portal identifier is not valid.");
    const site = siteFrom(options);
    const lim = { ...ICIMS_DEFAULT_LIMITS, ...options.limits };
    const origin = `https://${boardToken}.icims.com`;
    const allowed = await site.allowed?.(`${origin}/jobs/search?ss=1`, options.signal);
    if (allowed && !allowed.ok) {
      throw new AtsError("blocked_host", allowed.failure === "robots_disallowed"
        ? `This iCIMS portal disallows automated access in robots.txt (${allowed.message}). ProRez respects it; add the employer's own careers page or another board instead.`
        : `This iCIMS portal cannot be reached: ${allowed.message}`);
    }
    const before = site.requests;
    const links = new Map<string, { url: string; title: string }>();
    for (let page = 0; page < lim.maxListingPages; page++) {
      if (page > 0) await pause(lim.minIntervalMs, options.signal);
      let html: string;
      let url: string;
      try {
        ({ html, url } = await getHtml(site, `${origin}/jobs/search?ss=1&in_iframe=1&pr=${page}`, "The iCIMS portal", options.signal));
      } catch (error) {
        if (page === 0 || (error instanceof AtsError && error.code === "cancelled")) throw error;
        break; // later pages only end enumeration (snapshots are never complete anyway)
      }
      let fresh = 0;
      for (const m of html.matchAll(/<a\b[^>]*href="([^"]*\/jobs\/(\d{1,12})\/[^"]*)"[^>]*>([\s\S]{0,400}?)<\/a>/gi)) {
        if (links.has(m[2])) continue;
        try {
          const abs = new URL(decodeEntities(m[1]), url);
          if (abs.hostname !== `${boardToken}.icims.com`) continue;
          links.set(m[2], { url: `${abs.origin}${abs.pathname}`, title: anchorText(m[3]) });
          fresh++;
        } catch {
          /* skip */
        }
      }
      if (fresh === 0) break;
    }
    const items = [...links.entries()].map(([id, v]) => ({ id, ...v }));
    const postings: ProviderPosting[] = [];
    let failures = 0;
    for (const item of enrichmentOrder(items, options.enrichedPostingIds, undefined, (i) => i.title).slice(0, lim.maxDetailPages)) {
      await pause(lim.minIntervalMs, options.signal);
      const r = await site.fetchPage(`${item.url}?in_iframe=1`, options.signal);
      const job = r.ok && r.html && !isChallengePage(r.html) ? extractPageJob(r.html, r.finalUrl, { description: [/\bclass="[^"]*\biCIMS_JobContent\b/i], title: [/<h1\b/i], location: [/\bclass="[^"]*\biCIMS_JobHeaderData\b/i] }) : null;
      if (!job?.title) {
        failures++;
        continue;
      }
      postings.push({
        postingId: item.id, title: job.title, url: item.url, descriptionText: job.description, locationTexts: job.locations,
        structuredLocations: job.countries.map((country) => ({ country, region: null, city: null, remote: null, hybrid: null })),
        workplace: null, employmentType: job.employmentType, department: null,
        ...published(job.datePosted ? timestamp(job.datePosted) : null, "last_published"), metadata: { extraction: job.source },
      });
    }
    return {
      postings,
      warnings: failures ? [`${failures} iCIMS job page${failures === 1 ? "" : "s"} could not be read.`] : [],
      requests: site.requests - before,
      invalidItems: 0,
      strategy: "static_html",
      complete: false,
      incompleteReason: "iCIMS portal pagination cannot be proven complete; absent jobs are never expired by syncs.",
    };
  },
};
