/**
 * M21.4 Submission Execution Foundation (strictly behind disabled feature flags).
 *
 * - Refuses every execution unless `PROREZ_M21_AUTHORIZED_APPLY=on` AND `PROREZ_M21_AUTO_SUBMIT=on`.
 * - Enforces pre-submission revalidation of user, employer, job, origin, exact approved document
 *   versions/hashes, exact snapshot integrity hash, expiry, and single-use atomic consumption.
 * - Strictly distinguishes the 4 required outcomes:
 *   1. `submitted`                   — verified employer confirmation; pins versions via `markSubmitted`.
 *   2. `not_submitted`               — definitely not submitted; safe to fix and re-authorize.
 *   3. `outcome_unknown`             — uncertain outcome after submit attempt; LOCKS automatic retry!
 *   4. `human_intervention_required` — CAPTCHA / auth / MFA / unsupported gate; pauses for owner.
 * - Never submits live employer applications during this milestone; tested via synthetic local adapters.
 */
import { randomBytes } from "node:crypto";
import type { PrismaClient } from "../../generated/prisma/client";
import { identityFromUrl, urlInBinding } from "../../autofill/binding";
import { normalizeQuestion } from "../../autofill/intents";
import type { Provider } from "../../autofill/protocol";
import { markSubmitted } from "../../studio/service";
import { notifyWorkerLane } from "../../worker/pg-wakeup";
import { recordAssistState } from "../assist";
import { telegramPanelV2 } from "../config";
import { m21AutoSubmitEnabled, m21ProviderAutoSubmitEnabled } from "./config";
import {
  readM21State,
  verifySubmissionAuthorization,
  type ApplicationSnapshot,
  type ExecutionOutcome,
  type M21ExecutionRecord,
  type M21PackageState,
  type SubmissionAuthorization,
} from "./snapshot";

export interface SubmissionAdapterContext {
  attemptId: string;
  snapshot: ApplicationSnapshot;
  authorization: SubmissionAuthorization;
  postingUrl: string;
}

export interface AdapterPreflightCheck {
  ok: boolean;
  requiresHuman?: boolean;
  reason?: string;
  /** Optional live browser URL observed right before submit; validated against the authorized posting binding. */
  observedUrl?: string | null;
  /** Optional live required question labels observed right before submit; any new question outside the approved snapshot aborts execution. */
  observedRequiredQuestions?: string[];
}

export interface AdapterSubmitResult {
  outcome: ExecutionOutcome;
  reason: string;
  receiptRef?: string | null;
}

export interface SubmissionAdapter {
  provider: Provider;
  supportsAutomatedSubmit: boolean;
  preflightCheck(ctx: SubmissionAdapterContext): Promise<AdapterPreflightCheck>;
  executeSubmit(ctx: SubmissionAdapterContext): Promise<AdapterSubmitResult>;
}

export type ExecutionResponse =
  | { ok: true; record: M21ExecutionRecord }
  | { ok: false; code: string; message: string };

/**
 * Executes an explicitly authorized submission through a provider-specific adapter.
 * Strictly gated by `m21AutoSubmitEnabled` (off by default).
 */
