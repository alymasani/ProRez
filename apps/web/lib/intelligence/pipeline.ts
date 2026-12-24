/**
 * Resume Intelligence 2.0 pipeline (worker side). Logical stages are combined
 * into as few model calls as possible:
 *
 *   Generation  Call 1  strategy + content selection + writing (one call)
 *               (code)  proposal mapping, fact guard, render + measure pages
 *               Call 3  at most one corrective pass (PageFillConfig.maxCorrectivePasses):
 *                       condense when over the page target, expand when clearly underfilled
 *                       and unused verified evidence exists; the candidate is kept only if
 *                       judgeCorrection finds it valid and better
 *   Review      (code)  render PDF/DOCX, extraction checks, ATS compatibility
 *               Call 2  Hiring Manager Review + unified recommendations (one call)
 *               (code)  scores, validation, fact guard, conflicts, cache
 *   Letters     one generation call; one critique call (+ deterministic cross-document checks)
 *
 * Every result records the provider/model/effort that actually ran. A failed
 * or refused call returns an error; nothing is ever substituted.
 */
import { summaryRequested } from "../studio/presentation";
import { assessCandidate, summarizeImpact, type ImpactSummary } from "./impact";
import { applyRecommendations } from "./operations";
import { evidenceInventory, planLines, planResume, retentionLedger, type LedgerEntry, type RetentionLedger } from "./plan";
import { ATS_CONTEXT_SYSTEM_V2, atsContextSchemaV2, atsReportV3, buildContext, contextualAts, normalizeAtsContextOutput, postingText, type AtsContext, type AtsContextOutputV2, type ContextualQualificationV2, type ContextualReportV2, type FileCompatibility, type QualificationMatch } from "./ats-context";
import { inspectLayout, layoutHints, templateCapacity, type LayoutInspection } from "../studio/layout-tools";
import type { DomMeasurement } from "../studio/pdf";
import { layoutKey, toFormat, type Layout } from "../studio/format";
import { resumeText, SECTION_TITLES, contentHash, type LetterContent, type ResumeContent } from "../studio/content";
import { exportChecks, type AtsCheck } from "../studio/ats";
import { buildDocx, crossValidateDocx, docxText } from "../studio/docx";
import { bulletLineCapacity, estimatePages } from "../studio/fit";
import { blocking, guardLetter, guardResume, type LetterGuardOptions } from "../studio/facts";
import type { OtherLetter } from "./letter-style";
import type { EmployerSource } from "./employer-sources";
import { letterEvidence, letterJob, reviewSelection } from "./letter-context";
import { LETTER_GENERATE_SYSTEM_V4, LETTER_REVIEW_SYSTEM_V4, letterGenerateOutputSchemaV4, letterGeneratePromptV4, letterReviewOutputSchemaV4, letterReviewPromptV4, letterV4Checks, type LetterGenerateOutputV4, type LetterPlan, type LetterTests, type RecentOpening, type V4Finding } from "./letter-v4";
import { measurePdfLayout, type PdfLayout } from "../studio/pdf-layout";
import type { Evidence } from "../studio/master";
import { crossValidatePdf, extractPdf, inlineFonts, type PdfRenderer } from "../studio/pdf";
import { projectFormat } from "../studio/project-format";
import { applyDecisions, proposalInOneFormat, toProposal, type Aliases, type JobContext, type Proposal, type TailorOutput, type TailorScope } from "../studio/proposals";
import { codexProvider, providerFor, studioAiConfigFromEnv, type GenerateResult, type ProviderDeps, type StudioProvider, type Usage } from "../studio/providers";
import { blocksText, blocksToHtml, documentTitle, letterBlocks, resumeBlocks } from "../studio/render";
import { loadSkill, withSkill } from "../studio/writing-skills";
import { LETTER_WORD_TARGETS, wordCount } from "../studio/content";
import { atsCompatibility, deterministicAtsOf, type AtsCompatibilityReport, type DeterministicAts, type FileMeasurement } from "./ats-engine";
import type { IntelUsage } from "./cache";
import { LETTER_CATEGORIES, LETTER_VERSIONS, letterRubric, pageFillFromEnv, PROMPT_VERSIONS, PROMPT_VERSIONS_V3, type LetterVersion, type CritiqueMode, type FillStatus, type ModelChoice, type PageFillConfig, type QualityMode } from "./config";
import { evidencePack } from "./evidence";
import { interpretJob, type JobInterpretation } from "./job";
import { letterChecks, toLetterReview, type LetterCheck, type LetterRecommendation, type LetterReview } from "./letter";
import {
  CONDENSE_SYSTEM, EXPAND_SYSTEM, expandPrompt, GENERATE_SYSTEM, LETTER_GENERATE_SYSTEM, LETTER_GENERATE_SYSTEM_V2, LETTER_GENERATE_SYSTEM_V3, letterGeneratePromptV2, LETTER_REVIEW_SYSTEM, LETTER_REVIEW_SYSTEM_V2, LETTER_REVIEW_SYSTEM_V3, letterReviewPromptV2, letterReviewPromptV3, letterReviewOutputSchemaV2, type LetterReviewOutput, REVIEW_SYSTEM, condensePrompt, generateOutputSchema, generatePrompt,
  letterForReview, letterGenerateOutputSchema, letterGeneratePrompt, letterReviewOutputSchema, letterReviewPrompt, resumeForReview, reviewOutputSchema, reviewPrompt, type GenerateOutput,
  critiquePrompt, critiqueSchema, critiqueSystem, REVIEW_SYSTEM_V3, reviewOutputSchemaV3, reviewPromptV3, type ReviewOutputV3,
} from "./prompts";
import { layoutLines, layoutMetrics, toHiringReview, toHiringReviewV3, unifyRecommendations, type HiringReview, type LayoutMetrics, type Recommendation, type SkillGap } from "./review";
import { compareResumeEvidence, type EvidencePreservationReport } from "./evidence-ledger";
import { buildPreGenAtsContract, formatAtsGuidanceBlock } from "./ats-hint";
import { blockingConditions, forceVerdict, qualificationRisks, type BlockingCondition, type QualificationRisk } from "./scoring";

export type MakeProvider = (choice: ModelChoice) => StudioProvider;

/** The provider for a model choice: resolves explicit providers directly without silent fallback to Gemini. */
export function defaultMakeProvider(deps: ProviderDeps = {}): MakeProvider {
  return (choice) => {
    const config = studioAiConfigFromEnv();
    if (choice.provider === "codex") return codexProvider({ ...config, codexModel: choice.model, codexEffort: choice.effort ?? "medium" });
    if (choice.provider === "claude-code") return providerFor("claude-code", { ...config, claudeModel: choice.model || config.claudeModel }, deps);
    if (choice.provider === "openai") return providerFor("openai", { ...config, openaiModel: choice.model || config.openaiModel }, deps);
    if (choice.provider === "gemini") return providerFor("gemini", config, deps);
    return providerFor("auto", config, deps);
  };
}

