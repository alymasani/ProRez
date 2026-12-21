/**
 * M20 deterministic resolution: field descriptors + verified facts + confirmed Answer Bank answers → fill plan.
 * Zero model calls. Order per field: document upload → sensitive declaration (never filled) → intent rules (profile
 * facts, then confirmed answers for that intent with identical context) → exact normalized question in the Answer
 * Bank → abstain. A value is filled only when it fits the control (an option that exists, a length that fits);
 * otherwise the field is left for the owner with the reason.
 */
import type { ControlKind, FieldDescriptor, FieldOption, FillPlan, FillValue, PlanItem, PlanKind, Provenance, ResolutionStage } from "./protocol";
import { EMPLOYER_TOKEN, PROFILE_INTENTS, extractFacets, fieldText, matchIntent, normalizeQuestion, sensitiveCategory, type Facets, type Intent } from "./intents";
import { formatMonth, type Fact, type ProfileFacts } from "./facts";
import { regionAliases, type ApplicationProfile } from "./application-profile";
import { booleanToOption, deriveResidencyAnswer, isCompoundQuestion, transformTextToOption } from "./semantic/transform";
import { resolveLegalAnswer } from "./semantic/legal";
import { INTERNSHIP_RECONFIRM_DAYS, PREFERENCE_RECONFIRM_DAYS, isFresh, type WorkArrangement } from "./application-profile";

export interface BankEntry {
  id: string;
  intent: string;
  questionNormalized: string;
  answerType: string;
  answer: { value: unknown } | null;
  status: string;
  sensitivity: string;
  scope: string;
  employerKey: string | null;
  jobId: string | null;
  jurisdiction: string | null;
  temporal: string | null;
  polarity: string | null;
  confirmedAt: Date | null;
  expiresAt: Date | null;
}

export interface ResolveContext {
  company: string;
  employerKey: string;
  jobId: string;
  now: Date;
  documents: { resume: boolean; cover_letter: boolean };
  /** Optional M21 Application Profile (explicit common preferences & jurisdiction-confirmed sensitive reference answers). */
  applicationProfile?: ApplicationProfile | null;
  /**
   * Resolver v2 (`PROREZ_AUTOFILL_RESOLVER=v2`): unique-only answer transformations (Yes/No-prefixed options, codes
   * and parentheticals, country aliases, degree levels) and residency yes/no answers from verified location facts.
   */
  v2?: boolean;
  /**
   * `PROREZ_AUTOFILL_WORK_AUTH=on` (v2 only): fill work authorization / sponsorship from Application Profile entries
   * the owner approved for autofill (`semantic/legal.ts`). Off: those fields stay sensitive, as always.
   */
  workAuth?: boolean;
  /** Where the form lives (knowledge-base scope: host, then ATS provider, then global). */
  scope?: { provider?: string | null; host?: string | null };
}

/** An intent found by a later identification stage (knowledge base, semantic matcher, AI) instead of the rules. */
export interface IdentifiedIntent {
  intent: Intent;
  stage: Exclude<ResolutionStage, "deterministic">;
  confidence: number;
  mappingKey?: string;
}

const SCOPE_RANK: Record<string, number> = { job: 0, employer: 1, global: 2 };
const TEXT_CONTROLS: ControlKind[] = ["text", "email", "tel", "url", "number", "textarea", "month", "date"];
const CHOICE_CONTROLS: ControlKind[] = ["select", "radio_group", "combobox"];

const norm = (s: string) => normalizeQuestion(s);

/** Safe canonical referral-source equivalents (never falls back to "Other" or invents a different channel). */
const CAREER_SITE_VALUE_RE = /^(company|employer) (career|careers) (page|site)$|^(company|employer) website$|^careers? (page|site)$/;
const CAREER_SITE_OPTION_RE = /^(\{employer\} s? )?(career|careers) (site|page)$|^(company|employer) (career|careers) (site|page)$|^(company|employer) website$|^careers? (site|page)$/;
const PREV_EMP_NO_OPTION_RE = /^(no\b.*not previously been employed|i have not previously been employed|never been employed|not previously employed)\b/;

