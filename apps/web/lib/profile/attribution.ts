/**
 * Attribution rules (M16G, enforced early because the guard needs them).
 *
 * Reviewed, maintained, integrated, tested, audited, designed and collaborative work are all legitimate
 * résumé evidence, but a bullet's leading verb must match what the owner actually did. Evidence of
 * maintenance or review can never be worded as original implementation, and a team contribution can
 * never be worded as sole ownership.
 */
import type { Disclosure, ImplementationStatus, Involvement, Origin, Ownership, RepoDisclosure, ReviewState } from "./types";

export type VerbClass = "led" | "implemented" | "designed" | "integrated" | "tested" | "analyzed" | "audited" | "reviewed" | "maintained" | "collaborated";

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
  // Analysis is a kind of work, part of building, designing, testing or auditing something. It is not a formal audit.
  analyzed: ["analyzed", "analysed", "analyze", "analyse", "assessed", "investigated"],
  audited: ["audited", "audit", "inspected", "surveyed", "scanned", "reviewed-security"],
  reviewed: ["reviewed", "review", "critiqued", "approved", "triaged", "vetted"],
  maintained: ["maintained", "maintain", "supported", "sustained", "updated", "upgraded", "patched", "fixed", "operated", "monitored", "administered", "managed", "resolved", "serviced"],
  collaborated: ["collaborated", "collaborate", "contributed", "contribute", "co-developed", "co-designed", "co-authored", "partnered", "paired", "assisted", "helped", "participated", "worked", "supported"],
};

const VERB_TO_CLASSES = new Map<string, VerbClass[]>();
for (const [cls, words] of Object.entries(LEXICON) as [VerbClass, readonly string[]][]) {
  for (const w of words) VERB_TO_CLASSES.set(w, [...(VERB_TO_CLASSES.get(w) ?? []), cls]);
}

/**
 * Present-participle (-ing) forms mapped to the same verb classes as their base/past forms (M18B).
 * Used only when a participle opens a participial clause followed by a complement ("Designed X and
 * building Y", "Designed X, implementing Y"), never for trailing gerund nouns ("plots and testing.").
 */
const PARTICIPLE_LEXICON: Record<VerbClass, readonly string[]> = {
  led: ["leading", "owning", "directing", "spearheading", "driving", "heading", "managing", "mentoring", "coordinating"],
  implemented: [
    "building", "implementing", "developing", "writing", "creating", "engineering", "coding", "programming",
    "authoring", "delivering", "shipping", "launching", "deploying", "automating", "rewriting", "refactoring",
    "optimizing", "optimising", "reducing", "improving", "accelerating", "cutting", "containerizing", "containerising",
    "migrating", "adding", "extending", "replacing",
  ],
  designed: ["designing", "architecting", "specifying", "defining", "modeling", "modelling", "planning", "prototyping"],
  integrated: ["integrating", "connecting", "interfacing", "wiring", "porting", "bridging", "adapting", "configuring", "setting", "installing"],
  tested: ["testing", "validating", "verifying", "benchmarking", "profiling", "measuring", "characterizing", "characterising", "debugging", "diagnosing", "evaluating"],
  analyzed: ["analyzing", "analysing", "assessing", "investigating"],
  audited: ["auditing", "inspecting", "surveying", "scanning"],
  reviewed: ["reviewing", "critiquing", "approving", "triaging", "vetting"],
  maintained: ["maintaining", "supporting", "sustaining", "updating", "upgrading", "patching", "fixing", "operating", "monitoring", "administering", "managing", "resolving", "servicing"],
  collaborated: ["collaborating", "contributing", "co-developing", "co-designing", "co-authoring", "partnering", "pairing", "assisting", "helping", "participating", "working"],
};

const PARTICIPLE_TO_CLASSES = new Map<string, VerbClass[]>();
for (const [cls, words] of Object.entries(PARTICIPLE_LEXICON) as [VerbClass, readonly string[]][]) {
  for (const w of words) PARTICIPLE_TO_CLASSES.set(w, [...(PARTICIPLE_TO_CLASSES.get(w) ?? []), cls]);
}