export function toIntelUsage(usages: readonly Usage[], choice: ModelChoice, mode: QualityMode, startedAt: number, cache: "hit" | "miss" = "miss"): IntelUsage {
  const all = usages.flatMap((u) => (u.attempts?.length ? u.attempts : [u]));
  const final = usages.at(-1);
  const lastAttempt = final?.attempts?.at(-1) ?? final;
  const has = (k: "cachedInputTokens" | "uncachedInputTokens" | "cacheWriteInputTokens" | "reasoningTokens" | "totalTokens" | "providerDurationMs") =>
    all.some((u) => typeof u[k] === "number");
  const sumOpt = (k: "cachedInputTokens" | "uncachedInputTokens" | "cacheWriteInputTokens" | "reasoningTokens" | "totalTokens" | "providerDurationMs") =>
    has(k) ? all.reduce((s, u) => s + (typeof u[k] === "number" ? u[k]! : 0), 0) : null;
  const provider = final?.routing?.selected ?? final?.provider ?? choice.provider;
  const model = final?.routing?.model ?? final?.model ?? choice.model;
  const firstAttempt = final?.attempts?.[0];
  const fellBack = Boolean(
    final?.routing?.fallbackReason ||
    (firstAttempt && final?.routing && (firstAttempt.provider !== final.routing.selected || firstAttempt.model !== final.routing.model)),
  );
  const fallback = fellBack
    ? {
        from: firstAttempt?.model ? `${firstAttempt.provider} (${firstAttempt.model})` : (firstAttempt?.provider ?? choice.provider),
        to: model ? `${provider} (${model})` : provider,
        reason: final?.routing?.fallbackReason ?? final?.routing?.reason ?? "primary provider unavailable",
      }
    : null;
  const inputTokens = all.reduce((s, u) => s + u.inputTokens, 0);
  const outputTokens = all.reduce((s, u) => s + u.outputTokens, 0);
  const cachedInputTokens = sumOpt("cachedInputTokens");
  const uncachedInputTokens = has("uncachedInputTokens")
    ? sumOpt("uncachedInputTokens")
    : (cachedInputTokens !== null ? Math.max(0, inputTokens - cachedInputTokens) : null);
  return {
    provider,
    model,
    effort: lastAttempt?.effort ?? choice.effort,
    mode,
    requestedProvider: choice.provider,
    requestedModel: final?.requestedModel ?? choice.model,
    servedModel: lastAttempt?.servedModel ?? null,
    modelVerified: lastAttempt?.modelVerified ?? false,
    ...(fallback ? { fallback } : {}),
    inputTokens,
    cachedInputTokens,
    uncachedInputTokens,
    cacheWriteInputTokens: sumOpt("cacheWriteInputTokens"),
    outputTokens,
    reasoningTokens: sumOpt("reasoningTokens"),
    totalTokens: has("totalTokens") ? sumOpt("totalTokens") : (inputTokens + outputTokens),
    usageSource: lastAttempt?.usageSource ?? (cache === "hit" ? "replayed" : "provider_reported"),
    sessionId: lastAttempt?.sessionId ?? null,
    startedAt: all[0]?.startedAt ?? new Date(startedAt).toISOString(),
    completedAt: lastAttempt?.completedAt ?? new Date().toISOString(),
    durationMs: Date.now() - startedAt,
    providerDurationMs: sumOpt("providerDurationMs"),
    calls: usages.length,
    retries: Math.max(0, all.length - usages.length),
    costUsd: all.reduce((s, u) => s + u.costUsd, 0),
    costNote: final?.costNote ?? "",
    cache,
    ...(lastAttempt?.errorCategory ? { errorCategory: lastAttempt.errorCategory } : {}),
    ...(lastAttempt?.rateLimits ? { rateLimits: lastAttempt.rateLimits } : {}),
  };
}

const jobText = (job: JobContext) => [job.title, job.description, ...job.responsibilities, ...job.qualifications].join("\n");

// ---------------------------------------------------------------------------
// Rendering and measurement (same renderer and checks as export)
// ---------------------------------------------------------------------------

export interface Rendered { pages: number; measurement: FileMeasurement; layout: PdfLayout | null; dom: DomMeasurement | null }

export async function renderAndMeasure(content: ResumeContent | LetterContent, template: Layout, renderer: PdfRenderer, company: string): Promise<Rendered> {
  const kind = content.kind === "resume" ? "resume" : "cover_letter";
  const blocks = content.kind === "resume" ? resumeBlocks(content, { technologies: toFormat(template).technologies, compactSingleBulletProjects: toFormat(template).compactProjects }) : letterBlocks(content);
  const title = documentTitle(content.header.name, kind, company);
  const fonts = await inlineFonts(toFormat(template).template);
  const pdf = await renderer.render(blocksToHtml(blocks, { title, kind, format: toFormat(template), fonts }));
  // M13C: per-line geometry with the same fonts (résumés only; optional on the renderer).
  const dom = kind === "resume" && renderer.measure ? await renderer.measure(blocksToHtml(blocks, { title, kind, format: toFormat(template), fonts, preview: true })).catch(() => null) : null;
  const info = await extractPdf(pdf);
  const docx = buildDocx(blocks, { title, author: content.header.name, kind, format: toFormat(template) });
  const expected = blocksText(blocks);
  const headings = content.kind === "resume" ? content.sectionOrder.filter((s) => blocks.some((b) => b.t === "heading" && b.text === SECTION_TITLES[s])).map((s) => SECTION_TITLES[s]) : [];
  const [pdfCross, docxCross, layout] = await Promise.all([crossValidatePdf(pdf, expected), crossValidateDocx(docx, expected), measurePdfLayout(pdf, { template, kind, headings }).catch(() => null)]);
  const checks: AtsCheck[] = exportChecks({ kind, expected, headings, email: content.header.email, phone: content.header.phone, pageLimit: content.kind === "resume" ? content.pageLimit : 1, pdf: info, docx: docxText(docx), pdfCross, docxCross });
  return { pages: info.pages, measurement: { basis: "rendered_file", text: info.text, pages: info.pages, checks }, layout, dom };
}

export interface Measured { pages: number; basis: "measured" | "estimated"; rendered: Rendered | null; layout: PdfLayout | null }

export async function measurePages(content: ResumeContent, template: Layout, renderer: (() => Promise<PdfRenderer>) | null, company: string): Promise<Measured> {
  if (renderer) {
    let r: PdfRenderer | null = null;
    try {
      r = await renderer();
      const rendered = await renderAndMeasure(content, template, r, company);
      return { pages: rendered.pages, basis: "measured", rendered, layout: rendered.layout };
    } catch { /* fall back to the calibrated estimate; reported as such */ } finally { await r?.close().catch(() => undefined); }
  }
  return { pages: estimatePages(content, template), basis: "estimated", rendered: null, layout: null };
}

// ---------------------------------------------------------------------------
// Generation
// ---------------------------------------------------------------------------

/** What a draft looks like on the page and against the deterministic checks (for corrective-pass decisions). */
export interface DraftStats { pages: number; fill: number; fillBasis: "measured" | "estimated"; fillStatus: FillStatus; freeLines: number | null; bullets: number; blocking: number; ats: number | null }
export interface CorrectionReport {
  kind: "condense" | "expand" | null;
  status: "not_needed" | "accepted" | "rejected" | "skipped" | "failed";
  reasons: string[];
  before: DraftStats; after: DraftStats | null;
}

export interface GenerationResult {
  ok: true;
  proposal: Proposal;
  strategy: GenerateOutput["strategy"];
  pages: { initial: number; final: number; target: number; basis: "measured" | "estimated"; condensed: boolean; unresolved: string | null; fill: number; fillBasis: "measured" | "estimated"; fillStatus: FillStatus };
  correction: CorrectionReport;
  /** M13C layout inspection of the final draft (measured in Chromium/PDF, or estimated). */
  layout: LayoutSummary;
  /** M13B evidence retention ledger (planned → included / omitted / lost). */
  retention: RetentionSummary;
  usage: IntelUsage;
  model: ModelChoice;
  promptVersion: string;
  interpretation: Pick<JobInterpretation, "roleFamily" | "seniority" | "hash">;
  evidence: { included: number; omitted: number };
  evidencePreservation?: EvidencePreservationReport;
}

const citedIds = (c: ResumeContent) => new Set(c.entries.flatMap((e) => e.bullets.flatMap((b) => b.sourceIds)));

/**
 * Accept a corrective candidate only if it is valid AND better on the thing it
 * was meant to fix, never merely because utilization went up: within the page
 * target, no new blocking fact-guard issue, no ATS loss, the first draft's
 * cited accomplishments retained (≥90%), and a real change in fill.
 */
export function judgeCorrection(kind: "condense" | "expand", before: DraftStats, after: DraftStats, retained: number, target: number): string[] {
  const reasons: string[] = [];
  if (kind === "expand" && after.pages > target) reasons.push(`renders ${after.pages} pages against a ${target}-page target`);
  if (kind === "condense" && !(after.pages < before.pages || after.pages <= target)) reasons.push("does not reduce the page count");
  if (after.blocking > before.blocking) reasons.push(`adds ${after.blocking - before.blocking} unsupported claim(s)`);
  if (before.ats !== null && after.ats !== null && after.ats < before.ats - 1) reasons.push(`lowers ATS compatibility from ${before.ats} to ${after.ats}`);
  if (kind === "expand" && retained < 0.9) reasons.push(`drops ${Math.round((1 - retained) * 100)}% of the first draft's accomplishments`);
  if (kind === "expand" && after.fill < before.fill + 0.02) reasons.push("does not use materially more of the page");
  return reasons;
}

