/**
 * Role fit for the v4 letter writer (Cover Letter Studio V2, spec §5 "skill gaps as learning opportunities").
 *
 * Reuses the stored job analysis (the cached ats-context interpretation and the deterministic qualification coverage):
 * no new model call. Each requirement unit is placed in one of the spec's classes so the writer can choose evidence and
 * learning connections honestly:
 *
 *   demonstrated        shown on the résumé
 *   in_record           in the verified record but not on the résumé (the letter may use it)
 *   partial             partial or claimed-only experience (state scope honestly)
 *   transferable        an adjacent foundation, never the skill itself
 *   missing_mandatory   a mandatory qualification with no evidence: never disguised, never claimed
 *   not_evidenced       anything else without evidence: a learning connection only when Personal Intelligence confirms the
 *                       interest; otherwise irrelevant to the letter
 */
import type { CoverageUnit, QualificationCoverage } from "../intelligence/coverage";

export type FitClass = "demonstrated" | "in_record" | "partial" | "transferable" | "missing_mandatory" | "not_evidenced";
export interface FitItem { unit: string; requirement: string; class: FitClass; mandatory: boolean; weight: number }

const ORDER: FitClass[] = ["demonstrated", "in_record", "partial", "transferable", "missing_mandatory", "not_evidenced"];
const RANK = new Map(ORDER.map((c, i) => [c, i]));

export function fitClass(u: Pick<CoverageUnit, "class" | "category">): FitClass {
  switch (u.class) {
    case "demonstrated": return "demonstrated";
    case "document_gap": return "in_record";
    case "partial": case "claimed_only": return "partial";
    case "transferable": return "transferable";
    default: return u.category === "mandatory_qualification" || u.category === "eligibility" ? "missing_mandatory" : "not_evidenced";
  }
}

/** One item per unit label (strongest class wins), heaviest first; duplicates and zero-weight units dropped. */
export function letterFit(coverage: Pick<QualificationCoverage, "units">): FitItem[] {
  const best = new Map<string, FitItem>();
  for (const u of coverage.units) {
    if (u.duplicateOf || u.weight <= 0) continue;
    const item: FitItem = { unit: u.unit, requirement: u.requirement, class: fitClass(u), mandatory: u.category === "mandatory_qualification" || u.category === "eligibility", weight: u.weight };
    const key = u.unit.toLowerCase();
    const cur = best.get(key);
    if (!cur || RANK.get(item.class)! < RANK.get(cur.class)! || (item.class === cur.class && item.weight > cur.weight)) best.set(key, item);
  }
  return [...best.values()].sort((a, b) => RANK.get(a.class)! - RANK.get(b.class)! || b.weight - a.weight);
}

const LABEL: Record<FitClass, string> = {
  demonstrated: "Demonstrated on the résumé",
  in_record: "In the verified record, not on the résumé (usable in the letter)",
  partial: "Partial experience (keep the real scope)",
  transferable: "Transferable foundations (present as a foundation, never as the skill itself)",
  missing_mandatory: "Required, but the analysis found no evidence (it can miss things: use what <evidence> really shows; otherwise never claim or disguise it)",
  not_evidenced: "No evidence found by the analysis (same caution; a learning connection only if <personal_intelligence> confirms the interest; otherwise leave out)",
};

/** Compact prompt block (≤ ~1,500 characters); empty when there is no analysis. */
export function letterFitBlock(items: readonly FitItem[], opts: { perClass?: number; maxChars?: number } = {}): string {
  if (!items.length) return "";
  const per = opts.perClass ?? 6; const max = opts.maxChars ?? 1500;
  const lines: string[] = [];
  for (const c of ORDER) {
    const xs = items.filter((i) => i.class === c).slice(0, per).map((i) => i.unit.replace(/\s+/g, " ").slice(0, 60));
    if (xs.length) lines.push(`- ${LABEL[c]}: ${xs.join("; ")}`);
  }
  let out = lines.join("\n");
  while (out.length > max && lines.length) { lines.pop(); out = lines.join("\n"); }
  return out;
}
