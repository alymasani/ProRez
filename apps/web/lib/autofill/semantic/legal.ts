/**
 * A4/A5: work authorization and sponsorship answers from the owner's Application Profile, deterministically.
 *
 * OFF unless ALL of these hold (otherwise the field stays `sensitive`, exactly as before):
 *   - `PROREZ_AUTOFILL_WORK_AUTH=on` (and resolver v2);
 *   - the jurisdiction entry was confirmed by the owner (`confirmedAt`) less than `WORK_AUTH_RECONFIRM_DAYS` ago;
 *   - the owner ticked "use this answer for autofill" on that entry (`autofillApproved`);
 *   - the question names exactly one country (a province counts as its country), is a single question, is not
 *     negated, and asks about authorization or sponsorship, never immigration status, citizenship or visa type.
 *
 * Authorization, sponsorship "now" and sponsorship "now or in the future" are different facts and are never derived
 * from one another, except the one safe implication: no sponsorship now-or-future ⇒ no sponsorship now. Nothing is
 * ever inferred from location, education, nationality, name or résumé evidence.
 */
import { normalizeQuestion, type Facets, type SensitiveCategory } from "../intents";
import type { ApplicationProfile, WorkAuthorizationEntry } from "../application-profile";
import type { ResolutionException } from "../protocol";
import { isCompoundQuestion } from "./transform";

type Env = Readonly<Record<string, string | undefined>>;

export const WORK_AUTH_RECONFIRM_DAYS = 365;
export const workAuthAutofillEnabled = (env: Env = process.env) => (env.PROREZ_AUTOFILL_WORK_AUTH ?? "").trim().toLowerCase() === "on";

/** Status / document questions: never answered automatically, even with a configured profile. */
const IMMIGRATION_STATUS = /\b(citizen(ship)?|permanent resident|nationality|refugee|immigration status|type of (visa|permit)|which (visa|permit)|visa (type|status|category)|permit (type|number|expiry|expiration)|study permit|post graduation work permit|pgwp|open work permit|status in canada)\b/;
const WITHOUT_SPONSORSHIP = /\bwithout (requiring |needing |the need for |any |further )?(visa |employer |company |immigration )?sponsor/;

export type LegalAnswer =
  | { ok: true; value: boolean; category: "work_authorization" | "sponsorship"; jurisdiction: string; basis: string; entry: WorkAuthorizationEntry }
  | { ok: false; reason: string; exception: ResolutionException };

const no = (reason: string, exception: ResolutionException = "no_verified_value"): LegalAnswer => ({ ok: false, reason, exception });

/** One country for the question ("CA", "CA-ON" or "CA+CA-ON" → CA), or null when none or several. */
export function questionCountry(facets: Facets): string | null {
  if (!facets.jurisdiction) return null;
  const countries = new Set(facets.jurisdiction.split("+").map((j) => j.split("-")[0]));
  return countries.size === 1 ? [...countries][0] : null;
}

export function resolveLegalAnswer(label: string, cat: SensitiveCategory, facets: Facets, profile: ApplicationProfile | null | undefined, now: Date): LegalAnswer {
  if (cat !== "work_authorization" && cat !== "sponsorship") return no("Not a work authorization question", "unfamiliar");
  const q = normalizeQuestion(label);
  if (IMMIGRATION_STATUS.test(q)) return no("Immigration status, citizenship and visa questions are always yours to answer");
  if (isCompoundQuestion(label)) return no("This question asks more than one thing: answer it yourself", "compound");
  if (facets.polarity === "negated") return no("Negated legal question: answer it yourself", "negated");
  const country = questionCountry(facets);
  if (!country) return no("The question does not name exactly one country: answer it yourself", "ambiguous");
  const entry = profile?.workAuthorizationByJurisdiction.find((e) => e.jurisdiction === country);
  if (!entry || !entry.confirmedAt) return no(`No confirmed ${country} work authorization answer in your Application Profile`);
  if (!entry.autofillApproved) return no(`Your ${country} answer is not approved for autofill: answer it yourself or allow it in your Application Profile`);
  const age = now.getTime() - new Date(entry.confirmedAt).getTime();
  if (!(age >= 0) || age > WORK_AUTH_RECONFIRM_DAYS * 86_400_000) return no(`Your ${country} work authorization answer needs reconfirming in your Application Profile`, "no_verified_value");

  const basis = `Application Profile (${country}, approved for autofill, confirmed ${entry.confirmedAt.slice(0, 10)})`;
  const ok = (value: boolean, category: "work_authorization" | "sponsorship"): LegalAnswer => ({ ok: true, value, category, jurisdiction: country, basis, entry });
  const nowOnly = facets.temporal === "current" || facets.temporal === null;
  const sponsorNow = entry.requiresSponsorshipNow ?? (entry.requiresSponsorship === false ? false : null);

  if (WITHOUT_SPONSORSHIP.test(q)) {
    // "Can you work in Canada without sponsorship (now or in the future)?" → the inverse of needing it.
    if (nowOnly) return sponsorNow === null ? no(`No confirmed "sponsorship now" answer for ${country}`) : ok(!sponsorNow, "sponsorship");
    return entry.requiresSponsorship === null ? no(`No confirmed sponsorship answer for ${country}`) : ok(!entry.requiresSponsorship, "sponsorship");
  }
  if (cat === "sponsorship") {
    if (facets.temporal === "current") return sponsorNow === null ? no(`No confirmed "sponsorship now" answer for ${country}`) : ok(sponsorNow, "sponsorship");
    // "...in the future?" only: a "no now-or-future" answer implies "no"; a "yes" may be about now only → abstain.
    if (facets.temporal === "future") return entry.requiresSponsorship === false ? ok(false, "sponsorship") : no(`"Sponsorship in the future" is not separately confirmed for ${country}`);
    // "Will you require sponsorship?" and "...now or in the future?": the now-or-future fact.
    return entry.requiresSponsorship === null ? no(`No confirmed sponsorship answer for ${country}`) : ok(entry.requiresSponsorship, "sponsorship");
  }
  return entry.legallyAuthorized === null ? no(`No confirmed work authorization answer for ${country}`) : ok(entry.legallyAuthorized, "work_authorization");
}
