/**
 * Resolver v2 semantic identification (offline, deterministic, zero model calls).
 *
 * The field's own text and each canonical alias are reduced to concepts (`canonical.ts`), then compared with a
 * weighted F1 (precision: how much of the field the alias explains; recall: how much of the alias the field says).
 * Unknown words in the field lower precision, which is what rejects look-alikes such as "Emergency contact phone"
 * or "Phone interview availability".
 *
 * Hard guards run BEFORE scoring and cannot be outweighed by similarity:
 * - sensitive declarations are never identified here (they stay manual, `intents.ts`);
 * - the existing rule's negative context (`RULES[].none`, `sectionNone`) and the other-person section guard apply
 *   to every canonical id, so a qualifier ("emergency", "company", "high school") always wins over a keyword;
 * - yes/no questions never take a profile fact; long-form and compound questions are exceptions.
 *
 * Calibration: `ACCEPT` and `CANDIDATE` were set on the offline regression corpus (`semantic.test.ts`) so that no
 * misleading or negated case is accepted; borderline scores go to the AI fallback (if enabled) or the owner.
 */
import type { Intent } from "../intents";
import { OTHER_PERSON, OTHER_PERSON_SECTION, PROFILE_INTENTS, RULES } from "../intents";
import { ALIAS_CONCEPTS, CANONICAL_BY_ID, LIGHT_CONCEPTS } from "./canonical";
import type { FieldContext } from "./context";
import type { ResolutionException } from "../protocol";

export const SEMANTIC_ACCEPT = 0.8;
export const SEMANTIC_CANDIDATE = 0.35;
export const SEMANTIC_MIN_MARGIN = 0.2;

export interface SemanticCandidate { intent: Intent; score: number }

export type SemanticResult =
  | { decision: "accept"; intent: Intent; confidence: number; runnerUp: SemanticCandidate | null }
  | { decision: "candidate"; candidates: SemanticCandidate[]; confidence: number }
  | { decision: "reject"; exception: ResolutionException; reason: string };

const weight = (c: string) => (LIGHT_CONCEPTS.has(c) ? 0.4 : 1);
const sum = (xs: string[]) => xs.reduce((a, c) => a + weight(c), 0);

export function similarity(field: string[], alias: string[]): number {
  if (!field.length || !alias.length) return 0;
  const f = new Set(field);
  const inter = alias.filter((c) => f.has(c));
  const w = sum(inter);
  if (w === 0) return 0;
  const p = w / sum(field), r = w / sum(alias);
  return (2 * p * r) / (p + r);
}

const RULE_BY_INTENT = new Map(RULES.map((r) => [r.intent, r]));

/** True when the canonical id is excluded by a qualifier, section, control or question form. */
export function guardBlocks(fc: FieldContext, intent: Intent): boolean {
  const c = CANONICAL_BY_ID.get(intent);
  if (!c) return true;
  if (c.controls && !c.controls.includes(fc.d.control)) return true;
  const profile = PROFILE_INTENTS.has(intent);
  if (profile && fc.yesNo) return true;
  if (profile && fc.section && OTHER_PERSON_SECTION.test(fc.section)) return true;
  if (c.boolean && fc.controlClass === "text") return true;
  const rule = RULE_BY_INTENT.get(intent);
  if (rule?.none?.some((re) => re.test(fc.hay))) return true;
  if (rule?.sectionNone && fc.section && rule.sectionNone.test(fc.section)) return true;
  return false;
}

function requirementMet(fc: FieldContext, intent: Intent): boolean {
  const c = CANONICAL_BY_ID.get(intent)!;
  const have = new Set(fc.concepts);
  return c.requireAny.some((set) => set.every((x) => have.has(x)));
}

/** Pre-checks shared by the semantic and AI stages: which fields may be identified at all. */
export function identificationBlocked(fc: FieldContext): { exception: ResolutionException; reason: string } | null {
  if (fc.sensitive) return { exception: "unfamiliar", reason: "Sensitive declaration: never identified by similarity" };
  if (fc.duplicateOf) return { exception: "duplicate", reason: `Same question as field ${fc.duplicateOf} in this section: answer it yourself` };
  if (fc.longForm) return { exception: "long_form", reason: "Long-form question: a writing task for you" };
  if (fc.compound) return { exception: "compound", reason: "This question asks more than one thing: answer it yourself" };
  if (!fc.yesNo && ((fc.section && OTHER_PERSON_SECTION.test(fc.section)) || OTHER_PERSON.test(fc.hay))) return { exception: "other_person", reason: "This field asks about another person" };
  return null;
}

export function semanticIdentify(fc: FieldContext): SemanticResult {
  const blocked = identificationBlocked(fc);
  if (blocked) return { decision: "reject", ...blocked };
  if (!fc.concepts.length) return { decision: "reject", exception: "unfamiliar", reason: "No recognizable wording" };

  const best = new Map<Intent, number>();
  for (const a of ALIAS_CONCEPTS) {
    if (guardBlocks(fc, a.id) || !requirementMet(fc, a.id)) continue;
    const s = similarity(fc.concepts, a.concepts);
    if (s > (best.get(a.id) ?? 0)) best.set(a.id, s);
  }
  const ranked = [...best.entries()].map(([intent, score]) => ({ intent, score })).sort((a, b) => b.score - a.score);
  if (!ranked.length || ranked[0].score < SEMANTIC_CANDIDATE) return { decision: "reject", exception: "unfamiliar", reason: "New question: no canonical field is similar enough" };
  const [top, second] = ranked;
  const margin = top.score - (second?.score ?? 0);
  const confidence = Number(Math.min(top.score, top.score * (0.6 + 2 * margin)).toFixed(3));
  if (confidence >= SEMANTIC_ACCEPT && margin >= SEMANTIC_MIN_MARGIN) return { decision: "accept", intent: top.intent, confidence, runnerUp: second ?? null };
  return { decision: "candidate", candidates: ranked.slice(0, 3), confidence };
}
