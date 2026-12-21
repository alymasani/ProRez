/**
 * Resolver v2 answer transformations (pure, deterministic, zero model calls).
 *
 * A transformation adapts a VERIFIED value to the shape a control asks for; it never creates a value. Every option
 * mapping must be unique: two plausible options mean the field stays with the owner.
 *
 * - boolean → choice: "Yes, I am willing" / "No, I am not" (first word yes/no, exactly one such option);
 * - text → choice: parentheticals and codes ("Alberta (AB)", "CA - Canada"), country aliases, degree levels
 *   ("BSc" → "Bachelor's Degree");
 * - fact → yes/no: "Do you currently reside in Canada?" answered from the verified location (jurisdiction-aware,
 *   never for negated or compound questions, never for work authorization: that question is sensitive).
 */
import type { FieldOption } from "../protocol";
import { normalizeQuestion } from "../intents";
import { CA_PROVINCES, US_STATES, regionAliases } from "../application-profile";
import type { ProfileFacts } from "../facts";

const norm = (s: string) => normalizeQuestion(s);
const real = (options: FieldOption[]) => options.filter((o) => o.label.trim() && !/^(select|choose|please select|--)/i.test(o.label.trim()));
const unique = <T>(xs: T[]): T | null => (xs.length === 1 ? xs[0] : null);

/** "Yes, I am willing to relocate" → yes; "No - not at this time" → no; anything else → null. */
export function optionPolarity(label: string): "yes" | "no" | null {
  const first = norm(label).split(" ")[0];
  if (first === "yes" || first === "y" || first === "true") return "yes";
  if (first === "no" || first === "n" || first === "false") return "no";
  return null;
}

/** A boolean answer onto choice options whose text starts with Yes / No (only when exactly one option does). */
export function booleanToOption(value: boolean, options: FieldOption[]): FieldOption | null {
  const want = value ? "yes" : "no";
  return unique(real(options).filter((o) => optionPolarity(o.label) === want));
}

const COUNTRY_ALIASES: Record<string, string[]> = {
  canada: ["canada", "ca", "can"],
  "united states": ["united states", "united states of america", "usa", "us", "u s", "u s a", "america"],
  "united kingdom": ["united kingdom", "uk", "gb", "great britain", "britain"],
};

function countryKey(value: string): string | null {
  const v = norm(value);
  for (const [key, aliases] of Object.entries(COUNTRY_ALIASES)) if (aliases.includes(v)) return key;
  return null;
}

const DEGREE_LEVELS: [RegExp, RegExp][] = [
  [/^(b ?sc|b ?a ?sc|b ?eng|b ?a|b ?s|b ?com|bba|bcs|bmath|bachelor)/, /\bbachelor|\bundergraduate degree\b|\b4 year degree\b/],
  [/^(m ?sc|m ?eng|m ?a ?sc|mba|mcs|master)/, /\bmaster/],
  [/^(ph ?d|doctor)/, /\bdoctor|\bph ?d\b/],
];

/** Option text without parentheticals, leading codes ("CA - Canada") or trailing codes ("Canada (CA)"). */
function optionForms(o: FieldOption): string[] {
  const l = o.label.trim();
  const noParen = l.replace(/\s*\([^)]*\)\s*/g, " ").trim();
  const afterDash = l.split(/\s+[-–—]\s+/);
  return [...new Set([norm(l), norm(o.value), norm(noParen), ...afterDash.map(norm)].filter(Boolean))];
}

/**
 * Text value → the one option that means the same thing. Used only after the exact match failed. Returns null
 * whenever more than one option qualifies.
 */