function verbClassesOf(word: string): VerbClass[] {
  return VERB_TO_CLASSES.get(word) ?? PARTICIPLE_TO_CLASSES.get(word) ?? [];
}

/** What each involvement may be worded as (a stronger involvement permits weaker verbs it implies). */
const ALLOWED: Record<Exclude<Involvement, "unknown">, readonly VerbClass[]> = {
  led: ["led", "implemented", "designed", "integrated", "tested", "analyzed", "audited", "reviewed", "maintained", "collaborated"],
  implemented: ["implemented", "integrated", "tested", "analyzed", "maintained", "collaborated"],
  designed: ["designed", "analyzed", "collaborated"],
  integrated: ["integrated", "tested", "maintained", "collaborated"],
  tested: ["tested", "analyzed", "collaborated"],
  audited: ["audited", "analyzed", "reviewed", "tested", "collaborated"],
  reviewed: ["reviewed", "analyzed", "collaborated"],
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

/**
 * Verbs that open a later clause ("…, and built …", "…; tested …", "…, building …", "… and implementing …").
 * Past-tense verbs match unconditionally after clause delimiters; present participles (-ing) match only when
 * followed by a complement word so bare trailing gerund nouns ("plots and testing.") never count as clauses.
 */
function clauseVerbs(text: string): string[] {
  const out: string[] = [];
  // A clause starts after a comma, semicolon, "and", "while", "by", or after a sentence end ("Built X. Tested Y.").
  for (const m of text.matchAll(/(?:[,;]\s*(?:and\s+|then\s+|while\s+|by\s+)?|\s+(?:and|while|by)\s+|[.!?]\s+(?:(?:also|then)\s+)?)([\p{L}-]+)(?:\s+([\p{L}\p{N}-]+))?/gu)) {
    const w = m[1].toLowerCase();
    const nextWord = m[2];
    if (VERB_TO_CLASSES.has(w) && (/ed$/.test(w) || ["built", "wrote", "rewrote", "cut", "drove", "led"].includes(w))) {
      out.push(w);
    } else if (PARTICIPLE_TO_CLASSES.has(w) && Boolean(nextWord)) {
      out.push(w);
    }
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
  const classes = verb ? verbClassesOf(verb) : [];
  const base = { verb, verbClasses: classes, involvement: (cited[0]?.involvement ?? "unknown") as Involvement };
  if (!verb || !classes.length) return { ok: true, ...base, message: null };
  // A bullet citing several contributions may give each its own clause: the leading verb must fit at least one of them, and
  // every other one needs a later clause verb that fits it ("Designed X, and built Y" or "Designed X and building Y").
  const known = cited.filter((c) => c.involvement !== "unknown");
  const leadFits = known.some((c) => classes.some((k) => ALLOWED[c.involvement as Exclude<Involvement, "unknown">].includes(k)));
  const later = known.length ? clauseVerbs(text) : [];
  // Every later clause verb needs its own support: a cited contribution whose involvement allows it (and, for a
  // sole-ownership verb, one that is not a team contribution). Punctuation never lets an unsupported clause through.
  for (const w of later) {
    const wc = verbClassesOf(w);
    const fits = known.filter((c) => wc.some((k) => ALLOWED[c.involvement as Exclude<Involvement, "unknown">].includes(k)));
    if (!fits.length) return { ok: false, ...base, involvement: known[0].involvement, message: `"${w}" claims ${wc[0]} work, but no cited evidence records that involvement. Use a verb that matches what you did, or cite the evidence for it.` };
    if (wc.every((k) => k === "led" || k === "implemented" || k === "designed") && fits.every((c) => c.ownership === "team")) {
      return { ok: false, ...base, involvement: fits[0].involvement, message: `"${w}" reads as sole ownership, but the cited work is a team contribution. Say what you personally did, or word it as collaboration.` };
    }
  }
  for (const c of cited) {
    if (c.involvement === "unknown") continue;
    const allowed = ALLOWED[c.involvement];
    const ownClause = cited.length > 1 && leadFits && later.some((w) => verbClassesOf(w).some((k) => allowed.includes(k)));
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
  const first = ALLOWED[involvement].filter((k) => k !== "analyzed").map((k) => LEXICON[k][0]);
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
