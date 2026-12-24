/**
 * M19 application package orchestration.
 *
 * A package binds existing Studio work: the independent résumé generation task, its automatic critique, an optional
 * cover letter written for that résumé, the letter's review, and the owner's approval of exact versions. Every model
 * call happens inside the existing Studio tasks (same prompts, guards, page fitting, version binding, raw-response
 * replay, single Studio lane). This module only decides which task to queue next, from durable state, so it can be
 * re-run any number of times (worker restarts, duplicate updates, concurrent taps) without repeating work.
 *
 * Dependency graph (all on the existing sequential Studio lane, in created-at order):
 *   résumé generation ─┬─► résumé review (scheduled by the generation task itself, same transaction)
 *                      └─► cover letter (needs the immutable résumé version) ─► letter review (scheduled by the letter task)
 * Package state never changes the employer application status; only `recordPackageSubmitted` (owner-confirmed) does,
 * through the existing `markSubmitted` service.
 */
import type { ApplicationPackage, Prisma, PrismaClient, WorkflowRun } from "../generated/prisma/client";
import { prismaErrorCode, fail, type MutationResult } from "../mutations/result";
import { intelConfigFromEnv } from "../intelligence/config";
import type { LetterContent } from "../studio/content";
import { freshGenerationRequest, letterRequest } from "../studio/generation-request";
import { letterSettings } from "../studio/letter-settings";
import { loadEvidence, type Evidence } from "../studio/master";
import type { LetterOptions } from "../studio/proposals";
import { approveVersion, cancelTask, enqueueTask, letterReview, loadJobContext, markSubmitted, ownedLetter, startWorkspace } from "../studio/service";
import { quickApplyEnabled, quickApplyPrefs, type LetterMode } from "./config";
import { notifyWorkerLane } from "../worker/pg-wakeup";
import { quickApplyPreflight, type Concern } from "./preflight";

type Db = PrismaClient | Prisma.TransactionClient;
export type Package = ApplicationPackage;
export const ACTIVE = ["preparing", "review_ready", "approved"] as const;
const MAX_RETRIES = 3;

export type StageStatus = "pending" | "queued" | "running" | "succeeded" | "failed" | "cancelled" | "skipped" | "not_reviewed";
export interface Stage { id: "resume" | "review" | "letter" | "letter_review"; label: string; status: StageStatus; detail: string | null; runId: string | null }

const runStatus = (r: Pick<WorkflowRun, "status"> | null | undefined): StageStatus => (r ? (r.status as StageStatus) : "pending");
const terminal = (s: StageStatus) => ["succeeded", "failed", "cancelled", "skipped", "not_reviewed"].includes(s);
const result = (r: Pick<WorkflowRun, "result"> | null | undefined) => (r?.result && typeof r.result === "object" ? (r.result as Record<string, unknown>) : {});

/** Provider failures the owner can only wait out (subscription windows, rate limits). Never retried automatically. */
export function classifyFailure(message: string | null | undefined): "usage_limit" | "cancelled" | "inputs_changed" | "other" {
  const m = message ?? "";
  if (/usage limit|rate[- ]limit|quota|429|too many requests|exhausted|limit reached|try again (?:later|in)/i.test(m)) return "usage_limit";
  if (/^cancelled/i.test(m)) return "cancelled";
  if (/changed while (?:generation|it) was queued/i.test(m)) return "inputs_changed";
  return "other";
}

// ---------------------------------------------------------------------------
// Request (idempotent)
// ---------------------------------------------------------------------------

export type RequestOutcome =
  | { kind: "existing"; package: Package }
  | { kind: "started"; package: Package; concerns: Concern[] }
  | { kind: "blocked"; reason: string };

export interface RequestInput {
  jobId: string; letterMode: LetterMode; reuseDraft: boolean; source: "telegram" | "web"; chatId?: bigint | null;
  /** Requesting client recorded with the package (no schema change): "bridge" for the ProRez Bridge extension. */
  client?: "bridge";
  /** Explicit regeneration: supersedes exactly this package (at this revision) and starts the next generation. */
  regenerate?: {
    packageId: string; revision: number;
    /** Keep that package's résumé and write only a new letter for it. */
    keepResume?: boolean;
  };
}

export async function requestPackage(db: PrismaClient, userId: string, input: RequestInput, now = new Date()): Promise<RequestOutcome> {
  if (!quickApplyEnabled()) return { kind: "blocked", reason: "Quick Apply is not enabled on this ProRez instance." };
  // Repeated request: the live package wins before any other check (no model call, no new rows).
  const live = await activePackageForJob(db, userId, input.jobId);
  if (live && !input.regenerate) return { kind: "existing", package: live };
  const pre = await quickApplyPreflight(db, userId, input.jobId, now);
  if (!pre.ok) return { kind: "blocked", reason: pre.reason };
  const ws = await startWorkspace(db, userId, input.jobId);
  if (!ws.ok) return { kind: "blocked", reason: ws.message };
  const applicationId = ws.value.applicationId;
  let created: { pkg: Package; isNew: boolean };
  try {
    created = await db.$transaction(async (tx) => {
      // Serialize package creation per application (concurrent taps, duplicate updates, web + Telegram).
      await tx.$queryRaw`SELECT id FROM applications WHERE id = ${applicationId} FOR UPDATE`;
      const current = await tx.applicationPackage.findFirst({ where: { applicationId, status: { in: [...ACTIVE] } } });
      if (current && !input.regenerate) return { pkg: current, isNew: false };
      if (input.regenerate) {
        if (!current || current.id !== input.regenerate.packageId || current.revision !== input.regenerate.revision) throw new PackageConflict();
        if (input.regenerate.keepResume && !current.resumeId) throw new PackageConflict();
        await tx.applicationPackage.update({ where: { id: current.id }, data: { status: "superseded", finishedAt: now, leaseOwner: null, leaseExpiresAt: null } });
      }
      const last = await tx.applicationPackage.aggregate({ where: { applicationId }, _max: { generation: true } });
      const keptResume = input.regenerate?.keepResume ? current?.resumeId ?? null : null;
      const draft = keptResume ? { id: keptResume } : input.reuseDraft && !input.regenerate ? await tx.resumeArtifact.findFirst({ where: { applicationId, userId }, orderBy: { createdAt: "desc" }, select: { id: true } }) : null;
      // Reuse also covers the letter: the newest letter, only when it was written for exactly that résumé version
      // (otherwise a new letter is written for it, as the Studio's stale-letter rule requires).
      const newestLetter = draft && !keptResume && input.letterMode === "with_letter" ? await tx.coverLetterArtifact.findFirst({ where: { applicationId, userId }, orderBy: { createdAt: "desc" }, select: { id: true, content: true } }) : null;
      const reusedLetter = newestLetter && (newestLetter.content as { basis?: { resumeVersionId?: string } } | null)?.basis?.resumeVersionId === draft!.id ? newestLetter.id : null;
      const pkg = await tx.applicationPackage.create({ data: {
        userId, applicationId, jobId: input.jobId, generation: (last._max.generation ?? 0) + 1, status: "preparing",
        letterMode: input.letterMode, source: input.source, telegramChatId: input.chatId ?? null, resumeId: draft?.id ?? null, coverLetterId: reusedLetter,
        handoff: { reusedDraft: !!draft, reusedLetter: !!reusedLetter, ...(input.client ? { client: input.client } : {}) }, createdAt: now, updatedAt: now,
      } });
      await tx.applicationEvent.create({ data: {
        applicationId, type: "package_requested", toValue: input.letterMode, source: "manual",
        message: `${input.regenerate ? "Regeneration" : "Quick Apply"} requested (${input.letterMode === "with_letter" ? "résumé and cover letter" : "résumé only"}${draft ? ", reusing the existing résumé draft" : ""}).`,
        metadata: { packageId: pkg.id, generation: pkg.generation, channel: input.client ?? input.source, observed: true, concerns: pre.concerns.map((c) => c.id) },
        occurredAt: now,
      } });
      return { pkg, isNew: true };
    });
  } catch (e) {
    if (e instanceof PackageConflict) return { kind: "blocked", reason: "This package changed since that message. Open the latest status before regenerating." };
    if (prismaErrorCode(e) === "P2002") {
      const again = await activePackageForJob(db, userId, input.jobId);
      if (again) return { kind: "existing", package: again };
    }
    throw e;
  }
  if (!created.isNew) return { kind: "existing", package: created.pkg };
  const advanced = await advancePackage(db, created.pkg.id, now);
  notifyWorkerLane(db, "packages", "studio");
  return { kind: "started", package: advanced?.package ?? created.pkg, concerns: pre.concerns };
}
class PackageConflict extends Error {}

