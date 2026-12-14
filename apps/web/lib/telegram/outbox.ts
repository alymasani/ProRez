import type { Prisma, PrismaClient } from "../generated/prisma/client";
import { TelegramError, type InlineKeyboard, type TelegramApi } from "./api";
import { afterQuietHours } from "./time";
import { jobKeyboard } from "./job-actions";
import { notifyWorkerLane } from "../worker/pg-wakeup";

export const projectNotificationTypes = [
  "project_proposed", "project_awaiting_approval", "project_implementation_started", "project_milestone_completed",
  "project_tests_passed", "project_tests_failed", "project_manual_review_required", "project_publication_approval_required", "project_published",
] as const;
export type NotificationType = typeof projectNotificationTypes[number] | "job_alert_best" | "job_alert_transferable" | "job_alert_stretch" | "job_alert_internship" | "digest_daily" | "digest_weekly" | "test" | "command_reply"
  /** M19 Quick Apply: owner-requested package messages (progress, ready summary, PDF). */
  | "package_progress" | "package_ready" | "package_document";
type Db = PrismaClient | Prisma.TransactionClient;
const attemptsLimit = 6;

export async function enqueueNotification(db: Db, input: {
  userId: string; type: NotificationType; dedupeKey: string; text: string; jobId?: string; jobIds?: string[]; scheduledAt?: Date;
  /** Inline keyboard sent with the message (callback data must already be opaque/signed; never personal data). */
  keyboard?: InlineKeyboard; extra?: Record<string, unknown>;
  /** Deliver without a phone notification (routine progress, documents). */
  silent?: boolean;
}): Promise<boolean> {
  const { text, jobIds, keyboard, extra, silent, ...rest } = input;
  const inserted = (await db.notificationOutbox.createMany({ data: { ...rest, payload: { ...(extra ?? {}), text: text.slice(0, 3900), jobIds: jobIds ?? [], ...(keyboard ? { keyboard } : {}), ...(silent ? { silent: true } : {}) } as object }, skipDuplicates: true })).count === 1;
  if (inserted) notifyWorkerLane(db, "delivery");
  return inserted;
}

/** Owner-requested messages: delivered even while alerts are paused (like command replies). */
export const isExplicitType = (type: string) => type === "command_reply" || type === "test" || type.startsWith("package_");

export interface DeliveryHooks {
  /** Renders a package PDF right before sending (re-checks ownership); `ok: false` cancels the row. */
  renderDocument?: (row: { userId: string; payload: unknown }) => Promise<{ ok: true; filename: string; bytes: Uint8Array } | { ok: false; reason: string }>;
  /** Called after a successful send (e.g. to remember a progress message id for later edits). */
  onSent?: (row: { id: string; type: string; userId: string; payload: unknown }, messageId: bigint) => Promise<void>;
}

function storedKeyboard(payload: unknown): InlineKeyboard | undefined {
  const k = (payload as { keyboard?: unknown } | null)?.keyboard as InlineKeyboard | undefined;
  if (!k || !Array.isArray(k.inline_keyboard) || k.inline_keyboard.length > 8) return undefined;
  const ok = k.inline_keyboard.every((row) => Array.isArray(row) && row.length <= 4 && row.every((b) => typeof b?.text === "string" && (("callback_data" in b && typeof b.callback_data === "string" && b.callback_data.length <= 64) || ("url" in b && typeof b.url === "string" && b.url.startsWith("https://")))));
  return ok ? k : undefined;
}

export async function claimNotifications(db: PrismaClient, owner: string, now: Date, limit = 8, opts: { sweepStale?: boolean } = {}) {
  const expires = new Date(now.getTime() + 180_000);
  const capped = Math.min(8, Math.max(1, limit));
  // Fast path (M20.1F): on non-sweep idle ticks, execute the single atomic claim UPDATE without
  // opening a BEGIN/COMMIT transaction or issuing a 0-row dead-letter UPDATE.
  if (opts.sweepStale === false) {
    return db.$queryRaw<{ id: string }[]>`
      UPDATE notification_outbox SET status = 'sending', attempts = attempts + 1, lease_owner = ${owner}, lease_expires_at = ${expires}
      WHERE id IN (SELECT id FROM notification_outbox WHERE
        (((status IN ('pending', 'failed')) AND scheduled_at <= ${now}) OR (status = 'sending' AND lease_expires_at <= ${now}))
        AND attempts < ${attemptsLimit}
        ORDER BY scheduled_at, id FOR UPDATE SKIP LOCKED LIMIT ${capped})
      RETURNING id
    `;
  }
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
        ORDER BY scheduled_at, id FOR UPDATE SKIP LOCKED LIMIT ${capped})
      RETURNING id
    `;
  });
}

export async function deliverNotifications(db: PrismaClient, api: TelegramApi, owner: string, now = new Date(), signal?: AbortSignal, hooks: DeliveryHooks = {}, opts: { sweepStale?: boolean } = {}) {
  const claims = await claimNotifications(db, owner, now, 8, opts);
  for (const { id } of claims) {
    if (signal?.aborted) break;
    const row = await db.notificationOutbox.findFirst({
      where: { id, status: "sending", leaseOwner: owner }, include: { user: { include: { telegram: true, notificationPrefs: true } } },
    });
    if (!row) continue;
    const { telegram, notificationPrefs: prefs } = row.user;
    const explicit = isExplicitType(row.type);
    const condition = { id, status: "sending", leaseOwner: owner };
    const clearLease = { leaseOwner: null, leaseExpiresAt: null };
    const payload = row.payload as { text?: unknown; silent?: unknown };
    const silent = payload.silent === true;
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
    if (row.type === "package_document") {
      // Private chat only (the connection is a private chat by construction); ownership is re-checked by the renderer.
      const doc = hooks.renderDocument ? await hooks.renderDocument(row).catch(() => ({ ok: false as const, reason: "render failed", retry: true })) : { ok: false as const, reason: "document delivery is not available in this worker" };
      if (!doc.ok && !("retry" in doc)) {
        await db.notificationOutbox.updateMany({ where: condition, data: { ...clearLease, status: "cancelled", lastError: doc.reason.slice(0, 200) } });
        continue;
      }
      if (doc.ok) {
        try { messageId = await api.sendDocument(telegram.chatId, { filename: doc.filename, bytes: doc.bytes, mime: "application/pdf" }, payload.text, signal, { silent }); }
        catch (e) { error = e instanceof TelegramError ? e : new TelegramError(502); }
      } else error = new TelegramError(503);
    } else {
      try { messageId = await api.send(telegram.chatId, payload.text, signal, job ? jobKeyboard(row.id, job) : storedKeyboard(row.payload), { silent }); }
      catch (e) { error = e instanceof TelegramError ? e : new TelegramError(502); }
    }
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
    if (!error && messageId !== null && hooks.onSent) await hooks.onSent(row, messageId).catch(() => undefined);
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