export async function runGeneration(input: {
  base: ResumeContent; evidence: Evidence; job: JobContext; mode: QualityMode; choice: ModelChoice; makeProvider: MakeProvider; template: Layout;
  /** Changes outside this part of the résumé are dropped (default: the whole résumé). */
  scope?: TailorScope;
  instruction?: string; signal?: AbortSignal; pseudonyms?: readonly (readonly [string, string])[]; renderer?: (() => Promise<PdfRenderer>) | null; record?: (u: Usage) => Promise<void>;
  fill?: PageFillConfig;
  /** M13A/B: validated contextual interpretation (planning and the no-ATS-loss check); null → v1. */
  atsContext?: AtsContext | null;
}): Promise<GenerationResult | { ok: false; error: string; cancelled?: boolean; usage?: IntelUsage }> {
  const t0 = Date.now();
  const scope = input.scope ?? "all";
  const fillCfg = input.fill ?? pageFillFromEnv();
  const target = input.base.pageLimit;
  const interp = interpretJob(input.job);
  const pack = evidencePack(input.evidence, interp, jobText(input.job), { current: input.base, pageLimit: target });
  const skill = await loadSkill("resume-writer");
  const prefs = input.evidence.letterPreferences.resumePreferences;
  const preferences = prefs ? [prefs.terminology ? `Preferred terminology: ${prefs.terminology.slice(0, 200)}` : "", prefs.detailLevel ? `Detail level: ${prefs.detailLevel}` : "", prefs.bulletLength ? `Bullet length: ${prefs.bulletLength}` : ""].filter(Boolean) : [];
  const provider = input.makeProvider(input.choice);
  const usages: Usage[] = [];
  const call = async <T,>(system: string, prompt: string, schema: import("zod").ZodType<T>): Promise<GenerateResult<T>> => {
    const r = await provider.generate({ system, prompt, schema, signal: input.signal, pseudonyms: input.choice.provider === "auto" ? input.pseudonyms : undefined });
    usages.push(r.usage);
    await input.record?.(r.usage).catch(() => undefined);
    return r;
  };
  const acceptAll = (p: Proposal) => applyDecisions(input.base, p, Object.fromEntries(p.changes.map((c) => [c.id, { accept: true }])), input.evidence);
  const measure = async (p: Proposal) => {
    const content = acceptAll(p);
    const m = await measurePages(content, input.template, input.renderer ?? null, input.job.company);
    const lay = layoutMetrics(content, input.template, m.basis === "measured" ? m.pages : null, m.layout, fillCfg);
    const stats: DraftStats = {
      pages: m.pages, fill: lay.targetFill, fillBasis: lay.fillBasis, fillStatus: lay.fillStatus, freeLines: lay.freeLines, bullets: lay.bullets,
      blocking: blocking(guardResume(content, input.evidence)).length,
      ats: (input.atsContext ? contextualAts({ content, documentHash: contentHash(content), job: input.job, evidence: input.evidence, file: m.rendered?.measurement ?? null }, input.atsContext) : atsCompatibility({ content, documentHash: contentHash(content), job: input.job, evidence: input.evidence, file: null })).score,
    };
    const inspection = inspectLayout(content, input.template, { dom: m.rendered?.dom ?? null, pdf: m.layout, pages: m.basis === "measured" ? m.pages : null }, fillCfg.min);
    return { content, m, stats, inspection };
  };
  const cpl = templateCapacity(input.template, 1).charsPerLine;
  // Locator of a rendered bullet in the draft JSON ("E2 bullet 3"), by text.
  const locator = (draft: GenerateOutput) => {
    const key = (t: string) => t.toLowerCase().replace(/[^a-z0-9]+/g, "").slice(0, 80);
    const map = new Map<string, string>();
    for (const e of draft.entries) e.bullets.forEach((b, j) => map.set(key(b.text), `${e.entry} bullet ${j + 1}`));
    return (text: string) => map.get(key(text)) ?? null;
  };

  const system = withSkill(GENERATE_SYSTEM, "resume-writer", skill);
  const space = bulletLineCapacity(input.base, input.template, target, (fillCfg.min + fillCfg.max) / 2);
  // M13B: deterministic plan (inventory → rank → capacity → allocation); advice for the writer, not a quota.
  const inventory = evidenceInventory({ evidence: input.evidence, ranked: pack.ranked, aliases: pack.aliases, context: input.atsContext ?? null, layout: input.template });
  const plan = planResume(inventory, input.base, input.template, (fillCfg.min + fillCfg.max) / 2);
  const atsGuidance = formatAtsGuidanceBlock(buildPreGenAtsContract({ job: input.job, evidence: input.evidence, cachedContext: input.atsContext ?? null }));
  const revisionGuardrails = [
    !input.base.summary.text.trim() && !summaryRequested(input.instruction)
      ? "Keep the summary omitted: the owner's résumé format has none."
      : "",
    projectFormat(input.base) === "multi"
      ? "Projects: every project keeps two or more bullets."
      : projectFormat(input.base) === "single" ? "Projects: every project keeps exactly one bullet; never give one project more than the others." : "Projects: give every project the same format, all with one bullet or all with two.",
    "Targeted-edit preservation: keep unaffected high-value engineering accomplishments intact; do NOT remove strong verified bullets or add unrelated experiences unless explicitly requested.",
  ].filter(Boolean).join(" ");
  const effectiveInstruction = [input.instruction?.trim(), revisionGuardrails, atsGuidance].filter(Boolean).join("\n\n");
  const r = await call(system, generatePrompt({ evidenceText: pack.text, job: input.job, interp, current: input.base, pageTarget: target, instruction: effectiveInstruction, preferences, space, plan: planLines(plan) }), generateOutputSchema);
  if (!r.ok) return { ok: false, error: `${input.choice.label} could not generate the résumé: ${r.error}`, cancelled: r.cancelled, usage: toIntelUsage(usages, input.choice, input.mode, t0) };
  let out: GenerateOutput = r.value;
  let proposal = toProposal(out as TailorOutput, input.base, input.evidence, pack.aliases, scope);
  // M18: Guard against legacy Operation 2 regression (Kepler V1->V2): never inject an unrequested summary.
  if (!input.base.summary.text.trim() && !summaryRequested(input.instruction)) {
    proposal = { ...proposal, changes: proposal.changes.filter((c) => c.type !== "summary") };
  }
  // M18 Task 5: Active regression prevention — on targeted edits, restore unrequested high-value bullets dropped from existing entries.
  const preCheck = compareResumeEvidence(input.base, acceptAll(proposal), { targetedEdit: true });
  if (preCheck.unexplainedMaterialLoss) {
    const droppedBySource = new Set(preCheck.highValueLosses.filter((l) => !l.justified).map((l) => l.sourceId));
    const baseByExp = new Map(input.base.entries.map((e) => [e.experienceId, e]));
    proposal = {
      ...proposal,
      changes: proposal.changes.map((c) => {
        if (c.type !== "bullets" || !c.experienceId || !c.items) return c;
        const baseEntry = baseByExp.get(c.experienceId);
        if (!baseEntry) return c;
        const presentSources = new Set(c.items.flatMap((it) => it.sourceIds));
        const restored = baseEntry.bullets.filter((b) => b.sourceIds.some((s) => droppedBySource.has(s)) && b.sourceIds.every((s) => !presentSources.has(s)));
        if (!restored.length) return c;
        return {
          ...c,
          items: [...c.items, ...restored.map((b) => ({ text: b.text, sourceIds: [...b.sourceIds] }))],
          after: [...c.after, ...restored.map((b) => b.text)],
          rationale: `${c.rationale} (Preserved ${restored.length} unaffected high-value accomplishment(s) from the previous version.)`.trim(),
        };
      }),
    };
    // Restored bullets may have given one project more than the others.
    proposal = proposalInOneFormat(proposal, input.base, input.evidence);
  }
  const first = await measure(proposal);
  let final = first, condensed = false, unresolved: string | null = null;
  const correction: CorrectionReport = { kind: null, status: "not_needed", reasons: [], before: first.stats, after: null };
  const budget = fillCfg.maxCorrectivePasses;

  if (first.stats.pages > target) {
    correction.kind = "condense";
    if (budget < 1) { correction.status = "skipped"; correction.reasons.push("corrective passes are disabled (PROREZ_INTEL_CORRECTIVE_PASSES=0)"); }
    else {
      // The condenser sees the draft as written, not the master records' full text.
      const c = await call(withSkill(CONDENSE_SYSTEM, "resume-writer", skill), condensePrompt({ evidenceText: pack.text, interp, draft: draftForRevision(out), overBy: `${first.stats.pages} pages (${first.m.basis})`, pageTarget: target, layout: layoutHints(first.inspection, "condense", locator(out), cpl) }), generateOutputSchema);
      if (!c.ok) { correction.status = "failed"; correction.reasons.push(c.error.slice(0, 200)); }
      else {
        const p2 = toProposal(c.value as TailorOutput, input.base, input.evidence, pack.aliases, scope);
        const cand = await measure(p2);
        correction.after = cand.stats;
        const why = judgeCorrection("condense", first.stats, cand.stats, 1, target);
        if (!why.length) { proposal = p2; out = { ...c.value, strategy: { ...out.strategy, spacePlan: `${out.strategy.spacePlan} Condensed: ${c.value.strategy.spacePlan}`.slice(0, 800) } }; final = cand; condensed = true; correction.status = "accepted"; }
        else { correction.status = "rejected"; correction.reasons.push(...why); }
      }
    }
    if (final.stats.pages > target) unresolved = `Still ${final.stats.pages} pages against a ${target}-page target after ${condensed ? "one condensation pass" : "generation"}. Options: accept the proposal and use "Trim to fit" (removes the lowest-priority bullets), drop a project, or choose a two-page target.`;
  } else if (first.stats.fillStatus === "underfilled") {
    correction.kind = "expand";
    const cited = citedIds(first.content);
    const unused: string[] = [];
    for (const x of pack.selected.experiences) {
      if (x.kind === "education") continue;
      for (const a of x.accomplishments) {
        if (a.archived || a.verification !== "verified" || cited.has(a.id)) continue;
        const alias = pack.aliases.toAlias.get(a.id), ea = pack.aliases.toAlias.get(x.id);
        if (alias && ea) unused.push(`${alias} (${ea} ${x.role || x.title}): ${a.text.slice(0, 260)}`);
      }
    }
    // M13B: offer the most valuable unused evidence first (planner score), not record order.
    const scoreOf = new Map(inventory.map((i) => [i.alias, i.score]));
    unused.sort((x, y) => (scoreOf.get(y.split(" ")[0]) ?? 0) - (scoreOf.get(x.split(" ")[0]) ?? 0));
    const lockedAll = input.base.locks?.order && input.base.entries.every((e) => e.locked);
    if (budget < 1) { correction.status = "skipped"; correction.reasons.push("corrective passes are disabled (PROREZ_INTEL_CORRECTIVE_PASSES=0)"); }
    else if (!unused.length) { correction.status = "skipped"; correction.reasons.push("no further verified evidence to add: the remaining space stays white rather than padded"); }
    else if (lockedAll) { correction.status = "skipped"; correction.reasons.push("all content is locked"); }
    else {
      const e = await call(withSkill(EXPAND_SYSTEM, "resume-writer", skill), expandPrompt({ evidenceText: pack.text, interp, draft: draftForRevision(out), freeLines: first.stats.freeLines ?? Math.max(1, Math.round((fillCfg.min - first.stats.fill) * 50)), fillPct: Math.round(first.stats.fill * 100), basis: first.stats.fillBasis === "measured" ? "measured on the rendered PDF" : "estimated", pageTarget: target, unused: unused.slice(0, 16), layout: layoutHints(first.inspection, "expand", locator(out), cpl) }), generateOutputSchema);
      if (!e.ok) { correction.status = "failed"; correction.reasons.push(e.error.slice(0, 200)); }
      else {
        let candOut: GenerateOutput = e.value;
        let p2 = toProposal(candOut as TailorOutput, input.base, input.evidence, pack.aliases, scope);
        let cand = await measure(p2);
        // Over the target by a little: drop the newest additions (never the first draft's content) until it fits.
        for (let i = 0; i < 6 && cand.stats.pages > target; i++) {
          const trimmed = dropLastAddition(candOut, cited, pack.aliases);
          if (!trimmed) break;
          candOut = trimmed;
          p2 = toProposal(candOut as TailorOutput, input.base, input.evidence, pack.aliases, scope);
          cand = await measure(p2);
        }
        const retainedOf = (c: ResumeContent) => { const after = citedIds(c); return cited.size ? [...cited].filter((id) => after.has(id)).length / cited.size : 1; };
        // The candidate lost first-draft content: keep the first draft and take only its new, evidence-backed bullets.
        if (retainedOf(cand.content) < 0.9) {
          let merged: GenerateOutput | null = mergeAdditions(out, candOut, cited, pack.aliases);
          if (merged) {
            let mp = toProposal(merged as TailorOutput, input.base, input.evidence, pack.aliases, scope);
            let mc = await measure(mp);
            for (let i = 0; i < 6 && merged && mc.stats.pages > target; i++) {
              merged = dropLastAddition(merged, cited, pack.aliases);
              if (merged) { mp = toProposal(merged as TailorOutput, input.base, input.evidence, pack.aliases, scope); mc = await measure(mp); }
            }
            if (merged) { candOut = merged; p2 = mp; cand = mc; correction.reasons.push("the revision dropped first-draft content; only its new bullets were merged into the first draft"); }
          }
        }
        // Additions the fact guard flags are removed (never first-draft content), then the candidate is judged.
        if (cand.stats.blocking > first.stats.blocking) {
          const known = new Set(blocking(guardResume(first.content, input.evidence)).map((i) => i.id));
          const flagged = new Set(blocking(guardResume(cand.content, input.evidence)).filter((i) => !known.has(i.id)).map((i) => i.text.trim()));
          const cleaned = dropAdditions(candOut, cited, pack.aliases, (text) => flagged.has(text.trim().slice(0, 300)));
          if (cleaned) {
            const removed = candOut.entries.reduce((n, e) => n + e.bullets.length, 0) - cleaned.entries.reduce((n, e) => n + e.bullets.length, 0);
            candOut = cleaned; p2 = toProposal(candOut as TailorOutput, input.base, input.evidence, pack.aliases, scope); cand = await measure(p2);
            correction.reasons.push(`removed ${removed} added bullet(s) the fact guard flagged`);
          }
        }
        const retained = retainedOf(cand.content);
        correction.after = cand.stats;
        const why = judgeCorrection("expand", first.stats, cand.stats, retained, target);
        if (!why.length) { proposal = p2; out = { ...candOut, strategy: { ...out.strategy, spacePlan: `${out.strategy.spacePlan} Expanded: ${candOut.strategy.spacePlan}`.slice(0, 800) } }; final = cand; correction.status = "accepted"; }
        else { correction.status = "rejected"; correction.reasons.push(...why); }
      }
    }
  }
  return {
    ok: true, proposal, strategy: out.strategy,
    pages: { initial: first.stats.pages, final: final.stats.pages, target, basis: final.m.basis, condensed, unresolved, fill: final.stats.fill, fillBasis: final.stats.fillBasis, fillStatus: final.stats.fillStatus },
    correction,
    layout: layoutSummary(final.inspection),
    retention: (() => { const l = retentionLedger({ plan, first: first.content, final: final.content, renderedText: final.m.rendered?.measurement.text ?? null }); return { counts: l.counts, strongDropped: l.strongDropped, entries: l.entries.slice(0, 60), capacityLines: plan.capacityLines, contextual: !!input.atsContext }; })(),
    usage: toIntelUsage(usages, input.choice, input.mode, t0), model: input.choice, promptVersion: PROMPT_VERSIONS.generate,
    interpretation: { roleFamily: interp.roleFamily, seniority: interp.seniority, hash: interp.hash },
    evidence: { included: pack.selected.experiences.length, omitted: pack.omitted.length },
    evidencePreservation: compareResumeEvidence(input.base, final.content, { targetedEdit: true }),
  };
}

