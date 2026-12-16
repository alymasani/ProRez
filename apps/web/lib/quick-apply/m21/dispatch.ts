/**
 * M21 Authoritative Execution Queue Bridge for the Paired Chrome Extension.
 *
 * Connects Telegram/Web complete-application authorization (`handoff.m21.authorization`)
 * directly to the owner's paired PC Chrome extension without requiring any redundant local click:
 * 1. `listAuthorizedExecutionsForDevice` — 0 DB queries when `PROREZ_M21_AUTO_SUBMIT` is OFF;
 *    when ON, uses a narrow projection on `application_packages` + `job_postings` and filters
 *    to providers enabled by `PROREZ_M21_AUTO_SUBMIT_PROVIDERS`.
 * 2. `claimAuthorizedExecutionForExtension` — revalidates exact user/employer/job/origin/hashes/expiry
 *    and atomically claims single-use ownership (`authorized` -> `consuming`) in PostgreSQL so
 *    concurrent workers, multiple browser windows, or restarts can never double-execute.
 * 3. `completeExtensionExecution` — records one of the 4 strict outcomes (`submitted`, `not_submitted`,
 *    `outcome_unknown` [retry-locked], `human_intervention_required` [M20E assist + Telegram blocker]).
 */
import { randomBytes } from "node:crypto";
import type { PrismaClient } from "../../generated/prisma/client";
import { identityFromUrl } from "../../autofill/binding";
import type { Provider } from "../../autofill/protocol";
import { markSubmitted } from "../../studio/service";
import { notifyWorkerLane } from "../../worker/pg-wakeup";
import { recordAssistState } from "../assist";
import { notifyActionableBlocker } from "../blockers";
import { m21AutoSubmitEnabled, m21ProviderAutoSubmitEnabled } from "./config";
import {
  readM21State,
  verifySubmissionAuthorization,
  type ApplicationSnapshot,
  type ExecutionOutcome,
  type M21ExecutionRecord,
  type M21PackageState,
} from "./snapshot";

export interface PendingAuthorizedExecution {
  packageId: string;
  applicationId: string;
  jobId: string;
  company: string;
  title: string;
  provider: Provider;
  postingUrl: string;
  authorizationId: string;
  nonce: string;
  snapshotVersion: number;
  integrityHash: string;
  expiresAt: string;
}

export interface ClaimedExtensionExecution {
  attemptId: string;
  packageId: string;
  applicationId: string;
  jobId: string;
  provider: Provider;
  postingUrl: string;
  authorizationId: string;
  snapshot: ApplicationSnapshot;
}

/**
 * Lists authorized, unexpired M21 executions ready for the owner's paired Chrome extension.
 * Returns immediately with 0 DB queries when `PROREZ_M21_AUTO_SUBMIT` is OFF (zero idle egress).
 */
export async function listAuthorizedExecutionsForDevice(
  db: PrismaClient,
  userId: string,
  env: Readonly<Record<string, string | undefined>> = process.env,
  now = new Date(),
): Promise<{ enabled: boolean; jobs: PendingAuthorizedExecution[] }> {
  if (!m21AutoSubmitEnabled(env)) return { enabled: false, jobs: [] };

  const pkgs = await db.applicationPackage.findMany({
    where: { userId, status: "approved" },
    select: {
      id: true,
      applicationId: true,
      jobId: true,
      revision: true,
      approvedResumeId: true,
      approvedResumeHash: true,
      approvedCoverLetterId: true,
      approvedCoverLetterHash: true,
      handoff: true,
      job: { select: { company: true, title: true, postingUrl: true, discoveryStatus: true } },
    },
    orderBy: { updatedAt: "asc" },
    take: 10,
  });

  const jobs: PendingAuthorizedExecution[] = [];
  for (const pkg of pkgs) {
    if (!pkg.job.postingUrl || pkg.job.discoveryStatus === "expired" || pkg.job.discoveryStatus === "dismissed") continue;
    const binding = identityFromUrl(pkg.job.postingUrl);
    if (!binding || !m21ProviderAutoSubmitEnabled(binding.provider, env)) continue;
    const m21 = readM21State(pkg);
    const snap = m21?.snapshot ?? null;
    const auth = m21?.authorization ?? null;
    if (!snap || !auth || auth.status !== "authorized") continue;
    if (m21?.execution?.outcome === "outcome_unknown" && !m21.execution.retryAllowed) continue;

    const ok = verifySubmissionAuthorization(
      snap,
      auth,
      {
        userId,
        packageId: pkg.id,
        packageRevision: pkg.revision,
        jobId: pkg.jobId,
        provider: binding.provider,
        boardToken: binding.boardToken,
        postingId: binding.postingId,
        destinationOrigin: binding.origin,
        approvedResumeId: pkg.approvedResumeId,
        approvedResumeHash: pkg.approvedResumeHash,
        approvedCoverLetterId: pkg.approvedCoverLetterId,
        approvedCoverLetterHash: pkg.approvedCoverLetterHash,
      },
      now,
    );
    if (!ok.ok) continue;

    jobs.push({
      packageId: pkg.id,
      applicationId: pkg.applicationId,
      jobId: pkg.jobId,
      company: pkg.job.company,
      title: pkg.job.title,
      provider: binding.provider,
      postingUrl: pkg.job.postingUrl,
      authorizationId: auth.authorizationId,
      nonce: auth.nonce,
      snapshotVersion: snap.snapshotVersion,
      integrityHash: snap.integrityHash,
      expiresAt: auth.expiresAt,
    });
  }
  return { enabled: true, jobs };
}

