/**
 * M15 composed generation: job and evidence intelligence → candidate bank → deterministic
 * composition → renderer-driven layout search → final factual, structural and export validation.
 *
 * Model calls: the contextual ATS interpretation (cached, done by the caller) and at most one
 * writer call plus one bounded repair call when the bank is not cached. Layout uses zero calls.
 * Fresh generation never reads a previous résumé, summary or skill order.
 */
import { postingText, type AtsContext } from "../intelligence/ats-context";
import { interpretJob } from "../intelligence/job";
import { renderAndMeasure, type Rendered } from "../intelligence/pipeline";
import { resumeContentChecks, type AtsCheck } from "../studio/ats";
import { contentHash, type ResumeContent, type ResumeSection } from "../studio/content";
import { blocking, guardResume, type GuardIssue } from "../studio/facts";
import { toFormat, formatKey, type Layout } from "../studio/format";
import { protectedFieldViolations } from "../studio/integrity";
import type { Evidence } from "../studio/master";
import type { PdfRenderer } from "../studio/pdf";
import type { JobContext } from "../studio/proposals";
import type { StudioProvider, Usage } from "../studio/providers";
import { assembleBank, bankKey, masterDrafts } from "./bank";
import { assemble, awardsPx, beamSearch, buildCostModel, entryPackages, greedySearch, skillGroups, skillsPx, techLine, type CostModel, type EntryPreference, type SearchProblem, type SearchState, type SearchStats } from "./compose";
import { evidenceUnits, retrieve, type Retrieval } from "./evidence";
import { domDocMeasure, localSearch, measureComponents, MeasurementCache, trailingLine, type LayoutOutcome } from "./layout";
import { buildMatrix } from "./requirements";
import { DEFAULT_POLICY, distinctOptions, objective, rankSkills, scoreCandidates, skillsSectionValue, type Objective, type RankedSkill, type ScoringPolicy } from "./scoring";
import { COMPOSITION_VERSION, type CandidateBank, type ComponentMeasurement, type RequirementMatrix } from "./types";
import { repairPrompt, runWriter, writerContractSpec, type WriterContract } from "./writer";

export interface BankStore { get(key: string): Promise<CandidateBank | null>; put(key: string, bank: CandidateBank): Promise<void> }

export interface CompositionInput {
  evidence: Evidence; job: JobContext; layout: Layout; pageLimit: 1 | 2; atsContext: AtsContext | null;
  /** "master": verified source sentences only (0 calls). "ai": one batched writer call (+≤1 repair). */
  bankSource: "master" | "ai";
  /**
   * Benchmark only: present the retrieved units in this order (the SAME set is required, else the run fails). Lets a
   * controlled experiment send byte-identical evidence to an earlier run whose order came from older heuristics.
   */
  retrievedOrder?: readonly string[];
  /**
   * Benchmark only, with retrievedOrder: use exactly those units (re-matched under the current matrix) even when today's
   * retrieval would choose a different set. Lets an offline replay keep an earlier writer's unit aliases (U1..Un) valid.
   */
  pinRetrieved?: boolean;
  /** Benchmark ablation: false disables the v3 post-selection skills revision (default: on whenever the policy values skills). */
  skillsRevision?: boolean;
  /** Writer output contract (default "full" = production). "lean" = numeric ratings, no reasons (M17 experiment); its own cache key. */
  writerContract?: WriterContract;
  /** Allow the one bounded repair call (default true). false = exactly one writer call; rejected candidates stay rejected and are counted in diagnostics.bank.repair. */
  repair?: boolean;
  provider?: StudioProvider; providerMeta?: { provider: string; model: string | null; effort: string | null };
  renderer?: (() => Promise<PdfRenderer>) | null;
  policy?: ScoringPolicy; beamWidth?: number; shortlist?: number; maxLocalAttempts?: number;
  fill?: { min: number; max: number };
  entryPreferences?: Record<string, EntryPreference>;
  bankStore?: BankStore | null; measurementCache?: MeasurementCache;
  /** Skip L1–L3 rendering (benchmark search-only mode). */
  estimateOnly?: boolean;
  /** Ablations (M15H): disable one mechanism at a time. */
  ablate?: { packages?: boolean; localSearch?: boolean; variants?: boolean; corroboration?: boolean; redundancy?: boolean };
  signal?: AbortSignal; pseudonyms?: readonly (readonly [string, string])[]; record?: (u: Usage) => Promise<void>;
  now?: Date;
}

