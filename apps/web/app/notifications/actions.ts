"use server";

import { randomUUID } from "node:crypto";
import { refresh } from "next/cache";
import { requireMutationAccess } from "@/lib/auth/server-actor";
import { getPrisma } from "@/lib/db/client";
import { fail, type MutationResult } from "@/lib/mutations/result";
import { telegramLinkConfig } from "@/lib/telegram/api";
import { issueLink, unlinkTelegram } from "@/lib/telegram/commands";
import { saveNotificationPreferences } from "@/lib/telegram/alerts";
import { enqueueNotification } from "@/lib/telegram/outbox";

function configured() {
  try { return telegramLinkConfig(); } catch { return null; }
}

export async function connectTelegramAction(): Promise<MutationResult<{ url: string }>> {
  const access = await requireMutationAccess();
  if (!access.ok) return fail(access.code, access.message);
  const { userId } = access.actor;
  const config = configured();
  if (!userId || !config) return fail("validation", "Telegram needs a configured desktop bot.");
  return { ok: true, value: { url: await issueLink(getPrisma(), userId, config.username) } };
}

export async function notificationAction(form: FormData): Promise<MutationResult<unknown>> {
  const access = await requireMutationAccess();
  if (!access.ok) return fail(access.code, access.message);
  const { userId } = access.actor;
  if (!userId) return fail("forbidden", "Sign in to manage notifications.");
  const db = getPrisma();
  const intent = form.get("intent");
  if (intent === "preferences") {
    const booleanFields = ["enabled", "instantAlerts", "dailyDigest", "weeklyDigest", "bestAlerts", "transferableAlerts", "growthDigest", "stretchAlerts", "technicalInternships"];
    const result = await saveNotificationPreferences(db, userId, {
      ...Object.fromEntries(booleanFields.map((key) => [key, form.get(key) === "on"])),
      regions: form.getAll("regions"), roleCategories: form.getAll("roles"),
      digestHour: form.get("digestHour"), minRelevance: form.get("minRelevance"),
      timeZone: form.get("timeZone"), quietStart: form.get("quietStart"), quietEnd: form.get("quietEnd"),
    });
    if (result.ok) refresh();
    return result;
  }
  if (intent === "disconnect") {
    await db.$transaction((tx) => unlinkTelegram(tx, userId));
  } else if (intent === "test") {
    if (!configured()) return fail("validation", "Telegram needs a configured desktop bot.");
    const result = await db.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM app_users WHERE id = ${userId}::uuid FOR UPDATE`;
      if (!await tx.telegramConnection.findUnique({ where: { userId }, select: { userId: true } })) return "unlinked";
      const pending = await tx.notificationOutbox.findFirst({
        where: { userId, type: "test", createdAt: { gte: new Date(Date.now() - 60_000) } }, select: { id: true },
      });
      if (pending) return "throttled";
      await enqueueNotification(tx, { userId, type: "test", dedupeKey: `test:${userId}:${randomUUID()}`, text: "ProRez test notification. Your Telegram connection is working." });
      return "queued";
    });
    if (result === "unlinked") return fail("not_found", "Connect Telegram before sending a test.");
    if (result === "throttled") return fail("validation", "A test was queued recently. Try again in a minute.");
  } else return fail("validation", "Unknown notification action.");
  refresh();
  return { ok: true, value: { id: userId } };
}
