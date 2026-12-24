/**
 * ProRez Bridge: a separate browser extension (LinkedIn) that asks ProRez for a job, a fit check, a résumé + cover
 * letter package, its progress and the approved files. Off by default (`PROREZ_BRIDGE_API=on` +
 * `PROREZ_BRIDGE_EXTENSION_IDS`). Everything here reuses existing ProRez services unchanged:
 *   job      → createManualJob (same duplicate rules; an exact duplicate returns the existing job)
 *   fit      → rankJob, the deterministic recommendation engine (0 AI calls, nothing saved)
 *   package  → requestPackage(source "web", client "bridge" in handoff; no Telegram chat), the Quick Apply pipeline
 *   status   → packageView, projected to the fields the card needs
 *   document → approved versions from Studio exports; a missing export is queued for the worker (deterministic, 0 AI calls)
 *   draft    → the package's current version before approval (0 AI calls), never stored as a document (./draft.ts)
 * Approval stays in ProRez: the status carries a link to the review page, and no endpoint approves or submits.
 */
import { createHash } from "node:crypto";
import type { PrismaClient } from "../generated/prisma/client";
import type { ObjectStore } from "../documents/store";
import { readVersion } from "../documents/service";
import { createManualJob } from "../jobs/service";
import { parseManualJobInput } from "../jobs/schema";
import { classifyEmployment } from "../ats/classify";
import { inferJobType, parseLinkedInLocation } from "../jobs/linkedin/normalize";
import { rankJob, type RecommendationJob } from "../recommend/engine";
import { recommendationProfile } from "../recommend/service";
import { enqueueTask } from "../studio/service";
import { loadDraft, readDraftPdf, type DocumentKind } from "./draft";
import { activePackageForJob, ownedPackage, packageView, requestPackage, type Package } from "../quick-apply/service";

export type BridgeFail = { ok: false; status: number; code: string; message: string; [extra: string]: unknown };
export type BridgeOk<T> = { ok: true; value: T };
const fail = (status: number, code: string, message: string, extra: Record<string, unknown> = {}): BridgeFail => ({ ok: false, status, code, message, ...extra });

/** The ProRez page where the owner reviews and approves (relative; Bridge prefixes its configured ProRez URL). */
export const reviewPath = (jobId: string) => `/jobs/${encodeURIComponent(jobId)}/apply`;

export interface BridgePackageSummary { id: string; status: string; revision: number; generation: number; letterMode: string; reviewUrl: string }
const packageSummary = (p: Package): BridgePackageSummary => ({ id: p.id, status: p.status, revision: p.revision, generation: p.generation, letterMode: p.letterMode, reviewUrl: reviewPath(p.jobId) });

// ---------------------------------------------------------------------------------------------------------------
// Job
// ---------------------------------------------------------------------------------------------------------------

export interface BridgeJobInput {
  url: string; title: string; company: string; description: string;
  city?: string; province?: string; arrangement?: string; jobType?: string; term?: string; durationMonths?: string;
  location?: string;
  /** Possible duplicates the owner confirmed are different postings (job ids from an earlier `possible_duplicate`). */
  confirmSeparateFrom?: string[];
}
export interface BridgeJobResult {
  outcome: "created" | "existing";
  job: { id: string; title: string; company: string; reviewUrl: string };
  package: BridgePackageSummary | null;
}

