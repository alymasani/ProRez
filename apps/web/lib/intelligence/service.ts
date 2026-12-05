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
import { assessCandidate, type Regression } from "./impact";
import { latestAtsContext } from "./ats-context";
import { versionFormat, type FormatPreferences } from "../studio/format";
import { contextualAts, type AtsContext } from "./ats-context";
import { defaultFormat, formatKey, type FormatSettings } from "../studio/format";
import type { PrismaClient } from "../generated/prisma/client";
import { resumeContentChecks } from "../studio/ats";
import { contentHash, letterContentSchema, resumeContentSchema, type LetterContent, type ResumeContent } from "../studio/content";
import { blocking, guardLetter, guardResume } from "../studio/facts";
import { loadEvidence, type Evidence } from "../studio/master";
import type { JobContext } from "../studio/proposals";
import { createLetterVersion, createResumeVersion, loadJobContext, ownedLetter, ownedResume, planFollowUpReview, scheduleFollowUpReview, type FollowUpOutcome } from "../studio/service";
import { fail, type MutationResult } from "../mutations/result";
import { atsCompatibility, type AtsCompatibilityReport, type FileMeasurement } from "./ats-engine";
import { cacheKey, isIntelTag, providerTag } from "./cache";
import { INTEL_SCHEMA_VERSION, intelConfigFromEnv, isQualityMode, modelFor, type QualityMode } from "./config";
import { applyLetterRecommendations, applyRecommendations } from "./operations";
import type { LetterIntelResult, ResumeIntelResult } from "./pipeline";
import { layoutMetrics } from "./review";
import { compareLetterReviews, compareResumeReviews, type VersionComparison } from "./compare";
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
  pages: { count: number; target: number; basis: "measured" | "estimated"; fill: number; fillBasis: "measured" | "estimated"; fillStatus: string };
  error: string | null;
  applied: { fromVersionId: string; titles: string[]; recommendationIds?: string[]; reviewCheckId?: string } | null;
  defaultMode: QualityMode;
  /** The previous reviewed version vs. this one (null when no earlier version was reviewed). */
  comparison: VersionComparison | null;
  /** The queued/running review was scheduled automatically after an AI change (M12A). */
  autoReview: { trigger: string; queuedAt: string } | null;
}

const latest = <T extends { createdAt: Date }>(rows: T[]) => [...rows].sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())[0] ?? null;

function runState(runs: RunRow[], kind: string, artifactId: string): { state: AnalysisState | null; error: string | null; auto: { trigger: string; queuedAt: string } | null } {
  const run = runs.find((r) => r.task === "alignment" && (r.payload as { kind?: string; artifactId?: string } | null)?.kind === kind && (r.payload as { artifactId?: string }).artifactId === artifactId);
  if (!run) return { state: null, error: null, auto: null };
  const p = run.payload as { auto?: boolean; trigger?: string } | null;
  const auto = p?.auto ? { trigger: String(p.trigger ?? "auto"), queuedAt: run.createdAt.toISOString() } : null;
  if (run.status === "queued" || run.status === "running") return { state: "running", error: null, auto };
  if (run.status === "failed") return { state: "failed", error: run.errorMessage, auto };
  return { state: null, error: null, auto: null };
}

/** The review row to compare against: the review whose recommendations produced this version, else the nearest reviewed ancestor. */
function baselineRow(checks: CheckRow[], tag: "review" | "letter-review", ancestors: readonly { id: string; version: string | null }[], preferredCheckId: string | null): { row: CheckRow; version: string | null } | null {
  const reviews = checks.filter((c) => isIntelTag(c.provider, tag) && c.schemaVersion === INTEL_SCHEMA_VERSION);
  if (preferredCheckId) {
    const row = reviews.find((c) => c.id === preferredCheckId);
    if (row) return { row, version: ancestors.find((a) => a.id === row.artifactId)?.version ?? null };
  }
  for (const a of ancestors) {
    const row = latest(reviews.filter((c) => c.artifactId === a.id));
    if (row) return { row, version: a.version };
  }
  return null;
}

/** Why a stored review no longer matches today's inputs. */
function staleness(r: ResumeIntelResult | LetterIntelResult, now: { job: string; evidence: string; template?: string }): string | null {
  if (r.versions.job !== now.job) return "the job description changed";
  if (r.versions.evidence !== now.evidence) return "your master résumé changed";
  if ("template" in r.versions && now.template && r.versions.template !== now.template) return "the template or format changed";
  return "the analysis method was updated";
}

