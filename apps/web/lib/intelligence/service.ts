/**
 * Read model and mutations for Resume Intelligence 2.0 (server only).
 *
 * Read model: what the studio shows for the selected résumé / letter version.
 * A stored review is "current" only if its cache key, recomputed from today's
 * inputs (same document, job, evidence, template, page target, prompt, rubric
 * and model), equals the stored key; anything else is "stale" and is never
 * combined into a score. Deterministic ATS results are recomputed on load.
 *
 * Mutations: applying recommendations creates a new immutable version (the
 * previous one is untouched, so undo = restore), only from the latest version,
 * only with recommendations from a review of that exact version.
 */
import type { PrismaClient } from "../generated/prisma/client";
import { resumeContentChecks } from "../studio/ats";
import { contentHash, letterContentSchema, resumeContentSchema, type LetterContent, type ResumeContent } from "../studio/content";
import { guardResume } from "../studio/facts";
import type { Evidence } from "../studio/master";
import type { JobContext } from "../studio/proposals";
import { createLetterVersion, createResumeVersion, loadJobContext, ownedLetter, ownedResume } from "../studio/service";
import { fail, type MutationResult } from "../mutations/result";
import { atsCompatibility, type AtsCompatibilityReport, type FileMeasurement } from "./ats-engine";
import { cacheKey, isIntelTag, providerTag } from "./cache";
import { INTEL_SCHEMA_VERSION, intelConfigFromEnv, modelFor, type QualityMode } from "./config";
import { applyLetterRecommendations, applyRecommendations } from "./operations";
import type { LetterIntelResult, ResumeIntelResult } from "./pipeline";
import { layoutMetrics } from "./review";
import { overallScore, readiness, type AnalysisState, type OverallScore, type Readiness } from "./scoring";
import { templateOf } from "./tasks";

interface CheckRow { id: string; artifactId: string; provider: string; schemaVersion: number; createdAt: Date; result: unknown }
interface RunRow { task: string | null; status: string; payload: unknown; errorMessage: string | null; createdAt: Date }

export interface ResumeIntelView {
  checkId: string | null;
  state: AnalysisState;
  review: ResumeIntelResult | null;
  stale: { result: ResumeIntelResult; fromVersion: string | null; reason: string } | null;
  ats: AtsCompatibilityReport;
  overall: OverallScore;
  readiness: Readiness;
  pages: { count: number; target: number; basis: "measured" | "estimated" };
  error: string | null;
  applied: { fromVersionId: string; titles: string[] } | null;
  defaultMode: QualityMode;
}

const latest = <T extends { createdAt: Date }>(rows: T[]) => [...rows].sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())[0] ?? null;

function runState(runs: RunRow[], kind: string, artifactId: string): { state: AnalysisState | null; error: string | null } {
  const run = runs.find((r) => r.task === "alignment" && (r.payload as { kind?: string; artifactId?: string } | null)?.kind === kind && (r.payload as { artifactId?: string }).artifactId === artifactId);
  if (!run) return { state: null, error: null };
  if (run.status === "queued" || run.status === "running") return { state: "running", error: null };
  if (run.status === "failed") return { state: "failed", error: run.errorMessage };
  return { state: null, error: null };
}

/** Why a stored review no longer matches today's inputs. */
function staleness(r: ResumeIntelResult | LetterIntelResult, now: { job: string; evidence: string; template?: string }): string | null {
  if (r.versions.job !== now.job) return "the job description changed";
  if (r.versions.evidence !== now.evidence) return "your master résumé changed";
  if ("template" in r.versions && now.template && r.versions.template !== now.template) return "the template changed";
  return "the analysis method was updated";
}

