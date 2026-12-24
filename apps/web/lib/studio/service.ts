/**
 * Application Preparation Studio persistence (Milestone 6). Every function
 * takes the authenticated owner's user id and scopes every read and write to
 * it; another account's records return not_found.
 *
 * Reused models: applications (the workspace, one per job), resume_artifacts /
 * cover_letter_artifacts (one row = one immutable version), workflow_runs
 * (generation/export tasks), application_events (history), career_documents
 * (exported files in private storage), job_description_snapshots.
 */
import { applicationFormat, FORMAT_VERSION, formatKey, formatSchema, type FormatPreferences, type FormatSettings } from "./format";
import { intelTaskContract } from "./protocol";
import { notifyWorkerLane } from "../worker/pg-wakeup";
import { markEvidenceMutated } from "../cache/evidence-cache";
import type { TemplateId } from "./render";
import { createHash, randomUUID } from "node:crypto";
import type { Prisma, PrismaClient } from "../generated/prisma/client";
import { planSubmissionChange } from "../applications/transitions";
import { assessDescription } from "../jobs/description";
import { fail, prismaErrorCode, type MutationResult } from "../mutations/result";
import { projectConfigFromEnv } from "../projects/config";
import { checkBudget } from "../projects/usage";
import { analyzeRequirements } from "../recommend/engine";
import { letterContentChecks, resumeContentChecks } from "./ats";
import { contentHash, letterContentSchema, resumeContentSchema, type LetterContent, type ResumeContent } from "./content";
import { blocking, guardLetter, guardResume, type GuardIssue, type LetterGuardOptions } from "./facts";
import { letterSettings, withApplicationLetter, withDisplayName, withEmployerNotes, type LetterRequirement } from "./letter-settings";
import { addAnswer, readVoiceProfile, type VoiceScope } from "./voice-profile";
import { baseResume, CLAIMED_SKILL_STATES, loadEvidence, type Evidence, type ResumePreferences } from "./master";
import { applyTargetedPresentationRules, restoredContent } from "./presentation";
import { unifyProjectFormat } from "./project-format";
import { REFERENCE_LAYOUT, referenceDate, referenceTemplateEnabled } from "./letter-reference";
import { applyDecisions, type Decision, type JobContext, type LetterOptions, type Proposal } from "./proposals";
import { providerUnavailable, studioAiConfigFromEnv, type ProviderName } from "./providers";
import { GEMINI_CONSENT_VERSION } from "./provider-meta";
import { INTEL_SCHEMA_VERSION, intelConfigFromEnv, isQualityMode, modeLabel, modelFor, type QualityMode } from "../intelligence/config";

type Tx = Prisma.TransactionClient;
type Db = PrismaClient | Tx;

// ---------------------------------------------------------------------------
// Job context
// ---------------------------------------------------------------------------

export function jobHash(j: { title: string; company: string; description: string | null; responsibilities: string[]; qualifications: string[] }): string {
  return createHash("sha256").update(JSON.stringify([j.title, j.company, j.description ?? "", j.responsibilities, j.qualifications])).digest("hex").slice(0, 32);
}

export interface JobCompleteness { status: "complete" | "incomplete" | "missing"; message: string | null; hasRequirements: boolean }

export function jobCompleteness(j: { description: string | null; qualifications: string[]; responsibilities: string[] }): JobCompleteness {
  const a = assessDescription(j.description);
  const hasRequirements = j.qualifications.length > 0 || /\b(?:qualifications|requirements|what you (?:bring|have|need)|you have|we.re looking for|must have|skills)\b/i.test(j.description ?? "");
  const message = a.message ?? (hasRequirements ? null : "No qualifications or requirements were found in the description. Paste the full posting so tailoring and alignment can use them.");
  return { status: a.status === "complete" && !hasRequirements ? "incomplete" : a.status, message, hasRequirements };
}

export async function loadJobContext(db: Db, jobId: string): Promise<(JobContext & { completeness: JobCompleteness; isDemo: boolean }) | null> {
  const j = await db.jobPosting.findUnique({ where: { id: jobId }, include: { locations: { select: { city: true, province: true, arrangement: true } } } });
  if (!j) return null;
  return {
    id: j.id, title: j.title, company: j.company, description: j.description ?? j.summary ?? "", responsibilities: j.responsibilities, qualifications: j.qualifications,
    postingUrl: j.postingUrl, hash: jobHash({ ...j, description: j.description ?? j.summary }), isDemo: j.isDemo,
    locations: j.locations.map((l) => [l.city, l.province, l.arrangement].filter(Boolean).join(" ")).join("; "),
    completeness: jobCompleteness({ description: j.description ?? j.summary, qualifications: j.qualifications, responsibilities: j.responsibilities }),
  };
}

/** Replaces an incomplete description with the full posting text the owner pasted (kept as an immutable snapshot). */
export async function supplementDescription(db: PrismaClient, userId: string, input: { jobId: string; description: string; expectedVersion: number }): Promise<MutationResult<{ jobId: string }>> {
  const text = input.description.replace(/\r\n/g, "\n").trim();
  if (text.length < 80) return fail("validation", "Paste the full job description (at least 80 characters).");
  if (text.length > 60_000) return fail("validation", "The description is too long (60,000 characters maximum).");
  return db.$transaction(async (tx) => {
    const app = await tx.application.findFirst({ where: { jobId: input.jobId, userId }, select: { id: true } });
    if (!app) return fail("not_found", "Open this job's application workspace first.");
    const updated = await tx.jobPosting.updateMany({ where: { id: input.jobId, version: input.expectedVersion }, data: { description: text, version: { increment: 1 } } });
    if (updated.count !== 1) return fail("version_conflict", "The job changed while you were editing. Reload and try again.");
    const hash = createHash("sha256").update(text).digest("hex");
    await tx.jobDescriptionSnapshot.createMany({ data: [{ jobId: input.jobId, content: text, contentHash: hash, source: "manual_edit" }], skipDuplicates: true });
    await tx.jobEvent.create({ data: { jobId: input.jobId, type: "description_added", message: "Full description pasted in the application workspace." } });
    return { ok: true as const, value: { jobId: input.jobId } };
  });
}

// ---------------------------------------------------------------------------
// Workspace
// ---------------------------------------------------------------------------

export async function ownedApplication(db: Db, userId: string, applicationId: string) {
  return db.application.findFirst({ where: { id: applicationId, userId } });
}