export interface RetentionSummary { counts: RetentionLedger["counts"]; strongDropped: string[]; entries: LedgerEntry[]; capacityLines: number; contextual: boolean }
export interface LayoutSummary {
  basis: "measured" | "estimated"; freeLines: number; remainingPx: number; usablePx: number;
  sections: { heading: string; share: number }[]; shortLastLines: number; longBullets: number; wrappedEntryRows: number;
  orphanedHeadings: string[]; clippedItems: number | null; overlappingItems: number | null; status: LayoutInspection["status"];
}
export const layoutSummary = (i: LayoutInspection): LayoutSummary => ({
  basis: i.basis, freeLines: i.freeLines, remainingPx: i.remainingPx, usablePx: i.usablePx, sections: i.sections.map((s) => ({ heading: s.heading, share: s.share })),
  shortLastLines: i.shortLastLines.length, longBullets: i.bullets.filter((b) => b.lines >= 3).length, wrappedEntryRows: i.wrappedEntryRows,
  orphanedHeadings: i.orphanedHeadings, clippedItems: i.clippedItems, overlappingItems: i.overlappingItems, status: i.status,
});

/** The draft in the generation output format (E#/A# aliases), so a revision pass returns the same structure. */
export function draftForRevision(out: GenerateOutput): string {
  return JSON.stringify({ summary: out.summary, order: out.order, skills: out.skills, entries: out.entries.map((e) => ({ entry: e.entry, bullets: e.bullets.map((b) => ({ text: b.text, sources: b.sources })) })) });
}

