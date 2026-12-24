/**
 * Worker tasks for Resume Intelligence 2.0. They reuse the existing
 * workflow_runs task values (a DB CHECK constraint) with a payload tag:
 *   tailor_resume   + payload.engine "intel"            → professional generation (proposal for review)
 *   cover_letter    + payload.engine "intel"            → letter generation (new version)
 *   alignment       + payload.kind "intel_review"        → ATS + Hiring Manager Review + unified recommendations
 *   alignment       + payload.kind "intel_letter_review" → cover letter critique + recommendations
 * Results are cached in document_checks under a key of every material input (cache.ts).
 */
import { findAtsContext, newestInterpretation, runAtsContext, saveAtsContext, type AtsContext, type AtsContextVersion } from "./ats-context";
import { approvedFormat, formatKey, formatSchema, templateCacheTag, versionFormat, type FormatPreferences, type FormatSettings } from "../studio/format";
import { currentBuildId, INTEL_LETTER_CONTRACT, INTEL_REVIEW_CONTRACT, INTEL_REVIEW_CONTRACT_V3, STUDIO_TASK_PROTOCOL } from "../studio/protocol";
import type { PrismaClient } from "../generated/prisma/client";
import { contentHash } from "../studio/content";
import type { ResumeContent } from "../studio/content";
import { letterFit, letterFitBlock } from "../studio/letter-fit";
import { qualificationCoverage, recordDocument } from "./coverage";
import { applyResumePresentationRules, applyTargetedPresentationRules } from "../studio/presentation";
import type { Evidence } from "../studio/master";
import type { PdfRenderer } from "../studio/pdf";
import { toParagraphs, type JobContext, type LetterOptions, type TailorScope } from "../studio/proposals";
import type { StudioProvider, Usage } from "../studio/providers";
import { DEFAULT_TEMPLATE, isTemplate, type TemplateId } from "../studio/render";
import { buildLetterV4Context, recentOpenings } from "../studio/letter-v4-context";
import { createLetterVersion, createResumeVersion, letterScaffold, ownedLetter, ownedResume, planFollowUpReview, saveLetterPreferences, scheduleFollowUpReview, setPreparation } from "../studio/service";
import { cacheKey, providerTag } from "./cache";
import { letterSettings } from "../studio/letter-settings";
import { filterQuestions } from "../studio/voice-profile";
import type { OtherLetter } from "./letter-style";
import { letterContentSchema, resumeContentSchema } from "../studio/content";
import { critiqueModeFromEnv, letterReviewFromEnv, letterWriterFromEnv, reviewEngineFromEnv, generatorFromEnv, INTEL_SCHEMA_VERSION, intelConfigFromEnv, isDirectGenerator, isQualityMode, isReasoningEffort, modelFor, TASK_CEILINGS, type ModelChoice, type ModelOverride, type QualityMode } from "./config";
import { directSwitches, runFreshGeneration, type FreshGenerationResult, type GenerationInputsMeta } from "./fresh-generation";
import { compareResumeEvidence } from "./evidence-ledger";
import { filterOscillatingRecommendations, recordDecision, type AcceptedDecision } from "./decision-ledger";
import { eligibilityFromEnv } from "./eligibility";
import { dbRawStore, markRawConsumed, studioProvider, type CeilingLedger, type PersistLog } from "./raw-journal";
import { composerFromEnv, dbBankStore, runComposedFresh, type ComposedFresh } from "../composition/studio";
import { qualityGateFromEnv, QUALITY_STATUS_LABEL, runQualityGate, type QualityGateMode, type QualityThresholds } from "./resume-quality";
import { reportingProvider, type RunStage } from "../studio/run-progress";
import type { CritiqueMode } from "./config";
import { defaultMakeProvider, runGeneration, runLetterGeneration, runLetterReview, runResumeReview, runResumeReviewV3, type CorrectionReport, type LayoutSummary, type RetentionSummary, type MakeProvider, type ResumeIntelResult, type ResumeIntelResultV3 } from "./pipeline";

type Outcome = { ok: true; result: Record<string, unknown>; summary: string } | { ok: false; error: string; cancelled?: boolean };

export interface IntelTaskContext {
  db: PrismaClient; userId: string; applicationId: string; job: JobContext; evidence: Evidence; payload: Record<string, unknown>; signal: AbortSignal;
  pseudonyms: [string, string][]; record: (u: Usage) => Promise<void>;
  makeProvider?: MakeProvider; legacyProvider?: (name: "codex" | "auto") => StudioProvider; renderer?: () => Promise<PdfRenderer>;
  workerOwner?: string; workerProtocol?: number; workerBuild?: string;
  /** Told which step the task is on (shown while it runs). */
  progress?: (stage: RunStage) => void;
}

/** Stored on a professional generation run's result (shown in the proposal box). */
export interface GenerationIntelMeta {
  strategy: { roleFocus: string; lead: string[]; excluded: { entry: string; why: string }[]; spacePlan: string; risks: string[] };
  pages: { initial: number; final: number; target: number; basis: "measured" | "estimated"; condensed: boolean; unresolved: string | null; fill?: number; fillBasis?: "measured" | "estimated"; fillStatus?: string };
  correction?: CorrectionReport;
  /** M13C layout inspection of the proposed draft. */
  layout?: LayoutSummary;
  /** M13B evidence retention ledger. */
  retention?: RetentionSummary;
  atsNote?: string | null;
  model: ModelChoice;
  mode: QualityMode;
}

export const isIntelPayload = (task: string | null, payload: Record<string, unknown>) =>
  ((task === "tailor_resume" || task === "cover_letter") && (payload.engine === "intel" || payload.operation === "fresh_generate")) || (task === "alignment" && (payload.kind === "intel_review" || payload.kind === "intel_letter_review"));

export const modeOf = (payload: Record<string, unknown>): QualityMode => (isQualityMode(payload.mode) ? payload.mode : intelConfigFromEnv().defaultMode);
export const templateOf = (evidence: Evidence): TemplateId => (isTemplate(evidence.letterPreferences.template) ? evidence.letterPreferences.template : DEFAULT_TEMPLATE);
/** Format for an application (M13D hierarchy); approved versions use their snapshot. */
export const formatOf = (evidence: Evidence, applicationId: string, version: { approvedAt?: Date | null; approval?: unknown } | null = null): FormatSettings =>
  versionFormat(evidence.letterPreferences as FormatPreferences, applicationId, version);

/**
 * Format bound to a review task (M14A / LIVE-04):
 * - Approved versions ALWAYS use their immutable approval snapshot.
 * - Unapproved drafts use the committed format snapshot stamped at enqueue time when present,
 *   else fall back to the application's current persisted format.
 */
function taskFormat(
  evidence: Evidence,
  applicationId: string,
  version: { approvedAt?: Date | null; approval?: unknown } | null,
  payload: Record<string, unknown>,
): FormatSettings {
  const current = formatOf(evidence, applicationId, version);
  if (version?.approvedAt) return approvedFormat(version.approval, current);
  const snap = formatSchema.safeParse(payload.format);
  return snap.success ? snap.data : current;
}

/**
 * M13A: the validated contextual ATS interpretation for this job and evidence. Cached (no call)
 * when present; when only the evidence changed, the stored requirements are reused and the model
 * is asked for relationships only. Failure is not fatal: callers fall back to ats-compat-v1 and say so.
 */
