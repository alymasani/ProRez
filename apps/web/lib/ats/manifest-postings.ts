import { assessDescription } from "../jobs/description";
import { normalizePosting, type NormalizeResult } from "./normalize";
import type { ProviderPosting } from "./types";

const SENIOR_TITLE = /^(?:senior|sr\.?|staff|principal|lead|manager|director|head of|architect)\b|\b(?:engineer|developer)[ ,–-]+(?:iii|iv|v|senior|staff|lead)\b/i;
const SOFTWARE_TITLE = /\b(?:software (?:engineer|developer|programmer|development)|(?:frontend|front.end|backend|back.end|full.stack|mobile|firmware|embedded|web) (?:software )?(?:engineer|developer|programmer)|firmware development)\b/i;
const FOREIGN_LOCATION = /\b(?:u\.?s\.?a?\.?|united states)(?:\s+only)?$/i;
const US_STATE_SUFFIX = /,\s*(?:AL|AK|AZ|AR|CO|CT|DE|FL|GA|HI|ID|IL|IN|IA|KS|KY|LA|ME|MD|MA|MI|MN|MS|MO|MT|NE|NV|NH|NJ|NM|NY|NC|ND|OH|OK|OR|PA|RI|SC|SD|TN|TX|UT|VT|VA|WA|WV|WI|WY|DC|Washington|Oregon|California)\s*$/i;
const CANADA_EXCLUDED = /\b(?:excluding|except|outside|excluding applicants from)\s+canada\b|\bcanada (?:excluded|ineligible)\b/i;
const CANADIAN_ANCHOR = /\b(?:canada|canadian|alberta|british columbia|ontario|québec|quebec|manitoba|saskatchewan|yukon|nunavut|new brunswick|nova scotia)\b|,\s*(?:AB|BC|MB|ON|QC|NB|NS|NT|NU|SK|YT)\b/i;
const SOFTWARE_WORK = /\b(?:develop|design|build|write|implement|maintain|program|code|automate|debug|deploy|test)(?:s|ing|ed)?\b[^\n.!?;]{0,96}\b(?:software|firmware|source code|code|scripts?|[a-z]+ stack|apis?|applications?|microservices?|pipelines?|automated tests?|test automation|web services?|data models?|machine learning models?)\b/i;

export function normalizeManifestPosting(posting: ProviderPosting, employerName: string): NormalizeResult {
  const countryCodes = posting.structuredLocations.flatMap((location) => location.country?.trim().toLowerCase() || []);
  const structuredForeignOnly = countryCodes.length > 0 && countryCodes.every((country) => !["ca", "can", "canada"].includes(country));
  const locationTexts = posting.locationTexts.flatMap((text) => text.split(/;|\bor\b|\s\|\s|\n/i)).filter((text) =>
    !FOREIGN_LOCATION.test(text.trim()) && !US_STATE_SUFFIX.test(text) && !CANADA_EXCLUDED.test(text) && (!structuredForeignOnly || CANADIAN_ANCHOR.test(text)),
  );
  const normalized = normalizePosting({ ...posting, locationTexts }, employerName);
  if (!normalized.ok) return normalized;
  const { job } = normalized;
  const reject = (reason: string): NormalizeResult => ({ ok: false, category: "employment_type", reason });
  if (!job.url || !/^https:\/\//i.test(job.url)) return reject("Posting has no public HTTPS job URL.");
  if (SENIOR_TITLE.test(job.title)) return reject("Posting title indicates a senior or leadership role.");
  if (assessDescription(job.description).status !== "complete" || posting.descriptionFetched === false) {
    return reject("Source did not provide a usable full description for software eligibility review.");
  }
  if (!SOFTWARE_TITLE.test(job.title) && !SOFTWARE_WORK.test(job.description ?? "")) {
    return reject("Posting does not demonstrate substantial software development duties.");
  }
  return normalized;
}