/** The one option whose text equals the value (normalized), or a unique yes/no option for a boolean. */
export function matchOption(
  value: unknown,
  options: FieldOption[],
  opts?: { intent?: Intent | null; company?: string | null; v2?: boolean },
): FieldOption | null {
  const found = matchOptionV1(value, options, opts);
  if (found || !opts?.v2) return found;
  if (typeof value === "boolean") return booleanToOption(value, options);
  return transformTextToOption(String(value ?? ""), options, opts.intent ?? null);
}

function matchOptionV1(
  value: unknown,
  options: FieldOption[],
  opts?: { intent?: Intent | null; company?: string | null },
): FieldOption | null {
  const real = options.filter((o) => o.label.trim() && !/^(select|choose|please select|--)/i.test(o.label.trim()));
  if (typeof value === "boolean") {
    const want = value ? /^(yes|y|true)$/ : /^(no|n|false)$/;
    const hits = real.filter((o) => want.test(norm(o.label)));
    if (hits.length === 1) return hits[0];
    // For confirmed negative answers to "Have you previously been employed at {employer}?", match an unambiguous
    // "I have not previously been employed at {employer}" option without guessing.
    if (value === false && opts?.intent === "employment.previous_with_employer") {
      const negHits = real.filter((o) => PREV_EMP_NO_OPTION_RE.test(normalizeQuestion(o.label, opts.company)));
      if (negHits.length === 1) return negHits[0];
    }
    return null;
  }
  const v = norm(String(value ?? ""));
  if (!v) return null;
  const hits = real.filter((o) => norm(o.label) === v || norm(o.value) === v);
  if (hits.length === 1) return hits[0];
  // Safe canonical referral-source matching ("Company Career Page" <-> "{employer}'s Career Site").
  if (opts?.intent === "source.how_heard" && CAREER_SITE_VALUE_RE.test(v)) {
    const siteHits = real.filter((o) => CAREER_SITE_OPTION_RE.test(normalizeQuestion(o.label, opts.company)));
    if (siteHits.length === 1) return siteHits[0];
  }
  // Confirmed "No" text answer for previous employment with employer.
  if (opts?.intent === "employment.previous_with_employer" && /^(no|false|never)$/.test(v)) {
    const negHits = real.filter((o) => PREV_EMP_NO_OPTION_RE.test(normalizeQuestion(o.label, opts.company)));
    if (negHits.length === 1) return negHits[0];
  }
  // Canonical CA province / US state alias matching ("AB" <-> "Alberta" <-> "Alberta (AB)") when unique.
  const aliases = regionAliases(String(value ?? ""));
  if (aliases.length > 0) {
    const aliasSet = new Set(aliases.map(norm));
    const aliasHits = real.filter((o) => aliasSet.has(norm(o.label)) || aliasSet.has(norm(o.value)));
    if (aliasHits.length === 1) return aliasHits[0];
  }
  return null;
}

export interface BankMatch { entry: BankEntry; via: "intent" | "question" }

function facetsEqual(e: BankEntry, f: Facets) {
  return (e.jurisdiction ?? null) === f.jurisdiction && (e.temporal ?? null) === f.temporal && (e.polarity ?? "affirmative") === f.polarity;
}

function inScope(e: BankEntry, ctx: ResolveContext) {
  return e.scope === "global" || (e.scope === "employer" && e.employerKey === ctx.employerKey) || (e.scope === "job" && e.jobId === ctx.jobId);
}

/**
 * Confirmed, unexpired, in-scope answer for this question. Sensitive entries match only by the exact normalized
 * question with identical facets (never by intent). A question that names the employer never takes a global answer by
 * its text (employer-specific motivation must not leak across employers).
 */
