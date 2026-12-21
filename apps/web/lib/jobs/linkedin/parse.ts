/**
 * Workstream C: LinkedIn discovery input. ProRez never signs in to, calls or scrapes LinkedIn. It reads only what the
 * owner gives it: the text or HTML of their own LinkedIn job-alert emails, or LinkedIn job links they paste.
 *
 * Every value carries its provenance: "linkedin_alert" (read from the alert email), "linkedin_url" (only the job id
 * from a link) or "inferred" (derived by ProRez, e.g. job type from the title). Anything absent stays null.
 *
 * Alert-email layout is not documented by LinkedIn, so the parser is deliberately tolerant: it anchors on job links
 * (/jobs/view/<id>) and reads the few short text lines around each one. It must be calibrated against a real alert
 * sample before unattended use (see docs/m22/WORKSTREAM_C_LINKEDIN.md).
 */

export const LINKEDIN_MAX_ITEMS = 50;

/** LinkedIn's numeric job id from any job-view link (www, comm/, mobile, tracking parameters). */
export function linkedinJobId(raw: string): string | null {
  let url: URL;
  try { url = new URL(raw.trim().replace(/&amp;/g, "&")); } catch { return null; }
  if (!/(^|\.)linkedin\.com$/i.test(url.hostname)) return null;
  const path = url.pathname.match(/\/jobs\/view\/(?:[^/]*?-)?(\d{6,15})\/?$/i) ?? url.pathname.match(/\/jobs\/view\/(\d{6,15})(?:\/|$)/i);
  if (path) return path[1];
  const q = url.searchParams.get("currentJobId");
  return q && /^\d{6,15}$/.test(q) ? q : null;
}

/** The one canonical LinkedIn URL kept for a job (no tracking parameters, never a redirect link). */
export const canonicalLinkedInUrl = (id: string) => `https://linkedin.com/jobs/view/${id}`;

export interface LinkedInItem {
  jobId: string;
  url: string;
  title: string | null;
  company: string | null;
  location: string | null;
  /** True when the alert marks the job as Easy Apply; null when not stated. */
  easyApply: boolean | null;
  provenance: "linkedin_alert" | "linkedin_url";
}

const LINK_RE = /https?:\/\/(?:[a-z]{2,3}\.)?(?:www\.)?linkedin\.com\/[^\s"'<>)]+/gi;
const GENERIC = /^(?:view job|apply|apply now|easy apply|see (?:all|more) jobs?|unsubscribe|manage (?:alerts|job alerts)|linkedin|jobs?|new|promoted|actively recruiting|be an early applicant|\d+ (?:applicants?|connections?).*|\d+ (?:minutes?|hours?|days?|weeks?) ago|just now|view all)$/i;
const NOISE = /^(?:your job alert|job alert|this email was intended|you are receiving|learn why|©|linkedin corporation|help|privacy|unsubscribe)/i;

const decode = (s: string) => s.replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&#39;|&rsquo;/g, "'").replace(/&quot;/g, '"').replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&middot;/g, "·");

/** HTML → lines, with each job link's anchor text kept on the line that carries the link marker. */
function htmlToLines(html: string): string[] {
  const withLinks = html
    .replace(/<(script|style)[\s\S]*?<\/\1>/gi, " ")
    .replace(/<a\b[^>]*href\s*=\s*["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi, (_m, href: string, inner: string) => `\n${inner.replace(/<[^>]+>/g, " ")} ⟦${decode(href)}⟧\n`)
    .replace(/<\/(?:p|div|tr|td|li|h\d|table)>|<br\s*\/?>/gi, "\n")
    .replace(/<[^>]+>/g, " ");
  return decode(withLinks).split(/\n/).map((l) => l.replace(/\s+/g, " ").trim()).filter(Boolean);
}

const textLines = (text: string) => text.split(/\r?\n/).map((l) => l.replace(/\s+/g, " ").trim()).filter(Boolean);

/**
 * Items from pasted LinkedIn links, a plain-text alert or an HTML alert. One item per job id (first occurrence wins,
 * later occurrences fill missing fields), at most LINKEDIN_MAX_ITEMS.
 */
export function parseLinkedInInput(input: string): LinkedInItem[] {
  const isHtml = /<a\b[^>]*href/i.test(input);
  const lines = isHtml ? htmlToLines(input) : textLines(input);
  const byId = new Map<string, LinkedInItem>();
  lines.forEach((line, i) => {
    const marked = line.match(/⟦(.+?)⟧/);
    const links = marked ? [marked[1]] : (line.match(LINK_RE) ?? []);
    for (const link of links) {
      const id = linkedinJobId(link);
      if (!id) continue;
      const anchor = (marked ? line.replace(/⟦.+?⟧/, "") : line.replace(LINK_RE, "")).replace(/^(?:view job|apply)\s*:?\s*/i, "").trim();
      const hasLink = (l: string) => /⟦|linkedin\.com\//i.test(l);
      // This job's block: from the line after the previous link to the line before the next link (max 4 each side).
      let s0 = i; while (s0 > 0 && i - s0 < 4 && !hasLink(lines[s0 - 1])) s0--;
      let e0 = i + 1; while (e0 < lines.length && e0 - i <= 4 && !hasLink(lines[e0])) e0++;
      const strip = (l: string) => l.replace(/⟦.+?⟧/g, "").trim();
      const rawBefore = lines.slice(s0, i).map(strip), rawAfter = lines.slice(i + 1, e0).map(strip);
      const keep = (l: string) => !!l && !GENERIC.test(l) && !NOISE.test(l);
      const before = rawBefore.filter(keep);
      const afterUntilNext = rawAfter.filter(keep);
      // Text alerts put "Easy Apply" above the link; HTML alerts below it.
      const easy = [...(marked ? [] : rawBefore), anchor, ...(marked ? rawAfter : [])].some((l) => /\beasy apply\b/i.test(l)) ? true : null;
      // HTML alerts: the link text is the title, company and location follow. Text alerts: the lines above the link.
      let title: string | null = null, company: string | null = null, location: string | null = null;
      const fromParts = (parts: string[]) => {
        const [t, c, l] = parts;
        title = t ?? null;
        if (c && c.includes("·") && !l) { const [cc, ll] = c.split("·").map((x) => x.trim()); company = cc || null; location = ll || null; } else { company = c ?? null; location = l ?? null; }
      };
      if (anchor && !GENERIC.test(anchor) && anchor.length >= 3) fromParts([anchor, ...afterUntilNext.slice(0, 2)]);
      else if (before.length) fromParts(before.slice(-3));
      const clean = (s: string | null) => (s && s.length <= 200 && !/https?:\/\//.test(s) ? s : null);
      const item: LinkedInItem = { jobId: id, url: canonicalLinkedInUrl(id), title: clean(title), company: clean(company), location: clean(location), easyApply: easy, provenance: title || company ? "linkedin_alert" : "linkedin_url" };
      const prev = byId.get(id);
      if (!prev) { if (byId.size < LINKEDIN_MAX_ITEMS) byId.set(id, item); }
      else byId.set(id, { ...prev, title: prev.title ?? item.title, company: prev.company ?? item.company, location: prev.location ?? item.location, easyApply: prev.easyApply ?? item.easyApply, provenance: prev.title || prev.company || item.title || item.company ? "linkedin_alert" : "linkedin_url" });
    }
  });
  return [...byId.values()];
}
