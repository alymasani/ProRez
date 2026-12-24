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
import type { QualityGateReport } from "./resume-quality";
import { assessCandidate, type Regression } from "./impact";
import { latestAtsContext } from "./ats-context";
import { versionFormat, type FormatPreferences } from "../studio/format";
import { contextualAts, type AtsContext } from "./ats-context";
import { defaultFormat, formatKey, type FormatSettings } from "../studio/format";
import type { PrismaClient } from "../generated/prisma/client";
import { resumeContentChecks } from "../studio/ats";
import { contentHash, letterContentSchema, resumeContentSchema, type LetterContent, type ResumeContent } from "../studio/content";
import { blocking, guardLetter, guardResume, newIssues } from "../studio/facts";
import { loadEvidence, type Evidence } from "../studio/master";
import { applyTargetedPresentationRules } from "../studio/presentation";
import { unifyProjectFormat } from "../studio/project-format";
import { usefulSuggestions } from "./suggestions";
import type { JobContext } from "../studio/proposals";
import { createLetterVersion, createResumeVersion, loadJobContext, ownedLetter, ownedResume, planFollowUpReview, scheduleFollowUpReview, type FollowUpOutcome } from "../studio/service";
import { fail, type MutationResult } from "../mutations/result";
import { atsCompatibility, rescoredAts, type AtsCompatibilityReport, type DeterministicAts, type FileMeasurement } from "./ats-engine";
import { cacheKey, isIntelTag, providerTag } from "./cache";
import { letterSettings } from "../studio/letter-settings";
import { ATS_GOAL, critiqueModeFromEnv, engineSpec, LETTER_VERSIONS, letterReviewFromEnv, letterRubric, INTEL_SCHEMA_VERSION, QUALIFICATION_RUBRIC, QUALITY_MODES, intelConfigFromEnv, isQualityMode, modeLabel, modelFor, operationModels, reviewEngineFromEnv, type CritiqueMode, type ModelChoice, type QualityMode, type ReviewEngine } from "./config";
import { INTEL_LETTER_CONTRACT, reviewContract } from "../studio/protocol";
import { applyLetterRecommendations, applyRecommendations } from "./operations";
import type { LetterIntelResult, ResumeIntelResult } from "./pipeline";
import { layoutMetrics, type LayoutMetrics } from "./review";
import { compareLetterReviews, compareResumeReviews, type VersionComparison } from "./compare";
import { evidenceUtilization, type EvidenceUtilizationDiagnostic } from "./coverage";
import { atsReadinessPolicy, blockingConditions, forceVerdict, overallScore, overallScoreV2, qualificationRisks, readiness, submissionState, type AnalysisState, type AtsReadinessPolicyResult, type BlockingCondition, type OverallScore, type QualificationRisk, type Readiness } from "./scoring";
import { atsReportV3, atsVersionFor, type ContextualQualificationV2, type ContextualReportV2, type FileCompatibility, type QualificationMatch } from "./ats-context";
import type { ReviewVerdict, SkillGap } from "./review";
import { templateOf } from "./tasks";

interface CheckRow { id: string; artifactId: string; provider: string; schemaVersion: number; createdAt: Date; result: unknown }
interface RunRow {
  id?: string;
  task: string | null;
  status: string;
  payload: unknown;
  result?: unknown;
  summary?: string | null;
  errorMessage: string | null;
  createdAt: Date;
  finishedAt?: Date | null;
}

export type ReviewRunStatus = "queued" | "running" | "succeeded" | "failed" | "cancelled" | "skipped";

export interface ReviewRunSummary {
  id: string | null;
  status: ReviewRunStatus;
  createdAt: string;
  finishedAt: string | null;
  summary: string | null;
  error: string | null;
  auto: boolean;
  trigger: string | null;
  skippedReason: string | null;
  supersededBy: string | null;
  checkId: string | null;
  cached: boolean;
  formatKey: string | null;
  workerBuild: string | null;
  workerProtocol: number | null;
  /** Configured model choice requested when this run was enqueued (LIVE-08). */
  requestedModel: ModelChoice | null;
  /** Recorded execution attribution upon completion (LIVE-08). */
  execution: {
    provider: string | null;
    model: string | null;
    effort: string | null;
    modelVerified: boolean;
    fallback: { from: string; to: string; reason: string } | null;
    atsModel: string | null;
  } | null;
}

export type StaleCode =
  | "incompatible_engine"
  | "document_changed"
  | "job_changed"
  | "evidence_changed"
  | "format_changed"
  | "page_target_changed"
  | "context_changed"
  | "resume_changed"
  | "edited_since_review"
  | "missing_result"
  | "method_updated";