/**
 * Atomically claims single-use execution ownership (`authorized` -> `consuming`) for a paired extension device.
 */
export async function claimAuthorizedExecutionForExtension(
  db: PrismaClient,
  req: {
    userId: string;
    deviceId: string;
    packageId: string;
    authorizationId: string;
    nonce: string;
    env?: Readonly<Record<string, string | undefined>>;
  },
  now = new Date(),
): Promise<{ ok: true; execution: ClaimedExtensionExecution } | { ok: false; code: string; message: string }> {
  const env = req.env ?? process.env;
  if (!m21AutoSubmitEnabled(env)) {
    return { ok: false, code: "disabled", message: "M21 automated submission is disabled." };
  }

  const pkg = await db.applicationPackage.findFirst({
    where: { id: req.packageId, userId: req.userId },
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
      job: { select: { postingUrl: true, discoveryStatus: true } },
    },
  });
  if (!pkg) return { ok: false, code: "not_found", message: "Application package not found." };
  if (pkg.status === "submitted") return { ok: false, code: "duplicate_submission", message: "Already submitted." };
  if (pkg.status !== "approved") return { ok: false, code: "not_approved", message: `Package status is ${pkg.status}.` };
  if (!pkg.job.postingUrl || pkg.job.discoveryStatus === "expired" || pkg.job.discoveryStatus === "dismissed") {
    return { ok: false, code: "posting_closed", message: "Job posting is no longer open." };
  }

  const binding = identityFromUrl(pkg.job.postingUrl);
  if (!binding) return { ok: false, code: "unsupported_portal", message: "Unsupported employer portal." };
  if (!m21ProviderAutoSubmitEnabled(binding.provider, env)) {
    return { ok: false, code: "provider_disabled", message: `Provider '${binding.provider}' is not enabled for auto-submit.` };
  }

  const m21 = readM21State(pkg);
  if (m21?.execution?.outcome === "outcome_unknown" && !m21.execution.retryAllowed) {
    return { ok: false, code: "outcome_unknown_locked", message: "Prior submission outcome uncertain; manual verification required." };
  }
  const snap = m21?.snapshot ?? null;
  const auth = m21?.authorization ?? null;
  if (!snap || !auth || auth.authorizationId !== req.authorizationId || auth.nonce !== req.nonce) {
    return { ok: false, code: "authorization_mismatch", message: "Authorization ID or nonce does not match." };
  }

  const verified = verifySubmissionAuthorization(
    snap,
    auth,
    {
      userId: req.userId,
      packageId: pkg.id,
      packageRevision: pkg.revision,
      jobId: pkg.jobId,
      provider: binding.provider,
      boardToken: binding.boardToken,
      postingId: binding.postingId,
      destinationOrigin: binding.origin,
      approvedResumeId: pkg.approvedResumeId,
      approvedResumeHash: pkg.approvedResumeHash,
      approvedCoverLetterId: pkg.approvedCoverLetterId,
      approvedCoverLetterHash: pkg.approvedCoverLetterHash,
    },
    now,
  );
  if (!verified.ok) return { ok: false, code: verified.code, message: verified.reason };

  const attemptId = `m21-ext-${randomBytes(8).toString("hex")}`;
  const claimedState: M21PackageState = {
    snapshot: snap,
    authorization: { ...auth, status: "consuming" },
    execution: m21?.execution ?? null,
  };
  const claimCount = await db.$executeRaw`
    UPDATE application_packages
    SET handoff = jsonb_set(COALESCE(handoff, '{}'::jsonb), '{m21}', ${JSON.stringify(claimedState)}::jsonb, true),
        updated_at = ${now}
    WHERE id = ${pkg.id}::uuid
      AND user_id = ${req.userId}::uuid
      AND status = 'approved'
      AND revision = ${pkg.revision}
      AND handoff->'m21'->'authorization'->>'authorizationId' = ${req.authorizationId}
      AND handoff->'m21'->'authorization'->>'nonce' = ${req.nonce}
      AND handoff->'m21'->'authorization'->>'status' = 'authorized'
  `;
  if (claimCount !== 1) {
    return { ok: false, code: "replayed_or_conflict", message: "Authorization was already claimed, revoked, or changed." };
  }

  await db.applicationEvent.create({
    data: {
      applicationId: pkg.applicationId,
      type: "note_updated",
      source: "manual",
      message: `Paired Chrome extension claimed authorized execution (${binding.provider}).`,
      metadata: { event: "m21_execution_claimed", attemptId, deviceId: req.deviceId, authorizationId: auth.authorizationId, snapshotVersion: snap.snapshotVersion },
      occurredAt: now,
    },
  });

  return {
    ok: true,
    execution: {
      attemptId,
      packageId: pkg.id,
      applicationId: pkg.applicationId,
      jobId: pkg.jobId,
      provider: binding.provider,
      postingUrl: pkg.job.postingUrl,
      authorizationId: auth.authorizationId,
      snapshot: snap,
    },
  };
}

