/**
 * M15B weighted requirement matrix. Extends the M13 contextual ATS interpretation
 * (preferred, AI-interpreted and code-validated) and falls back to the deterministic
 * job interpretation. No model call here: this only reshapes and consolidates.
 *
 * Starting weights (policy, calibrated in M15H): essential 5, core responsibility 4,
 * preferred 3, supporting 2, general 1. Eligibility (authorization, enrolment,
 * graduation, location, availability) is tracked separately as satisfied / unsatisfied /
 * unknown and never earns weighted credit.
 */
import { createHash } from "node:crypto";
import { conceptIds } from "../ats/taxonomy";
import { requirementConstraints, substantiveTerms, termConcepts } from "../intelligence/requirement-terms";
import type { Evidence } from "../studio/master";
import type { AtsContext, ValidatedRequirement } from "../intelligence/ats-context";
import type { InterpretedRequirement, JobInterpretation } from "../intelligence/job";
import { MATRIX_VERSION, type EligibilityItem, type JobRequirement, type ProficiencyLevel, type RequirementCategory, type RequirementMatrix } from "./types";

export const CATEGORY_IMPORTANCE: Record<Exclude<RequirementCategory, "eligibility">, 1 | 2 | 3 | 4 | 5> = {
  essential: 5, core_responsibility: 4, preferred: 3, supporting: 2, general: 1,
};

