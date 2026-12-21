/**
 * M20 profile facts for deterministic filling. Sources, in order: the approved résumé header of the package (what
 * the employer will read), then the master record (master_resumes, education/employment experiences). Derived values
 * (first/last name from a two-word full name, city/region from "City, AB", country from a Canadian or US region code,
 * field of study from "BSc Software Engineering") are labelled "derived"; anything ambiguous is left out, never guessed.
 */
import type { Provenance } from "./protocol";
import type { ProfileIntent } from "./intents";
import { CA_PROVINCES, US_STATES, type ApplicationProfile } from "./application-profile";

export interface Fact { value: string; provenance: Provenance; /** "month" facts hold YYYY-MM. */ format?: "month" }
export type ProfileFacts = Partial<Record<ProfileIntent, Fact>>;

export interface FactSources {
  master: { fullName: string; email: string; phone: string; location: string; links: { label: string; url: string }[] } | null;
  resumeHeader: { name: string; email: string; phone: string; location: string; links: { label: string; url: string }[] } | null;
  resumeLabel?: string;
  /** Explicitly owner-confirmed M21 Application Profile (legal name parts, preferred name, region, links, employment). */
  applicationProfile?: ApplicationProfile | null;
  /** Education records (kind "education"), any order. */
  education: { id: string; organization: string | null; title: string; endDate: Date | null; isCurrent: boolean }[];
  /** Employment records (kind "employment"). */
  employment: { id: string; organization: string | null; title: string; role: string | null; isCurrent: boolean }[];
}

const CA_REGIONS = CA_PROVINCES;
const US_REGIONS = new Set(Object.keys(US_STATES));

const DEGREE = /^(B\.?\s?Sc\.?|B\.?A\.?Sc\.?|B\.?\s?Eng\.?|B\.?\s?A\.?|B\.?\s?S\.?|B\.?\s?Com\.?|BBA|BCS|BMath|M\.?\s?Sc\.?|M\.?\s?Eng\.?|M\.?A\.?Sc\.?|MBA|MCS|Ph\.?\s?D\.?|Bachelor of [A-Z][a-z]+(?: [A-Z][a-z]+)?|Master of [A-Z][a-z]+(?: [A-Z][a-z]+)?)(?:\s*(?:,|in|-|–|—|:)\s*|\s+)(.+)$/;

export function splitDegree(title: string): { degree: string; field: string } | null {
  const m = title.trim().match(DEGREE);
  if (!m) return null;
  return { degree: m[1].trim(), field: m[2].replace(/\s*\(.*\)\s*$/, "").trim() };
}