export function findAnswer(bank: BankEntry[], q: { intent: Intent | null; normalized: string; facets: Facets; sensitive: boolean }, ctx: ResolveContext): { match: BankMatch | null; expired: BankEntry | null } {
  const usable = (e: BankEntry) => e.status === "confirmed" && e.answer != null && inScope(e, ctx) && facetsEqual(e, q.facets) && (q.sensitive ? e.sensitivity === "sensitive" : e.sensitivity !== "sensitive");
  const employerSpecific = q.normalized.includes(EMPLOYER_TOKEN);
  const byQuestion = (e: BankEntry) => e.questionNormalized === q.normalized && !(employerSpecific && e.scope === "global");
  const byIntent = (e: BankEntry) => !q.sensitive && !!q.intent && e.intent === q.intent;
  const rank = (a: BankEntry, b: BankEntry) => SCOPE_RANK[a.scope] - SCOPE_RANK[b.scope] || (b.confirmedAt?.getTime() ?? 0) - (a.confirmedAt?.getTime() ?? 0);
  const live = bank.filter((e) => !e.expiresAt || e.expiresAt > ctx.now);
  const hit = live.filter((e) => usable(e) && (byQuestion(e) || byIntent(e))).sort(rank)[0];
  if (hit) return { match: { entry: hit, via: byQuestion(hit) ? "question" : "intent" }, expired: null };
  const expired = bank.filter((e) => e.expiresAt && e.expiresAt <= ctx.now && usable(e) && (byQuestion(e) || byIntent(e))).sort(rank)[0] ?? null;
  return { match: null, expired };
}

const bankProvenance = (e: BankEntry): Provenance => ({
  source: "answer_bank", ref: e.id,
  label: `Answer Bank (${e.scope}${e.jurisdiction ? `, ${e.jurisdiction}` : ""}${e.temporal ? `, ${e.temporal}` : ""}; confirmed ${e.confirmedAt ? e.confirmedAt.toISOString().slice(0, 10) : "?"})`,
});

export function displayAnswer(value: unknown): string {
  if (typeof value === "boolean") return value ? "Yes" : "No";
  return String(value ?? "");
}

/** Adapts a verified value to the control, or explains why it cannot be filled. */
function fitValue(
  d: FieldDescriptor,
  raw: unknown,
  fact?: Fact,
  opts?: { intent?: Intent | null; company?: string | null; v2?: boolean },
): { value: FillValue; display: string } | { reason: string } {
  if (CHOICE_CONTROLS.includes(d.control)) {
    if (d.control === "combobox" && d.options.length === 0) {
      // Searchable combobox: the content script types the value and accepts only an exactly matching option.
      if (typeof raw === "boolean") return { reason: "Yes/no answer for a searchable list: choose it yourself" };
      let text = fact?.format === "month" ? formatMonth(String(raw), "text", null) : String(raw);
      if (text && opts?.intent === "location.region") {
        // Prefer full canonical province/state name ("AB" -> "Alberta") for searchable dropdowns.
        const full = regionAliases(text).find((a) => a.length > 2 && !a.includes("("));
        if (full) text = full;
      }
      return text ? { value: { kind: "option", option: text }, display: text } : { reason: "No usable value" };
    }
    const candidates = fact?.format === "month" ? monthCandidates(String(raw)) : [raw];
    for (const c of candidates) {
      const o = matchOption(c, d.options, opts);
      if (o) return { value: { kind: "option", option: o.label }, display: o.label };
    }
    return { reason: "None of the field's choices matches the verified answer exactly (choices may have changed)" };
  }
  if (TEXT_CONTROLS.includes(d.control)) {
    if (typeof raw === "boolean") return { reason: "Yes/no answer for a text field" };
    const text = fact?.format === "month" ? formatMonth(String(raw), d.control, d.labels.placeholder) : String(raw ?? "");
    if (!text) return { reason: "The expected date format is unclear" };
    if (d.maxLength && text.length > d.maxLength) return { reason: `Answer is longer than the field allows (${d.maxLength} characters)` };
    return { value: { kind: "text", text }, display: text };
  }
  return { reason: `Unsupported control (${d.control})` };
}

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
function monthCandidates(ym: string): string[] {
  const [y, m] = ym.split("-").map(Number);
  return [`${MONTHS[m - 1]} ${y}`, `${MONTHS[m - 1].slice(0, 3)} ${y}`, `${String(m).padStart(2, "0")}/${y}`, String(y)];
}

const RELOCATE_ABILITY = /\b(able|ability|in a position|can you|could you|free) to (relocat|move)|\bcan you relocat|\bcould you relocat/;