/**
 * Opens (or creates) the preparation workspace for a job (M14B B3).
 * By default (`seedStarterDraft: false`), creates the application workspace cleanly
 * without seeding a generic base résumé so the first independently generated
 * job-specific résumé becomes V1. Pass `seedStarterDraft: true` only when an
 * explicit deterministic starting draft is requested.
 */
export async function startWorkspace(
  db: PrismaClient,
  userId: string,
  jobId: string,
  pageLimit: 1 | 2 = 1,
  opts: { seedStarterDraft?: boolean } = {},
): Promise<MutationResult<{ applicationId: string; created: boolean }>> {
  const job = await loadJobContext(db, jobId);
  if (!job) return fail("not_found", "This job no longer exists.");
  const evidence = await loadEvidence(db, userId);
  if (!evidence.experiences.length) return fail("validation", "Add your experience to the master résumé first.");
  try {
    return await db.$transaction(async (tx) => {
      let app = await tx.application.findUnique({ where: { jobId } });
      let created = false;
      if (app && app.userId && app.userId !== userId) return fail("not_found", "This job no longer exists.");
      const observation = await tx.sourceObservation.findFirst({ where: { jobId }, orderBy: { lastSeenAt: "desc" }, select: { externalId: true } }).catch(() => null);
      if (!app) {
        app = await tx.application.create({ data: { id: `app-${randomUUID()}`, jobId, mode: "quick_apply", userId, applicationUrl: job.postingUrl, requisitionId: observation?.externalId ?? null } });
        await tx.applicationEvent.create({ data: { applicationId: app.id, type: "created", toValue: "quick_apply", message: "Opened the application workspace.", source: "manual" } });
        const posting = await tx.jobPosting.findUnique({ where: { id: jobId }, select: { discoveryStatus: true } });
        if (posting?.discoveryStatus === "discovered") {
          await tx.jobPosting.update({ where: { id: jobId }, data: { discoveryStatus: "saved" } });
          await tx.jobEvent.create({ data: { jobId, type: "discovery_status_changed", fromValue: "discovered", toValue: "saved", message: "Saved automatically when you opened the application workspace." } });
        }
        created = true;
      } else if (!app.userId) {
        app = await tx.application.update({ where: { id: app.id }, data: { userId, applicationUrl: app.applicationUrl ?? job.postingUrl, requisitionId: app.requisitionId ?? observation?.externalId ?? null } });
      }
      if (opts.seedStarterDraft) {
        const hasResume = await tx.resumeArtifact.findFirst({ where: { applicationId: app.id, userId }, select: { id: true } });
        if (!hasResume) {
          const skills = analyzeRequirements({ title: job.title, summary: "", description: job.description, responsibilities: job.responsibilities, qualifications: job.qualifications, experienceRequirement: null, jobType: "", locations: [] }).skills.map((s) => s.skillId);
          await createResumeVersion(tx, { userId, applicationId: app.id, jobId, content: baseResume(evidence, skills, pageLimit), source: "master", parentId: null, jobDescriptionHash: job.hash });
        }
      }
      return { ok: true as const, value: { applicationId: app.id, created } };
    }, { timeout: 20_000 });
  } catch (error) {
    if (prismaErrorCode(error) === "P2002") return startWorkspace(db, userId, jobId, pageLimit, opts);
    throw error;
  }
}

/** Explicit manual drafting option: creates a deterministic starting draft from the master résumé (never called silently by independent AI generation, M14B B3). */
export async function createStarterDraft(
  db: PrismaClient,
  userId: string,
  applicationId: string,
  pageLimit: 1 | 2 = 1,
): Promise<MutationResult<{ id: string }>> {
  const app = await ownedApplication(db, userId, applicationId);
  if (!app) return fail("not_found", "This application workspace no longer exists.");
  const job = await loadJobContext(db, app.jobId);
  if (!job) return fail("not_found", "This job no longer exists.");
  const evidence = await loadEvidence(db, userId);
  if (!evidence.experiences.length) return fail("validation", "Add your experience to the master résumé first.");
  const skills = analyzeRequirements({ title: job.title, summary: "", description: job.description, responsibilities: job.responsibilities, qualifications: job.qualifications, experienceRequirement: null, jobType: "", locations: [] }).skills.map((s) => s.skillId);
  const v = await createResumeVersion(db, {
    userId,
    applicationId: app.id,
    jobId: app.jobId,
    content: baseResume(evidence, skills, pageLimit),
    source: "master",
    parentId: null,
    jobDescriptionHash: job.hash,
  });
  return { ok: true, value: { id: v.id } };
}

// ---------------------------------------------------------------------------
// Versions
// ---------------------------------------------------------------------------

async function nextVersion(tx: Db, model: "resume" | "letter", applicationId: string): Promise<number> {
  const rows = model === "resume"
    ? await tx.resumeArtifact.findMany({ where: { applicationId }, select: { version: true } })
    : await tx.coverLetterArtifact.findMany({ where: { applicationId }, select: { version: true } });
  return rows.reduce((m, r) => Math.max(m, Number.parseInt(r.version, 10) || 0), 0) + 1;
}

export async function createResumeVersion(tx: Db, input: { userId: string; applicationId: string; jobId: string; content: ResumeContent; source: "master" | "ai_proposal" | "manual" | "restore"; parentId: string | null; jobDescriptionHash: string; baseTemplate?: string }) {
  let content = resumeContentSchema.parse(input.content);
  const parent = input.parentId ? await tx.resumeArtifact.findFirst({ where: { id: input.parentId, userId: input.userId }, select: { id: true, contentHash: true, content: true } }) : null;
  // Last check for every AI-written version, whatever path wrote it: one Projects format (owner rule).
  if (input.source === "ai_proposal") {
    const base = parent?.content ? resumeContentSchema.safeParse(parent.content) : null;
    content = unifyProjectFormat(content, { base: base?.success ? base.data : null });
  }
  const hash = contentHash(content);
  if (parent?.contentHash === hash) return { id: parent.id, unchanged: true };
  const version = await nextVersion(tx, "resume", input.applicationId);
  const id = `res-${randomUUID()}`;
  await tx.resumeArtifact.create({ data: {
    id, applicationId: input.applicationId, jobId: input.jobId, userId: input.userId, version: String(version), title: `Résumé v${version}`,
    generationStatus: "ready", baseTemplate: input.baseTemplate ?? "studio-v1", highlightedSkills: content.skills.flatMap((g) => g.items).slice(0, 12),
    content: content as object, contentHash: hash, source: input.source, parentId: input.parentId, jobDescriptionHash: input.jobDescriptionHash,
  } });
  return { id, unchanged: false, version: String(version) };
}

