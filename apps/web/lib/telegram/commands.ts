import { createHash, randomBytes } from "node:crypto";
import type { Prisma, PrismaClient } from "../generated/prisma/client";
import { ANALYSIS_VERSION } from "../recommend/engine";
import type { TelegramApi, TelegramUpdate } from "./api";
import { enqueueNotification } from "./outbox";
import { resolveJobCallback, runJobAction, type CallbackResolution } from "./job-actions";
import { isQuickApplyData } from "../quick-apply/callbacks";
import { answerQuickApplyCallback, resolveQuickApplyCallback } from "../quick-apply/telegram";

const hash = (value: string) => createHash("sha256").update(value).digest("hex");
type Db = Prisma.TransactionClient;

export async function issueLink(db: PrismaClient, userId: string, username: string, now = new Date()) {
  const token = randomBytes(32).toString("base64url");
  await db.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM app_users WHERE id = ${userId}::uuid FOR UPDATE`;
    await tx.telegramLinkToken.deleteMany({ where: { userId, OR: [{ usedAt: null }, { expiresAt: { lt: now } }] } });
    await tx.telegramLinkToken.create({ data: { userId, tokenHash: hash(token), expiresAt: new Date(now.getTime() + 900_000) } });
  });
  return `https://t.me/${username}?start=${token}`;
}

export async function unlinkTelegram(db: Db, userId: string) {
  await db.telegramConnection.deleteMany({ where: { userId } });
  await db.telegramLinkToken.deleteMany({ where: { userId } });
  await db.notificationOutbox.updateMany({
    where: { userId, status: { in: ["pending", "failed", "sending"] } },
    data: { status: "cancelled", leaseOwner: null, leaseExpiresAt: null },
  });
}

async function consumeLink(tx: Db, token: string, chatId: bigint, telegramUserId: bigint, username: string | undefined, now: Date) {
  if (!/^[A-Za-z0-9_-]{43}$/.test(token)) return null;
  const tokenHash = hash(token);
  const tokenRow = await tx.telegramLinkToken.findUnique({ where: { tokenHash }, include: { user: { select: { role: true } } } });
  if (!tokenRow || tokenRow.user.role !== "owner") return null;
  await tx.$queryRaw`SELECT id FROM app_users WHERE id = ${tokenRow.userId}::uuid FOR UPDATE`;
  const current = await tx.telegramConnection.findUnique({ where: { chatId }, select: { userId: true } });
  if (current && current.userId !== tokenRow.userId) return null;
  const consumed = await tx.telegramLinkToken.updateMany({
    where: { tokenHash, usedAt: null, expiresAt: { gt: now } }, data: { usedAt: now },
  });
  if (!consumed.count) return null;
  const data = { chatId, telegramUserId, username: username?.slice(0, 32), active: true, linkedAt: now };
  await tx.telegramConnection.upsert({
    where: { userId: tokenRow.userId }, create: { userId: tokenRow.userId, ...data }, update: data,
  });
  await tx.notificationOutbox.updateMany({
    where: { userId: tokenRow.userId, status: { in: ["pending", "failed", "sending"] } },
    data: { status: "cancelled", leaseOwner: null, leaseExpiresAt: null },
  });
  return tokenRow.userId;
}

export function appLink(pathname: string, base = process.env.PROREZ_PUBLIC_URL): string {
  if (!base) return "";
  try {
    const origin = new URL(base);
    if (origin.protocol !== "https:" || origin.username || origin.password) return "";
    return new URL(pathname, origin.origin).href;
  } catch { return ""; }
}

const help = "ProRez commands\n/jobs · /calgary · /saved · /matches · /transferable · /digest · /projects\n/status · /settings · /stop · /resume · /unlink";
function formatJobs(jobs: readonly { id: string; title: string; company: string; postingUrl: string | null }[]) {
  const lines = jobs.map((job) => {
    let url = appLink(`/jobs/${encodeURIComponent(job.id)}`);
    if (!url && job.postingUrl) {
      try {
        const external = new URL(job.postingUrl);
        if (external.protocol === "https:" && !external.username && !external.password) url = external.href;
      } catch { /* malformed original link */ }
    }
    return `${job.title} · ${job.company}${url ? `\n${url}` : ""}`;
  });
  return lines.length ? lines.join("\n\n") : "No current jobs match this view.";
}

