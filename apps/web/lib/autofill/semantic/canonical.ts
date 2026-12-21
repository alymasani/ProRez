/**
 * Resolver v2 canonical field registry: one entry per canonical id (the existing intents of `intents.ts`, so the
 * Answer Bank, facts and the deterministic rules keep one vocabulary), with normalized alias phrases and the
 * concepts a field MUST mention to be that canonical field.
 *
 * Aliases are written in plain words; they are reduced to concepts by `concepts()` (synonyms collapse to one
 * concept, filler words drop out). Adding a paraphrase here generalizes to every portal: there are no
 * employer-specific or portal-specific keys in this file.
 */
import type { ControlKind } from "../protocol";
import type { Intent } from "../intents";
import { normalizeQuestion } from "../intents";

// ---------------------------------------------------------------------------------------------------------------
// Concept vocabulary
// ---------------------------------------------------------------------------------------------------------------

/** Multi-word synonyms first (matched on the normalized text before single words). */
const PHRASES: [RegExp, string][] = [
  [/\be ?mail address\b/g, " EMAIL "], [/\bphone number\b|\bcontact number\b|\bmobile number\b|\bcell number\b/g, " PHONE "],
  [/\bgo by\b|\bknown as\b|\bnick ?name\b/g, " PREFERRED NAME "], [/\bzip code\b|\bpostal code\b|\bpost code\b/g, " POSTAL "],
  [/\bstate province\b|\bprovince state\b/g, " REGION "], [/\bfield of study\b|\barea of study\b|\bprogram of study\b|\bprogramme of study\b/g, " FIELD "],
  [/\bhigh school\b/g, " HIGHSCHOOL "], [/\bweb ?site\b|\bweb page\b|\bhome ?page\b|\bpersonal site\b/g, " WEBSITE "],
  [/\bmost recent\b|\bpresent\b/g, " CURRENT "], [/\bstart working\b|\bbegin working\b|\bstart work\b/g, " START "],
  [/\bfind out\b|\bcome across\b|\blearn about\b|\blearn of\b/g, " SOURCE "], [/\bnotice period\b|\bweeks notice\b/g, " NOTICE "],
  [/\bon ?site\b|\bin person\b|\bwork model\b|\bwork setting\b/g, " ARRANGEMENT "], [/\bwork term\b|\bco ?op\b/g, " INTERNSHIP "],
  [/\bcountry code\b|\barea code\b|\bdial(ing)? code\b|\bcalling code\b/g, " DIALCODE "],
];

