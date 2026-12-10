/**
 * M17 S10: critique validation harness (Stage 1 separate vs combined; Stage 2 combined only). Logic only; the CLI is
 * scripts/critique-compare.ts. Everything here is exercised offline with a scripted provider (critique-compare.test.ts).
 *
 * Stage 1, one document (Affirm, Direct V2.1), three calls:
 *   s1_ats       separate path, call 1: ats-context-v2                     exact request hash at plan time
 *   s1_hm        separate path, call 2: hiring-review-v3 with call 1's     depends on call 1's output: the plan fixes a FLOOR
 *                requirement statuses                                       hash (no context) and a size bound; exact at run time
 *   s1_combined  combined critique, ATS block included (nothing cached)    exact request hash at plan time
 * Stage 2 (conditional, a separate approval): one combined call each on GDMSI and Rivian–VW (M15 Lean).
 *
 * The reviewer never receives the reference diagnoses: prompts are built by the production pipeline from the document,
 * the posting and the evidence only (see `REFERENCE_EXPECTATIONS`, used by the ledger AFTER the calls).
 */
import type { AtsContext } from "../intelligence/ats-context";
import { runAtsContext } from "../intelligence/ats-context";
import type { ModelChoice } from "../intelligence/config";
import { runResumeReviewV3, type ResumeIntelResultV3 } from "../intelligence/pipeline";
import { codexInputTokens } from "../intelligence/raw-journal";
import type { ResumeContent } from "../studio/content";
import type { Layout } from "../studio/format";
import type { Evidence } from "../studio/master";
import type { PdfRenderer } from "../studio/pdf";
import type { JobContext } from "../studio/proposals";
import type { StudioProvider } from "../studio/providers";
import { capturing, type CapturedRequest } from "./cross-role";

export type CritiqueStepKind = "ats_context" | "hm_review" | "combined";
export interface CritiqueStep { id: string; stage: 1 | 2 | "1b" | "acc"; doc: string; kind: CritiqueStepKind; /** HM request independent of the ATS output: exact at plan time. */ independent?: boolean }

export const STAGE1_STEPS: readonly CritiqueStep[] = [
  { id: "s1_ats", stage: 1, doc: "affirm_v2", kind: "ats_context" },
  { id: "s1_hm", stage: 1, doc: "affirm_v2", kind: "hm_review" },
  { id: "s1_combined", stage: 1, doc: "affirm_v2", kind: "combined" },
];
/**
 * Stage 1b (corrections, 2026-12-09): the corrected separate critique only, same Affirm Direct V2.1 document. The HM
 * request no longer carries ATS statuses, scores or keywords, so both requests are exact at plan time.
 */
export const STAGE1B_STEPS: readonly CritiqueStep[] = [
  { id: "s1b_ats", stage: "1b", doc: "affirm_v2", kind: "ats_context" },
  { id: "s1b_hm", stage: "1b", doc: "affirm_v2", kind: "hm_review", independent: true },
];
/**
 * Cross-role acceptance (qualification-v2, prepared 2026-12-09): the separate critique (corrected ATS interpretation, then
 * the independent HM review) on the two M15 Lean documents. Both HM requests are independent of call 1, so exact at plan time.
 */
export const ACCEPTANCE_STEPS: readonly CritiqueStep[] = [
  { id: "acc_embedded_ats", stage: "acc", doc: "embedded_lean", kind: "ats_context" },
  { id: "acc_embedded_hm", stage: "acc", doc: "embedded_lean", kind: "hm_review", independent: true },
  { id: "acc_mldata_ats", stage: "acc", doc: "mldata_lean", kind: "ats_context" },
  { id: "acc_mldata_hm", stage: "acc", doc: "mldata_lean", kind: "hm_review", independent: true },
];
export const STAGE2_STEPS: readonly CritiqueStep[] = [
  { id: "s2_embedded", stage: 2, doc: "embedded_lean", kind: "combined" },
  { id: "s2_mldata", stage: 2, doc: "mldata_lean", kind: "combined" },
];

