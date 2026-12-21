/**
 * LinkedIn item → canonical job fields, with per-field provenance. Deterministic; no model call; unknowns stay null.
 */
import { PROVINCES, type JobLocation, type JobType, type Province } from "../../types";
import { parseJobUrl, type AtsPostingRef } from "../url";
import type { LinkedInItem } from "./parse";

export type FieldOrigin = "linkedin_alert" | "linkedin_url" | "employer_portal" | "inferred" | "owner" | "unknown";
export type ApplicationMethod = "external_supported" | "external_unsupported" | "easy_apply" | "unknown";

export interface NormalizedLinkedInJob {
  linkedinJobId: string;
  linkedinUrl: string;
  title: string | null;
  company: string | null;
  location: JobLocation | null;
  locationText: string | null;
  jobType: JobType | null;
  term: string | null;
  external: { original: string; canonical: string; ats: AtsPostingRef | null } | null;
  applicationMethod: ApplicationMethod;
  provenance: Record<"title" | "company" | "location" | "jobType" | "term" | "applicationMethod", FieldOrigin>;
}

const PROVINCE_NAMES: Record<string, Province> = {
  alberta: "AB", "british columbia": "BC", manitoba: "MB", "new brunswick": "NB", "newfoundland and labrador": "NL", newfoundland: "NL", "nova scotia": "NS",
  "northwest territories": "NT", nunavut: "NU", ontario: "ON", "prince edward island": "PE", quebec: "QC", québec: "QC", saskatchewan: "SK", yukon: "YT",
};
const provinceOf = (s: string): Province | null => {
  const t = s.trim();
  if ((PROVINCES as readonly string[]).includes(t.toUpperCase()) && t.length === 2) return t.toUpperCase() as Province;
  return PROVINCE_NAMES[t.toLowerCase()] ?? null;
};

/** "Calgary, Alberta, Canada (Hybrid)", "Toronto, ON (Remote)", "Canada (Remote)". Non-Canadian → null. */
export function parseLinkedInLocation(text: string | null): JobLocation | null {
  if (!text) return null;
  const arrangementMatch = text.match(/\((on-?site|hybrid|remote)\)/i);
  const arrangement = arrangementMatch ? (arrangementMatch[1].toLowerCase().replace("-", "") === "onsite" ? "onsite" : (arrangementMatch[1].toLowerCase() as "hybrid" | "remote")) : null;
  const parts = text.replace(/\(.*?\)/g, "").split(",").map((p) => p.trim()).filter(Boolean);
  const country = parts.at(-1)?.toLowerCase();
  if (parts.length === 1 && country === "canada") return arrangement === "remote" ? { city: "Remote", province: null, arrangement: "remote" } : null;
  const province = parts.length >= 2 ? provinceOf(parts[1]) : null;
  if (!province || (parts.length >= 3 && country !== "canada")) return null;
  return { city: parts[0], province, arrangement: arrangement ?? "onsite", ...(arrangement ? {} : { arrangementStated: false as const }) };
}

export function inferJobType(title: string): JobType | null {
  if (/\bco-?op\b|\bwork term\b/i.test(title)) return "co_op";
  if (/\bintern(?:ship)?\b/i.test(title)) return "internship";
  if (/\bnew grad(?:uate)?\b|\bgraduate (?:program|developer|engineer)\b/i.test(title)) return "new_grad";
  if (/\b(?:junior|jr\.?|entry[- ]level|associate)\b/i.test(title)) return "junior";
  return null;
}
export const inferTerm = (title: string): string | null => title.match(/\b(Winter|Spring|Summer|Fall|Autumn)\s*(?:\/\s*\w+\s*)?(20\d{2})\b/i)?.[0].replace(/\s+/g, " ") ?? null;

const SUPPORTED_ATS = new Set(["greenhouse", "lever", "ashby", "workday", "smartrecruiters"]);

export function classifyApplicationMethod(easyApply: boolean | null, external: NormalizedLinkedInJob["external"]): { method: ApplicationMethod; origin: FieldOrigin } {
  if (external) return { method: external.ats && SUPPORTED_ATS.has(external.ats.provider) ? "external_supported" : "external_unsupported", origin: "owner" };
  if (easyApply) return { method: "easy_apply", origin: "linkedin_alert" };
  return { method: "unknown", origin: "unknown" };
}

export function normalizeLinkedIn(item: LinkedInItem, externalUrl?: string | null): NormalizedLinkedInJob {
  const parsed = externalUrl ? parseJobUrl(externalUrl) : null;
  // Never accept a LinkedIn link as the "external" employer destination.
  const external = parsed?.ok && !/(^|\.)linkedin\.com$/i.test(new URL(parsed.canonical).hostname) ? { original: parsed.original, canonical: parsed.canonical, ats: parsed.ats } : null;
  const location = parseLinkedInLocation(item.location);
  const jobType = item.title ? inferJobType(item.title) : null;
  const term = item.title ? inferTerm(item.title) : null;
  const am = classifyApplicationMethod(item.easyApply, external);
  const from = (v: unknown, o: FieldOrigin): FieldOrigin => (v ? o : "unknown");
  return {
    linkedinJobId: item.jobId, linkedinUrl: item.url, title: item.title, company: item.company, location, locationText: item.location, jobType, term, external,
    applicationMethod: am.method,
    provenance: { title: from(item.title, item.provenance), company: from(item.company, item.provenance), location: from(location, item.provenance), jobType: from(jobType, "inferred"), term: from(term, "inferred"), applicationMethod: am.origin },
  };
}