/**
 * The first draft plus the candidate's bullets that cite accomplishments the first draft did not use
 * (appended to the same entry, or as a new entry after the existing ones). Null when there are none.
 */
export function mergeAdditions(first: GenerateOutput, cand: GenerateOutput, firstCited: Set<string>, aliases: Aliases): GenerateOutput | null {
  const isNew = (sources: string[]) => sources.length > 0 && sources.every((a) => { const id = aliases.toId.get(a.trim().toUpperCase()); return !!id && !firstCited.has(id); });
  const entries = first.entries.map((e) => ({ ...e, bullets: [...e.bullets] }));
  const order = [...first.order];
  let added = 0;
  for (const ce of cand.entries) {
    const fresh = ce.bullets.filter((b) => isNew(b.sources));
    if (!fresh.length) continue;
    const target = entries.find((e) => e.entry === ce.entry);
    if (target) target.bullets.push(...fresh);
    else { entries.push({ ...ce, bullets: fresh }); if (order.length && !order.includes(ce.entry)) order.push(ce.entry); }
    added += fresh.length;
  }
  return added ? { ...first, entries, order } : null;
}

/** Removes every added bullet (citing accomplishments the first draft did not) that matches; null when nothing matched. */
export function dropAdditions(out: GenerateOutput, firstCited: Set<string>, aliases: Aliases, match: (text: string) => boolean): GenerateOutput | null {
  const isNew = (sources: string[]) => sources.some((a) => { const id = aliases.toId.get(a.trim().toUpperCase()); return !!id && a.trim().toUpperCase().startsWith("A") && !firstCited.has(id); });
  let removed = 0;
  const entries = out.entries.map((e) => ({ ...e, bullets: e.bullets.filter((b) => { const drop = isNew(b.sources) && match(b.text); if (drop) removed++; return !drop; }) })).filter((e) => e.bullets.length);
  return removed ? { ...out, entries } : null;
}

/** Removes the last bullet whose sources were not in the first draft (an addition); null when none is left. */
function dropLastAddition(out: GenerateOutput, firstCited: Set<string>, aliases: Aliases): GenerateOutput | null {
  const isNew = (sources: string[]) => sources.some((a) => { const id = aliases.toId.get(a.trim().toUpperCase()); return !!id && a.trim().toUpperCase().startsWith("A") && !firstCited.has(id); });
  for (let i = out.entries.length - 1; i >= 0; i--) {
    const bullets = out.entries[i].bullets;
    for (let j = bullets.length - 1; j >= 0; j--) {
      if (!isNew(bullets[j].sources)) continue;
      const entries = out.entries.map((e, k) => (k === i ? { ...e, bullets: e.bullets.filter((_, n) => n !== j) } : e)).filter((e) => e.bullets.length);
      return { ...out, entries };
    }
  }
  return null;
}

// ---------------------------------------------------------------------------
// Résumé review (ATS + Hiring Manager Review + unified recommendations)
// ---------------------------------------------------------------------------

export interface ResumeIntelResult {
  versions: { document: string; documentHash: string; job: string; evidence: string; prompt: string; template: string; pageTarget: number };
  ats: AtsCompatibilityReport;
  hiring: HiringReview;
  layout: LayoutMetrics;
  /** Fact guard on the reviewed version against the records at review time (absent on pre-M12 results). */
  factual?: { blocking: number; warnings: number };
  recommendations: Recommendation[];
  /** M13E: predicted impact of each directly applicable recommendation on its own (structured content; no model call). */
  impacts?: Record<string, ImpactSummary>;
  dropped: string[];
  interpretation: Pick<JobInterpretation, "roleFamily" | "seniority" | "hash">;
  usage: IntelUsage;
  model: ModelChoice;
  createdAt: string;
}

export async function runResumeReview(input: {
  resume: { id: string; version: number; content: ResumeContent }; evidence: Evidence; job: JobContext; mode: QualityMode; choice: ModelChoice; makeProvider: MakeProvider;
  template: Layout; signal?: AbortSignal; pseudonyms?: readonly (readonly [string, string])[]; renderer?: (() => Promise<PdfRenderer>) | null; record?: (u: Usage) => Promise<void>;
  /** M13A: the validated contextual interpretation; null → deterministic ats-compat-v1 (reported). */
  atsContext?: AtsContext | null;
}): Promise<{ ok: true; result: ResumeIntelResult } | { ok: false; error: string; cancelled?: boolean }> {
  const t0 = Date.now();
  const content = input.resume.content;
  const documentHash = contentHash(content);
  const interp = interpretJob(input.job);
  const measured = await measurePages(content, input.template, input.renderer ?? null, input.job.company);
  const atsInput = { content, documentHash, job: input.job, evidence: input.evidence, file: measured.rendered?.measurement ?? null };
  const ats = input.atsContext ? contextualAts(atsInput, input.atsContext) : atsCompatibility(atsInput);
  const layout = layoutMetrics(content, input.template, measured.basis === "measured" ? measured.pages : null, measured.layout, undefined, measured.rendered?.dom ?? null);
  const pack = evidencePack(input.evidence, interp, jobText(input.job), { current: content, pageLimit: content.pageLimit });
  const { text, locators } = resumeForReview(content);
  const checks = ats.findings.slice(0, 14).map((f) => `- (${f.id}) [${f.severity}] ${f.title}: ${f.detail.slice(0, 220)}`);
  checks.push(`- ATS compatibility ${ats.score ?? "n/a"} (${ats.basis}); mandatory ${ats.categories.mandatory.score ?? "n/a"}, skills ${ats.categories.skills.score ?? "n/a"}, parsing ${ats.categories.parsing.score ?? "n/a"}.`);
  if (ats.genuineGaps.length) checks.push(`- Genuine gaps (no supporting evidence; never add): ${ats.genuineGaps.map((g) => g.text.slice(0, 80)).join(" | ")}`);
  // M13E cooperation: terms the ATS credits now; a rewrite that removes them costs keyword recognition.
  if (ats.keywords.matched.length) checks.push(`- Posting terms the résumé currently shows (keep them where they stay accurate): ${ats.keywords.matched.slice(0, 20).join(", ")}`);
  const provider = input.makeProvider(input.choice);
  const r = await provider.generate({ system: REVIEW_SYSTEM, prompt: reviewPrompt({ resumeText: text, pageTarget: content.pageLimit, job: input.job, interp, evidenceText: pack.text, checks, layout: layoutLines(layout) }), schema: reviewOutputSchema, signal: input.signal, pseudonyms: input.choice.provider === "auto" ? input.pseudonyms : undefined });
  await input.record?.(r.usage).catch(() => undefined);
  if (!r.ok) return { ok: false, error: `${input.choice.label} could not review this version: ${r.error}`, cancelled: r.cancelled };
  const hiring = toHiringReview(r.value, pack.aliases, input.evidence, measured.basis === "measured");
  const unified = unifyRecommendations({ review: r.value, ats, layout, content, evidence: input.evidence, aliases: pack.aliases, locators, document: { id: input.resume.id, version: input.resume.version }, jobHash: input.job.hash });
  return {
    ok: true,
    result: {
      versions: { document: input.resume.id, documentHash, job: input.job.hash, evidence: input.evidence.hash, prompt: PROMPT_VERSIONS.hiringReview, template: layoutKey(input.template), pageTarget: content.pageLimit },
      ats, hiring, layout, recommendations: unified.recommendations, dropped: unified.dropped,
      impacts: (() => {
        const out: Record<string, ImpactSummary> = {};
        for (const rec of unified.recommendations.filter((x) => x.autoApplicable).slice(0, 16)) {
          const applied = applyRecommendations(content, unified.recommendations, [rec.id], { strict: true });
          if (applied.ok) out[rec.id] = summarizeImpact(assessCandidate({ before: content, after: applied.content, evidence: input.evidence, job: input.job, context: input.atsContext ?? null, layout: input.template, recommendations: [rec] }));
        }
        return out;
      })(),
      factual: (() => { const g = guardResume(content, input.evidence); return { blocking: g.filter((i) => i.severity === "blocking").length, warnings: g.filter((i) => i.severity === "warning").length }; })(),
      interpretation: { roleFamily: interp.roleFamily, seniority: interp.seniority, hash: interp.hash },
      usage: toIntelUsage([r.usage], input.choice, input.mode, t0), model: input.choice, createdAt: new Date().toISOString(),
    },
  };
}