export async function activePackageForJob(db: Db, userId: string, jobId: string) {
  return db.applicationPackage.findFirst({ where: { userId, jobId, status: { in: [...ACTIVE] } } });
}

export async function ownedPackage(db: Db, userId: string, packageId: string) {
  return db.applicationPackage.findFirst({ where: { id: packageId, userId } });
}

// ---------------------------------------------------------------------------
// Coordinator step (deterministic; safe to repeat)
// ---------------------------------------------------------------------------

export interface AdvanceResult { package: Package; becameReady: boolean; invalidated: boolean; failed: boolean; changed?: boolean }

/** Moves one package forward from durable state. Never calls a model; only queues existing Studio tasks. */
export async function advancePackage(db: PrismaClient, packageId: string, now = new Date()): Promise<AdvanceResult | null> {
  let pkg = await db.applicationPackage.findUnique({ where: { id: packageId } });
  if (!pkg || !(ACTIVE as readonly string[]).includes(pkg.status)) return pkg ? { package: pkg, becameReady: false, invalidated: false, failed: false, changed: false } : null;
  const userId = pkg.userId;
  const patch: Prisma.ApplicationPackageUpdateInput = {};
  const runs = await loadRuns(db, pkg);
  let becameReady = false, invalidated = false, failed = false;

  // 1. Résumé: queue generation (unless reusing a draft), then bind the version it created.
  let resumeId = pkg.resumeId, reviewRunId = pkg.reviewRunId;
  if (!resumeId && !pkg.resumeRunId) {
    const [job, evidence] = await Promise.all([loadJobContext(db, pkg.jobId), loadEvidence(db, userId, { policy: "authoritative_boundary" })]);
    if (!job) return finish(db, pkg, "failed", "The job no longer exists.", now);
    const q = await enqueueOrAdopt(db, userId, pkg, freshGenerationRequest({ applicationId: pkg.applicationId, evidence, jobHash: job.hash, mode: intelConfigFromEnv().defaultMode, pageLimit: 1 }));
    if (!q.ok) return finish(db, pkg, "failed", q.message, now);
    patch.resumeRun = { connect: { id: q.value.id } };
  } else if (!resumeId && runs.resume) {
    const s = runStatus(runs.resume);
    if (s === "succeeded") {
      const r = result(runs.resume);
      resumeId = typeof r.versionId === "string" ? r.versionId : null;
      const review = r.review as { scheduled?: boolean; runId?: string } | undefined;
      reviewRunId = review?.scheduled && review.runId ? review.runId : null;
      if (!resumeId) return finish(db, pkg, "failed", "The résumé task finished without a version.", now);
      patch.resume = { connect: { id: resumeId } };
      if (reviewRunId) patch.reviewRun = { connect: { id: reviewRunId } };
      else patch.handoff = { ...(pkg.handoff as object), reviewSkipped: (review as { reason?: string } | undefined)?.reason ?? "no automatic review was scheduled" };
    } else if (s === "failed" || s === "cancelled") {
      failed = true;
      return { ...(await finish(db, pkg, s === "cancelled" ? "cancelled" : "failed", runs.resume.errorMessage ?? "Résumé generation failed.", now)), failed: true };
    }
  }
  // Reusing a draft: bind its newest review run, if any (a review is cached by content, so re-running costs no call).
  if (resumeId && !reviewRunId && pkg.resumeId && !pkg.reviewRunId) {
    reviewRunId = (await latestReviewRun(db, pkg.applicationId, "intel_review", resumeId))?.id ?? null;
    if (reviewRunId) patch.reviewRun = { connect: { id: reviewRunId } };
  }

  // 2. Follow edits made in the Studio: the package always shows the newest version (D3). A change bumps the
  //    revision (old buttons stop working) and withdraws an approval that named an older version.
  let letterId = pkg.coverLetterId, letterReviewRunId = pkg.letterReviewRunId;
  const resumeReady = !!resumeId && (pkg.resumeId !== null || runStatus(runs.resume) === "succeeded");
  if (resumeReady) {
    const newest = await db.resumeArtifact.findFirst({ where: { applicationId: pkg.applicationId, userId }, orderBy: { createdAt: "desc" }, select: { id: true } });
    if (newest && newest.id !== resumeId && pkg.resumeId) {
      resumeId = newest.id;
      reviewRunId = (await latestReviewRun(db, pkg.applicationId, "intel_review", resumeId))?.id ?? null;
      patch.resume = { connect: { id: resumeId } };
      patch.reviewRun = reviewRunId ? { connect: { id: reviewRunId } } : { disconnect: true };
    }
  }

  // 3. Cover letter: written for the bound résumé version, after it exists (same task as the Studio's "Write letter").
  if (pkg.letterMode === "with_letter" && resumeReady && resumeId) {
    if (!letterId && !pkg.letterRunId) {
      const evidence = await loadEvidence(db, userId, { policy: "authoritative_boundary" });
      const prefs = evidence.letterPreferences as Record<string, unknown>;
      const options: LetterOptions = {
        tone: (["formal", "conversational", "concise"] as const).includes(prefs.tone as never) ? (prefs.tone as LetterOptions["tone"]) : "formal",
        length: (["short", "standard", "long"] as const).includes(prefs.length as never) ? (prefs.length as LetterOptions["length"]) : "standard",
        instructions: typeof prefs.instructions === "string" ? prefs.instructions.slice(0, 1000) : "",
      };
      const boundResume = resumeId;
      const q = await enqueueOrAdopt(db, userId, pkg, letterRequest({ applicationId: pkg.applicationId, mode: intelConfigFromEnv().defaultMode, options, resumeVersionId: resumeId }), (p) => p.resumeVersionId === boundResume);
      if (q.ok) patch.letterRun = { connect: { id: q.value.id } };
      else patch.error = `Cover letter not queued: ${q.message}`.slice(0, 500);
    } else if (!letterId && runs.letter && runStatus(runs.letter) === "succeeded") {
      const r = result(runs.letter);
      letterId = typeof r.versionId === "string" ? r.versionId : null;
      const review = r.review as { scheduled?: boolean; runId?: string } | undefined;
      letterReviewRunId = review?.scheduled && review.runId ? review.runId : null;
      if (letterId) patch.coverLetter = { connect: { id: letterId } };
      if (letterReviewRunId) patch.letterReviewRun = { connect: { id: letterReviewRunId } };
    }
    // Reused letter: bind its newest review run (cached by content, so no new critique call).
    if (letterId && !letterReviewRunId && pkg.coverLetterId && !pkg.letterReviewRunId) {
      letterReviewRunId = (await latestReviewRun(db, pkg.applicationId, "intel_letter_review", letterId))?.id ?? null;
      if (letterReviewRunId) patch.letterReviewRun = { connect: { id: letterReviewRunId } };
    }
    if (letterId && pkg.coverLetterId) {
      const newest = await db.coverLetterArtifact.findFirst({ where: { applicationId: pkg.applicationId, userId }, orderBy: { createdAt: "desc" }, select: { id: true } });
      if (newest && newest.id !== letterId) {
        letterId = newest.id;
        letterReviewRunId = (await latestReviewRun(db, pkg.applicationId, "intel_letter_review", letterId))?.id ?? null;
        patch.coverLetter = { connect: { id: letterId } };
        patch.letterReviewRun = letterReviewRunId ? { connect: { id: letterReviewRunId } } : { disconnect: true };
      }
    }
  }

  const bindingChanged = resumeId !== pkg.resumeId || letterId !== pkg.coverLetterId;
  if (bindingChanged && (pkg.resumeId !== null || pkg.coverLetterId !== null)) patch.revision = { increment: 1 };

  // 4. Approval stays valid only for the exact versions it named.
  let status = pkg.status;
  if (pkg.status === "approved" && (pkg.approvedResumeId !== resumeId || (pkg.approvedCoverLetterId ?? null) !== (pkg.letterMode === "with_letter" ? letterId : null))) {
    status = "review_ready";
    invalidated = true;
    Object.assign(patch, { status, approvedAt: null, approvedResumeId: null, approvedCoverLetterId: null, approvedResumeHash: null, approvedCoverLetterHash: null, approvedBy: null });
  }

  // 5. Ready for review: the résumé exists and, when the owner wants it, the reviews have finished (or failed: a
  //    failed critique never hides a readable draft). A failed letter is shown as failed, never as an error of the
  //    package; résumé-only packages never wait for a letter.
  if (status === "preparing" && resumeReady) {
    const fresh = await loadRuns(db, { ...pkg, reviewRunId, letterReviewRunId, letterRunId: pkg.letterRunId });
    const prefs = quickApplyPrefs((await db.masterResume.findUnique({ where: { userId }, select: { letterPreferences: true } }))?.letterPreferences);
    const reviewDone = !prefs.waitForCritique || !reviewRunId || terminal(runStatus(fresh.review));
    const letterStage = pkg.letterMode === "resume_only" ? "skipped" : runStatus(fresh.letter);
    const letterDone = pkg.letterMode === "resume_only" || letterId !== null || (pkg.letterRunId !== null && terminal(letterStage)) || (patch.error !== undefined && !pkg.letterRunId);
    const letterReviewDone = !letterId || !prefs.waitForCritique || !letterReviewRunId || terminal(runStatus(fresh.letterReview));
    if (reviewDone && letterDone && letterReviewDone) {
      status = "review_ready";
      becameReady = true;
      patch.status = status;
      patch.readyAt = now;
      patch.telemetry = await telemetry(db, { ...pkg, resumeId, reviewRunId, coverLetterId: letterId, letterReviewRunId }, now) as object;
    }
  }

  if (!Object.keys(patch).length) return { package: pkg, becameReady, invalidated, failed, changed: false };
  pkg = await db.$transaction(async (tx) => {
    const upd = await tx.applicationPackage.updateMany({ where: { id: pkg!.id, status: pkg!.status, revision: pkg!.revision }, data: flatten(patch) });
    if (!upd.count) return tx.applicationPackage.findUniqueOrThrow({ where: { id: pkg!.id } });
    const next = await tx.applicationPackage.findUniqueOrThrow({ where: { id: pkg!.id } });
    if (becameReady) await tx.applicationEvent.create({ data: { applicationId: pkg!.applicationId, type: "package_ready", toValue: next.resumeId, source: "system", message: "Application package ready for your review (nothing was sent to the employer).", metadata: { packageId: pkg!.id, resumeId: next.resumeId, coverLetterId: next.coverLetterId, revision: next.revision, observed: true }, occurredAt: now } });
    if (invalidated) await tx.applicationEvent.create({ data: { applicationId: pkg!.applicationId, type: "package_approval_invalidated", fromValue: pkg!.approvedResumeId, toValue: next.resumeId, source: "system", message: "A document changed after the package was approved; the new version needs your review and approval.", metadata: { packageId: pkg!.id, previous: { resumeId: pkg!.approvedResumeId, coverLetterId: pkg!.approvedCoverLetterId }, current: { resumeId: next.resumeId, coverLetterId: next.coverLetterId } }, occurredAt: now } });
    return next;
  });
  if (invalidated) {
    const { invalidateM21Authorization } = await import("./m21/snapshot");
    await invalidateM21Authorization(db, userId, pkg.id, "Documents changed after package approval.", now).catch(() => undefined);
  }
  return { package: pkg, becameReady, invalidated, failed, changed: true };
}

