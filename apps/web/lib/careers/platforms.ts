/**
 * Hosted-platform detection from page CONTENT (Milestone 3E). Some platforms
 * run on company domains or are embedded, so the URL alone does not reveal
 * them. Markers are specific, and the result is only a routing decision:
 * the platform's adapter must then read real jobs, and ownership is checked
 * as usual. Text only — nothing is executed.
 *
 *   SuccessFactors RMK  "j2w"/"jobs2web" assets, rmk-* classes, careersite property ids → token = page host
 *   BambooHR embed      {tenant}.bamboohr.com/js/embed.js or /careers links          → token = tenant
 *   iCIMS embed         {portal}.icims.com/jobs… iframes or links                      → token = portal
 *   Avature portal      /[{locale}/]{portal}/SearchJobs links on the same host         → token = host/portal
 *   Any supported ATS   absolute ATS URLs inside inline scripts / JSON config          → that board
 */
import { recognizeAtsUrl, recognizeAvaturePath, successFactorsSource, type RecognizedAtsUrl } from "../boards/board-url";
import { decodeEntities } from "../ats/html";

const RMK = /\/platform\/(?:css|js)\/j2w\/|jobs2web|class="[^"]*\brmk-|data-careersite-propertyid=|\bj2w\.init\b/i;

export function detectPlatform(html: string, pageUrl: string): RecognizedAtsUrl | null {
  let page: URL;
  try {
    page = new URL(pageUrl);
  } catch {
    return null;
  }
  if (RMK.test(html)) {
    // The RMK site may be on another host than the page embedding it (e.g. a
    // corporate careers page showing jobs.example.com): prefer the host that
    // serves the RMK assets or job pages (seen live).
    const assetHost = /https?:\/\/([a-z0-9.-]+)\/platform\/(?:css|js)\/j2w\//i.exec(html)?.[1];
    const jobHost = /https?:\/\/([a-z0-9.-]+)\/job\/[^/"'\s]+\/\d{4,20}\//i.exec(html)?.[1];
    return successFactorsSource(assetHost ?? jobHost ?? page.hostname);
  }
  const bamboo = /https?:\/\/([a-z0-9][a-z0-9-]{0,62})\.bamboohr\.com\/(?:js\/embed\.js|careers|jobs)/i.exec(html);
  if (bamboo) {
    const r = recognizeAtsUrl(`https://${bamboo[1].toLowerCase()}.bamboohr.com/careers`);
    if (r) return r;
  }
  const icims = /https?:\/\/([a-z0-9][a-z0-9-]{0,62})\.icims\.com\/jobs/i.exec(html);
  if (icims) {
    const r = recognizeAtsUrl(`https://${icims[1].toLowerCase()}.icims.com/jobs/search`);
    if (r) return r;
  }
  for (const m of html.matchAll(/href="([^"]*\/SearchJobs\/?[^"]*)"/gi)) {
    try {
      const abs = new URL(decodeEntities(m[1]), page);
      if (abs.hostname.toLowerCase() !== page.hostname.toLowerCase()) continue;
      const r = recognizeAvaturePath(abs.toString());
      if (r) return r;
    } catch {
      /* skip */
    }
  }
  return null;
}

/**
 * Supported ATS URLs mentioned anywhere in the page text — inline scripts,
 * JSON configuration, data attributes — not only in link attributes.
 * Client-side careers widgets often keep their board URL there.
 */
export function atsUrlsInText(html: string, limit = 2000): RecognizedAtsUrl[] {
  const out = new Map<string, RecognizedAtsUrl>();
  let n = 0;
  for (const m of html.replace(/\\\//g, "/").matchAll(/https?:\/\/[a-z0-9.-]+\.(?:greenhouse\.io|lever\.co|ashbyhq\.com|smartrecruiters\.com|myworkdayjobs\.com|myworkdaysite\.com|bamboohr\.com|taleo\.net|avature\.net)\/[^\s"'<>\\)]*/gi)) {
    if (++n > limit) break;
    const r = recognizeAtsUrl(decodeEntities(m[0]).replace(/[.,;]+$/, ""));
    if (r && !out.has(`${r.provider}:${r.boardToken}`)) out.set(`${r.provider}:${r.boardToken}`, r);
  }
  return [...out.values()];
}