/** Adds the posting as a ProRez job, or returns the job it already is. Possible (uncertain) duplicates are never merged silently. */
export async function bridgeJob(db: PrismaClient, userId: string, input: BridgeJobInput, now = new Date()): Promise<BridgeOk<BridgeJobResult> | BridgeFail> {
  // Never guessed: a title that states no level is sent back for the owner to choose.
  const classified = classifyEmployment(input.title, null);
  const jobType = input.jobType || (classified.ok ? classified.jobType : inferJobType(input.title));
  if (!jobType) return fail(409, "job_type_needed", "ProRez needs the employment type for this posting.");
  // A job's location is all three parts or none, so a posting that states no arrangement is saved without one.
  const shown = input.location ? parseLinkedInLocation(input.location) : null;
  const place = input.city && input.province && input.arrangement ? input : shown && shown.arrangementStated !== false ? shown : null;
  const parsed = parseManualJobInput({
    jobUrl: input.url, description: input.description, company: input.company, title: input.title,
    city: place?.city ?? "", province: place?.province ?? "", arrangement: place?.arrangement ?? "", jobType,
    durationMonths: input.durationMonths ?? "", term: input.term ?? "", experienceRequirement: "", disciplines: [],
    salaryMin: "", salaryMax: "", salaryCurrency: "", salaryPeriod: "", notes: "Added from ProRez Bridge.",
  }, "create");
  if (!parsed.ok) return fail(400, "invalid_job", "The posting could not be saved as it is.", { fieldErrors: parsed.fieldErrors, formErrors: parsed.formErrors });
  const r = await createManualJob(db, parsed.job, { confirmSeparateFrom: input.confirmSeparateFrom, now });
  const view = async (jobId: string, outcome: BridgeJobResult["outcome"]): Promise<BridgeOk<BridgeJobResult> | BridgeFail> => {
    const job = await db.jobPosting.findUnique({ where: { id: jobId }, select: { id: true, title: true, company: true } });
    if (!job) return fail(404, "job_missing", "That job no longer exists in ProRez.");
    const pkg = await activePackageForJob(db, userId, job.id);
    return { ok: true, value: { outcome, job: { ...job, reviewUrl: reviewPath(job.id) }, package: pkg ? packageSummary(pkg) : null } };
  };
  if (r.ok) return view(r.value.job.id, "created");
  if (r.code === "duplicate") {
    const existing = r.existingId ?? r.duplicates?.find((d) => d.strength === "exact" || d.strength === "likely")?.jobId ?? r.duplicates?.[0]?.jobId;
    if (existing) return view(existing, "existing");
  }
  if (r.code === "possible_duplicate") {
    return fail(409, "possible_duplicate", r.message, { candidates: (r.duplicates ?? []).map((d) => ({ jobId: d.jobId, title: d.title, company: d.company, location: d.location, reasons: d.reasons.map((x) => x.message) })) });
  }
  if (r.code === "validation") return fail(400, "invalid_job", r.message, { fieldErrors: r.fieldErrors ?? {} });
  return fail(500, r.code, r.message);
}

// ---------------------------------------------------------------------------------------------------------------
// Fit check (deterministic; nothing is written)
// ---------------------------------------------------------------------------------------------------------------

export interface BridgeFitInput { jobId?: string; posting?: { title: string; description: string; jobType?: string; city?: string; province?: string; arrangement?: string; location?: string } }
export interface BridgeFit {
  category: string; score: number; explanation: string;
  matched: { skill: string; status: string; via: string | null }[];
  missing: { skill: string; priority: string }[];
  gates: string[];
  /** Named skills in the posting against the record. A skill-name check, not the AI qualification score. */
  coverage: Record<"required" | "preferred" | "unstated", { met: number; transferable: number; total: number }>;
  modelCalls: 0;
}

