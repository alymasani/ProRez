/**
 * Shared plumbing for hosted ATS platforms (Milestone 3E: BambooHR, Taleo,
 * SuccessFactors, Avature, iCIMS). Their hosts are tenant-specific, so every
 * page and JSON request goes through the SSRF-safe site fetcher
 * (lib/discovery/net.ts): https only, vetted DNS at connection time,
 * robots.txt honoured, redirects re-checked, size/time caps. Bot challenges
 * and access refusals are reported as blocked — never worked around.
 */
import type { PageResult, SiteFetcher } from "../../discovery/net";
import { titleMayQualify } from "../classify";
import { AtsError, type HttpTransport } from "../http";

export function siteFrom(options: { site?: SiteFetcher; transport: HttpTransport }): SiteFetcher {
  const site = options.site ?? options.transport.site?.();
  if (!site) throw new AtsError("blocked_host", "This transport cannot read hosted career sites.");
  return site;
}

/** Bot-protection interstitials (Cloudflare, Akamai, generic CAPTCHA) — respected, never bypassed. */
export function isChallengePage(html: string): boolean {
  const head = html.slice(0, 6000);
  return /<title>\s*(Just a moment|Attention Required|Access denied|Pardon Our Interruption|Security check)/i.test(head)
    || /challenges\.cloudflare\.com|cf-browser-verification|g-recaptcha|hcaptcha\.com|_Incapsula_Resource|px-captcha/i.test(head);
}

/** Converts a failed (or challenged) fetch into the adapter error contract. */
export function failFor(result: PageResult, what: string): never {
  if (result.ok) {
    if (result.html === null) throw new AtsError("invalid_board", `${what} redirected to another job board (${result.atsRedirect}).`);
    throw new AtsError("bot_challenge", `${what} is protected by a bot challenge; ProRez does not bypass it, so it is retried once a day.`);
  }
  switch (result.failure) {
    case "robots_disallowed":
      throw new AtsError("blocked_host", `${what}: ${result.message} ProRez respects robots.txt.`);
    case "blocked_url":
    case "blocked_address":
      throw new AtsError("blocked_host", `${what}: ${result.message}`);
    case "timeout":
      throw new AtsError("timeout", `${what}: ${result.message}`);
    case "network":
      throw new AtsError("network", `${what}: ${result.message}`);
    case "too_large":
      throw new AtsError("too_large", `${what}: ${result.message}`);
    case "not_html":
      throw new AtsError("invalid_response", `${what}: ${result.message}`);
    default: {
      const status = Number(/HTTP (\d{3})/.exec(result.message)?.[1] ?? 0) || undefined;
      if (status === 404) throw new AtsError("not_found", `${what} was not found (HTTP 404).`, 404);
      if (status === 429) throw new AtsError("rate_limited", `${what} is rate-limiting requests.`, 429);
      if (status === 401 || status === 403) throw new AtsError("http_error", `${what} refused access (HTTP ${status}).`, status);
      throw new AtsError("http_error", `${what}: ${result.message}`, status);
    }
  }
}

/** Fetches an HTML page; throws for failures and bot challenges. */
export async function getHtml(site: SiteFetcher, url: string, what: string, signal?: AbortSignal): Promise<{ html: string; url: string }> {
  const r = await site.fetchPage(url, signal);
  if (!r.ok || r.html === null || isChallengePage(r.html)) failFor(r, what);
  return { html: r.html as string, url: r.finalUrl };
}

/** Fetches and parses JSON through the site fetcher. */
export async function getJson(site: SiteFetcher, url: string, what: string, signal?: AbortSignal): Promise<unknown> {
  const r = await site.fetchPage(url, signal, { accept: "json" });
  if (!r.ok || r.html === null) failFor(r, what);
  try {
    return JSON.parse(r.html as string) as unknown;
  } catch {
    throw new AtsError("invalid_response", `${what} did not return JSON.`);
  }
}

/** Fetches XML/RSS/text through the site fetcher; null when absent (404) or unreadable. */
export async function getXml(site: SiteFetcher, url: string, signal?: AbortSignal): Promise<string | null> {
  const r = await site.fetchPage(url, signal, { accept: "xml" });
  return r.ok && r.html !== null ? r.html : null;
}

export function pause(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new AtsError("cancelled", "The sync was cancelled."));
    const t = setTimeout(resolve, ms);
    signal?.addEventListener("abort", () => (clearTimeout(t), reject(new AtsError("cancelled", "The sync was cancelled."))), { once: true });
  });
}

/** Detail requests are capped per sync: postings without a stored description first. */
/**
 * Detail-request order under a per-sync cap: titles that can qualify first,
 * then not-yet-enriched, then likely-Canadian. Without the title key, postings
 * filtered out on every sync never become "enriched" (they have no
 * observation) and take the capped slots forever, starving relevant ones.
 */
export function enrichmentOrder<T extends { id: string }>(items: T[], enriched: ReadonlySet<string> | undefined, relevant: (t: T) => boolean = () => false, title?: (t: T) => string | null | undefined): T[] {
  const qualifies = (t: T) => { const x = title?.(t); return x ? titleMayQualify(x) : true; };
  return [...items].sort((a, b) =>
    Number(qualifies(b)) - Number(qualifies(a))
    || Number(!!enriched?.has(a.id.toLowerCase())) - Number(!!enriched?.has(b.id.toLowerCase()))
    || Number(relevant(b)) - Number(relevant(a)));
}

export const CANADA_HINT = /canada|\b(ON|QC|BC|AB|MB|SK|NS|NB|NL|PE|YT|NT|NU)\b|ontario|quebec|qu[eé]bec|british columbia|alberta|toronto|montr[eé]al|vancouver|ottawa|waterloo|calgary|edmonton|winnipeg|halifax|remote/i;