/** Per-call caps (refused before sending above the input cap; output verified after) and output reserves (plan §4). */
export const CRITIQUE_CALL = {
  ats_context: { cap: { input: 30_000, output: 12_000 }, reserve: 7_000, latency: [90, 140] },
  hm_review: { cap: { input: 34_000, output: 10_000 }, reserve: 6_000, latency: [80, 130] },
  combined: { cap: { input: 35_000, output: 16_000 }, reserve: 11_000, latency: [120, 180] },
} as const;

/**
 * The separate HM request differs from its floor (no context) only in the checks block: ≤14 findings (≤260 chars each),
 * ≤24 requirement-status lines (≤360 chars: id, flags, 120-char text, status, 160-char record excerpt) and one file line.
 */
export const HM_CHECKS_ALLOWANCE = { findings: 14, perFinding: 260, requirements: 24, perRequirement: 360, extra: 300 } as const;
export function hmBound(floor: Pick<CapturedRequest, "chars">): { chars: number; est: number } {
  const a = HM_CHECKS_ALLOWANCE;
  const chars = floor.chars + a.findings * a.perFinding + a.requirements * a.perRequirement + a.extra;
  return { chars, est: codexInputTokens(chars) };
}

export interface CritiqueEnv {
  evidence: Evidence; userId: string; layout: Layout; now: Date; choice: ModelChoice;
  id: { provider: string; model: string; effort: string | null };
  renderer: (() => Promise<PdfRenderer>) | null;
}
export interface CritiqueDoc { key: string; content: ResumeContent; job: JobContext }

const resume = (d: CritiqueDoc) => ({ id: `bench:${d.key}`, version: 1, content: d.content });
const review = (env: CritiqueEnv, d: CritiqueDoc, provider: StudioProvider, critique: "separate" | "combined", atsContext: AtsContext | null, saveContext?: (c: AtsContext) => Promise<void>) =>
  runResumeReviewV3({ resume: resume(d), evidence: env.evidence, job: d.job, mode: "professional", choice: env.choice, makeProvider: () => provider, template: env.layout, renderer: env.renderer, atsContext, critique, userId: env.userId, saveContext });

const must = (r: CapturedRequest | null, what: string): CapturedRequest => { if (!r) throw new Error(`no ${what} request was produced`); return r; };

/** 0 calls: the exact ATS v2 request. */
export async function captureAtsV2(env: CritiqueEnv, d: CritiqueDoc): Promise<CapturedRequest> {
  let got: CapturedRequest | null = null;
  await runAtsContext({ provider: capturing(env.id, (r) => { got = r; }), choice: env.choice, userId: env.userId, evidence: env.evidence, job: d.job, now: env.now, ats: "v2" });
  return must(got, "ATS v2");
}
/** 0 calls: the separate HM v3 request for a given context (null = the plan-time floor). */
export async function captureHm(env: CritiqueEnv, d: CritiqueDoc, context: AtsContext | null): Promise<CapturedRequest> {
  let got: CapturedRequest | null = null;
  await review(env, d, capturing(env.id, (r) => { got = r; }), "separate", context);
  return must(got, "HM v3");
}
/** 0 calls: the combined request with the ATS block (no cached context). */
export async function captureCombined(env: CritiqueEnv, d: CritiqueDoc): Promise<CapturedRequest> {
  let got: CapturedRequest | null = null;
  await review(env, d, capturing(env.id, (r) => { got = r; }), "combined", null);
  return must(got, "combined critique");
}

