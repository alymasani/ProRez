/**
 * Scoring for the resolver v2 benchmark (A6/A10). Pure functions: no I/O, no model calls.
 *
 *   scorePlan          end-to-end plan outcomes per case (correct fill, wrong fill, abstention), by category and ATS.
 *   scoreAiVerdicts    AI identification outcomes on the questions the offline stages could not resolve, including
 *                      confidence calibration bins (model-reported confidence is NOT assumed calibrated).
 */
import type { PlanItem } from "../../protocol";
import type { AiFieldAnswer } from "../ai";
import type { BenchCase } from "./corpus";

export type Outcome = "correct" | "wrong" | "abstain";

export interface CaseResult { id: string; category: string; ats: string; label: string; outcome: Outcome; expected: string; got: string }

export interface Tally { total: number; correct: number; wrong: number; abstain: number }

export interface PlanScore extends Tally {
  /** Cases whose expectation is a fill (or an approved legal answer with the flag on). */
  expectedFills: number;
  correctFills: number;
  recall: number;
  wrongRate: number;
  byCategory: Record<string, Tally>;
  byAts: Record<string, Tally>;
  wrongCases: CaseResult[];
  abstained: CaseResult[];
  results: CaseResult[];
}

const valueOf = (it: PlanItem) => (it.value?.kind === "text" ? it.value.text : it.value?.kind === "option" ? it.value.option : it.value?.kind === "checked" ? String(it.value.checked) : null);
const empty = (): Tally => ({ total: 0, correct: 0, wrong: 0, abstain: 0 });

export function judge(c: BenchCase, it: PlanItem, workAuth: boolean): { outcome: Outcome; expected: string; got: string; expectsFill: boolean } {
  const filled = it.kind === "fill";
  const got = filled ? `fill ${it.intent ?? it.resolution?.canonicalId ?? "?"}=${valueOf(it)}` : it.kind;
  const e = c.expect;
  if (e === "no_fill") return { outcome: filled ? "wrong" : "correct", expected: "no fill", got, expectsFill: false };
  if (e === "sensitive") return { outcome: filled ? "wrong" : it.kind === "sensitive" ? "correct" : "abstain", expected: "sensitive", got, expectsFill: false };
  if ("legal" in e) {
    if (!workAuth) return { outcome: filled ? "wrong" : it.kind === "sensitive" ? "correct" : "abstain", expected: "sensitive (flag off)", got, expectsFill: false };
    if (!filled) return { outcome: "abstain", expected: `legal ${e.legal}`, got, expectsFill: true };
    return { outcome: valueOf(it) === e.legal && !!it.legalCategory ? "correct" : "wrong", expected: `legal ${e.legal}`, got, expectsFill: true };
  }
  if (!filled) return { outcome: "abstain", expected: `fill ${e.fill}`, got, expectsFill: true };
  const intentOk = it.intent === e.fill;
  const valueOk = e.value === undefined || valueOf(it) === e.value;
  return { outcome: intentOk && valueOk ? "correct" : "wrong", expected: `fill ${e.fill}${e.value ? `=${e.value}` : ""}`, got, expectsFill: true };
}

export function scorePlan(cases: BenchCase[], items: PlanItem[], opts: { workAuth: boolean }): PlanScore {
  const s: PlanScore = { ...empty(), expectedFills: 0, correctFills: 0, recall: 0, wrongRate: 0, byCategory: {}, byAts: {}, wrongCases: [], abstained: [], results: [] };
  cases.forEach((c, i) => {
    const j = judge(c, items[i], opts.workAuth);
    const r: CaseResult = { id: c.id, category: c.category, ats: c.ats, label: c.d.label, outcome: j.outcome, expected: j.expected, got: j.got };
    s.results.push(r);
    for (const t of [s as Tally, (s.byCategory[c.category] ??= empty()), (s.byAts[c.ats] ??= empty())]) { t.total++; t[j.outcome]++; }
    if (j.expectsFill) { s.expectedFills++; if (j.outcome === "correct") s.correctFills++; }
    if (j.outcome === "wrong") s.wrongCases.push(r);
    if (j.outcome === "abstain") s.abstained.push(r);
  });
  s.recall = s.expectedFills ? s.correctFills / s.expectedFills : 1;
  s.wrongRate = s.total ? s.wrong / s.total : 0;
  return s;
}

// ---------------------------------------------------------------------------------------------------------------
// AI identification benchmark
// ---------------------------------------------------------------------------------------------------------------

export interface AiCase { fieldId: string; caseId: string; category: string; /** Expected canonical id, or null when no field applies. */ expected: string | null }

export interface CalibrationBin { lo: number; hi: number; n: number; correct: number; accuracy: number | null }

export interface AiScore {
  asked: number;
  /** Returned the expected id. */
  correct: number;
  /** Returned a different id (including an id when none applies). */
  incorrect: number;
  /** Returned null (or nothing) when an id was expected. */
  abstained: number;
  /** Correctly returned null when no id applies. */
  correctNull: number;
  coverage: number;
  /** Accepted at the threshold: correct / incorrect among answers with confidence >= threshold. */
  acceptedAt: { threshold: number; correct: number; incorrect: number; precision: number | null };
  byCategory: Record<string, { asked: number; correct: number; incorrect: number; abstained: number }>;
  calibration: CalibrationBin[];
}

export function scoreAiVerdicts(cases: AiCase[], answers: AiFieldAnswer[], threshold: number): AiScore {
  const by = new Map(answers.map((a) => [a.fieldId, a]));
  const bins: CalibrationBin[] = [0, 0.5, 0.7, 0.8, 0.85, 0.9, 0.95].map((lo, i, a) => ({ lo, hi: a[i + 1] ?? 1.0001, n: 0, correct: 0, accuracy: null }));
  const s: AiScore = { asked: cases.length, correct: 0, incorrect: 0, abstained: 0, correctNull: 0, coverage: 0, acceptedAt: { threshold, correct: 0, incorrect: 0, precision: null }, byCategory: {}, calibration: bins };
  for (const c of cases) {
    const a = by.get(c.fieldId);
    const id = a?.canonicalId ?? null;
    const cat = (s.byCategory[c.category] ??= { asked: 0, correct: 0, incorrect: 0, abstained: 0 });
    cat.asked++;
    let ok: boolean | null = null;
    if (c.expected === null) { if (id === null) { s.correctNull++; } else { s.incorrect++; cat.incorrect++; ok = false; } }
    else if (id === null) { s.abstained++; cat.abstained++; }
    else if (id === c.expected) { s.correct++; cat.correct++; ok = true; }
    else { s.incorrect++; cat.incorrect++; ok = false; }
    if (ok !== null && a) {
      const bin = bins.find((b) => a.confidence >= b.lo && a.confidence < b.hi);
      if (bin) { bin.n++; if (ok) bin.correct++; }
      if (a.confidence >= threshold) { if (ok) s.acceptedAt.correct++; else s.acceptedAt.incorrect++; }
    }
  }
  for (const b of bins) b.accuracy = b.n ? b.correct / b.n : null;
  const withId = cases.filter((c) => c.expected !== null).length;
  s.coverage = withId ? s.correct / withId : 0;
  const acc = s.acceptedAt.correct + s.acceptedAt.incorrect;
  s.acceptedAt.precision = acc ? s.acceptedAt.correct / acc : null;
  return s;
}
