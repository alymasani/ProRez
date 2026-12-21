/**
 * M21.2 Complete Application Snapshot & M21.3 Approval-Bound Submission Authorization.
 *
 * Extends the existing `application_packages` table via atomic `jsonb_set(handoff, '{m21}', ...)`
 * in Supabase (sole authoritative store; zero SQLite dependency; zero competing tracker table).
 *
 * Security invariants:
 * - Approval of a résumé alone NEVER creates a `SubmissionAuthorization`.
 * - Authorization is cryptographically bound (SHA-256 + timingSafeEqual) to:
 *   userId, employer (company + provider + boardToken + postingId), jobId, destinationOrigin,
 *   packageId + packageRevision, exact document IDs + content hashes + file SHA-256s,
 *   exact sorted answers, consent decisions, and zero unresolved required questions.
 * - Any material change invalidates authorization.
 * - Single-use nonce + expiry + atomic consumption guard against stale, replayed, duplicate,
 *   cross-user, wrong-employer, or wrong-document submissions.
 */
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import type { PrismaClient } from "../../generated/prisma/client";
import type { AccessState } from "../../autofill/access";
import type { Provider } from "../../autofill/protocol";
import { notifyWorkerLane } from "../../worker/pg-wakeup";
import { notifyActionableBlocker, type ActionableBlocker } from "../blockers";
import { telegramPanelV2 } from "../config";
import type { Package } from "../service";
import { M21_DEFAULT_AUTH_TTL_MINUTES } from "./config";
import type { PortalPreflightResult } from "./preflight";
import { REVIEW_MAX_INFERRED, isInferredAnswer, reviewAnswerLines } from "./review";
import { confirmMappingsFromApproval } from "../../autofill/semantic/knowledge";

export interface SnapshotAnswer {
  fieldId: string;
  label: string;
  intent: string | null;
  value: string | boolean;
  source: "profile" | "answer_bank" | "owner";
  sensitive: false;
  /** Resolver v2: how the field's meaning was identified (absent for deterministic rule matches). */
  resolution?: { stage: "knowledge" | "semantic" | "ai"; canonicalId: string; mappingKey?: string };
  /** Legal answer taken from an explicitly approved Application Profile entry (always displayed in review). */
  category?: "work_authorization" | "sponsorship";
}

export interface SnapshotConsentDecision {
  fieldId: string;
  label: string;
  category: string;
  decision: "owner_manual_only" | "explicitly_accepted" | "declined";
  decidedAt: string | null;
}

export interface SnapshotUnresolvedQuestion {
  fieldId: string;
  label: string;
  required: boolean;
  reason: string;
}

export type SubmissionReadiness =
  | "ready_for_approval"
  | "needs_answers"
  | "needs_consent"
  | "needs_auth"
  | "unsupported_portal"
  | "blocked";

export interface SnapshotDocuments {
  resumeId: string;
  resumeVersion: string;
  resumeHash: string;
  resumeFileSha256: string | null;
  coverLetterId: string | null;
  coverLetterVersion: string | null;
  coverLetterHash: string | null;
  coverLetterFileSha256: string | null;
}

export interface ApplicationSnapshot {
  snapshotVersion: number;
  createdAt: string;
  userId: string;
  packageId: string;
  packageRevision: number;
  applicationId: string;
  jobId: string;
  employer: {
    company: string;
    provider: Provider | null;
    boardToken: string | null;
    postingId: string | null;
  };
  destinationOrigin: string | null;
  documents: SnapshotDocuments;
  answers: SnapshotAnswer[];
  disclosures: {
    profileFields: string[];
    documentKinds: ("resume" | "cover_letter")[];
    employerAnswersCount: number;
  };
  consentDecisions: SnapshotConsentDecision[];
  unresolvedQuestions: SnapshotUnresolvedQuestion[];
  authStatus: AccessState | "none";
  preflight: {
    evaluatedAt: string;
    postingOpen: boolean;
    portalSupported: boolean;
    captchaPresent: boolean;
    automatedSubmissionPermitted: boolean;
    blockingReasons: string[];
  };
  submissionReadiness: SubmissionReadiness;
  integrityHash: string;
}