/**
 * Queue a Studio task for this package, or adopt the one an earlier pass already queued for it. Queueing and binding
 * the run to the package are two writes: after a crash between them the run may already have finished, and the
 * Studio's own dedupe joins only open runs, so re-queueing would repeat the model call. A run with the same request
 * created since the package began (queued, running or succeeded) is that run, or the same request made in the Studio.
 */
async function enqueueOrAdopt(db: PrismaClient, userId: string, pkg: Package, req: ReturnType<typeof freshGenerationRequest>, match?: (payload: Record<string, unknown>) => boolean) {
  const prior = await db.workflowRun.findMany({
    where: { applicationId: pkg.applicationId, userId, dedupeKey: req.dedupeKey, createdAt: { gte: pkg.createdAt }, status: { in: ["queued", "running", "succeeded"] } },
    orderBy: { createdAt: "desc" }, take: 5, select: { id: true, payload: true },
  });
  const hit = prior.find((r) => !match || match((r.payload ?? {}) as Record<string, unknown>));
  if (hit) return { ok: true as const, value: { id: hit.id, existing: true } };
  return enqueueTask(db, userId, req);
}

/** Prisma's relation-style patch → scalar data for updateMany (which cannot connect relations). */
function flatten(p: Prisma.ApplicationPackageUpdateInput): Prisma.ApplicationPackageUncheckedUpdateManyInput {
  const out: Record<string, unknown> = {};
  const rel: Record<string, string> = { resumeRun: "resumeRunId", reviewRun: "reviewRunId", letterRun: "letterRunId", letterReviewRun: "letterReviewRunId", resume: "resumeId", coverLetter: "coverLetterId" };
  for (const [k, v] of Object.entries(p)) {
    if (k in rel) out[rel[k]] = (v as { connect?: { id: string }; disconnect?: boolean }).connect?.id ?? null;
    else out[k] = v;
  }
  return out as Prisma.ApplicationPackageUncheckedUpdateManyInput;
}