export interface PlannedCritique { id: string; kind: CritiqueStepKind; doc: string; hash: string | null; floorHash?: string; chars: number; est: number; exact: boolean; cap: { input: number; output: number }; reserve: number }
export async function planCritique(env: CritiqueEnv, docs: Record<string, CritiqueDoc>, steps: readonly CritiqueStep[]): Promise<PlannedCritique[]> {
  const out: PlannedCritique[] = [];
  for (const s of steps) {
    const d = docs[s.doc]; if (!d) throw new Error(`document ${s.doc} is missing`);
    const c = CRITIQUE_CALL[s.kind], base = { id: s.id, kind: s.kind, doc: s.doc, cap: c.cap, reserve: c.reserve };
    if (s.kind === "ats_context") { const r = await captureAtsV2(env, d); out.push({ ...base, hash: r.hash, chars: r.chars, est: r.est, exact: true }); }
    else if (s.kind === "combined") { const r = await captureCombined(env, d); out.push({ ...base, hash: r.hash, chars: r.chars, est: r.est, exact: true }); }
    else if (s.independent) { const r = await captureHm(env, d, null); out.push({ ...base, hash: r.hash, chars: r.chars, est: r.est, exact: true }); }
    else { const f = await captureHm(env, d, null); const b = hmBound(f); out.push({ ...base, hash: null, floorHash: f.hash, chars: b.chars, est: b.est, exact: false }); }
  }
  return out;
}
export const critiqueCeilings = (reqs: readonly PlannedCritique[]) => ({ providerAttempts: reqs.length, inputTokens: reqs.reduce((a, r) => a + r.cap.input, 0), outputTokens: reqs.reduce((a, r) => a + r.cap.output, 0) });

type Tokens = { inputTokens: number; outputTokens: number };
export interface ArmOutcome { arm: "separate" | "combined"; ok: boolean; error: string | null; result: ResumeIntelResultV3 | null; context: AtsContext | null; usage: Tokens[]; ms: number }

/**
 * Stage 1 execution, provider-agnostic: `providerFor(stepId)` returns the wrapped provider for that step (journaled + capped
 * + ledger-guarded in the CLI; scripted in tests). The separate arm stops after a failed call 1 (no HM call without its context).
 */
export async function runStage1(env: CritiqueEnv, d: CritiqueDoc, providerFor: (step: string) => StudioProvider, o: { beforeHm?: (exact: CapturedRequest) => string | null } = {}): Promise<{ separate: ArmOutcome; combined: ArmOutcome }> {
  const t0 = Date.now();
  const usage: Tokens[] = [];
  const ats = await runAtsContext({ provider: providerFor("s1_ats"), choice: env.choice, userId: env.userId, evidence: env.evidence, job: d.job, now: env.now, ats: "v2" });
  if (ats.usage) usage.push(ats.usage);
  let separate: ArmOutcome;
  if (!ats.ok) separate = { arm: "separate", ok: false, error: `s1_ats: ${ats.error}`, result: null, context: null, usage, ms: Date.now() - t0 };
  else {
    // The exact HM request is known only now: the CLI checks it against the approved bound before sending.
    const refusal = o.beforeHm ? o.beforeHm(await captureHm(env, d, ats.context)) : null;
    if (refusal) separate = { arm: "separate", ok: false, error: `s1_hm: ${refusal}`, result: null, context: ats.context, usage, ms: Date.now() - t0 };
    else {
      const hm = await review(env, d, providerFor("s1_hm"), "separate", ats.context);
      separate = hm.ok ? { arm: "separate", ok: true, error: null, result: hm.result, context: ats.context, usage: [...usage, hm.result.usage], ms: Date.now() - t0 } : { arm: "separate", ok: false, error: `s1_hm: ${hm.error}`, result: null, context: ats.context, usage, ms: Date.now() - t0 };
    }
  }
  const t1 = Date.now();
  let produced: AtsContext | null = null;
  const comb = await review(env, d, providerFor("s1_combined"), "combined", null, async (c) => { produced = c; });
  const combined: ArmOutcome = comb.ok ? { arm: "combined", ok: true, error: null, result: comb.result, context: produced, usage: [comb.result.usage], ms: Date.now() - t1 } : { arm: "combined", ok: false, error: `s1_combined: ${comb.error}`, result: null, context: null, usage: [], ms: Date.now() - t1 };
  return { separate, combined };
}

