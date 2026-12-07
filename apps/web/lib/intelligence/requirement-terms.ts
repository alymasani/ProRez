/**
 * Requirement term roles (one rule for the contextual ATS and M15 composition).
 *
 * A posting requirement such as "designing, developing and launching backend systems at scale" carries three kinds of word:
 *   - substantive: the technical object or technology ("backend systems", "Python", "distributed systems");
 *   - activity: generic actions every engineering bullet performs ("designing", "developing", "launching");
 *   - constraint: material conditions on the object ("at scale", "production", "low latency", "real time").
 * The interpretation model lists all three as `terms`. Only a substantive term can establish a literal match; an activity or a
 * seniority word never does on its own; a constraint caps a match at contextual until the text shows it, and on its own can
 * only demonstrate transferable experience. This is English-level vocabulary, not a per-posting list.
 */
import { CONCEPTS, conceptIds } from "../ats/taxonomy";

// Keeps "+", "#" and inner dots (C++, C#, Node.js); a sentence-ending dot is punctuation.
const norm = (s: string) => ` ${s.toLowerCase().normalize("NFKD").replace(/[^\p{L}\p{N}+#.]+/gu, " ").replace(/\.(?![\p{L}\p{N}])|(?<![\p{L}\p{N}])\./gu, " ").replace(/\s+/g, " ").trim()} `;
/** Word-bounded literal containment on normalized text ("c++", "node.js" survive). */
export const containsTerm = (haystack: string, term: string) => { const t = norm(term).trim(); return t.length > 0 && norm(haystack).includes(` ${t} `); };

const forms = (stems: string) => stems.split(" ").flatMap((s) => [s, `${s}s`, `${s}ed`, `${s}ing`, `${s}d`, `${s.replace(/e$/, "")}ing`, `${s}es`]);
/** Generic actions (all inflections): never evidence of a specific capability by themselves. */
const ACTIVITY = new Set([
  ...forms("design develop build launch implement create write work deliver maintain support use own lead contribute collaborate solve ship operate run manage improve participate assist help perform handle drive execute apply"),
  "built", "wrote", "written", "led", "ran", "running", "shipped", "shipping", "development", "implementation", "maintenance", "ownership", "delivery", "contribution", "collaboration",
]);
/** Generic nouns, qualifiers and seniority words: describe how much or how senior, not what. */
const GENERIC = new Set([
  "experience", "experienced", "experiences", "previous", "prior", "professional", "hands-on", "hands", "on", "ability", "abilities", "knowledge", "understanding",
  "familiarity", "familiar", "proficiency", "proficient", "strong", "solid", "proven", "demonstrated", "skills", "skill", "background", "exposure", "track", "record",
  "years", "year", "plus", "systems", "system", "solutions", "solution", "software", "applications", "application", "products", "product", "projects", "project",
  "features", "feature", "tools", "tool", "services", "service", "environment", "environments", "technologies", "technology", "concepts", "principles", "fundamentals",
  "building", "blocks", "intern", "interns", "internship", "internships", "junior", "senior", "entry-level", "entry", "level", "graduate", "grad", "new", "student", "students",
]);
/** Evaluative words and function words: how good, not what; never part of a technical phrase. */
const EVALUATIVE = new Set([
  "clear", "clearly", "easily", "easy", "understood", "well", "good", "great", "quality", "high-quality", "effective", "effectively", "simple", "clean", "proactive",
  "proactively", "collaborative", "collaboratively", "comfortable", "excellent", "robust",
  "a", "an", "the", "of", "and", "or", "in", "at", "to", "for", "with", "by", "from", "into", "via", "as", "one", "more", "other", "such", "like", "including", "etc",
]);
export const CONSTRAINT_FAMILIES = ["scale", "production", "performance", "realtime", "reliability"] as const;
export type ConstraintFamily = (typeof CONSTRAINT_FAMILIES)[number];
const CONSTRAINT_IN_REQUIREMENT: Record<ConstraintFamily, RegExp> = {
  scale: /\b(?:at scale|scal(?:e|able|ability)|large[- ]scale|high[- ](?:volume|traffic)|millions? of)\b/i,
  production: /\b(?:production|live (?:traffic|systems?))\b/i,
  performance: /\b(?:performan(?:ce|t)|low[- ]latency|latency|throughput|efficien(?:t|cy))\b/i,
  realtime: /\breal[- ]time\b/i,
  reliability: /\b(?:reliab(?:le|ility)|high[- ]availability|fault[- ]toleran(?:t|ce)|resilien(?:t|ce))\b/i,
};
const CONSTRAINT_WORDS = new Set(["scale", "scalable", "scalability", "large-scale", "large", "production", "performance", "performant", "latency", "low-latency", "throughput", "efficient", "efficiency", "real-time", "real", "time", "realtime", "reliable", "reliability", "availability", "high-availability", "fault-tolerant", "resilient", "high", "volume", "traffic", "live", "millions"]);
/** What a text must show for a constraint to count as demonstrated (any one signal). */
const CONSTRAINT_EVIDENCE: Record<ConstraintFamily, RegExp> = {
  // Magnitude, not any count: "over 1,000 records" is not scale; 100k+, a million, or GB/TB of data is.
  scale: /\b(?:at scale|large[- ]scale|scal(?:ed|able|ability|ing)|millions?|billions?|hundreds of thousands|\d{3,}\s*k\b|\d[\d.]*(?:m|b)\b|\d{1,3}(?:,\d{3}){2,}|\d{6,}|\d[\d,.]*\+?\s*(?:tb|gb)\b|\d{3}(?:,\d{3})\+?\s*(?:records|rows|events|transactions|requests|messages|points|measurements|users)\b|large (?:datasets?|data ?sets|volumes?)|high[- ](?:volume|traffic|throughput))/i,
  production: /\b(?:production|deployed|in use by|live|released|launched|shipped)\b/i,
  performance: /\b(?:latency|throughput|faster|speed(?:up|ed up)?|memory|optimi[sz]\w*|cach(?:e|ed|ing)|chunk\w*|profil(?:ed|ing))\b|\d[\d,.]*\s*(?:ms|x|×)(?![\p{L}])|\bfrom\b[^.]{1,40}\bto\b[^.]{0,20}\d/iu,
  realtime: /\breal[- ]time\b/i,
  reliability: /\b(?:reliab\w+|fault\w*|failover|recover\w*|redundan\w+|uptime|availability|retr(?:y|ies)|resilien\w+)\b/i,
};

