/**
 * Attribution rules (M16G, enforced early because the guard needs them).
 *
 * Reviewed, maintained, integrated, tested, audited, designed and collaborative work are all legitimate
 * résumé evidence, but a bullet's leading verb must match what the owner actually did. Evidence of
 * maintenance or review can never be worded as original implementation, and a team contribution can
 * never be worded as sole ownership.
 */
import type { Disclosure, ImplementationStatus, Involvement, Origin, Ownership, RepoDisclosure, ReviewState } from "./types";

export type VerbClass = "led" | "implemented" | "designed" | "integrated" | "tested" | "audited" | "reviewed" | "maintained" | "collaborated";

/** Leading-verb lexicon (lower case, base and -ed forms). Unrecognised verbs get no verdict. */
const LEXICON: Record<VerbClass, readonly string[]> = {
  led: ["led", "lead", "leading", "owned", "own", "directed", "spearheaded", "drove", "headed", "managed", "mentored", "coordinated"],
  implemented: [
    "built", "build", "implemented", "implement", "developed", "develop", "wrote", "write", "created", "create", "engineered", "coded", "programmed",
    "authored", "delivered", "shipped", "launched", "deployed", "automated", "rewrote", "refactored", "optimized", "optimised", "reduced", "improved",
    "accelerated", "cut", "designed-and-built", "architected-and-built", "containerized", "containerised", "migrated", "added", "extended", "replaced",
  ],
  designed: ["designed", "design", "architected", "architect", "specified", "defined", "modeled", "modelled", "planned", "prototyped"],
  integrated: ["integrated", "integrate", "connected", "interfaced", "wired", "ported", "bridged", "adapted", "configured", "set", "installed"],
  tested: ["tested", "test", "validated", "verified", "benchmarked", "profiled", "measured", "characterized", "characterised", "debugged", "diagnosed", "evaluated"],
  audited: ["audited", "audit", "assessed", "analyzed", "analysed", "investigated", "inspected", "surveyed", "scanned", "reviewed-security"],
  reviewed: ["reviewed", "review", "critiqued", "approved", "triaged", "vetted"],
  maintained: ["maintained", "maintain", "supported", "sustained", "updated", "upgraded", "patched", "fixed", "operated", "monitored", "administered", "resolved", "serviced"],
  collaborated: ["collaborated", "collaborate", "contributed", "contribute", "co-developed", "co-designed", "co-authored", "partnered", "paired", "assisted", "helped", "participated", "worked", "supported"],
};

const VERB_TO_CLASSES = new Map<string, VerbClass[]>();
for (const [cls, words] of Object.entries(LEXICON) as [VerbClass, readonly string[]][]) {
  for (const w of words) VERB_TO_CLASSES.set(w, [...(VERB_TO_CLASSES.get(w) ?? []), cls]);
}

/** What each involvement may be worded as (a stronger involvement permits weaker verbs it implies). */
const ALLOWED: Record<Exclude<Involvement, "unknown">, readonly VerbClass[]> = {
  led: ["led", "implemented", "designed", "integrated", "tested", "audited", "reviewed", "maintained", "collaborated"],
  implemented: ["implemented", "integrated", "tested", "maintained", "collaborated"],
  designed: ["designed", "collaborated"],
  integrated: ["integrated", "tested", "maintained", "collaborated"],
  tested: ["tested", "collaborated"],
  audited: ["audited", "reviewed", "tested", "collaborated"],
  reviewed: ["reviewed", "collaborated"],
  maintained: ["maintained", "collaborated"],
  collaborated: ["collaborated"],
};

/** First word of a bullet, lower-cased, ignoring leading adverbs ("Independently built …"). */
export function leadingVerb(text: string): string | null {
  const words = text.trim().replace(/^[\s\-–•*]+/, "").split(/\s+/).map((w) => w.toLowerCase().replace(/[^\p{L}\p{N}-]/gu, ""));
  for (const w of words.slice(0, 3)) {
    if (!w) continue;
    if (VERB_TO_CLASSES.has(w)) return w;
    if (!/^(?:also|independently|solely|successfully|then|first|originally|jointly|actively|directly|personally)$/.test(w)) return null;
  }
  return null;
}

/** Past-tense verbs that open a later clause ("…, and built …", "…; tested …"). Nouns after "and" never count. */
function clauseVerbs(text: string): string[] {
  const out: string[] = [];
  // A clause starts after a comma, semicolon or "and", or after a sentence end ("Built X. Tested Y." is two clauses).
  for (const m of text.matchAll(/(?:[,;]\s*(?:and\s+|then\s+)?|\s+and\s+|[.!?]\s+(?:(?:also|then)\s+)?)([\p{L}-]+)/gu)) {
    const w = m[1].toLowerCase();
    if (VERB_TO_CLASSES.has(w) && (/ed$/.test(w) || ["built", "wrote", "rewrote", "cut", "drove", "led"].includes(w))) out.push(w);
  }
  return out;
}

export interface AttributionVerdict { ok: boolean; verb: string | null; verbClasses: VerbClass[]; involvement: Involvement; message: string | null }