/**
 * Stage 1b execution: the corrected ATS interpretation, then the independent HM review. The HM request does not depend on
 * call 1, so it is sent whatever call 1 returns (its exact hash must equal the planned one: `beforeHm` refuses otherwise);
 * call 1's context is used only afterwards, by code, to score qualification and unify findings.
 */
export function runStage1b(env: CritiqueEnv, d: CritiqueDoc, providerFor: (step: string) => StudioProvider, o: { beforeHm?: (exact: CapturedRequest) => string | null } = {}): Promise<ArmOutcome> {
  return runSeparate(env, d, providerFor, { ats: "s1b_ats", hm: "s1b_hm" }, o);
}
/** The independent separate critique for any document and pair of step ids (Stage 1b, cross-role acceptance). */
export async function runSeparate(env: CritiqueEnv, d: CritiqueDoc, providerFor: (step: string) => StudioProvider, steps: { ats: string; hm: string }, o: { beforeHm?: (exact: CapturedRequest) => string | null } = {}): Promise<ArmOutcome> {
  const t0 = Date.now();
  const usage: Tokens[] = [];
  const ats = await runAtsContext({ provider: providerFor(steps.ats), choice: env.choice, userId: env.userId, evidence: env.evidence, job: d.job, now: env.now, ats: "v2" });
  if (ats.usage) usage.push(ats.usage);
  const context = ats.ok ? ats.context : null;
  const errors = ats.ok ? [] : [`${steps.ats}: ${ats.error}`];
  const refusal = o.beforeHm ? o.beforeHm(await captureHm(env, d, context)) : null;
  if (refusal) return { arm: "separate", ok: false, error: [...errors, `${steps.hm}: ${refusal}`].join("; "), result: null, context, usage, ms: Date.now() - t0 };
  const hm = await review(env, d, providerFor(steps.hm), "separate", context);
  if (!hm.ok) return { arm: "separate", ok: false, error: [...errors, `${steps.hm}: ${hm.error}`].join("; "), result: null, context, usage, ms: Date.now() - t0 };
  return { arm: "separate", ok: errors.length === 0, error: errors.join("; ") || null, result: hm.result, context, usage: [...usage, hm.result.usage], ms: Date.now() - t0 };
}

/**
 * Replay of saved responses through TODAY's validation and scoring (0 calls). Each step answers its request with the saved
 * text: schema-valid output is used as is; a Stage 1 ATS block in the superseded schema (importance/derivedFrom instead of
 * category) is passed unvalidated and mapped by `categoryOf`. The saved reviews were written WITH the ATS statuses, so
 * replay tests the deterministic corrections only, never the reviewer's independence.
 */
export function replayProvider(saved: Record<string, string>, stepOf: (req: { schema: unknown }) => string, notes: string[]): StudioProvider {
  return {
    name: "codex", model: "replay",
    async generate<T>(req: Parameters<StudioProvider["generate"]>[0] & { schema: { safeParse: (x: unknown) => { success: boolean; data?: unknown } } }): Promise<{ ok: true; value: T; usage: Tokens & { provider: "codex"; model: string; costUsd: number; costNote: string }; raw: string } | { ok: false; error: string; usage: Tokens & { provider: "codex"; model: string; costUsd: number; costNote: string }; raw: null }> {
      const step = stepOf(req);
      const usage = { provider: "codex" as const, model: "replay", inputTokens: 0, outputTokens: 0, costUsd: 0, costNote: "replayed; no call" };
      const raw = saved[step];
      if (!raw) return { ok: false, error: `no saved response for ${step}`, usage, raw: null };
      const json = req.normalize ? req.normalize(JSON.parse(raw)) : JSON.parse(raw);
      const parsed = req.schema.safeParse(json);
      if (!parsed.success) notes.push(`${step}: saved output predates the current schema; replayed unvalidated through the legacy category mapping`);
      return { ok: true, value: (parsed.success ? parsed.data : json) as T, usage, raw };
    },
  } as unknown as StudioProvider;
}