const withScheme = (url: string) => (/^https?:\/\//i.test(url) ? url : `https://${url}`);

export function buildFacts(src: FactSources): ProfileFacts {
  const facts: ProfileFacts = {};
  const put = (intent: ProfileIntent, value: string | null | undefined, provenance: Provenance, format?: "month") => {
    const v = (value ?? "").trim();
    if (v && !facts[intent]) facts[intent] = { value: v, provenance, ...(format ? { format } : {}) };
  };
  const resume = (field: string): Provenance => ({ source: "resume", ref: field, label: `${src.resumeLabel ?? "Approved résumé"} header: ${field}` });
  const master = (field: string): Provenance => ({ source: "profile", ref: field, label: `Master profile: ${field}` });
  const appProf = (field: string): Provenance => ({ source: "profile", ref: `application_profile.${field}`, label: `Application Profile: ${field}` });
  const derived = (from: string): Provenance => ({ source: "derived", ref: from, label: `Derived from ${from}` });

  const ap = src.applicationProfile ?? null;
  const h = src.resumeHeader, m = src.master;

  // M21 invariant: legal name components & preferred name come ONLY from explicitly confirmed Application Profile.
  // Never infer legal first/last name by splitting a résumé header.
  if (ap) {
    put("name.first", ap.legalFirstName, appProf("legal first name"));
    put("name.last", ap.legalLastName, appProf("legal last name"));
    put("name.preferred", ap.preferredName, appProf("preferred name"));
    if (ap.legalFirstName && ap.legalLastName) {
      const fullLegal = [ap.legalFirstName, ap.middleName, ap.legalLastName].filter(Boolean).join(" ");
      put("name.full", fullLegal, appProf("legal full name"));
    }
    put("email", ap.email, appProf("email"));
    put("phone", ap.phone, appProf("phone"));
    put("location.city", ap.city, appProf("city"));
    put("location.region", ap.provinceOrState, appProf("province/state"));
    put("location.country", ap.country, appProf("country"));
    if (ap.city && ap.provinceOrState) {
      put("location.full", `${ap.city}, ${ap.provinceOrState}`, appProf("location"));
    }
    if (ap.linkedinUrl) put("link.linkedin", withScheme(ap.linkedinUrl), appProf("LinkedIn"));
    if (ap.githubUrl) put("link.github", withScheme(ap.githubUrl), appProf("GitHub"));
    if (ap.portfolioUrl) put("link.portfolio", withScheme(ap.portfolioUrl), appProf("portfolio"));
    // Owner-confirmed expected graduation wins over the master education record's end date.
    put("education.end", ap.education?.expectedGraduation, appProf("expected graduation"), "month");
    put("employer.current", ap.currentEmployer, appProf("current employer"));
    put("title.current", ap.currentTitle, appProf("current title"));
  }

  put("name.full", h?.name, resume("name")); put("name.full", m?.fullName, master("name"));
  put("email", h?.email, resume("email")); put("email", m?.email, master("email"));
  put("phone", h?.phone, resume("phone")); put("phone", m?.phone, master("phone"));
  put("location.full", h?.location, resume("location")); put("location.full", m?.location, master("location"));

  const loc = facts["location.full"]?.value ?? "";
  const lp = loc.split(",").map((x) => x.trim()).filter(Boolean);
  if (lp.length === 2 || lp.length === 3) {
    put("location.city", lp[0], derived("location"));
    const region = lp[1].toUpperCase();
    if (CA_REGIONS[region] || Object.values(CA_REGIONS).some((n) => n.toUpperCase() === region)) {
      put("location.region", lp[1], derived("location"));
      put("location.country", "Canada", derived("location (Canadian province)"));
    } else if (US_REGIONS.has(region) || Object.values(US_STATES).some((n) => n.toUpperCase() === region)) {
      put("location.region", lp[1], derived("location"));
      put("location.country", "United States", derived("location (US state)"));
    }
    if (lp.length === 3 && /^(canada|united states|usa)$/i.test(lp[2])) {
      put("location.country", /canada/i.test(lp[2]) ? "Canada" : "United States", derived("location"));
    }
  }

  for (const [links, prov] of [[h?.links ?? [], resume("links")], [m?.links ?? [], master("links")]] as const) {
    for (const l of links) {
      const url = withScheme(l.url.trim());
      if (/linkedin\.com\//i.test(url)) put("link.linkedin", url, prov);
      else if (/github\.com\//i.test(url)) put("link.github", url, prov);
      else if (/^https?:\/\/[^/]+\.[a-z]{2,}/i.test(url)) put("link.portfolio", url, prov);
    }
  }

  // Education: the current programme, else the most recent one. Two current programmes → ambiguous, left out.
  const edu = src.education.filter((e) => e.organization);
  const current = edu.filter((e) => e.isCurrent);
  const chosen = current.length === 1 ? current[0] : current.length > 1 ? null : [...edu].sort((a, b) => (b.endDate?.getTime() ?? 0) - (a.endDate?.getTime() ?? 0))[0] ?? null;
  if (chosen) {
    const p = (f: string): Provenance => ({ source: "profile", ref: `experience:${chosen.id}`, label: `Master profile education: ${f}` });
    put("education.school", chosen.organization, p("school"));
    const split = splitDegree(chosen.title);
    if (split) { put("education.degree", split.degree, p("degree")); put("education.field", split.field, { ...p("field of study"), source: "derived" }); }
    else put("education.degree", chosen.title, p("degree"));
    if (chosen.endDate) put("education.end", chosen.endDate.toISOString().slice(0, 7), p("end date"), "month");
  }

  // Do NOT infer currentEmployer from active student organizations, clubs, capstones, or project participation.
  // If the owner has explicitly saved their Application Profile and left currentEmployer unset, abstain.
  const NON_EMPLOYER_ORG_RE = /\b(student organi[sz]ation|student club|student team|student society|student chapter|capstone|university of|college of)\b/i;
  if (!ap?.updatedAt) {
    const jobs = src.employment.filter((e) => e.isCurrent && e.organization && !NON_EMPLOYER_ORG_RE.test(e.organization));
    if (jobs.length === 1) {
      const p: Provenance = { source: "profile", ref: `experience:${jobs[0].id}`, label: "Master profile: current employment" };
      put("employer.current", jobs[0].organization, p);
      put("title.current", jobs[0].role || jobs[0].title, p);
    }
  }
  return facts;
}

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

/** Formats a YYYY-MM fact for a control, or null when the expected format is unclear. */
export function formatMonth(ym: string, control: string, placeholder: string | null | undefined): string | null {
  const [y, mo] = ym.split("-").map(Number);
  if (!y || !mo) return null;
  const ph = (placeholder ?? "").toLowerCase();
  if (control === "month") return ym;
  if (control === "date") return null; // a day is not part of the fact
  if (control === "number") return /\byyyy\b|year/.test(ph) || !ph ? String(y) : null;
  if (/dd/.test(ph)) return null;
  if (/mm\s*\/\s*yyyy/.test(ph)) return `${String(mo).padStart(2, "0")}/${y}`;
  if (/yyyy\s*-\s*mm/.test(ph)) return ym;
  if (/^yyyy$/.test(ph.trim())) return String(y);
  return `${MONTHS[mo - 1]} ${y}`;
}