/** The v4 letter's role-fit block from the cached job analysis (0 model calls; "" when no analysis is cached). */
export async function letterFitFor(ctx: IntelTaskContext, mode: QualityMode, makeProvider: MakeProvider, resume: ResumeContent | null): Promise<string> {
  // The current résumé review stores a v2 analysis; older jobs may only have v1.
  if (process.env.PROREZ_INTEL_CONTEXTUAL_ATS === "0") return "";
  const model = modelFor(mode, intelConfigFromEnv(), "atsContext");
  const find = (ats: AtsContextVersion) => findAtsContext(ctx.db, { userId: ctx.userId, jobHash: ctx.job.hash, evidenceHash: ctx.evidence.hash, model, ats });
  const v2 = await find("v2"), v1 = v2.exact ? null : await find("v1");
  const exact = v2.exact ?? v1?.exact ?? null;
  // The record changed since the analysis: its requirements still hold. Links to items that are gone are dropped and the
  // rest is scored again, in code, against today's record. Never a new model call.
  const older = exact ? null : v2.interpretation ?? v1?.interpretation ?? await newestInterpretation(ctx.db, { userId: ctx.userId, jobHash: ctx.job.hash });
  const context = exact ?? (older ? currentLinks(older, ctx.evidence) : null);
  if (!context) return "";
  const content = resume ?? recordDocument(ctx.evidence, { header: { name: "", email: "", phone: "", location: "", links: [] }, pageLimit: 1 } as unknown as Pick<ResumeContent, "header" | "pageLimit">);
  const cov = qualificationCoverage({ content, documentHash: contentHash(content), job: ctx.job, evidence: ctx.evidence, file: null }, context).coverage;
  const block = cov ? letterFitBlock(letterFit(cov)) : "";
  return block && !exact ? `${block}\n- Note: the record has changed since this analysis. Where they differ, <evidence> is right.` : block;
}

function currentLinks(c: AtsContext, evidence: Evidence): AtsContext {
  const ids = new Set(evidence.experiences.flatMap((x) => [x.id, ...x.accomplishments.filter((a) => !a.archived && a.verification !== "unverified").map((a) => a.id)]));
  return { ...c, requirements: c.requirements.map((r) => ({ ...r, matches: r.matches.filter((m) => m.ref.type === "skill" || ids.has(m.ref.id)) })) };
}

export async function ensureAtsContext(ctx: IntelTaskContext, mode: QualityMode, makeProvider: MakeProvider, opts: { ats?: AtsContextVersion; cachedOnly?: boolean } = {}): Promise<{ context: AtsContext | null; note: string | null; called: boolean }> {
  if (process.env.PROREZ_INTEL_CONTEXTUAL_ATS === "0") return { context: null, note: "Contextual ATS is disabled (PROREZ_INTEL_CONTEXTUAL_ATS=0); deterministic ats-compat-v1 used.", called: false };
  const choice = modelFor(mode, intelConfigFromEnv(), "atsContext");
  const ats = opts.ats ?? "v1";
  const found = await findAtsContext(ctx.db, { userId: ctx.userId, jobHash: ctx.job.hash, evidenceHash: ctx.evidence.hash, model: choice, ats });
  if (found.exact) return { context: found.exact, note: null, called: false };
  if (opts.cachedOnly) return { context: null, note: null, called: false };
  const r = await runAtsContext({ provider: makeProvider(choice), choice, userId: ctx.userId, evidence: ctx.evidence, job: ctx.job, reuse: found.interpretation, signal: ctx.signal, pseudonyms: ctx.pseudonyms, ats });
  if (r.usage) await ctx.record(r.usage).catch(() => undefined);
  if (!r.ok) return { context: null, note: `Contextual ATS interpretation failed (${r.error.slice(0, 160)}); deterministic ats-compat-v1 used.`, called: true };
  await saveAtsContext(ctx.db, { userId: ctx.userId, applicationId: ctx.applicationId, jobId: ctx.job.id, jobHash: ctx.job.hash, context: r.context });
  return { context: r.context, note: null, called: true };
}