async function finish(db: PrismaClient, pkg: Package, status: "failed" | "cancelled", error: string, now: Date): Promise<AdvanceResult> {
  const next = await db.$transaction(async (tx) => {
    const u = await tx.applicationPackage.updateMany({ where: { id: pkg.id, status: pkg.status }, data: { status, error: error.slice(0, 1000), finishedAt: now, leaseOwner: null, leaseExpiresAt: null, telemetry: await telemetry(tx, pkg, now) as object } });
    if (u.count && status === "cancelled") await tx.applicationEvent.create({ data: { applicationId: pkg.applicationId, type: "package_cancelled", source: "system", message: error.slice(0, 300), metadata: { packageId: pkg.id }, occurredAt: now } });
    return tx.applicationPackage.findUniqueOrThrow({ where: { id: pkg.id } });
  });
  return { package: next, becameReady: false, invalidated: false, failed: status === "failed" };
}

async function loadRuns(db: Db, pkg: Pick<Package, "resumeRunId" | "reviewRunId" | "letterRunId" | "letterReviewRunId">) {
  const ids = [pkg.resumeRunId, pkg.reviewRunId, pkg.letterRunId, pkg.letterReviewRunId].filter((x): x is string => !!x);
  const rows = ids.length ? await db.workflowRun.findMany({ where: { id: { in: ids } } }) : [];
  const by = (id: string | null) => (id ? rows.find((r) => r.id === id) ?? null : null);
  return { resume: by(pkg.resumeRunId), review: by(pkg.reviewRunId), letter: by(pkg.letterRunId), letterReview: by(pkg.letterReviewRunId) };
}

async function latestReviewRun(db: Db, applicationId: string, kind: "intel_review" | "intel_letter_review", artifactId: string) {
  return db.workflowRun.findFirst({
    where: { applicationId, task: "alignment", AND: [{ payload: { path: ["kind"], equals: kind } }, { payload: { path: ["artifactId"], equals: artifactId } }] },
    orderBy: { createdAt: "desc" }, select: { id: true },
  });
}

// ---------------------------------------------------------------------------
// Read model (no model calls; never shows a stale score as current)
// ---------------------------------------------------------------------------

export interface PackageView {
  package: Package;
  job: { id: string; title: string; company: string; locations: string; applicationUrl: string | null };
  stages: Stage[];
  resume: { id: string; version: string; approved: boolean; hash: string | null } | null;
  letter: { id: string; version: string; approved: boolean; hash: string | null; writtenFor: string | null; boundToCurrent: boolean; blocking: number; semantic: number } | null;
  scores: { qualification: number | null; qualificationStatus: string | null; hiring: number | null; verdict: string | null; letter: number | null; current: boolean;
    /** Deterministic ATS (ats-compat-v1) of the reviewed file: the score the 75/80 ATS thresholds apply to; null on older reviews. */
    ats?: number | null;
    /** Evidence utilization (page ÷ record qualification coverage, 0–1); null when the record has no coverage measured. */
    utilization?: number | null;
    /** Résumé quality gate (PROREZ_RESUME_QUALITY_GATE): status and why optimization stopped; null when off or not run. */
    quality?: { status: string; stopReason: string; kept: string; limiting: string[]; omissions?: string[] } | null };
  blocking: string[]; warnings: string[]; risks: string[];
  submitted: boolean;
}