export function resumeIntelView(input: {
  resume: { id: string; parentId: string | null; parsed: ResumeContent }; parentVersion: string | null; evidence: Evidence; job: JobContext; userId: string;
  checks: CheckRow[]; runs: RunRow[]; exportFile: { checks: { id: string; label: string; status: "pass" | "warn" | "fail"; detail: string }[]; pdfText?: string; pages: number } | null;
}): ResumeIntelView {
  const { resume, evidence, job } = input;
  const config = intelConfigFromEnv();
  const template = templateOf(evidence);
  const documentHash = contentHash(resume.parsed);
  const own = input.checks.filter((c) => c.artifactId === resume.id && isIntelTag(c.provider, "review") && c.schemaVersion === INTEL_SCHEMA_VERSION);
  const row = latest(own);
  const stored = row ? (row.result as ResumeIntelResult & { cacheKey?: string }) : null;
  const expected = stored ? cacheKey({ userId: input.userId, kind: "review", documentHash, jobHash: job.hash, evidenceHash: evidence.hash, template, pageTarget: resume.parsed.pageLimit, model: stored.model }) : null;
  const current = stored && stored.cacheKey === expected ? stored : null;
  const run = runState(input.runs, "intel_review", resume.id);
  let stale: ResumeIntelView["stale"] = null;
  if (stored && !current) stale = { result: stored, fromVersion: null, reason: staleness(stored, { job: job.hash, evidence: evidence.hash, template }) ?? "" };
  if (!stored && resume.parentId) {
    const parentRow = latest(input.checks.filter((c) => c.artifactId === resume.parentId && isIntelTag(c.provider, "review") && c.schemaVersion === INTEL_SCHEMA_VERSION));
    if (parentRow) stale = { result: parentRow.result as ResumeIntelResult, fromVersion: input.parentVersion, reason: "this version was edited after the review" };
  }
  const state: AnalysisState = run.state ?? (current ? "current" : stale ? "stale" : "missing");

  // Deterministic ATS: the review's rendered measurement when current, else the saved export, else structured content.
  const file: FileMeasurement | null = current
    ? null
    : input.exportFile?.pdfText ? { basis: "exported_file", text: input.exportFile.pdfText, pages: input.exportFile.pages, checks: input.exportFile.checks } : null;
  const ats = current ? current.ats : atsCompatibility({ content: resume.parsed, documentHash, job, evidence, file });
  const layout = current?.layout ?? layoutMetrics(resume.parsed, template, file ? file.pages : null);
  const overall = overallScore({ score: ats.score, state: "current" }, { score: current?.hiring.score ?? null, state: current ? "current" : state === "running" ? "running" : state === "failed" ? "failed" : stale ? "stale" : "missing" });
  const guard = guardResume(resume.parsed, evidence);
  const parsingChecks = ats.checks.filter((c) => c.group === "parsing" && c.status !== "unavailable");
  const exportChecks = input.exportFile?.checks ?? [];
  const ready = readiness({
    structureFailures: resumeContentChecks(resume.parsed).filter((c) => c.status === "fail").map((c) => `${c.label}: ${c.detail}`),
    parsing: !parsingChecks.length ? { status: "unavailable", detail: "Run the review or export to measure text extraction." } : parsingChecks.some((c) => c.status === "fail") ? { status: "fail", detail: parsingChecks.filter((c) => c.status === "fail").map((c) => c.label).join(", ") } : parsingChecks.some((c) => c.status === "warn") ? { status: "warn", detail: parsingChecks.filter((c) => c.status === "warn").map((c) => `${c.label}: ${c.detail}`).join(" ") } : { status: "pass", detail: `${parsingChecks.length} extraction checks passed (${ats.basis.replace("_", " ")}).` },
    pages: { count: layout.pages, target: resume.parsed.pageLimit, basis: layout.pagesBasis },
    exportIntegrity: !exportChecks.length ? { status: "unavailable", detail: "Not exported yet (export runs after approval)." } : exportChecks.some((c) => c.status === "fail") ? { status: "fail", detail: exportChecks.filter((c) => c.status === "fail").map((c) => c.label).join(", ") } : { status: "pass", detail: "PDF and DOCX passed export checks." },
    blockingClaims: guard.filter((i) => i.severity === "blocking").length, acknowledgedClaims: 0,
    contradictions: [],
    pendingConfirmations: guard.filter((i) => i.kind === "needs_verification").slice(0, 3).map((i) => `${i.location}: ${i.message}`),
    analysis: { ats: "current", hiring: overall.status === "complete" ? "current" : state },
    mandatoryGaps: ats.genuineGaps.filter((g) => g.importance === "required").map((g) => g.text),
  });
  const appliedRow = latest(input.checks.filter((c) => c.artifactId === resume.id && isIntelTag(c.provider, "applied")));
  const applied = appliedRow ? (appliedRow.result as { fromVersionId: string; titles: string[] }) : null;
  return {
    checkId: current ? row!.id : null, state, review: current, stale, ats, overall, readiness: ready,
    pages: { count: layout.pages, target: resume.parsed.pageLimit, basis: layout.pagesBasis }, error: run.error, applied, defaultMode: config.defaultMode,
  };
}