export async function runIntelTask(task: string, ctx: IntelTaskContext): Promise<Outcome> {
  const mode = modeOf(ctx.payload);
  const op = task === "tailor_resume" ? "generate" : task === "cover_letter" ? "letterGenerate" : ctx.payload.kind === "intel_letter_review" ? "letterReview" : "hiringReview";
  const override: ModelOverride | undefined =
    typeof ctx.payload.modelOverride === "string" || isReasoningEffort(ctx.payload.effortOverride)
      ? {
          model: typeof ctx.payload.modelOverride === "string" ? ctx.payload.modelOverride : undefined,
          effort: isReasoningEffort(ctx.payload.effortOverride) ? ctx.payload.effortOverride : undefined,
        }
      : undefined;
  const choice: ModelChoice = modelFor(mode, intelConfigFromEnv(), op, override);
  const baseProvider: MakeProvider = ctx.makeProvider ?? (ctx.legacyProvider ? (c) => ctx.legacyProvider!(c.provider === "codex" ? "codex" : "auto") : defaultMakeProvider());
  const { progress } = ctx;
  const makeProvider: MakeProvider = progress ? (c) => reportingProvider(baseProvider(c), progress) : baseProvider;
  const baseRenderer = ctx.renderer ?? (async () => (await import("../studio/pdf")).createChromiumRenderer());
  const renderer = async () => { progress?.("fitting"); return baseRenderer(); };
  const template = formatOf(ctx.evidence, ctx.applicationId);
  const common = { evidence: ctx.evidence, job: ctx.job, mode, choice, makeProvider, signal: ctx.signal, pseudonyms: ctx.pseudonyms, record: ctx.record };

  if (task === "tailor_resume" && ctx.payload.operation === "fresh_generate") {
    // M14B Operation 1: Independent job-specific résumé generation (no baseVersionId, no baseResume seed).
    const expectedJobHash = typeof ctx.payload.expectedJobHash === "string" ? ctx.payload.expectedJobHash : null;
    const expectedEvidenceHash = typeof ctx.payload.expectedEvidenceHash === "string" ? ctx.payload.expectedEvidenceHash : null;
    if (expectedJobHash && expectedJobHash !== ctx.job.hash) {
      return { ok: false, error: "The job description changed while generation was queued. Start generation again to use the updated posting." };
    }
    if (expectedEvidenceHash && expectedEvidenceHash !== ctx.evidence.hash) {
      return { ok: false, error: "Your master résumé changed while generation was queued. Start generation again to use the updated evidence." };
    }
    const fmt = taskFormat(ctx.evidence, ctx.applicationId, null, ctx.payload);
    const fmtKey = formatKey(fmt);
    const pageLimit: 1 | 2 = ctx.payload.pageLimit === 2 ? 2 : 1;
    const instruction = typeof ctx.payload.instruction === "string" ? ctx.payload.instruction.slice(0, 1500) : "";
    // M17 S1: a direct generator reads the posting itself, so no ATS interpretation runs before it (the critique runs it,
    // once per job and evidence). M15 composition is not offered for new direct generations.
    const generator = generatorFromEnv();
    const direct = isDirectGenerator(generator);
    // M18C.2: For direct generation, reuse any cached ats-context-v2.1 (0 extra model calls) to inform generation.
    const atsx = direct
      ? await ensureAtsContext(ctx, mode, makeProvider, { ats: "v2", cachedOnly: true })
      : await ensureAtsContext(ctx, mode, makeProvider);
    if (ctx.signal.aborted) return { ok: false, error: "Cancelled.", cancelled: true };
    // M17 S2/S3 (direct only): raw responses persisted at receipt and replayed by exact request hash until a version is
    // created from them; per-task ceilings refuse a call before it is sent.
    const rawLog: PersistLog = { sent: [], replayed: [], hashes: [] };
    const ledger: CeilingLedger = { calls: 0, inputTokens: 0, outputTokens: 0, refusals: [] };
    const rawScope = { userId: ctx.userId, applicationId: ctx.applicationId, jobHash: ctx.job.hash };
    const directProvider: MakeProvider = (c) => studioProvider(makeProvider(c), dbRawStore(ctx.db, { ...rawScope, kind: "generation-raw" }), "generate", { provider: c.provider, model: c.model, effort: c.effort }, { replay: "unconsumed", ceiling: TASK_CEILINGS.generation, ledger, log: rawLog });
    // M15G: composed generation behind PROREZ_INTEL_COMPOSER (m14 default). An owner instruction keeps the M14B writer,
    // which accepts free-text instructions; composition does not interpret them yet.
    const composer = composerFromEnv();
    const useComposer = !direct && composer !== "m14" && !instruction.trim();
    const r = direct
      ? await runFreshGeneration({ ...common, makeProvider: directProvider, template: fmt, pageLimit, instruction, renderer, atsContext: atsx.context, direct: directSwitches(generator === "direct-v1" ? "v1" : "v2", { atsGuidance: generator === "direct-v2.1" }) })
      : useComposer
        ? await runComposedFresh({ ...common, composer, template: fmt, pageLimit, atsContext: atsx.context, renderer, bankStore: dbBankStore(ctx.db, { userId: ctx.userId, applicationId: ctx.applicationId, jobId: ctx.job.id, jobHash: ctx.job.hash }) })
        : await runFreshGeneration({ ...common, template: fmt, pageLimit, instruction, renderer, atsContext: atsx.context });
    if (!r.ok) return { ok: false, error: `${r.error}${direct && rawLog.sent.length ? " The provider response was saved: retrying makes no new generation call while the inputs are unchanged." : ""}`, cancelled: r.cancelled };
    // M18D.3: Cross-version evidence preservation check against previous latest résumé (if any).
    const priorArtifact = await ctx.db.resumeArtifact.findFirst({ where: { userId: ctx.userId, applicationId: ctx.applicationId }, orderBy: { createdAt: "desc" }, select: { id: true, content: true } });
    const priorParsed = priorArtifact ? resumeContentSchema.safeParse(priorArtifact.content) : null;
    const evidencePreservation = priorParsed?.success ? compareResumeEvidence(priorParsed.data, r.content) : null;
    const composition = useComposer ? (r as ComposedFresh).composition : null;
    const rawMeta = direct ? { generator, eligibility: eligibilityFromEnv(), requestHashes: [...new Set(rawLog.hashes)], sent: rawLog.sent, replayed: rawLog.replayed, ceiling: { ...TASK_CEILINGS.generation, used: { calls: ledger.calls, inputTokens: ledger.inputTokens, outputTokens: ledger.outputTokens }, refusals: ledger.refusals }, evidencePreservation } : null;
    const plan = await planFollowUpReview(ctx.db, ctx.userId, { kind: "resume", mode, trigger: "fresh_generation" });
    const persisted = await ctx.db.$transaction(async (tx) => {
      const created = await createResumeVersion(tx, {
        userId: ctx.userId,
        applicationId: ctx.applicationId,
        jobId: ctx.job.id,
        content: applyResumePresentationRules(r.content, ctx.evidence),
        source: "ai_proposal",
        baseTemplate: composition ? "intel-compose-m15" : direct ? `intel-${generator}` : "intel-fresh-v1",
        parentId: null,
        jobDescriptionHash: ctx.job.hash,
      });
      await tx.documentCheck.create({
        data: {
          userId: ctx.userId,
          applicationId: ctx.applicationId,
          artifactKind: "resume",
          artifactId: created.id,
          kind: "alignment",
          provider: providerTag("generation", created.id),
          jobDescriptionHash: ctx.job.hash,
          schemaVersion: INTEL_SCHEMA_VERSION,
          result: {
            operation: "fresh_generate",
            composer: composition ? composer : "m14",
            generator,
            direct: rawMeta,
            promptVersion: r.promptVersion,
            composition,
            compositionVersion: r.compositionVersion ?? null,
            structure: r.structure ?? null,
            reserves: r.reserves ?? [],
            strategy: r.strategy,
            gaps: r.gaps,
            dropped: r.dropped,
            warnings: r.warnings,
            blockingCount: r.blockingIssues.length,
            pages: r.pages,
            correction: r.correction,
            layout: r.layout,
            retention: r.retention,
            inputs: r.inputs,
            atsNote: atsx.note,
            model: r.model,
            mode,
            usage: r.usage,
            workerProtocol: ctx.workerProtocol ?? STUDIO_TASK_PROTOCOL,
            workerBuild: ctx.workerBuild ?? currentBuildId(),
          } as object,
        },
      });
      if (rawMeta) await markRawConsumed(tx, rawScope, rawMeta.requestHashes, created.id);
      const app = await tx.application.findUnique({ where: { id: ctx.applicationId }, select: { preparationStatus: true } });
      if (app) await setPreparation(tx, ctx.applicationId, app.preparationStatus, "ready_for_review");
      const review = await scheduleFollowUpReview(tx, { userId: ctx.userId, applicationId: ctx.applicationId, artifactId: created.id, plan, format: fmt });
      return { created, review };
    });
    const recordedLabel = r.usage.model ? `${r.usage.model}${r.usage.effort ? ` (${r.usage.effort})` : ""}` : choice.label;
    const vLabel = persisted.created.version ? `v${persisted.created.version}` : "new version";
    const flagged = r.blockingIssues.length;
    return {
      ok: true,
      summary: `Generated résumé ${vLabel} independently${composition ? ` (composed, ${composition.status.primary.replace(/_/g, " ")})` : ""}${flagged ? ` (${flagged} fact-guard flag(s))` : ""}; ${r.pages.final} page(s) ${r.pages.basis}, ${Math.round(r.pages.fill * 100)}% used (${r.pages.fillBasis}). ${composition && composer === "m15-master" ? "Composed from verified master sentences (no writer call)." : rawMeta && !rawMeta.sent.length ? "Rebuilt from the saved provider response (no model call)." : `Written by ${recordedLabel}${direct ? ` (${generator})` : ""}.`}${persisted.review.scheduled ? " Automatic review queued." : ""}`,
      result: {
        operation: "fresh_generate",
        versionId: persisted.created.id,
        version: persisted.created.version ?? null,
        formatKey: fmtKey,
        review: persisted.review,
        gaps: r.gaps,
        dropped: r.dropped,
        blockingCount: flagged,
        usage: r.usage,
        execution: {
          provider: r.usage.provider,
          model: r.usage.model,
          effort: r.usage.effort,
          requestedModel: r.usage.requestedModel ?? choice.model,
          modelVerified: r.usage.modelVerified ?? false,
          fallback: r.usage.fallback ?? null,
          cached: false,
          atsModel: atsx.context?.model ?? null,
        },
        generator,
        direct: rawMeta,
        intel: {
          strategy: r.strategy,
          pages: r.pages,
          correction: r.correction,
          layout: r.layout,
          retention: r.retention,
          inputs: r.inputs as GenerationInputsMeta,
          atsNote: atsx.note,
          model: r.model,
          mode,
          promptVersion: r.promptVersion,
          interpretation: r.interpretation,
          evidence: r.evidence,
          repairs: r.repairs,
          compositionVersion: r.compositionVersion ?? null,
          composer: composition ? composer : "m14",
          composition: composition ? { status: composition.status, objective: { F: composition.objective.F, C: composition.objective.C, A: composition.objective.A, B: composition.objective.B, P: composition.objective.P }, bank: { candidates: composition.bank.candidates, rejected: composition.bank.rejected, cached: composition.bank.cached, source: composition.bank.source }, selected: composition.selected.entries, utilization: composition.layout.outcome?.utilization ?? null, attempts: composition.layout.outcome?.attempts.length ?? 0, timings: composition.timings } : null,
        } satisfies GenerationIntelMeta & { inputs: GenerationInputsMeta; promptVersion: string; interpretation: FreshGenerationResult["interpretation"]; evidence: FreshGenerationResult["evidence"]; repairs: number; compositionVersion: string | null; composer: string; composition: object | null },
      },
    };
  }

  if (task === "tailor_resume") {
    const base = await ownedResume(ctx.db, ctx.userId, String(ctx.payload.baseVersionId ?? ""));
    if (!base || base.applicationId !== ctx.applicationId) return { ok: false, error: "The résumé version to tailor no longer exists." };
    const instruction = typeof ctx.payload.instruction === "string" ? ctx.payload.instruction.slice(0, 1500) : "";
    const atsx = await ensureAtsContext(ctx, mode, makeProvider);
    if (ctx.signal.aborted) return { ok: false, error: "Cancelled.", cancelled: true };
    const scope = (typeof ctx.payload.scope === "string" ? ctx.payload.scope : "all") as TailorScope;
    const r = await runGeneration({ ...common, base: base.parsed, template, instruction, scope, renderer, atsContext: atsx.context });
    if (!r.ok) return { ok: false, error: r.error, cancelled: r.cancelled };
    const flagged = r.proposal.changes.filter((c) => c.issues.some((i) => i.severity === "blocking")).length;
    const recordedLabel = r.usage.model ? `${r.usage.model}${r.usage.effort ? ` (${r.usage.effort})` : ""}` : choice.label;
    return {
      ok: true,
      summary: `${r.proposal.changes.length} change(s) to review${flagged ? ` (${flagged} with fact-guard flags)` : ""}; ${r.pages.final} page(s) ${r.pages.basis}, ${Math.round(r.pages.fill * 100)}% of the page target used (${r.pages.fillBasis})${r.correction.kind ? `; ${r.correction.kind} pass ${r.correction.status}` : ""}. Written by ${recordedLabel}.`,
      result: { proposal: r.proposal, baseVersionId: base.id, scope, instruction, repairs: 0, jobDescriptionHash: ctx.job.hash, usage: r.usage, execution: { provider: r.usage.provider, model: r.usage.model, effort: r.usage.effort, requestedModel: r.usage.requestedModel ?? choice.model, modelVerified: r.usage.modelVerified ?? false, fallback: r.usage.fallback ?? null, cached: false, atsModel: atsx.context?.model ?? null }, intel: { strategy: r.strategy, pages: r.pages, correction: r.correction, layout: r.layout, retention: r.retention, atsNote: atsx.note, model: r.model, mode, promptVersion: r.promptVersion, interpretation: r.interpretation, evidence: r.evidence } },
    };
  }

  if (task === "cover_letter") {
    const options = ctx.payload.options as LetterOptions;
    const resume = ctx.payload.resumeVersionId ? await ownedResume(ctx.db, ctx.userId, String(ctx.payload.resumeVersionId)) : null;
    const writer = letterWriterFromEnv();
    const ls = letterSettings(ctx.evidence, ctx.applicationId, ctx.job);
    const v4base = writer === "v4" ? buildLetterV4Context(ls, ctx.job, ctx.evidence, await recentOpenings(ctx.db, ctx.userId, ctx.applicationId).catch(() => [])) : null;
    // v4 role fit: reuse the cached job analysis only (cachedOnly → never a new model call); omitted when none is stored.
    const v4 = v4base ? { ...v4base, fit: await letterFitFor(ctx, mode, makeProvider, resume?.parsed ?? null).catch(() => "") } : null;
    const r = await runLetterGeneration({ ...common, resume: resume?.parsed ?? null, options, writer, voice: ls.voice, employerNotes: ls.employerNotes, companyDisplay: ls.display, ...(v4 ? { v4 } : {}) });
    if (!r.ok) return { ok: false, error: r.error, cancelled: r.cancelled };
    const { paragraphs, dropped } = toParagraphs(r.value.paragraphs, r.aliases);
    const content = letterScaffold(ctx.evidence, ctx.job, options, paragraphs, new Date(), { displayName: ls.display, basis: { resumeVersionId: resume?.id ?? null, resumeContentHash: resume ? contentHash(resume.parsed) : null } });
    // CL2: only questions the confirmed profile does not already answer, scoped (reusable / company / role); never blocking.
    const questions = writer === "v2" || writer === "v4" ? filterQuestions(r.value.motivationQuestions, ls.profile, ls.target, ls.display ? [ls.display] : []) : r.value.motivationQuestions.map((text) => ({ text, scope: "company" as const, why: "" }));
    const plan = await planFollowUpReview(ctx.db, ctx.userId, { kind: "cover_letter", mode, trigger: "letter_generation", resumeVersionId: resume?.id ?? null });
    const { v, review } = await ctx.db.$transaction(async (tx) => {
      await saveLetterPreferences(tx, ctx.userId, options);
      const v = await createLetterVersion(tx, { userId: ctx.userId, applicationId: ctx.applicationId, jobId: ctx.job.id, content, source: "ai", parentId: (ctx.payload.parentId as string | undefined) ?? null, jobDescriptionHash: ctx.job.hash });
      return { v, review: v.unchanged ? null : await scheduleFollowUpReview(tx, { userId: ctx.userId, applicationId: ctx.applicationId, artifactId: v.id, plan }) };
    });
    const recordedLabel = r.usage.model ? `${r.usage.model}${r.usage.effort ? ` (${r.usage.effort})` : ""}` : choice.label;
    return { ok: true, summary: `Cover letter version created by ${recordedLabel}${dropped ? ` (${dropped} paragraph(s) cited unknown evidence; review them)` : ""}${questions.length ? `; ${questions.length} optional question(s) about your motivation` : ""}.${review?.scheduled ? " Its review is queued." : review ? ` Not reviewed automatically: ${review.reason}.` : ""}`, result: { versionId: v.id, usage: r.usage, execution: { provider: r.usage.provider, model: r.usage.model, effort: r.usage.effort, requestedModel: r.usage.requestedModel ?? choice.model, modelVerified: r.usage.modelVerified ?? false, fallback: r.usage.fallback ?? null, cached: false }, motivationQuestions: questions.map((q) => q.text), questions, writer: r.promptVersion, model: choice, mode, review, ...(r.value.plan ? { plan: r.value.plan, personalRefs: v4?.selectedRefs ?? [] } : {}) } };
  }

  if (ctx.payload.kind === "intel_review") {
    const resume = await ownedResume(ctx.db, ctx.userId, String(ctx.payload.artifactId ?? ""));
    if (!resume || resume.applicationId !== ctx.applicationId) return { ok: false, error: "The résumé version no longer exists." };
    const superseded = await supersededBy(ctx, "resume", resume.createdAt);
    if (superseded) return { ok: true, summary: `Skipped: v${superseded} was saved before this automatic review started (no model call). Review the newest version instead.`, result: { skipped: "superseded", supersededBy: superseded, artifactId: resume.id } };
    const fmt = taskFormat(ctx.evidence, ctx.applicationId, resume, ctx.payload);
    const fmtKey = formatKey(fmt);
    if (reviewEngineFromEnv() === "v3") return runReviewV3Task(ctx, { resume, fmt, fmtKey, mode, choice, makeProvider, renderer, common });
    const atsx = await ensureAtsContext(ctx, mode, makeProvider);
    if (ctx.signal.aborted) return { ok: false, error: "Cancelled.", cancelled: true };
    const key = cacheKey({ userId: ctx.userId, kind: "review", documentHash: contentHash(resume.parsed), jobHash: ctx.job.hash, evidenceHash: ctx.evidence.hash, template: templateCacheTag(fmt), pageTarget: resume.parsed.pageLimit, model: choice, atsContextKey: atsx.context?.key ?? null });
    const where = { artifactId: resume.id, kind: "alignment", provider: providerTag("review", key), jobDescriptionHash: ctx.job.hash, schemaVersion: INTEL_SCHEMA_VERSION };
    const cached = await ctx.db.documentCheck.findFirst({ where: { ...where, userId: ctx.userId }, select: { id: true } });
    if (cached) return { ok: true, summary: "Review unchanged since the last run (cached; no model call).", result: { checkId: cached.id, cached: true, artifactId: resume.id, version: resume.version, formatKey: fmtKey, contract: INTEL_REVIEW_CONTRACT } };
    const version = Number.parseInt(String(resume.version), 10) || 0;
    // Identical content already reviewed under another version (undo / restore): reuse it, rebound to this version.
    const twin = await ctx.db.documentCheck.findFirst({ where: { userId: ctx.userId, applicationId: ctx.applicationId, kind: "alignment", provider: where.provider, jobDescriptionHash: ctx.job.hash, schemaVersion: INTEL_SCHEMA_VERSION }, select: { result: true } });
    const reused = twin ? rebindResumeResult(twin.result as unknown as ResumeIntelResult, resume.id, version) : null;
    const r = reused ? { ok: true as const, result: reused } : await runResumeReview({ ...common, resume: { id: resume.id, version, content: resume.parsed }, template: fmt, renderer, atsContext: atsx.context });
    if (!r.ok) return { ok: false, error: r.error, cancelled: r.cancelled };
    const meta = {
      mode, cacheKey: key, atsContextKey: atsx.context?.key ?? null, atsNote: atsx.note,
      trigger: ctx.payload.auto ? String(ctx.payload.trigger ?? "auto") : "manual",
      previousCheckId: typeof ctx.payload.previousCheckId === "string" ? ctx.payload.previousCheckId : null,
      contract: INTEL_REVIEW_CONTRACT, formatKey: fmtKey,
      workerProtocol: ctx.workerProtocol ?? STUDIO_TASK_PROTOCOL,
      workerBuild: ctx.workerBuild ?? currentBuildId(),
      workerOwner: ctx.workerOwner ?? null,
    };
    const execSummary = (usage: { provider: string; model: string | null; effort: string | null; requestedModel?: string | null; modelVerified?: boolean; fallback?: { from: string; to: string; reason: string } | null; cache: "hit" | "miss" }) => ({
      provider: usage.provider,
      model: usage.model,
      effort: usage.effort,
      requestedModel: usage.requestedModel ?? choice.model,
      modelVerified: usage.modelVerified ?? false,
      fallback: usage.fallback ?? null,
      cached: usage.cache === "hit",
    });
    const row = await ctx.db.documentCheck.upsert({ where: { artifactId_kind_provider_jobDescriptionHash_schemaVersion: where }, create: { ...where, userId: ctx.userId, applicationId: ctx.applicationId, artifactKind: "resume", result: { ...r.result, ...meta } as object }, update: {} });
    const recordedLabel = r.result.usage.model ? `${r.result.usage.model}${r.result.usage.effort ? ` (${r.result.usage.effort})` : ""}` : choice.label;
    return { ok: true, summary: reused ? "Same content as an already reviewed version: its review was reused (no model call)." : `Hiring Manager Review ${r.result.hiring.score}%, ATS ${r.result.ats.score ?? "n/a"}%, ${r.result.recommendations.length} recommendation(s). Reviewed by ${recordedLabel}.`, result: { checkId: row.id, artifactId: resume.id, version: resume.version, formatKey: fmtKey, contract: INTEL_REVIEW_CONTRACT, usage: r.result.usage, execution: { ...execSummary(r.result.usage), atsModel: atsx.context?.model ?? null }, ...(reused ? { cached: true } : {}) } };
  }

  if (ctx.payload.kind === "intel_letter_review") {
    const letter = await ownedLetter(ctx.db, ctx.userId, String(ctx.payload.artifactId ?? ""));
    if (!letter || letter.applicationId !== ctx.applicationId) return { ok: false, error: "The cover letter version no longer exists." };
    const superseded = await supersededBy(ctx, "cover_letter", letter.createdAt);
    if (superseded) return { ok: true, summary: `Skipped: v${superseded} was saved before this automatic review started (no model call).`, result: { skipped: "superseded", supersededBy: superseded, artifactId: letter.id } };
    const resume = ctx.payload.resumeVersionId ? await ownedResume(ctx.db, ctx.userId, String(ctx.payload.resumeVersionId)) : null;
    const fmt = taskFormat(ctx.evidence, ctx.applicationId, letter, ctx.payload);
    const fmtKey = formatKey(fmt);
    const reviewVersion = letterReviewFromEnv();
    const ls = letterSettings(ctx.evidence, ctx.applicationId, ctx.job);
    const key = cacheKey({ userId: ctx.userId, kind: "letter-review", documentHash: contentHash(letter.parsed), jobHash: ctx.job.hash, evidenceHash: ctx.evidence.hash, template: templateCacheTag(fmt), pageTarget: 1, model: choice, relatedHash: resume ? contentHash(resume.parsed) : null, letterReview: reviewVersion, profileHash: ls.profileHash });
    const where = { artifactId: letter.id, kind: "alignment", provider: providerTag("letter-review", key), jobDescriptionHash: ctx.job.hash, schemaVersion: INTEL_SCHEMA_VERSION };
    const cached = await ctx.db.documentCheck.findFirst({ where: { ...where, userId: ctx.userId }, select: { id: true } });
    if (cached) return { ok: true, summary: "Letter review unchanged since the last run (cached; no model call).", result: { checkId: cached.id, cached: true, artifactId: letter.id, version: letter.version, formatKey: fmtKey, contract: INTEL_LETTER_CONTRACT } };
    const others = reviewVersion === "v2" ? await otherLetters(ctx.db, ctx.userId, ctx.applicationId, ctx.evidence) : [];
    const v4 = reviewVersion === "v4" ? buildLetterV4Context(ls, ctx.job, ctx.evidence, await recentOpenings(ctx.db, ctx.userId, ctx.applicationId).catch(() => [])) : null;
    const r = await runLetterReview({ ...common, letter: { id: letter.id, version: Number.parseInt(String(letter.version), 10) || 0, content: letter.parsed }, resume: resume ? { id: resume.id, content: resume.parsed } : null, template: fmt, renderer, review: reviewVersion, voice: ls.voice, guard: v4 ? { ...ls.guard, motivations: [...(ls.guard.motivations ?? []), ...v4.motivations] } : ls.guard, others, ...(v4 ? { v4: { ...v4, plan: null } } : {}) });
    if (!r.ok) return { ok: false, error: r.error, cancelled: r.cancelled };
    const meta = {
      mode, cacheKey: key,
      trigger: ctx.payload.auto ? String(ctx.payload.trigger ?? "auto") : "manual",
      previousCheckId: typeof ctx.payload.previousCheckId === "string" ? ctx.payload.previousCheckId : null,
      contract: INTEL_LETTER_CONTRACT, formatKey: fmtKey,
      workerProtocol: ctx.workerProtocol ?? STUDIO_TASK_PROTOCOL,
      workerBuild: ctx.workerBuild ?? currentBuildId(),
      workerOwner: ctx.workerOwner ?? null,
    };
    const row = await ctx.db.documentCheck.upsert({ where: { artifactId_kind_provider_jobDescriptionHash_schemaVersion: where }, create: { ...where, userId: ctx.userId, applicationId: ctx.applicationId, artifactKind: "cover_letter", result: { ...r.result, ...meta } as object }, update: {} });
    const recordedLabel = r.result.usage.model ? `${r.result.usage.model}${r.result.usage.effort ? ` (${r.result.usage.effort})` : ""}` : choice.label;
    return { ok: true, summary: `Cover Letter Score ${r.result.review.score}%, ${r.result.recommendations.length} recommendation(s). Reviewed by ${recordedLabel}.`, result: { checkId: row.id, artifactId: letter.id, version: letter.version, formatKey: fmtKey, contract: INTEL_LETTER_CONTRACT, usage: r.result.usage, execution: { provider: r.result.usage.provider, model: r.result.usage.model, effort: r.result.usage.effort, requestedModel: r.result.usage.requestedModel ?? choice.model, modelVerified: r.result.usage.modelVerified ?? false, fallback: r.result.usage.fallback ?? null, cached: r.result.usage.cache === "hit" } } };
  }
  return { ok: false, error: "Unknown intelligence task." };
}