export type AuthorizationStatus = "authorized" | "consuming" | "consumed" | "invalidated" | "expired";

export interface SubmissionAuthorization {
  authorizationId: string;
  nonce: string;
  status: AuthorizationStatus;
  userId: string;
  packageId: string;
  packageRevision: number;
  jobId: string;
  employer: ApplicationSnapshot["employer"];
  destinationOrigin: string;
  snapshotVersion: number;
  integrityHash: string;
  channel: "web" | "telegram";
  authorizedAt: string;
  expiresAt: string;
  usedAt: string | null;
  invalidatedAt: string | null;
  invalidatedReason: string | null;
}

export type ExecutionOutcome =
  | "submitted"
  | "not_submitted"
  | "outcome_unknown"
  | "human_intervention_required";

export interface M21ExecutionRecord {
  attemptId: string;
  authorizationId: string;
  provider: Provider;
  outcome: ExecutionOutcome;
  reason: string;
  receiptRef: string | null;
  retryAllowed: boolean;
  recordedAt: string;
}

export interface M21PackageState {
  snapshot: ApplicationSnapshot | null;
  authorization: SubmissionAuthorization | null;
  execution: M21ExecutionRecord | null;
}

/** Deterministic canonical JSON serialization (keys sorted recursively, undefined entries omitted like JSON.stringify). */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map((v) => (v === undefined ? "null" : canonicalJson(v))).join(",")}]`;
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => a.localeCompare(b));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(",")}}`;
}

/** SHA-256 integrity hash over every bound field of a complete application snapshot. */
export function computeSnapshotIntegrityHash(snapshot: Omit<ApplicationSnapshot, "integrityHash">): string {
  const boundPayload = {
    snapshotVersion: snapshot.snapshotVersion,
    userId: snapshot.userId,
    packageId: snapshot.packageId,
    packageRevision: snapshot.packageRevision,
    applicationId: snapshot.applicationId,
    jobId: snapshot.jobId,
    employer: snapshot.employer,
    destinationOrigin: snapshot.destinationOrigin,
    documents: snapshot.documents,
    answers: [...snapshot.answers].sort((a, b) => a.fieldId.localeCompare(b.fieldId)),
    consentDecisions: [...snapshot.consentDecisions].sort((a, b) => a.fieldId.localeCompare(b.fieldId)),
    unresolvedQuestions: [...snapshot.unresolvedQuestions].sort((a, b) => a.fieldId.localeCompare(b.fieldId)),
    authStatus: snapshot.authStatus,
    submissionReadiness: snapshot.submissionReadiness,
  };
  return createHash("sha256").update(canonicalJson(boundPayload)).digest("hex");
}

function safeHashEqual(a: string, b: string): boolean {
  const ba = Buffer.from(a, "utf8");
  const bb = Buffer.from(b, "utf8");
  return ba.length === bb.length && timingSafeEqual(ba, bb);
}

export function readM21State(pkg: Pick<Package, "handoff">): M21PackageState | null {
  const raw = (pkg.handoff as { m21?: unknown } | null)?.m21;
  if (!raw || typeof raw !== "object") return null;
  const obj = raw as Partial<M21PackageState>;
  return {
    snapshot: obj.snapshot ?? null,
    authorization: obj.authorization ?? null,
    execution: obj.execution ?? null,
  };
}

export function deriveSubmissionReadiness(input: {
  preflight: PortalPreflightResult;
  unresolvedQuestions: SnapshotUnresolvedQuestion[];
  consentDecisions: SnapshotConsentDecision[];
}): SubmissionReadiness {
  const { preflight, unresolvedQuestions, consentDecisions } = input;
  if (!preflight.postingOpen) return "blocked";
  if (!preflight.portalSupported || !preflight.destinationOrigin) return "unsupported_portal";
  if (
    preflight.authStatus === "authentication_required"
    || preflight.authStatus === "registration_required"
    || preflight.authStatus === "verification_required"
    || preflight.authStatus === "human_intervention_required"
  ) {
    return "needs_auth";
  }
  if (preflight.captchaPresent) return "blocked";
  if (unresolvedQuestions.some((q) => q.required)) return "needs_answers";
  if (consentDecisions.some((c) => c.decision === "owner_manual_only" || c.decision === "declined")) {
    return "needs_consent";
  }
  if (preflight.fields.unsupportedControls.some((c) => c.required)) return "blocked";
  if (!preflight.fields.scanned) return "blocked";
  return "ready_for_approval";
}