const STRIP = (w: string) => ACTIVITY.has(w) || GENERIC.has(w) || EVALUATIVE.has(w) || CONSTRAINT_WORDS.has(w);
const tokens = (term: string) => norm(term).trim().split(" ").filter(Boolean);
const CONCEPT_IDS = new Set(CONCEPTS.map((c) => c.id));
/** Concepts a term names: by alias, or by the concept id itself ("backend" in "backend systems"). */
export function termConcepts(term: string): string[] {
  const ids = new Set(conceptIds(term));
  // Only a substantive word counts as a concept id: "systems" in "backend systems" is a generic noun, not the systems-programming concept.
  for (const w of tokens(term)) if (CONCEPT_IDS.has(w) && !STRIP(w)) ids.add(w);
  return [...ids];
}

export type TermRole = "substantive" | "constraint" | "activity" | "generic";
export interface TermInfo {
  term: string; role: TermRole;
  /** Substantive words only, in order ("backend" for "backend systems"). */ core: string;
  /** strong = names a known concept or a multi-word technical phrase; weak = one unknown word ("downtime"): at most contextual. */
  strength: "strong" | "weak" | null;
}
export function classifyTerm(term: string): TermInfo {
  const ws = tokens(term);
  const core = ws.filter((w) => !STRIP(w)).join(" ");
  if (conceptIds(term).length) return { term, role: "substantive", core: core || term, strength: "strong" };
  // Strong: a known concept, or a technical phrase of two or more content words ("distributed systems", "event sourcing").
  // Evaluative and function words never make a phrase ("well tested" is one word of substance: weak).
  const content = ws.filter((w) => !ACTIVITY.has(w) && !EVALUATIVE.has(w));
  if (core) return { term, role: "substantive", core, strength: termConcepts(core).length || content.length >= 2 ? "strong" : "weak" };
  if (ws.some((w) => CONSTRAINT_WORDS.has(w))) return { term, role: "constraint", core: "", strength: null };
  if (ws.some((w) => ACTIVITY.has(w))) return { term, role: "activity", core: "", strength: null };
  return { term, role: "generic", core: "", strength: null };
}
export const substantiveTerms = (terms: readonly string[]) => terms.filter((t) => classifyTerm(t).role === "substantive");

/**
 * How strongly `text` literally shows a requirement term: null when it does not (or when the term is only an activity,
 * constraint or generic word). The core alone counts when it is a known concept or a multi-word phrase ("backend" for
 * "backend systems"); a lone unknown word is always "weak".
 */
export function termMatch(text: string, term: string): "strong" | "weak" | null {
  const t = classifyTerm(term);
  if (t.role !== "substantive") return null;
  // The core alone ("backend" for "backend systems") counts only when it is itself a concept or a phrase: "distributed" alone never does.
  const coreCounts = t.core !== term && (termConcepts(t.core).length > 0 || t.core.includes(" "));
  const hit = containsTerm(text, term) || (coreCounts && containsTerm(text, t.core));
  return hit ? t.strength : null;
}
export const mentionsTerm = (text: string, term: string) => termMatch(text, term) !== null;

/** Constraint families a requirement states, from its description and terms. */
export function requirementConstraints(description: string, terms: readonly string[] = []): ConstraintFamily[] {
  const s = [description, ...terms].join(" ; ");
  return CONSTRAINT_FAMILIES.filter((f) => CONSTRAINT_IN_REQUIREMENT[f].test(s));
}
export const showsConstraint = (text: string, f: ConstraintFamily) => CONSTRAINT_EVIDENCE[f].test(text);