// ---------------------------------------------------------------------------
// Cover letters
// ---------------------------------------------------------------------------

export async function runLetterGeneration(input: {
  evidence: Evidence; job: JobContext; resume: ResumeContent | null; options: { tone: LetterContent["tone"]; length: LetterContent["length"]; instructions: string };
  mode: QualityMode; choice: ModelChoice; makeProvider: MakeProvider; signal?: AbortSignal; pseudonyms?: readonly (readonly [string, string])[]; record?: (u: Usage) => Promise<void>;
  /** CL2: "v2" = full eligible evidence, Voice Profile and employer notes (letter-generate-v2). Default v1 (CL-A, unchanged). */
  writer?: LetterVersion; voice?: string; employerNotes?: string; employerIntelligence?: string; companyDisplay?: string | null; now?: Date;
  /** CL-V2 (v4): selected Personal Intelligence block, writing-style block, employer sources and recent openings. */
  v4?: { personal: string; style: string; employerSources: string; recentOpenings: readonly RecentOpening[]; fit?: string };
}) {
  const t0 = Date.now();
  const writer = input.writer ?? "v1";
  const interp = interpretJob(input.job);
  const tone = { formal: "formal and precise", conversational: "warm, plain and conversational (still professional)", concise: "brief and direct" }[input.options.tone];
  const resumeTextForLetter = input.resume ? resumeText({ ...input.resume, header: { ...input.resume.header, email: "", phone: "", links: [] } }) : null;
  let pack: ReturnType<typeof evidencePack>, system: string, prompt: string;
  if (writer === "v4") {
    // The whole eligible record, written compactly: relevance is the writer's judgement, never a code-side cut.
    const record = letterEvidence(input.evidence);
    const shown = new Set((input.resume?.entries ?? []).flatMap((e) => e.bullets.flatMap((x) => x.sourceIds)));
    const onResume = [...record.aliases.toAlias].filter(([id]) => shown.has(id)).map(([, alias]) => alias);
    system = withSkill(LETTER_GENERATE_SYSTEM_V4, "cover-letter-writer-v4", await loadSkill("cover-letter-writer-v4"));
    const wordsTarget = LETTER_WORD_TARGETS[input.options.length];
    prompt = letterGeneratePromptV4({ evidenceText: record.text, onResume, job: letterJob(input.job), companyDisplay: input.companyDisplay ?? null, resumeText: resumeTextForLetter, personal: input.v4?.personal ?? "", style: input.v4?.style ?? "", employerSources: input.v4?.employerSources ?? "", employerIntelligence: input.employerIntelligence, recentOpenings: input.v4?.recentOpenings ?? [], fit: input.v4?.fit ?? "", tone, words: wordsTarget, instructions: input.options.instructions });
    const r4 = await input.makeProvider(input.choice).generate({ system, prompt, schema: letterGenerateOutputSchemaV4, signal: input.signal, pseudonyms: input.choice.provider === "auto" ? input.pseudonyms : undefined });
    await input.record?.(r4.usage).catch(() => undefined);
    if (!r4.ok) return { ok: false as const, error: `${input.choice.label} could not write the letter: ${r4.error}`, cancelled: r4.cancelled };
    const value = r4.value as LetterGenerateOutputV4;
    const plan: LetterPlan = { ...value.plan, openingEvidenceIds: (value.plan.openingEvidence ?? []).flatMap((a) => record.aliases.toId.get(a.trim().toUpperCase()) ?? []) };
    return { ok: true as const, value: { ...value, plan }, aliases: record.aliases, usage: toIntelUsage([r4.usage], input.choice, input.mode, t0), promptVersion: LETTER_VERSIONS[writer].writer };
  }
  if (writer === "v3" || writer === "v2") {
    // Every eligible item, unlabelled: the writer judges relevance from the whole record (no code-side pre-selection).
    pack = evidencePack(input.evidence, interp, jobText(input.job), { current: input.resume, pageLimit: 1, maxProjects: 1_000, maxAccomplishments: 10_000, relevanceLabels: false, now: input.now });
    const sysBase = writer === "v3" ? LETTER_GENERATE_SYSTEM_V3 : LETTER_GENERATE_SYSTEM_V2;
    const skillName = writer === "v3" ? "cover-letter-writer-v3" : "cover-letter-writer-v2";
    system = withSkill(sysBase, skillName, await loadSkill(skillName));
    const wordsTarget: [number, number] = writer === "v3" && input.options.length === "standard" ? [200, 300] : LETTER_WORD_TARGETS[input.options.length];
    prompt = letterGeneratePromptV2({ evidenceText: pack.text, job: input.job, companyDisplay: input.companyDisplay ?? null, resumeText: resumeTextForLetter, voice: input.voice ?? "", employerNotes: input.employerNotes ?? "", employerIntelligence: input.employerIntelligence, tone, words: wordsTarget, instructions: input.options.instructions });
  } else {
    pack = evidencePack(input.evidence, interp, jobText(input.job), { current: input.resume, pageLimit: 1 });
    system = withSkill(LETTER_GENERATE_SYSTEM, "cover-letter-writer", await loadSkill("cover-letter-writer"));
    prompt = letterGeneratePrompt({ evidenceText: pack.text, job: input.job, interp, resumeText: resumeTextForLetter, tone, words: LETTER_WORD_TARGETS[input.options.length], instructions: input.options.instructions });
  }
  const r = await input.makeProvider(input.choice).generate({ system, prompt, schema: letterGenerateOutputSchema, signal: input.signal, pseudonyms: input.choice.provider === "auto" ? input.pseudonyms : undefined });
  await input.record?.(r.usage).catch(() => undefined);
  if (!r.ok) return { ok: false as const, error: `${input.choice.label} could not write the letter: ${r.error}`, cancelled: r.cancelled };
  return { ok: true as const, value: r.value as typeof r.value & { plan?: LetterPlan }, aliases: pack.aliases, usage: toIntelUsage([r.usage], input.choice, input.mode, t0), promptVersion: LETTER_VERSIONS[writer].writer };
}

export interface LetterIntelResult {
  versions: { document: string; documentHash: string; resume: string | null; /** CL4: résumé content identity (absent on older reviews). */ resumeHash?: string | null; job: string; evidence: string; prompt: string };
  checks: LetterCheck[];
  review: LetterReview;
  recommendations: LetterRecommendation[];
  dropped: string[];
  pages: { count: number; basis: "measured" | "estimated" };
  words: number;
  factual?: { blocking: number; warnings: number; semantic?: number };
  /** letter-review-v4: the five qualitative tests and the deterministic v4 findings. */
  tests?: LetterTests;
  v4Findings?: V4Finding[];
  /** letter-review-v2: the reviewer's verdict on each "needs review" guard item (issueId = the guard issue). */
  factualReview?: { check: string; verdict: "accurate" | "inaccurate" | "unclear"; note: string; issueId: string | null }[];
  usage: IntelUsage;
  model: ModelChoice;
  createdAt: string;
}