export function resumeIntelView(input: {
  resume: { id: string; parentId: string | null; parsed: ResumeContent; version?: string }; parentVersion: string | null; evidence: Evidence; job: JobContext; userId: string;
  /** Earlier versions in this version's parent chain, nearest first (for the comparison). */
  ancestors?: { id: string; version: string | null }[];
  /** Format the version is measured with (application format, or its approval snapshot). */
  format?: FormatSettings;
  /** M13A: the newest validated contextual interpretation for this job and evidence (null → ats-compat-v1). */
  atsContext?: AtsContext | null;
  checks: CheckRow[]; runs: RunRow[]; exportFile: { checks: { id: string; label: string; status: "pass" | "warn" | "fail"; detail: string }[]; pdfText?: string; pages: number } | null;
}): ResumeIntelView {
  const { resume, evidence, job } = input;
  const config = intelConfigFromEnv();
  const format = input.format ?? defaultFormat(templateOf(evidence));
  const template = formatKey(format);
  const documentHash = contentHash(resume.parsed);
  const own = input.checks.filter((c) => c.artifactId === resume.id && isIntelTag(c.provider, "review") && c.schemaVersion === INTEL_SCHEMA_VERSION);
  const row = latest(own);
  const stored = row ? (row.result as ResumeIntelResult & { cacheKey?: string; atsContextKey?: string | null }) : null;
  const expected = stored ? cacheKey({ userId: input.userId, kind: "review", documentHash, jobHash: job.hash, evidenceHash: evidence.hash, template, pageTarget: resume.parsed.pageLimit, model: stored.model, atsContextKey: stored.atsContextKey ?? null }) : null;
  const current = stored && stored.cacheKey === expected ? stored : null;
  const run = runState(input.runs, "intel_review", resume.id);
  let stale: ResumeIntelView["stale"] = null;
  if (stored && !current) stale = { result: stored, fromVersion: null, reason: staleness(stored, { job: job.hash, evidence: evidence.hash, template }) ?? "" };
  const ancestors = input.ancestors ?? (resume.parentId ? [{ id: resume.parentId, version: input.parentVersion }] : []);
  if (!stored) {
    // The nearest reviewed ancestor (an automatic review of an intermediate version may have been skipped).
    const prior = baselineRow(input.checks, "review", ancestors, null);
    if (prior) stale = { result: prior.row.result as ResumeIntelResult, fromVersion: prior.version, reason: "this version was edited after the review" };
  }
  const state: AnalysisState = run.state ?? (current ? "current" : stale ? "stale" : "missing");

  // Deterministic ATS: the review's rendered measurement when current, else the saved export, else structured content.
  const file: FileMeasurement | null = current
    ? null
    : input.exportFile?.pdfText ? { basis: "exported_file", text: input.exportFile.pdfText, pages: input.exportFile.pages, checks: input.exportFile.checks } : null;
  // Contextual ATS (M13A) when an interpretation exists for this job and evidence; deterministic otherwise.
  const atsInput = { content: resume.parsed, documentHash, job, evidence, file };
  const ats = current ? current.ats : input.atsContext ? contextualAts(atsInput, input.atsContext) : atsCompatibility(atsInput);
  const layout = current?.layout ?? layoutMetrics(resume.parsed, format, file ? file.pages : null);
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
  const applied = appliedRow ? (appliedRow.result as ResumeIntelView["applied"]) : null;
  const base = baselineRow(input.checks, "review", ancestors, (current as { previousCheckId?: string } | null)?.previousCheckId ?? applied?.reviewCheckId ?? null);
  const comparison = base ? compareResumeReviews({
    baseline: { versionId: base.row.artifactId, version: base.version, checkId: base.row.id, result: base.row.result as ResumeIntelResult },
    current: { versionId: resume.id, version: resume.version ?? null, state, result: current },
    weights: { ats: overall.weights.ats, hiring: overall.weights.hiring }, applied: applied?.titles ?? [],
  }) : null;
  return {
    checkId: current ? row!.id : null, state, review: current, stale, ats, overall, readiness: ready,
    pages: { count: layout.pages, target: resume.parsed.pageLimit, basis: layout.pagesBasis, fill: layout.fillOfLastPage, fillBasis: layout.fillBasis ?? "estimated", fillStatus: layout.fillStatus ?? "" },
    error: run.error, applied, defaultMode: config.defaultMode, comparison, autoReview: state === "running" || state === "failed" ? run.auto : null,
  };
}