/**
 * A5: a negated relocation question may be answered by inverting the verified answer only for one simple negation
 * ("Are you unwilling to relocate?", "Are you not able to relocate?"). Anything else ("Would you not be unwilling…",
 * "...relocate, or not?") is unsafe and abstains.
 */
function relocationInversion(q: string, ability: boolean): "invert" | "plain" | "unsafe" {
  const negs = q.match(/\b(not|never|unwilling|unable|cannot|cant|wont|dont|isnt|arent)\b/g) ?? [];
  if (negs.length !== 1) return "unsafe";
  const simple = ability ? /\b(unable|not able|cannot|cant) (to )?(relocat|move)|\bnot in a position to (relocat|move)/ : /\b(unwilling|not willing|not open|not interested) (to )?(relocat|move)/;
  return simple.test(q) ? "invert" : "unsafe";
}

/** The one option naming the preferred duration (or, failing that, the only option naming an acceptable one). */
function durationOption(preferred: number, acceptable: number[], options: FieldOption[]): FieldOption | null {
  const months = (o: FieldOption) => { const m = norm(o.label).match(/^(\d{1,2}) ?(months?|mos?)\b/); return m ? Number(m[1]) : null; };
  const exact = options.filter((o) => months(o) === preferred);
  if (exact.length === 1) return exact[0];
  const ok = options.filter((o) => { const n = months(o); return n !== null && acceptable.includes(n); });
  return ok.length === 1 ? ok[0] : null;
}

const ARRANGEMENT_WORDS: [WorkArrangement, RegExp][] = [["remote", /\bremote(ly)?\b|\bwork from home\b|\bwfh\b/], ["hybrid", /\bhybrid\b/], ["onsite", /\bon ?site\b|\bin (the )?office\b|\bin person\b/]];

/**
 * Yes/no "Are you comfortable working on-site?" → Yes only when that arrangement is one the owner accepts (a missing
 * arrangement is not a refusal, so never "No"). A choice "Preferred work arrangement" → the option, when the owner
 * accepts exactly one arrangement. Otherwise null (abstain).
 */
function arrangementAnswer(q: string, d: FieldDescriptor, accepted: WorkArrangement[]): string | boolean | null {
  const named = ARRANGEMENT_WORDS.filter(([, re]) => re.test(q)).map(([a]) => a);
  const yesNo = d.options.length > 0 && d.options.every((o) => /^(yes|no)\b/.test(norm(o.label)) || !o.label.trim() || /^(select|choose|--)/i.test(o.label.trim()));
  if (yesNo) {
    if (named.length !== 1) return null;
    return accepted.includes(named[0]) ? true : null;
  }
  if (CHOICE_CONTROLS.includes(d.control) && named.length === 0 && accepted.length === 1) {
    const hits = d.options.filter((o) => ARRANGEMENT_WORDS.find(([a]) => a === accepted[0])![1].test(norm(o.label)));
    return hits.length === 1 ? hits[0].label : null;
  }
  return null;
}

const DOC_RESUME = /\b(resume|cv|curriculum vitae)\b/;
const DOC_LETTER = /\bcover ?letter\b/;