export interface ResumeIntelView {
  checkId: string | null;
  state: AnalysisState;
  review: ResumeIntelResult | null;
  stale: { result: ResumeIntelResult; fromVersion: string | null; reason: string; code?: StaleCode; detail?: string } | null;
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
  /** Latest review task run for this exact version, with distinct queued/running/cancelled/skipped/failed/succeeded state (LIVE-06). */
  run: ReviewRunSummary | null;
  /** Present when the latest review run succeeded yet no compatible result exists for this version (LIVE-03/06). */
  runIssue: { code: StaleCode; message: string } | null;
  /** Per-mode configured labels and models for this view's operations (honors env overrides, LIVE-08). */
  modeLabels: Record<QualityMode, string>;
  configuredModels: Record<QualityMode, ReturnType<typeof operationModels>>;
  /** Review engine v3 only (M17 S4–S7): qualification match vs file compatibility, blocking conditions, verdict, gaps. */
  v3?: {
    critique: CritiqueMode;
    qualification: QualificationMatch;
    fileCompatibility: FileCompatibility;
    blocking: BlockingCondition[];
    risks: QualificationRisk[];
    verdict: ReviewVerdict | null;
    gaps: SkillGap[];
    utilization?: EvidenceUtilizationDiagnostic | null;
    readinessPolicy?: AtsReadinessPolicyResult | null;
    /** Résumé quality gate report stored with this review (PROREZ_RESUME_QUALITY_GATE; absent when off). */
    qualityGate?: QualityGateView | null;
    /** Deterministic ATS (ats-compat-v1): stored with the review when current, else computed for this version (0 calls). */
    deterministicAts?: { score: number | null; basis: string; /** The owner's minimum for this score. */ min: number; /** The score stored with the review, when today's matching gives another. */ rescoredFrom?: number | null } | null;
  };
}

/** What the Studio and Quick Apply show of a quality-gate report (lib/intelligence/resume-quality.ts). */
export type QualityGateView = Pick<QualityGateReport, "status" | "stopReason" | "kept" | "modelCalls" | "thresholds" | "passes" | "limiting" | "final" | "initial"> & { version?: string; unavoidableOmissions?: QualityGateReport["unavoidableOmissions"]; optimizedFrom?: { id: string; version: string | null } | null };

const sortNewest = <T extends { createdAt: Date }>(rows: readonly T[]) => [...rows].sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
const latest = <T extends { createdAt: Date }>(rows: readonly T[]) => sortNewest(rows)[0] ?? null;

type StoredResumeIntel = ResumeIntelResult & { cacheKey?: string; atsContextKey?: string | null; contract?: string; formatKey?: string; previousCheckId?: string; engine?: ReviewEngine; critique?: CritiqueMode; qualification?: QualificationMatch; fileCompatibility?: FileCompatibility; gaps?: SkillGap[]; qualityGate?: QualityGateView };
type StoredLetterIntel = LetterIntelResult & { cacheKey?: string; contract?: string; formatKey?: string; previousCheckId?: string };

function isValidResumeIntel(value: unknown): value is StoredResumeIntel {
  if (!value || typeof value !== "object") return false;
  const r = value as Partial<StoredResumeIntel>;
  return !!(
    r.versions &&
    typeof r.versions.documentHash === "string" &&
    typeof r.versions.job === "string" &&
    typeof r.versions.evidence === "string" &&
    r.model &&
    typeof r.model.model === "string" &&
    typeof r.model.provider === "string" &&
    r.hiring &&
    typeof r.hiring.score === "number" &&
    r.hiring.rubric &&
    typeof r.hiring.rubric.id === "string" &&
    r.ats &&
    typeof r.ats === "object" &&
    Array.isArray(r.recommendations)
  );
}

function isValidLetterIntel(value: unknown): value is StoredLetterIntel {
  if (!value || typeof value !== "object") return false;
  const r = value as Partial<StoredLetterIntel>;
  return !!(
    r.versions &&
    typeof r.versions.documentHash === "string" &&
    typeof r.versions.job === "string" &&
    typeof r.versions.evidence === "string" &&
    r.model &&
    typeof r.model.model === "string" &&
    typeof r.model.provider === "string" &&
    r.review &&
    typeof r.review.score === "number" &&
    r.review.rubric &&
    typeof r.review.rubric.id === "string" &&
    Array.isArray(r.recommendations)
  );
}

