/**
 * Shared job-page extraction for hosted platforms whose public interface is
 * HTML (SuccessFactors, Avature, iCIMS): JobPosting JSON-LD first, then a
 * provider profile (container selectors as plain markers — no DOM, nothing
 * executed), then the generic detail heuristics. A page must still look like
 * a real job (title + job-like description) or it yields nothing.
 */
import { decodeEntities, htmlToText } from "../html";
import { extractJsonLd } from "../../careers/jsonld";
import { anchorText, extractDetail, looksLikeJobDescription } from "../../careers/static";

export interface ProfileFields {
  /** Attribute markers (e.g. `class="jobdescription"`) whose element holds the description. */
  description: RegExp[];
  title: RegExp[];
  location: RegExp[];
  /** Prefer the page's og:title (job pages whose visible headings are site chrome). */
  metaTitle?: boolean;
  /** Concatenate every element matching the first description marker (multi-section layouts). */
  allDescriptionSections?: boolean;
}

function metaTitle(html: string): string | null {
  const m = /<meta[^>]+property\s*=\s*["']og:title["'][^>]*content\s*=\s*["']([^"']{3,200})["']/i.exec(html) ?? /<meta[^>]+content\s*=\s*["']([^"']{3,200})["'][^>]*property\s*=\s*["']og:title["']/i.exec(html);
  return m ? decodeEntities(m[1]).trim() : null;
}

const NOT_A_TITLE = /^(apply( now)?|share|back|search jobs?|home|careers?)\b|»|home page|^.{0,2}$/i;

export interface PageJob {
  title: string | null;
  description: string;
  locations: string[];
  countries: string[];
  employmentType: string | null;
  datePosted: string | null;
  hiringOrganization: string | null;
  identifier: string | null;
  source: "json_ld" | "profile" | "heuristic";
}

/** Inner HTML of the first element opened by `marker` (balanced on the same tag name; bounded). */
export function elementAfter(html: string, marker: RegExp): string | null {
  const m = marker.exec(html);
  if (!m) return null;
  const open = html.lastIndexOf("<", m.index);
  const tag = /^<([a-zA-Z0-9]+)/.exec(html.slice(open))?.[1]?.toLowerCase();
  if (!tag) return null;
  const start = html.indexOf(">", m.index) + 1;
  const re = new RegExp(`<(/?)${tag}\\b[^>]*>`, "gi");
  re.lastIndex = start;
  let depth = 1;
  for (let x = re.exec(html), n = 0; x && n < 5000; x = re.exec(html), n++) {
    depth += x[1] ? -1 : 1;
    if (depth === 0) return html.slice(start, x.index);
  }
  return html.slice(start, start + 200_000);
}

export function extractPageJob(html: string, pageUrl: string, profile: ProfileFields): PageJob | null {
  const ld = extractJsonLd(html, pageUrl).jobs[0];
  if (ld && ld.title) {
    return { title: ld.title, description: ld.description, locations: ld.locations, countries: ld.countries, employmentType: ld.employmentType, datePosted: ld.datePosted, hiringOrganization: ld.hiringOrganization, identifier: ld.identifier, source: "json_ld" };
  }
  const pick = (markers: RegExp[]) => {
    for (const mk of markers) {
      const inner = elementAfter(html, mk);
      if (inner) return inner;
    }
    return null;
  };
  let descHtml = pick(profile.description);
  if (profile.allDescriptionSections && profile.description[0]) {
    const all: string[] = [];
    const re = new RegExp(profile.description[0].source, `${profile.description[0].flags.replace("g", "")}g`);
    for (const m of html.matchAll(re)) {
      // Slice from the element's own "<" so the opening tag is kept.
      const inner = elementAfter(html.slice(Math.max(0, html.lastIndexOf("<", m.index))), new RegExp(profile.description[0].source, profile.description[0].flags.replace("g", "")));
      if (inner) all.push(inner);
      if (all.length >= 12) break;
    }
    if (all.length) descHtml = all.join("\n");
  }
  const titleHtml = pick(profile.title);
  const locHtml = pick(profile.location);
  if (descHtml) {
    const description = htmlToText(descHtml).replace(/Press space or enter keys to toggle section visibility/gi, "").replace(/\n{2,}/g, "\n").trim().slice(0, 60_000);
    const fromMarker = titleHtml ? anchorText(titleHtml) : null;
    const fromMeta = profile.metaTitle ? metaTitle(html) : null;
    const title = [fromMeta, fromMarker].find((t) => t && !NOT_A_TITLE.test(t)) ?? null;
    // Field labels ("Location", "Additional office locations") are not part of the value.
    const location = locHtml ? decodeEntities(anchorText(locHtml)).replace(/^(additional office locations?|primary location|job location|locations?|lieu)\s*:?\s*/i, "").trim() || null : null;
    if (title && description.length >= 120) {
      return { title, description, locations: location ? location.split(/\s*;\s*|\s+\|\s+/).slice(0, 10) : [], countries: [], employmentType: null, datePosted: null, hiringOrganization: null, identifier: null, source: "profile" };
    }
  }
  const d = extractDetail(html, pageUrl);
  if (d.title && looksLikeJobDescription(d.description)) {
    return { title: d.title, description: d.description, locations: d.location ? [d.location] : [], countries: [], employmentType: null, datePosted: null, hiringOrganization: null, identifier: null, source: "heuristic" };
  }
  return null;
}