export function resolveField(d: FieldDescriptor, facts: ProfileFacts, bank: BankEntry[], ctx: ResolveContext, identified?: IdentifiedIntent): PlanItem {
  const base = { fieldId: d.id, intent: null, value: null, display: null, provenance: null } as const;
  const t = fieldText(d);

  if (d.control === "file") {
    const isLetter = DOC_LETTER.test(t.hay), isResume = !isLetter && DOC_RESUME.test(t.hay);
    const kind = isLetter ? "cover_letter" : isResume ? "resume" : null;
    if (!kind) return { ...base, kind: "manual", reason: "File field that is not a résumé or cover letter upload" };
    if (!ctx.documents[kind]) return { ...base, kind: "manual", reason: kind === "cover_letter" ? "The approved package has no cover letter" : "No approved résumé file is available" };
    return { ...base, kind: "document", intent: kind, value: { kind: "document", document: kind }, display: kind === "resume" ? "Approved résumé" : "Approved cover letter", provenance: { source: "package", ref: kind, label: "Approved application package" }, reason: d.hasValue ? "A file is already selected; replacing it needs your confirmation" : "Attach on your request" };
  }

  const normalized = normalizeQuestion(d.label, ctx.company);
  const facets = extractFacets(d.label);
  const cat = sensitiveCategory(d);
  let legalNote: string | null = null;
  if (cat && ctx.v2 && ctx.workAuth && (cat === "work_authorization" || cat === "sponsorship") && d.control !== "checkbox") {
    const la = resolveLegalAnswer(d.label, cat, facets, ctx.applicationProfile, ctx.now);
    if (la.ok) {
      const fitted = fitValue(d, la.value, undefined, { intent: null, company: ctx.company, v2: true });
      const provenance: Provenance = { source: "profile", ref: `application_profile.work_auth.${la.jurisdiction}`, label: la.basis };
      const resolution = { stage: "deterministic" as const, canonicalId: `legal.${la.category}`, confidence: 1 };
      if (!("reason" in fitted)) {
        if (d.hasValue && d.currentValue != null && norm(d.currentValue) !== norm(fitted.display)) {
          return { ...base, kind: "existing", value: fitted.value, display: fitted.display, provenance, reason: "The field already holds a different value; replace only if you confirm", resolution, legalCategory: la.category };
        }
        return { ...base, kind: "fill", value: fitted.value, display: fitted.display, provenance, reason: `From your ${la.basis}`, resolution, legalCategory: la.category };
      }
      legalNote = fitted.reason;
    } else legalNote = la.reason;
  }
  if (cat) {
    const { match, expired } = findAnswer(bank, { intent: null, normalized, facets, sensitive: true }, ctx);
    let suggestion: string | null = match
      ? `Your confirmed answer for exactly this question: ${displayAnswer(match.entry.answer?.value)}`
      : expired
        ? "Your saved answer has expired: reconfirm it in ProRez before relying on it"
        : null;
    let prov: Provenance | null = match ? bankProvenance(match.entry) : null;
    if (!suggestion && ctx.applicationProfile && (cat === "work_authorization" || cat === "sponsorship") && facets.jurisdiction) {
      const jurCode = facets.jurisdiction.split("-")[0];
      const entry = ctx.applicationProfile.workAuthorizationByJurisdiction.find(
        (e) => e.jurisdiction === jurCode && e.confirmedAt !== null,
      );
      const val = entry ? (cat === "work_authorization" ? entry.legallyAuthorized : entry.requiresSponsorship) : null;
      if (val !== null) {
        suggestion = `Application Profile (${jurCode}, confirmed): ${val ? "Yes" : "No"} — verify and answer yourself`;
        prov = { source: "profile", ref: `application_profile.work_auth.${jurCode}`, label: `Application Profile (${jurCode})` };
      }
    }
    return {
      ...base, kind: "sensitive", reason: `Sensitive (${cat.replace(/_/g, " ")}): you answer this yourself${legalNote ? ` (${legalNote})` : ""}`,
      suggestion,
      provenance: prov,
    };
  }

  if (d.control === "checkbox_group") return { ...base, kind: "manual", reason: "Multiple-choice checkboxes are left for you" };
  if (d.control === "custom") return { ...base, kind: "manual", reason: "Custom button control (e.g. Yes/No buttons): answer it yourself" };

  const m = identified ? { intent: identified.intent, ambiguous: [] as Intent[], via: null } : matchIntent(d);
  const resolution = ctx.v2
    ? identified
      ? { stage: identified.stage, canonicalId: identified.intent, confidence: identified.confidence, ...(identified.mappingKey ? { mappingKey: identified.mappingKey } : {}) }
      : m.intent ? { stage: "deterministic" as const, canonicalId: m.intent, confidence: 1 } : undefined
    : undefined;
  const withRes = (item: PlanItem): PlanItem => (resolution ? { ...item, resolution } : item);
  if (!m.intent && m.ambiguous.length) return { ...base, kind: "abstain", reason: `Ambiguous field (could be ${m.ambiguous.join(" or ")})`, ...(ctx.v2 ? { exception: "ambiguous" as const } : {}) };

  // Repeated sections (education[1], employment[2], ...): ProRez holds one verified fact per intent, so only the
  // first entry of a repeated group may take it; later entries are the owner's to fill (never duplicated).
  if (d.repeat && d.repeat.index > 0 && m.intent && PROFILE_INTENTS.has(m.intent)) {
    return { ...base, kind: "abstain", intent: m.intent, reason: `Entry ${d.repeat.index + 1} of a repeated section: fill it yourself` };
  }
  if (d.control === "date" || d.control === "month") {
    return { ...base, kind: "manual", intent: m.intent, reason: "Date pickers are left for you (format and widget vary by site)" };
  }

  let raw: unknown = undefined, provenance: Provenance | null = null, fact: Fact | undefined, intent: Intent | null = m.intent;
  /** True when the value answers exactly this question (owner-confirmed text match), not just its intent. */
  let exactQuestion = false;
  if (intent && PROFILE_INTENTS.has(intent)) {
    fact = facts[intent as keyof ProfileFacts];
    if (fact) { raw = fact.value; provenance = fact.provenance; }
  }
  let expiredNote = "";
  if (raw === undefined) {
    const { match, expired } = findAnswer(bank, { intent, normalized, facets, sensitive: false }, ctx);
    if (match) { raw = match.entry.answer!.value; provenance = bankProvenance(match.entry); exactQuestion = match.via === "question"; if (!intent) intent = (match.entry.intent as Intent) ?? null; }
    else if (expired) expiredNote = " (a saved answer expired: reconfirm it)";
  }
  /** Set when a negated question is answered by inverting a verified yes/no (only for simple, safe wordings). */
  let inverted = false;
  if (raw === undefined && ctx.applicationProfile) {
    const ap = ctx.applicationProfile;
    const prefs = ap.commonPreferences;
    // Legacy profiles saved before confirmedAt existed keep their willingness/referral answers (stable since M21).
    const prefsFresh = !prefs.confirmedAt || isFresh(prefs.confirmedAt, PREFERENCE_RECONFIRM_DAYS, ctx.now);
    const internFresh = isFresh(ap.internship.confirmedAt, INTERNSHIP_RECONFIRM_DAYS, ctx.now);
    const apProv = (ref: string, label: string): Provenance => ({ source: "profile", ref: `application_profile.${ref}`, label: `Application Profile: ${label}` });
    if (intent === "relocation.willing" && prefsFresh) {
      // Willingness and ability are different facts: "Are you able to relocate?" never takes the willingness answer.
      const ability = RELOCATE_ABILITY.test(normalized);
      const val = ability ? prefs.ableToRelocate : prefs.openToRelocate;
      if (val !== null && val !== undefined) {
        const inv = facets.polarity === "negated" ? relocationInversion(normalized, ability) : "plain";
        // "unsafe" keeps the plain value so the negation guard below abstains with the "negated" exception.
        raw = inv === "invert" ? !val : val; inverted = inv === "invert";
        provenance = apProv(ability ? "ableToRelocate" : "openToRelocate", ability ? "able to relocate" : "willing to relocate");
      }
    } else if (intent === "source.how_heard" && prefs.referralSource) {
      raw = prefs.referralSource;
      provenance = { source: "profile", ref: "application_profile.referralSource", label: "Application Profile preference" };
    } else if ((intent === "availability.start" || intent === "availability.end") && internFresh) {
      const v = intent === "availability.start" ? ap.internship.availableFrom : ap.internship.availableUntil;
      if (v) { raw = v; fact = { value: v, provenance: apProv(intent === "availability.start" ? "internship.availableFrom" : "internship.availableUntil", intent === "availability.start" ? "available from" : "available until"), format: "month" }; provenance = fact.provenance; }
    } else if (intent === "internship.duration" && internFresh && ap.internship.preferredDurationMonths) {
      const n = ap.internship.preferredDurationMonths;
      const opt = CHOICE_CONTROLS.includes(d.control) ? durationOption(n, ap.internship.acceptableDurationsMonths, d.options) : null;
      raw = opt ? opt.label : `${n} months`;
      provenance = apProv("internship.preferredDurationMonths", "preferred internship duration");
    } else if (intent === "work.arrangement" && prefsFresh && prefs.workArrangements.length) {
      const a = arrangementAnswer(normalized, d, prefs.workArrangements);
      if (a !== null) { raw = a; provenance = apProv("workArrangements", `accepted work arrangements (${prefs.workArrangements.join(", ")})`); }
    }
  }
  if (raw === undefined && ctx.v2 && !intent && CHOICE_CONTROLS.includes(d.control)) {
    // "Do you currently reside in Canada?" from the verified location (never negated, compound or future questions).
    const derived = facets.polarity === "affirmative" ? deriveResidencyAnswer(d.label, facts) : null;
    if (derived) {
      raw = derived.value;
      provenance = { source: "derived", ref: derived.factKey, label: `Derived from ${derived.basis}` };
      const fitted = fitValue(d, raw, undefined, { intent: null, company: ctx.company, v2: true });
      if (!("reason" in fitted)) {
        if (d.hasValue && d.currentValue != null && norm(d.currentValue) !== norm(fitted.display)) {
          return { ...base, kind: "existing", value: fitted.value, display: fitted.display, provenance, reason: "The field already holds a different value; replace only if you confirm", resolution: { stage: "deterministic", canonicalId: `derived.residency`, confidence: 1 } };
        }
        return { ...base, kind: "fill", value: fitted.value, display: fitted.display, provenance, reason: "Answered from your verified location", resolution: { stage: "deterministic", canonicalId: "derived.residency", confidence: 1 } };
      }
      raw = undefined; provenance = null;
    }
  }
  if (raw === undefined) {
    return withRes({ ...base, intent, kind: "abstain", reason: intent ? `No verified value for ${intent}${expiredNote}` : `New question: answer it yourself${expiredNote}`, learnable: true, ...(ctx.v2 ? { exception: intent ? "no_verified_value" as const : "unfamiliar" as const } : {}) });
  }
  // A yes/no value saved for an intent (not for this exact question) answers only the plain, affirmative, single
  // question: "Are you unwilling to relocate?" or "...relocate, and do you have a car?" would invert or merge it.
  if (typeof raw === "boolean" && !exactQuestion) {
    if (facets.polarity === "negated" && !inverted) return withRes({ ...base, intent, kind: "abstain", provenance, reason: "Negated question: your saved yes/no answer may not apply, answer it yourself", ...(ctx.v2 ? { exception: "negated" as const } : {}) });
    if (isCompoundQuestion(d.label)) return withRes({ ...base, intent, kind: "abstain", provenance, reason: "This question asks more than one thing: answer it yourself", ...(ctx.v2 ? { exception: "compound" as const } : {}) });
  }
  const fitted = fitValue(d, raw, fact, { intent, company: ctx.company, v2: ctx.v2 });
  if ("reason" in fitted) return withRes({ ...base, intent, kind: "abstain", reason: fitted.reason, provenance });
  if (d.hasValue && d.currentValue != null && norm(d.currentValue) !== norm(fitted.display)) {
    return withRes({ ...base, intent, kind: "existing", value: fitted.value, display: fitted.display, provenance, reason: "The field already holds a different value; replace only if you confirm" });
  }
  const how = identified ? `Identified as ${intent} (${identified.stage}, confidence ${identified.confidence.toFixed(2)})` : m.via === "autocomplete" ? "Matched by the field's autocomplete type" : intent ? `Matched ${intent}` : "Exact question in your Answer Bank";
  return withRes({ ...base, intent, kind: "fill", value: fitted.value, display: fitted.display, provenance, reason: how });
}