export async function bridgeFit(db: PrismaClient, userId: string, input: BridgeFitInput): Promise<BridgeOk<BridgeFit> | BridgeFail> {
  let job: RecommendationJob;
  if (input.jobId) {
    const j = await db.jobPosting.findUnique({ where: { id: input.jobId }, include: { locations: { orderBy: { position: "asc" } } } });
    if (!j) return fail(404, "job_missing", "That job no longer exists in ProRez.");
    job = { title: j.title, summary: j.summary, description: j.description, responsibilities: j.responsibilities, qualifications: j.qualifications, experienceRequirement: j.experienceRequirement, jobType: j.jobType,
      locations: j.locations.map(({ city, province, arrangement, arrangementStated }) => ({ city, province, arrangement, arrangementStated })) };
  } else if (input.posting) {
    const p = input.posting;
    // Read the posting as capture would, so the answer does not change once the job is saved.
    const shown = p.location ? parseLinkedInLocation(p.location) : null;
    const classified = classifyEmployment(p.title, null);
    job = { title: p.title, summary: p.description.slice(0, 600), description: p.description, responsibilities: [], qualifications: [], experienceRequirement: null, jobType: p.jobType ?? (classified.ok ? classified.jobType : inferJobType(p.title)) ?? "unknown",
      locations: p.city ? [{ city: p.city, province: p.province ?? null, arrangement: p.arrangement ?? "unknown", arrangementStated: !!p.arrangement }] : shown ? [{ city: shown.city, province: shown.province, arrangement: shown.arrangement, arrangementStated: shown.arrangementStated !== false }] : [] };
  } else return fail(400, "invalid", "Send a jobId or the posting text.");
  const loaded = await recommendationProfile(db, userId);
  if (!loaded) return fail(404, "no_profile", "No ProRez profile to compare against.");
  const r = rankJob(job, loaded.profile);
  const skills = r.requirements.skills;
  const coverage = (priority: string) => {
    const of = skills.filter((s) => s.priority === priority);
    return { met: of.filter((s) => s.status === "direct").length, transferable: of.filter((s) => s.status.endsWith("_transfer")).length, total: of.length };
  };
  return { ok: true, value: {
    category: r.category, score: r.score, explanation: r.explanation,
    matched: skills.filter((s) => s.status === "direct" || s.status.endsWith("_transfer")).map((s) => ({ skill: s.name, status: s.status, via: s.status === "direct" ? null : s.fromSkill })),
    missing: skills.filter((s) => s.status === "missing" || s.status === "gap").map((s) => ({ skill: s.name, priority: s.priority })),
    gates: r.gates, coverage: { required: coverage("required"), preferred: coverage("preferred"), unstated: coverage("unknown") }, modelCalls: 0,
  } };
}

// ---------------------------------------------------------------------------------------------------------------
// Package: start and status
// ---------------------------------------------------------------------------------------------------------------

export async function bridgeStartPackage(db: PrismaClient, userId: string, input: { jobId: string; letter?: boolean; reuseDraft?: boolean; documents?: "both" | "resume" | "cover_letter"; regenerate?: { packageId: string; revision: number } }, now = new Date()): Promise<BridgeOk<{ outcome: "started" | "existing"; package: BridgePackageSummary; concerns: string[] }> | BridgeFail> {
  const job = await db.jobPosting.findUnique({ where: { id: input.jobId }, select: { id: true } });
  if (!job) return fail(404, "job_missing", "That job no longer exists in ProRez.");
  const documents = input.documents ?? (input.letter === false ? "resume" : "both");
  let reuseDraft = input.reuseDraft ?? false;
  if (documents === "cover_letter") {
    // A letter is written for a résumé version, so "cover letter only" needs one; a résumé is never generated silently.
    const resume = await db.resumeArtifact.findFirst({ where: { userId, jobId: input.jobId }, select: { id: true } });
    if (!resume && !(await activePackageForJob(db, userId, input.jobId))) return fail(409, "no_resume", "There is no résumé for this job yet. Generate both, or write the résumé first.");
    reuseDraft = true;
  }
  if (input.regenerate && (await activePackageForJob(db, userId, input.jobId))?.status === "preparing") return fail(409, "still_running", "ProRez is still working on this package. Wait until it finishes, then ask for a new version.");
  const regenerate = input.regenerate && { ...input.regenerate, keepResume: documents === "cover_letter" };
  // No chatId: Telegram only acts on packages with a chat, so a Bridge package never sends Telegram messages.
  const r = await requestPackage(db, userId, { jobId: input.jobId, letterMode: documents === "resume" ? "resume_only" : "with_letter", reuseDraft, source: "web", client: "bridge", chatId: null, ...(regenerate && { regenerate }) }, now);
  if (r.kind === "blocked") return fail(409, "blocked", r.reason);
  return { ok: true, value: { outcome: r.kind === "started" ? "started" : "existing", package: packageSummary(r.package), concerns: r.kind === "started" ? r.concerns.map((c) => `${c.label}: ${c.quote}`) : [] } };
}