export async function createLetterVersion(tx: Db, input: { userId: string; applicationId: string; jobId: string; content: LetterContent; source: "ai" | "ai_paragraph" | "manual" | "restore"; parentId: string | null; jobDescriptionHash: string }) {
  let content = letterContentSchema.parse(input.content);
  const parent = input.parentId ? await tx.coverLetterArtifact.findFirst({ where: { id: input.parentId, userId: input.userId }, select: { id: true, contentHash: true, content: true } }) : null;
  // An edit keeps the résumé binding of the version it came from unless it states its own.
  if (!content.basis && parent?.content) { const pb = letterContentSchema.safeParse(parent.content); if (pb.success && pb.data.basis) content = { ...content, basis: pb.data.basis }; }
  const hash = contentHash(content);
  if (parent?.contentHash === hash) return { id: parent.id, unchanged: true };
  const version = await nextVersion(tx, "letter", input.applicationId);
  const id = `cl-${randomUUID()}`;
  await tx.coverLetterArtifact.create({ data: {
    id, applicationId: input.applicationId, jobId: input.jobId, userId: input.userId, version: String(version), title: `Cover letter v${version}`,
    generationStatus: "ready", baseTemplate: "studio-v1", tone: content.tone, wordCount: content.paragraphs.map((p) => p.text).join(" ").split(/\s+/).filter(Boolean).length,
    content: content as object, contentHash: hash, source: input.source, parentId: input.parentId, jobDescriptionHash: input.jobDescriptionHash,
  } });
  return { id, unchanged: false };
}

export async function ownedResume(db: Db, userId: string, id: string) {
  const r = await db.resumeArtifact.findFirst({ where: { id, userId } });
  return r?.content ? { ...r, parsed: resumeContentSchema.parse(r.content) } : null;
}
export async function ownedLetter(db: Db, userId: string, id: string) {
  const r = await db.coverLetterArtifact.findFirst({ where: { id, userId } });
  return r?.content ? { ...r, parsed: letterContentSchema.parse(r.content) } : null;
}

/** Saves a manually edited résumé as a new version (the parent stays unchanged). */
export async function saveResumeEdit(db: PrismaClient, userId: string, input: { parentId: string; content: unknown }): Promise<MutationResult<{ id: string; unchanged: boolean }>> {
  const parent = await ownedResume(db, userId, input.parentId);
  if (!parent || !parent.applicationId || !parent.jobId) return fail("not_found", "This résumé version no longer exists.");
  const parsed = resumeContentSchema.safeParse(input.content);
  if (!parsed.success) return fail("validation", `Invalid résumé content (${parsed.error.issues[0]?.path.join(".")}: ${parsed.error.issues[0]?.message}).`);
  const job = await loadJobContext(db, parent.jobId);
  const v = await createResumeVersion(db, { userId, applicationId: parent.applicationId, jobId: parent.jobId, content: parsed.data, source: "manual", parentId: parent.id, jobDescriptionHash: job?.hash ?? parent.jobDescriptionHash ?? "" });
  return { ok: true, value: v };
}

/**
 * Deterministic safe fix: adds missing skills ONLY when they exist as claimed
 * verified skills in the candidate's master evidence. Never invents skills and
 * respects a locked skills section.
 */