export interface BinaryReviewSummary {
  snapshotVersion: number;
  integrityHash: string;
  employer: string;
  destinationOrigin: string | null;
  documents: { resumeVersion: string; resumeHash: string; coverLetterVersion: string | null; coverLetterHash: string | null };
  answersCount: number;
  unresolvedCount: number;
  consentManualCount: number;
  readiness: SubmissionReadiness;
  canApproveCompleteApplication: boolean;
  choices: readonly ["Everything looks good", "Needs improvement"];
}

/** Builds the single binary-review summary representing the complete application (never just the résumé). */
export function buildBinaryReviewSummary(snapshot: ApplicationSnapshot): BinaryReviewSummary {
  const consentManualCount = snapshot.consentDecisions.filter(
    (c) => c.decision === "owner_manual_only" || c.decision === "declined",
  ).length;
  return {
    snapshotVersion: snapshot.snapshotVersion,
    integrityHash: snapshot.integrityHash,
    employer: snapshot.employer.company,
    destinationOrigin: snapshot.destinationOrigin,
    documents: {
      resumeVersion: snapshot.documents.resumeVersion,
      resumeHash: snapshot.documents.resumeHash,
      coverLetterVersion: snapshot.documents.coverLetterVersion,
      coverLetterHash: snapshot.documents.coverLetterHash,
    },
    answersCount: snapshot.answers.length,
    unresolvedCount: snapshot.unresolvedQuestions.length,
    consentManualCount,
    readiness: snapshot.submissionReadiness,
    canApproveCompleteApplication: snapshot.submissionReadiness === "ready_for_approval",
    choices: ["Everything looks good", "Needs improvement"] as const,
  };
}