export interface BridgePackageStatus {
  package: BridgePackageSummary & { client: string };
  job: { id: string; title: string; company: string };
  stages: { id: string; label: string; status: string; detail: string | null }[];
  resume: { id: string; version: string; approved: boolean } | null;
  letter: { id: string; version: string; approved: boolean } | null;
  scores: { ats: number | null; qualification: number | null; utilization: number | null; hiring: number | null; letter: number | null };
  /** Files Bridge may download now: only approved versions. */
  documents: { resume: boolean; coverLetter: boolean };
  blocking: string[]; warnings: string[];
  /** True while generation or review is still running (poll only while this is true). */
  running: boolean;
}

export async function bridgePackageStatus(db: PrismaClient, userId: string, packageId: string): Promise<BridgeOk<BridgePackageStatus> | BridgeFail> {
  const pkg = await ownedPackage(db, userId, packageId);
  if (!pkg) return fail(404, "no_package", "No such package.");
  const v = await packageView(db, pkg);
  return { ok: true, value: {
    package: { ...packageSummary(pkg), client: (pkg.handoff as { client?: string } | null)?.client ?? pkg.source },
    job: { id: v.job.id, title: v.job.title, company: v.job.company },
    stages: v.stages.map((s) => ({ id: s.id, label: s.label, status: s.status, detail: s.detail })),
    resume: v.resume ? { id: v.resume.id, version: v.resume.version, approved: v.resume.approved } : null,
    letter: v.letter ? { id: v.letter.id, version: v.letter.version, approved: v.letter.approved } : null,
    scores: { ats: v.scores.ats ?? null, qualification: v.scores.qualification, utilization: v.scores.utilization ?? null, hiring: v.scores.hiring, letter: v.scores.letter },
    documents: { resume: !!pkg.approvedResumeId, coverLetter: !!pkg.approvedCoverLetterId },
    blocking: v.blocking, warnings: v.warnings,
    running: pkg.status === "preparing" || v.stages.some((s) => s.status === "queued" || s.status === "running" || s.status === "pending"),
  } };
}

// ---------------------------------------------------------------------------------------------------------------
// Versions (read only)
// ---------------------------------------------------------------------------------------------------------------

export interface BridgeVersion { id: string; version: string; createdAt: string; current: boolean; approved: boolean }

/** Every résumé and letter version of the package's application, newest first. Lists metadata only, never content. */
export async function bridgeVersions(db: PrismaClient, userId: string, packageId: string): Promise<BridgeOk<{ resume: BridgeVersion[]; letter: BridgeVersion[] }> | BridgeFail> {
  const pkg = await ownedPackage(db, userId, packageId);
  if (!pkg) return fail(404, "no_package", "No such package.");
  const query = { where: { applicationId: pkg.applicationId, userId }, orderBy: { createdAt: "desc" as const }, take: 20, select: { id: true, version: true, createdAt: true } };
  const [resumes, letters] = await Promise.all([db.resumeArtifact.findMany(query), db.coverLetterArtifact.findMany(query)]);
  const view = (rows: typeof resumes, current: string | null, approved: string | null): BridgeVersion[] =>
    rows.map((r) => ({ id: r.id, version: r.version, createdAt: r.createdAt.toISOString(), current: r.id === current, approved: r.id === approved }));
  return { ok: true, value: { resume: view(resumes, pkg.resumeId, pkg.approvedResumeId), letter: view(letters, pkg.coverLetterId, pkg.approvedCoverLetterId) } };
}

// ---------------------------------------------------------------------------------------------------------------
// History (read only)
// ---------------------------------------------------------------------------------------------------------------

export interface BridgeHistoryItem {
  packageId: string; jobId: string; title: string; company: string; postingUrl: string | null;
  packageStatus: string; client: string; submissionStatus: string; submittedAt: string | null; updatedAt: string; reviewUrl: string;
}

