/**
 * Worker tasks for Resume Intelligence 2.0. They reuse the existing
 * workflow_runs task values (a DB CHECK constraint) with a payload tag:
 *   tailor_resume   + payload.engine "intel"            → professional generation (proposal for review)
 *   cover_letter    + payload.engine "intel"            → letter generation (new version)
 *   alignment       + payload.kind "intel_review"        → ATS + Hiring Manager Review + unified recommendations
 *   alignment       + payload.kind "intel_letter_review" → cover letter critique + recommendations
 * Results are cached in document_checks under a key of every material input (cache.ts).
 */
import type { PrismaClient } from "../generated/prisma/client";
import { contentHash } from "../studio/content";
import type { Evidence } from "../studio/master";
import type { PdfRenderer } from "../studio/pdf";
import { toParagraphs, type JobContext, type LetterOptions } from "../studio/proposals";
import type { StudioProvider, Usage } from "../studio/providers";
import { DEFAULT_TEMPLATE, isTemplate, type TemplateId } from "../studio/render";
import { createLetterVersion, letterScaffold, ownedLetter, ownedResume, saveLetterPreferences } from "../studio/service";
import { cacheKey, providerTag } from "./cache";
import { INTEL_SCHEMA_VERSION, intelConfigFromEnv, isQualityMode, modelFor, type ModelChoice, type QualityMode } from "./config";
import { defaultMakeProvider, runGeneration, runLetterGeneration, runLetterReview, runResumeReview, type MakeProvider } from "./pipeline";

type Outcome = { ok: true; result: Record<string, unknown>; summary: string } | { ok: false; error: string; cancelled?: boolean };

export interface IntelTaskContext {
  db: PrismaClient; userId: string; applicationId: string; job: JobContext; evidence: Evidence; payload: Record<string, unknown>; signal: AbortSignal;
  pseudonyms: [string, string][]; record: (u: Usage) => Promise<void>;
  makeProvider?: MakeProvider; legacyProvider?: (name: "codex" | "auto") => StudioProvider; renderer?: () => Promise<PdfRenderer>;
}

/** Stored on a professional generation run's result (shown in the proposal box). */
export interface GenerationIntelMeta {
  strategy: { roleFocus: string; lead: string[]; excluded: { entry: string; why: string }[]; spacePlan: string; risks: string[] };
  pages: { initial: number; final: number; target: number; basis: "measured" | "estimated"; condensed: boolean; unresolved: string | null };
  model: ModelChoice;
  mode: QualityMode;
}

export const isIntelPayload = (task: string | null, payload: Record<string, unknown>) =>
  ((task === "tailor_resume" || task === "cover_letter") && payload.engine === "intel") || (task === "alignment" && (payload.kind === "intel_review" || payload.kind === "intel_letter_review"));

export const modeOf = (payload: Record<string, unknown>): QualityMode => (isQualityMode(payload.mode) ? payload.mode : intelConfigFromEnv().defaultMode);
export const templateOf = (evidence: Evidence): TemplateId => (isTemplate(evidence.letterPreferences.template) ? evidence.letterPreferences.template : DEFAULT_TEMPLATE);

