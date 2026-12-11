import type { Prisma, PrismaClient } from "../generated/prisma/client";
import { TelegramError, type TelegramApi } from "./api";
import { afterQuietHours } from "./time";
import { jobKeyboard } from "./job-actions";

export const projectNotificationTypes = [
  "project_proposed", "project_awaiting_approval", "project_implementation_started", "project_milestone_completed",
  "project_tests_passed", "project_tests_failed", "project_manual_review_required", "project_publication_approval_required", "project_published",
] as const;
export type NotificationType = typeof projectNotificationTypes[number] | "job_alert_best" | "job_alert_transferable" | "job_alert_stretch" | "job_alert_internship" | "digest_daily" | "digest_weekly" | "test" | "command_reply";
type Db = PrismaClient | Prisma.TransactionClient;
const attemptsLimit = 6;

export async function enqueueNotification(db: Db, input: {
  userId: string; type: NotificationType; dedupeKey: string; text: string; jobId?: string; jobIds?: string[]; scheduledAt?: Date;
}): Promise<boolean> {
  const { text, jobIds, ...rest } = input;
  return (await db.notificationOutbox.createMany({ data: { ...rest, payload: { text: text.slice(0, 3900), jobIds: jobIds ?? [] } }, skipDuplicates: true })).count === 1;
}

export async function claimNotifications(db: PrismaClient, owner: string, now: Date, limit = 8) {
  const expires = new Date(now.getTime() + 180_000);
  return db.$transaction(async (tx) => {
    await tx.notificationOutbox.updateMany({
      where: { attempts: { gte: attemptsLimit }, status: "sending", leaseExpiresAt: { lte: now } },
      data: { status: "dead", leaseOwner: null, leaseExpiresAt: null, lastError: "Delivery lease expired after the final attempt." },
    });
    return tx.$queryRaw<{ id: string }[]>`
      UPDATE notification_outbox SET status = 'sending', attempts = attempts + 1, lease_owner = ${owner}, lease_expires_at = ${expires}
      WHERE id IN (SELECT id FROM notification_outbox WHERE
        (((status IN ('pending', 'failed')) AND scheduled_at <= ${now}) OR (status = 'sending' AND lease_expires_at <= ${now}))
        AND attempts < ${attemptsLimit}
        ORDER BY scheduled_at, id FOR UPDATE SKIP LOCKED LIMIT ${Math.min(8, Math.max(1, limit))})
      RETURNING id
    `;
  });
}

export async function deliverNotifications(db: PrismaClient, api: TelegramApi, owner: string, now = new Date(), signal?: AbortSignal) {
  const claims = await claimNotifications(db, owner, now);
  for (const { id } of claims) {
    if (signal?.aborted) break;
    const row = await db.notificationOutbox.findFirst({
      where: { id, status: "sending", leaseOwner: owner }, include: { user: { include: { telegram: true, notificationPrefs: true } } },
    });
    if (!row) continue;
    const { telegram, notificationPrefs: prefs } = row.user;
    const explicit = row.type === "command_reply" || row.type === "test";
    const condition = { id, status: "sending", leaseOwner: owner };
    const clearLease = { leaseOwner: null, leaseExpiresAt: null };
    const payload = row.payload as { text?: unknown };
    if (row.user.role !== "owner" || !telegram || (!explicit && (!telegram.active || prefs?.enabled === false)) || typeof payload.text !== "string") {
      await db.notificationOutbox.updateMany({ where: condition, data: { ...clearLease, status: "cancelled" } });
      continue;
    }
    if (!explicit && prefs) {
      const due = afterQuietHours(now, prefs);
      if (due > now) {
        await db.notificationOutbox.updateMany({
          where: condition, data: { ...clearLease, status: "pending", scheduledAt: due, attempts: { decrement: 1 } },
        });
        continue;
      }
    }
    let messageId: bigint | null = null;
    let error: TelegramError | null = null;
    // Single-job alerts (and test alerts about a job) carry action buttons.
    const job = row.jobId && (row.type.startsWith("job_alert_") || row.type === "test")
      ? await db.jobPosting.findUnique({ where: { id: row.jobId }, select: { id: true, postingUrl: true } }) : null;
    try { messageId = await api.send(telegram.chatId, payload.text, signal, job ? jobKeyboard(row.id, job) : undefined); }
    catch (e) { error = e instanceof TelegramError ? e : new TelegramError(502); }
    const retryAfterMs = error?.retryAfterMs;
    const permanent = error !== null && [400, 401, 403, 404].includes(error.status);
    const retryDelay = Math.max(retryAfterMs ?? 0, Math.min(3600_000, 30_000 * 2 ** (row.attempts - 1)));
    await db.$transaction(async (tx) => {
      const updated = await tx.notificationOutbox.updateMany({
        where: condition,
        data: error ? {
          ...clearLease, status: permanent || row.attempts >= attemptsLimit ? "dead" : "failed",
          scheduledAt: new Date(now.getTime() + retryDelay), lastError: error.message,
        } : { ...clearLease, status: "sent", sentAt: now, telegramMessageId: messageId, lastError: null },
      });
      if (!updated.count) return;
      await tx.notificationDeliveryAttempt.create({ data: {
        outboxId: id, attemptedAt: now, ok: !error, httpStatus: error?.status ?? 200,
        error: error?.message, retryAfterMs,
      } });
    });
    if (error?.status === 429) {
      const resumeAt = new Date(now.getTime() + retryDelay);
      await db.notificationOutbox.updateMany({
        where: { OR: [{ status: "sending", leaseOwner: owner }, { status: { in: ["pending", "failed"] }, scheduledAt: { lt: resumeAt } }] },
        data: { scheduledAt: resumeAt },
      });
      await db.notificationOutbox.updateMany({
        where: { status: "sending", leaseOwner: owner },
        data: { ...clearLease, status: "pending", attempts: { decrement: 1 } },
      });
      break;
    }
  }
  return claims.length;
}