/** The owner's latest application packages (one per job), for the extension's history list. Narrow columns only. */
export async function bridgeHistory(db: PrismaClient, userId: string, limit = 25): Promise<BridgeOk<{ items: BridgeHistoryItem[] }>> {
  const packages = await db.applicationPackage.findMany({
    where: { userId }, orderBy: { updatedAt: "desc" }, take: limit * 2,
    select: { id: true, jobId: true, applicationId: true, status: true, source: true, handoff: true, updatedAt: true },
  });
  const latest = [...new Map([...packages].reverse().map((p) => [p.jobId, p])).values()].reverse().slice(0, limit);
  const [jobs, applications] = await Promise.all([
    db.jobPosting.findMany({ where: { id: { in: latest.map((p) => p.jobId) } }, select: { id: true, title: true, company: true, postingUrl: true } }),
    db.application.findMany({ where: { id: { in: latest.map((p) => p.applicationId) } }, select: { id: true, submissionStatus: true, submittedAt: true } }),
  ]);
  const job = new Map(jobs.map((j) => [j.id, j])), app = new Map(applications.map((a) => [a.id, a]));
  return { ok: true, value: { items: latest.flatMap((p) => {
    const j = job.get(p.jobId);
    return j ? [{ packageId: p.id, jobId: j.id, title: j.title, company: j.company, postingUrl: j.postingUrl, packageStatus: p.status,
      client: (p.handoff as { client?: string } | null)?.client ?? p.source, submissionStatus: app.get(p.applicationId)?.submissionStatus ?? "not_submitted",
      submittedAt: app.get(p.applicationId)?.submittedAt?.toISOString() ?? null, updatedAt: p.updatedAt.toISOString(), reviewUrl: reviewPath(j.id) }] : [];
  }) } };
}

// ---------------------------------------------------------------------------------------------------------------
// Document: approved files only, with a checksum
// ---------------------------------------------------------------------------------------------------------------

export interface BridgeDocument { bytes: Uint8Array; sha256: string; mimeType: string; filename: string; artifactId: string; format: "pdf" | "docx" }
const sha256 = (b: Uint8Array) => createHash("sha256").update(b).digest("hex");

export async function bridgeDocument(db: PrismaClient, store: ObjectStore, userId: string, packageId: string, kind: DocumentKind, format: "pdf" | "docx", runId?: string): Promise<BridgeOk<BridgeDocument> | BridgeFail> {
  const pkg = await ownedPackage(db, userId, packageId);
  if (!pkg) return fail(404, "no_package", "No such package.");
  const artifactId = kind === "resume" ? pkg.approvedResumeId : pkg.approvedCoverLetterId;
  if (!artifactId) return fail(409, "not_approved", `Approve the ${kind === "resume" ? "résumé" : "cover letter"} in ProRez first.`, { reviewUrl: reviewPath(pkg.jobId) });
  // Stale approval: the approval binds the exact version and its content hash. A newer version of the same document (an
  // edit or regeneration the coordinator has not processed yet) or a changed hash means the approval no longer stands.
  const approvedHash = kind === "resume" ? pkg.approvedResumeHash : pkg.approvedCoverLetterHash;
  const sel = { where: { applicationId: pkg.applicationId, userId }, orderBy: { createdAt: "desc" as const }, select: { id: true } };
  const [newest, approved] = kind === "resume"
    ? await Promise.all([db.resumeArtifact.findFirst(sel), db.resumeArtifact.findFirst({ where: { id: artifactId, userId }, select: { contentHash: true } })])
    : await Promise.all([db.coverLetterArtifact.findFirst(sel), db.coverLetterArtifact.findFirst({ where: { id: artifactId, userId }, select: { contentHash: true } })]);
  if (!approved || newest?.id !== artifactId || (approvedHash && approved.contentHash !== approvedHash)) {
    return fail(409, "stale_approval", `The ${kind === "resume" ? "résumé" : "cover letter"} changed after approval. Review and approve the latest version in ProRez.`, { reviewUrl: reviewPath(pkg.jobId) });
  }
  const find = () => db.careerDocumentVersion.findMany({
    where: { document: { userId, kind }, structuredContent: { path: ["artifactId"], equals: artifactId } },
    orderBy: { createdAt: "desc" }, select: { id: true, sha256: true, sizeBytes: true, mimeType: true, originalFilename: true, structuredContent: true },
  });
  const pick = (rows: Awaited<ReturnType<typeof find>>, format: string) => rows.find((r) => { const sc = r.structuredContent as { format?: string; formatOverride?: boolean } | null; return sc?.format === format && sc.formatOverride !== true; });
  const rows = await find();
  const row = pick(rows, format);
  // Nothing exported yet: the worker makes both files from the exact approved version with its approved format.
  if (!row && !pick(rows, "pdf")) return prepareInWorker(db, userId, { applicationId: pkg.applicationId, kind, artifactId, draft: false, runId });
  if (!row) return fail(404, "not_exported", "No Word file has been exported for this approved version yet. Export it in ProRez (Studio → Export).", { reviewUrl: reviewPath(pkg.jobId) });
  const file = await readVersion(db, store, { userId, versionId: row.id }).catch(() => null);
  if (!file || sha256(file.bytes) !== row.sha256 || file.bytes.length !== row.sizeBytes) return fail(410, "document_gone", "The stored file is missing or failed its integrity check.");
  return { ok: true, value: { bytes: file.bytes, sha256: row.sha256, mimeType: row.mimeType, filename: row.originalFilename, artifactId, format } };
}