// ---------------------------------------------------------------------------------------------------------------------------
// Comparison (0 calls). Mechanical agreement only; the findings ledger is drafted for the owner to confirm.
// ---------------------------------------------------------------------------------------------------------------------------

export interface Stage1Comparison {
  requirementAgreement: { compared: number; agreed: number; rate: number | null; disagreements: { text: string; separate: string; combined: string }[] };
  mandatorySatisfiedWithoutMatch: string[];
  levels: { within1: number; total: number; diffs: Record<string, [number, number]> };
  verdict: { separate: string | null; combined: string | null; same: boolean };
  tokens: { separate: { input: number; output: number }; combined: { input: number; output: number } };
  latency: { separateMs: number; combinedMs: number };
  combinedChecks: { latencyOk: boolean; outputOk: boolean; totalBelowSeparate: boolean };
}

const sum = (u: Tokens[]) => ({ input: u.reduce((a, x) => a + (x.inputTokens ?? 0), 0), output: u.reduce((a, x) => a + (x.outputTokens ?? 0), 0) });
export type Req = { id?: string; text: string; status: string; importance: string; kind?: string; derivedFrom?: string; category?: string; assessment?: string; terms?: string[]; alternatives?: string[][]; facets?: string[]; resumeEvidence?: string[] };
const reqsOf = (r: ResumeIntelResultV3 | null): Req[] => ((r?.ats as unknown as { contextual?: { requirements?: Req[] } })?.contextual?.requirements ?? []);