export type CompletionStatus = "optimized_within_budget" | "evidence_limited" | "layout_limited" | "search_limited" | "estimated_only" | "invalid";

export interface CompositionDiagnostics {
  version: string; policy: string; matrix: { source: RequirementMatrix["source"]; key: string; requirements: number; eligibility: RequirementMatrix["eligibility"]; notes: string[] };
  retrieval: { eligible: number; retrieved: number; excluded: Retrieval["excluded"]; gaps: string[]; /** Why each considered unit was selected or excluded (bounded to 80). */ trace: Retrieval["trace"] };
  bank: { key: string; source: "master" | "ai"; /** Writer output contract version (absent for the master bank). */ contract?: string; cached: boolean; candidates: number; rejected: number; rejectedSamples: CandidateBank["rejected"]; questions: CandidateBank["questions"]; /** Repair call outcome for this run (absent when the bank came from cache or the master bank). */ repair?: { status: "not_needed" | "sent" | "failed" | "disabled"; repairable: number } };
  search: { stats: SearchStats[]; shortlist: { F: number; heightPx: number; ids: number }[]; chosen: string };
  objective: Objective;
  layout: { outcome: LayoutOutcome | null; components: number; componentBatches: number; font: ComponentMeasurement["fontStatus"]; measurementError: string | null; trailing: Record<string, number>; cache: { hits: number; misses: number } };
  selected: { entries: { id: string; title: string; bullets: number }[]; candidateIds: string[] };
  omitted: { id: string; text: string; reason: string }[];
  status: { primary: CompletionStatus; flags: CompletionStatus[]; explanation: string };
  /** v3 only: skills re-ranked against the provisional page (absent when the policy gives skills no value). */
  skills?: SkillsRevision;
  timings: Record<string, number>;
}
export interface SkillsRevision { revised: boolean; reverted: boolean; before: string[]; after: string[]; valueBefore: number; valueAfter: number; px: { before: number; after: number } }

export interface CompositionResult {
  ok: true; content: ResumeContent; diagnostics: CompositionDiagnostics; bank: CandidateBank; matrix: RequirementMatrix;
  rendered: Rendered | null; guard: GuardIssue[]; blockingIssues: GuardIssue[]; checks: AtsCheck[]; usages: Usage[];
  pages: { final: number; target: number; basis: "measured" | "estimated"; fill: number };
}
export type CompositionFailure = { ok: false; error: string; cancelled?: boolean; usages: Usage[] };

const ORDER: ResumeSection[] = ["education", "experience", "projects", "skills", "awards"];