export interface LetterIntelView {
  checkId: string | null; state: AnalysisState; review: LetterIntelResult | null; stale: { result: LetterIntelResult; reason: string } | null; error: string | null; defaultMode: QualityMode;
  applied: { fromVersionId: string; titles: string[] } | null; comparison: VersionComparison | null; autoReview: { trigger: string; queuedAt: string } | null;
}

export function letterIntelView(input: { format?: FormatSettings; letter: { id: string; parsed: LetterContent; version?: string }; resumeId: string | null; resumeHash: string | null; evidence: Evidence; job: JobContext; userId: string; checks: CheckRow[]; runs: RunRow[]; ancestors?: { id: string; version: string | null }[] }): LetterIntelView {
  const template = formatKey(input.format ?? defaultFormat(templateOf(input.evidence)));
  const own = input.checks.filter((c) => c.artifactId === input.letter.id && isIntelTag(c.provider, "letter-review") && c.schemaVersion === INTEL_SCHEMA_VERSION);
  const row = latest(own);
  const stored = row ? (row.result as LetterIntelResult & { cacheKey?: string }) : null;
  const expected = stored ? cacheKey({ userId: input.userId, kind: "letter-review", documentHash: contentHash(input.letter.parsed), jobHash: input.job.hash, evidenceHash: input.evidence.hash, template, pageTarget: 1, model: stored.model, relatedHash: stored.versions.resume === input.resumeId ? input.resumeHash : "other" }) : null;
  const current = stored && stored.cacheKey === expected ? stored : null;
  const run = runState(input.runs, "intel_letter_review", input.letter.id);
  const stale = stored && !current ? { result: stored, reason: stored.versions.resume !== input.resumeId ? "a different résumé version is selected" : staleness(stored, { job: input.job.hash, evidence: input.evidence.hash }) ?? "" } : null;
  const state: AnalysisState = run.state ?? (current ? "current" : stale ? "stale" : "missing");
  const appliedRow = latest(input.checks.filter((c) => c.artifactId === input.letter.id && isIntelTag(c.provider, "applied")));
  const applied = appliedRow ? (appliedRow.result as { fromVersionId: string; titles: string[]; reviewCheckId?: string }) : null;
  const base = baselineRow(input.checks, "letter-review", input.ancestors ?? [], (current as { previousCheckId?: string } | null)?.previousCheckId ?? applied?.reviewCheckId ?? null);
  const comparison = base ? compareLetterReviews({
    baseline: { versionId: base.row.artifactId, version: base.version, checkId: base.row.id, result: base.row.result as LetterIntelResult },
    current: { versionId: input.letter.id, version: input.letter.version ?? null, state, result: current }, applied: applied?.titles ?? [],
  }) : null;
  return { checkId: current ? row!.id : null, state, review: current, stale, error: run.error, defaultMode: intelConfigFromEnv().defaultMode, applied, comparison, autoReview: state === "running" || state === "failed" ? run.auto : null };
}

// ---------------------------------------------------------------------------
// Mutations
// ---------------------------------------------------------------------------

/** Why a stored review can no longer be applied to today's inputs (master records or posting changed), or null. */
function applyStaleness(result: { versions: { job: string; evidence: string } }, now: { job: string | null; evidence: string }): string | null {
  if (result.versions.evidence !== now.evidence) return "Your master résumé changed after this review, so its suggestions may no longer match your records. Nothing was changed; run the review again.";
  if (now.job && result.versions.job !== now.job) return "The job description changed after this review. Nothing was changed; run the review again.";
  return null;
}

type ApplyValue = { id: string; existing?: boolean; review?: FollowUpOutcome; regressions?: Regression[] };

/**
 * Applies reviewed recommendations as one new immutable version and, in the same
 * transaction, schedules one review of it (M12A). Serialized per review row
 * (FOR UPDATE), revalidated against TODAY's evidence and posting (M12F), and
 * idempotent: a repeated submission of the same selection returns the version
 * the first one created.
 */