/** CL3: the newest letter of up to 6 other applications, for the cross-letter repetition warnings (deterministic, no call). */
async function otherLetters(db: PrismaClient, userId: string, applicationId: string, evidence: Evidence): Promise<OtherLetter[]> {
  const rows = await db.coverLetterArtifact.findMany({ where: { userId, applicationId: { not: applicationId } }, orderBy: { createdAt: "desc" }, take: 60, select: { applicationId: true, jobId: true, content: true } });
  const seen = new Set<string>(); const picked: typeof rows = [];
  for (const r of rows) { if (!r.applicationId || seen.has(r.applicationId) || !r.content) continue; seen.add(r.applicationId); picked.push(r); if (picked.length >= 6) break; }
  const jobs = await db.jobPosting.findMany({ where: { id: { in: picked.map((r) => r.jobId).filter((x): x is string => !!x) } }, select: { id: true, title: true, company: true } });
  const out: OtherLetter[] = [];
  for (const r of picked) {
    const c = letterContentSchema.safeParse(r.content); const j = jobs.find((x) => x.id === r.jobId);
    if (!c.success || !j) continue;
    const display = letterSettings(evidence, r.applicationId, j).display;
    out.push({ label: display ?? j.company, content: c.data, job: { title: j.title, company: j.company, names: display ? [display] : [] } });
  }
  return out;
}