/**
 * Files the background worker makes (Chromium never runs in the web server). The first request queues the task and answers
 * 202 `preparing` with its `runId`; the caller asks again with that id until the file is there or the task has failed.
 */
async function prepareInWorker(db: PrismaClient, userId: string, input: { applicationId: string; kind: DocumentKind; artifactId: string; draft: boolean; runId?: string }): Promise<BridgeFail> {
  const preparing = (runId: string) => fail(202, "preparing", "ProRez is preparing the file.", { runId });
  if (input.runId) {
    const run = await db.workflowRun.findFirst({ where: { id: input.runId, userId, applicationId: input.applicationId, task: "export" }, select: { status: true, errorMessage: true } });
    if (!run) return fail(404, "no_task", "ProRez no longer has this request. Try the download again.");
    if (run.status === "queued" || run.status === "running") return preparing(input.runId);
    // A worker started before drafts existed runs the task as an ordinary export and refuses the unapproved version.
    if (input.draft && run.errorMessage?.startsWith("Approve this version")) return fail(409, "worker_outdated", "Restart ProRez's background worker (worker:cloud) once, then try again.");
    return fail(409, "export_failed", run.status === "succeeded" ? "The document changed while its file was being made. Try the download again." : run.errorMessage ?? "ProRez could not make the file.");
  }
  // Approved versions use the same task, and the same key, as Studio's own Export button.
  const queued = await enqueueTask(db, userId, {
    applicationId: input.applicationId, task: "export", payload: { artifactKind: input.kind, artifactId: input.artifactId, ...(input.draft ? { draft: true } : { useCurrentFormat: false }) },
    dedupeKey: `export:${input.artifactId}:${input.draft ? "draft" : "approved"}`, ...(input.draft && { label: "Draft PDF for ProRez Bridge" }),
  });
  return queued.ok ? preparing(queued.value.id) : fail(409, "export_failed", queued.message);
}

/**
 * The package's current résumé or letter before approval (also while its review runs), in the application's current format.
 * Nothing is stored as a document or approved, so approved downloads and submissions, which read only approved versions
 * and stored files, cannot pick a draft up.
 */
export async function bridgeDraft(db: PrismaClient, userId: string, packageId: string, kind: DocumentKind, format: "pdf" | "docx", runId?: string): Promise<BridgeOk<BridgeDocument> | BridgeFail> {
  const pkg = await ownedPackage(db, userId, packageId);
  if (!pkg) return fail(404, "no_package", "No such package.");
  const label = kind === "resume" ? "résumé" : "cover letter";
  const artifactId = kind === "resume" ? pkg.resumeId : pkg.coverLetterId;
  if (!artifactId) return fail(409, "not_generated", `The ${label} has not been generated yet.`);
  const draft = await loadDraft(db, userId, { applicationId: pkg.applicationId, jobId: pkg.jobId, kind, artifactId });
  if (!draft) return fail(404, "document_gone", `The ${label} is no longer available.`);
  const bytes = format === "docx" ? draft.docx() : await readDraftPdf(draft.cache);
  if (!bytes) return prepareInWorker(db, userId, { applicationId: pkg.applicationId, kind, artifactId, draft: true, runId });
  const mimeType = format === "pdf" ? "application/pdf" : "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
  return { ok: true, value: { bytes, sha256: sha256(bytes), mimeType, filename: draft.filename(format), artifactId, format } };
}