export async function executeAuthorizedSubmission(
  db: PrismaClient,
  deps: {
    adapters: Partial<Record<Provider, SubmissionAdapter>>;
    env?: Readonly<Record<string, string | undefined>>;
    today?: string;
  },
  req: {
    userId: string;
    packageId: string;
    authorizationId: string;
    nonce: string;
  },
  now = new Date(),
): Promise<ExecutionResponse> {
  if (!m21AutoSubmitEnabled(deps.env)) {
    return {
      ok: false,
      code: "disabled",
      message: "Automated submission is disabled (PROREZ_M21_AUTO_SUBMIT is off). Manual submission safeguards stay active.",
    };
  }

  // Narrow projection on application_packages + job_postings (M20.1 / Phase 8 compliance).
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
      progressMessageId: true,
      job: { select: { postingUrl: true, discoveryStatus: true } },
    },
  });
  if (!pkg) return { ok: false, code: "not_found", message: "Application package not found." };
  if (pkg.status === "submitted") {
    return { ok: false, code: "duplicate_submission", message: "This application is already recorded as submitted." };
  }
  if (pkg.status !== "approved") {
    return { ok: false, code: "not_approved", message: `Package status is ${pkg.status}; only approved packages may execute.` };
  }
  if (pkg.job.discoveryStatus === "expired" || pkg.job.discoveryStatus === "dismissed") {
    return { ok: false, code: "posting_closed", message: "Job posting is no longer open." };
  }

  const binding = pkg.job.postingUrl ? identityFromUrl(pkg.job.postingUrl) : null;
  if (!binding) {
    return { ok: false, code: "unsupported_portal", message: "Job posting URL is not on a supported ATS portal." };
  }

  const m21 = readM21State(pkg);
  if (m21?.execution?.outcome === "submitted") {
    return { ok: false, code: "duplicate_submission", message: "Submission already completed for this package." };
  }
  if (m21?.execution?.outcome === "outcome_unknown") {
    return {
      ok: false,
      code: "outcome_unknown_locked",
      message: "Previous submission outcome is uncertain. Never retry automatically — verify on the employer portal first.",
    };
  }
  if (m21?.authorization?.status === "consuming") {
    return {
      ok: false,
      code: "outcome_unknown_locked",
      message: "A previous submission attempt was interrupted before completion. Reconcile and verify on the employer portal before any retry.",
    };
  }

  const snap = m21?.snapshot ?? null;
  const auth = m21?.authorization ?? null;
  if (!auth || auth.authorizationId !== req.authorizationId || auth.nonce !== req.nonce) {
    return { ok: false, code: "authorization_mismatch", message: "Authorization token or nonce does not match." };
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
  if (!verified.ok) {
    return { ok: false, code: verified.code, message: verified.reason };
  }

  if (!m21ProviderAutoSubmitEnabled(binding.provider, deps.env)) {
    return {
      ok: false,
      code: "provider_disabled",
      message: `Automated submission is not enabled for provider '${binding.provider}' (check PROREZ_M21_AUTO_SUBMIT_PROVIDERS).`,
    };
  }

  const adapter = deps.adapters[binding.provider];
  if (!adapter || !adapter.supportsAutomatedSubmit) {
    return {
      ok: false,
      code: "adapter_unsupported",
      message: `Automated submission is not supported for ${binding.provider}; submit manually in your browser.`,
    };
  }

  // Atomic single-use claim in Supabase BEFORE calling the adapter (prevents concurrent/replay double-submit).
  const claimingAuth: SubmissionAuthorization = {
    ...auth,
    status: "consuming",
    usedAt: now.toISOString(),
  };
  const claimingState: M21PackageState = {
    snapshot: snap!,
    authorization: claimingAuth,
    execution: m21?.execution ?? null,
  };
  const claimed = await db.$executeRaw`
    UPDATE application_packages
    SET handoff = jsonb_set(COALESCE(handoff, '{}'::jsonb), '{m21}', ${JSON.stringify(claimingState)}::jsonb),
        updated_at = ${now}
    WHERE id = ${pkg.id}::uuid
      AND user_id = ${req.userId}::uuid
      AND status = 'approved'
      AND revision = ${pkg.revision}
      AND handoff->'m21'->'authorization'->>'authorizationId' = ${req.authorizationId}
      AND handoff->'m21'->'authorization'->>'nonce' = ${req.nonce}
      AND handoff->'m21'->'authorization'->>'status' = 'authorized'
  `;
  if (claimed !== 1) {
    return { ok: false, code: "replayed_or_conflict", message: "Authorization was already claimed or package changed." };
  }

  const attemptId = randomBytes(12).toString("hex");
  const ctx: SubmissionAdapterContext = {
    attemptId,
    snapshot: snap!,
    authorization: claimingAuth,
    postingUrl: pkg.job.postingUrl!,
  };

  let result: AdapterSubmitResult;
  try {
    const pre = await adapter.preflightCheck(ctx);
    if (!pre.ok) {
      result = {
        outcome: pre.requiresHuman ? "human_intervention_required" : "not_submitted",
        reason: pre.reason ?? "Pre-submission portal compatibility check failed.",
      };
    } else if (pre.observedUrl && !urlInBinding(pre.observedUrl, binding)) {
      result = {
        outcome: "not_submitted",
        reason: "Browser navigated outside the authorized employer posting; submission aborted before submit.",
      };
    } else {
      // Check for newly added required application questions after approval.
      const approvedLabels = new Set(snap!.answers.map((a) => normalizeQuestion(a.label)));
      const unexpectedRequired = (pre.observedRequiredQuestions ?? []).filter(
        (q) => !approvedLabels.has(normalizeQuestion(q)),
      );
      if (unexpectedRequired.length > 0) {
        result = {
          outcome: "human_intervention_required",
          reason: `Employer form added ${unexpectedRequired.length} required question(s) after approval; re-review required.`,
        };
      } else {
        // Re-check approval & document hashes immediately before calling executeSubmit (guards mid-execution revocation/edits).
        const fresh = await db.applicationPackage.findFirst({
          where: { id: pkg.id, userId: req.userId },
          select: {
            status: true,
            revision: true,
            approvedResumeId: true,
            approvedResumeHash: true,
            approvedCoverLetterId: true,
            approvedCoverLetterHash: true,
            handoff: true,
          },
        });
        const freshAuth = fresh ? readM21State(fresh)?.authorization : null;
        const stillValid =
          fresh !== null
          && fresh.status === "approved"
          && fresh.revision === pkg.revision
          && fresh.approvedResumeId === pkg.approvedResumeId
          && fresh.approvedResumeHash === pkg.approvedResumeHash
          && (fresh.approvedCoverLetterId ?? null) === (pkg.approvedCoverLetterId ?? null)
          && (fresh.approvedCoverLetterHash ?? null) === (pkg.approvedCoverLetterHash ?? null)
          && freshAuth?.authorizationId === auth.authorizationId
          && freshAuth?.status === "consuming";
        if (!stillValid) {
          result = {
            outcome: "not_submitted",
            reason: "Approval was revoked or documents changed during execution; aborted before submit.",
          };
        } else {
          result = await adapter.executeSubmit(ctx);
        }
      }
    }
  } catch (err) {
    // An unexpected exception during submit leaves the remote outcome uncertain: NEVER blindly retry!
    result = {
      outcome: "outcome_unknown",
      reason: `Unexpected execution error; verify on employer portal before retrying (${err instanceof Error ? err.message.slice(0, 120) : "unknown"}).`,
    };
  }

  const record: M21ExecutionRecord = {
    attemptId,
    authorizationId: auth.authorizationId,
    provider: binding.provider,
    outcome: result.outcome,
    reason: result.reason.slice(0, 240),
    receiptRef: result.receiptRef ?? null,
    retryAllowed: result.outcome === "not_submitted" || result.outcome === "human_intervention_required",
    recordedAt: now.toISOString(),
  };

  const finalAuth: SubmissionAuthorization = {
    ...claimingAuth,
    status: "consumed",
  };
  const finalState: M21PackageState = {
    snapshot: snap!,
    authorization: finalAuth,
    execution: record,
  };

  await db.$executeRaw`
    UPDATE application_packages
    SET handoff = jsonb_set(COALESCE(handoff, '{}'::jsonb), '{m21}', ${JSON.stringify(finalState)}::jsonb),
        updated_at = ${now},
        progress_hash = CASE WHEN ${telegramPanelV2()} AND progress_message_id IS NOT NULL THEN NULL ELSE progress_hash END
    WHERE id = ${pkg.id}::uuid AND user_id = ${req.userId}::uuid
  `;

  if (result.outcome === "submitted") {
    const today = deps.today ?? now.toISOString().slice(0, 10);
    await markSubmitted(db, req.userId, {
      applicationId: pkg.applicationId,
      resumeId: pkg.approvedResumeId!,
      coverLetterId: pkg.approvedCoverLetterId,
      submittedOn: today,
      today,
      applicationUrl: pkg.job.postingUrl,
      requisitionId: record.receiptRef,
      note: `Submitted via authorized M21 snapshot v${snap!.snapshotVersion} (${binding.provider}${record.receiptRef ? `, ref ${record.receiptRef}` : ""}).`,
    });
    await db.applicationPackage.updateMany({
      where: { id: pkg.id, userId: req.userId, status: "approved" },
      data: {
        status: "submitted",
        finishedAt: now,
        ...(pkg.progressMessageId ? { progressHash: null } : {}),
      },
    });
  } else if (result.outcome === "human_intervention_required") {
    await recordAssistState(
      db,
      req.userId,
      pkg.id,
      {
        state: "human_intervention_required",
        provider: binding.provider,
        url: pkg.job.postingUrl,
        reason: record.reason,
      },
      now,
    ).catch(() => undefined);
  } else {
    await db.applicationEvent
      .create({
        data: {
          applicationId: pkg.applicationId,
          type: "preparation_status_changed",
          source: "system",
          message:
            result.outcome === "outcome_unknown"
              ? `Submission outcome uncertain (${binding.provider}): ${record.reason}. Auto-retry locked; verify on employer portal.`
              : `Application not submitted (${binding.provider}): ${record.reason}.`,
          metadata: { packageId: pkg.id, execution: record as object, observed: true },
          occurredAt: now,
        },
      })
      .catch(() => undefined);
  }

  if (telegramPanelV2() && pkg.progressMessageId) notifyWorkerLane(db, "packages");
  return { ok: true, record };
}