export async function packageView(
  db: PrismaClient,
  pkg: Package,
  preloaded?: { evidence?: Evidence; job?: Awaited<ReturnType<typeof loadJobContext>> },
): Promise<PackageView> {
  const [job, app, runs] = await Promise.all([
    preloaded?.job !== undefined ? Promise.resolve(preloaded.job) : loadJobContext(db, pkg.jobId),
    db.application.findUnique({ where: { id: pkg.applicationId }, select: { applicationUrl: true, submittedResumeId: true } }),
    loadRuns(db, pkg),
  ]);
  const resumeRow = pkg.resumeId ? await db.resumeArtifact.findUnique({ where: { id: pkg.resumeId }, select: { id: true, version: true, approvedAt: true, contentHash: true } }) : null;
  const letterRow = pkg.coverLetterId ? await ownedLetter(db, pkg.userId, pkg.coverLetterId) : null;
  const reviewCheck = await checkFor(db, runs.review, pkg.resumeId);
  const letterCheck = await checkFor(db, runs.letterReview, pkg.coverLetterId);
  const blocking: string[] = [], warnings: string[] = [], risks: string[] = [];
  const hiring = reviewCheck?.hiring as { score?: number; verdict?: { status?: string } } | undefined;
  const qualification = reviewCheck?.qualification as { score?: number | null; status?: string; coverage?: { document?: number | null; record?: number | null } } | undefined;
  const gate = reviewCheck?.qualityGate as { version?: string; final?: { status?: string; ats?: number | null }; stopReason?: string; kept?: string; limiting?: { unit: string }[]; unavoidableOmissions?: { unit: string }[] } | undefined;
  // Deterministic ATS: stored with the review (new reviews) or by a v2 gate report; a v1 gate's "ats" was the qualification match.
  const detAts = (reviewCheck?.deterministicAts as { score?: number | null } | undefined)?.score ?? (gate?.version === "resume-quality-v2" ? gate.final?.ats ?? null : null);
  const cov = qualification?.coverage;
  const utilization = cov && typeof cov.document === "number" && typeof cov.record === "number" && cov.record > 0 ? Math.min(1, Math.round((cov.document / cov.record) * 1000) / 1000) : null;
  for (const b of (reviewCheck?.blocking as { label?: string }[] | undefined) ?? []) if (b?.label) blocking.push(b.label);
  // A risk's label is "<requirement>: <why>" (it already contains the text).
  for (const r of (reviewCheck?.risks as { label?: string; text?: string }[] | undefined) ?? []) risks.push((r.label ?? r.text ?? "").trim());
  const genCheck = pkg.resumeId ? await db.documentCheck.findFirst({ where: { artifactId: pkg.resumeId, provider: { startsWith: "intel:generation" } }, orderBy: { createdAt: "desc" }, select: { result: true } }) : null;
  const factBlocking = Number((genCheck?.result as { blockingCount?: number } | undefined)?.blockingCount ?? 0);
  if (factBlocking) blocking.push(`${factBlocking} résumé claim(s) flagged by the fact guard: fix or confirm them in Resume Studio`);
  let letter: PackageView["letter"] = null;
  if (letterRow) {
    const basis = letterRow.parsed.basis ?? null;
    const writtenFor = basis?.resumeVersionId ?? null;
    let blockingN = 0, semantic = 0;
    if (job) {
      const evidence = preloaded?.evidence ?? await loadEvidence(db, pkg.userId);
      const settings = letterSettings(evidence, pkg.applicationId, { company: job.company });
      const rev = letterReview(letterRow.parsed as LetterContent, evidence, { title: job.title, company: job.company, text: job.description }, settings.guard);
      blockingN = rev.blockingIssues.length;
      semantic = rev.issues.filter((i) => i.severity !== "blocking" && i.review === "semantic").length;
    }
    const writtenForVersion = writtenFor ? (await db.resumeArtifact.findUnique({ where: { id: writtenFor }, select: { version: true } }))?.version ?? null : null;
    letter = { id: letterRow.id, version: letterRow.version, approved: !!letterRow.approvedAt, hash: letterRow.contentHash, writtenFor: writtenForVersion, boundToCurrent: !!writtenFor && writtenFor === pkg.resumeId, blocking: blockingN, semantic };
    if (blockingN) blocking.push(`${blockingN} cover-letter claim(s) must be fixed or confirmed`);
    if (semantic) warnings.push(`${semantic} cover-letter statement(s) need your confirmation in the Studio`);
    if (!letter.boundToCurrent) warnings.push(`The cover letter was written for résumé v${writtenForVersion ?? "?"}, not the current version`);
  }
  const reviewStatus = !pkg.resumeId ? "pending" : !pkg.reviewRunId ? ((pkg.handoff as { reviewSkipped?: string }).reviewSkipped ? "skipped" : "not_reviewed") : runStatus(runs.review);
  const letterStatus: StageStatus = pkg.letterMode === "resume_only" ? "skipped" : pkg.coverLetterId ? "succeeded" : runStatus(runs.letter);
  const letterReviewStatus: StageStatus = pkg.letterMode === "resume_only" ? "skipped" : !pkg.coverLetterId ? "pending" : !pkg.letterReviewRunId ? "not_reviewed" : runStatus(runs.letterReview);
  const reviewCurrent = !!reviewCheck && runStatus(runs.review) === "succeeded";
  const stages: Stage[] = [
    { id: "resume", label: "Résumé", status: pkg.resumeId ? "succeeded" : runStatus(runs.resume), detail: resumeRow ? `v${resumeRow.version}` : runs.resume?.errorMessage ?? null, runId: pkg.resumeRunId },
    { id: "review", label: "ATS + hiring-manager review", status: reviewStatus, detail: reviewStatus === "failed" ? runs.review?.errorMessage ?? null : reviewStatus === "skipped" ? (pkg.handoff as { reviewSkipped?: string }).reviewSkipped ?? null : null, runId: pkg.reviewRunId },
    { id: "letter", label: "Cover letter", status: letterStatus, detail: letter ? `v${letter.version}` : letterStatus === "failed" ? runs.letter?.errorMessage ?? null : pkg.letterMode === "resume_only" ? "not requested" : null, runId: pkg.letterRunId },
    { id: "letter_review", label: "Cover letter review", status: letterReviewStatus, detail: letterReviewStatus === "failed" ? runs.letterReview?.errorMessage ?? null : null, runId: pkg.letterReviewRunId },
  ];
  return {
    package: pkg,
    job: { id: pkg.jobId, title: job?.title ?? "Job", company: job?.company ?? "", locations: job?.locations ?? "", applicationUrl: safeHttps(app?.applicationUrl ?? job?.postingUrl ?? null) },
    stages,
    resume: resumeRow ? { id: resumeRow.id, version: resumeRow.version, approved: !!resumeRow.approvedAt, hash: resumeRow.contentHash } : null,
    letter,
    scores: {
      qualification: reviewCurrent && qualification?.status !== "unavailable" ? qualification?.score ?? null : null,
      qualificationStatus: reviewCurrent ? qualification?.status ?? null : null,
      hiring: reviewCurrent ? hiring?.score ?? null : null,
      ats: reviewCurrent ? detAts : null,
      utilization: reviewCurrent && qualification?.status !== "unavailable" ? utilization : null,
      verdict: reviewCurrent ? hiring?.verdict?.status ?? null : null,
      letter: letterCheck && runStatus(runs.letterReview) === "succeeded" ? (letterCheck.review as { score?: number } | undefined)?.score ?? null : null,
      current: reviewCurrent,
      quality: reviewCurrent && gate?.final?.status ? { status: gate.final.status, stopReason: gate.stopReason ?? "", kept: gate.kept ?? "original", limiting: (gate.limiting ?? []).map((g) => g.unit).slice(0, 3), omissions: (gate.unavoidableOmissions ?? []).map((g) => g.unit).slice(0, 3) } : null,
    },
    blocking, warnings, risks: risks.filter(Boolean).slice(0, 5),
    submitted: !!app?.submittedResumeId,
  };
}