export async function runIntelTask(task: string, ctx: IntelTaskContext): Promise<Outcome> {
  const mode = modeOf(ctx.payload);
  const op = task === "tailor_resume" ? "generate" : task === "cover_letter" ? "letterGenerate" : ctx.payload.kind === "intel_letter_review" ? "letterReview" : "hiringReview";
  const choice: ModelChoice = modelFor(mode, intelConfigFromEnv(), op);
  const makeProvider: MakeProvider = ctx.makeProvider ?? (ctx.legacyProvider ? (c) => ctx.legacyProvider!(c.provider) : defaultMakeProvider());
  const renderer = ctx.renderer ?? (async () => (await import("../studio/pdf")).createChromiumRenderer());
  const template = templateOf(ctx.evidence);
  const common = { evidence: ctx.evidence, job: ctx.job, mode, choice, makeProvider, signal: ctx.signal, pseudonyms: ctx.pseudonyms, record: ctx.record };

  if (task === "tailor_resume") {
    const base = await ownedResume(ctx.db, ctx.userId, String(ctx.payload.baseVersionId ?? ""));
    if (!base || base.applicationId !== ctx.applicationId) return { ok: false, error: "The résumé version to tailor no longer exists." };
    const instruction = typeof ctx.payload.instruction === "string" ? ctx.payload.instruction.slice(0, 1500) : "";
    const r = await runGeneration({ ...common, base: base.parsed, template, instruction, renderer });
    if (!r.ok) return { ok: false, error: r.error, cancelled: r.cancelled };
    const flagged = r.proposal.changes.filter((c) => c.issues.some((i) => i.severity === "blocking")).length;
    return {
      ok: true,
      summary: `${r.proposal.changes.length} change(s) to review${flagged ? ` (${flagged} with fact-guard flags)` : ""}; ${r.pages.final} page(s) ${r.pages.basis}${r.pages.condensed ? " after one condensation pass" : ""}. Written by ${choice.label}.`,
      result: { proposal: r.proposal, baseVersionId: base.id, scope: "all", instruction, repairs: 0, jobDescriptionHash: ctx.job.hash, usage: r.usage, intel: { strategy: r.strategy, pages: r.pages, model: r.model, mode, promptVersion: r.promptVersion, interpretation: r.interpretation, evidence: r.evidence } },
    };
  }

  if (task === "cover_letter") {
    const options = ctx.payload.options as LetterOptions;
    const resume = ctx.payload.resumeVersionId ? await ownedResume(ctx.db, ctx.userId, String(ctx.payload.resumeVersionId)) : null;
    const r = await runLetterGeneration({ ...common, resume: resume?.parsed ?? null, options });
    if (!r.ok) return { ok: false, error: r.error, cancelled: r.cancelled };
    const { paragraphs, dropped } = toParagraphs(r.value.paragraphs, r.aliases);
    const content = letterScaffold(ctx.evidence, ctx.job, options, paragraphs);
    const v = await ctx.db.$transaction(async (tx) => {
      await saveLetterPreferences(tx, ctx.userId, options);
      return createLetterVersion(tx, { userId: ctx.userId, applicationId: ctx.applicationId, jobId: ctx.job.id, content, source: "ai", parentId: (ctx.payload.parentId as string | undefined) ?? null, jobDescriptionHash: ctx.job.hash });
    });
    return { ok: true, summary: `Cover letter version created by ${choice.label}${dropped ? ` (${dropped} paragraph(s) cited unknown evidence; review them)` : ""}${r.value.motivationQuestions.length ? `; ${r.value.motivationQuestions.length} question(s) about your motivation` : ""}.`, result: { versionId: v.id, usage: r.usage, motivationQuestions: r.value.motivationQuestions, model: choice, mode } };
  }

  if (ctx.payload.kind === "intel_review") {
    const resume = await ownedResume(ctx.db, ctx.userId, String(ctx.payload.artifactId ?? ""));
    if (!resume || resume.applicationId !== ctx.applicationId) return { ok: false, error: "The résumé version no longer exists." };
    const key = cacheKey({ userId: ctx.userId, kind: "review", documentHash: contentHash(resume.parsed), jobHash: ctx.job.hash, evidenceHash: ctx.evidence.hash, template, pageTarget: resume.parsed.pageLimit, model: choice });
    const where = { artifactId: resume.id, kind: "alignment", provider: providerTag("review", key), jobDescriptionHash: ctx.job.hash, schemaVersion: INTEL_SCHEMA_VERSION };
    const cached = await ctx.db.documentCheck.findFirst({ where: { ...where, userId: ctx.userId }, select: { id: true } });
    if (cached) return { ok: true, summary: "Review unchanged since the last run (cached; no model call).", result: { checkId: cached.id, cached: true } };
    const r = await runResumeReview({ ...common, resume: { id: resume.id, version: Number.parseInt(String(resume.version), 10) || 0, content: resume.parsed }, template, renderer });
    if (!r.ok) return { ok: false, error: r.error, cancelled: r.cancelled };
    const row = await ctx.db.documentCheck.upsert({ where: { artifactId_kind_provider_jobDescriptionHash_schemaVersion: where }, create: { ...where, userId: ctx.userId, applicationId: ctx.applicationId, artifactKind: "resume", result: { ...r.result, mode, cacheKey: key } as object }, update: {} });
    return { ok: true, summary: `Hiring Manager Review ${r.result.hiring.score}%, ATS ${r.result.ats.score ?? "n/a"}%, ${r.result.recommendations.length} recommendation(s). Reviewed by ${choice.label}.`, result: { checkId: row.id, usage: r.result.usage } };
  }

  if (ctx.payload.kind === "intel_letter_review") {
    const letter = await ownedLetter(ctx.db, ctx.userId, String(ctx.payload.artifactId ?? ""));
    if (!letter || letter.applicationId !== ctx.applicationId) return { ok: false, error: "The cover letter version no longer exists." };
    const resume = ctx.payload.resumeVersionId ? await ownedResume(ctx.db, ctx.userId, String(ctx.payload.resumeVersionId)) : null;
    const key = cacheKey({ userId: ctx.userId, kind: "letter-review", documentHash: contentHash(letter.parsed), jobHash: ctx.job.hash, evidenceHash: ctx.evidence.hash, template, pageTarget: 1, model: choice, relatedHash: resume ? contentHash(resume.parsed) : null });
    const where = { artifactId: letter.id, kind: "alignment", provider: providerTag("letter-review", key), jobDescriptionHash: ctx.job.hash, schemaVersion: INTEL_SCHEMA_VERSION };
    const cached = await ctx.db.documentCheck.findFirst({ where: { ...where, userId: ctx.userId }, select: { id: true } });
    if (cached) return { ok: true, summary: "Letter review unchanged since the last run (cached; no model call).", result: { checkId: cached.id, cached: true } };
    const r = await runLetterReview({ ...common, letter: { id: letter.id, version: Number.parseInt(String(letter.version), 10) || 0, content: letter.parsed }, resume: resume ? { id: resume.id, content: resume.parsed } : null, template, renderer });
    if (!r.ok) return { ok: false, error: r.error, cancelled: r.cancelled };
    const row = await ctx.db.documentCheck.upsert({ where: { artifactId_kind_provider_jobDescriptionHash_schemaVersion: where }, create: { ...where, userId: ctx.userId, applicationId: ctx.applicationId, artifactKind: "cover_letter", result: { ...r.result, mode, cacheKey: key } as object }, update: {} });
    return { ok: true, summary: `Cover Letter Score ${r.result.review.score}%, ${r.result.recommendations.length} recommendation(s). Reviewed by ${choice.label}.`, result: { checkId: row.id, usage: r.result.usage } };
  }
  return { ok: false, error: "Unknown intelligence task." };
}
