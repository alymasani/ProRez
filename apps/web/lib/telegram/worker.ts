import { setTimeout as delay } from "node:timers/promises";
import type { PrismaClient } from "../generated/prisma/client";
import { refreshRecommendations } from "../recommend/service";
import { createTelegramApi, telegramConfig, TelegramError } from "./api";
import { pollTelegram } from "./commands";
import { enqueueJobNotifications } from "./alerts";
import { deliverNotifications, type DeliveryHooks } from "./outbox";
import { quickApplyEnabled } from "../quick-apply/config";
import { parseDocumentRef, renderPackageDocument } from "../quick-apply/documents";
import { rememberProgressMessage, runPackageCoordinator } from "../quick-apply/telegram";
import { createIdleBackoff, createIntervalGate, createLaneWakeup, type LaneWakeup, type WorkerLane } from "../worker/backoff";

/** M19: package PDFs are rendered right before sending; progress messages are remembered for in-place edits. */
export const quickApplyDeliveryHooks = (db: PrismaClient): DeliveryHooks => ({
  renderDocument: async (row) => {
    const ref = parseDocumentRef(row.payload);
    return ref ? renderPackageDocument(db, row.userId, ref) : { ok: false, reason: "malformed document request" };
  },
  onSent: (row, messageId) => rememberProgressMessage(db, row, messageId),
});

export function startCareerAutomation(
  db: PrismaClient,
  owner: string,
  log: (event: string, fields: Record<string, unknown>) => void,
  opts: { wakeup?: LaneWakeup<WorkerLane>; isEventDriven?: () => boolean } = {},
) {
  const controller = new AbortController();
  const { signal } = controller;
  const wakeup = opts.wakeup ?? createLaneWakeup<WorkerLane>();
  let config: ReturnType<typeof telegramConfig> = null;
  try { config = telegramConfig(); }
  catch { log("telegram_config_invalid", { message: "Check the Telegram token, bot username and polling mode." }); }
  const api = config ? createTelegramApi(config.token) : null;
  const sleep = (ms: number) => delay(ms, undefined, { signal }).catch(() => undefined);

  const automationBackoff = createIdleBackoff({ baseMs: 30_000, maxMs: 120_000 });
  const automation = (async () => {
    let cursor: string | undefined;
    while (!signal.aborted) {
      let worked = false;
      try {
        const owners: { id: string; telegram: { active: boolean } | null }[] = await db.appUser.findMany({
          where: { role: "owner", ...(cursor ? { id: { gt: cursor } } : {}) },
          orderBy: { id: "asc" }, take: 30, select: { id: true, telegram: { select: { active: true } } },
        });
        for (const user of owners) {
          if (signal.aborted) break;
          const scored = await refreshRecommendations(db, user.id);
          if (scored > 0) worked = true;
          if (api && user.telegram?.active) {
            const added = await enqueueJobNotifications(db, user.id);
            if (added > 0) {
              worked = true;
              wakeup.notify("delivery");
            }
          }
        }
        cursor = owners.length === 30 ? owners.at(-1)?.id : undefined;
      } catch { log("career_automation_failed", { retryInSeconds: 30 }); }
      const woken = await wakeup.wait("automation", automationBackoff.next(worked), signal);
      if (woken) automationBackoff.reset();
    }
  })();

  const polling = (async () => {
    if (!api) return;
    while (!signal.aborted) {
      try {
        if (!await pollTelegram(db, api, owner, signal, { onUpdates: () => wakeup.notify("packages", "delivery", "studio") })) await sleep(5000);
      } catch (error) {
        const retryMs = error instanceof TelegramError ? Math.max(error.retryAfterMs ?? 0, 5000) : 5000;
        if (!signal.aborted) log("telegram_poll_failed", { retryInSeconds: Math.ceil(retryMs / 1000) });
        await sleep(retryMs);
      }
    }
  })();

  const eventDrivenMaxMs = Math.max(30_000, Number(process.env.PROREZ_EVENT_DRIVEN_IDLE_MAX_SECONDS ?? 60) * 1000);
  const hooks = quickApplyDeliveryHooks(db);
  // M19 package coordinator: deterministic (no model calls); runs with or without Telegram (web packages too).
  const packageBackoff = createIdleBackoff({ baseMs: 5_000, maxMs: eventDrivenMaxMs });
  const packages = (async () => {
    if (!quickApplyEnabled()) return;
    log("quick_apply_coordinator_started", { intervalSeconds: 5, idleMaxSeconds: 30, eventDrivenIdleMaxSeconds: eventDrivenMaxMs / 1000 });
    while (!signal.aborted) {
      let worked = false;
      try {
        const count = await runPackageCoordinator(db, owner, api, new Date(), signal);
        if (count > 0) {
          worked = true;
          wakeup.notify("studio", "delivery");
        }
      }
      catch { if (!signal.aborted) log("quick_apply_coordinator_failed", { retryInSeconds: 5 }); }
      const cap = opts.isEventDriven?.() ? eventDrivenMaxMs : 30_000;
      const woken = await wakeup.wait("packages", Math.min(cap, packageBackoff.next(worked)), signal);
      if (woken) packageBackoff.reset();
    }
  })();

  const deliveryBackoff = createIdleBackoff({ baseMs: 5_000, maxMs: eventDrivenMaxMs });
  const outboxStaleGate = createIntervalGate(60_000);
  const delivery = (async () => {
    if (!api) return;
    while (!signal.aborted) {
      let worked = false;
      try {
        const sent = await deliverNotifications(db, api, owner, new Date(), signal, hooks, { sweepStale: outboxStaleGate.due() });
        if (sent > 0) worked = true;
      }
      catch { if (!signal.aborted) log("telegram_delivery_failed", { retryInSeconds: 5 }); }
      const cap = opts.isEventDriven?.() ? eventDrivenMaxMs : 30_000;
      const woken = await wakeup.wait("delivery", Math.min(cap, deliveryBackoff.next(worked)), signal);
      if (woken) deliveryBackoff.reset();
    }
  })();

  return {
    async stop() {
      controller.abort();
      await Promise.all([automation, polling, delivery, packages]);
    },
  };
}
