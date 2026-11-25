import { setTimeout as delay } from "node:timers/promises";
import type { PrismaClient } from "../generated/prisma/client";
import { refreshRecommendations } from "../recommend/service";
import { createTelegramApi, telegramConfig, TelegramError } from "./api";
import { pollTelegram } from "./commands";
import { enqueueJobNotifications } from "./alerts";
import { deliverNotifications } from "./outbox";

export function startCareerAutomation(db: PrismaClient, owner: string, log: (event: string, fields: Record<string, unknown>) => void) {
  const controller = new AbortController();
  const { signal } = controller;
  let config: ReturnType<typeof telegramConfig> = null;
  try { config = telegramConfig(); }
  catch { log("telegram_config_invalid", { message: "Check the Telegram token, bot username and polling mode." }); }
  const api = config ? createTelegramApi(config.token) : null;
  const sleep = (ms: number) => delay(ms, undefined, { signal }).catch(() => undefined);
  const automation = (async () => {
    let cursor: string | undefined;
    while (!signal.aborted) {
      try {
        const owners: { id: string; telegram: { active: boolean } | null }[] = await db.appUser.findMany({
          where: { role: "owner", ...(cursor ? { id: { gt: cursor } } : {}) },
          orderBy: { id: "asc" }, take: 30, select: { id: true, telegram: { select: { active: true } } },
        });
        for (const user of owners) {
          if (signal.aborted) break;
          await refreshRecommendations(db, user.id);
          if (api && user.telegram?.active) await enqueueJobNotifications(db, user.id);
        }
        cursor = owners.length === 30 ? owners.at(-1)?.id : undefined;
      } catch { log("career_automation_failed", { retryInSeconds: 30 }); }
      await sleep(30_000);
    }
  })();
  const polling = (async () => {
    if (!api) return;
    while (!signal.aborted) {
      try {
        if (!await pollTelegram(db, api, owner, signal)) await sleep(5000);
      } catch (error) {
        const retryMs = error instanceof TelegramError ? Math.max(error.retryAfterMs ?? 0, 5000) : 5000;
        if (!signal.aborted) log("telegram_poll_failed", { retryInSeconds: Math.ceil(retryMs / 1000) });
        await sleep(retryMs);
      }
    }
  })();
  const delivery = (async () => {
    if (!api) return;
    while (!signal.aborted) {
      try { await deliverNotifications(db, api, owner, new Date(), signal); }
      catch { if (!signal.aborted) log("telegram_delivery_failed", { retryInSeconds: 5 }); }
      await sleep(5000);
    }
  })();
  return {
    async stop() {
      controller.abort();
      await Promise.all([automation, polling, delivery]);
    },
  };
}