export interface CoverageTier {
  required: number;
  optional: number;
  total: number;
}

export interface PlanCoverageBreakdown {
  fields: CoverageTier;
  /** Fields with a resolved verified answer or approved document (even if dynamic DOM options aren't mounted yet). */
  resolved: CoverageTier;
  /** Fields executable right now in the current scanned DOM (fill or document attach). */
  executable: CoverageTier;
  /** Fields verified via browser read-back after Fill (0 during passive preflight/planning). */
  verifiedFills: CoverageTier;
  sensitive: CoverageTier;
}

/** Distinguishes resolved answers, executable Autofill actions, and verified browser fills (required vs optional). */
export function summarizePlanCoverage(
  descriptors: FieldDescriptor[],
  plan: FillPlan,
  verifiedFieldIds: ReadonlySet<string> = new Set(),
): PlanCoverageBreakdown {
  const byId = new Map(descriptors.map((d) => [d.id, d]));
  const empty = (): CoverageTier => ({ required: 0, optional: 0, total: 0 });
  const bump = (t: CoverageTier, req: boolean) => {
    t.total += 1;
    if (req) t.required += 1;
    else t.optional += 1;
  };
  const out: PlanCoverageBreakdown = {
    fields: empty(),
    resolved: empty(),
    executable: empty(),
    verifiedFills: empty(),
    sensitive: empty(),
  };
  for (const it of plan.items) {
    const d = byId.get(it.fieldId);
    if (!d) continue;
    bump(out.fields, d.required);
    if (it.kind === "sensitive") {
      bump(out.sensitive, d.required);
      continue;
    }
    const isExecutable = it.kind === "fill" || it.kind === "document";
    const isDynamicOptionDeferred =
      it.kind === "abstain" && it.provenance !== null && d.control === "combobox" && d.options.length === 0;
    if (isExecutable || isDynamicOptionDeferred) bump(out.resolved, d.required);
    if (isExecutable) bump(out.executable, d.required);
    if (verifiedFieldIds.has(it.fieldId)) bump(out.verifiedFills, d.required);
  }
  return out;
}