/** The stored review for exactly this artifact (never another version's). */
async function checkFor(db: Db, run: WorkflowRun | null, artifactId: string | null): Promise<Record<string, unknown> | null> {
  if (!run || run.status !== "succeeded" || !artifactId) return null;
  const r = result(run);
  if (r.artifactId !== artifactId || typeof r.checkId !== "string") return null;
  const row = await db.documentCheck.findUnique({ where: { id: r.checkId }, select: { result: true, artifactId: true } });
  return row && row.artifactId === artifactId ? (row.result as Record<string, unknown>) : null;
}

export function safeHttps(url: string | null): string | null {
  if (!url) return null;
  try { const u = new URL(url); return u.protocol === "https:" && !u.username && !u.password ? u.href : null; } catch { return null; }
}

// ---------------------------------------------------------------------------
// Owner actions
// ---------------------------------------------------------------------------

const notFound = () => fail("not_found", "This application package is no longer available.");
const stale = () => fail("version_conflict", "This package changed since that message (a document was edited or regenerated). Nothing was changed; open the latest status.");

export async function cancelPackage(db: PrismaClient, userId: string, packageId: string, now = new Date()): Promise<MutationResult<{ id: string }>> {
  const pkg = await ownedPackage(db, userId, packageId);
  if (!pkg) return notFound();
  if (pkg.status !== "preparing") return fail("invalid_transition", pkg.status === "cancelled" ? "Already cancelled." : "Only a package that is still being prepared can be cancelled; generated documents are kept.");
  // Queued work is dropped; a running task is asked to stop (best effort). Finished versions are kept (immutable).
  for (const runId of [pkg.resumeRunId, pkg.reviewRunId, pkg.letterRunId, pkg.letterReviewRunId]) if (runId) await cancelTask(db, userId, runId).catch(() => undefined);
  const r = await finish(db, pkg, "cancelled", "Cancelled by you. Documents already generated are kept in the Studio.", now);
  if (pkg.progressMessageId) {
    await db.applicationPackage.updateMany({ where: { id: pkg.id }, data: { progressHash: null } });
    notifyWorkerLane(db, "packages");
  }
  return { ok: true, value: { id: r.package.id } };
}

/** Re-queues failed stages only (never a stage that already succeeded); bounded. */
export async function retryPackage(db: PrismaClient, userId: string, packageId: string, now = new Date()): Promise<MutationResult<{ id: string; retried: string[] }>> {
  const pkg = await ownedPackage(db, userId, packageId);
  if (!pkg) return notFound();
  if (!["failed", "review_ready", "preparing"].includes(pkg.status)) return fail("invalid_transition", "Nothing to retry for this package.");
  if (pkg.retries >= MAX_RETRIES) return fail("validation", `This package was retried ${MAX_RETRIES} times. Open it in ProRez to continue.`);
  const runs = await loadRuns(db, pkg);
  const retried: string[] = [];
  const data: Prisma.ApplicationPackageUncheckedUpdateManyInput = { retries: { increment: 1 }, error: null, updatedAt: now };
  const failedRun = (r: WorkflowRun | null) => !!r && (r.status === "failed" || r.status === "cancelled");
  if (!pkg.resumeId && failedRun(runs.resume)) {
    if (pkg.status === "failed" && (await activePackageForJob(db, userId, pkg.jobId))) return fail("duplicate", "Another package for this job is already active.");
    // Generation journals the provider response before parsing, so a retry with unchanged inputs replays it (no call).
    data.resumeRunId = null; data.status = "preparing"; data.finishedAt = null; retried.push("résumé");
  }
  if (pkg.resumeId && failedRun(runs.review)) {
    const { resumeReviewRequest } = await import("../studio/generation-request");
    const artifact = await db.resumeArtifact.findUnique({ where: { id: pkg.resumeId }, select: { id: true, approvedAt: true, approval: true } });
    const prefs = (await db.masterResume.findUnique({ where: { userId }, select: { letterPreferences: true } }))?.letterPreferences ?? null;
    if (artifact) { const q = await enqueueTask(db, userId, resumeReviewRequest({ applicationId: pkg.applicationId, artifact, letterPreferences: prefs, mode: intelConfigFromEnv().defaultMode })); if (q.ok) { data.reviewRunId = q.value.id; retried.push("résumé review"); } }
  }
  if (pkg.letterMode === "with_letter" && pkg.resumeId && !pkg.coverLetterId && failedRun(runs.letter)) { data.letterRunId = null; retried.push("cover letter"); }
  if (pkg.coverLetterId && failedRun(runs.letterReview)) {
    const { letterReviewRequest } = await import("../studio/generation-request");
    const artifact = await db.coverLetterArtifact.findUnique({ where: { id: pkg.coverLetterId }, select: { id: true, approvedAt: true, approval: true } });
    const prefs = (await db.masterResume.findUnique({ where: { userId }, select: { letterPreferences: true } }))?.letterPreferences ?? null;
    if (artifact) { const q = await enqueueTask(db, userId, letterReviewRequest({ applicationId: pkg.applicationId, artifact, resumeVersionId: pkg.resumeId, letterPreferences: prefs, mode: intelConfigFromEnv().defaultMode })); if (q.ok) { data.letterReviewRunId = q.value.id; retried.push("cover letter review"); } }
  }
  if (!retried.length) return fail("validation", "No step of this package has failed.");
  if (pkg.status === "review_ready" && (data.letterRunId === null || data.reviewRunId || data.letterReviewRunId)) data.status = "preparing";
  // A retried package announces its next outcome again (the dedupe key carries the retry count).
  if (data.status === "preparing") data.readyNotifiedRevision = null;
  const u = await db.applicationPackage.updateMany({ where: { id: pkg.id, status: pkg.status, revision: pkg.revision }, data });
  if (!u.count) return stale();
  await advancePackage(db, pkg.id, now);
  notifyWorkerLane(db, "packages", "studio");
  return { ok: true, value: { id: pkg.id, retried } };
}

/**
 * Package approval: approves the bound résumé (and letter) through the Studio's own approval (which refuses
 * unconfirmed blocking fact-guard claims and objective ATS failures), then records the exact pair and hashes.
 * Fails closed when the package changed since the button was shown, when the letter was written for another résumé
 * version, or when claims still need confirmation (that confirmation happens in the Studio, claim by claim).
 */
