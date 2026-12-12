/**
 * Actionable Telegram job alerts against real PostgreSQL: inline keyboards on
 * delivery, and Save / Dismiss / Why-this-matches callbacks with authorization,
 * idempotency and safe failure. Telegram itself is mocked; nothing is sent.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createSourceAndJob, createTestPrisma, truncateAll } from "./helpers";
import type { TelegramApi, TelegramUpdate } from "@/lib/telegram/api";
import { answerJobCallback, handleTelegramUpdate } from "@/lib/telegram/commands";
import { jobKeyboard, parseJobCallback } from "@/lib/telegram/job-actions";
import { deliverNotifications, enqueueNotification } from "@/lib/telegram/outbox";

const db = createTestPrisma();
afterAll(() => db.$disconnect());
beforeEach(() => truncateAll(db));
const now = new Date("2030-04-01T15:00:00Z");

function mockApi() {
  return { updates: vi.fn(), getMe: vi.fn(), send: vi.fn().mockResolvedValue(BigInt(4242)), answerCallback: vi.fn().mockResolvedValue(undefined), edit: vi.fn().mockResolvedValue(undefined), sendDocument: vi.fn().mockResolvedValue(BigInt(4343)) } satisfies TelegramApi;
}

async function setup() {
  const user = await db.appUser.create({ data: { authSubject: randomUUID(), role: "owner" } });
  await db.telegramConnection.create({ data: { userId: user.id, chatId: BigInt(50), telegramUserId: BigInt(50), linkedAt: now } });
  const job = await createSourceAndJob(db, "job-a");
  await db.jobPosting.update({ where: { id: job.id }, data: { postingUrl: "https://jobs.lever.co/acme/123" } });
  await db.jobRecommendation.create({ data: {
    userId: user.id, jobId: job.id, profileVersion: 1, jobHash: "h", analysisVersion: 1, category: "transferable", score: 71.4, geoTier: 1,
    explanation: "test", components: {}, gates: ["Employment eligibility needs review: must be eligible to work in Canada"],
    requirements: { skills: [
      { skillId: "typescript", name: "TypeScript", status: "direct", priority: "required" },
      { skillId: "react", name: "React", status: "strong_transfer", fromSkill: "Vue", priority: "required" },
      { skillId: "go", name: "Go", status: "missing", priority: "required" },
    ] },
  } });
  await enqueueNotification(db, { userId: user.id, type: "test", dedupeKey: `test:${randomUUID()}`, jobId: job.id, text: "TEST alert", scheduledAt: now });
  const alert = await db.notificationOutbox.findFirstOrThrow();
  return { user, job, alert };
}

let updateId = 1000;
const press = (data: string, from = 50, chat = from, chatType = "private"): TelegramUpdate => ({
  update_id: ++updateId,
  callback_query: { id: `cb${updateId}`, from: { id: from }, message: { message_id: 1, chat: { id: chat, type: chatType } }, data },
});

async function tap(api: ReturnType<typeof mockApi>, update: TelegramUpdate) {
  const result = await handleTelegramUpdate(db, update, now);
  if (!result || !("callback" in result) || !result.callback) return null;
  return answerJobCallback(db, api, result.callback, update.update_id);
}

describe("Telegram job alert actions", () => {
  it("parses only well-formed compact callbacks", () => {
    const id = randomUUID();
    expect(parseJobCallback(`s:${id}`)).toEqual({ action: "save", outboxId: id });
    expect(`w:${id}`.length).toBeLessThanOrEqual(64);
    for (const bad of [undefined, "", `x:${id}`, `s:${id}x`, "s:job-a", `s:${id};DROP`]) expect(parseJobCallback(bad)).toBeNull();
  });

  it("builds View/Apply links without duplicating identical destinations", () => {
    const id = randomUUID();
    const withApp = jobKeyboard(id, { id: "job a", postingUrl: "https://jobs.lever.co/acme/1" }, "https://prorez.example");
    expect(withApp.inline_keyboard[0]).toEqual([{ text: "View job", url: "https://prorez.example/jobs/job%20a" }, { text: "Apply", url: "https://jobs.lever.co/acme/1" }]);
    const noApp = jobKeyboard(id, { id: "j", postingUrl: "https://jobs.lever.co/acme/1" }, "");
    expect(noApp.inline_keyboard[0]).toEqual([{ text: "View job", url: "https://jobs.lever.co/acme/1" }]);
    expect(noApp.inline_keyboard[1].map((b) => b.text)).toEqual(["Save", "Dismiss", "Why this matches"]);
    expect(jobKeyboard(id, { id: "j", postingUrl: "javascript:alert(1)" }, "").inline_keyboard).toHaveLength(1);
  });

  it("delivers a job alert with buttons and records the delivery", async () => {
    const { alert } = await setup();
    const api = mockApi();
    await deliverNotifications(db, api, "w", now);
    expect(api.send).toHaveBeenCalledTimes(1);
    const markup = api.send.mock.calls[0][3];
    expect(markup.inline_keyboard.flat().map((b: { text: string }) => b.text)).toEqual(["View job", "Save", "Dismiss", "Why this matches"]);
    expect(markup.inline_keyboard[1][0].callback_data).toBe(`s:${alert.id}`);
    expect(await db.notificationOutbox.findUniqueOrThrow({ where: { id: alert.id } })).toMatchObject({ status: "sent", telegramMessageId: BigInt(4242) });
    expect(await db.notificationDeliveryAttempt.count({ where: { outboxId: alert.id, ok: true } })).toBe(1);
  });

  it("Save is persistent and idempotent", async () => {
    const { alert, job } = await setup();
    const api = mockApi();
    expect(await tap(api, press(`s:${alert.id}`))).toBe("Saved to your ProRez jobs.");
    expect(await tap(api, press(`s:${alert.id}`))).toBe("Already in your saved jobs.");
    expect((await db.jobPosting.findUniqueOrThrow({ where: { id: job.id } })).discoveryStatus).toBe("saved");
    expect(await db.jobEvent.count({ where: { jobId: job.id, type: "discovery_status_changed" } })).toBe(1);
    expect(api.answerCallback).toHaveBeenCalledTimes(2);
  });

  it("a redelivered update is processed once", async () => {
    const { alert, job } = await setup();
    const api = mockApi();
    const u = press(`s:${alert.id}`);
    await tap(api, u);
    expect(await handleTelegramUpdate(db, u, now)).toBeNull();
    expect(await db.jobEvent.count({ where: { jobId: job.id } })).toBe(1);
  });

  it("Dismiss persists per account and hides nothing globally", async () => {
    const { alert, job, user } = await setup();
    const api = mockApi();
    expect(await tap(api, press(`d:${alert.id}`))).toMatch(/Dismissed/);
    expect(await tap(api, press(`d:${alert.id}`))).toMatch(/Dismissed/);
    expect(await db.recommendationFeedback.findMany()).toEqual([expect.objectContaining({ userId: user.id, jobId: job.id, feedback: "dismissed" })]);
    expect((await db.jobPosting.findUniqueOrThrow({ where: { id: job.id } })).discoveryStatus).toBe("discovered");
  });

  it("Why this matches replies with the stored evidence", async () => {
    const { alert, user } = await setup();
    const api = mockApi();
    await tap(api, press(`w:${alert.id}`));
    const reply = await db.notificationOutbox.findFirstOrThrow({ where: { userId: user.id, type: "command_reply" } });
    const text = (reply.payload as { text: string }).text;
    expect(text).toContain("Direct skills (confirmed evidence): TypeScript");
    expect(text).toContain("Transferable skills: React (from Vue)");
    expect(text).toContain("Required skills not yet evidenced: Go");
    expect(text).toContain("Check: Employment eligibility");
  });

  it("/projects lists the owner's Project Builder status (read-only)", async () => {
    const { user, job } = await setup();
    await db.projectBuild.create({ data: { userId: user.id, jobId: job.id, title: "Scanner project", status: "awaiting_review" } });
    const updates = [{ update_id: ++updateId, message: { text: "/projects", chat: { id: 50, type: "private" }, from: { id: 50 } } }];
    await handleTelegramUpdate(db, updates[0], now);
    const reply = await db.notificationOutbox.findFirstOrThrow({ where: { userId: user.id, type: "command_reply" } });
    expect((reply.payload as { text: string }).text).toContain("Scanner project\nStatus: awaiting review");
    // A stranger's chat gets nothing.
    expect(await handleTelegramUpdate(db, { update_id: ++updateId, message: { text: "/projects", chat: { id: 77, type: "private" }, from: { id: 77 } } }, now)).toBeNull();
    expect(await db.notificationOutbox.count({ where: { type: "command_reply" } })).toBe(1);
  });

  it("rejects other users, group chats, foreign alerts, bad payloads and deleted jobs", async () => {
    const { alert, job } = await setup();
    const api = mockApi();
    expect(await tap(api, press(`s:${alert.id}`, 51))).toBe("This chat is not connected to ProRez.");
    expect(await tap(api, press(`s:${alert.id}`, 50, -100, "group"))).toBe("Use this button in your private ProRez chat.");
    expect(await tap(api, press("s:job-a"))).toBe("This button is not recognised.");
    expect(await tap(api, press(`s:${randomUUID()}`))).toBe("This alert is no longer available.");
    // An alert belonging to another account cannot be acted on from this chat.
    const other = await db.appUser.create({ data: { authSubject: randomUUID(), role: "owner" } });
    await enqueueNotification(db, { userId: other.id, type: "test", dedupeKey: "other", jobId: job.id, text: "x" });
    const foreign = await db.notificationOutbox.findUniqueOrThrow({ where: { dedupeKey: "other" } });
    expect(await tap(api, press(`s:${foreign.id}`))).toBe("This alert is no longer available.");
    await db.jobPosting.delete({ where: { id: job.id } });
    expect(await tap(api, press(`s:${alert.id}`))).toBe("This job is no longer in ProRez.");
    expect(await db.recommendationFeedback.count()).toBe(0);
    expect(api.answerCallback).toHaveBeenCalledTimes(6); // every tap is acknowledged
  });
});