/**
 * Checks a bullet's leading verb against the contributions it cites. `team` ownership additionally forbids
 * sole-ownership verbs. Unknown involvement or an unrecognised verb returns ok (no verdict); legacy bullets
 * therefore behave exactly as before.
 */
export function checkAttribution(text: string, cited: readonly { involvement: Involvement; ownership: Ownership }[]): AttributionVerdict {
  const verb = leadingVerb(text);
  const classes = verb ? VERB_TO_CLASSES.get(verb) ?? [] : [];
  const base = { verb, verbClasses: classes, involvement: (cited[0]?.involvement ?? "unknown") as Involvement };
  if (!verb || !classes.length) return { ok: true, ...base, message: null };
  // A bullet citing several contributions may give each its own clause: the leading verb must fit at least one of them, and
  // every other one needs a later clause verb that fits it ("Designed X, and built Y" for designed + implemented work).
  const known = cited.filter((c) => c.involvement !== "unknown");
  const leadFits = known.some((c) => classes.some((k) => ALLOWED[c.involvement as Exclude<Involvement, "unknown">].includes(k)));
  const later = known.length ? clauseVerbs(text) : [];
  // Every later clause verb needs its own support: a cited contribution whose involvement allows it (and, for a
  // sole-ownership verb, one that is not a team contribution). Punctuation never lets an unsupported clause through.
  for (const w of later) {
    const wc = VERB_TO_CLASSES.get(w) ?? [];
    const fits = known.filter((c) => wc.some((k) => ALLOWED[c.involvement as Exclude<Involvement, "unknown">].includes(k)));
    if (!fits.length) return { ok: false, ...base, involvement: known[0].involvement, message: `"${w}" claims ${wc[0]} work, but no cited evidence records that involvement. Use a verb that matches what you did, or cite the evidence for it.` };
    if (wc.every((k) => k === "led" || k === "implemented" || k === "designed") && fits.every((c) => c.ownership === "team")) {
      return { ok: false, ...base, involvement: fits[0].involvement, message: `"${w}" reads as sole ownership, but the cited work is a team contribution. Say what you personally did, or word it as collaboration.` };
    }
  }
  for (const c of cited) {
    if (c.involvement === "unknown") continue;
    const allowed = ALLOWED[c.involvement];
    const ownClause = cited.length > 1 && leadFits && later.some((w) => (VERB_TO_CLASSES.get(w) ?? []).some((k) => allowed.includes(k)));
    // A verb with several classes is acceptable when any of its classes is allowed ("reduced" is implemented-class only).
    if (!classes.some((k) => allowed.includes(k)) && !ownClause) {
      return { ok: false, ...base, involvement: c.involvement, message: `"${verb}" claims ${classes[0]} work, but the cited evidence records your involvement as "${c.involvement}". Use a verb that matches what you did (${allowed.slice(0, 4).join(", ")}).` };
    }
    if (c.ownership === "team" && classes.every((k) => k === "led" || k === "implemented" || k === "designed")) {
      return { ok: false, ...base, involvement: c.involvement, message: `"${verb}" reads as sole ownership, but the cited work is a team contribution. Say what you personally did, or word it as collaboration.` };
    }
  }
  return { ok: true, ...base, message: null };
}

/** Verbs a writer may use for a contribution (shown in generation prompts). */
export function allowedVerbHint(involvement: Involvement): string | null {
  if (involvement === "unknown") return null;
  const first = ALLOWED[involvement].map((k) => LEXICON[k][0]);
  return [...new Set(first)].join("/");
}

export interface EligibilityInput {
  state: ReviewState;
  ownership: Ownership;
  disclosure: Disclosure;
  implementationStatus: ImplementationStatus;
  origin: Origin;
  /** null when the contribution is not tied to a repository. */
  repositoryDisclosure: RepoDisclosure | null;
  /** Every cited source file was removed from the repository and the owner has not confirmed this is historical work. */
  sourceRemovedUnconfirmed?: boolean;
}

/**
 * The single résumé-eligibility rule for structured (non-legacy) contributions. Legacy-linked bullets keep
 * their legacy verification and are not re-evaluated here.
 */
export function documentEligibility(c: EligibilityInput): { eligible: boolean; reason: string | null } {
  if (c.state !== "approved") return { eligible: false, reason: `not approved (${c.state})` };
  if (c.disclosure !== "public") return { eligible: false, reason: `disclosure is ${c.disclosure}` };
  if (c.ownership === "repo_capability" || c.ownership === "unverified_inferred") return { eligible: false, reason: `personal ownership not established (${c.ownership})` };
  if (c.implementationStatus === "planned") return { eligible: false, reason: "planned work is not an accomplishment" };
  if (c.implementationStatus === "unknown" && (c.origin === "ai_extracted" || c.origin === "github_deterministic")) return { eligible: false, reason: "implementation status not established" };
  if (c.sourceRemovedUnconfirmed) return { eligible: false, reason: "all cited sources were removed; confirm this is historical work" };
  if (c.repositoryDisclosure !== null && c.repositoryDisclosure !== "allowed") return { eligible: false, reason: `repository disclosure is ${c.repositoryDisclosure}` };
  return { eligible: true, reason: null };
}