/**
 * Review engine v3 (M17 S4–S9). Separate (default): the ats-context-v2 call only when none is cached for (job, evidence,
 * model), then hiring-review-v3. Combined (PROREZ_INTEL_CRITIQUE=combined): one call, whose ATS block is requested only when
 * no context is cached. Every critique response is persisted raw at receipt and replayed by exact request hash, so a retry
 * after a downstream failure makes no new call; the two critique calls share one ceiling. A review is stored under a key
 * that includes the context it was scored with (the one a combined call produced, when it produced one).
 */
async function runReviewV3Task(ctx: IntelTaskContext, o: {
  resume: NonNullable<Awaited<ReturnType<typeof ownedResume>>>; fmt: FormatSettings; fmtKey: string; mode: QualityMode; choice: ModelChoice; makeProvider: MakeProvider;
  renderer: () => Promise<PdfRenderer>; common: { evidence: Evidence; job: JobContext; mode: QualityMode; choice: ModelChoice; makeProvider: MakeProvider; signal: AbortSignal; pseudonyms: [string, string][]; record: (u: Usage) => Promise<void> };
}): Promise<Outcome> {
  const { resume, fmt, fmtKey, mode, choice } = o;
  const critique = critiqueModeFromEnv();
  const contract = INTEL_REVIEW_CONTRACT_V3;
  const scope = { userId: ctx.userId, applicationId: ctx.applicationId, jobHash: ctx.job.hash };
  const ledger: CeilingLedger = { calls: 0, inputTokens: 0, outputTokens: 0, refusals: [] };
  const rawLog: PersistLog = { sent: [], replayed: [], hashes: [] };
  const wrap = (kind: "critique-raw" | "ats-context-raw", step: string): MakeProvider => (c) => studioProvider(o.makeProvider(c), dbRawStore(ctx.db, { ...scope, kind }), step, { provider: c.provider, model: c.model, effort: c.effort }, { replay: "always", ceiling: TASK_CEILINGS.critique, ledger, log: rawLog });
  const atsx = await ensureAtsContext(ctx, mode, wrap("ats-context-raw", "ats-context"), { ats: "v2", cachedOnly: critique === "combined" });
  if (ctx.signal.aborted) return { ok: false, error: "Cancelled.", cancelled: true };
  const documentHash = contentHash(resume.parsed);
  const keyFor = (atsContextKey: string | null) => cacheKey({ userId: ctx.userId, kind: "review", documentHash, jobHash: ctx.job.hash, evidenceHash: ctx.evidence.hash, template: templateCacheTag(o.fmt), pageTarget: resume.parsed.pageLimit, model: choice, atsContextKey, engine: "v3", critique });
  const preKey = keyFor(atsx.context?.key ?? null);
  const whereFor = (key: string) => ({ artifactId: resume.id, kind: "alignment", provider: providerTag("review", key), jobDescriptionHash: ctx.job.hash, schemaVersion: INTEL_SCHEMA_VERSION });
  const cached = await ctx.db.documentCheck.findFirst({ where: { ...whereFor(preKey), userId: ctx.userId }, select: { id: true } });
  if (cached) return { ok: true, summary: "Review unchanged since the last run (cached; no model call).", result: { checkId: cached.id, cached: true, artifactId: resume.id, version: resume.version, formatKey: fmtKey, contract } };
  const version = Number.parseInt(String(resume.version), 10) || 0;
  const twin = await ctx.db.documentCheck.findFirst({ where: { userId: ctx.userId, applicationId: ctx.applicationId, kind: "alignment", provider: providerTag("review", preKey), jobDescriptionHash: ctx.job.hash, schemaVersion: INTEL_SCHEMA_VERSION }, select: { result: true } });
  const reused = twin ? rebindResumeResult(twin.result as unknown as ResumeIntelResult, resume.id, version) : null;
  const atsChoice = modelFor(mode, intelConfigFromEnv(), "atsContext");
  const r = reused ? { ok: true as const, result: reused } : await runResumeReviewV3({
    ...o.common, makeProvider: wrap("critique-raw", critique === "combined" ? "critique" : "hiring-review"), resume: { id: resume.id, version, content: resume.parsed }, template: fmt, renderer: o.renderer,
    atsContext: atsx.context, critique, userId: ctx.userId, atsChoice,
    saveContext: (c) => saveAtsContext(ctx.db, { userId: ctx.userId, applicationId: ctx.applicationId, jobId: ctx.job.id, jobHash: ctx.job.hash, context: c }),
  });
  if (!r.ok) return { ok: false, error: `${r.error}${rawLog.sent.length ? " Any response received was saved: Retry review replays it without a new call while the inputs are unchanged." : ""}`, cancelled: r.cancelled };
  // M18E.1: Suppress oscillating recommendations that directly reverse recent accepted owner decisions.
  const appliedHistory = await ctx.db.documentCheck.findMany({ where: { userId: ctx.userId, applicationId: ctx.applicationId, kind: "alignment", provider: { startsWith: "intel:applied:" } }, orderBy: { createdAt: "desc" }, take: 8, select: { artifactId: true, result: true, createdAt: true } });
  let decisionLedger: AcceptedDecision[] = [];
  for (const row of appliedHistory.reverse()) {
    const res = row.result as { recommendationIds?: string[]; titles?: string[]; affectedSources?: string[] } | null;
    if (!res?.recommendationIds?.length || !res.affectedSources?.length) continue;
    for (let i = 0; i < res.recommendationIds.length; i++) {
      decisionLedger = recordDecision(decisionLedger, {
        recommendationId: res.recommendationIds[i],
        versionId: row.artifactId,
        affectedSources: res.affectedSources,
        action: "accepted",
        tradeOff: res.titles?.[i] ?? "Accepted edit",
        recordedAt: row.createdAt.toISOString(),
      });
    }
  }
  if (decisionLedger.length && r.result.recommendations.length) {
    const { kept } = filterOscillatingRecommendations(
      r.result.recommendations.map((rec) => ({
        ...rec,
        rationale: rec.explanation,
        affectedSources: rec.evidence.map((e) => e.id),
      })),
      decisionLedger,
    );
    r.result.recommendations = kept;
  }
  const producedKey = (r.result as { atsContextProduced?: string | null }).atsContextProduced ?? null;
  const key = keyFor(producedKey ?? atsx.context?.key ?? null);
  const where = whereFor(key);
  // Résumé quality gate (PROREZ_RESUME_QUALITY_GATE, off by default): only the first automatic review of a freshly
  // generated draft, never an approved, edited or gate-produced version (so it can never loop).
  const gateCfg = qualityGateFromEnv();
  const gateContext = producedKey ? (await findAtsContext(ctx.db, { userId: ctx.userId, jobHash: ctx.job.hash, evidenceHash: ctx.evidence.hash, model: atsChoice, ats: "v2" })).exact : atsx.context;
  const gate = gateCfg.mode !== "off" && !reused && ctx.payload.trigger === "fresh_generation" && resume.source === "ai_proposal" && !resume.approvedAt && !resume.baseTemplate.startsWith(QUALITY_GATE_TEMPLATE)
    ? await runResumeGate(ctx, { cfg: gateCfg, content: resume.parsed, review: r.result as ResumeIntelResultV3, context: gateContext ?? null, fmt, resumeId: resume.id, version, critique, atsChoice, common: o.common, makeProvider: o.makeProvider, renderer: o.renderer, scope })
    : null;
  const meta = {
    mode, cacheKey: key, atsContextKey: producedKey ?? atsx.context?.key ?? null, atsNote: atsx.note, engine: "v3", critique,
    raw: { requestHashes: [...new Set(rawLog.hashes)], sent: rawLog.sent, replayed: rawLog.replayed, ceiling: { ...TASK_CEILINGS.critique, used: { calls: ledger.calls, inputTokens: ledger.inputTokens, outputTokens: ledger.outputTokens }, refusals: ledger.refusals } },
    trigger: ctx.payload.auto ? String(ctx.payload.trigger ?? "auto") : "manual",
    previousCheckId: typeof ctx.payload.previousCheckId === "string" ? ctx.payload.previousCheckId : null,
    contract, formatKey: fmtKey,
    workerProtocol: ctx.workerProtocol ?? STUDIO_TASK_PROTOCOL,
    workerBuild: ctx.workerBuild ?? currentBuildId(),
    workerOwner: ctx.workerOwner ?? null,
    ...(gate ? { qualityGate: gate.report } : {}),
  };
  // Stale-review guard: a review is bound to its version id and content hash; a newer version never inherits it (S9).
  const row = await ctx.db.documentCheck.upsert({ where: { artifactId_kind_provider_jobDescriptionHash_schemaVersion: where }, create: { ...where, userId: ctx.userId, applicationId: ctx.applicationId, artifactKind: "resume", result: { ...r.result, ...meta } as object }, update: {} });
  // An accepted candidate becomes a new draft version (the original stays intact) with its independent review stored
  // under its own cache key, so Studio and Quick Apply show it without another call.
  let optimized: { id: string; version: string | null } | null = null;
  if (gate?.accepted) {
    const acc = gate.accepted;
    optimized = await ctx.db.$transaction(async (tx) => {
      const created = await createResumeVersion(tx, { userId: ctx.userId, applicationId: ctx.applicationId, jobId: ctx.job.id, content: acc.content, source: "ai_proposal", baseTemplate: QUALITY_GATE_TEMPLATE, parentId: resume.id, jobDescriptionHash: ctx.job.hash });
      if ("unchanged" in created && created.unchanged) return null;
      const v = (created as { version?: string | number }).version;
      const newKey = cacheKey({ userId: ctx.userId, kind: "review", documentHash: contentHash(resumeContentSchema.parse(acc.content)), jobHash: ctx.job.hash, evidenceHash: ctx.evidence.hash, template: templateCacheTag(o.fmt), pageTarget: acc.content.pageLimit, model: choice, atsContextKey: gateContext?.key ?? null, engine: "v3", critique });
      const nw = { artifactId: created.id, kind: "alignment", provider: providerTag("review", newKey), jobDescriptionHash: ctx.job.hash, schemaVersion: INTEL_SCHEMA_VERSION };
      const rebound = rebindResumeResult(acc.review, created.id, Number.parseInt(String(v ?? 0), 10) || 0);
      await tx.documentCheck.create({ data: { ...nw, userId: ctx.userId, applicationId: ctx.applicationId, artifactKind: "resume", result: { ...rebound, ...meta, cacheKey: newKey, trigger: "quality_gate", previousCheckId: row.id, qualityGate: { ...gate.report, optimizedFrom: { id: resume.id, version: resume.version } } } as object } });
      return { id: created.id, version: v === undefined ? null : String(v) };
    });
  }
  const u = r.result.usage;
  const recordedLabel = u.model ? `${u.model}${u.effort ? ` (${u.effort})` : ""}` : choice.label;
  const q = (r.result as { qualification?: { score: number | null } }).qualification;
  return {
    ok: true,
    summary: reused ? "Same content as an already reviewed version: its review was reused (no model call)." : `Hiring Manager Review ${r.result.hiring.score}%, qualification match ${q?.score ?? "unavailable"}${q?.score == null ? "" : "%"}, ${r.result.recommendations.length} recommendation(s); verdict ${r.result.hiring.verdict?.status.replace(/_/g, " ") ?? "n/a"}. ${rawLog.sent.length ? `Reviewed by ${recordedLabel} (${critique}, ${rawLog.sent.length} call(s)).` : "Rebuilt from saved responses (no model call)."}${gate ? ` Quality gate: ${QUALITY_STATUS_LABEL[gate.report.final.status]} (${gate.report.stopReason.replace(/_/g, " ")}${optimized ? `; optimized draft v${optimized.version ?? "?"} saved` : ""}, ${gate.report.modelCalls} extra call(s)).` : ""}`,
    result: { checkId: row.id, artifactId: resume.id, version: resume.version, formatKey: fmtKey, contract, usage: u, ...(gate ? { qualityGate: { status: gate.report.final.status, stopReason: gate.report.stopReason, kept: gate.report.kept, modelCalls: gate.report.modelCalls, optimizedVersionId: optimized?.id ?? null } } : {}), execution: { provider: u.provider, model: u.model, effort: u.effort, requestedModel: u.requestedModel ?? choice.model, modelVerified: u.modelVerified ?? false, fallback: u.fallback ?? null, cached: u.cache === "hit", atsModel: atsx.context?.model ?? null }, calls: { sent: rawLog.sent, replayed: rawLog.replayed }, ...(reused ? { cached: true } : {}) },
  };
}

