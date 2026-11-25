/**
 * Live compatibility evaluation (Milestone 3E). OPT-IN ONLY — it contacts
 * real employer sites, politely (robots.txt, pacing, caps), and never writes
 * to any database:
 *
 *   PROREZ_LIVE_EVAL=1 npx tsx scripts/compat-eval.ts [--group workday|generic|hosted|ats] [--render] > report.jsonl
 *
 * For each URL: detect the source the way the importer does (ATS/Workday/hosted
 * URL → adapter; otherwise generic extraction, routed to a board when the page
 * leads to one), then record recognition, extraction, completeness,
 * description completeness, identity stability (second listing), requests and
 * time. Failed sites stay in the denominator.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { createFetchTransport } from "../lib/ats/http";
import { ATS_ADAPTERS } from "../lib/ats/registry";
import { normalizePosting } from "../lib/ats/normalize";
import { recognizeAtsUrl, type RecognizedAtsUrl } from "../lib/boards/board-url";
import { extractCareerSite, toProviderPostings } from "../lib/careers/extract";
import { rendererFromEnv } from "../lib/careers/render";
import { looksLikeJobDescription } from "../lib/careers/static";
import { createSafeSiteFetcher } from "../lib/discovery/net";
import type { ProviderPosting } from "../lib/ats/types";

if (process.env.PROREZ_LIVE_EVAL !== "1") {
  console.error("Refusing to contact live sites: set PROREZ_LIVE_EVAL=1 to opt in.");
  process.exit(2);
}
const arg = (name: string) => process.argv.includes(name);
const group = process.argv[process.argv.indexOf("--group") + 1];
const sites = (JSON.parse(readFileSync(path.join(__dirname, "compat-sites.json"), "utf8")) as { sites: { group: string; url: string; baseline: string }[] }).sites
  .filter((s) => !process.argv.includes("--group") || s.group === group);
const LIMITS = { maxListingPages: 100, maxDetailPages: 5, maxRenders: 2, minIntervalMs: 400 };

async function run(url: string) {
  const site = createSafeSiteFetcher({ minIntervalMs: 400, renderer: arg("--render") ? rendererFromEnv({ PROREZ_RENDER_ENABLED: "true" }) : null });
  const transport = { ...createFetchTransport(), site: () => site };
  let recognized: RecognizedAtsUrl | null = recognizeAtsUrl(url);
  let via = recognized ? "url" : "page";
  let postings: ProviderPosting[] = [];
  let complete = false;
  let strategy: string | null = null;
  let why: string | null = null;
  let pageKind: string | null = null;
  if (!recognized) {
    const x = await extractCareerSite(url, site, { limits: { ...LIMITS, maxListingPages: 3, maxDetailPages: 8 } });
    pageKind = x.pageKind;
    if (x.status === "blocked") return { recognized: false, status: "blocked", why: x.failure?.message ?? null, requests: site.requests };
    if (x.routedTo.length > 0) {
      recognized = x.routedTo[0];
      via = "routed";
    } else {
      postings = toProviderPostings(x.jobs);
      return { recognized: x.jobs.length > 0, provider: "company_site", status: x.status, strategy: x.strategy, pageKind, postings, complete: x.complete, why: x.incompleteReason, requests: site.requests };
    }
  }
  const r = await ATS_ADAPTERS[recognized.provider].fetchPostings(recognized.boardToken, { transport, region: recognized.region, limits: LIMITS });
  postings = r.postings;
  complete = r.complete;
  strategy = r.strategy ?? "ats_api";
  why = r.incompleteReason;
  return { recognized: true, provider: recognized.provider, token: recognized.boardToken, via, status: postings.length > 0 ? "ok" : "empty", strategy, pageKind, postings, complete, why, requests: Math.max(site.requests, r.requests) };
}

(async () => {
  for (const s of sites) {
    const t0 = Date.now();
    try {
      const first = await run(s.url);
      const ms = Date.now() - t0;
      let stable: string | null = null;
      if (first.postings && first.postings.length > 0) {
        const again = await run(s.url);
        const ids = new Set(first.postings.map((p) => p.postingId));
        const sample = (again.postings ?? []).filter((p) => ids.has(p.postingId)).length;
        stable = `${sample}/${Math.min(first.postings.length, (again.postings ?? []).length)}`;
      }
      const detailed = (first.postings ?? []).filter((p) => p.descriptionFetched !== false && p.descriptionText);
      console.log(JSON.stringify({
        ...s, ok: true, recognized: first.recognized, provider: first.provider ?? null, via: "via" in first ? first.via : null, status: first.status,
        strategy: first.strategy ?? null, pageKind: first.pageKind ?? null, jobs: first.postings?.length ?? 0, detailed: detailed.length,
        fullDesc: detailed.filter((p) => looksLikeJobDescription(p.descriptionText)).length, eligible: (first.postings ?? []).filter((p) => normalizePosting(p, "X").ok).length,
        complete: first.complete ?? false, why: first.why ?? null, stable, requests: first.requests, ms,
      }));
    } catch (error) {
      console.log(JSON.stringify({ ...s, ok: false, error: `${(error as { code?: string }).code ?? ""} ${(error as Error).message}`.trim().slice(0, 220), ms: Date.now() - t0 }));
    }
  }
})();