export async function approvePackage(db: PrismaClient, userId: string, packageId: string, revision: number, now = new Date()): Promise<MutationResult<{ id: string }>> {
  let pkg = await ownedPackage(db, userId, packageId);
  if (!pkg) return notFound();
  pkg = (await advancePackage(db, pkg.id, now))?.package ?? pkg;
  if (pkg.revision !== revision) return stale();
  if (pkg.status === "approved") return fail("duplicate", "This package is already approved.");
  if (pkg.status !== "review_ready") return fail("invalid_transition", pkg.status === "preparing" ? "The package is still being prepared." : "This package can no longer be approved.");
  if (!pkg.resumeId) return fail("validation", "There is no résumé to approve.");
  const view = await packageView(db, pkg);
  if (pkg.letterMode === "with_letter" && !view.letter) return fail("validation", "The cover letter is missing (it failed or is still running). Retry it, or approve the résumé alone in ProRez.");
  if (view.letter && !view.letter.boundToCurrent) return fail("validation", `The cover letter was written for résumé v${view.letter.writtenFor ?? "?"}. Regenerate it for the current résumé in the Studio first.`);
  if (view.letter && view.letter.semantic > 0 && !view.letter.approved) return fail("validation", `${view.letter.semantic} cover-letter statement(s) need your confirmation. Confirm them in the Studio, then approve.`);
  if (!view.resume!.approved) {
    const r = await approveVersion(db, userId, { kind: "resume", id: pkg.resumeId, acknowledged: [] });
    if (!r.ok && r.code !== "duplicate") return fail("validation", `Résumé not approved: ${r.message} Open Resume Studio to fix or confirm each flagged claim.`);
  }
  if (view.letter && !view.letter.approved) {
    const r = await approveVersion(db, userId, { kind: "cover_letter", id: view.letter.id, acknowledged: [] });
    if (!r.ok && r.code !== "duplicate") return fail("validation", `Cover letter not approved: ${r.message} Open the Studio to fix or confirm each flagged claim.`);
  }
  const [resume, letter] = await Promise.all([
    db.resumeArtifact.findFirst({ where: { id: pkg.resumeId, userId, approvedAt: { not: null } }, select: { id: true, contentHash: true, version: true } }),
    view.letter ? db.coverLetterArtifact.findFirst({ where: { id: view.letter.id, userId, approvedAt: { not: null } }, select: { id: true, contentHash: true, version: true } }) : Promise.resolve(null),
  ]);
  if (!resume?.contentHash || (view.letter && !letter?.contentHash)) return fail("validation", "The documents could not be approved.");
  const txRes = await db.$transaction(async (tx) => {
    // A Studio edit that landed after the package was last advanced: the shown version is no longer the newest.
    const [newestResume, newestLetter] = await Promise.all([
      tx.resumeArtifact.findFirst({ where: { applicationId: pkg!.applicationId, userId }, orderBy: { createdAt: "desc" }, select: { id: true } }),
      letter ? tx.coverLetterArtifact.findFirst({ where: { applicationId: pkg!.applicationId, userId }, orderBy: { createdAt: "desc" }, select: { id: true } }) : Promise.resolve(null),
    ]);
    if (newestResume?.id !== resume.id || (letter && newestLetter?.id !== letter.id)) return stale();
    const u = await tx.applicationPackage.updateMany({
      where: { id: pkg!.id, userId, status: "review_ready", revision, resumeId: resume.id, ...(letter ? { coverLetterId: letter.id } : {}) },
      data: {
        status: "approved", approvedAt: now, approvedBy: userId, approvedResumeId: resume.id, approvedResumeHash: resume.contentHash,
        approvedCoverLetterId: letter?.id ?? null, approvedCoverLetterHash: letter?.contentHash ?? null, updatedAt: now,
        ...(pkg!.progressMessageId ? { progressHash: null } : {}),
      },
    });
    if (!u.count) return stale();
    await tx.applicationEvent.create({ data: { applicationId: pkg!.applicationId, type: "package_approved", toValue: resume.id, source: "manual", message: `Approved résumé v${resume.version}${letter ? ` and cover letter v${letter.version}` : " (no cover letter)"} as the application package.`, metadata: { packageId: pkg!.id, channel: pkg!.source, resumeId: resume.id, resumeHash: resume.contentHash, coverLetterId: letter?.id ?? null, coverLetterHash: letter?.contentHash ?? null, revision }, occurredAt: now } });
    return { ok: true as const, value: { id: pkg!.id } };
  });
  if (txRes.ok && pkg.progressMessageId) notifyWorkerLane(db, "packages");
  return txRes;
}

/** Observed action: the owner asked ProRez for the employer link. Never a submission. */
export async function recordEmployerOpened(db: PrismaClient, userId: string, packageId: string, channel: "telegram" | "web", now = new Date()): Promise<MutationResult<{ url: string | null }>> {
  const pkg = await ownedPackage(db, userId, packageId);
  if (!pkg) return notFound();
  const view = await packageView(db, pkg);
  await db.applicationEvent.create({ data: { applicationId: pkg.applicationId, type: "employer_application_opened", source: "manual", message: "Opened the employer's application page from ProRez (this is not a submission).", metadata: { packageId: pkg.id, channel, observed: true, url: view.job.applicationUrl }, occurredAt: now } });
  await db.applicationPackage.update({ where: { id: pkg.id }, data: { handoff: { ...(pkg.handoff as object), employerOpenedAt: now.toISOString(), employerOpenedVia: channel } } });
  return { ok: true, value: { url: view.job.applicationUrl } };
}

export async function setHandoffDevice(db: PrismaClient, userId: string, packageId: string, device: "desktop" | "same_device"): Promise<MutationResult<{ id: string }>> {
  const pkg = await ownedPackage(db, userId, packageId);
  if (!pkg) return notFound();
  await db.applicationPackage.update({ where: { id: pkg.id }, data: { handoff: { ...(pkg.handoff as object), continueOn: device } } });
  return { ok: true, value: { id: pkg.id } };
}

/**
 * Owner-confirmed submission with the approved package documents, through the existing `markSubmitted` (which pins
 * the exact versions with a database trigger and appends the history events). Different documents: record the
 * submission in the Studio's "Apply & track" tab instead, choosing the versions actually sent.
 */
export async function recordPackageSubmitted(db: PrismaClient, userId: string, packageId: string, revision: number, today: string, now = new Date()): Promise<MutationResult<{ id: string }>> {
  const pkg = await ownedPackage(db, userId, packageId);
  if (!pkg) return notFound();
  if (pkg.status !== "approved" || !pkg.approvedResumeId) return fail("invalid_transition", "Approve the package before recording a submission.");
  if (pkg.revision !== revision) return stale();
  const r = await markSubmitted(db, userId, { applicationId: pkg.applicationId, resumeId: pkg.approvedResumeId, coverLetterId: pkg.approvedCoverLetterId, submittedOn: today, today, applicationUrl: null, requisitionId: null, note: "Recorded by you after submitting the employer's form (via Quick Apply)." });
  if (!r.ok) return r;
  await db.applicationPackage.updateMany({
    where: { id: pkg.id, status: "approved" },
    data: { status: "submitted", finishedAt: now, ...(pkg.progressMessageId ? { progressHash: null } : {}) },
  });
  if (pkg.progressMessageId) notifyWorkerLane(db, "packages");
  return { ok: true, value: { id: pkg.id } };
}