async function replyFor(tx: Db, userId: string, cmd: string, active: boolean) {
  if (cmd === "/help" || cmd === "/start") return help;
  if (cmd === "/status" || cmd === "/settings") {
    const preferences = await tx.notificationPreferences.findUnique({ where: { userId } });
    const link = appLink("/notifications");
    return `Telegram connected. Alerts are ${active && preferences?.enabled !== false ? "enabled" : "paused"}.${link ? `\nSettings: ${link}` : ""}`;
  }
  if (cmd === "/stop" || cmd === "/resume") {
    await tx.telegramConnection.updateMany({ where: { userId }, data: { active: cmd === "/resume" } });
    if (cmd === "/stop") {
      await tx.notificationOutbox.updateMany({
        where: { userId, status: { in: ["pending", "failed", "sending"] }, type: { not: "command_reply" } },
        data: { status: "cancelled", leaseOwner: null, leaseExpiresAt: null },
      });
    }
    if (cmd === "/resume") {
      await tx.notificationPreferences.upsert({ where: { userId }, create: { userId, enabled: true }, update: { enabled: true } });
    }
    return cmd === "/resume" ? "ProRez alerts resumed." : "ProRez alerts paused. Use /resume to resume.";
  }
  if (["/matches", "/transferable", "/digest"].includes(cmd)) {
    const owner = await tx.appUser.findUnique({ where: { id: userId }, select: { skillsVersion: true } });
    const feedback = await tx.recommendationFeedback.findMany({ where: { userId, feedback: { in: ["dismissed", "irrelevant"] } }, select: { jobId: true } });
    const rows = await tx.jobRecommendation.findMany({
      where: { userId, profileVersion: owner?.skillsVersion, analysisVersion: ANALYSIS_VERSION, jobId: { notIn: feedback.map((row) => row.jobId) },
        category: cmd === "/matches" ? "best" : cmd === "/transferable" ? "transferable" : { in: ["best", "transferable", "growth"] },
        job: { isDemo: false, discoveryStatus: { notIn: ["dismissed", "expired"] } },
      },
      include: { job: true }, orderBy: [{ geoTier: "asc" }, { score: "desc" }], take: 5,
    });
    return formatJobs(rows.map((row) => row.job));
  }
  if (cmd === "/projects") {
    // Read-only status. Approvals, builds and publication need a signed-in ProRez session.
    const builds = await tx.projectBuild.findMany({ where: { userId }, orderBy: { updatedAt: "desc" }, take: 5,
      include: { publication: { select: { status: true, repoUrl: true } } } });
    if (!builds.length) return "No Project Builder projects yet.";
    return builds.map((b) => {
      const link = appLink(`/projects/builder/${b.id}`);
      return `${b.title}\nStatus: ${b.status.replaceAll("_", " ")}${b.publication?.repoUrl ? `\nGitHub: ${b.publication.repoUrl}` : ""}${link ? `\n${link}` : ""}`;
    }).join("\n\n");
  }
  if (["/jobs", "/calgary", "/saved"].includes(cmd)) {
    const jobs = await tx.jobPosting.findMany({
      where: { isDemo: false,
        discoveryStatus: cmd === "/saved" ? "saved" : { notIn: ["dismissed", "expired"] },
        ...(cmd === "/calgary" ? { locations: { some: { province: "AB", city: { equals: "Calgary", mode: "insensitive" } } } } : {}),
      },
      select: { id: true, title: true, company: true, postingUrl: true },
      orderBy: { firstDiscoveredAt: "desc" }, take: 5,
    });
    return formatJobs(jobs);
  }
  return help;
}