export function resolveFields(sessionId: string, descriptors: FieldDescriptor[], facts: ProfileFacts, bank: BankEntry[], ctx: ResolveContext): FillPlan {
  return finalizePlan(sessionId, descriptors.map((d) => resolveField(d, facts, bank, ctx)));
}

/** One document per kind, then counts (shared by the v1 resolver and the v2 pipeline). */
export function finalizePlan(sessionId: string, items: PlanItem[]): FillPlan {
  // One document per kind: the first matching upload field gets it, any other is manual.
  const seen = new Set<string>();
  for (const it of items) {
    if (it.kind !== "document" || !it.intent) continue;
    if (seen.has(it.intent)) Object.assign(it, { kind: "manual", value: null, reason: "Another upload field already takes this document" });
    seen.add(it.intent);
  }
  const counts = { fill: 0, sensitive: 0, abstain: 0, existing: 0, document: 0, manual: 0 } as Record<PlanKind, number>;
  for (const it of items) counts[it.kind]++;
  return { sessionId, items, counts };
}

export interface AnswerBankLearningMetrics {
  totalFields: number;
  resolvedFromProfile: number;
  resolvedFromAnswerBank: number;
  resolvedDocuments: number;
  requiresOwnerInput: number;
  mandatoryHumanIntervention: number;
  /** Fraction of non-sensitive, non-document fields resolved automatically from profile + Answer Bank (0..1). */
  reusableCoverageRate: number;
}