/** Pure builder for a complete, hash-bound application snapshot. */
export function buildApplicationSnapshot(input: {
  previousVersion?: number;
  userId: string;
  packageId: string;
  packageRevision: number;
  applicationId: string;
  jobId: string;
  company: string;
  documents: SnapshotDocuments;
  preflight: PortalPreflightResult;
  answers?: SnapshotAnswer[];
  consentDecisions?: SnapshotConsentDecision[];
  now?: Date;
}): ApplicationSnapshot {
  const now = input.now ?? new Date();
  const answers: SnapshotAnswer[] = [];
  if (input.answers) {
    answers.push(...input.answers);
  } else if (input.preflight.plan) {
    for (const item of input.preflight.plan.items) {
      if (item.kind !== "fill" || !item.value) continue;
      // A plan value is a FillValue object: show the exact text, option or checked state the owner approves.
      const v = item.value;
      const value: string | boolean = v.kind === "text" ? v.text : v.kind === "option" ? v.option : v.kind === "checked" ? v.checked : v.document;
      const r = item.resolution;
      answers.push({
        fieldId: item.fieldId,
        label: input.preflight.fieldLabels[item.fieldId] ?? item.fieldId,
        intent: item.intent ?? null,
        value,
        source: item.provenance?.source === "answer_bank" ? "answer_bank" : "profile",
        sensitive: false,
        ...(r && r.stage !== "deterministic" && r.canonicalId ? { resolution: { stage: r.stage, canonicalId: r.canonicalId, ...(r.mappingKey ? { mappingKey: r.mappingKey } : {}) } } : {}),
        ...(item.legalCategory ? { category: item.legalCategory } : {}),
      });
    }
  }
  answers.sort((a, b) => a.fieldId.localeCompare(b.fieldId));
  // Inferred answers the review cannot display in full go back to the owner instead of being approved unseen.
  const overflow: SnapshotUnresolvedQuestion[] = [];
  const inferred = answers.filter(isInferredAnswer);
  for (const a of inferred.slice(REVIEW_MAX_INFERRED)) {
    answers.splice(answers.indexOf(a), 1);
    overflow.push({ fieldId: a.fieldId, label: a.label, required: input.preflight.fieldRequired?.[a.fieldId] ?? true, reason: "Too many inferred answers to review in one message: answer it yourself" });
  }

  const consentDecisions: SnapshotConsentDecision[] =
    input.consentDecisions
    ?? input.preflight.fields.consentAndAttestation.map((c) => ({
      fieldId: c.fieldId,
      label: c.label,
      category: c.category ?? "sensitive",
      decision: "owner_manual_only" as const,
      decidedAt: null,
    }));
  consentDecisions.sort((a, b) => a.fieldId.localeCompare(b.fieldId));

  const unresolvedQuestions: SnapshotUnresolvedQuestion[] = [...input.preflight.fields.missingMaterialAnswers.map((q) => ({
    fieldId: q.fieldId,
    label: q.label,
    required: q.required,
    reason: q.reason,
  })), ...overflow];
  unresolvedQuestions.sort((a, b) => a.fieldId.localeCompare(b.fieldId));

  const submissionReadiness = deriveSubmissionReadiness({
    preflight: input.preflight,
    unresolvedQuestions,
    consentDecisions,
  });

  const documentKinds: ("resume" | "cover_letter")[] = ["resume"];
  if (input.documents.coverLetterId) documentKinds.push("cover_letter");

  const base: Omit<ApplicationSnapshot, "integrityHash"> = {
    snapshotVersion: (input.previousVersion ?? 0) + 1,
    createdAt: now.toISOString(),
    userId: input.userId,
    packageId: input.packageId,
    packageRevision: input.packageRevision,
    applicationId: input.applicationId,
    jobId: input.jobId,
    employer: {
      company: input.company,
      provider: input.preflight.provider,
      boardToken: input.preflight.binding?.boardToken ?? null,
      postingId: input.preflight.binding?.postingId ?? null,
    },
    destinationOrigin: input.preflight.destinationOrigin,
    documents: input.documents,
    answers,
    disclosures: {
      profileFields: answers.filter((a) => a.source === "profile").map((a) => a.intent ?? a.label),
      documentKinds,
      employerAnswersCount: answers.filter((a) => a.source !== "profile").length,
    },
    consentDecisions,
    unresolvedQuestions,
    authStatus: input.preflight.authStatus,
    preflight: {
      evaluatedAt: input.preflight.evaluatedAt,
      postingOpen: input.preflight.postingOpen,
      portalSupported: input.preflight.portalSupported,
      captchaPresent: input.preflight.captchaPresent,
      automatedSubmissionPermitted: input.preflight.automatedSubmissionPermitted,
      blockingReasons: input.preflight.blockingReasons,
    },
    submissionReadiness,
  };

  return {
    ...base,
    integrityHash: computeSnapshotIntegrityHash(base),
  };
}

/**
 * Persists a new complete application snapshot atomically into `application_packages.handoff.m21` in Supabase.
 * Creating a new snapshot automatically invalidates any prior authorization for an older snapshot.
 */