const WORDS: Record<string, string> = {
  first: "FIRST", given: "FIRST", forename: "FIRST", firstname: "FIRST",
  last: "LAST", family: "LAST", surname: "LAST", lastname: "LAST",
  name: "NAME", names: "NAME", full: "FULL", legal: "FULL",
  preferred: "PREFERRED", nickname: "PREFERRED",
  email: "EMAIL", mail: "EMAIL", phone: "PHONE", mobile: "PHONE", cell: "PHONE", telephone: "PHONE", tel: "PHONE",
  linkedin: "LINKEDIN", github: "GITHUB", portfolio: "WEBSITE", website: "WEBSITE", blog: "WEBSITE",
  url: "URL", link: "URL", links: "URL", profile: "URL", handle: "URL",
  city: "CITY", town: "CITY", municipality: "CITY",
  province: "REGION", state: "REGION", territory: "REGION", region: "REGION",
  country: "COUNTRY", nation: "COUNTRY",
  location: "LOCATION", located: "LOCATION", based: "LOCATION", reside: "LOCATION", residence: "LOCATION", live: "LOCATION", living: "LOCATION", where: "LOCATION",
  school: "SCHOOL", university: "SCHOOL", college: "SCHOOL", institution: "SCHOOL", institute: "SCHOOL", alma: "SCHOOL",
  degree: "DEGREE", diploma: "DEGREE", qualification: "DEGREE", credential: "DEGREE", education: "EDUCATION",
  major: "FIELD", discipline: "FIELD", concentration: "FIELD", specialization: "FIELD", specialisation: "FIELD", program: "FIELD", programme: "FIELD",
  graduation: "GRAD", graduate: "GRAD", graduating: "GRAD", grad: "GRAD", completion: "GRAD", convocation: "GRAD",
  employer: "EMPLOYER", company: "EMPLOYER", organization: "EMPLOYER", organisation: "EMPLOYER", firm: "EMPLOYER", workplace: "EMPLOYER",
  title: "TITLE", role: "TITLE", position: "TITLE", job: "TITLE", designation: "TITLE",
  current: "CURRENT", currently: "CURRENT", latest: "CURRENT",
  start: "START", begin: "START", commence: "START", join: "START", available: "START", availability: "START", earliest: "START",
  relocate: "RELOCATE", relocation: "RELOCATE", relocating: "RELOCATE", move: "RELOCATE", moving: "RELOCATE",
  hear: "SOURCE", heard: "SOURCE", source: "SOURCE", discover: "SOURCE", discovered: "SOURCE",
  salary: "SALARY", compensation: "SALARY", pay: "SALARY", wage: "SALARY", remuneration: "SALARY", rate: "SALARY",
  expectation: "EXPECT", expectations: "EXPECT", expected: "EXPECT", desired: "EXPECT", requirement: "EXPECT", requirements: "EXPECT",
  pronounce: "PRONOUNCE", pronunciation: "PRONOUNCE", phonetic: "PRONOUNCE",
  referred: "REFERRED", referral: "REFERRED",
  previously: "BEFORE", formerly: "BEFORE", before: "BEFORE", ever: "BEFORE", former: "BEFORE", past: "BEFORE",
  worked: "EMPLOYED", employed: "EMPLOYED", employee: "EMPLOYED",
  notice: "NOTICE", willing: "WILLING", open: "WILLING",
  end: "END", finish: "END", until: "END", conclude: "END",
  duration: "DURATION", length: "DURATION", months: "DURATION",
  remote: "ARRANGEMENT", hybrid: "ARRANGEMENT", onsite: "ARRANGEMENT", office: "ARRANGEMENT", arrangement: "ARRANGEMENT", telework: "ARRANGEMENT",
};

/** Words that carry no field identity (question scaffolding). */
const STOP = new Set(("a an the of to in on at for with by from and or your you yours my me i we us our please enter provide "
  + "what which is are do does did will would can could should may if any kindly here list type select choose fill "
  + "this that these those it its be been being have has had am e g eg etc optional required yes no about")
  .split(" "));

/** Concepts that only refine (they weigh less when computing similarity). */
export const LIGHT_CONCEPTS = new Set(["URL", "CURRENT", "NAME", "LOCATION", "EXPECT", "WILLING", "FULL"]);

/** Normalized text → concept multiset (as a set of distinct tokens; unknown words stay as themselves). */
export function concepts(text: string): string[] {
  let s = ` ${normalizeQuestion(text)} `;
  for (const [re, c] of PHRASES) s = s.replace(re, c);
  const out = new Set<string>();
  for (const w of s.split(/\s+/)) {
    if (!w || w === "{employer}") continue;
    if (/^[A-Z]+$/.test(w)) { out.add(w); continue; }
    if (STOP.has(w)) continue;
    const mapped = WORDS[w] ?? WORDS[w.replace(/s$/, "")];
    out.add(mapped ?? w.replace(/(ing|ed|es|s)$/, "") );
  }
  return [...out];
}

// ---------------------------------------------------------------------------------------------------------------
// Registry
// ---------------------------------------------------------------------------------------------------------------

export interface CanonicalField {
  id: Intent;
  /** Plain description (also sent to the AI fallback as the meaning of the id). */
  description: string;
  /** Paraphrases of the question; each is reduced to concepts. */
  aliases: string[];
  /** At least one of these concept sets must be fully present in the field (the identity of the field). */
  requireAny: string[][];
  /** The value is a yes/no answer (only an affirmative, single question may take it). */
  boolean?: boolean;
  controls?: ControlKind[];
}