export function transformTextToOption(value: string, options: FieldOption[], intent: string | null): FieldOption | null {
  const v = norm(value);
  if (!v) return null;
  const opts = real(options);
  const formHit = unique(opts.filter((o) => optionForms(o).includes(v)));
  if (formHit) return formHit;
  if (intent === "location.country") {
    const key = countryKey(value);
    if (key) {
      const aliases = COUNTRY_ALIASES[key];
      const hit = unique(opts.filter((o) => optionForms(o).some((f) => aliases.includes(f))));
      if (hit) return hit;
    }
  }
  if (intent === "location.region") {
    const aliases = new Set(regionAliases(value));
    if (aliases.size) {
      const hit = unique(opts.filter((o) => optionForms(o).some((f) => aliases.has(f))));
      if (hit) return hit;
    }
  }
  if (intent === "education.degree") {
    const level = DEGREE_LEVELS.find(([code]) => code.test(v));
    if (level) {
      const hit = unique(opts.filter((o) => level[1].test(norm(o.label))));
      if (hit) return hit;
    }
  }
  return null;
}

// ---------------------------------------------------------------------------------------------------------------
// Compound and long-form questions
// ---------------------------------------------------------------------------------------------------------------

const AUX = "(are|is|do|does|did|will|would|can|could|have|has|should)";
const COMPOUND = new RegExp(`\\b(and|or|also)\\s+${AUX}\\s+you\\b|\\bif (yes|no|so|not)\\b|\\bplease (explain|describe|specify|elaborate)\\b`);

/** A question that asks two things ("Are you willing to relocate and do you have a car?") takes no single answer. */
export function isCompoundQuestion(label: string): boolean {
  const raw = label ?? "";
  if ((raw.match(/\?/g) ?? []).length >= 2) return true;
  return COMPOUND.test(norm(raw));
}

const LONG_FORM = /^(why|describe|tell us|explain|what (excites|interests|motivates|makes)|how would you|share|give an example|walk us through)\b/;

/** Free-writing questions (motivation, examples): a writing task for the owner, never a profile lookup. */
export function isLongFormQuestion(label: string, control: string, maxLength: number | null): boolean {
  const q = norm(label);
  if (LONG_FORM.test(q)) return true;
  return control === "textarea" && (maxLength === null || maxLength > 300) && q.split(" ").length > 6;
}

// ---------------------------------------------------------------------------------------------------------------
// Fact → yes/no (residency), jurisdiction-aware
// ---------------------------------------------------------------------------------------------------------------

const RESIDENCY = /^(do|are) you (currently |presently )?(live|living|reside|residing|located|based) (in|within) (the )?(.+)$/;

export interface DerivedYesNo { value: boolean; basis: string; factKey: "location.country" | "location.region" }

/**
 * "Do you currently reside in Canada?" / "Are you located in Alberta?" from verified location facts. Returns null
 * when the place is not a known country or CA/US region, when the matching fact is missing, or when the question
 * is about the future ("willing to relocate", "will you be"), negated or compound.
 */
export function deriveResidencyAnswer(label: string, facts: ProfileFacts): DerivedYesNo | null {
  const q = norm(label);
  if (isCompoundQuestion(label)) return null;
  const m = q.match(RESIDENCY);
  if (!m) return null;
  const place = m[6].replace(/\b(at this time|right now|currently|today)\b/g, "").trim();
  const placeCountry = countryKey(place);
  if (placeCountry) {
    const fact = facts["location.country"];
    if (!fact) return null;
    const mine = countryKey(fact.value);
    if (!mine) return null;
    return { value: mine === placeCountry, basis: `${fact.provenance.label}: ${fact.value}`, factKey: "location.country" };
  }
  const placeAliases = regionAliases(place);
  if (placeAliases.length && place.length > 2) {
    const fact = facts["location.region"];
    if (!fact) return null;
    const mine = new Set(regionAliases(fact.value));
    if (!mine.size) return null;
    return { value: placeAliases.some((a) => mine.has(a)), basis: `${fact.provenance.label}: ${fact.value}`, factKey: "location.region" };
  }
  return null;
}

/** Exposed for tests: known region names (to build paraphrase fixtures without duplicating tables). */
export const KNOWN_REGION_NAMES = [...Object.values(CA_PROVINCES), ...Object.values(US_STATES)];