/** Offset, command changes and the reply are committed together. */
export async function handleTelegramUpdate(db: PrismaClient, update: TelegramUpdate, now = new Date(), leaseOwner?: string) {
  const updateId = BigInt(update.update_id);
  return db.$transaction(async (tx) => {
    await tx.telegramState.upsert({ where: { id: "default" }, create: { id: "default" }, update: {} });
    const [state] = await tx.$queryRaw<{ lease_owner: string | null; lease_expires_at: Date | null }[]>`SELECT lease_owner, lease_expires_at FROM telegram_state WHERE id = 'default' FOR UPDATE`;
    if (leaseOwner && (state.lease_owner !== leaseOwner || !state.lease_expires_at || state.lease_expires_at <= now)) return null;
    const inserted = await tx.telegramProcessedUpdate.createMany({ data: { updateId }, skipDuplicates: true });
    if (!inserted.count) return null;
    await tx.telegramState.updateMany({ where: { id: "default", updateOffset: { lte: updateId } }, data: { updateOffset: updateId + BigInt(1) } });
    // Button press on a job alert: authorized here, executed by the poller after commit.
    if (update.callback_query) {
      if (isQuickApplyData(update.callback_query.data)) return { quickApply: await resolveQuickApplyCallback(tx, update.callback_query) };
      return { callback: await resolveJobCallback(tx, update.callback_query) };
    }
    const m = update.message;
    if (!m?.from || m.from.is_bot || m.chat.type !== "private" || m.chat.id !== m.from.id || !m.text?.startsWith("/")) return null;
    const [first, token] = m.text.trim().split(/\s+/, 3);
    const cmd = first.toLowerCase().split("@")[0];
    const chatId = BigInt(m.chat.id);
    const sender = BigInt(m.from.id);
    let userId: string;
    let response: string;
    if (cmd === "/start" && token) {
      const linked = await consumeLink(tx, token, chatId, sender, m.from.username, now);
      if (!linked) return { chatId, text: "That link could not be used. Create a new link in ProRez." };
      userId = linked;
      response = `ProRez is connected to this chat.\n\n${help}`;
    } else {
      const linked = await tx.telegramConnection.findUnique({ where: { chatId }, include: { user: { select: { role: true } } } });
      if (!linked || linked.telegramUserId !== sender || linked.user.role !== "owner") {
        return cmd === "/start" ? { chatId, text: "Open ProRez notification settings to connect this chat." } : null;
      }
      userId = linked.userId;
      if (cmd === "/unlink") {
        await unlinkTelegram(tx, userId);
        return { chatId, text: "This chat was disconnected from ProRez." };
      }
      response = await replyFor(tx, userId, cmd, linked.active);
    }
    await enqueueNotification(tx, { userId, type: "command_reply", dedupeKey: `telegram-update:${updateId}`, text: response, scheduledAt: now });
    return null;
  });
}

export async function pollTelegram(db: PrismaClient, api: TelegramApi, owner: string, signal?: AbortSignal, opts: { onUpdates?: (count: number) => void } = {}) {
  const now = new Date();
  const until = new Date(now.getTime() + 120_000);
  const claim = await db.telegramState.updateMany({
    where: { id: "default", OR: [{ leaseExpiresAt: null }, { leaseExpiresAt: { lte: now } }] },
    data: { leaseOwner: owner, leaseExpiresAt: until },
  });
  if (!claim.count) return false;
  try {
    const state = await db.telegramState.findUniqueOrThrow({ where: { id: "default" } });
    const updates = await api.updates(Number(state.updateOffset), signal);
    for (const update of updates.sort((a, b) => a.update_id - b.update_id)) {
      await db.telegramState.updateMany({ where: { id: "default", leaseOwner: owner },
        data: { leaseExpiresAt: new Date(Date.now() + 120_000) } });
      const direct = await handleTelegramUpdate(db, update, new Date(), owner);
      if (direct && "quickApply" in direct && direct.quickApply) await answerQuickApplyCallback(db, api, direct.quickApply, update.update_id, signal);
      else if (direct && "callback" in direct && direct.callback) await answerJobCallback(db, api, direct.callback, update.update_id, signal);
      else if (direct && "chatId" in direct && direct.chatId !== undefined && direct.text) await api.send(direct.chatId, direct.text, signal).catch(() => undefined);
    }
    if (updates.length > 0) opts.onUpdates?.(updates.length);
    return true;
  } finally {
    await db.telegramState.updateMany({ where: { id: "default", leaseOwner: owner }, data: { leaseOwner: null, leaseExpiresAt: null } });
  }
}

/** Executes an authorized job action, acknowledges the tap, and queues any longer reply. */
export async function answerJobCallback(db: PrismaClient, api: TelegramApi, resolution: CallbackResolution, updateId: number, signal?: AbortSignal) {
  let answer = resolution.ok ? "Something went wrong. Please try again." : resolution.answer;
  if (resolution.ok) {
    try {
      const result = await runJobAction(db, resolution);
      answer = result.answer;
      if (result.reply) {
        await enqueueNotification(db, { userId: resolution.userId, type: "command_reply", dedupeKey: `telegram-update:${updateId}`, text: result.reply });
      }
    } catch { /* answered with the generic message; the user can tap again (actions are idempotent) */ }
  }
  await api.answerCallback(resolution.callbackId, answer, signal).catch(() => undefined);
  return answer;
}

export { formatJobs };