export function applySafeMasterSkillFix(base: ResumeContent, skillNames: readonly string[], evidence: Evidence): { ok: true; content: ResumeContent; added: string[] } | { ok: false; message: string } {
  if (base.locks?.skills) return { ok: false, message: "The Technical skills section is locked. Unlock it to apply skill fixes." };
  const claimed = new Map(
    evidence.skills
      .filter((s) => CLAIMED_SKILL_STATES.includes(s.verification))
      .map((s) => [s.name.trim().toLowerCase(), { name: s.name, category: s.category }]),
  );
  const existing = new Set(base.skills.flatMap((g) => g.items.map((i) => i.trim().toLowerCase())));
  const next: ResumeContent = structuredClone(base);
  const added: string[] = [];

  for (const raw of skillNames) {
    const key = raw.trim().toLowerCase();
    const hit = claimed.get(key);
    if (!hit || existing.has(key)) continue;
    existing.add(key);
    added.push(hit.name);
    const label = hit.category.replace(/_/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
    const group = next.skills.find((g) => g.group.toLowerCase() === label.toLowerCase()) ?? next.skills[0];
    if (group && group.items.length < 30) {
      group.items.push(hit.name);
    } else if (next.skills.length < 8) {
      next.skills.push({ group: label.slice(0, 60) || "Technical Skills", items: [hit.name] });
    }
  }
  if (!added.length) return { ok: false, message: "No verified missing master skills were eligible to add." };
  if (!next.sectionOrder.includes("skills")) next.sectionOrder.push("skills");
  return { ok: true, content: next, added };
}

export async function saveLetterEdit(db: PrismaClient, userId: string, input: { parentId: string; content: unknown }): Promise<MutationResult<{ id: string; unchanged: boolean }>> {
  const parent = await ownedLetter(db, userId, input.parentId);
  if (!parent || !parent.applicationId || !parent.jobId) return fail("not_found", "This cover letter version no longer exists.");
  const parsed = letterContentSchema.safeParse(input.content);
  if (!parsed.success) return fail("validation", `Invalid cover letter (${parsed.error.issues[0]?.path.join(".")}: ${parsed.error.issues[0]?.message}).`);
  const job = await loadJobContext(db, parent.jobId);
  const v = await createLetterVersion(db, { userId, applicationId: parent.applicationId, jobId: parent.jobId, content: parsed.data, source: "manual", parentId: parent.id, jobDescriptionHash: job?.hash ?? "" });
  return { ok: true, value: v };
}

/** Undo: makes an earlier version current again by copying it into a new version. */
export async function restoreVersion(db: PrismaClient, userId: string, input: { kind: "resume" | "cover_letter"; id: string }): Promise<MutationResult<{ id: string }>> {
  if (input.kind === "resume") {
    const r = await ownedResume(db, userId, input.id);
    if (!r?.applicationId || !r.jobId) return fail("not_found", "This version no longer exists.");
    const latest = await db.resumeArtifact.findFirst({ where: { applicationId: r.applicationId, userId }, orderBy: { createdAt: "desc" }, select: { content: true } });
    const current = resumeContentSchema.safeParse(latest?.content);
    const v = await createResumeVersion(db, { userId, applicationId: r.applicationId, jobId: r.jobId, content: restoredContent(r.parsed, current.success ? current.data : null), source: "restore", parentId: null, jobDescriptionHash: r.jobDescriptionHash ?? "" });
    return { ok: true, value: { id: v.id } };
  }
  const l = await ownedLetter(db, userId, input.id);
  if (!l?.applicationId || !l.jobId) return fail("not_found", "This version no longer exists.");
  const v = await createLetterVersion(db, { userId, applicationId: l.applicationId, jobId: l.jobId, content: l.parsed, source: "restore", parentId: null, jobDescriptionHash: l.jobDescriptionHash ?? "" });
  return { ok: true, value: { id: v.id } };
}

/** Applies the owner's per-change decisions on a finished tailoring proposal → a new version. */
export async function applyProposal(db: PrismaClient, userId: string, input: { runId: string; decisions: Record<string, Decision>; allowStale?: boolean }): Promise<MutationResult<{ id: string; unchanged: boolean; review?: FollowUpOutcome }>> {
  const run = await db.workflowRun.findFirst({ where: { id: input.runId, userId, task: { in: ["tailor_resume", "regenerate_section"] }, status: "succeeded" } });
  const result = run?.result as { proposal?: Proposal; baseVersionId?: string; appliedVersionId?: string } | null;
  if (!run || !result?.proposal || !result.baseVersionId) return fail("not_found", "This proposal is no longer available.");
  if (result.appliedVersionId) return fail("duplicate", "These changes were already applied.", { existingId: result.appliedVersionId });
  const base = await ownedResume(db, userId, result.baseVersionId);
  if (!base?.applicationId || !base.jobId) return fail("not_found", "The résumé version this proposal was based on no longer exists.");
  if (!input.allowStale) {
    const newer = await db.resumeArtifact.findFirst({ where: { applicationId: base.applicationId, userId, createdAt: { gt: base.createdAt } }, select: { id: true, version: true } });
    if (newer) return fail("version_conflict", `Stale proposal: résumé v${newer.version} was saved after this proposal was generated. Dismiss this proposal or generate a new one from v${newer.version}.`);
  }
  if (!Object.values(input.decisions).some((d) => d.accept)) return fail("validation", "Accept at least one change, or dismiss the proposal.");
  const evidence = await loadEvidence(db, userId);
  const content = applyTargetedPresentationRules(base.parsed, applyDecisions(base.parsed, result.proposal, input.decisions, evidence), evidence);
  const job = await loadJobContext(db, base.jobId);
  // Accepting an AI proposal authorizes one review of the new version (in the proposal's quality mode).
  const payload = (run.payload ?? {}) as { engine?: string; mode?: unknown };
  const plan = await planFollowUpReview(db, userId, { kind: "resume", mode: isQualityMode(payload.mode) ? payload.mode : intelConfigFromEnv().defaultMode, trigger: run.task === "regenerate_section" ? "section_revision" : "proposal_accepted" });
  const accepted = result.proposal.changes.filter((c) => input.decisions[c.id]?.accept).map((c) => c.title);
  return db.$transaction(async (tx) => {
    // Lock the run so two concurrent "apply" submissions cannot both create a version.
    await tx.$queryRaw`SELECT id FROM workflow_runs WHERE id = ${run.id} FOR UPDATE`;
    const fresh = await tx.workflowRun.findUniqueOrThrow({ where: { id: run.id }, select: { result: true } });
    const freshResult = fresh.result as { appliedVersionId?: string } | null;
    if (freshResult?.appliedVersionId) return fail("duplicate", "These changes were already applied.", { existingId: freshResult.appliedVersionId });
    const v = await createResumeVersion(tx, { userId, applicationId: base.applicationId!, jobId: base.jobId!, content, source: "ai_proposal", parentId: base.id, jobDescriptionHash: job?.hash ?? "" });
    await tx.workflowRun.update({ where: { id: run.id }, data: { result: { ...(fresh.result as object), appliedVersionId: v.id, decisions: input.decisions } as object } });
    if (v.unchanged) return { ok: true as const, value: { ...v, review: { scheduled: false as const, reason: "the accepted changes produced no new version" } } };
    // What this version applied (for the comparison panel and undo), as for reviewed recommendations.
    await tx.documentCheck.create({ data: { userId, applicationId: base.applicationId!, artifactKind: "resume", artifactId: v.id, kind: "alignment", provider: `intel:applied:${run.id}`, jobDescriptionHash: job?.hash ?? "", schemaVersion: INTEL_SCHEMA_VERSION, result: { fromVersionId: base.id, runId: run.id, titles: accepted.slice(0, 20) } } });
    const review = await scheduleFollowUpReview(tx, { userId, applicationId: base.applicationId!, artifactId: v.id, plan });
    return { ok: true as const, value: { ...v, review } };
  });
}

export async function dismissProposal(db: PrismaClient, userId: string, runId: string): Promise<MutationResult<{ id: string }>> {
  const run = await db.workflowRun.findFirst({ where: { id: runId, userId, status: "succeeded" } });
  if (!run) return fail("not_found", "This proposal is no longer available.");
  await db.workflowRun.update({ where: { id: run.id }, data: { result: { ...(run.result as object), dismissed: true } } });
  return { ok: true, value: { id: run.id } };
}

// ---------------------------------------------------------------------------
// Verification and approval
// ---------------------------------------------------------------------------

export function resumeReview(content: ResumeContent, evidence: Evidence) {
  const issues = guardResume(content, evidence);
  const ats = resumeContentChecks(content);
  const blockingIssues = blocking(issues);
  return {
    issues,
    ats,
    blockingIssues,
    atsFailures: ats.filter((c) => c.status === "fail"),
    integrity: { pass: blockingIssues.length === 0, blockingCount: blockingIssues.length },
  };
}
export function letterReview(content: LetterContent, evidence: Evidence, job: { title: string; company: string; text: string }, opts: LetterGuardOptions = {}) {
  const issues = guardLetter(content, evidence, job, opts);
  const ats = letterContentChecks(content);
  const blockingIssues = blocking(issues);
  return {
    issues,
    ats,
    blockingIssues,
    atsFailures: ats.filter((c) => c.status === "fail"),
    integrity: { pass: blockingIssues.length === 0, blockingCount: blockingIssues.length },
  };
}

/**
 * Approves a version. Every blocking fact-guard issue must be either fixed or
 * individually confirmed by the owner (recorded with the approval); objective
 * ATS failures (bad contact details, placeholders, icons) must be fixed.
 */
export async function approveVersion(db: PrismaClient, userId: string, input: { kind: "resume" | "cover_letter"; id: string; acknowledged: string[] }): Promise<MutationResult<{ id: string }>> {
  const evidence = await loadEvidence(db, userId, { policy: "authoritative_boundary" });
  let review: ReturnType<typeof resumeReview>;
  let applicationId: string;
  if (input.kind === "resume") {
    const r = await ownedResume(db, userId, input.id);
    if (!r?.applicationId) return fail("not_found", "This version no longer exists.");
    if (r.approvedAt) return fail("duplicate", "This version is already approved.");
    review = resumeReview(r.parsed, evidence); applicationId = r.applicationId;
  } else {
    const l = await ownedLetter(db, userId, input.id);
    if (!l?.applicationId || !l.jobId) return fail("not_found", "This version no longer exists.");
    if (l.approvedAt) return fail("duplicate", "This version is already approved.");
    const job = await loadJobContext(db, l.jobId);
    const settings = letterSettings(evidence, l.applicationId, { company: job?.company ?? "" });
    review = letterReview(l.parsed, evidence, { title: job?.title ?? "", company: job?.company ?? "", text: job?.description ?? "" }, settings.guard); applicationId = l.applicationId;
  }
  // CL4: "needs confirming" wording the owner confirmed at approval (package readiness treats the rest as unresolved).
  const semanticConfirmed = review.issues.filter((i) => i.severity !== "blocking" && i.review === "semantic" && input.acknowledged.includes(i.id)).map((i) => i.id);
  if (review.atsFailures.length) return fail("validation", `Fix before approving: ${review.atsFailures.map((c) => `${c.label} (${c.detail})`).join("; ")}`);
  const acked = new Set(input.acknowledged);
  const unconfirmed = review.blockingIssues.filter((i) => !acked.has(i.id));
  if (unconfirmed.length) return fail("validation", `${unconfirmed.length} unsupported or unverified claim(s) must be fixed or confirmed first.`, { fieldErrors: Object.fromEntries(unconfirmed.map((i) => [i.id, i.message])) });
  const approval = {
    confirmed: review.blockingIssues.map((i: GuardIssue) => ({ id: i.id, kind: i.kind, location: i.location, text: i.text, message: i.message })),
    warnings: review.issues.filter((i) => i.severity === "warning").length, semanticConfirmed, evidenceHash: evidence.hash,
    ...(evidence.evidenceRevision !== undefined ? { evidenceRevision: evidence.evidenceRevision } : {}),
    approvedAt: new Date().toISOString(),
    // M13D: the formatting the owner approved; exports reproduce it unless the owner explicitly exports with another format.
    format: applicationFormat(evidence.letterPreferences as FormatPreferences, applicationId), formatVersion: FORMAT_VERSION,
  };
  return db.$transaction(async (tx) => {
    const now = new Date();
    const updated = input.kind === "resume"
      ? await tx.resumeArtifact.updateMany({ where: { id: input.id, userId, approvedAt: null }, data: { approvedAt: now, approval } })
      : await tx.coverLetterArtifact.updateMany({ where: { id: input.id, userId, approvedAt: null }, data: { approvedAt: now, approval } });
    if (updated.count !== 1) return fail("duplicate", "This version is already approved.");
    const app = await tx.application.findFirstOrThrow({ where: { id: applicationId, userId } });
    // The "selected" document is the most recently approved version (resume_id / cover_letter_id are unique per artifact).
    await tx.application.update({ where: { id: app.id }, data: input.kind === "resume" ? { resumeId: input.id } : { coverLetterId: input.id } });
    await tx.applicationEvent.create({ data: { applicationId: app.id, type: "artifact_linked", toValue: input.id, message: `Approved ${input.kind === "resume" ? "résumé" : "cover letter"} version.`, source: "manual", metadata: { kind: input.kind, confirmedClaims: approval.confirmed.length } } });
    return { ok: true as const, value: { id: input.id } };
  });
}

// ---------------------------------------------------------------------------
// Tasks (workflow_runs): enqueue, dedupe, cancel
// ---------------------------------------------------------------------------

export type StudioTask = "tailor_resume" | "regenerate_section" | "cover_letter" | "regenerate_paragraph" | "alignment" | "export";
const AI_TASKS: StudioTask[] = ["tailor_resume", "regenerate_section", "cover_letter", "regenerate_paragraph", "alignment"];

export async function enqueueTask(db: PrismaClient, userId: string, input: { applicationId: string; task: StudioTask; payload: Record<string, unknown>; provider?: ProviderName; dedupeKey: string; label?: string }): Promise<MutationResult<{ id: string; existing: boolean }>> {
  const app = await ownedApplication(db, userId, input.applicationId);
  if (!app) return fail("not_found", "This application workspace no longer exists.");
  if (AI_TASKS.includes(input.task)) {
    const blocked = await aiPreflight(db, userId, input.provider ?? "codex");
    if (blocked) return fail("validation", blocked);
  }
  const isIntelTask =
    input.payload.kind === "intel_review" ||
    input.payload.kind === "intel_letter_review" ||
    input.payload.engine === "intel";
  const payload = isIntelTask && input.payload.minProtocol === undefined
    ? {
        ...intelTaskContract(
          input.payload.kind === "intel_letter_review" || input.task === "cover_letter"
            ? "cover_letter"
            : "resume",
        ),
        ...input.payload,
      }
    : input.payload;
  const open = await db.workflowRun.findFirst({ where: { applicationId: app.id, dedupeKey: input.dedupeKey, status: { in: ["queued", "running"] } }, select: { id: true } });
  if (open) return { ok: true, value: { id: open.id, existing: true } };
  const id = `run-${randomUUID()}`;
  try {
    await db.$transaction(async (tx) => {
      const now = new Date();
      await tx.workflowRun.create({ data: { id, applicationId: app.id, userId, kind: input.task === "cover_letter" || input.task === "regenerate_paragraph" ? "cover_letter" : "resume", task: input.task, status: "queued", startedAt: now, provider: input.provider ?? (AI_TASKS.includes(input.task) ? "codex" : "local"), payload: payload as object, dedupeKey: input.dedupeKey, summary: input.label ?? TASK_LABELS[input.task] } });
      if (["tailor_resume", "cover_letter"].includes(input.task) && app.preparationStatus !== "generating") await setPreparation(tx, app.id, app.preparationStatus, "generating");
    });
  } catch (error) {
    if (prismaErrorCode(error) === "P2002") {
      const again = await db.workflowRun.findFirst({ where: { applicationId: app.id, dedupeKey: input.dedupeKey, status: { in: ["queued", "running"] } }, select: { id: true } });
      if (again) return { ok: true, value: { id: again.id, existing: true } };
    }
    throw error;
  }
  notifyWorkerLane(db, "studio");
  return { ok: true, value: { id, existing: false } };
}

/** Why an AI task for this provider cannot be queued right now (availability, consent, budget), or null. */
export async function aiPreflight(db: Db, userId: string, provider: ProviderName): Promise<string | null> {
  const config = studioAiConfigFromEnv();
  const unavailable = process.env.PROREZ_STUDIO_SKIP_PROVIDER_CHECK === "1" ? null : providerUnavailable(provider, config);
  if (unavailable) return unavailable;
  if ((provider === "gemini" || provider === "auto" || provider === "plan") && !(await hasGeminiConsent(db, userId))) {
    return "Gemini needs your consent first: open “AI provider” in the studio and read how the free tier uses your data.";
  }
  // Worst-case charge of one call: free and subscription providers cost nothing per call.
  const worstCase = provider === "openai" ? 0.05 : provider === "claude-code" ? config.claudeBudgetUsd
    : (provider === "gemini" || provider === "auto" || provider === "plan") && config.gemini.tier === "paid" ? 0.05 : 0;
  return checkBudget(db as PrismaClient, userId, projectConfigFromEnv(), worstCase);
}

// ---------------------------------------------------------------------------
// Follow-up reviews (M12A): an explicit request to generate, revise or apply AI
// changes also authorizes ONE review of the version it creates. The review run
// is inserted in the same transaction as the version, so a crash can never
// leave a new AI version without its scheduled review; the dedupe key is the
// manual review's key, so a later click or a retry joins the same run.
// ---------------------------------------------------------------------------

export interface FollowUpRequest { kind: "resume" | "cover_letter"; mode: QualityMode; trigger: string; previousCheckId?: string | null; resumeVersionId?: string | null }
export type FollowUpPlan = (FollowUpRequest & { provider: ProviderName; skipped: null }) | (FollowUpRequest & { provider: null; skipped: string });
export type FollowUpOutcome = { scheduled: true; runId: string; existing: boolean; mode: QualityMode } | { scheduled: false; reason: string };

/** Decides (outside the write transaction) whether the follow-up review can run. */
export async function planFollowUpReview(db: Db, userId: string, req: FollowUpRequest): Promise<FollowUpPlan> {
  if (process.env.PROREZ_INTEL_AUTO_REVIEW === "off") return { ...req, provider: null, skipped: "automatic review is turned off (PROREZ_INTEL_AUTO_REVIEW=off)" };
  const provider = modelFor(req.mode, intelConfigFromEnv(), req.kind === "resume" ? "hiringReview" : "letterReview").provider as ProviderName;
  const blocked = await aiPreflight(db, userId, provider);
  return blocked ? { ...req, provider: null, skipped: blocked } : { ...req, provider, skipped: null };
}

export const followUpDedupeKey = (
  kind: "resume" | "cover_letter",
  artifactId: string,
  mode: QualityMode,
  resumeVersionId?: string | null,
  fmtKey?: string | null,
) => {
  const base = kind === "resume"
    ? `intel_review:${artifactId}:${mode}`
    : `intel_letter_review:${artifactId}:${resumeVersionId ?? "none"}:${mode}`;
  return fmtKey ? `${base}:${fmtKey}` : base;
};

/** Inserts the follow-up review run for a just-created version, inside the caller's transaction. Idempotent. */
export async function scheduleFollowUpReview(tx: Db, input: { userId: string; applicationId: string; artifactId: string; plan: FollowUpPlan; format?: FormatSettings }): Promise<FollowUpOutcome> {
  const { plan } = input;
  if (plan.skipped !== null) return { scheduled: false, reason: plan.skipped };
  let committedFormat = input.format;
  if (!committedFormat) {
    const master = await tx.masterResume.findUnique({ where: { userId: input.userId }, select: { letterPreferences: true } });
    committedFormat = applicationFormat(master?.letterPreferences as FormatPreferences | null, input.applicationId);
  }
  const fmtKey = formatKey(committedFormat);
  const dedupeKey = followUpDedupeKey(plan.kind, input.artifactId, plan.mode, plan.resumeVersionId, fmtKey);
  const open = await tx.workflowRun.findFirst({ where: { applicationId: input.applicationId, dedupeKey, status: { in: ["queued", "running"] } }, select: { id: true } });
  if (open) return { scheduled: true, runId: open.id, existing: true, mode: plan.mode };
  const id = `run-${randomUUID()}`;
  const kind = plan.kind === "resume" ? "intel_review" : "intel_letter_review";
  const cfg = intelConfigFromEnv();
  const op = plan.kind === "resume" ? "hiringReview" : "letterReview";
  const choice = modelFor(plan.mode, cfg, op);
  await tx.workflowRun.create({ data: {
    id, applicationId: input.applicationId, userId: input.userId, kind: plan.kind === "resume" ? "resume" : "cover_letter", task: "alignment", status: "queued", startedAt: new Date(),
    provider: plan.provider, dedupeKey, summary: `Automatic ${plan.kind === "resume" ? "résumé" : "cover letter"} review after ${plan.trigger.replace(/_/g, " ")} (${modeLabel(plan.mode, cfg, op)})`,
    payload: {
      ...intelTaskContract(plan.kind),
      kind,
      artifactId: input.artifactId,
      mode: plan.mode,
      requestedModel: choice,
      format: committedFormat,
      formatKey: fmtKey,
      auto: true,
      trigger: plan.trigger,
      previousCheckId: plan.previousCheckId ?? null,
      ...(plan.kind === "cover_letter" ? { resumeVersionId: plan.resumeVersionId ?? null } : {}),
    } as object,
  } });
  return { scheduled: true, runId: id, existing: false, mode: plan.mode };
}

export const TASK_LABELS: Record<StudioTask, string> = {
  tailor_resume: "Tailored résumé proposal", regenerate_section: "Section regeneration", cover_letter: "Cover letter generation",
  regenerate_paragraph: "Paragraph regeneration", alignment: "AI alignment analysis", export: "PDF and DOCX export",
};

export async function setPreparation(tx: Db, applicationId: string, from: string, to: "generating" | "ready_for_review" | "failed") {
  if (from === to) return;
  await tx.application.update({ where: { id: applicationId }, data: { preparationStatus: to } });
  await tx.applicationEvent.create({ data: { applicationId, type: "preparation_status_changed", fromValue: from, toValue: to, source: "system" } });
}

export async function cancelTask(db: PrismaClient, userId: string, runId: string): Promise<MutationResult<{ id: string }>> {
  const now = new Date();
  const queued = await db.workflowRun.updateMany({ where: { id: runId, userId, status: "queued" }, data: { status: "cancelled", finishedAt: now, errorMessage: "Cancelled before it started.", leaseOwner: null, leaseExpiresAt: null } });
  if (queued.count) return { ok: true, value: { id: runId } };
  const running = await db.workflowRun.updateMany({ where: { id: runId, userId, status: "running" }, data: { cancelRequested: true } });
  return running.count ? { ok: true, value: { id: runId } } : fail("not_found", "This task is no longer running.");
}

// ---------------------------------------------------------------------------
// Cover letter scaffolding and preferences
// ---------------------------------------------------------------------------

export function letterScaffold(evidence: Evidence, job: JobContext, options: LetterOptions, paragraphs: LetterContent["paragraphs"], today = new Date(), extra: { displayName?: string | null; basis?: LetterContent["basis"]; reference?: boolean } = {}): LetterContent {
  // Cover Letter Studio V2 (PROREZ_LETTER_TEMPLATE=reference): the reference layout, its date style and salutation.
  if (extra.reference ?? referenceTemplateEnabled()) {
    const line = (evidence.letterPreferences as { signOffLine?: unknown } | null)?.signOffLine;
    return {
      kind: "cover_letter", header: evidence.header, date: referenceDate(new Date(today.toLocaleDateString("en-CA", { timeZone: "America/Edmonton" }) + "T12:00:00Z")),
      recipient: { company: (extra.displayName?.trim() || job.company).slice(0, 200), lines: [] },
      greeting: "Dear Hiring Manager,", paragraphs, closing: "Sincerely,", signature: evidence.header.name || "",
      tone: options.tone, length: options.length, layout: REFERENCE_LAYOUT, position: job.title.slice(0, 200),
      ...(typeof line === "string" && line.trim() ? { affiliation: line.trim().slice(0, 120) } : {}),
      ...(extra.basis ? { basis: extra.basis } : {}),
    };
  }
  return {
    kind: "cover_letter", header: evidence.header,
    date: today.toLocaleDateString("en-CA", { year: "numeric", month: "long", day: "numeric", timeZone: "America/Edmonton" }),
    // CL4: the owner's display name for the employer ("General Dynamics Mission Systems–Canada", not the board's "gdmsi").
    recipient: { company: (extra.displayName?.trim() || job.company).slice(0, 200), lines: [] },
    greeting: "Dear Hiring Team,", paragraphs, closing: "Sincerely,", signature: evidence.header.name || "",
    tone: options.tone, length: options.length,
    ...(extra.basis ? { basis: extra.basis } : {}),
  };
}

/**
 * Writing and layout preferences live in master_resumes.letter_preferences
 * (JSON): the last letter options and the chosen document template. Updates
 * lock the owner's master_resumes row so rapid concurrent format or preference
 * changes serialize cleanly and never clobber one another (LIVE-04).
 */
async function updatePreferences(db: Db, userId: string, mutate: (current: Record<string, unknown>) => Record<string, unknown>) {
  const run = async (tx: Db) => {
    await tx.masterResume.createMany({ data: [{ userId, letterPreferences: {} }], skipDuplicates: true });
    await tx.$queryRaw`SELECT user_id FROM master_resumes WHERE user_id = ${userId} FOR UPDATE`;
    const current = await tx.masterResume.findUnique({ where: { userId }, select: { letterPreferences: true } });
    const base = (current?.letterPreferences ?? {}) as Record<string, unknown>;
    const next = mutate(base);
    await tx.masterResume.update({ where: { userId }, data: { letterPreferences: next as object } });
  };
  if ("$transaction" in db && typeof db.$transaction === "function") {
    await (db as PrismaClient).$transaction(async (tx) => run(tx));
  } else {
    await run(db);
  }
  markEvidenceMutated(db, userId);
}

async function mergePreferences(db: Db, userId: string, patch: Record<string, unknown>) {
  await updatePreferences(db, userId, (current) => ({ ...current, ...patch }));
}

export async function saveLetterPreferences(db: Db, userId: string, options: LetterOptions) {
  await mergePreferences(db, userId, { tone: options.tone, length: options.length, instructions: options.instructions });
}

export async function hasGeminiConsent(db: Db, userId: string): Promise<boolean> {
  const row = await db.masterResume.findUnique({ where: { userId }, select: { letterPreferences: true } });
  const c = (row?.letterPreferences as { aiConsent?: { gemini?: { version?: string } } } | null)?.aiConsent?.gemini;
  return c?.version === GEMINI_CONSENT_VERSION;
}

/** Records (or withdraws) the owner's consent to send professional evidence to Gemini's free tier. */
export async function saveGeminiConsent(db: Db, userId: string, grant: boolean, now = new Date()) {
  await updatePreferences(db, userId, (base) => {
    const current = ((base as { aiConsent?: Record<string, unknown> }).aiConsent ?? {}) as Record<string, unknown>;
    const { gemini: _previous, ...rest } = current;
    void _previous;
    return { ...base, aiConsent: grant ? { ...rest, gemini: { grantedAt: now.toISOString(), version: GEMINI_CONSENT_VERSION } } : rest };
  });
}

/**
 * CL4: per-application letter settings (requirement, notes), the employer's display name, and owner answers to motivation
 * questions. All in letter_preferences (no schema change; excluded from the evidence hash, so résumé caches are unaffected).
 * An answer is saved only when the owner submits it; "save for future letters" picks its reuse scope, otherwise it
 * stays with this application.
 */
export async function saveLetterSettings(db: Db, userId: string, input: {
  applicationId: string; requirement?: LetterRequirement; displayName?: string | null; notes?: string; employerNotes?: string;
  answer?: { question: string; answer: string; scope: VoiceScope };
}): Promise<MutationResult<{ id: string }>> {
  const app = await db.application.findFirst({ where: { id: input.applicationId, userId }, select: { id: true, jobId: true } });
  if (!app) return fail("not_found", "This application workspace no longer exists.");
  const job = app.jobId ? await db.jobPosting.findUnique({ where: { id: app.jobId }, select: { company: true } }) : null;
  if (!job) return fail("not_found", "The job for this application no longer exists.");
  await updatePreferences(db, userId, (base) => {
    let next = base;
    if (input.requirement || input.notes !== undefined) next = withApplicationLetter(next, app.id, { ...(input.requirement ? { requirement: input.requirement } : {}), ...(input.notes !== undefined ? { notes: input.notes } : {}) });
    if (input.displayName !== undefined) next = withDisplayName(next, job.company, input.displayName);
    if (input.employerNotes !== undefined) next = withEmployerNotes(next, job.company, input.employerNotes);
    if (input.answer) next = { ...next, voiceProfile: addAnswer(readVoiceProfile(next), { ...input.answer, company: job.company, applicationId: app.id }) };
    return next;
  });
  return { ok: true, value: { id: app.id } };
}

export async function saveTemplatePreference(db: Db, userId: string, template: TemplateId) {
  await mergePreferences(db, userId, { template });
}

/**
 * Saves an application's format (template + density). Content is never touched and no AI
 * call is made; reviews measured with another format show as stale. Approved versions keep
 * their snapshot. Stored in letterPreferences.applicationFormats (no schema change).
 */
export async function saveApplicationFormat(db: Db, userId: string, applicationId: string, format: FormatSettings) {
  const parsed = formatSchema.parse(format);
  await updatePreferences(db, userId, (base) => {
    const current = ((base as FormatPreferences).applicationFormats ?? {}) as Record<string, unknown>;
    return { ...base, applicationFormats: { ...current, [applicationId]: parsed } };
  });
}

export async function saveResumePreferences(db: Db, userId: string, resumePreferences: ResumePreferences) {
  await mergePreferences(db, userId, { resumePreferences });
}

// ---------------------------------------------------------------------------
// Submission (manual; ProRez never submits applications)
// ---------------------------------------------------------------------------

export async function markSubmitted(db: PrismaClient, userId: string, input: { applicationId: string; resumeId: string; coverLetterId: string | null; submittedOn: string; today: string; applicationUrl: string | null; requisitionId: string | null; note: string | null }): Promise<MutationResult<{ id: string }>> {
  return db.$transaction(async (tx) => {
    const app = await tx.application.findFirst({ where: { id: input.applicationId, userId } });
    if (!app) return fail("not_found", "This application workspace no longer exists.");
    if (app.submittedResumeId) return fail("duplicate", "This application is already recorded as submitted; its documents are pinned.");
    const resume = await tx.resumeArtifact.findFirst({ where: { id: input.resumeId, userId, applicationId: app.id, approvedAt: { not: null } } });
    if (!resume) return fail("validation", "Choose an approved résumé version for this job.");
    const letter = input.coverLetterId ? await tx.coverLetterArtifact.findFirst({ where: { id: input.coverLetterId, userId, applicationId: app.id, approvedAt: { not: null } } }) : null;
    if (input.coverLetterId && !letter) return fail("validation", "Choose an approved cover letter version for this job.");
    const url = input.applicationUrl?.trim() || app.applicationUrl;
    if (url && !/^https?:\/\/\S+$/i.test(url)) return fail("validation", "The application link must be an http(s) URL.");
    const events = [] as { type: "submission_status_changed" | "submission_recorded" | "artifact_linked" | "note_updated"; fromValue: string | null; toValue: string | null; message: string | null; metadata?: object }[];
    let status = app.submissionStatus, submittedAt = app.submittedAt;
    if (app.submissionStatus === "not_submitted" || app.submissionStatus === "withdrawn") {
      const plan = planSubmissionChange({ status: app.submissionStatus, submittedAt: app.submittedAt?.toISOString() ?? null }, { to: "submitted", submittedOn: input.submittedOn, note: input.note }, input.today);
      if (!plan.ok) return fail("validation", plan.message, { fieldErrors: plan.field ? { [plan.field]: plan.message } : undefined });
      status = plan.status; submittedAt = plan.submittedAt ? new Date(plan.submittedAt) : null;
      events.push(...plan.events.map((e) => ({ ...e, type: e.type as "submission_status_changed" })));
    }
    events.push({ type: "artifact_linked", fromValue: null, toValue: resume.id, message: `Submitted résumé v${resume.version} (pinned).`, metadata: { kind: "resume", version: resume.version, contentHash: resume.contentHash } });
    if (letter) events.push({ type: "artifact_linked", fromValue: null, toValue: letter.id, message: `Submitted cover letter v${letter.version} (pinned).`, metadata: { kind: "cover_letter", version: letter.version, contentHash: letter.contentHash } });
    await tx.application.update({ where: { id: app.id }, data: {
      submissionStatus: status, submittedAt, submittedResumeId: resume.id, submittedCoverLetterId: letter?.id ?? null,
      applicationUrl: url ?? null, requisitionId: input.requisitionId?.trim().slice(0, 120) || app.requisitionId,
    } });
    const now = Date.now();
    await tx.applicationEvent.createMany({ data: events.map((e, i) => ({ applicationId: app.id, type: e.type, fromValue: e.fromValue, toValue: e.toValue, message: e.message, source: "manual", metadata: e.metadata, occurredAt: new Date(now + i) })) });
    return { ok: true as const, value: { id: app.id } };
  });
}

export async function updateApplicationLinks(db: PrismaClient, userId: string, input: { applicationId: string; applicationUrl: string | null; requisitionId: string | null }): Promise<MutationResult<{ id: string }>> {
  const url = input.applicationUrl?.trim() || null;
  if (url && (!/^https?:\/\/\S+$/i.test(url) || url.length > 2000)) return fail("validation", "The application link must be an http(s) URL.");
  const r = await db.application.updateMany({ where: { id: input.applicationId, userId }, data: { applicationUrl: url, requisitionId: input.requisitionId?.trim().slice(0, 120) || null } });
  return r.count ? { ok: true, value: { id: input.applicationId } } : fail("not_found", "This application workspace no longer exists.");
}