export async function saveApplicationSnapshot(
  db: PrismaClient,
  userId: string,
  packageId: string,
  snapshot: ApplicationSnapshot,
  now = new Date(),
): Promise<{ ok: true; state: M21PackageState } | { ok: false; code: string; message: string }> {
  const pkg = await db.applicationPackage.findFirst({
    where: { id: packageId, userId },
    select: { id: true, userId: true, jobId: true, status: true, revision: true, handoff: true, progressMessageId: true, telegramChatId: true },
  });
  if (!pkg) return { ok: false, code: "not_found", message: "Application package not found." };
  if (pkg.status === "submitted" || pkg.status === "cancelled" || pkg.status === "superseded") {
    return { ok: false, code: "invalid_transition", message: `Cannot update snapshot on a ${pkg.status} package.` };
  }
  if (snapshot.packageId !== pkg.id || snapshot.userId !== userId || snapshot.packageRevision !== pkg.revision) {
    return { ok: false, code: "binding_mismatch", message: "Snapshot does not match package owner or revision." };
  }
  const recomputed = computeSnapshotIntegrityHash(snapshot);
  if (!safeHashEqual(recomputed, snapshot.integrityHash)) {
    return { ok: false, code: "integrity_mismatch", message: "Snapshot integrity hash mismatch." };
  }

  const prev = readM21State(pkg);
  const invalidatedAuth: SubmissionAuthorization | null = prev?.authorization
    ? {
        ...prev.authorization,
        status: prev.authorization.status === "consumed" ? "consumed" : "invalidated",
        invalidatedAt: prev.authorization.status === "consumed" ? prev.authorization.invalidatedAt : now.toISOString(),
        invalidatedReason:
          prev.authorization.status === "consumed"
            ? prev.authorization.invalidatedReason
            : "Superseded by a newer application snapshot.",
      }
    : null;

  const nextState: M21PackageState = {
    snapshot,
    authorization: invalidatedAuth,
    execution: prev?.execution ?? null,
  };

  const updated = await db.$executeRaw`
    UPDATE application_packages
    SET handoff = jsonb_set(COALESCE(handoff, '{}'::jsonb), '{m21}', ${JSON.stringify(nextState)}::jsonb),
        updated_at = ${now},
        progress_hash = CASE WHEN ${telegramPanelV2()} AND progress_message_id IS NOT NULL THEN NULL ELSE progress_hash END
    WHERE id = ${pkg.id}::uuid AND user_id = ${userId}::uuid AND revision = ${pkg.revision}
  `;
  if (updated !== 1) return { ok: false, code: "version_conflict", message: "Package changed concurrently." };
  const panelDirty = telegramPanelV2() && Boolean(pkg.progressMessageId);
  if (panelDirty) notifyWorkerLane(db, "packages");
  const blocker = actionableBlockerFromSnapshot(snapshot);
  if (blocker && pkg.telegramChatId) {
    await notifyActionableBlocker(db, pkg, blocker, { panelAlreadyDirty: panelDirty, now }).catch(() => undefined);
  }
  return { ok: true, state: nextState };
}

/** Classifies the primary actionable blocker on a snapshot, if any. */
export function actionableBlockerFromSnapshot(snapshot: ApplicationSnapshot): ActionableBlocker | null {
  if (
    snapshot.authStatus === "authentication_required"
    || snapshot.authStatus === "registration_required"
    || snapshot.authStatus === "verification_required"
  ) {
    return { kind: "authentication", subkind: snapshot.authStatus };
  }
  if (snapshot.authStatus === "human_intervention_required" || snapshot.preflight.captchaPresent) {
    return { kind: "captcha", subkind: snapshot.preflight.captchaPresent ? "captcha_present" : "human_intervention_required" };
  }
  const manualConsents = snapshot.consentDecisions.filter((c) => c.decision === "owner_manual_only" || c.decision === "declined");
  if (manualConsents.length > 0) {
    return {
      kind: "consent",
      subkind: "consent_required",
      items: manualConsents.map((c) => c.label),
    };
  }
  const reqUnresolved = snapshot.unresolvedQuestions.filter((q) => q.required);
  if (reqUnresolved.length > 0) {
    return {
      kind: "unresolved_answers",
      subkind: "missing_required_answers",
      items: reqUnresolved.map((q) => q.label),
    };
  }
  if (snapshot.submissionReadiness === "blocked" && snapshot.preflight.blockingReasons.some((r) => /unsupported/i.test(r))) {
    return {
      kind: "unsupported_controls",
      subkind: "unsupported_required_controls",
      detail: snapshot.preflight.blockingReasons.find((r) => /unsupported/i.test(r)) ?? null,
    };
  }
  return null;
}

export interface LiveAuthorizationContext {
  userId: string;
  packageId: string;
  packageRevision: number;
  jobId: string;
  provider: Provider;
  boardToken: string;
  postingId: string;
  destinationOrigin: string;
  approvedResumeId: string | null;
  approvedResumeHash: string | null;
  approvedCoverLetterId: string | null;
  approvedCoverLetterHash: string | null;
}

export type AuthorizationVerification =
  | { ok: true }
  | { ok: false; code: string; reason: string };