const norm = (s: string) => s.toLowerCase().normalize("NFKD").replace(/[^\p{L}\p{N}+#.]+/gu, " ").replace(/\s+/g, " ").trim();

/** Expected proficiency from the posting's wording (conservative; "practical use" by default). */
export function expectedProficiency(text: string, years: number | null): ProficiencyLevel {
  if (/\b(?:expert|deep (?:knowledge|expertise)|advanced|architect(?:ed|ing)? |lead(?:ing)? (?:the )?design|ownership of)\b/i.test(text)) return "advanced";
  if ((years ?? 0) >= 3 || /\b(?:strong|proven|extensive|production experience|hands-on experience (?:building|designing))\b/i.test(text)) return "substantial";
  if (/\b(?:familiar(?:ity)?|exposure|awareness|basic (?:knowledge|understanding)|knowledge of|understanding of|interest in|nice to have|bonus)\b/i.test(text)) return "familiarity";
  return "practical";
}

function categoryOfContext(r: ValidatedRequirement): RequirementCategory {
  if (r.kind === "eligibility" || r.kind === "education" || r.kind === "seniority") return "eligibility";
  if (r.kind === "soft_skill") return "general";
  if (r.importance === "mandatory") return "essential";
  if (r.importance === "preferred") return "preferred";
  return r.kind === "responsibility" ? "core_responsibility" : r.kind === "other" ? "general" : "supporting";
}

function categoryOfDeterministic(r: InterpretedRequirement): RequirementCategory {
  if (["education", "coop_enrolment", "authorization", "location", "availability"].includes(r.kind)) return "eligibility";
  if (r.soft) return r.importance === "required" ? "supporting" : "general";
  if (r.importance === "required") return "essential";
  if (r.importance === "preferred") return "preferred";
  return r.kind === "other" ? "general" : "core_responsibility";
}

/** Eligibility status from the master record when it can be read safely; otherwise unknown (manual check). */
function eligibilityStatus(description: string, kind: string, evidence: Evidence | null, now: Date): EligibilityItem["status"] {
  if (!evidence) return "unknown";
  const edu = evidence.experiences.filter((x) => x.kind === "education");
  if (/enrol|co-?op|intern|student|returning to school/i.test(description) || kind === "coop_enrolment") {
    return edu.some((x) => x.isCurrent || (x.endDate && x.endDate.getTime() > now.getTime())) ? "satisfied" : "unknown";
  }
  if (kind === "education") {
    const wantsBachelor = /bachelor|b\.?sc|b\.?eng|b\.?a\.?sc|degree/i.test(description);
    const has = edu.some((x) => /\b(?:b\.?\s?sc|b\.?\s?eng|bachelor|b\.?a\.?sc|m\.?\s?sc|master|ph\.?d)\b/i.test(x.title));
    return wantsBachelor && has ? "satisfied" : "unknown";
  }
  return "unknown"; // work authorization, location, availability: manual-only
}

const keyOf = (r: Pick<JobRequirement, "terms" | "acceptedAlternatives" | "description" | "years" | "expectedProficiency">) => {
  const t = [...new Set([...r.terms, ...r.acceptedAlternatives].map(norm))].sort();
  return `${t.length ? t.join("|") : norm(r.description)}::${r.years ?? ""}::${r.expectedProficiency}`;
};

/** Consolidate repeated requirements: same terms, years and proficiency → one requirement with the stronger importance. */
export function consolidate(reqs: JobRequirement[]): JobRequirement[] {
  const out: JobRequirement[] = [];
  const at = new Map<string, number>();
  for (const r of reqs) {
    if (r.logicalGroupId) { out.push(r); continue; } // AND components keep their own identity
    const k = keyOf(r);
    const i = at.get(k);
    if (i === undefined) { at.set(k, out.length); out.push({ ...r, sourceText: [...r.sourceText] }); continue; }
    const prev = out[i];
    const strongest = r.importance > prev.importance ? r : prev;
    out[i] = { ...strongest, sourceText: [...new Set([...prev.sourceText, ...r.sourceText])], interpretationConfidence: prev.interpretationConfidence === "high" || r.interpretationConfidence === "high" ? "high" : strongest.interpretationConfidence };
  }
  return out;
}

export function matrixFromContext(ctx: AtsContext, evidence: Evidence | null, interp: Pick<JobInterpretation, "roleFamily" | "seniority" | "hash" | "concepts">, now = new Date(), postingText?: string): RequirementMatrix {
  const reqs: JobRequirement[] = [];
  const eligibility: EligibilityItem[] = [];
  const notes: string[] = [];
  for (const r of ctx.requirements) {
    if (!r.grounded) { notes.push(`${r.id} not grounded in the posting text; excluded from scoring.`); continue; }
    const category = categoryOfContext(r);
    if (category === "eligibility") { eligibility.push({ id: r.id, description: r.text, status: eligibilityStatus(r.text, r.kind, evidence, now), basis: "contextual interpretation" }); continue; }
    // v2: only substantive terms can match literally; activities ("developing"), seniority ("internship experience") and
    // constraints ("at scale") are kept as the requirement's description and constraints, never as standalone match terms.
    const alts = substantiveTerms([...new Set(r.alternatives.flat())]);
    const terms = substantiveTerms(r.terms);
    reqs.push({
      id: r.id, description: r.text, sourceText: [r.text], category, importance: CATEGORY_IMPORTANCE[category],
      expectedProficiency: expectedProficiency(r.text, r.years), terms, acceptedAlternatives: alts,
      logicalOperator: alts.length ? "OR" : undefined, weightShare: 1, years: r.years,
      interpretationConfidence: !r.known || r.uncertainty ? "medium" : "high",
      conceptIds: [...new Set([...conceptIds([r.text, ...terms, ...alts].join(" ")), ...terms.flatMap(termConcepts)])],
      kind: r.kind, constraints: requirementConstraints(r.text, r.terms), sourceTerms: r.terms,
    });
  }
  const requirements = consolidate(reqs);
  return finish({ source: "contextual", base: `${ctx.key}`, interp, requirements, eligibility, notes, postingText });
}

/**
 * Explicit alternatives named in the requirement text ("Power BI or Tableau", "such as Snowflake, BigQuery or Redshift",
 * "ETL or ELT"). Only capitalised/acronym tokens literally present in the posting are taken, so nothing is invented;
 * this covers terms the deterministic taxonomy does not know (audit JOB-05).
 */
export function textAlternatives(text: string): string[] {
  const m = text.match(/(?:such as|e\.g\.,?|including|like)?\s*((?:[A-Z][\w.+#-]*(?:\s[A-Z][\w.+#-]*){0,2})(?:\s*(?:,|\/|\bor\b|\band\/or\b)\s*(?:[A-Z][\w.+#-]*(?:\s[A-Z][\w.+#-]*){0,2}))+)/);
  if (!m || !/\bor\b|\//.test(m[1])) return [];
  return [...new Set(m[1].split(/\s*(?:,|\/|\band\/or\b|\bor\b)\s*/).map((x) => x.trim()).filter((x) => x.length >= 2 && x.length <= 30 && !/^(?:Experience|Knowledge|Familiarity|Strong|Proficiency)$/i.test(x)))];
}

export function matrixFromInterpretation(interp: JobInterpretation, evidence: Evidence | null, now = new Date(), postingText?: string): RequirementMatrix {
  const reqs: JobRequirement[] = [];
  const eligibility: EligibilityItem[] = [];
  const notes: string[] = [];
  for (const r of interp.requirements) {
    if (r.negated) { notes.push(`${r.id} is explicitly not required; ignored.`); continue; }
    const category = categoryOfDeterministic(r);
    if (category === "eligibility") { eligibility.push({ id: r.id, description: r.text, status: eligibilityStatus(r.text, r.kind, evidence, now), basis: "deterministic parse" }); continue; }
    const prof = r.soft ? "familiarity" : expectedProficiency(r.text, r.years);
    const base = { description: r.text, sourceText: [r.text], category, importance: CATEGORY_IMPORTANCE[category], expectedProficiency: prof, years: r.years, interpretationConfidence: "medium" as const,
      kind: r.kind === "skill" ? "technology" : r.kind, constraints: requirementConstraints(r.text) };
    if (r.relation === "all_of" && r.groups.length > 1) {
      r.groups.forEach((g, i) => reqs.push({
        ...base, id: `${r.id}.${i + 1}`, terms: g.length === 1 ? g : [], acceptedAlternatives: g.length > 1 ? g : [],
        logicalGroupId: r.id, logicalOperator: "AND", weightShare: 1 / r.groups.length, conceptIds: r.groupIds[i] ?? [],
      }));
    } else {
      const parsed = r.groups[0] ?? [];
      const named = textAlternatives(r.text);
      const g = named.length > 1 ? [...new Set([...parsed, ...named])] : parsed;
      reqs.push({
        ...base, id: r.id, terms: g.length === 1 ? g : [], acceptedAlternatives: g.length > 1 ? g : [],
        logicalOperator: g.length > 1 ? "OR" : undefined, weightShare: 1, conceptIds: r.groupIds.flat(),
        interpretationConfidence: g.length ? "medium" : "low",
      });
    }
  }
  return finish({ source: "deterministic", base: interp.hash, interp, requirements: consolidate(reqs), eligibility, notes, postingText });
}

const DOMAIN_STOP = new Set("about above across after again against along among around because before being below between build building candidate candidates company could during engineer engineering every experience familiar familiarity following great other people position preferred project projects provide required requirements responsibilities should skills software strong student students support systems their there these things those through using various where which while within without working would years ability knowledge understanding including".split(" "));
export function domainWords(text: string): string[] {
  const counts = new Map<string, number>();
  for (const w of text.toLowerCase().match(/[a-z][a-z0-9+#-]{4,}/g) ?? []) if (!DOMAIN_STOP.has(w)) counts.set(w.slice(0, 6), (counts.get(w.slice(0, 6)) ?? 0) + 1);
  return [...counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, 80).map(([w]) => w);
}

function finish(x: { source: RequirementMatrix["source"]; base: string; interp: Pick<JobInterpretation, "roleFamily" | "seniority" | "hash" | "concepts">; requirements: JobRequirement[]; eligibility: EligibilityItem[]; notes: string[]; postingText?: string }): RequirementMatrix {
  if (!x.requirements.length) x.notes.push("No scorable requirements: coverage is undefined and is never reported as perfect.");
  const key = createHash("sha256").update(JSON.stringify([MATRIX_VERSION, x.source, x.base, x.interp.hash, x.requirements.map((r) => [r.id, r.importance, r.weightShare, r.terms, r.acceptedAlternatives, r.expectedProficiency])])).digest("hex").slice(0, 24);
  const domain = { concepts: [...new Set([...x.interp.concepts, ...x.requirements.flatMap((r) => r.conceptIds)])], words: domainWords(x.postingText ?? x.requirements.map((r) => r.description).join(" ")) };
  return { version: MATRIX_VERSION, source: x.source, key, roleFamily: x.interp.roleFamily, seniority: x.interp.seniority, requirements: x.requirements, eligibility: x.eligibility, domain, notes: x.notes };
}

/** Effective weight w_r (importance × AND share). */
export const requirementWeight = (r: Pick<JobRequirement, "importance" | "weightShare">) => r.importance * r.weightShare;

export function buildMatrix(input: { interp: JobInterpretation; context: AtsContext | null; evidence: Evidence | null; now?: Date; postingText?: string }): RequirementMatrix {
  return input.context && input.context.requirements.some((r) => r.grounded)
    ? matrixFromContext(input.context, input.evidence, input.interp, input.now, input.postingText)
    : matrixFromInterpretation(input.interp, input.evidence, input.now, input.postingText);
}