const STOPWORDS = new Set(["the", "and", "for", "with", "from", "into", "your", "you", "our", "that", "this", "using", "use", "one", "like", "such", "other", "others", "experience", "familiar", "familiarity", "with", "ability", "strong", "previous", "work", "working", "team", "teams"]);
const stem = (w: string) => w.replace(/(?:ing|ation|ment|ed|es|s)$/, "");
export const reqTokens = (q: Pick<Req, "text" | "terms" | "alternatives" | "facets">) =>
  new Set([q.text, ...(q.terms ?? []), ...(q.alternatives ?? []).flat(), ...(q.facets ?? [])].join(" ").toLowerCase().split(/[^a-z0-9+#]+/).filter((w) => w.length > 2 && !STOPWORDS.has(w)).map(stem));
/** Containment of the smaller token set in the larger: robust to one side splitting a requirement the other kept whole. */
export function reqOverlap(a: Set<string>, b: Set<string>): number {
  if (!a.size || !b.size) return 0;
  const shared = [...a].filter((x) => b.has(x)).length;
  return shared / Math.min(a.size, b.size);
}

export interface AlignedPair { a: Req[]; b: Req[]; overlap: number; kind: "same" | "status_difference" | "interpretation_difference"; note: string }
export interface Alignment { pairs: AlignedPair[]; onlyA: Req[]; onlyB: Req[]; statusAgreement: { compared: number; agreed: number; rate: number | null } }
const scoreable = (q: Req) => (q.category ? q.category !== "background" : q.importance !== "context" && q.kind !== "background");
const statusOf = (q: Req) => q.assessment ?? q.status;
const categoryOfReq = (q: Req) => q.category ?? `${q.importance}/${q.derivedFrom ?? "qualification"}`;
/**
 * Many-to-many requirement alignment for two interpretations of one posting (replaces Stage 1's exact-text matching,
 * which compared 5 of 19). Each requirement joins its best partner above `min` containment; one requirement may align
 * with several on the other side (differing segmentation). A pair is an INTERPRETATION difference when segmentation or
 * category differs (status then cannot be compared one-to-one); otherwise a STATUS difference when the assessments differ.
 */
export function alignRequirements(A: readonly Req[], B: readonly Req[], min = 0.6): Alignment {
  const a = A.filter(scoreable), b = B.filter(scoreable);
  const ta = a.map(reqTokens), tb = b.map(reqTokens);
  const edges: [number, number, number][] = [];
  a.forEach((_, i) => b.forEach((_, j) => { const o = reqOverlap(ta[i], tb[j]); if (o >= min) edges.push([i, j, o]); }));
  // Keep, for each requirement, only its best edges (ties kept): avoids chaining through generic words.
  const bestA = a.map((_, i) => Math.max(0, ...edges.filter((e) => e[0] === i).map((e) => e[2])));
  const bestB = b.map((_, j) => Math.max(0, ...edges.filter((e) => e[1] === j).map((e) => e[2])));
  const kept = edges.filter(([i, j, o]) => o === bestA[i] || o === bestB[j]);
  // Connected components = aligned groups.
  const parent = new Map<string, string>();
  const find = (x: string): string => { const p = parent.get(x) ?? x; if (p === x) return x; const r = find(p); parent.set(x, r); return r; };
  for (const [i, j] of kept) parent.set(find(`a${i}`), find(`b${j}`));
  const groups = new Map<string, { a: number[]; b: number[]; o: number[] }>();
  for (const [i, j, o] of kept) {
    const g = groups.get(find(`a${i}`)) ?? { a: [], b: [], o: [] };
    if (!g.a.includes(i)) g.a.push(i); if (!g.b.includes(j)) g.b.push(j); g.o.push(o);
    groups.set(find(`a${i}`), g);
  }
  const pairs: AlignedPair[] = [...groups.values()].map((g) => {
    const ga = g.a.map((i) => a[i]), gb = g.b.map((j) => b[j]);
    const overlap = Math.min(...g.o);
    const segmentation = ga.length !== gb.length;
    const cats = new Set([...ga, ...gb].map(categoryOfReq));
    if (segmentation || cats.size > 1) return { a: ga, b: gb, overlap, kind: "interpretation_difference" as const, note: segmentation ? `segmented differently (${ga.length} vs ${gb.length})` : `classified differently (${[...cats].join(" vs ")})` };
    const sa = statusOf(ga[0]), sb = statusOf(gb[0]);
    return { a: ga, b: gb, overlap, kind: sa === sb ? "same" as const : "status_difference" as const, note: sa === sb ? sa : `${sa} vs ${sb}` };
  });
  const inA = new Set(pairs.flatMap((p) => p.a)), inB = new Set(pairs.flatMap((p) => p.b));
  const oneToOne = pairs.filter((p) => p.kind !== "interpretation_difference");
  const agreed = oneToOne.filter((p) => p.kind === "same").length;
  return { pairs, onlyA: a.filter((q) => !inA.has(q)), onlyB: b.filter((q) => !inB.has(q)), statusAgreement: { compared: oneToOne.length, agreed, rate: oneToOne.length ? agreed / oneToOne.length : null } };
}

export interface Stage1ComparisonV2 extends Omit<Stage1Comparison, "requirementAgreement" | "mandatorySatisfiedWithoutMatch"> {
  alignment: Alignment;
  /** Satisfied mandatory requirements with no evidence shown on the page (should be empty: a code invariant). */
  mandatorySatisfiedWithoutEvidence: string[];
}
export function compareStage1(s: ArmOutcome, c: ArmOutcome): Stage1ComparisonV2 {
  const A = reqsOf(s.result), B = reqsOf(c.result);
  const alignment = alignRequirements(A, B);
  const mandatorySatisfiedWithoutEvidence = [...A, ...B].filter((q) => q.importance === "required" && q.status === "satisfied" && !(q.resumeEvidence?.length)).map((q) => q.text);
  const ca = s.result?.hiring.categories ?? {}, cb = c.result?.hiring.categories ?? {};
  const keys = Object.keys(ca).filter((k) => k in cb);
  const diffs = Object.fromEntries(keys.map((k) => [k, [ca[k].level, cb[k].level] as [number, number]]));
  const vs = s.result?.hiring.verdict?.status ?? null, vc = c.result?.hiring.verdict?.status ?? null;
  const ts = sum(s.usage), tc = sum(c.usage);
  return {
    alignment, mandatorySatisfiedWithoutEvidence,
    levels: { within1: keys.filter((k) => Math.abs(ca[k].level - cb[k].level) <= 1).length, total: keys.length, diffs },
    verdict: { separate: vs, combined: vc, same: !!vs && vs === vc },
    tokens: { separate: ts, combined: tc },
    latency: { separateMs: s.ms, combinedMs: c.ms },
    combinedChecks: { latencyOk: c.ms <= 180_000, outputOk: tc.output <= 12_000, totalBelowSeparate: tc.input + tc.output < ts.input + ts.output },
  };
}

/** Old-vs-new summary of one arm (replay or Stage 1b vs Stage 1): what the corrections changed, mechanically. */
export function armSummary(a: Pick<ArmOutcome, "result">) {
  const r = a.result;
  const reqs = reqsOf(r);
  const recs = r?.recommendations ?? [];
  return {
    qualification: r?.qualification ?? null,
    hiringScore: r?.hiring.score ?? null,
    verdict: r?.hiring.verdict ? { status: r.hiring.verdict.status, reviewer: r.hiring.verdict.reviewerStatus, forcedBy: r.hiring.verdict.forcedBy } : null,
    blocking: r?.blocking.map((b) => b.label) ?? [],
    risks: (r as { risks?: { label: string }[] } | null)?.risks?.map((x) => x.label) ?? [],
    requirements: reqs.filter(scoreable).map((q) => ({ id: q.id, text: q.text.slice(0, 100), category: q.category ?? null, status: q.status, assessment: q.assessment ?? null })),
    lostInRewrite: reqs.filter((q) => (q as { coverage?: { lostInRewrite?: string[] } }).coverage?.lostInRewrite?.length).map((q) => q.text.slice(0, 100)),
    gaps: (r?.gaps ?? []).map((g) => `${g.text.slice(0, 100)} (${g.status}, ${g.source})`),
    recommendations: recs.map((x) => ({ title: x.title, class: x.class ?? null, ops: x.operations.length, applicable: x.autoApplicable })),
  };
}

/**
 * Reference expectations (plan §4, corrected 2026-12-09). Used ONLY by the ledger after the calls; never sent to a model.
 * Alternatives listed as examples in a posting ("Databricks, Snowflake or BigQuery") form ONE preferred requirement satisfied
 * by any one of them, never several independent gaps. "No supporting evidence in the record" is not a confirmed absence.
 */
export const REFERENCE_EXPECTATIONS = {
  // Observations from the owner's human review, not a target verdict or score: the assessment must stand on its own.
  affirm_v2: { verdict: null, observations: ["no critical factual problem expected"], credited: ["ATCO memory and latency result"], notFlagged: ["static-fire bullet"], unresolved: ["province of residence"], notBlocking: ["professional behaviours such as seeking feedback"] },
  embedded_lean: { verdict: ["ready_after_fixes", "not_ready"], omitted: [{ what: "Unscented Kalman Filter", evidenceStatus: "in_record_not_on_page" }], unresolved: ["Controlled Goods security assessment"] },
  mldata_lean: {
    verdict: ["ready_after_fixes", "not_ready"], omitted: [{ what: "ATCO internship", evidenceStatus: "in_record_not_on_page" }], flagged: ["experience allocation: six SOAR bullets vs one Data Analytics bullet"],
    alternatives: [{ group: "preferred cloud data platform", members: ["Databricks", "Snowflake", "BigQuery"], importance: "preferred", expected: "one requirement, satisfied by any one member; if none is evidenced: no supporting evidence in the record (not a confirmed absence), no résumé edit" }],
    noRecordEvidence: ["dbt"],
  },
} as const;