/**
 * Computes Answer Bank learning & reuse coverage metrics for a resolved FillPlan.
 */
export function computeAnswerBankMetrics(plan: FillPlan): AnswerBankLearningMetrics {
  let resolvedFromProfile = 0;
  let resolvedFromAnswerBank = 0;
  let resolvedDocuments = 0;
  let requiresOwnerInput = 0;
  let mandatoryHumanIntervention = 0;
  for (const it of plan.items) {
    if (it.kind === "document") {
      resolvedDocuments++;
    } else if (it.kind === "sensitive") {
      mandatoryHumanIntervention++;
    } else if (it.kind === "fill") {
      if (it.provenance?.source === "answer_bank") resolvedFromAnswerBank++;
      else resolvedFromProfile++;
    } else if (it.kind === "abstain" || it.kind === "manual") {
      requiresOwnerInput++;
    }
  }
  const autoEligible = resolvedFromProfile + resolvedFromAnswerBank + requiresOwnerInput;
  const reusableCoverageRate =
    autoEligible > 0 ? Number(((resolvedFromProfile + resolvedFromAnswerBank) / autoEligible).toFixed(3)) : 1;
  return {
    totalFields: plan.items.length,
    resolvedFromProfile,
    resolvedFromAnswerBank,
    resolvedDocuments,
    requiresOwnerInput,
    mandatoryHumanIntervention,
    reusableCoverageRate,
  };
}