/**
 * Pure verifier enforcing every M21.3 binding & anti-replay guarantee before submission execution.
 */
export function verifySubmissionAuthorization(
  snapshot: ApplicationSnapshot | null,
  auth: SubmissionAuthorization | null,
  live: LiveAuthorizationContext,
  now = new Date(),
): AuthorizationVerification {
  if (!snapshot || !auth) {
    return { ok: false, code: "not_authorized", reason: "No explicit complete-application submission authorization exists." };
  }
  if (auth.status !== "authorized") {
    return { ok: false, code: "not_active", reason: `Authorization is ${auth.status} and cannot be used.` };
  }
  if (auth.usedAt !== null) {
    return { ok: false, code: "replayed", reason: "Authorization has already been used." };
  }
  if (auth.invalidatedAt !== null) {
    return { ok: false, code: "invalidated", reason: auth.invalidatedReason ?? "Authorization was invalidated." };
  }
  const exp = new Date(auth.expiresAt);
  if (Number.isNaN(exp.getTime()) || now.getTime() >= exp.getTime()) {
    return { ok: false, code: "expired", reason: "Submission authorization has expired; review and re-approve." };
  }
  if (auth.userId !== live.userId || snapshot.userId !== live.userId) {
    return { ok: false, code: "cross_user", reason: "Authorization belongs to a different user." };
  }
  if (auth.packageId !== live.packageId || auth.packageRevision !== live.packageRevision || snapshot.packageRevision !== live.packageRevision) {
    return { ok: false, code: "stale_package", reason: "Package revision changed after authorization." };
  }
  if (auth.jobId !== live.jobId || snapshot.jobId !== live.jobId) {
    return { ok: false, code: "wrong_job", reason: "Authorization is bound to a different job." };
  }
  if (
    auth.destinationOrigin !== live.destinationOrigin
    || snapshot.destinationOrigin !== live.destinationOrigin
    || auth.employer.provider !== live.provider
    || auth.employer.boardToken?.toLowerCase() !== live.boardToken.toLowerCase()
    || auth.employer.postingId?.toLowerCase() !== live.postingId.toLowerCase()
  ) {
    return { ok: false, code: "wrong_employer", reason: "Destination origin or employer posting identity does not match authorization." };
  }
  if (
    !live.approvedResumeId
    || !live.approvedResumeHash
    || snapshot.documents.resumeId !== live.approvedResumeId
    || snapshot.documents.resumeHash !== live.approvedResumeHash
    || (snapshot.documents.coverLetterId ?? null) !== (live.approvedCoverLetterId ?? null)
    || (snapshot.documents.coverLetterHash ?? null) !== (live.approvedCoverLetterHash ?? null)
  ) {
    return { ok: false, code: "wrong_document", reason: "Approved documents no longer match the authorized snapshot." };
  }
  if (snapshot.snapshotVersion !== auth.snapshotVersion) {
    return { ok: false, code: "stale_snapshot", reason: "Snapshot version does not match authorization." };
  }
  if (snapshot.unresolvedQuestions.length > 0) {
    return { ok: false, code: "unresolved_answers", reason: "Unresolved application answers remain; cannot authorize or execute." };
  }
  if (snapshot.consentDecisions.some((c) => c.decision === "owner_manual_only" || c.decision === "declined")) {
    return { ok: false, code: "consent_required", reason: "Consent or attestation decisions require manual owner action." };
  }
  if (snapshot.submissionReadiness !== "ready_for_approval") {
    return { ok: false, code: "not_ready", reason: `Application readiness is ${snapshot.submissionReadiness}.` };
  }
  const recomputed = computeSnapshotIntegrityHash(snapshot);
  if (!safeHashEqual(recomputed, snapshot.integrityHash) || !safeHashEqual(recomputed, auth.integrityHash)) {
    return { ok: false, code: "tampered_or_changed", reason: "Snapshot contents changed after authorization; approval invalidated." };
  }
  return { ok: true };
}

/**
 * Grants an explicit, complete-application submission authorization bound to the exact snapshot hash.
 * Refuses if résumé approval alone was granted without explicit complete-application approval,
 * or if unresolved questions, consent blockers, or document drift exist.
 */