function runState(runs: RunRow[], kind: string, artifactId: string): {
  state: AnalysisState | null;
  error: string | null;
  auto: { trigger: string; queuedAt: string } | null;
  summary: ReviewRunSummary | null;
} {
  const matching = sortNewest(
    runs.filter((r) => r.task === "alignment" && (r.payload as { kind?: string; artifactId?: string } | null)?.kind === kind && (r.payload as { artifactId?: string }).artifactId === artifactId),
  );
  const run = matching[0];
  if (!run) return { state: null, error: null, auto: null, summary: null };
  const p = run.payload as { auto?: boolean; trigger?: string; formatKey?: string; mode?: unknown; requestedModel?: ModelChoice } | null;
  const res = run.result as {
    skipped?: string;
    supersededBy?: string;
    checkId?: string;
    cached?: boolean;
    formatKey?: string;
    workerBuild?: string;
    workerProtocol?: number;
    usage?: { provider?: string; model?: string | null; effort?: string | null; modelVerified?: boolean; fallback?: { from: string; to: string; reason: string } | null };
    execution?: { provider?: string | null; model?: string | null; effort?: string | null; modelVerified?: boolean; fallback?: { from: string; to: string; reason: string } | null; atsModel?: string | null };
  } | null;
  const cfg = intelConfigFromEnv();
  const mode = isQualityMode(p?.mode) ? p.mode : cfg.defaultMode;
  const op = kind === "intel_letter_review" ? "letterReview" : "hiringReview";
  const requestedModel = p?.requestedModel ?? modelFor(mode, cfg, op);
  const execRaw = res?.execution ?? (res?.usage ? { provider: res.usage.provider ?? null, model: res.usage.model ?? null, effort: res.usage.effort ?? null, modelVerified: Boolean(res.usage.modelVerified), fallback: res.usage.fallback ?? null, atsModel: null } : null);
  const auto = p?.auto ? { trigger: String(p.trigger ?? "auto"), queuedAt: run.createdAt.toISOString() } : null;
  const status: ReviewRunStatus =
    run.status === "queued" ? "queued"
      : run.status === "running" ? "running"
        : run.status === "failed" ? "failed"
          : run.status === "cancelled" ? "cancelled"
            : run.status === "succeeded" && res?.skipped ? "skipped"
              : "succeeded";
  const summary: ReviewRunSummary = {
    id: run.id ?? null,
    status,
    createdAt: run.createdAt.toISOString(),
    finishedAt: run.finishedAt ? run.finishedAt.toISOString() : null,
    summary: run.summary ?? null,
    error: run.errorMessage ?? null,
    auto: Boolean(p?.auto),
    trigger: p?.auto ? String(p.trigger ?? "auto") : null,
    skippedReason: res?.skipped ?? null,
    supersededBy: res?.supersededBy ?? null,
    checkId: res?.checkId ?? null,
    cached: Boolean(res?.cached),
    formatKey: res?.formatKey ?? p?.formatKey ?? null,
    workerBuild: res?.workerBuild ?? null,
    workerProtocol: typeof res?.workerProtocol === "number" ? res.workerProtocol : null,
    requestedModel,
    execution: execRaw ? {
      provider: execRaw.provider ?? null,
      model: execRaw.model ?? null,
      effort: execRaw.effort ?? null,
      modelVerified: Boolean(execRaw.modelVerified),
      fallback: execRaw.fallback ?? null,
      atsModel: execRaw.atsModel ?? null,
    } : null,
  };
  if (run.status === "queued" || run.status === "running") return { state: "running", error: null, auto, summary };
  if (run.status === "failed") return { state: "failed", error: run.errorMessage, auto, summary };
  return { state: null, error: null, auto: null, summary };
}

