import { setTimeout as delay } from "node:timers/promises";
import { createSafeSiteFetcher, type SiteFetcher } from "../discovery/net";
import { assertAllowedUrl, AtsError, type HttpTransport } from "./http";

const API_HOSTS = new Set(["boards-api.greenhouse.io", "api.lever.co", "api.eu.lever.co", "api.ashbyhq.com", "api.smartrecruiters.com"]);

/** A serial, bounded budget for one approved read-only adapter call. */
export function manifestTransport(transport: HttpTransport, maxRequests: number, site?: SiteFetcher): HttpTransport {
  let requests = 0;
  let nextRequestAt = 0;
  const robots = site ?? transport.manifestApiSite?.() ?? createSafeSiteFetcher({
    allowHost: (host) => API_HOSTS.has(host),
    strictRobots: true,
    // Ashby's API origin serves a 401 for robots.txt. Its documented public
    // Posting API has its own access checks and its own HTTP response.
    unavailableRobots: (url, status) => url.hostname === "api.ashbyhq.com" && url.pathname === "/robots.txt" && status === 401,
  });
  return {
    async getJson(input, options) {
      const url = assertAllowedUrl(input);
      if (!API_HOSTS.has(url.hostname)) throw new AtsError("blocked_host", "The manifest only allows documented read-only API hosts.");
      if (requests >= maxRequests) throw new AtsError("quota_exhausted", "The board's reviewed request limit was reached.");
      requests++;
      const permitted = await robots.allowed?.(url.href, options.signal);
      if (!permitted?.ok) throw new AtsError("blocked_host", permitted?.message ?? "Could not confirm the API's robots policy.");
      const wait = nextRequestAt - Date.now();
      if (wait > 0) {
        try {
          await delay(wait, undefined, { signal: options.signal });
        } catch {
          throw new AtsError("cancelled", "The approved board request was cancelled.");
        }
      }
      nextRequestAt = Date.now() + 300;
      return (transport.getJsonOnce ?? transport.getJson)(url.href, options);
    },
  };
}