export async function runComposition(input: CompositionInput): Promise<CompositionResult | CompositionFailure> {
  const t: Record<string, number> = {};
  const tick = (k: string, t0: number) => { t[k] = Date.now() - t0; };
  const usages: Usage[] = [];
  const policy0 = input.policy ?? DEFAULT_POLICY;
  const policy: ScoringPolicy = {
    ...policy0,
    weights: input.ablate?.corroboration ? { ...policy0.weights, corroboration: 0 } : policy0.weights,
    penalties: input.ablate?.redundancy ? { ...policy0.penalties, semantic: 0, techRepeat: 0, fragment: 0 } : policy0.penalties,
  };
  const fill = input.fill ?? { min: 0.9, max: 0.97 };
  const pages = input.pageLimit;

  // M15B
  let t0 = Date.now();
  const interp = interpretJob(input.job);
  const matrix = buildMatrix({ interp, context: input.atsContext, evidence: input.evidence, now: input.now, postingText: postingText(input.job) });
  const units = evidenceUnits(input.evidence);
  const retrieval = retrieve({ units, matrix, context: input.atsContext, pageLimit: pages, limit: input.pinRetrieved ? units.length : undefined });
  if (input.retrievedOrder) {
    const pos = new Map(input.retrievedOrder.map((id, i) => [id, i]));
    if (input.pinRetrieved) retrieval.retrieved = retrieval.retrieved.filter((r) => pos.has(r.unit.id));
    if (pos.size !== retrieval.retrieved.length || retrieval.retrieved.some((r) => !pos.has(r.unit.id))) return { ok: false, error: "retrievedOrder does not name exactly the retrieved units.", usages };
    retrieval.retrieved.sort((a, b) => pos.get(a.unit.id)! - pos.get(b.unit.id)!);
  }
  tick("intelligence", t0);
  if (!retrieval.retrieved.some((r) => r.unit.entryKind !== "education")) return { ok: false, error: "Add at least one experience or project with verified accomplishments to your master résumé before generating.", usages };

  // M15C
  t0 = Date.now();
  const unitIds = retrieval.retrieved.map((r) => r.unit.id);
  const spec = writerContractSpec(input.writerContract);
  const key = bankKey({ evidenceHash: input.evidence.hash, matrixKey: matrix.key, unitIds, source: input.bankSource, model: input.providerMeta?.model, effort: input.providerMeta?.effort, promptVersion: input.bankSource === "ai" ? spec.version : null });
  let bank = (await input.bankStore?.get(key).catch(() => null)) ?? null;
  let repairInfo: CompositionDiagnostics["bank"]["repair"];
  const cached = !!bank;
  if (!bank) {
    if (input.bankSource === "ai") {
      if (!input.provider) return { ok: false, error: "No writer provider configured.", usages };
      const prefs = input.evidence.letterPreferences.resumePreferences;
      const preferences = prefs ? [prefs.terminology ? `Preferred terminology: ${prefs.terminology.slice(0, 200)}` : "", prefs.detailLevel ? `Detail level: ${prefs.detailLevel}` : "", prefs.bulletLength ? `Bullet length: ${prefs.bulletLength}` : ""].filter(Boolean) : [];
      const provenance = { provider: input.providerMeta?.provider ?? input.provider.name, model: input.providerMeta?.model ?? input.provider.model, effort: input.providerMeta?.effort ?? null, promptVersion: spec.version, bankKey: key };
      const w = await runWriter({ provider: input.provider, matrix, retrieved: retrieval.retrieved, evidence: input.evidence, roleTitle: input.job.title, company: input.job.company, preferences, provenance, signal: input.signal, pseudonyms: input.pseudonyms, contract: input.writerContract });
      for (const u of w.usages) { usages.push(u); await input.record?.(u).catch(() => undefined); }
      if (w.error) return { ok: false, error: `The writer could not produce candidates: ${w.error}`, cancelled: input.signal?.aborted, usages };
      // Master sentences stay in the bank as a floor: the writer's variants compete with them, never silently replace evidence.
      let drafts = [...w.drafts, ...masterDrafts(retrieval.retrieved, key)];
      bank = assembleBank({ drafts, retrieved: retrieval.retrieved, evidence: input.evidence, matrix, context: input.atsContext, key });
      const essentialUnits = new Set(retrieval.retrieved.filter((r) => r.protectedBy.some((p) => p.startsWith("essential"))).map((r) => r.unit.id));
      const repairable = bank.rejected.filter((r) => r.sources.some((s) => essentialUnits.has(s)) && !r.reasons.some((x) => /unknown|ineligible|different entries/.test(x)));
      repairInfo = { status: !repairable.length ? "not_needed" : input.repair === false ? "disabled" : "sent", repairable: repairable.length };
      if (repairable.length && input.repair !== false) {
        const r = await input.provider.generate({ system: spec.system, prompt: `${w.prompt}\n\n${repairPrompt(repairable, w.aliases)}`, schema: spec.schema, normalize: spec.normalize, signal: input.signal, pseudonyms: input.pseudonyms });
        usages.push(r.usage); await input.record?.(r.usage).catch(() => undefined);
        if (r.ok) { drafts = [...drafts, ...spec.drafts(r.value, w.aliases, { ...provenance, origin: "ai" })]; bank = assembleBank({ drafts, retrieved: retrieval.retrieved, evidence: input.evidence, matrix, context: input.atsContext, key }); }
        else repairInfo = { status: "failed", repairable: repairable.length };
      }
      bank.usage = { calls: usages.length, inputTokens: usages.reduce((s, u) => s + u.inputTokens, 0), outputTokens: usages.reduce((s, u) => s + u.outputTokens, 0), ms: Date.now() - t0 };
    } else {
      bank = assembleBank({ drafts: masterDrafts(retrieval.retrieved, key), retrieved: retrieval.retrieved, evidence: input.evidence, matrix, context: input.atsContext, key });
    }
    await input.bankStore?.put(key, bank).catch(() => undefined);
  }
  tick("bank", t0);
  let candidates = bank.candidates;
  if (input.ablate?.variants) { const best = new Map<string, typeof candidates[number]>(); for (const c of candidates) { const p = best.get(c.accomplishmentGroupId); if (!p || (c.variant === "standard" && p.variant !== "standard")) best.set(c.accomplishmentGroupId, c); } candidates = [...best.values()]; }
  if (!candidates.length) return { ok: false, error: "No candidate accomplishment passed validation.", usages };

  // M15F L1
  t0 = Date.now();
  const cache = input.measurementCache ?? new MeasurementCache();
  let renderer: PdfRenderer | null = null;
  let components = new Map<string, ComponentMeasurement>(); let batches = 0; let font: ComponentMeasurement["fontStatus"] = "unknown"; let measurementError: string | null = null;
  if (input.renderer && !input.estimateOnly) {
    try { renderer = await input.renderer(); } catch (e) { measurementError = `renderer unavailable: ${e instanceof Error ? e.message.slice(0, 160) : "error"}`; }
    if (renderer) { const r = await measureComponents({ renderer, evidence: input.evidence, matrix, candidates, layout: input.layout, company: input.job.company, cache }); components = r.measurements; batches = r.batches; font = r.font; measurementError = r.error; }
  }
  tick("measureComponents", t0);

  try {
    // M15D/E
    t0 = Date.now();
    const scored = scoreCandidates(candidates, matrix, policy, { entryKinds: new Map(input.evidence.experiences.map((x) => [x.id, x.kind])) });
    const measuredLines = new Map([...components].map(([id, m]) => [id, m.lineCount]));
    const cm = buildCostModel({ evidence: input.evidence, matrix, layout: input.layout, pages, candidates, fillMax: fill.max, measuredLines });
    const prefs = input.entryPreferences ?? {};
    const eligibleEntries = new Set(candidates.map((c) => c.experienceId));
    const allowed = eligibleEntries;
    const infeasible = Object.entries(prefs).filter(([e, v]) => v === "required" && !eligibleEntries.has(e)).map(([e]) => e);
    const ranked = rankSkills({ evidence: input.evidence, matrix, candidates, eligibleEntryIds: eligibleEntries });
    const techLineOf = new Map(input.evidence.experiences.map((x) => [x.id, techLine(x, matrix)]));
    const verifiedAwards = input.evidence.awards.filter((a) => a.verification === "verified").map((a) => a.text).slice(0, 3);
    const entries = [...cm.sectionOf.keys()].filter((e) => eligibleEntries.has(e)).map((entryId) => {
      const preference = prefs[entryId] ?? "automatic";
      const own = [...scored.values()].filter((s) => s.c.experienceId === entryId);
      const pk = entryPackages({ entryId, section: cm.sectionOf.get(entryId)!, candidates: own, cm, byId: scored, preference, floor: policy.utilityFloor, maxPackages: input.ablate?.packages ? 1 : 8 });
      return { entryId, section: cm.sectionOf.get(entryId)!, packages: pk.packages, preference, generated: pk.generated, pruned: pk.pruned };
    }).sort((a, b) => Math.max(...b.packages.map((p) => p.sumU)) - Math.max(...a.packages.map((p) => p.sumU)) || a.entryId.localeCompare(b.entryId));

    const stats: SearchStats[] = [];
    type Option = { state: SearchState; skills: { group: string; items: string[] }[]; awards: string[]; extraPx: number; algo: string };
    const options: Option[] = [];
    for (const n of [8, 12, 16, 20]) for (const aw of [[], verifiedAwards.slice(0, 2)] as string[][]) {
      if (aw.length && !verifiedAwards.length) continue;
      const skills = skillGroups(ranked, n);
      const extraPx = skillsPx(cm, skills) + awardsPx(cm, aw);
      const problem: SearchProblem = { entries, scored, matrix, policy, cm, extraPx, discoverableBase: skills.flatMap((g) => g.items).join(", "), techLineOf };
      const beam = beamSearch(problem, input.beamWidth ?? 32); stats.push(beam.stats);
      for (const s of beam.best.slice(0, 3)) options.push({ state: s, skills, awards: aw, extraPx, algo: beam.stats.algorithm });
      const g = greedySearch(problem, [...scored.values()]); stats.push(g.stats);
      options.push({ state: g.best, skills, awards: aw, extraPx, algo: "greedy" });
    }
    // v3: shown skills carry value in proportion to their rank score, so a row of relevant skills that fits (often at no extra
    // height) is no longer lost to a tie that ignored the skills section's content. Space is still paid through extraPx.
    // Only skills the posting names or whose category belongs to the role family carry value; others may show only if free.
    // v3: shown skills carry value in proportion to their rank score (relevant skills only), so a row that fits is not lost to a tie.
    const skillsValue = (o: Option) => skillsSectionValue(o.skills, ranked, policy);
    const awardsValue = (o: Option) => o.awards.length * 0.5 + skillsValue(o); // small, documented value for verified awards (HYPOTHESIS)
    options.sort((a, b) => (b.state.F + awardsValue(b)) - (a.state.F + awardsValue(a)) || a.state.heightPx - b.state.heightPx || a.state.ids.join().localeCompare(b.state.ids.join()));
    const shortlist = distinctOptions(options, (o) => ({ ids: o.state.ids, skills: o.skills, awards: o.awards.length })).slice(0, input.shortlist ?? 5);
    tick("search", t0);

    // M15F L2 + local search on the shortlist; keep the best valid
    t0 = Date.now();
    const measure = renderer?.measure ? domDocMeasure(renderer, input.layout, input.job.company) : null;
    let best: { o: Option; out: LayoutOutcome } | null = null;
    const required = new Set(Object.entries(prefs).filter(([, v]) => v === "required").map(([k]) => k));
    const preferred = new Set(Object.entries(prefs).filter(([, v]) => v === "preferred").map(([k]) => k));
    const sectionOrder = (input.evidence.letterPreferences.resumePreferences?.sectionOrder?.filter((s): s is ResumeSection => (ORDER as string[]).includes(s)) ?? ORDER);
    for (const [i, o] of shortlist.entries()) {
      const out = await localSearch({ evidence: input.evidence, matrix, policy, scored, cm, ids: o.state.ids, skills: o.skills, awards: o.awards, pages, sectionOrder, measure, fill, maxAttempts: input.ablate?.localSearch ? 0 : i === 0 ? input.maxLocalAttempts ?? 40 : Math.min(16, input.maxLocalAttempts ?? 16), required, preferred, allowedEntries: allowed }, o.extraPx);
      const score = (x: { o: Option; out: LayoutOutcome }) => x.out.G + awardsValue(x.o);
      if (!best || (best.out.flags.overflow && !out.flags.overflow) || (!out.flags.overflow && score({ o, out }) > score(best) + 1e-6)) best = { o, out };
    }
    tick("layout", t0);
    if (!best) return { ok: false, error: "Composition found no feasible document within the page target.", usages };

    // L3 final render and validation (authoritative)
    t0 = Date.now();
    let content = assemble({ evidence: input.evidence, matrix, ids: best.out.ids, scored, skills: best.o.skills, awards: best.o.awards, pages, sectionOrder });
    // v3: the skills section was ranked before any entry was chosen, so it can repeat what the page already shows. Re-rank
    // against the provisional page and take another configuration only if it adds value within the same estimated height.
    const revision = policy.skillValue > 0 && input.skillsRevision !== false ? reviseSkills(content, best.o.skills, (pageText) => rankSkills({ evidence: input.evidence, matrix, candidates, eligibleEntryIds: eligibleEntries, selectedText: pageText }), cm, policy) : null;
    const assembleWith = (skills: { group: string; items: string[] }[], xs: readonly string[]) => assemble({ evidence: input.evidence, matrix, ids: xs, scored, skills, awards: best!.o.awards, pages, sectionOrder });
    let skillsFinal = best.o.skills;
    if (revision?.revised) { skillsFinal = revision.groups; content = assembleWith(skillsFinal, best.out.ids); }
    let rendered: Rendered | null = null;
    let ids = best.out.ids;
    if (renderer && !input.estimateOnly) {
      for (let i = 0; i < 3; i++) {
        rendered = await renderAndMeasure(content, input.layout, renderer, input.job.company).catch(() => null);
        if (!rendered || rendered.pages <= pages) break;
        // The revised skills section must not cost the page: revert it before dropping any bullet.
        if (revision?.revised && !revision.reverted) { revision.reverted = true; skillsFinal = best.o.skills; content = assembleWith(skillsFinal, ids); i--; continue; }
        // PDF disagrees with DOM: drop the lowest-utility optional bullet and re-render (bounded).
        const drop = [...ids].sort((a, b) => scored.get(a)!.U - scored.get(b)!.U)[0];
        ids = ids.filter((x) => x !== drop);
        content = assembleWith(skillsFinal, ids);
      }
    }
    tick("finalRender", t0);
    const guard = guardResume(content, input.evidence);
    const checks = rendered?.measurement.checks ?? resumeContentChecks(content);
    const protectedViolations = protectedFieldViolations(content, input.evidence);
    const finalObj = objective({ candidateIds: ids, discoverableText: [content.skills.flatMap((g) => g.items).join(", "), ...content.entries.map((e) => e.technologies)].join(" | "), preferredEntries: content.entries.filter((e) => preferred.has(e.experienceId)).length, protectedEntries: required }, scored, matrix, policy);
    const pagesFinal = rendered?.pages ?? Math.ceil(best.out.heightPx / Math.max(1, cm.usablePx));
    const fillFinal = rendered?.layout ? Math.min(1.05, rendered.layout.lastPageUtilization) : best.out.utilization;

    const flags: CompletionStatus[] = [];
    const invalid = blocking(guard).length > 0 || protectedViolations.length > 0 || (rendered ? rendered.pages > pages : best.out.flags.overflow) || checks.some((c) => c.status === "fail");
    if (invalid) flags.push("invalid");
    if (!rendered) flags.push("estimated_only");
    if (best.out.flags.evidenceLimited) flags.push("evidence_limited");
    if (best.out.flags.layoutLimited) flags.push("layout_limited");
    if (best.out.flags.searchLimited) flags.push("search_limited");
    const primary: CompletionStatus = flags.includes("invalid") ? "invalid" : flags.includes("estimated_only") ? "estimated_only" : fillFinal < fill.min ? (flags.find((f) => f !== "estimated_only") ?? "evidence_limited") : "optimized_within_budget";
    const explanation = primary === "optimized_within_budget" ? `Best document found within the search budget (${Math.round(fillFinal * 100)}% of the usable page; approximate search, not a proven optimum).`
      : primary === "invalid" ? `Not ready: ${[blocking(guard).length ? `${blocking(guard).length} fact-guard issue(s)` : "", protectedViolations.length ? "protected field changed" : "", rendered && rendered.pages > pages ? `${rendered.pages} pages against a ${pages}-page target` : "", checks.filter((c) => c.status === "fail").map((c) => c.label).join(", ")].filter(Boolean).join("; ")}.`
      : primary === "estimated_only" ? "Fit is estimated (no renderer); not verified against the exported PDF."
      : primary === "evidence_limited" ? `Underfilled (${Math.round(fillFinal * 100)}%): no further eligible evidence adds value above the utility floor; space stays white rather than padded.`
      : primary === "layout_limited" ? `Underfilled (${Math.round(fillFinal * 100)}%): remaining valuable candidates do not fit the free space.`
      : `Underfilled (${Math.round(fillFinal * 100)}%): the local-search attempt budget ran out.`;

    const selectedSet = new Set(ids);
    const usedSources = new Set(ids.flatMap((id) => scored.get(id)!.c.sourceEvidenceIds));
    const omitted = [
      ...retrieval.excluded,
      ...retrieval.retrieved.filter((r) => !usedSources.has(r.unit.id)).map((r) => {
        const best = [...scored.values()].filter((s) => s.c.sourceEvidenceIds.includes(r.unit.id)).sort((a, b) => b.U - a.U)[0];
        return { id: r.unit.id, text: r.unit.text, reason: !best ? "no candidate passed validation" : best.U < policy.utilityFloor ? `utility ${best.U.toFixed(3)} below floor ${policy.utilityFloor} (heuristic)` : "lost the space trade-off to higher-value content (heuristic)" };
      }),
    ];
    const trailing: Record<string, number> = {};
    for (const id of ids) { const m = components.get(id); if (m) trailing[trailingLine(m)] = (trailing[trailingLine(m)] ?? 0) + 1; }

    const diagnostics: CompositionDiagnostics = {
      version: COMPOSITION_VERSION, policy: policy.version,
      matrix: { source: matrix.source, key: matrix.key, requirements: matrix.requirements.length, eligibility: matrix.eligibility, notes: [...matrix.notes, ...infeasible.map((e) => `Required entry ${e} has no eligible verified accomplishment: requirement infeasible.`)] },
      retrieval: { eligible: units.filter((u) => u.eligible).length, retrieved: retrieval.retrieved.length, excluded: retrieval.excluded.slice(0, 40), gaps: retrieval.gaps, trace: retrieval.trace.slice(0, 80) },
      bank: { key: bank.key, source: input.bankSource, ...(input.bankSource === "ai" ? { contract: spec.version } : {}), cached, candidates: bank.candidates.length, rejected: bank.rejected.length, rejectedSamples: bank.rejected.slice(0, 8), questions: bank.questions, ...(repairInfo ? { repair: repairInfo } : {}) },
      search: { stats, shortlist: shortlist.map((o) => ({ F: o.state.F, heightPx: Math.round(o.state.heightPx), ids: o.state.ids.length })), chosen: best.o.algo },
      objective: finalObj,
      layout: { outcome: best.out, components: components.size, componentBatches: batches, font, measurementError, trailing, cache: { hits: cache.hits, misses: cache.misses } },
      selected: { entries: content.entries.filter((e) => e.section !== "education").map((e) => ({ id: e.experienceId, title: e.title, bullets: e.bullets.length })), candidateIds: [...selectedSet] },
      omitted: omitted.slice(0, 60),
      status: { primary, flags, explanation },
      ...(revision ? { skills: { revised: revision.revised, reverted: revision.reverted, before: revision.before, after: revision.after, valueBefore: revision.valueBefore, valueAfter: revision.valueAfter, px: revision.px } } : {}),
      timings: t,
    };
    return { ok: true, content, diagnostics, bank, matrix, rendered, guard, blockingIssues: blocking(guard), checks, usages, pages: { final: pagesFinal, target: pages, basis: rendered ? "measured" : "estimated", fill: Math.round(fillFinal * 1000) / 1000 } };
  } finally {
    await renderer?.close().catch(() => undefined);
  }
}