/** The review row to compare against: the review whose recommendations produced this version, else the nearest reviewed ancestor. */
function baselineRow(checks: CheckRow[], tag: "review" | "letter-review", ancestors: readonly { id: string; version: string | null }[], preferredCheckId: string | null): { row: CheckRow; version: string | null } | null {
  const valid = tag === "review" ? isValidResumeIntel : isValidLetterIntel;
  const reviews = checks.filter((c) => isIntelTag(c.provider, tag) && c.schemaVersion === INTEL_SCHEMA_VERSION && valid(c.result));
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

/** Why a stored review no longer matches today's inputs (engine/rubric checked before format so legacy worker outputs are diagnosed accurately, LIVE-03). */
export function diagnoseStaleness(
  r: StoredResumeIntel | StoredLetterIntel,
  now: {
    kind: "resume" | "cover_letter";
    documentHash: string;
    job: string;
    evidence: string;
    template?: string;
    pageTarget?: number;
    resumeId?: string | null;
    /** CL4: when both sides know the résumé content hash, an identical résumé under another version id is not a change. */
    resumeHash?: string | null;
    atsContextKey?: string | null;
  },
): { code: StaleCode; reason: string; detail: string } {
  if (now.kind === "resume") {
    const rr = r as StoredResumeIntel;
    const spec = engineSpec();
    const expectedPrompt = spec.hiringPrompt;
    const expectedRubric = spec.hiring.id;
    const promptMismatch = rr.versions.prompt !== expectedPrompt;
    const rubricMismatch = rr.hiring.rubric.id !== expectedRubric;
    const contractMismatch = Boolean(rr.contract && rr.contract !== reviewContract(spec.engine));
    if (promptMismatch || rubricMismatch || contractMismatch) {
      return {
        code: "incompatible_engine",
        reason: "an older review engine or rubric produced this review",
        detail: `This review used ${rr.versions.prompt} / ${rr.hiring.rubric.id}${rr.contract ? ` (${rr.contract})` : ""}, but the current app requires ${expectedPrompt} / ${expectedRubric}. Make sure only the current background worker is running, then click Re-run review.`,
      };
    }
  } else {
    const lr = r as StoredLetterIntel;
    // The active letter reviewer (CL-B = v2), the same selection the compatibility check uses.
    const reviewVersion = letterReviewFromEnv();
    const expectedPrompt = LETTER_VERSIONS[reviewVersion].review;
    const expectedRubric = letterRubric(reviewVersion).id;
    const promptMismatch = lr.versions.prompt !== expectedPrompt;
    const rubricMismatch = lr.review.rubric.id !== expectedRubric;
    const contractMismatch = Boolean(lr.contract && lr.contract !== INTEL_LETTER_CONTRACT);
    if (promptMismatch || rubricMismatch || contractMismatch) {
      return {
        code: "incompatible_engine",
        reason: "an older review engine or rubric produced this review",
        detail: `This review used ${lr.versions.prompt} / ${lr.review.rubric.id}${lr.contract ? ` (${lr.contract})` : ""}, but the current app requires ${expectedPrompt} / ${expectedRubric}. Make sure only the current background worker is running, then re-run the review.`,
      };
    }
  }
  if (r.versions.documentHash !== now.documentHash) {
    return {
      code: "document_changed",
      reason: "the document content changed",
      detail: "The saved text of this version differs from the reviewed snapshot. Run the review again for current scores.",
    };
  }
  if (r.versions.job !== now.job) {
    return {
      code: "job_changed",
      reason: "the job description changed",
      detail: "The job posting was updated after this review completed. Re-run the review to score against the current description.",
    };
  }
  if (r.versions.evidence !== now.evidence) {
    return {
      code: "evidence_changed",
      reason: "your master résumé changed",
      detail: "Your verified master records were updated after this review completed. Re-run the review to refresh factual and gap checks.",
    };
  }
  const sameResumeContent = "resumeHash" in r.versions && r.versions.resumeHash !== undefined && now.resumeHash !== undefined && r.versions.resumeHash === now.resumeHash;
  if (now.kind === "cover_letter" && "resume" in r.versions && now.resumeId !== undefined && r.versions.resume !== now.resumeId && !sameResumeContent) {
    return {
      code: "resume_changed",
      reason: "a different résumé version is selected",
      detail: "This cover letter was reviewed against a different résumé version. Re-run the letter review to verify consistency with the current résumé.",
    };
  }
  if ("template" in r.versions && now.template && r.versions.template !== now.template) {
    return {
      code: "format_changed",
      reason: "the template or format changed",
      detail: `This review measured format "${r.versions.template}", while the current format is "${now.template}". Switch back to reuse the cached review, or re-run for the new layout.`,
    };
  }
  if (now.kind === "resume" && now.pageTarget != null) {
    const rr = r as StoredResumeIntel;
    if (rr.layout && rr.layout.pageTarget !== now.pageTarget) {
      return {
        code: "page_target_changed",
        reason: "the page target changed",
        detail: `This review targeted ${rr.layout.pageTarget} page(s), while this version targets ${now.pageTarget} page(s). Re-run the review to measure fit for the new target.`,
      };
    }
  }
  if (now.kind === "resume" && now.atsContextKey) {
    const rr = r as StoredResumeIntel;
    if (rr.atsContextKey && rr.atsContextKey !== now.atsContextKey) {
      return {
        code: "context_changed",
        reason: "the contextual ATS interpretation changed",
        detail: "The contextual qualification interpretation was updated after this review. Re-run the review for aligned ATS and hiring scores.",
      };
    }
  }
  return {
    code: "method_updated",
    reason: "the analysis method or model configuration was updated",
    detail: "This review's cache signature no longer matches the current scoring configuration. Re-run the review for current results.",
  };
}

/** Newest rendered-PDF layout measured for this exact document hash, format and page target (any review row). */
export function priorMeasuredLayout(checks: CheckRow[], documentHash: string, template: string, pageTarget: number): LayoutMetrics | null {
  for (const c of sortNewest(checks.filter((x) => isIntelTag(x.provider, "review") && isValidResumeIntel(x.result)))) {
    const r = c.result as StoredResumeIntel;
    if (r.versions?.documentHash === documentHash && r.versions.template === template && r.versions.pageTarget === pageTarget && r.layout?.fillBasis === "measured") return r.layout;
  }
  return null;
}

export function resumeIntelView(input: {
  resume: { id: string; parentId: string | null; parsed: ResumeContent; version?: string; approvedAt?: Date | string | null }; parentVersion: string | null; evidence: Evidence; job: JobContext; userId: string;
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
  const own = sortNewest(
    input.checks.filter((c) => c.artifactId === resume.id && isIntelTag(c.provider, "review") && c.schemaVersion === INTEL_SCHEMA_VERSION && isValidResumeIntel(c.result)),
  );
  // LIVE-05: scan all reviews for this version newest-first and pick the newest COMPATIBLE row
  // so an incompatible or different-format row can never obscure a valid cached review.
  const spec = engineSpec();
  const critiqueMode = critiqueModeFromEnv();
  const isCompatible = (row: CheckRow): boolean => {
    const stored = row.result as StoredResumeIntel;
    if (stored.versions.prompt !== spec.hiringPrompt) return false;
    if (stored.hiring.rubric.id !== spec.hiring.id) return false;
    if (stored.contract && stored.contract !== reviewContract(spec.engine)) return false;
    const expected = cacheKey({
      userId: input.userId,
      kind: "review",
      documentHash,
      jobHash: job.hash,
      evidenceHash: evidence.hash,
      template,
      pageTarget: resume.parsed.pageLimit,
      model: stored.model,
      atsContextKey: stored.atsContextKey ?? null,
      engine: spec.engine, critique: critiqueMode,
    });
    return stored.cacheKey === expected;
  };
  const compatibleRow = own.find(isCompatible) ?? null;
  const current = compatibleRow ? (compatibleRow.result as StoredResumeIntel) : null;
  const newestOwn = own[0] ?? null;
  const stored = newestOwn ? (newestOwn.result as StoredResumeIntel) : null;
  const run = runState(input.runs, "intel_review", resume.id);
  let stale: ResumeIntelView["stale"] = null;
  if (stored && !current) {
    const diag = diagnoseStaleness(stored, {
      kind: "resume",
      documentHash,
      job: job.hash,
      evidence: evidence.hash,
      template,
      pageTarget: resume.parsed.pageLimit,
      atsContextKey: input.atsContext?.key ?? null,
    });
    stale = { result: stored, fromVersion: null, reason: diag.reason, code: diag.code, detail: diag.detail };
  }
  const ancestors = input.ancestors ?? (resume.parentId ? [{ id: resume.parentId, version: input.parentVersion }] : []);
  if (!stored) {
    // The nearest reviewed ancestor (an automatic review of an intermediate version may have been skipped).
    const prior = baselineRow(input.checks, "review", ancestors, null);
    if (prior) {
      stale = {
        result: prior.row.result as ResumeIntelResult,
        fromVersion: prior.version,
        reason: "this version was edited after the review",
        code: "edited_since_review",
        detail: "This version was created after the previous review. Run the review to score the updated résumé.",
      };
    }
  }
  const runIssue: ResumeIntelView["runIssue"] =
    !current && run.summary?.status === "succeeded"
      ? stale?.code
        ? { code: stale.code, message: stale.detail ?? `The last review completed, but it is not compatible with the current workspace (${stale.reason}).` }
        : { code: "missing_result", message: "The last review task completed, but no valid review record was found for this version. Re-run the review to generate fresh results." }
      : null;
  const state: AnalysisState = run.state ?? (current ? "current" : stale ? "stale" : "missing");

  // Deterministic ATS: the review's rendered measurement when current, else the saved export, else structured content.
  const file: FileMeasurement | null = current
    ? null
    : input.exportFile?.pdfText ? { basis: "exported_file", text: input.exportFile.pdfText, pages: input.exportFile.pages, checks: input.exportFile.checks } : null;
  // Contextual ATS (M13A) when an interpretation exists for this job and evidence; deterministic otherwise.
  const atsInput = { content: resume.parsed, documentHash, job, evidence, file };
  const v3 = spec.engine === "v3";
  // v3: qualification coverage is recomputed by code for THIS version from the cached interpretation (T6); a stored review
  // contributes its own report only while it is current for this exact version.
  const ats = current ? (v3 ? rescoredUnderCurrentRubric(current, atsInput, input.atsContext ?? null) : current.ats) : v3 ? atsReportV3(atsInput, input.atsContext ?? null) : input.atsContext ? contextualAts(atsInput, input.atsContext) : atsCompatibility(atsInput);
  // A measurement of this exact document and format (from any earlier review, e.g. one now stale for an unrelated reason)
  // stays a measurement while a reassessment runs; it is never relabelled "estimated".
  const measuredBefore = current ? null : priorMeasuredLayout(input.checks, documentHash, template, resume.parsed.pageLimit);
  const layout = current?.layout ?? measuredBefore ?? layoutMetrics(resume.parsed, format, file ? file.pages : null);
  const guard = guardResume(resume.parsed, evidence);
  const hiringState: AnalysisState = current ? "current" : state === "running" ? "running" : state === "failed" ? "failed" : stale ? "stale" : "missing";
  const v3ats = v3 ? (ats as ReturnType<typeof atsReportV3>) : null;
  const qualification: QualificationMatch | null = v3ats?.qualification ?? null;
  const fileCompatibility: FileCompatibility | null = v3ats?.fileCompatibility ?? null;
  const v3reqs = v3 && qualification?.status === "assessed" ? ((ats as Partial<ContextualReportV2>).contextual?.requirements ?? []) as ContextualQualificationV2[] : [];
  const blocking = v3 && qualification && fileCompatibility
    ? blockingConditions({ factBlocking: guard.filter((i) => i.severity === "blocking").length, eligibility: v3reqs.filter((q) => q.category === "eligibility"), parsingFailure: fileCompatibility.parsingFailure })
    : [];
  const risks = v3 ? qualificationRisks(v3reqs) : [];
  const overall: OverallScore = v3 && qualification
    ? overallScoreV2(qualification, { score: current?.hiring.score ?? null, state: hiringState }, blocking)
    : overallScore({ score: ats.score, state: "current" }, { score: current?.hiring.score ?? null, state: hiringState });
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
  // Verdict re-forced against TODAY's blocking conditions (records may have changed since the review).
  const verdict = v3 && current?.hiring.verdict ? forceVerdict(current.hiring.verdict, blocking) : null;
  ready.submission = submissionState({
    technical: ready, assessment: hiringState, verdict: verdict?.reviewerStatus ?? null, hardBlockers: blocking.length, risks: risks.length,
    approved: !!resume.approvedAt, exported: !!input.exportFile,
  });
  const appliedRow = latest(input.checks.filter((c) => c.artifactId === resume.id && isIntelTag(c.provider, "applied")));
  const applied = appliedRow ? (appliedRow.result as ResumeIntelView["applied"]) : null;
  const base = baselineRow(input.checks, "review", ancestors, current?.previousCheckId ?? applied?.reviewCheckId ?? null);
  const comparison = base ? compareResumeReviews({
    baseline: { versionId: base.row.artifactId, version: base.version, checkId: base.row.id, result: base.row.result as ResumeIntelResult },
    current: { versionId: resume.id, version: resume.version ?? null, state, result: current },
    weights: { ats: overall.weights.ats, hiring: overall.weights.hiring }, applied: applied?.titles ?? [], engine: v3 ? "v3" : "v2",
  }) : null;
  const modeLabels = Object.fromEntries(QUALITY_MODES.map((m) => [m, modeLabel(m, config, "hiringReview")])) as Record<QualityMode, string>;
  const configuredModels = Object.fromEntries(QUALITY_MODES.map((m) => [m, operationModels(m, config)])) as Record<QualityMode, ReturnType<typeof operationModels>>;
  return {
    checkId: compatibleRow ? compatibleRow.id : null, state,
    // Reviews stored before the owner's suggestion rule are held to it when shown; the stored review is unchanged.
    review: current && v3 ? { ...current, recommendations: usefulSuggestions(current.recommendations, resume.parsed, evidence).kept } : current, stale, ats, overall, readiness: ready,
    pages: { count: layout.pages, target: resume.parsed.pageLimit, basis: layout.pagesBasis, fill: layout.fillOfLastPage, fillBasis: layout.fillBasis ?? "estimated", fillStatus: layout.fillStatus ?? "" },
    error: run.error, applied, defaultMode: config.defaultMode, comparison, autoReview: state === "running" || state === "failed" ? run.auto : null,
    run: run.summary, runIssue, modeLabels, configuredModels,
    ...(v3 && qualification && fileCompatibility ? (() => {
      const utilization = qualification.coverage ? evidenceUtilization(qualification.coverage, { pageConstrained: resume.parsed.pageLimit === 1 }) : null;
      const genCheck = latest(input.checks.filter((c) => c.artifactId === resume.id && isIntelTag(c.provider, "generation")));
      const genPreservation = (genCheck?.result as { raw?: { evidencePreservation?: { unexplainedMaterialLoss?: boolean } } } | null)?.raw?.evidencePreservation;
      const readinessPolicy = atsReadinessPolicy({
        machineReadable: !fileCompatibility.parsingFailure,
        eligibilityBlocked: blocking.some((b) => b.id.startsWith("eligibility:")),
        requiredCoveragePct: qualification.status === "assessed" ? qualification.score : null,
        preferredCoveragePct: null,
        supportedTerminologyPct: null,
        evidenceUtilizationRatio: utilization?.utilizationRatio ?? null,
        hiringScore: current?.hiring.score ?? null,
        unexplainedMaterialLoss: Boolean(genPreservation?.unexplainedMaterialLoss),
      });
      return {
        v3: {
          critique: current?.critique ?? critiqueMode, qualification, fileCompatibility, blocking, risks,
          verdict,
          gaps: current?.gaps ?? [],
          utilization,
          readinessPolicy,
          qualityGate: current?.qualityGate ?? null,
          deterministicAts: (() => {
            const min = (current?.qualityGate as { thresholds?: { atsMin?: number } } | null | undefined)?.thresholds?.atsMin ?? ATS_GOAL.min;
            const stored = (current as { deterministicAts?: DeterministicAts } | null)?.deterministicAts;
            const d = atsCompatibility(atsInput);
            if (!stored) return { score: d.score, basis: d.basis, min };
            const now = rescoredAts(stored, d);
            return { score: now.score, basis: now.basis, min, ...(now.score !== stored.score ? { rescoredFrom: stored.score } : {}) };
          })(),
        },
      };
    })() : {}),
  };
}

/**
 * A current v3 review stored under an older qualification rubric: the hiring-manager review stays current (the rubric is
 * deterministic and not part of its key), and the qualification is recomputed by code from the SAME cached interpretation,
 * labelled with the stored rubric and score. Nothing stored changes; file checks keep the review's measurement.
 */
export function rescoredUnderCurrentRubric(current: StoredResumeIntel, atsInput: Parameters<typeof atsReportV3>[0], context: AtsContext | null): StoredResumeIntel["ats"] {
  const stored = current.ats as Partial<ContextualReportV2>;
  const q = stored.qualification;
  if (!q || q.status !== "assessed" || q.rubric === QUALIFICATION_RUBRIC.id || !context || context.key !== current.atsContextKey) return current.ats;
  const fresh = atsReportV3({ ...atsInput, file: null }, context) as ContextualReportV2;
  if (fresh.qualification?.status !== "assessed") return current.ats;
  return {
    ...current.ats, score: fresh.score, rubric: fresh.rubric, versions: fresh.versions, note: fresh.note, contextual: fresh.contextual, genuineGaps: fresh.genuineGaps,
    mandatory: fresh.mandatory, preferred: fresh.preferred, missingSupported: fresh.missingSupported, findings: fresh.findings,
    qualification: { ...fresh.qualification, rescoredFrom: { rubric: q.rubric ?? "qualification-v2", score: q.score } },
  } as StoredResumeIntel["ats"];
}

export interface LetterIntelView {
  /** CL4: live deterministic fact-guard counts for this exact letter (blocking; "needs confirming" semantic warnings). */
  factual: { blocking: number; semantic: number };
  checkId: string | null;
  state: AnalysisState;
  review: LetterIntelResult | null;
  stale: { result: LetterIntelResult; reason: string; code?: StaleCode; detail?: string } | null;
  error: string | null;
  defaultMode: QualityMode;
  applied: { fromVersionId: string; titles: string[] } | null;
  comparison: VersionComparison | null;
  autoReview: { trigger: string; queuedAt: string } | null;
  run: ReviewRunSummary | null;
  runIssue: { code: StaleCode; message: string } | null;
  modeLabels: Record<QualityMode, string>;
}

export function letterIntelView(input: { applicationId?: string | null; format?: FormatSettings; letter: { id: string; parsed: LetterContent; version?: string }; resumeId: string | null; resumeHash: string | null; evidence: Evidence; job: JobContext; userId: string; checks: CheckRow[]; runs: RunRow[]; ancestors?: { id: string; version: string | null }[] }): LetterIntelView {
  const template = formatKey(input.format ?? defaultFormat(templateOf(input.evidence)));
  const documentHash = contentHash(input.letter.parsed);
  const reviewVersion = letterReviewFromEnv();
  const settings = letterSettings(input.evidence, input.applicationId ?? null, input.job);
  // CL4: factual validity is recomputed live from the letter (deterministic), independent of whether the critique is fresh.
  const issues = guardLetter(input.letter.parsed, input.evidence, { title: input.job.title, company: input.job.company, text: input.job.description }, settings.guard);
  const factual = { blocking: issues.filter((i) => i.severity === "blocking").length, semantic: issues.filter((i) => i.severity !== "blocking" && i.review === "semantic").length };
  const own = sortNewest(
    input.checks.filter((c) => c.artifactId === input.letter.id && isIntelTag(c.provider, "letter-review") && c.schemaVersion === INTEL_SCHEMA_VERSION && isValidLetterIntel(c.result)),
  );
  const isCompatible = (row: CheckRow): boolean => {
    const stored = row.result as StoredLetterIntel;
    // The configured review version decides which prompt and rubric count as current (v1 unless PROREZ_LETTER_REVIEW=v2).
    if (stored.versions.prompt !== LETTER_VERSIONS[reviewVersion].review) return false;
    if (stored.review.rubric.id !== letterRubric(reviewVersion).id) return false;
    if (stored.contract && stored.contract !== INTEL_LETTER_CONTRACT) return false;
    // CL4: the résumé binding is by content (relatedHash in the key below); an id check is kept only for pre-CL4 reviews.
    if (stored.versions.resumeHash === undefined && stored.versions.resume !== input.resumeId) return false;
    const expected = cacheKey({
      userId: input.userId,
      kind: "letter-review",
      documentHash,
      jobHash: input.job.hash,
      evidenceHash: input.evidence.hash,
      template,
      pageTarget: 1,
      model: stored.model,
      relatedHash: input.resumeHash,
      ...(reviewVersion === "v2" ? { letterReview: reviewVersion, profileHash: settings.profileHash } : {}),
    });
    return stored.cacheKey === expected;
  };
  const compatibleRow = own.find(isCompatible) ?? null;
  const current = compatibleRow ? (compatibleRow.result as StoredLetterIntel) : null;
  const newestOwn = own[0] ?? null;
  const stored = newestOwn ? (newestOwn.result as StoredLetterIntel) : null;
  const run = runState(input.runs, "intel_letter_review", input.letter.id);
  const stale = stored && !current
    ? (() => {
      const diag = diagnoseStaleness(stored, {
        kind: "cover_letter",
        documentHash,
        job: input.job.hash,
        evidence: input.evidence.hash,
        template,
        resumeId: input.resumeId,
        resumeHash: input.resumeHash,
      });
      return { result: stored, reason: diag.reason, code: diag.code, detail: diag.detail };
    })()
    : null;
  const runIssue: LetterIntelView["runIssue"] =
    !current && run.summary?.status === "succeeded"
      ? stale?.code
        ? { code: stale.code, message: stale.detail ?? `The last cover letter review completed, but it is not compatible (${stale.reason}).` }
        : { code: "missing_result", message: "The last cover letter review completed, but no valid review record was found. Re-run the letter review." }
      : null;
  const state: AnalysisState = run.state ?? (current ? "current" : stale ? "stale" : "missing");
  const appliedRow = latest(input.checks.filter((c) => c.artifactId === input.letter.id && isIntelTag(c.provider, "applied")));
  const applied = appliedRow ? (appliedRow.result as { fromVersionId: string; titles: string[]; reviewCheckId?: string }) : null;
  const base = baselineRow(input.checks, "letter-review", input.ancestors ?? [], current?.previousCheckId ?? applied?.reviewCheckId ?? null);
  const comparison = base ? compareLetterReviews({
    baseline: { versionId: base.row.artifactId, version: base.version, checkId: base.row.id, result: base.row.result as LetterIntelResult },
    current: { versionId: input.letter.id, version: input.letter.version ?? null, state, result: current }, applied: applied?.titles ?? [],
  }) : null;
  const letterConfig = intelConfigFromEnv();
  const modeLabels = Object.fromEntries(QUALITY_MODES.map((m) => [m, modeLabel(m, letterConfig, "letterReview")])) as Record<QualityMode, string>;
  return {
    checkId: compatibleRow ? compatibleRow.id : null, state, review: current, stale, error: run.error,
    defaultMode: letterConfig.defaultMode, applied, comparison,
    autoReview: state === "running" || state === "failed" ? run.auto : null,
    run: run.summary, runIssue, modeLabels, factual,
  };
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
  const [job, evidence] = await Promise.all([loadJobContext(db, parent.jobId), loadEvidence(db, userId)]);
  // The same list the owner saw (suggestions.ts), so what is applied is what was shown.
  const offered = reviewEngineFromEnv() === "v3" ? usefulSuggestions(result.recommendations, parent.parsed, evidence).kept : result.recommendations;
  const recs = result.recommendations.filter((r) => input.recommendationIds.includes(r.id)).map((r) => offered.find((o) => o.id === r.id) ?? r);
  if (recs.length !== input.recommendationIds.length) return fail("validation", "A selected recommendation does not belong to this review.");
  if (recs.some((r) => !r.autoApplicable)) return fail("validation", "A selected recommendation needs your confirmation or edits first; apply it by hand or revise it with AI.");
  if (recs.some((r) => !offered.includes(r))) return fail("validation", "A selected change no longer fits your résumé format or your records. Nothing was changed.");
  const stale = applyStaleness(result, { job: job?.hash ?? null, evidence: evidence.hash });
  if (stale) return fail("version_conflict", stale);
  const applied = applyRecommendations(parent.parsed, offered, input.recommendationIds, { strict: true });
  if (!applied.ok) return fail("validation", applied.errors.join(" "));
  const parsed = resumeContentSchema.safeParse(applied.content);
  if (!parsed.success) return fail("validation", `The edit would make the résumé invalid (${parsed.error.issues[0]?.message}). Nothing was changed.`);
  // Fact guard again, against the records as they are now (not the review's snapshot).
  const added = newIssues(blocking(guardResume(parsed.data, evidence)), guardResume(parent.parsed, evidence));
  if (added.length) return fail("validation", `This change is no longer supported by your records: ${added.slice(0, 2).map((i) => `${i.location}: ${i.message}`).join(" ")} Nothing was changed.`);
  // M13E: one batched, deterministic check of the whole selection on a temporary copy (no model call).
  const atsContext = job ? await latestAtsContext(db, { userId, jobHash: job.hash, evidenceHash: evidence.hash, ats: atsVersionFor(reviewEngineFromEnv()) }).catch(() => null) : null;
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
    const created = await createResumeVersion(tx, { userId, applicationId: parent.applicationId!, jobId: parent.jobId!, content: applyTargetedPresentationRules(parent.parsed, parsed.data, evidence), source: "ai_proposal", parentId: parent.id, jobDescriptionHash: job?.hash ?? parent.jobDescriptionHash ?? "" });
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
    const created = await createResumeVersion(tx, { userId, applicationId: version.applicationId!, jobId: version.jobId!, content: unifyProjectFormat(rebuilt.content, { base: parent.parsed }), source: "manual", parentId: version.id, jobDescriptionHash: version.jobDescriptionHash ?? "" });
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