export async function runLetterReview(input: {
  letter: { id: string; version: number; content: LetterContent }; resume: { id: string; content: ResumeContent } | null; evidence: Evidence; job: JobContext;
  mode: QualityMode; choice: ModelChoice; makeProvider: MakeProvider; template: Layout; signal?: AbortSignal; pseudonyms?: readonly (readonly [string, string])[]; renderer?: (() => Promise<PdfRenderer>) | null; record?: (u: Usage) => Promise<void>;
  /** CL3: "v2" = letter-review-v2 (anchors, recommendation classes, factual review of "needs review" wording). Default v1. */
  review?: LetterVersion; voice?: string; employerIntelligence?: string; guard?: LetterGuardOptions; others?: readonly OtherLetter[]; now?: Date;
  v4?: { personal: string; style: string; employerSources: string; sources: readonly EmployerSource[]; allowedRefs: readonly string[]; plan: LetterPlan | null; recentOpenings: readonly RecentOpening[] };
}): Promise<{ ok: true; result: LetterIntelResult } | { ok: false; error: string; cancelled?: boolean }> {
  const t0 = Date.now();
  const version = input.review ?? "v1";
  const interp = interpretJob(input.job);
  const target = LETTER_WORD_TARGETS[input.letter.content.length];
  const jobT = { title: input.job.title, company: input.job.company, text: input.job.description };
  const guard = guardLetter(input.letter.content, input.evidence, jobT, input.guard);
  const checks = letterChecks(input.letter.content, input.resume?.content ?? null, input.evidence, jobT, target, { guard: input.guard, others: input.others, issues: guard });
  let pages = { count: 1, basis: "estimated" as "measured" | "estimated" };
  if (input.renderer) {
    let rr: PdfRenderer | null = null;
    try { rr = await input.renderer(); const m = await renderAndMeasure(input.letter.content, input.template, rr, input.job.company); pages = { count: m.pages, basis: "measured" }; } catch { /* estimate */ } finally { await rr?.close().catch(() => undefined); }
  }
  const words = wordCount(input.letter.content.paragraphs.map((p) => p.text).join(" "));
  const resumeTextForReview = input.resume ? resumeText({ ...input.resume.content, header: { ...input.resume.content.header, email: "", phone: "", links: [] } }) : null;
  // Cross-letter repetition is shown to the owner but not sent to the reviewer: the review of this letter must not change
  // (or miss the cache) because another letter changed.
  const checkLines = [...checks.filter((c) => c.status !== "pass" && c.id !== "repetition").map((c) => `- [${c.status}] ${c.label}: ${c.detail}`), `- Rendered pages: ${pages.count} (${pages.basis})`];
  const reviewItems = guard.filter((g) => g.review === "semantic").map((g, i) => ({ id: `R${i + 1}`, issueId: g.id, text: `${g.location}: "${g.text.slice(0, 220)}" — ${g.message}` }));
  let pack: ReturnType<typeof evidencePack> | null = null, aliases: Aliases | null = null, system: string, prompt: string;
  const v4Findings = version === "v4" ? letterV4Checks(input.letter.content, { jobDescription: input.job.description, sources: input.v4?.sources ?? [], plan: input.v4?.plan ?? null, allowedRefs: input.v4?.allowedRefs, recentOpenings: input.v4?.recentOpenings }) : [];
  if (version === "v4") {
    // What the letter cites plus the strongest unused items (chosen by code from the whole record). The fact guard above used the whole record.
    const pick = reviewSelection(input.evidence, new Set(input.letter.content.paragraphs.flatMap((p) => p.sourceIds)), input.letter.content.paragraphs.map((p) => p.text).join("\n"), interp, jobText(input.job));
    const record = letterEvidence(input.evidence, { only: new Set([...pick.cited, ...pick.alternatives]), entries: pick.entries, brief: pick.alternatives, skillsIn: `${input.letter.content.paragraphs.map((p) => p.text).join("\n")}\n${jobText(input.job)}`, mark: (id) => (pick.cited.has(id) ? " (cited)" : "") });
    aliases = record.aliases;
    system = LETTER_REVIEW_SYSTEM_V4;
    const R = letterRubric("v4");
    const rubric = LETTER_CATEGORIES.map((c) => `${c} (${R.labels[c]}, weight ${R.weights[c]}):\n${R.anchors[c].map((a, i) => `  ${i + 1}. ${a}`).join("\n")}`).join("\n");
    const lines = [...checkLines, ...v4Findings.map((f) => `- [${f.severity}] ${f.message}`)];
    prompt = letterReviewPromptV4({ letterText: letterForReview(input.letter.content), resumeText: resumeTextForReview, job: letterJob(input.job), personal: input.v4?.personal ?? "", style: input.v4?.style ?? "", employerSources: input.v4?.employerSources ?? "", employerIntelligence: input.employerIntelligence, evidenceText: record.text, checks: lines, reviewItems, words, target, rubric, plan: input.v4?.plan ?? null });
  } else if (version === "v3" || version === "v2") {
    pack = evidencePack(input.evidence, interp, jobText(input.job), { current: input.resume?.content ?? null, pageLimit: 1, maxProjects: 1_000, maxAccomplishments: 10_000, relevanceLabels: false, now: input.now });
    if (version === "v3") {
      system = LETTER_REVIEW_SYSTEM_V3;
      const hasOwnerSamples = /\[Approved owner sample/i.test(input.voice ?? "");
      prompt = letterReviewPromptV3({ letterText: letterForReview(input.letter.content), resumeText: resumeTextForReview, job: input.job, voice: input.voice ?? "", hasOwnerSamples, employerIntelligence: input.employerIntelligence, evidenceText: pack.text, checks: checkLines, reviewItems, words, target });
    } else {
      system = LETTER_REVIEW_SYSTEM_V2;
      prompt = letterReviewPromptV2({ letterText: letterForReview(input.letter.content), resumeText: resumeTextForReview, job: input.job, voice: input.voice ?? "", evidenceText: pack.text, checks: checkLines, reviewItems, words, target });
    }
  } else {
    pack = evidencePack(input.evidence, interp, jobText(input.job), { current: input.resume?.content ?? null, pageLimit: 1 });
    system = LETTER_REVIEW_SYSTEM;
    prompt = letterReviewPrompt({ letterText: letterForReview(input.letter.content), resumeText: resumeTextForReview, job: input.job, interp, evidenceText: pack.text, checks: checkLines, words, target });
  }
  const r = await input.makeProvider(input.choice).generate({ system, prompt, schema: version === "v1" ? letterReviewOutputSchema : version === "v4" ? letterReviewOutputSchemaV4 : letterReviewOutputSchemaV2, signal: input.signal, pseudonyms: input.choice.provider === "auto" ? input.pseudonyms : undefined });
  await input.record?.(r.usage).catch(() => undefined);
  if (!r.ok) return { ok: false, error: `${input.choice.label} could not review the letter: ${r.error}`, cancelled: r.cancelled };
  const out = r.value as LetterReviewOutput;
  const mapped = toLetterReview(out, input.letter.content, input.evidence, (aliases ?? pack!.aliases), { id: input.letter.id, version: input.letter.version, jobHash: input.job.hash }, { rubric: version });
  const factualReview = (out.factualReview ?? []).map((f) => ({ ...f, issueId: reviewItems.find((x) => x.id === f.check.trim().toUpperCase())?.issueId ?? null })).filter((f) => f.issueId);
  return {
    ok: true,
    result: {
      versions: { document: input.letter.id, documentHash: contentHash(input.letter.content), resume: input.resume?.id ?? null, resumeHash: input.resume ? contentHash(input.resume.content) : null, job: input.job.hash, evidence: input.evidence.hash, prompt: LETTER_VERSIONS[version].review },
      checks, review: mapped.review, recommendations: mapped.recommendations, dropped: mapped.dropped, pages, words,
      factual: { blocking: guard.filter((i) => i.severity === "blocking").length, warnings: guard.filter((i) => i.severity === "warning").length, semantic: reviewItems.length },
      ...(version === "v2" || version === "v4" ? { factualReview } : {}),
      ...(version === "v4" ? { tests: (r.value as unknown as { tests: LetterTests }).tests, v4Findings } : {}),
      usage: toIntelUsage([r.usage], input.choice, input.mode, t0), model: input.choice, createdAt: new Date().toISOString(),
    },
  };
}

// ---------------------------------------------------------------------------
// M17 review engine v3 (S4–S8): ats-context-v2 + hiring-review-v3 + overall-v2, separate or combined critique
// ---------------------------------------------------------------------------

export interface ResumeIntelResultV3 extends ResumeIntelResult {
  engine: "v3";
  critique: CritiqueMode;
  qualification: QualificationMatch;
  fileCompatibility: FileCompatibility;
  blocking: BlockingCondition[];
  /** Non-blocking qualification risks (missing mandatory qualifications, unresolved eligibility). */
  risks: QualificationRisk[];
  gaps: SkillGap[];
  /** Combined path: the ATS context this call produced (null when a cached one was used, or on the separate path). */
  atsContextProduced: string | null;
  /**
   * Deterministic ATS (ats-compat-v1) of the measured file: parsing, structure and posting terminology. This is the
   * score the 75/80 ATS thresholds apply to; the qualification match above is a separate measure. Absent on older reviews.
   */
  deterministicAts?: DeterministicAts;
}

/**
 * Deterministic findings handed to the reviewer (both paths): file parsing, integrity and structure findings, a parsing
 * failure, and the fact guard. Never ATS requirement statuses, scores, keyword lists or readiness (Stage 1 corrections:
 * the hiring-manager review judges role fit independently; findings are unified afterwards).
 */
export function critiqueChecks(ats: AtsCompatibilityReport, factBlocking: number): string[] {
  // Document-level findings only (never a requirement-specific one), so the request is the same with or without an ATS context.
  const out = ats.findings.filter((f) => !f.requirementId && (f.area === "parsing" || f.area === "integrity" || f.area === "structure" || f.area === "experienceEducation")).slice(0, 14).map((f) => `- (${f.id}) [${f.severity}] ${f.title}: ${f.detail.slice(0, 220)}`);
  if (ats.checks.some((c) => c.group === "parsing" && c.status === "fail")) out.push("- A text-extraction check FAILED on the rendered file.");
  out.push(`- Fact guard: ${factBlocking} blocking finding(s) on this page.`);
  return out;
}

export async function runResumeReviewV3(input: {
  resume: { id: string; version: number; content: ResumeContent }; evidence: Evidence; job: JobContext; mode: QualityMode; choice: ModelChoice; makeProvider: MakeProvider;
  template: Layout; signal?: AbortSignal; pseudonyms?: readonly (readonly [string, string])[]; renderer?: (() => Promise<PdfRenderer>) | null; record?: (u: Usage) => Promise<void>;
  /** Validated ats-context-v2 (separate path: ensured before; combined path: cached one, or null to request the ATS block). */
  atsContext: AtsContext | null;
  critique: CritiqueMode;
  userId: string;
  /** Combined path: persist the ATS context the call produced before anything else uses it. */
  saveContext?: (c: AtsContext) => Promise<void>;
  /** Combined path: the ATS model choice the context is keyed by (default: the critic choice). */
  atsChoice?: ModelChoice;
}): Promise<{ ok: true; result: ResumeIntelResultV3 } | { ok: false; error: string; cancelled?: boolean }> {
  const t0 = Date.now();
  const content = input.resume.content;
  const documentHash = contentHash(content);
  const interp = interpretJob(input.job);
  const measured = await measurePages(content, input.template, input.renderer ?? null, input.job.company);
  const atsInput = { content, documentHash, job: input.job, evidence: input.evidence, file: measured.rendered?.measurement ?? null };
  const layout = layoutMetrics(content, input.template, measured.basis === "measured" ? measured.pages : null, measured.layout, undefined, measured.rendered?.dom ?? null);
  const guard = guardResume(content, input.evidence);
  const factBlocking = guard.filter((i) => i.severity === "blocking").length;
  const { text, locators } = resumeForReview(content);
  const combined = input.critique === "combined";
  const withAts = combined && !input.atsContext;
  // One evidence pack (one alias space) for the review and, on the combined path, the ATS block.
  const pack = combined ? evidencePack(input.evidence, interp, postingText(input.job), { maxProjects: 40, current: content, pageLimit: content.pageLimit }) : evidencePack(input.evidence, interp, jobText(input.job), { current: content, pageLimit: content.pageLimit });
  let ats = atsReportV3(atsInput, input.atsContext);
  // Built from the deterministic report (no interpretation): identical whether or not an ATS context exists (HM independence).
  const compat = atsCompatibility(atsInput);
  const checks = critiqueChecks(compat, factBlocking);
  const provider = input.makeProvider(input.choice);
  const promptInput = { resumeText: text, pageTarget: content.pageLimit, job: input.job, interp, evidenceText: pack.text, checks, layout: layoutLines(layout) };
  const usages: Usage[] = [];
  let review: ReviewOutputV3;
  let produced: string | null = null;
  if (combined) {
    const schema = critiqueSchema(withAts, atsContextSchemaV2);
    const r = await provider.generate({ system: critiqueSystem(ATS_CONTEXT_SYSTEM_V2, withAts), prompt: critiquePrompt({ ...promptInput, withAts }), schema, normalize: withAts ? (j) => { const o = j as { ats?: unknown }; if (o && typeof o === "object" && o.ats) o.ats = normalizeAtsContextOutput(o.ats); return o; } : undefined, signal: input.signal, pseudonyms: input.choice.provider === "auto" ? input.pseudonyms : undefined });
    usages.push(r.usage);
    await input.record?.(r.usage).catch(() => undefined);
    if (!r.ok) return { ok: false, error: `${input.choice.label} could not critique this version: ${r.error}`, cancelled: r.cancelled };
    const value = r.value as ReviewOutputV3 & { ats?: AtsContextOutputV2 };
    if (withAts && value.ats) {
      const ctx = buildContext(value.ats, { userId: input.userId, job: input.job, evidence: input.evidence, choice: input.atsChoice ?? input.choice, toId: pack.aliases.toId, ats: "v2" });
      await input.saveContext?.(ctx);
      produced = ctx.key;
      ats = atsReportV3(atsInput, ctx);
    }
    const { ats: _drop, ...rest } = value; void _drop;
    review = rest as ReviewOutputV3;
  } else {
    const r = await provider.generate({ system: REVIEW_SYSTEM_V3, prompt: reviewPromptV3(promptInput), schema: reviewOutputSchemaV3, signal: input.signal, pseudonyms: input.choice.provider === "auto" ? input.pseudonyms : undefined });
    usages.push(r.usage);
    await input.record?.(r.usage).catch(() => undefined);
    if (!r.ok) return { ok: false, error: `${input.choice.label} could not review this version: ${r.error}`, cancelled: r.cancelled };
    review = r.value;
  }
  const hiring = toHiringReviewV3(review, pack.aliases, input.evidence, measured.basis === "measured");
  const unified = unifyRecommendations({ review, ats, layout, content, evidence: input.evidence, aliases: pack.aliases, locators, document: { id: input.resume.id, version: input.resume.version }, jobHash: input.job.hash });
  // Only confirmed-unmet eligibility, fact-guard blocks and parsing failures block; missing qualifications are risks.
  const v2reqs = ats.qualification.status === "assessed" ? ((ats as Partial<ContextualReportV2>).contextual?.requirements ?? []) as ContextualQualificationV2[] : [];
  const blocking = blockingConditions({ factBlocking, eligibility: v2reqs.filter((q) => q.category === "eligibility"), parsingFailure: ats.fileCompatibility.parsingFailure });
  const risks = qualificationRisks(v2reqs);
  hiring.verdict = forceVerdict({ ...hiring.verdict!, blockingRecommendationIds: unified.blockingIds ?? [] }, blocking);
  return {
    ok: true,
    result: {
      versions: { document: input.resume.id, documentHash, job: input.job.hash, evidence: input.evidence.hash, prompt: PROMPT_VERSIONS_V3.hiringReview, template: layoutKey(input.template), pageTarget: content.pageLimit },
      ats, hiring, layout, recommendations: unified.recommendations, dropped: unified.dropped,
      impacts: (() => {
        const out: Record<string, ImpactSummary> = {};
        for (const rec of unified.recommendations.filter((x) => x.autoApplicable).slice(0, 16)) {
          const applied = applyRecommendations(content, unified.recommendations, [rec.id], { strict: true });
          if (applied.ok) out[rec.id] = summarizeImpact(assessCandidate({ before: content, after: applied.content, evidence: input.evidence, job: input.job, context: input.atsContext ?? null, layout: input.template, recommendations: [rec] }));
        }
        return out;
      })(),
      factual: { blocking: factBlocking, warnings: guard.filter((i) => i.severity === "warning").length },
      interpretation: { roleFamily: interp.roleFamily, seniority: interp.seniority, hash: interp.hash },
      usage: toIntelUsage(usages, input.choice, input.mode, t0), model: input.choice, createdAt: new Date().toISOString(),
      engine: "v3", critique: input.critique, qualification: ats.qualification, fileCompatibility: ats.fileCompatibility, blocking, risks, gaps: unified.gaps ?? [], atsContextProduced: produced,
      deterministicAts: deterministicAtsOf(compat),
    },
  };
}