/**
 * Skills after a provisional entry selection (v3). Skills the page already names in a bullet or technology line are
 * discounted (rankSkills selectedText), except evidence-backed skills an essential requirement names. Every count that fits
 * within the original section's estimated height is considered (the page, not a fixed n, bounds it); the most valuable
 * configuration replaces the original only when strictly better. The final render verifies it (reverted on overflow).
 */
export function reviseSkills(content: ResumeContent, original: { group: string; items: string[] }[], rerank: (pageText: string) => RankedSkill[], cm: CostModel, policy: Pick<ScoringPolicy, "skillValue">): SkillsRevision & { groups: { group: string; items: string[] }[] } {
  const pageText = content.entries.flatMap((e) => [...e.bullets.map((b) => b.text), e.technologies ?? ""]).join(" | ");
  // Only skills a posting requirement names justify a change: role-family affinity alone would reward padding (more
  // tools at equal height), which the Affirm replay showed (MVVM, Prophet, Hamcrest displacing nothing of value).
  const ranked = rerank(pageText).map((s) => (s.requirementIds.length ? s : { ...s, affinity: 0 }));
  const basePx = skillsPx(cm, original);
  const valueBefore = skillsSectionValue(original, ranked, policy);
  let pick = { groups: original, v: valueBefore, px: basePx };
  for (let n = 1; n <= ranked.length; n++) {
    const g = skillGroups(ranked.filter((s) => s.requirementIds.length || original.some((o) => o.items.includes(s.name))), n);
    const px = skillsPx(cm, g);
    if (px > basePx) continue;
    const v = skillsSectionValue(g, ranked, policy);
    if (v > pick.v + 1e-6) pick = { groups: g, v, px };
  }
  const revised = pick.groups !== original;
  const r3 = (x: number) => Math.round(x * 1000) / 1000;
  return { revised, reverted: false, groups: pick.groups, before: original.flatMap((g) => g.items), after: pick.groups.flatMap((g) => g.items), valueBefore: r3(valueBefore), valueAfter: r3(pick.v), px: { before: Math.round(basePx), after: Math.round(pick.px) } };
}

export const compositionInputsHash = (x: { evidenceHash: string; jobHash: string; layout: Layout; pageLimit: number; policy: string; bankKey: string }) =>
  contentHash({ v: COMPOSITION_VERSION, ...x, layout: formatKey(toFormat(x.layout)) });