/** Built résumé versions the quality gate produced carry this base template (never gated again). */
export const QUALITY_GATE_TEMPLATE = "intel-quality-gate-v1";

/**
 * Runs the résumé quality gate for one reviewed draft (lib/intelligence/resume-quality.ts). Each candidate is reviewed
 * independently by the same v3 review (render, measure, one hiring-manager call), journaled raw and replayed on retry,
 * under its own ceiling: at most `maxPasses` calls. Errors never fail the original review.
 */
async function runResumeGate(ctx: IntelTaskContext, o: {
  cfg: { mode: QualityGateMode; thresholds: QualityThresholds }; content: import("../studio/content").ResumeContent; review: ResumeIntelResultV3; context: AtsContext | null;
  fmt: FormatSettings; resumeId: string; version: number; critique: CritiqueMode; atsChoice: ModelChoice;
  common: { evidence: Evidence; job: JobContext; mode: QualityMode; choice: ModelChoice; makeProvider: MakeProvider; signal: AbortSignal; pseudonyms: [string, string][]; record: (u: Usage) => Promise<void> };
  makeProvider: MakeProvider; renderer: () => Promise<PdfRenderer>; scope: { userId: string; applicationId: string; jobHash: string };
}) {
  const passes = Math.max(0, Math.min(2, o.cfg.thresholds.maxPasses));
  const ledger: CeilingLedger = { calls: 0, inputTokens: 0, outputTokens: 0, refusals: [] };
  const log: PersistLog = { sent: [], replayed: [], hashes: [] };
  const ceiling = { calls: passes, inputTokens: TASK_CEILINGS.critique.inputTokens * passes, outputTokens: TASK_CEILINGS.critique.outputTokens * passes };
  const gateProvider: MakeProvider = (c) => studioProvider(o.makeProvider(c), dbRawStore(ctx.db, { ...o.scope, kind: "critique-raw" }), "quality-gate-review", { provider: c.provider, model: c.model, effort: c.effort }, { replay: "always", ceiling, ledger, log });
  try {
    return await runQualityGate({
      mode: o.cfg.mode, thresholds: o.cfg.thresholds, content: o.content, review: o.review, evidence: ctx.evidence, job: ctx.job, context: o.context, layout: o.fmt,
      finalize: (c) => applyTargetedPresentationRules(o.content, c, ctx.evidence),
      reviewCandidate: async (c) => {
        const before = { calls: ledger.calls, input: ledger.inputTokens, output: ledger.outputTokens };
        const r = await runResumeReviewV3({ ...o.common, makeProvider: gateProvider, resume: { id: o.resumeId, version: o.version, content: c }, template: o.fmt, renderer: o.renderer, atsContext: o.context, critique: o.critique, userId: ctx.userId, atsChoice: o.atsChoice });
        const spent = { calls: ledger.calls - before.calls, tokens: { input: ledger.inputTokens - before.input, output: ledger.outputTokens - before.output } };
        return r.ok ? { ok: true as const, result: r.result, ...spent } : { ok: false as const, error: r.error, ...spent };
      },
    });
  } catch (error) {
    console.warn("resume quality gate failed", error instanceof Error ? error.message : error);
    return null;
  }
}