export async function authorizeApplicationSnapshot(
  db: PrismaClient,
  userId: string,
  packageId: string,
  input: {
    snapshotVersion: number;
    integrityHash: string;
    explicitCompleteApplicationApproval: boolean;
    channel: "web" | "telegram";
    ttlMinutes?: number;
  },
  now = new Date(),
): Promise<{ ok: true; authorization: SubmissionAuthorization } | { ok: false; code: string; message: string }> {
  if (!input.explicitCompleteApplicationApproval) {
    return {
      ok: false,
      code: "explicit_approval_required",
      message: "Approving a résumé alone does not authorize submission; explicit complete-application approval is required.",
    };
  }

  const pkg = await db.applicationPackage.findFirst({
    where: { id: packageId, userId },
    select: {
      id: true,
      userId: true,
      applicationId: true,
      jobId: true,
      status: true,
      revision: true,
      approvedResumeId: true,
      approvedResumeHash: true,
      approvedCoverLetterId: true,
      approvedCoverLetterHash: true,
      handoff: true,
      progressMessageId: true,
    },
  });
  if (!pkg) return { ok: false, code: "not_found", message: "Application package not found." };
  if (pkg.status !== "approved" || !pkg.approvedResumeId || !pkg.approvedResumeHash) {
    return { ok: false, code: "documents_not_approved", message: "Documents must be approved before authorizing submission." };
  }

  const m21 = readM21State(pkg);
  const snap = m21?.snapshot ?? null;
  if (!snap) return { ok: false, code: "no_snapshot", message: "No complete application snapshot has been prepared yet." };
  if (m21?.execution?.outcome === "submitted" || m21?.execution?.outcome === "outcome_unknown") {
    return {
      ok: false,
      code: "execution_locked",
      message: `Cannot re-authorize while previous execution outcome is ${m21.execution.outcome}.`,
    };
  }
  if (snap.snapshotVersion !== input.snapshotVersion) {
    return { ok: false, code: "stale_snapshot", message: "The application snapshot changed; review the latest version." };
  }
  if (!snap.destinationOrigin || !snap.employer.provider || !snap.employer.boardToken || !snap.employer.postingId) {
    return { ok: false, code: "unsupported_portal", message: "Portal destination is not verified for submission." };
  }
  if (snap.unresolvedQuestions.length > 0) {
    return { ok: false, code: "unresolved_answers", message: "Resolve all missing application answers before authorizing." };
  }
  if (snap.consentDecisions.some((c) => c.decision === "owner_manual_only" || c.decision === "declined")) {
    return { ok: false, code: "consent_required", message: "Sensitive or consent fields require manual completion on the employer portal." };
  }
  if (snap.submissionReadiness !== "ready_for_approval") {
    return { ok: false, code: "not_ready", message: `Application is not ready for authorization (${snap.submissionReadiness}).` };
  }
  if (
    snap.documents.resumeId !== pkg.approvedResumeId
    || snap.documents.resumeHash !== pkg.approvedResumeHash
    || (snap.documents.coverLetterId ?? null) !== (pkg.approvedCoverLetterId ?? null)
    || (snap.documents.coverLetterHash ?? null) !== (pkg.approvedCoverLetterHash ?? null)
  ) {
    return { ok: false, code: "document_mismatch", message: "Snapshot documents no longer match approved package documents." };
  }
  const recomputed = computeSnapshotIntegrityHash(snap);
  if (!safeHashEqual(recomputed, snap.integrityHash) || !safeHashEqual(recomputed, input.integrityHash)) {
    return { ok: false, code: "integrity_mismatch", message: "Snapshot hash does not match; review the latest snapshot." };
  }

  const ttlMs = Math.max(5, Math.min(input.ttlMinutes ?? M21_DEFAULT_AUTH_TTL_MINUTES, 7 * 24 * 60)) * 60_000;
  const authorization: SubmissionAuthorization = {
    authorizationId: randomBytes(16).toString("hex"),
    nonce: randomBytes(16).toString("hex"),
    status: "authorized",
    userId,
    packageId: pkg.id,
    packageRevision: pkg.revision,
    jobId: pkg.jobId,
    employer: snap.employer,
    destinationOrigin: snap.destinationOrigin,
    snapshotVersion: snap.snapshotVersion,
    integrityHash: recomputed,
    channel: input.channel,
    authorizedAt: now.toISOString(),
    expiresAt: new Date(now.getTime() + ttlMs).toISOString(),
    usedAt: null,
    invalidatedAt: null,
    invalidatedReason: null,
  };

  const nextState: M21PackageState = {
    snapshot: snap,
    authorization,
    execution: m21?.execution ?? null,
  };

  const updated = await db.$executeRaw`
    UPDATE application_packages
    SET handoff = jsonb_set(COALESCE(handoff, '{}'::jsonb), '{m21}', ${JSON.stringify(nextState)}::jsonb),
        updated_at = ${now},
        progress_hash = CASE WHEN ${telegramPanelV2()} AND progress_message_id IS NOT NULL THEN NULL ELSE progress_hash END
    WHERE id = ${pkg.id}::uuid AND user_id = ${userId}::uuid AND status = 'approved' AND revision = ${pkg.revision}
  `;
  if (updated !== 1) return { ok: false, code: "version_conflict", message: "Package changed concurrently." };

  await db.applicationEvent
    .create({
      data: {
        applicationId: pkg.applicationId,
        type: "preparation_status_changed",
        source: "manual",
        message: `Authorized complete application snapshot v${snap.snapshotVersion} for ${snap.employer.company} (bound to exact documents and answers; not yet submitted).`,
        metadata: {
          packageId: pkg.id,
          authorizationId: authorization.authorizationId,
          snapshotVersion: snap.snapshotVersion,
          integrityHash: authorization.integrityHash,
          channel: input.channel,
          observed: true,
        },
        occurredAt: now,
      },
    })
    .catch(() => undefined);

  // A3: confirm field mappings ONLY for inferred answers the review displayed in full (question + exact answer).
  const shown = reviewAnswerLines(snap.answers).displayedInferred.filter((a) => a.resolution?.mappingKey);
  if (shown.length) {
    await confirmMappingsFromApproval(
      db,
      userId,
      shown.map((a) => ({ mappingKey: a.resolution!.mappingKey!, canonicalId: a.resolution!.canonicalId, question: a.label, answer: typeof a.value === "boolean" ? (a.value ? "Yes" : "No") : String(a.value) })),
      { authorizationId: authorization.authorizationId, packageId: pkg.id, snapshotVersion: snap.snapshotVersion, integrityHash: authorization.integrityHash, channel: input.channel, at: now.toISOString() },
      now,
    ).catch((e) => console.warn("[m21] confirming field mappings failed", String(e).slice(0, 200)));
  }

  if (telegramPanelV2() && pkg.progressMessageId) notifyWorkerLane(db, "packages");
  return { ok: true, authorization };
}

/** Atomically invalidates any active M21 submission authorization on the package. */
export async function invalidateM21Authorization(
  db: PrismaClient,
  userId: string,
  packageId: string,
  reason: string,
  now = new Date(),
): Promise<boolean> {
  const pkg = await db.applicationPackage.findFirst({
    where: { id: packageId, userId },
    select: { id: true, handoff: true },
  });
  if (!pkg) return false;
  const m21 = readM21State(pkg);
  if (!m21?.authorization || m21.authorization.status === "consumed" || m21.authorization.status === "invalidated") {
    return false;
  }
  const nextState: M21PackageState = {
    ...m21,
    authorization: {
      ...m21.authorization,
      status: "invalidated",
      invalidatedAt: now.toISOString(),
      invalidatedReason: reason.slice(0, 200),
    },
  };
  const updated = await db.$executeRaw`
    UPDATE application_packages
    SET handoff = jsonb_set(COALESCE(handoff, '{}'::jsonb), '{m21}', ${JSON.stringify(nextState)}::jsonb),
        updated_at = ${now}
    WHERE id = ${pkg.id}::uuid AND user_id = ${userId}::uuid
  `;
  return updated === 1;
}