const TEXTUAL: ControlKind[] = ["text", "email", "tel", "url", "textarea", "combobox", "select", "number"];

export const CANONICAL_FIELDS: CanonicalField[] = [
  { id: "name.first", description: "Applicant's legal first (given) name", aliases: ["first name", "given name", "forename", "legal first name", "first name as it appears on official documents"], requireAny: [["FIRST", "NAME"], ["FIRST"]], controls: TEXTUAL },
  { id: "name.last", description: "Applicant's legal last (family) name", aliases: ["last name", "family name", "surname", "legal last name"], requireAny: [["LAST", "NAME"], ["LAST"]], controls: TEXTUAL },
  { id: "name.full", description: "Applicant's full legal name", aliases: ["full name", "legal name", "full legal name", "your name", "applicant name", "candidate name"], requireAny: [["NAME"]], controls: TEXTUAL },
  { id: "name.preferred", description: "Name the applicant prefers to be called", aliases: ["preferred name", "preferred first name", "name you go by", "what should we call you", "nickname"], requireAny: [["PREFERRED", "NAME"], ["call"]], controls: TEXTUAL },
  { id: "email", description: "Applicant's email address", aliases: ["email", "email address", "contact email", "personal email"], requireAny: [["EMAIL"]], controls: TEXTUAL },
  { id: "phone", description: "Applicant's phone number", aliases: ["phone", "phone number", "mobile", "cell phone", "telephone", "contact number", "best number to reach you"], requireAny: [["PHONE"], ["number", "reach"]], controls: TEXTUAL },
  { id: "location.city", description: "City the applicant currently lives in", aliases: ["city", "current city", "city of residence", "city you live in", "town or city", "which city are you based in"], requireAny: [["CITY"]], controls: TEXTUAL },
  { id: "location.region", description: "Province or state the applicant lives in", aliases: ["province", "state", "province or state", "state or province", "region", "province of residence", "province you live in"], requireAny: [["REGION"]], controls: TEXTUAL },
  { id: "location.country", description: "Country the applicant lives in", aliases: ["country", "country of residence", "country you live in", "current country"], requireAny: [["COUNTRY"]], controls: TEXTUAL },
  { id: "location.full", description: "Applicant's current location as 'City, Region'", aliases: ["location", "current location", "where are you located", "where are you based", "where do you live", "city and province"], requireAny: [["LOCATION"], ["CITY", "REGION"]], controls: TEXTUAL },
  { id: "link.linkedin", description: "URL of the applicant's LinkedIn profile", aliases: ["linkedin", "linkedin profile", "linkedin url", "link to your linkedin profile", "linkedin profile url"], requireAny: [["LINKEDIN"]], controls: ["text", "url", "textarea"] },
  { id: "link.github", description: "URL of the applicant's GitHub profile", aliases: ["github", "github profile", "github url", "link to your github", "github username"], requireAny: [["GITHUB"]], controls: ["text", "url", "textarea"] },
  { id: "link.portfolio", description: "URL of the applicant's personal website or portfolio", aliases: ["portfolio", "website", "personal website", "portfolio url", "portfolio link", "personal website url", "other website"], requireAny: [["WEBSITE"]], controls: ["text", "url"] },
  { id: "education.school", description: "Name of the applicant's current or most recent university or college", aliases: ["school", "university", "college", "school name", "university name", "institution", "name of institution", "which university do you attend", "where did you study"], requireAny: [["SCHOOL"], ["study", "LOCATION"]], controls: TEXTUAL },
  { id: "education.degree", description: "Applicant's degree (e.g. BSc) or highest degree level", aliases: ["degree", "degree type", "degree level", "highest degree", "highest level of education", "level of education completed", "qualification"], requireAny: [["DEGREE"], ["EDUCATION", "level"]], controls: TEXTUAL },
  { id: "education.field", description: "Applicant's field of study or major", aliases: ["field of study", "major", "discipline", "area of study", "program", "what are you studying", "concentration"], requireAny: [["FIELD"], ["study"]], controls: TEXTUAL },
  { id: "education.end", description: "Applicant's (expected) graduation month and year", aliases: ["graduation date", "expected graduation date", "graduation year", "when do you graduate", "expected completion date", "anticipated graduation"], requireAny: [["GRAD"]], controls: ["text", "select", "combobox", "number"] },
  { id: "employer.current", description: "Name of the applicant's current employer", aliases: ["current employer", "current company", "current organization", "most recent employer", "where do you currently work", "present employer"], requireAny: [["CURRENT", "EMPLOYER"], ["CURRENT", "work"]], controls: TEXTUAL },
  { id: "title.current", description: "Applicant's current job title", aliases: ["current title", "current job title", "current role", "current position", "most recent job title"], requireAny: [["CURRENT", "TITLE"]], controls: TEXTUAL },
  { id: "availability.start", description: "Owner-confirmed earliest start date", aliases: ["earliest start date", "start date", "when can you start", "availability to start", "date available", "when would you be able to start", "when are you available to begin"], requireAny: [["START"]] },
  { id: "relocation.willing", description: "Owner-confirmed yes/no: willing to relocate", aliases: ["willing to relocate", "open to relocation", "would you relocate", "willing to move", "open to relocating for this role"], requireAny: [["RELOCATE"]], boolean: true },
  { id: "source.how_heard", description: "Owner-confirmed answer to how they heard about the job", aliases: ["how did you hear about us", "how did you hear about this job", "where did you find this posting", "referral source", "source", "how did you learn about this position"], requireAny: [["SOURCE"]] },
  { id: "compensation.expectation", description: "Owner-confirmed salary expectation", aliases: ["salary expectation", "expected salary", "desired salary", "compensation expectations", "desired pay", "expected hourly rate"], requireAny: [["SALARY"]] },
  { id: "notice_period", description: "Owner-confirmed notice period", aliases: ["notice period", "how much notice do you need to give", "weeks notice"], requireAny: [["NOTICE"]] },
  { id: "employment.previous_with_employer", description: "Owner-confirmed yes/no: previously employed by this employer", aliases: ["have you previously worked for {employer}", "have you ever been employed by {employer}", "former employee", "have you worked here before"], requireAny: [["BEFORE", "EMPLOYED"]], boolean: true },
  { id: "referral.was_referred", description: "Owner-confirmed yes/no: referred by an employee", aliases: ["were you referred", "were you referred by an employee", "employee referral"], requireAny: [["REFERRED"]], boolean: true },
  { id: "availability.end", description: "Owner-confirmed latest date they are available until (internship/co-op end)", aliases: ["available until", "latest end date of your internship", "end date of your availability", "until when are you available", "co op end date"], requireAny: [["END", "START"], ["END", "INTERNSHIP"]] },
  { id: "internship.duration", description: "Owner-confirmed preferred internship or co-op duration in months", aliases: ["internship duration", "how many months is your work term", "preferred internship length", "how long is your co op", "length of work term", "how many months are you available"], requireAny: [["DURATION"]] },
  { id: "work.arrangement", description: "Owner-confirmed accepted work arrangements (remote, hybrid, on-site)", aliases: ["preferred work arrangement", "are you comfortable working on site", "are you open to hybrid work", "can you work in the office", "work model preference", "remote or on site"], requireAny: [["ARRANGEMENT"]] },
  { id: "name.pronunciation", description: "Owner-confirmed name pronunciation", aliases: ["name pronunciation", "how do you pronounce your name", "phonetic spelling of your name"], requireAny: [["PRONOUNCE"]], controls: TEXTUAL },
];

export const CANONICAL_BY_ID = new Map<string, CanonicalField>(CANONICAL_FIELDS.map((c) => [c.id, c]));

/** Precomputed alias concepts. */
export const ALIAS_CONCEPTS: { id: Intent; concepts: string[] }[] = CANONICAL_FIELDS.flatMap((c) => c.aliases.map((a) => ({ id: c.id, concepts: concepts(a) })));