/**
 * An automatic review whose version was superseded before it started is skipped
 * (no model call): one review per committed change batch, and a burst of edits
 * never queues a backlog of reviews nobody will read. Manual requests always run.
 */
async function supersededBy(ctx: IntelTaskContext, kind: "resume" | "cover_letter", createdAt: Date): Promise<string | null> {
  if (!ctx.payload.auto) return null;
  const where = { userId: ctx.userId, applicationId: ctx.applicationId, createdAt: { gt: createdAt } };
  const newer = kind === "resume"
    ? await ctx.db.resumeArtifact.findFirst({ where, orderBy: { createdAt: "desc" }, select: { version: true } })
    : await ctx.db.coverLetterArtifact.findFirst({ where, orderBy: { createdAt: "desc" }, select: { version: true } });
  return newer?.version ?? null;
}

/** A stored review re-bound to another version with byte-identical content (same cache key ⇒ same ids and text). */
export function rebindResumeResult(r: ResumeIntelResult, documentId: string, version: number): ResumeIntelResult {
  return {
    ...r, versions: { ...r.versions, document: documentId },
    recommendations: r.recommendations.map((x) => ({ ...x, documentId, documentVersion: version })),
    usage: { ...r.usage, cache: "hit", calls: 0, inputTokens: 0, outputTokens: 0, cachedInputTokens: null, reasoningTokens: null, durationMs: 0 },
  };
}