/**
 * Reconciles a package left in `authorization.status === "consuming"` after a worker crash during submission.
 * Marks the outcome as `outcome_unknown` (`retryAllowed: false`) so it is NEVER blindly retried and surfaces
 * clearly to the owner for manual portal verification.
 */
export async function reconcileInterruptedExecution(
  db: PrismaClient,
  userId: string,
  packageId: string,
  now = new Date(),
): Promise<{ reconciled: boolean; record: M21ExecutionRecord | null }> {
  const pkg = await db.applicationPackage.findFirst({
    where: { id: packageId, userId },
    select: { id: true, applicationId: true, handoff: true, progressMessageId: true },
  });
  if (!pkg) return { reconciled: false, record: null };
  const m21 = readM21State(pkg);
  if (!m21?.snapshot || !m21.authorization || m21.authorization.status !== "consuming") {
    return { reconciled: false, record: m21?.execution ?? null };
  }
  const provider: Provider = m21.snapshot.employer.provider ?? "greenhouse";
  const record: M21ExecutionRecord = {
    attemptId: `interrupted-${randomBytes(8).toString("hex")}`,
    authorizationId: m21.authorization.authorizationId,
    provider,
    outcome: "outcome_unknown",
    reason: "Worker crashed or was interrupted during submission; verify on employer portal before taking action.",
    receiptRef: null,
    retryAllowed: false,
    recordedAt: now.toISOString(),
  };
  const nextState: M21PackageState = {
    snapshot: m21.snapshot,
    authorization: { ...m21.authorization, status: "consumed" },
    execution: record,
  };
  await db.$executeRaw`
    UPDATE application_packages
    SET handoff = jsonb_set(COALESCE(handoff, '{}'::jsonb), '{m21}', ${JSON.stringify(nextState)}::jsonb),
        updated_at = ${now},
        progress_hash = CASE WHEN ${telegramPanelV2()} AND progress_message_id IS NOT NULL THEN NULL ELSE progress_hash END
    WHERE id = ${pkg.id}::uuid AND user_id = ${userId}::uuid
  `;
  await db.applicationEvent
    .create({
      data: {
        applicationId: pkg.applicationId,
        type: "preparation_status_changed",
        source: "system",
        message: `Interrupted submission reconciled as outcome_unknown (${provider}): auto-retry locked; verify on employer portal.`,
        metadata: { packageId: pkg.id, execution: record as object, observed: true },
        occurredAt: now,
      },
    })
    .catch(() => undefined);
  if (telegramPanelV2() && pkg.progressMessageId) notifyWorkerLane(db, "packages");
  return { reconciled: true, record };
}

/** Local synthetic adapter factory for offline fixture tests (zero network traffic). */
export function createSyntheticSubmissionAdapter(
  provider: Provider,
  behavior: {
    supportsAutomatedSubmit?: boolean;
    preflight?: AdapterPreflightCheck;
    submit?: AdapterSubmitResult | (() => Promise<AdapterSubmitResult>);
  },
): SubmissionAdapter {
  return {
    provider,
    supportsAutomatedSubmit: behavior.supportsAutomatedSubmit ?? true,
    async preflightCheck() {
      return behavior.preflight ?? { ok: true };
    },
    async executeSubmit() {
      if (typeof behavior.submit === "function") return behavior.submit();
      return behavior.submit ?? { outcome: "submitted", reason: "Synthetic confirmation received.", receiptRef: "SYN-001" };
    },
  };
}
