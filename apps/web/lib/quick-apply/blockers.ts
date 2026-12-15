/**
 * Telegram actionable blocker notifications (`quickApply.notifyBlockers`).
 *
 * - Distinguishes the five actionable blocker categories:
 *   `authentication`, `captcha`, `consent`, `unresolved_answers`, `unsupported_controls`.
 * - Sends at most ONE notifying message per distinct actionable blocker on a package revision,
 *   deduplicated persistently via `notification_outbox.dedupe_key` (survives worker restarts;
 *   never uses a wall-clock date so an unchanged blocker does not re-alert).
 * - Updates the existing Telegram panel v2 in place (silent edit via `progressHash: null` +
 *   `notifyWorkerLane('packages')`).
 * - Never asks for or carries passwords, cookies, or MFA/verification codes.
 * - Uses narrow DB projections (M20.1 compliant).
 */
import { createHash } from "node:crypto";
import type { PrismaClient } from "../generated/prisma/client";
import { enqueueNotification } from "../telegram/outbox";
import { notifyWorkerLane } from "../worker/pg-wakeup";
import { quickApplyPrefs, telegramPanelV2 } from "./config";
import type { Package } from "./service";

export const BLOCKER_KINDS = [
  "authentication",
  "captcha",
  "consent",
  "unresolved_answers",
  "unsupported_controls",
] as const;
export type BlockerKind = (typeof BLOCKER_KINDS)[number];

export interface ActionableBlocker {
  kind: BlockerKind;
  /** Stable sub-classification (e.g. `authentication_required`, `registration_required`, `verification_required`, `hcaptcha`). */
  subkind?: string;
  /** Stable identifiers for the blocked items (field labels, question IDs, or reason code) used for persistent deduplication. */
  items?: string[];
  /** Optional concise human-readable detail (bounded, never credentials/tokens/page dumps). */
  detail?: string | null;
}

const KIND_GUIDANCE: Record<BlockerKind, { headline: string; action: string }> = {
  authentication: {
    headline: "Sign-in or verification required",
    action: "Complete sign-in, account creation, or verification directly in your browser. ProRez never asks for passwords, cookies, or codes and will resume with the same approved documents.",
  },
  captcha: {
    headline: "CAPTCHA or security check required",
    action: "Solve the security check yourself in your browser. ProRez never bypasses CAPTCHAs or employer protections.",
  },
  consent: {
    headline: "Sensitive or consent questions require your decision",
    action: "Review and answer legal, attestation, or consent fields yourself on the employer's site. ProRez never fills sensitive or consent fields automatically.",
  },
  unresolved_answers: {
    headline: "Unresolved application questions need your answers",
    action: "Answer the required employer-specific questions in ProRez or on the employer's form before proceeding.",
  },
  unsupported_controls: {
    headline: "Unsupported form controls need manual completion",
    action: "Complete the custom or dynamic controls directly on the employer's page, then continue.",
  },
};

/** Stable, restart-safe dedupe key for a distinct blocker on a package revision. */
export function blockerDedupeKey(packageId: string, revision: number, blocker: ActionableBlocker): string {
  const sub = (blocker.subkind ?? blocker.kind).toLowerCase().replace(/[^a-z0-9_-]/g, "_").slice(0, 40);
  const sortedItems = [...new Set((blocker.items ?? []).map((x) => x.trim().toLowerCase()).filter(Boolean))].sort();
  const fp = sortedItems.length
    ? createHash("sha256").update(sortedItems.join("|")).digest("hex").slice(0, 12)
    : "base";
  return `package-blocker:${packageId}:r${revision}:${blocker.kind}:${sub}:${fp}`;
}

/** Formats a concise, actionable notification without credentials or tokens. */
export function formatBlockerMessage(
  job: { title: string; company: string },
  blocker: ActionableBlocker,
): string {
  const g = KIND_GUIDANCE[blocker.kind];
  const where = `${job.title || "application"} · ${job.company || "employer"}`;
  const detail = blocker.detail?.trim() ? ` (${blocker.detail.trim().slice(0, 140)})` : "";
  const countNote = blocker.items && blocker.items.length > 0 && blocker.kind !== "authentication" && blocker.kind !== "captcha"
    ? ` [${blocker.items.length} item${blocker.items.length === 1 ? "" : "s"}]`
    : "";
  return `Needs you on the employer's site: ${where}. ${g.headline}${countNote}${detail}. ${g.action}`;
}

export interface NotifyBlockerResult {
  notified: boolean;
  dedupeKey: string;
  panelRefreshed: boolean;
}

/**
 * Redraws the existing Telegram panel (silently, in place) and, if `quickApply.notifyBlockers` is enabled,
 * enqueues at most ONE persistent, deduplicated notifying message for this distinct blocker.
 */
export async function notifyActionableBlocker(
  db: PrismaClient,
  pkg: Pick<Package, "id" | "userId" | "jobId" | "revision" | "telegramChatId" | "progressMessageId">,
  blocker: ActionableBlocker,
  opts: { panelAlreadyDirty?: boolean; now?: Date } = {},
): Promise<NotifyBlockerResult> {
  const dedupeKey = blockerDedupeKey(pkg.id, pkg.revision, blocker);
  let panelRefreshed = false;

  if (!pkg.telegramChatId) {
    return { notified: false, dedupeKey, panelRefreshed };
  }

  if (telegramPanelV2() && pkg.progressMessageId && !opts.panelAlreadyDirty) {
    await db.applicationPackage.updateMany({ where: { id: pkg.id }, data: { progressHash: null } });
    notifyWorkerLane(db, "packages");
    panelRefreshed = true;
  }

  const master = await db.masterResume.findUnique({
    where: { userId: pkg.userId },
    select: { letterPreferences: true },
  });
  if (!quickApplyPrefs(master?.letterPreferences).notifyBlockers) {
    return { notified: false, dedupeKey, panelRefreshed };
  }

  const job = await db.jobPosting.findUnique({
    where: { id: pkg.jobId },
    select: { title: true, company: true },
  });
  const text = formatBlockerMessage(
    { title: job?.title ?? "application", company: job?.company ?? "" },
    blocker,
  );
  const notified = await enqueueNotification(db, {
    userId: pkg.userId,
    type: "package_ready",
    jobId: pkg.jobId,
    dedupeKey,
    scheduledAt: opts.now,
    extra: { packageId: pkg.id, blockerKind: blocker.kind, blockerSubkind: blocker.subkind ?? blocker.kind },
    text,
  });

  return { notified, dedupeKey, panelRefreshed };
}