// ---------------------------------------------------------------------------
// Telemetry (actual usage of this package's runs; development benchmarks are never mixed in)
// ---------------------------------------------------------------------------

export async function telemetry(db: Db, pkg: Package, now: Date) {
  const runs = await loadRuns(db, pkg);
  const stage = (name: string, r: WorkflowRun | null) => {
    if (!r) return null;
    const res = result(r);
    const usage = (res.usage ?? {}) as { provider?: string; model?: string | null; inputTokens?: number; outputTokens?: number; reasoningTokens?: number; cachedInputTokens?: number };
    const sent = ((res.direct as { sent?: unknown[] } | undefined)?.sent ?? (res.calls as { sent?: unknown[] } | undefined)?.sent);
    // A run that existed before this package (reused draft, letter or review): its calls were not made for this package.
    const reused = r.createdAt.getTime() < pkg.createdAt.getTime();
    return {
      stage: name, status: r.status, attempts: r.attempts, provider: usage.provider ?? r.provider, model: usage.model ?? null, reused,
      modelCalls: reused ? 0 : Array.isArray(sent) ? sent.length : res.cached ? 0 : r.status === "succeeded" ? 1 : null,
      cacheHit: res.cached === true, inputTokens: reused ? 0 : usage.inputTokens ?? null, outputTokens: reused ? 0 : usage.outputTokens ?? null,
      reasoningTokens: reused ? 0 : usage.reasoningTokens ?? null, cachedInputTokens: reused ? 0 : usage.cachedInputTokens ?? null,
      queuedAt: r.startedAt.toISOString(), finishedAt: r.finishedAt?.toISOString() ?? null,
      elapsedMs: r.finishedAt ? r.finishedAt.getTime() - r.startedAt.getTime() : null,
      failure: r.status === "failed" ? classifyFailure(r.errorMessage) : null,
    };
  };
  const stages = [stage("resume", runs.resume), stage("review", runs.review), stage("letter", runs.letter), stage("letter_review", runs.letterReview)].filter(Boolean);
  const firstResumeMs = runs.resume?.finishedAt ? runs.resume.finishedAt.getTime() - pkg.createdAt.getTime() : null;
  return {
    stages, retries: pkg.retries,
    timeToFirstResumeMs: firstResumeMs, timeToReviewableMs: now.getTime() - pkg.createdAt.getTime(),
    note: "Token counts are what providers reported for this package's tasks; they are not subscription-quota percentages.",
  };
}

// ---------------------------------------------------------------------------
// Coordinator loop helpers (worker)
// ---------------------------------------------------------------------------

/**
 * Claims packages that actually need coordinator work (SKIP LOCKED: two workers never advance the same package at once).
 * Idle `review_ready`/`approved` packages that are already notified and have no newer Studio documents, missing review
 * bindings, dirty panels, or approval mismatches are skipped without taking a lease or re-hydrating evidence (M20.1A).
 */
export async function claimPackages(
  db: PrismaClient,
  owner: string,
  now: Date,
  limit = 10,
  opts: { includePanelRedraw?: boolean } = {},
): Promise<string[]> {
  const until = new Date(now.getTime() + 60_000);
  const cutoff = new Date(now.getTime() - 30 * 86_400_000);
  const includePanelRedraw = opts.includePanelRedraw !== false;
  const rows = await db.$queryRaw<{ id: string }[]>`
    UPDATE application_packages SET lease_owner = ${owner}, lease_expires_at = ${until}
    WHERE id IN (SELECT p.id FROM application_packages p
      WHERE (p.lease_expires_at IS NULL OR p.lease_expires_at <= ${now})
        AND p.updated_at > ${cutoff}
        AND (
          p.status = 'preparing'
          OR (
            p.status IN ('review_ready', 'approved')
            AND (
              (p.telegram_chat_id IS NOT NULL AND p.ready_notified_revision IS NULL AND EXISTS (
                SELECT 1 FROM telegram_connections tc WHERE tc.user_id = p.user_id AND tc.chat_id = p.telegram_chat_id
              ))
              OR (${includePanelRedraw} AND p.telegram_chat_id IS NOT NULL AND p.progress_message_id IS NOT NULL AND p.progress_hash IS NULL AND EXISTS (
                SELECT 1 FROM telegram_connections tc WHERE tc.user_id = p.user_id AND tc.chat_id = p.telegram_chat_id
              ))
              OR (p.resume_id IS NOT NULL AND EXISTS (
                SELECT 1 FROM resume_artifacts r
                WHERE r.application_id = p.application_id AND r.user_id = p.user_id AND r.id <> p.resume_id
                  AND r.created_at >= (SELECT cur.created_at FROM resume_artifacts cur WHERE cur.id = p.resume_id)
              ))
              OR (p.letter_mode = 'with_letter' AND p.cover_letter_id IS NOT NULL AND EXISTS (
                SELECT 1 FROM cover_letter_artifacts c
                WHERE c.application_id = p.application_id AND c.user_id = p.user_id AND c.id <> p.cover_letter_id
                  AND c.created_at >= (SELECT cur.created_at FROM cover_letter_artifacts cur WHERE cur.id = p.cover_letter_id)
              ))
              OR (p.resume_id IS NOT NULL AND p.review_run_id IS NULL AND EXISTS (
                SELECT 1 FROM workflow_runs w
                WHERE w.application_id = p.application_id AND w.task = 'alignment'
                  AND w.payload->>'kind' = 'intel_review' AND w.payload->>'artifactId' = p.resume_id
              ))
              OR (p.letter_mode = 'with_letter' AND p.cover_letter_id IS NOT NULL AND p.letter_review_run_id IS NULL AND EXISTS (
                SELECT 1 FROM workflow_runs w
                WHERE w.application_id = p.application_id AND w.task = 'alignment'
                  AND w.payload->>'kind' = 'intel_letter_review' AND w.payload->>'artifactId' = p.cover_letter_id
              ))
              OR (p.status = 'approved' AND (
                p.approved_resume_id IS DISTINCT FROM p.resume_id
                OR (CASE WHEN p.letter_mode = 'with_letter' THEN p.cover_letter_id ELSE NULL END) IS DISTINCT FROM p.approved_cover_letter_id
              ))
            )
          )
        )
      ORDER BY p.updated_at, p.id FOR UPDATE SKIP LOCKED LIMIT ${limit})
    RETURNING id::text AS id`;
  return rows.map((r) => r.id);
}

/** Releases a coordinator lease without touching `updated_at` (Prisma's `@updatedAt` would keep idle packages fresh forever). */
export async function releasePackage(db: PrismaClient, owner: string, id: string) {
  await db.$executeRaw`UPDATE application_packages SET lease_owner = NULL, lease_expires_at = NULL WHERE id = ${id}::uuid AND lease_owner = ${owner}`;
}