export interface LetterIntelView { checkId: string | null; state: AnalysisState; review: LetterIntelResult | null; stale: { result: LetterIntelResult; reason: string } | null; error: string | null; defaultMode: QualityMode }

export function letterIntelView(input: { letter: { id: string; parsed: LetterContent }; resumeId: string | null; resumeHash: string | null; evidence: Evidence; job: JobContext; userId: string; checks: CheckRow[]; runs: RunRow[] }): LetterIntelView {
  const template = templateOf(input.evidence);
  const own = input.checks.filter((c) => c.artifactId === input.letter.id && isIntelTag(c.provider, "letter-review") && c.schemaVersion === INTEL_SCHEMA_VERSION);
  const row = latest(own);
  const stored = row ? (row.result as LetterIntelResult & { cacheKey?: string }) : null;
  const expected = stored ? cacheKey({ userId: input.userId, kind: "letter-review", documentHash: contentHash(input.letter.parsed), jobHash: input.job.hash, evidenceHash: input.evidence.hash, template, pageTarget: 1, model: stored.model, relatedHash: stored.versions.resume === input.resumeId ? input.resumeHash : "other" }) : null;
  const current = stored && stored.cacheKey === expected ? stored : null;
  const run = runState(input.runs, "intel_letter_review", input.letter.id);
  const stale = stored && !current ? { result: stored, reason: stored.versions.resume !== input.resumeId ? "a different résumé version is selected" : staleness(stored, { job: input.job.hash, evidence: input.evidence.hash }) ?? "" } : null;
  return { checkId: current ? row!.id : null, state: run.state ?? (current ? "current" : stale ? "stale" : "missing"), review: current, stale, error: run.error, defaultMode: intelConfigFromEnv().defaultMode };
}

// ---------------------------------------------------------------------------
// Mutations
// ---------------------------------------------------------------------------

