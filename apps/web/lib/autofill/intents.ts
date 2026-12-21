/**
 * M20 deterministic field understanding: question normalization, context facets, sensitive-declaration detection and
 * the profile/Answer Bank intent rules. Pure functions (no DB, no model).
 *
 * Mapping principle (adapted from ChamPro/ats-autofill's qualifier rule, MIT; independently written): a keyword is
 * never enough when a qualifier changes WHOSE value or WHICH value the field asks for ("emergency contact phone",
 * "company name", "phone extension", "graduation date" vs "start date"). Every rule therefore has explicit positive
 * and negative context, and two matching rules mean ambiguity: the resolver abstains rather than guessing.
 */
import type { ControlKind, FieldDescriptor } from "./protocol";

// ---------------------------------------------------------------------------------------------------------------
// Normalization
// ---------------------------------------------------------------------------------------------------------------

export const EMPLOYER_TOKEN = "{employer}";

/** Lowercase, accent-free, punctuation-free; required markers removed; the employer's name replaced by a token. */
export function normalizeQuestion(text: string, employer?: string | null): string {
  let s = (text ?? "").normalize("NFKD").replace(/[̀-ͯ]/g, "").toLowerCase();
  s = s.replace(/\((?:required|optional)\)|\*|✱/g, " ");
  if (employer) {
    for (const variant of employerVariants(employer)) s = s.split(variant).join(` ${EMPLOYER_TOKEN} `);
  }
  s = s.replace(/[’']/g, "").replace(/[^a-z0-9{}]+/g, " ").replace(/\s+/g, " ").trim();
  return s;
}

/** Comparable employer key ("Acme Robotics, Inc." → "acme robotics"). */
export function employerKey(company: string): string {
  return company.normalize("NFKD").replace(/[̀-ͯ]/g, "").toLowerCase()
    .replace(/[,.]/g, " ").replace(/\b(inc|incorporated|ltd|limited|llc|corp|corporation|co|company|plc|gmbh|ulc)\b/g, " ")
    .replace(/[^a-z0-9]+/g, " ").replace(/\s+/g, " ").trim();
}

function employerVariants(company: string): string[] {
  const full = company.normalize("NFKD").replace(/[̀-ͯ]/g, "").toLowerCase().trim();
  const key = employerKey(company);
  return [...new Set([full, key])].filter((v) => v.length >= 3).sort((a, b) => b.length - a.length);
}

// ---------------------------------------------------------------------------------------------------------------
// Context facets (jurisdiction, time, polarity): two questions that differ in any of these are different questions.
// ---------------------------------------------------------------------------------------------------------------

export interface Facets { jurisdiction: string | null; temporal: "current" | "future" | "current_or_future" | null; polarity: "affirmative" | "negated" }

const PROVINCES: [RegExp, string][] = [
  [/\bontario\b/, "CA-ON"], [/\bquebec\b/, "CA-QC"], [/\bbritish columbia\b/, "CA-BC"], [/\balberta\b/, "CA-AB"],
  [/\bmanitoba\b/, "CA-MB"], [/\bsaskatchewan\b/, "CA-SK"], [/\bnova scotia\b/, "CA-NS"], [/\bnew brunswick\b/, "CA-NB"],
  [/\bnewfoundland\b/, "CA-NL"], [/\bprince edward island\b/, "CA-PE"],
];

export function extractFacets(question: string): Facets {
  const q = normalizeQuestion(question);
  const found = new Set<string>();
  if (/\bcanad/.test(q)) found.add("CA");
  if (/\b(united states|usa|u s a|u s|us citizen|america|american)\b/.test(q) || /\bthe us\b/.test(q)) found.add("US");
  if (/\b(united kingdom|uk|britain)\b/.test(q)) found.add("GB");
  if (/\b(european union|eu)\b/.test(q)) found.add("EU");
  for (const [re, code] of PROVINCES) if (re.test(q)) found.add(code);
  const jurisdiction = found.size === 0 ? null : found.size === 1 ? [...found][0] : [...found].sort().join("+");
  const future = /\b(future|will you (?:now or )?(?:ever )?(?:need|require)|going forward|at any (?:point|time)|later)\b/.test(q);
  const current = /\b(currently|current|at this time|presently|right now|now)\b/.test(q);
  const temporal = /\bnow or in the future\b|\bnow or future\b/.test(q) ? "current_or_future" : future && current ? "current_or_future" : future ? "future" : current ? "current" : null;
  const polarity = /\b(not|never|no longer|dont|doesnt|didnt|wont|isnt|arent|havent|hasnt|cannot|cant|unable|unwilling|unavailable|decline|refuse)\b/.test(q) ? "negated" : "affirmative";
  return { jurisdiction, temporal, polarity };
}

// ---------------------------------------------------------------------------------------------------------------
// Field text
// ---------------------------------------------------------------------------------------------------------------

/** Split identifiers into words: "firstName" / "first_name" / "cards[x][field0]" → "first name". */
export function idWords(s: string | null | undefined): string {
  if (!s) return "";
  return s.replace(/([a-z])([A-Z])/g, "$1 $2").replace(/[\[\]_\-.:]+/g, " ").replace(/\b[0-9a-f]{8,}\b/gi, " ").replace(/\s+/g, " ").trim().toLowerCase();
}

export interface FieldText { label: string; hay: string; section: string; ac: string }

export function fieldText(d: FieldDescriptor): FieldText {
  const label = normalizeQuestion(d.label);
  const parts = [d.label, d.labels.html, d.labels.aria, d.labels.legend, d.labels.placeholder, idWords(d.name), idWords(d.domId), idWords(d.providerKey)];
  return { label, hay: normalizeQuestion(parts.filter(Boolean).join(" | ")), section: normalizeQuestion(d.section ?? ""), ac: (d.autocomplete ?? "").toLowerCase().trim() };
}

// ---------------------------------------------------------------------------------------------------------------
// Sensitive declarations (checked FIRST; anything matching is never filled automatically)
// ---------------------------------------------------------------------------------------------------------------

export type SensitiveCategory =
  | "work_authorization" | "sponsorship" | "immigration" | "self_identification" | "disability" | "criminal_history"
  | "age" | "attestation";

const SENSITIVE: [SensitiveCategory, RegExp][] = [
  ["sponsorship", /\bsponsor/],
  ["work_authorization", /\b(authori[sz]ed|authori[sz]ation|eligible|eligibility|legally (?:able|permitted|entitled)|entitled|right) to (?:work|be employed)\b|\bwork (?:authori[sz]ation|permit|eligibility|status)\b|\blegal(?:ly)? (?:able|right|status)\b/],
  ["immigration", /\bvisa\b|\bimmigration\b|\bh ?1 ?b\b|\bopt\b|\bcpt\b|\bstudy permit\b|\bpermanent resident|\bcitizen|\bnationality\b|\bpr status\b|\brefugee\b/],
  ["disability", /\bdisab|\baccommodat|\bimpairment\b/],
  ["self_identification", /\bgender\b|\bpronoun|\bsex\b|\brace\b|\bracial\b|\bethnic|\bhispanic|\blatin[aox]\b|\bindigenous\b|\baboriginal\b|\bfirst nations\b|\bvisible minorit|\bveteran|\bmilitary\b|\bsexual orientation\b|\blgbt|\btransgender\b|\bmarital\b|\breligio|\bfamily status\b|\bself identif|\bequal (?:employment )?opportunit|\beeo\b|\bdemographic/],
  ["criminal_history", /\bcriminal\b|\bconvict|\bfelon|\boffen[cs]e|\bbackground check\b|\bpardon\b/],
  ["age", /\bdate of birth\b|\bbirth ?date\b|\bbirthday\b|\bdob\b|\bat least 1[689]\b|\bover (?:the age of )?1[689]\b|\bage\b|\byears of age\b|\bminor\b/],
  ["attestation", /\bconsent|\bcertif(?:y|ies)\b|\battest|\backnowledg|\bi agree\b|\bagree to\b|\bterms (?:and|&) conditions\b|\bprivacy (?:policy|notice|statement)\b|\bsignature\b|\bsign here\b|\be ?sign|\bdeclar(?:e|ation)\b|\baccurate and complete\b|\btrue and (?:correct|complete)\b|\bopt in\b|\bsms\b|\btext messages?\b|\bmarketing\b|\bi (?:hereby )?authori[sz]e\b|\bpermission to (?:contact|share|store|retain|use)\b|\b(?:contact|reach out to) me\b|\b(?:retain|store|keep) my (?:information|data|application|resume)\b|\btalent (?:pool|community|network)\b|\b(?:other|future) (?:job )?(?:opportunities|openings|roles|positions)\b/],
];

// "Legal Name" (Workday's name section) is identity, not a legal declaration.
const SENSITIVE_SECTIONS = /\bvoluntary\b|\bself identif|\bequal (?:employment )?opportunit|\beeo\b|\bdemographic|\bdiversity\b|\bdisability\b|\bveteran|\blegal\b(?! names?\b)|\bwork authori[sz]ation\b|\bimmigration\b|\bconsent\b|\battestation\b|\bdeclaration\b/;

export function sensitiveCategory(d: FieldDescriptor): SensitiveCategory | null {
  const t = fieldText(d);
  const text = `${t.hay} ${normalizeQuestion(d.labels.describedBy ?? "")}`;
  for (const [cat, re] of SENSITIVE) if (re.test(text)) return cat;
  if (t.section && SENSITIVE_SECTIONS.test(t.section)) {
    for (const [cat, re] of SENSITIVE) if (re.test(t.section)) return cat;
    return "self_identification";
  }
  // A lone checkbox is almost always a consent/acknowledgement; never tick it automatically.
  if (d.control === "checkbox") return "attestation";
  return null;
}

// ---------------------------------------------------------------------------------------------------------------
// Intents
// ---------------------------------------------------------------------------------------------------------------

/** Profile-fact intents (values come from the master record or the approved résumé header). */
export type ProfileIntent =
  | "name.first" | "name.last" | "name.full" | "name.preferred" | "email" | "phone"
  | "location.city" | "location.region" | "location.country" | "location.full"
  | "link.linkedin" | "link.github" | "link.portfolio"
  | "education.school" | "education.degree" | "education.field" | "education.end"
  | "employer.current" | "title.current";

/** Non-sensitive Answer Bank intents (values only from owner-confirmed answers). */
export type AnswerIntent =
  | "availability.start" | "relocation.willing" | "source.how_heard" | "compensation.expectation" | "notice_period"
  | "employment.previous_with_employer" | "referral.was_referred" | "name.pronunciation"
  | "availability.end" | "internship.duration" | "work.arrangement";

export type Intent = ProfileIntent | AnswerIntent;

export const OTHER_PERSON = /\b(emergency|reference|referee|referrer|referred by|referral name|guarantor|guardian|parent|spouse|partner|beneficiary|relative|supervisor|manager|recruiter|next of kin|contact person|hiring manager|employee name|referring|who referred|person who|whom)s?\b/;
/** A preference or a request ("office you'd like", "university we should recruit from") is not the owner's current fact. */
export const PREFERENCE = /\b(prefer|preferred|would like|you d like|youd like|like to|recruit|target|desired|dream|interested in|recommend|suggest|favou?rite|best)\b/;
export const ORG = /\b(company|employer|organi[sz]ation|business|agency|firm|school|university|college|institution|department|team)\b/;
export const EDU_SECTION = /\beducation|\bacademic|\bschool|\buniversity|\bdegree/;
export const WORK_SECTION = /\b(employment|work) (history|experience)\b|\bexperience\b|\bprevious (employer|job)/;

export interface Rule {
  intent: Intent;
  /** Autocomplete tokens that identify the field precisely (still subject to `none`). */
  ac?: string[];
  /** Positive context tested on the combined label, aria, placeholder and identifier words. */
  any?: RegExp[];
  /** Positive context tested on the visible question text only (anchored patterns). */
  anyLabel?: RegExp[];
  none?: RegExp[];
  /** Section must (not) match. */
  sectionNone?: RegExp;
  sectionAny?: RegExp;
  controls?: ControlKind[];
}

const TEXTUAL: ControlKind[] = ["text", "email", "tel", "url", "textarea", "combobox", "select", "number"];

export const RULES: Rule[] = [
  { intent: "name.first", ac: ["given-name"], any: [/\b(first|given) ?name\b/, /\bforename\b/, /\bfirstname\b/], none: [OTHER_PERSON, ORG, /\bpreferred\b|\bnick ?name\b|\buser ?name\b/], controls: TEXTUAL },
  { intent: "name.last", ac: ["family-name"], any: [/\b(last|family|sur) ?name\b/, /\blastname\b/], none: [OTHER_PERSON, ORG, /\bpreferred\b|\bmaiden\b|\buser ?name\b/], controls: TEXTUAL },
  { intent: "name.full", ac: ["name"], anyLabel: [/^(full |legal |your |candidate |applicant )?name$/], any: [/\bfull (legal )?name\b/, /\bsystemfield name\b/], none: [OTHER_PERSON, ORG, /\b(first|last|given|family|preferred|nick|middle|user|file|maiden)\b/], controls: TEXTUAL },
  { intent: "name.preferred", any: [/\bpreferred (first )?name\b/, /\bnick ?name\b/, /\bname you go by\b/], none: [OTHER_PERSON, ORG], controls: TEXTUAL },
  { intent: "name.pronunciation", any: [/\bpronunciation\b/, /\bpronounce your name\b/], none: [OTHER_PERSON], controls: TEXTUAL },
  { intent: "email", ac: ["email"], any: [/\be ?mail\b/], none: [OTHER_PERSON, /\b(company|work|school|manager)\b.*\bemail\b/, /\b(subject|newsletter|frequency|notification|alert|signature|template|format|body|preference|digest|opt)\b/], controls: TEXTUAL },
  { intent: "phone", ac: ["tel", "tel-national"], any: [/\b(phone|mobile|telephone|cell)( number)?\b/], none: [OTHER_PERSON, ORG, /\b(ext|extension|country code|area code|dial(ing)? code|calling code|phone type|device type|fax)\b/, /\b(interview|screen(ing)?|availability|available|carrier|provider|plan)\b/], controls: TEXTUAL },
  { intent: "location.city", ac: ["address-level2"], anyLabel: [/^(current )?city( of residence)?$|^city town$/], any: [/\bcurrent city\b/], none: [OTHER_PERSON, ORG, /\bbirth\b|\bpreferred\b|\boffice\b|\brelocat/], sectionNone: EDU_SECTION, controls: TEXTUAL },
  { intent: "location.region", ac: ["address-level1"], anyLabel: [/^(province|state|province state|state province|region)$/], any: [/\b(province|state) of residence\b/, /\b(state|province)\b.*\b(reside|live)\b/], none: [OTHER_PERSON, ORG, /\bstatement\b/], sectionNone: EDU_SECTION, controls: TEXTUAL },
  { intent: "location.country", ac: ["country", "country-name"], anyLabel: [/^country( of residence)?$/], any: [/\bcountry you (live|reside) in\b/], none: [OTHER_PERSON, ORG, /\b(code|phone|calling|dial|citizenship|birth|nationality)\b/], sectionNone: EDU_SECTION, controls: TEXTUAL },
  { intent: "location.full", anyLabel: [/^(current )?location$/], any: [/\bwhere are you (currently )?(located|based)\b/, /\bcurrent location\b/], none: [OTHER_PERSON, ORG, /\bpreferred\b|\boffice\b|\brelocat|\bwilling\b/], sectionNone: EDU_SECTION, controls: TEXTUAL },
  { intent: "link.linkedin", any: [/\blinked ?in\b/], none: [OTHER_PERSON, ORG, /\bhow did you (hear|find|learn)\b|\bsource\b/], controls: ["text", "url", "textarea"] },
  { intent: "link.github", any: [/\bgit ?hub\b/], none: [OTHER_PERSON, /\b(company|employer|organi[sz]ation|team|project|repo(sitory)?)\b/, /\bhow did you (hear|find|learn)\b|\bsource\b/], controls: ["text", "url", "textarea"] },
  { intent: "link.portfolio", any: [/\bportfolio\b/, /\bpersonal (web ?site|site|page)\b/], anyLabel: [/^(web ?site|website url|personal url|other website)$/], none: [OTHER_PERSON, ORG, /\bhow did you (hear|find|learn)\b|\bsource\b/], controls: ["text", "url"] },
  { intent: "education.school", any: [/\b(school|university|college|institution)( name)?\b/], none: [OTHER_PERSON, PREFERENCE, /\bhigh school\b|\bemployer\b|\bcompany\b|\bcurrent(ly)? (employ|work)/, /\b(start|end|graduation|grad) (date|year)\b|\bdegree\b|\bgpa\b|\bmajor\b|\bdiscipline\b|\bfield\b|\bspeciali[sz]|\bconcentrat|\barea (of|you)\b|\bcourses?\b/], sectionNone: WORK_SECTION, controls: TEXTUAL },
  { intent: "education.degree", anyLabel: [/^degree( type| level| obtained)?$/], any: [/\bdegree (type|level)\b|\bhighest (level of )?(education|degree)\b/], none: [OTHER_PERSON, /\bfield\b|\bmajor\b|\bdiscipline\b|\bdate\b|\byear\b/], controls: TEXTUAL },
  { intent: "education.field", any: [/\bfield of study\b|\bmajor\b|\bdiscipline\b|\barea of study\b|\bprogram of study\b/], none: [OTHER_PERSON, /\bminor\b/], controls: TEXTUAL },
  { intent: "education.end", any: [/\b(expected )?graduation (date|year|month)?\b|\bgrad (date|year)\b|\bexpected (to )?graduat/], none: [OTHER_PERSON, /\bhigh school\b/], controls: ["text", "date", "month", "select", "combobox", "number"] },
  { intent: "employer.current", ac: ["organization"], any: [/\bcurrent (company|employer|organi[sz]ation)\b|\bmost recent (company|employer)\b/], none: [OTHER_PERSON, /\bschool\b|\buniversity\b/], controls: TEXTUAL },
  { intent: "title.current", ac: ["organization-title"], any: [/\bcurrent (job )?(title|role|position)\b|\bmost recent (job )?title\b/], none: [OTHER_PERSON], controls: TEXTUAL },
  // Answer Bank intents
  { intent: "availability.start", any: [/\b(earliest|available|availability) (to )?start\b|\bstart date\b|\bwhen (can|could) you start\b|\bdate (you are )?available\b/], none: [OTHER_PERSON, /\bgraduat|\bend date\b/], sectionNone: new RegExp(`${EDU_SECTION.source}|${WORK_SECTION.source}`) },
  { intent: "relocation.willing", any: [/\brelocat/, /\bwilling to move\b|\bopen to moving\b/], none: [OTHER_PERSON, /\bassistance\b|\bpackage\b|\bbonus\b/] },
  { intent: "availability.end", any: [/\bavailable until\b|\bavailability end\b|\b(latest|last) (possible |available )?(end|finish) date\b|\bwhen (would|could|do|must) you (need to )?(finish|end) (your )?(internship|co ?op|work term|placement)\b|\bneed to return to school\b|\bend date (of|for) (your )?(availability|internship|co ?op|work term|placement)\b/], none: [OTHER_PERSON, /\bgraduat/], sectionNone: new RegExp(`${EDU_SECTION.source}|${WORK_SECTION.source}`) },
  { intent: "internship.duration", any: [/\b(how (many months|long)|duration|length)\b.{0,40}\b(internship|co ?op|work term|placement|term)\b|\b(internship|co ?op|work term|placement) (duration|length)\b|\bhow many months\b/], none: [OTHER_PERSON, /\bexperience\b|\bworked\b|\bnotice\b/], sectionNone: WORK_SECTION },
  { intent: "work.arrangement", any: [/\b(remote|hybrid|on ?site|in (the )?office|in person)\b.{0,30}\b(work|working|role|arrangement|basis)\b|\bwork (arrangement|model|setting|location) (preference|preferred)?\b|\b(preferred|desired) work (arrangement|model|setting)\b|\b(work|working|commute) (on ?site|in (the )?office|in person|remotely|hybrid)\b/], none: [OTHER_PERSON, /\bsalary\b|\brelocat|\bcompany\b|\bour office\b.*\bwhere\b/] },
  { intent: "source.how_heard", any: [/\bhow did you (first )?(hear|learn|find out|find|come across)\b|\bwhere did you (hear|find|see|learn)\b|\breferral source\b|\bsource of (application|referral)\b/] },
  { intent: "compensation.expectation", any: [/\b(salary|compensation|pay|wage|rate) (expectation|requirement|range|expected|desired)s?\b|\b(expected|desired) (salary|compensation|pay|hourly rate|wage)\b/] },
  { intent: "notice_period", any: [/\bnotice period\b|\bweeks? notice\b/] },
  { intent: "employment.previous_with_employer", any: [/\b(previously|ever|formerly|before) (been )?(work|worked|employed|been employed)\b.*\b(for|at|with|by)\b/, /\b(former|previous) employee\b/] , none: [OTHER_PERSON] },
  { intent: "referral.was_referred", any: [/\bwere you referred\b|\bhave you been referred\b|\breferred by an? (current )?employee\b/], none: [/\bname\b/] },
];

export const PROFILE_INTENTS = new Set<Intent>(["name.first", "name.last", "name.full", "name.preferred", "email", "phone", "location.city", "location.region", "location.country", "location.full", "link.linkedin", "link.github", "link.portfolio", "education.school", "education.degree", "education.field", "education.end", "employer.current", "title.current"]);

export interface IntentMatch { intent: Intent | null; ambiguous: Intent[]; via: "autocomplete" | "label" | null }

/** All rule intents that match the field (positive context present, no negative context). */
const CHOICE: ControlKind[] = ["select", "combobox", "radio_group", "checkbox"];
/**
 * A section about another person ("Emergency contact", "References", "Referral") changes WHOSE value its fields ask
 * for: a bare "Name" or "Email" there is never the owner's profile fact.
 */
export const OTHER_PERSON_SECTION = /\b(emergency|references?|referees?|referral|referrer|next of kin|guardian|spouse|beneficiar(y|ies)|parent|supervisor|manager)\b/;
/** A yes/no question ("Are you currently enrolled at …?") asks about a fact; it never takes the fact's value. */
const YES_NO_QUESTION = /^(are|is|was|were|do|does|did|have|has|had|will|would|can|could|should|may)\b/;

export function matchIntent(d: FieldDescriptor): IntentMatch {
  const t = fieldText(d);
  // Live Stage 1 (2026-12-13, Greenhouse): a phone country-code dropdown labelled "Country" sits under the legend
  // "Phone" and took the phone number. A choice control matches a profile fact only by its OWN label (label, html
  // label, aria), never by group or section context.
  const own = normalizeQuestion([d.label, d.labels.html, d.labels.aria].filter(Boolean).join(" | "));
  const choice = CHOICE.includes(d.control);
  const yesNo = YES_NO_QUESTION.test(t.label);
  const hits: { intent: Intent; via: "autocomplete" | "label" }[] = [];
  for (const r of RULES) {
    if (r.controls && !r.controls.includes(d.control)) continue;
    const profile = PROFILE_INTENTS.has(r.intent);
    if (profile && yesNo) continue;
    if (profile && t.section && OTHER_PERSON_SECTION.test(t.section)) continue;
    if (r.sectionNone && t.section && r.sectionNone.test(t.section)) continue;
    if (r.sectionAny && !(t.section && r.sectionAny.test(t.section))) continue;
    if (r.none?.some((re) => re.test(t.hay))) continue;
    if (r.ac && t.ac && r.ac.includes(t.ac)) { hits.push({ intent: r.intent, via: "autocomplete" }); continue; }
    const hay = profile && choice ? own : t.hay;
    if (r.any?.some((re) => re.test(hay)) || r.anyLabel?.some((re) => re.test(t.label))) hits.push({ intent: r.intent, via: "label" });
  }
  // A precise autocomplete token outranks label-only hits; otherwise more than one distinct intent is ambiguous.
  const ac = hits.filter((h) => h.via === "autocomplete");
  const pool = ac.length ? ac : hits;
  const distinct = [...new Set(pool.map((h) => h.intent))];
  if (distinct.length === 1) return { intent: distinct[0], ambiguous: [], via: pool[0].via };
  return { intent: null, ambiguous: distinct, via: null };
}