/**
 * Records the verified outcome reported by the paired Chrome extension and updates authoritative history.
 */
export async function completeExtensionExecution(
  db: PrismaClient,
  req: {
    userId: string;
    deviceId: string;
    packageId: string;
    attemptId: string;
    authorizationId: string;
    provider: Provider;
    outcome: ExecutionOutcome;
    reason: string;
    receiptRef?: string | null;
    today?: string;
  },
  now = new Date(),
): Promise<{ ok: true; record: M21ExecutionRecord } | { ok: false; code: string; message: string }> {
  const pkg = await db.applicationPackage.findFirst({
    where: { id: req.packageId, userId: req.userId },
    select: {
      id: true,
      userId: true,
      applicationId: true,
      jobId: true,
      status: true,
      revision: true,
      approvedResumeId: true,
      approvedCoverLetterId: true,
      telegramChatId: true,
      progressMessageId: true,
      handoff: true,
      job: { select: { postingUrl: true } },
    },
  });
  if (!pkg) return { ok: false, code: "not_found", message: "Application package not found." };
  const m21 = readM21State(pkg);
  // Idempotent completion reporting: if this exact attempt was already recorded, return the stored record cleanly.
  if (
    m21?.execution
    && m21.execution.attemptId === req.attemptId
    && m21.execution.authorizationId === req.authorizationId
  ) {
    return { ok: true, record: m21.execution };
  }
  const auth = m21?.authorization ?? null;
  if (!auth || auth.authorizationId !== req.authorizationId || auth.status !== "consuming") {
    return { ok: false, code: "not_claimed", message: "This execution is not currently claimed by an active authorization." };
  }

  const record: M21ExecutionRecord = {
    attemptId: req.attemptId,
    authorizationId: req.authorizationId,
    provider: req.provider,
    outcome: req.outcome,
    reason: req.reason.slice(0, 400),
    receiptRef: req.receiptRef ?? null,
    retryAllowed: req.outcome === "not_submitted" || req.outcome === "human_intervention_required",
    recordedAt: now.toISOString(),
  };

  const nextState: M21PackageState = {
    snapshot: m21?.snapshot ?? null,
    authorization: {
      ...auth,
      status: req.outcome === "submitted" || req.outcome === "outcome_unknown" ? "consumed" : "invalidated",
      invalidatedReason: req.outcome === "submitted" || req.outcome === "outcome_unknown" ? null : req.reason.slice(0, 200),
    },
    execution: record,
  };

  await db.$executeRaw`
    UPDATE application_packages
    SET handoff = jsonb_set(COALESCE(handoff, '{}'::jsonb), '{m21}', ${JSON.stringify(nextState)}::jsonb, true),
        updated_at = ${now}
    WHERE id = ${pkg.id}::uuid AND user_id = ${req.userId}::uuid
  `;

  if (req.outcome === "submitted") {
    const appliedDate = req.today ?? now.toISOString().slice(0, 10);
    await markSubmitted(db, req.userId, {
      applicationId: pkg.applicationId,
      resumeId: pkg.approvedResumeId!,
      coverLetterId: pkg.approvedCoverLetterId,
      submittedOn: appliedDate,
      today: appliedDate,
      applicationUrl: pkg.job.postingUrl,
      requisitionId: req.receiptRef ?? null,
      note: `M21 authorized submission via paired Chrome extension (${req.provider}${req.receiptRef ? `, receipt ${req.receiptRef}` : ""}).`,
    });
    await db.applicationPackage.update({
      where: { id: pkg.id },
      data: { status: "submitted", finishedAt: now, updatedAt: now },
    });
    notifyWorkerLane(db, "packages");
  } else if (req.outcome === "human_intervention_required") {
    await recordAssistState(
      db,
      req.userId,
      pkg.id,
      { state: "human_intervention_required", provider: req.provider, reason: req.reason.slice(0, 160) },
      now,
    ).catch(() => undefined);
    await notifyActionableBlocker(
      db,
      pkg,
      { kind: "authentication", subkind: "execution_interrupted", detail: req.reason.slice(0, 200) },
      { now },
    ).catch(() => undefined);
  } else if (req.outcome === "outcome_unknown") {
    await notifyActionableBlocker(
      db,
      pkg,
      { kind: "unsupported_controls", subkind: "outcome_unknown", detail: req.reason.slice(0, 200) },
      { now },
    ).catch(() => undefined);
  }

  await db.applicationEvent.create({
    data: {
      applicationId: pkg.applicationId,
      type: "note_updated",
      source: "manual",
      message: `M21 extension execution finished: ${req.outcome} — ${req.reason.slice(0, 200)}`,
      metadata: { event: `m21_execution_${req.outcome}`, ...record, deviceId: req.deviceId },
      occurredAt: now,
    },
  });

  return { ok: true, record };
}