export async function applyResumeRecommendationsAction(db: PrismaClient, userId: string, input: { checkId: string; recommendationIds: string[]; acceptRegressions?: boolean }): Promise<MutationResult<ApplyValue>> {
  const check = await db.documentCheck.findFirst({ where: { id: input.checkId, userId } });
  if (!check || !isIntelTag(check.provider, "review")) return fail("not_found", "This review is no longer available.");
  const parent = await ownedResume(db, userId, check.artifactId);
  if (!parent || !parent.applicationId || !parent.jobId) return fail("not_found", "The reviewed résumé version no longer exists.");
  const result = check.result as unknown as ResumeIntelResult & { mode?: string };
  if (result.versions.documentHash !== contentHash(parent.parsed)) return fail("version_conflict", "The reviewed version does not match its review; nothing was changed.");
  const recs = result.recommendations.filter((r) => input.recommendationIds.includes(r.id));
  if (recs.length !== input.recommendationIds.length) return fail("validation", "A selected recommendation does not belong to this review.");
  if (recs.some((r) => !r.autoApplicable)) return fail("validation", "A selected recommendation needs your confirmation or edits first; apply it by hand or revise it with AI.");
  const [job, evidence] = await Promise.all([loadJobContext(db, parent.jobId), loadEvidence(db, userId)]);
  const stale = applyStaleness(result, { job: job?.hash ?? null, evidence: evidence.hash });
  if (stale) return fail("version_conflict", stale);
  const applied = applyRecommendations(parent.parsed, result.recommendations, input.recommendationIds, { strict: true });
  if (!applied.ok) return fail("validation", applied.errors.join(" "));
  const parsed = resumeContentSchema.safeParse(applied.content);
  if (!parsed.success) return fail("validation", `The edit would make the résumé invalid (${parsed.error.issues[0]?.message}). Nothing was changed.`);
  // Fact guard again, against the records as they are now (not the review's snapshot).
  const before = new Set(guardResume(parent.parsed, evidence).map((i) => i.id));
  const added = blocking(guardResume(parsed.data, evidence)).filter((i) => !before.has(i.id));
  if (added.length) return fail("validation", `This change is no longer supported by your records: ${added.slice(0, 2).map((i) => `${i.location}: ${i.message}`).join(" ")} Nothing was changed.`);
  // M13E: one batched, deterministic check of the whole selection on a temporary copy (no model call).
  const atsContext = job ? await latestAtsContext(db, { userId, jobHash: job.hash, evidenceHash: evidence.hash }).catch(() => null) : null;
  const impact = job ? assessCandidate({ before: parent.parsed, after: parsed.data, evidence, job, context: atsContext, layout: versionFormat(evidence.letterPreferences as FormatPreferences, parent.applicationId, null), recommendations: recs }) : null;
  const material = impact?.regressions.filter((r) => r.severity === "material") ?? [];
  if (material.length && !input.acceptRegressions) {
    return fail("validation", `Predicted regressions (structured content, not yet measured): ${material.map((r) => r.message).join(" ")} Tick "Apply despite these regressions" to apply anyway, or change the selection. Nothing was changed.`, { fieldErrors: { regressions: material.map((r) => r.id).join(",") } });
  }
  const plan = await planFollowUpReview(db, userId, { kind: "resume", mode: isQualityMode(result.mode) ? result.mode : intelConfigFromEnv().defaultMode, trigger: input.recommendationIds.length > 1 ? "applied_recommendations" : "applied_recommendation", previousCheckId: check.id });
  const sortedIds = [...input.recommendationIds].sort();
  return db.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM document_checks WHERE id = ${check.id} FOR UPDATE`;
    const newest = await tx.resumeArtifact.findFirst({ where: { userId, applicationId: parent.applicationId! }, orderBy: { createdAt: "desc" }, select: { id: true, version: true } });
    if (newest && newest.id !== parent.id) {
      // A double submission of the same selection: hand back what the first one created.
      const prior = await tx.documentCheck.findFirst({ where: { userId, artifactId: newest.id, provider: providerTag("applied", check.id) }, select: { result: true } });
      const priorIds = ((prior?.result as { recommendationIds?: string[] } | null)?.recommendationIds ?? []).slice().sort();
      if (prior && JSON.stringify(priorIds) === JSON.stringify(sortedIds)) return { ok: true as const, value: { id: newest.id, existing: true } };
      return fail("version_conflict", `Version ${newest.version} was saved after this review; nothing was changed. Review the latest version first.`);
    }
    const created = await createResumeVersion(tx, { userId, applicationId: parent.applicationId!, jobId: parent.jobId!, content: parsed.data, source: "ai_proposal", parentId: parent.id, jobDescriptionHash: job?.hash ?? parent.jobDescriptionHash ?? "" });
    if (created.unchanged) return fail("validation", "These recommendations do not change the résumé.");
    await tx.documentCheck.create({ data: { userId, applicationId: parent.applicationId!, artifactKind: "resume", artifactId: created.id, kind: "alignment", provider: providerTag("applied", check.id), jobDescriptionHash: job?.hash ?? "", schemaVersion: INTEL_SCHEMA_VERSION, result: { fromVersionId: parent.id, reviewCheckId: check.id, recommendationIds: recs.map((r) => r.id), titles: recs.map((r) => r.title) } } });
    const review = await scheduleFollowUpReview(tx, { userId, applicationId: parent.applicationId!, artifactId: created.id, plan });
    return { ok: true as const, value: { id: created.id, review, regressions: impact?.regressions ?? [] } };
  });
}

/**
 * Targeted reversal of ONE applied recommendation (M12B): rebuilds the version
 * from its parent with the other recommendations of the same batch. Only
 * while that version is still the newest and unedited, so later edits can
 * never be corrupted; otherwise restore a version instead.
 */
export async function revertResumeRecommendationAction(db: PrismaClient, userId: string, input: { versionId: string; recommendationId: string }): Promise<MutationResult<{ id: string }>> {
  const version = await ownedResume(db, userId, input.versionId);
  if (!version?.applicationId || !version.jobId) return fail("not_found", "This version no longer exists.");
  const appliedRow = await db.documentCheck.findFirst({ where: { userId, artifactId: version.id, provider: { startsWith: "intel:applied:" } }, orderBy: { createdAt: "desc" } });
  const applied = appliedRow?.result as { fromVersionId?: string; reviewCheckId?: string; recommendationIds?: string[] } | null;
  if (!applied?.reviewCheckId || !applied.recommendationIds?.includes(input.recommendationId)) return fail("validation", "Only a change applied from a review can be reverted individually; restore the previous version instead.");
  const review = await db.documentCheck.findFirst({ where: { id: applied.reviewCheckId, userId } });
  const parent = applied.fromVersionId ? await ownedResume(db, userId, applied.fromVersionId) : null;
  if (!review || !parent) return fail("not_found", "The review or the version it changed no longer exists; restore a version instead.");
  const result = review.result as unknown as ResumeIntelResult;
  const keep = applied.recommendationIds.filter((id) => id !== input.recommendationId);
  // Reverting the only change is the parent's content again (as a new version, so history stays linear).
  const rebuilt = keep.length ? applyRecommendations(parent.parsed, result.recommendations, keep, { strict: true }) : { ok: true, content: parent.parsed, errors: [] };
  if (!rebuilt.ok) return fail("validation", `The remaining changes cannot be applied on their own (${rebuilt.errors.join(" ")}); restore the previous version instead.`);
  return db.$transaction(async (tx) => {
    const newest = await tx.resumeArtifact.findFirst({ where: { userId, applicationId: version.applicationId! }, orderBy: { createdAt: "desc" }, select: { id: true, version: true } });
    if (newest?.id !== version.id) return fail("version_conflict", `Version ${newest?.version} was saved after this one; reverting one change could undo later edits. Restore a version instead.`);
    const created = await createResumeVersion(tx, { userId, applicationId: version.applicationId!, jobId: version.jobId!, content: rebuilt.content, source: "manual", parentId: version.id, jobDescriptionHash: version.jobDescriptionHash ?? "" });
    if (!keep.length) return { ok: true as const, value: { id: created.id } };
    const kept = result.recommendations.filter((r) => keep.includes(r.id));
    const titles = kept.map((r) => r.title);
    await tx.documentCheck.create({ data: { userId, applicationId: version.applicationId!, artifactKind: "resume", artifactId: created.id, kind: "alignment", provider: providerTag("applied", review.id), jobDescriptionHash: review.jobDescriptionHash, schemaVersion: INTEL_SCHEMA_VERSION, result: { fromVersionId: parent.id, reviewCheckId: review.id, recommendationIds: kept.map((r) => r.id), titles, reverted: input.recommendationId } } });
    return { ok: true as const, value: { id: created.id } };
  });
}

export async function applyLetterRecommendationsAction(db: PrismaClient, userId: string, input: { checkId: string; recommendationIds: string[] }): Promise<MutationResult<ApplyValue>> {
  const check = await db.documentCheck.findFirst({ where: { id: input.checkId, userId } });
  if (!check || !isIntelTag(check.provider, "letter-review")) return fail("not_found", "This review is no longer available.");
  const parent = await ownedLetter(db, userId, check.artifactId);
  if (!parent || !parent.applicationId || !parent.jobId) return fail("not_found", "The reviewed letter no longer exists.");
  const result = check.result as unknown as LetterIntelResult & { mode?: string };
  if (result.versions.documentHash !== contentHash(parent.parsed)) return fail("version_conflict", "The reviewed letter does not match its review; nothing was changed.");
  const recs = result.recommendations.filter((r) => input.recommendationIds.includes(r.id));
  if (recs.length !== input.recommendationIds.length || recs.some((r) => !r.autoApplicable)) return fail("validation", "A selected recommendation cannot be applied automatically.");
  const [job, evidence] = await Promise.all([loadJobContext(db, parent.jobId), loadEvidence(db, userId)]);
  const stale = applyStaleness(result, { job: job?.hash ?? null, evidence: evidence.hash });
  if (stale) return fail("version_conflict", stale);
  const applied = applyLetterRecommendations(parent.parsed, result.recommendations, input.recommendationIds);
  if (!applied.ok) return fail("validation", applied.errors.join(" "));
  const parsed = letterContentSchema.safeParse(applied.content);
  if (!parsed.success) return fail("validation", "The edit would make the letter invalid. Nothing was changed.");
  if (job) {
    const jobRef = { title: job.title, company: job.company, text: job.description };
    const before = new Set(guardLetter(parent.parsed, evidence, jobRef).map((i) => i.id));
    const added = blocking(guardLetter(parsed.data, evidence, jobRef)).filter((i) => !before.has(i.id));
    if (added.length) return fail("validation", `This change is no longer supported by your records: ${added[0].location}: ${added[0].message} Nothing was changed.`);
  }
  const plan = await planFollowUpReview(db, userId, { kind: "cover_letter", mode: isQualityMode(result.mode) ? result.mode : intelConfigFromEnv().defaultMode, trigger: input.recommendationIds.length > 1 ? "applied_recommendations" : "applied_recommendation", previousCheckId: check.id, resumeVersionId: result.versions.resume });
  const sortedIds = [...input.recommendationIds].sort();
  return db.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM document_checks WHERE id = ${check.id} FOR UPDATE`;
    const newest = await tx.coverLetterArtifact.findFirst({ where: { userId, applicationId: parent.applicationId! }, orderBy: { createdAt: "desc" }, select: { id: true, version: true } });
    if (newest && newest.id !== parent.id) {
      const prior = await tx.documentCheck.findFirst({ where: { userId, artifactId: newest.id, provider: providerTag("applied", check.id) }, select: { result: true } });
      const priorIds = ((prior?.result as { recommendationIds?: string[] } | null)?.recommendationIds ?? []).slice().sort();
      if (prior && JSON.stringify(priorIds) === JSON.stringify(sortedIds)) return { ok: true as const, value: { id: newest.id, existing: true } };
      return fail("version_conflict", `Version ${newest.version} was saved after this review; nothing was changed.`);
    }
    const v = await createLetterVersion(tx, { userId, applicationId: parent.applicationId!, jobId: parent.jobId!, content: parsed.data, source: "ai", parentId: parent.id, jobDescriptionHash: job?.hash ?? parent.jobDescriptionHash ?? "" });
    if (v.unchanged) return fail("validation", "These recommendations do not change the letter.");
    await tx.documentCheck.create({ data: { userId, applicationId: parent.applicationId!, artifactKind: "cover_letter", artifactId: v.id, kind: "alignment", provider: providerTag("applied", check.id), jobDescriptionHash: job?.hash ?? "", schemaVersion: INTEL_SCHEMA_VERSION, result: { fromVersionId: parent.id, reviewCheckId: check.id, recommendationIds: recs.map((r) => r.id), titles: recs.map((r) => r.title) } } });
    const review = await scheduleFollowUpReview(tx, { userId, applicationId: parent.applicationId!, artifactId: v.id, plan });
    return { ok: true as const, value: { id: v.id, review } };
  });
}

/** The model a review will use (for labels before it runs). */
export const reviewModelLabel = (mode: QualityMode) => modelFor(mode, intelConfigFromEnv(), "hiringReview").label;
