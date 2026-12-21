/**
 * LinkedIn discovery configuration without new settings: the owner's enabled search profiles (title keywords, job
 * types, provinces, arrangements) become LinkedIn job-search links. The owner opens each link in their own browser and
 * turns on the job alert there; LinkedIn then emails new matches, which ProRez imports. Changing a profile changes the
 * suggested links: no source change, no adapter-specific preferences.
 */
import type { JobType, Province, WorkArrangement } from "../../types";

export interface ProfileForLinkedIn { name: string; titleKeywords: string[]; jobTypes: JobType[]; provinces: Province[]; arrangements: WorkArrangement[] }

const PROVINCE_LABEL: Record<Province, string> = { AB: "Alberta", BC: "British Columbia", MB: "Manitoba", NB: "New Brunswick", NL: "Newfoundland and Labrador", NS: "Nova Scotia", NT: "Northwest Territories", NU: "Nunavut", ON: "Ontario", PE: "Prince Edward Island", QC: "Quebec", SK: "Saskatchewan", YT: "Yukon" };
/** LinkedIn's public search filters: experience level (1 internship, 2 entry level) and workplace type (1 on-site, 2 remote, 3 hybrid). */
const EXPERIENCE: Record<JobType, string> = { internship: "1", co_op: "1", new_grad: "2", junior: "2" };
const WORKPLACE: Record<WorkArrangement, string> = { onsite: "1", remote: "2", hybrid: "3" };

export interface LinkedInSearchLink { profile: string; label: string; url: string }

/** One link per keyword (LinkedIn alerts are per search), recent postings first (past 24 hours). At most 12 links. */
export function linkedinSearchLinks(profiles: readonly ProfileForLinkedIn[]): LinkedInSearchLink[] {
  const out: LinkedInSearchLink[] = [];
  for (const p of profiles) {
    const keywords = p.titleKeywords.length ? p.titleKeywords : [p.name];
    const locations = p.provinces.length ? p.provinces.map((x) => `${PROVINCE_LABEL[x]}, Canada`) : ["Canada"];
    for (const kw of keywords.slice(0, 4)) for (const loc of locations.slice(0, 3)) {
      const q = new URLSearchParams({ keywords: kw, location: loc, f_TPR: "r86400", sortBy: "DD" });
      const exp = [...new Set(p.jobTypes.map((t) => EXPERIENCE[t]))];
      if (exp.length) q.set("f_E", exp.join(","));
      if (p.arrangements.length) q.set("f_WT", p.arrangements.map((a) => WORKPLACE[a]).join(","));
      out.push({ profile: p.name, label: `${kw} · ${loc}`, url: `https://www.linkedin.com/jobs/search/?${q.toString()}` });
      if (out.length >= 12) return out;
    }
  }
  return out;
}