export async function applyResumeRecommendationsAction(db: PrismaClient, userId: string, input: { checkId: string; recommendationIds: string[] }): Promise<MutationResult<{ id: string }>> {
  const check = await db.documentCheck.findFirst({ where: { id: input.checkId, userId } });
  if (!check || !isIntelTag(check.provider, "review")) return fail("not_found", "This review is no longer available.");
  const parent = await ownedResume(db, userId, check.artifactId);
  if (!parent || !parent.applicationId || !parent.jobId) return fail("not_found", "The reviewed résumé version no longer exists.");
  const newest = await db.resumeArtifact.findFirst({ where: { userId, applicationId: parent.applicationId }, orderBy: { createdAt: "desc" }, select: { id: true, version: true } });
  if (newest && newest.id !== parent.id) return fail("version_conflict", `Version ${newest.version} was saved after this review; nothing was changed. Review the latest version first.`);
  const result = check.result as unknown as ResumeIntelResult;
  if (result.versions.documentHash !== contentHash(parent.parsed)) return fail("version_conflict", "The reviewed version does not match its review; nothing was changed.");
  const recs = result.recommendations.filter((r) => input.recommendationIds.includes(r.id));
  if (recs.length !== input.recommendationIds.length) return fail("validation", "A selected recommendation does not belong to this review.");
  if (recs.some((r) => !r.autoApplicable)) return fail("validation", "A selected recommendation needs your confirmation or edits first; apply it by hand or revise it with AI.");
  const applied = applyRecommendations(parent.parsed, result.recommendations, input.recommendationIds, { strict: true });
  if (!applied.ok) return fail("validation", applied.errors.join(" "));
  const parsed = resumeContentSchema.safeParse(applied.content);
  if (!parsed.success) return fail("validation", `The edit would make the résumé invalid (${parsed.error.issues[0]?.message}). Nothing was changed.`);
  const job = await loadJobContext(db, parent.jobId);
  const v = await db.$transaction(async (tx) => {
    const created = await createResumeVersion(tx, { userId, applicationId: parent.applicationId!, jobId: parent.jobId!, content: parsed.data, source: "ai_proposal", parentId: parent.id, jobDescriptionHash: job?.hash ?? parent.jobDescriptionHash ?? "" });
    await tx.documentCheck.create({ data: { userId, applicationId: parent.applicationId!, artifactKind: "resume", artifactId: created.id, kind: "alignment", provider: providerTag("applied", check.id), jobDescriptionHash: job?.hash ?? "", schemaVersion: INTEL_SCHEMA_VERSION, result: { fromVersionId: parent.id, reviewCheckId: check.id, recommendationIds: input.recommendationIds, titles: recs.map((r) => r.title) } } });
    return created;
  });
  return { ok: true, value: { id: v.id } };
}

export async function applyLetterRecommendationsAction(db: PrismaClient, userId: string, input: { checkId: string; recommendationIds: string[] }): Promise<MutationResult<{ id: string }>> {
  const check = await db.documentCheck.findFirst({ where: { id: input.checkId, userId } });
  if (!check || !isIntelTag(check.provider, "letter-review")) return fail("not_found", "This review is no longer available.");
  const parent = await ownedLetter(db, userId, check.artifactId);
  if (!parent || !parent.applicationId || !parent.jobId) return fail("not_found", "The reviewed letter no longer exists.");
  const newest = await db.coverLetterArtifact.findFirst({ where: { userId, applicationId: parent.applicationId }, orderBy: { createdAt: "desc" }, select: { id: true, version: true } });
  if (newest && newest.id !== parent.id) return fail("version_conflict", `Version ${newest.version} was saved after this review; nothing was changed.`);
  const result = check.result as unknown as LetterIntelResult;
  const recs = result.recommendations.filter((r) => input.recommendationIds.includes(r.id));
  if (recs.length !== input.recommendationIds.length || recs.some((r) => !r.autoApplicable)) return fail("validation", "A selected recommendation cannot be applied automatically.");
  const applied = applyLetterRecommendations(parent.parsed, result.recommendations, input.recommendationIds);
  if (!applied.ok) return fail("validation", applied.errors.join(" "));
  const parsed = letterContentSchema.safeParse(applied.content);
  if (!parsed.success) return fail("validation", "The edit would make the letter invalid. Nothing was changed.");
  const job = await loadJobContext(db, parent.jobId);
  const v = await createLetterVersion(db, { userId, applicationId: parent.applicationId, jobId: parent.jobId, content: parsed.data, source: "ai", parentId: parent.id, jobDescriptionHash: job?.hash ?? parent.jobDescriptionHash ?? "" });
  return { ok: true, value: { id: v.id } };
}

/** The model a review will use (for labels before it runs). */
export const reviewModelLabel = (mode: QualityMode) => modelFor(mode, intelConfigFromEnv(), "hiringReview").label;
