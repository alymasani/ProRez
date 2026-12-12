import { randomUUID } from "node:crypto";
import { afterAll, beforeEach, expect, it, vi } from "vitest";
import { createSourceAndJob, createTestPrisma, truncateAll } from "./helpers";
import { saveExperience, saveSkillEvidence, saveUserSkill } from "@/lib/skills/service";
import { listRecommendations, refreshRecommendations, saveRecommendationFeedback } from "@/lib/recommend/service";
import { readVersion, uploadDocument } from "@/lib/documents/service";
import type { ObjectStore } from "@/lib/documents/store";
import { ensureAppUser, LOCAL_OWNER_ID } from "@/lib/auth/accounts";
import { handleTelegramUpdate, issueLink } from "@/lib/telegram/commands";
import { claimNotifications, deliverNotifications } from "@/lib/telegram/outbox";
import { TelegramError, type TelegramApi } from "@/lib/telegram/api";
import { enqueueJobNotifications, saveNotificationPreferences } from "@/lib/telegram/alerts";

const db = createTestPrisma();
afterAll(() => db.$disconnect());
beforeEach(() => truncateAll(db));
const owner = () => db.appUser.create({ data: { authSubject: randomUUID(), role: "owner" } });
const skill = (skillId: string, verification = "user_confirmed") => ({
  skillId, verification, selfProficiency: "3", evidenceProficiency: "", years: "2", firstUsed: "", lastUsed: "", interest: 2, learningGoal: false, notes: "", version: 0,
});
const project = { kind: "project", title: "RTOS scheduler", organization: "", role: "", location: "", startDate: "", endDate: "", isCurrent: false, description: "Designed timers.", achievements: "", technologies: "FreeRTOS", url: "", completion: "" };

it("keeps imported owner identity stable and isolates document versions", async () => {
  await db.appUser.create({ data: { id: LOCAL_OWNER_ID, authSubject: "local" } });
  const other = await owner();
  const bytes = new Map<string, Uint8Array>();
  const store: ObjectStore = {
    kind: "local",
    async put(key, value) { bytes.set(key, value); },
    async get(key) { return bytes.get(key)!; },
    async remove(key) { bytes.delete(key); },
  };
  const input = { userId: LOCAL_OWNER_ID, kind: "resume" as const, title: "Resume", filename: "resume.txt", declaredType: "text/plain", bytes: new TextEncoder().encode("First resume") };
  const created = await uploadDocument(db, store, input);
  if (!created.ok) throw Error(created.message);
  const viewer = await ensureAppUser(db, { subject: "cloud-owner", email: "owner@example.test", owners: new Set(["owner@example.test"]), confirmed: true, adoptLocal: true });
  expect(viewer.userId).toBe(LOCAL_OWNER_ID);
  expect(await ensureAppUser(db, { subject: "unconfirmed-owner", email: "owner@example.test", owners: new Set(["owner@example.test"]) })).toMatchObject({ role: "member" });
  expect(await readVersion(db, store, { userId: other.id, versionId: created.value.versionId })).toBeNull();
  const versions = await Promise.all(["Second resume", "Third resume"].map((value) => uploadDocument(db, store, {
    ...input, documentId: created.value.documentId, bytes: new TextEncoder().encode(value),
  })));
  expect(versions.every((value) => value.ok)).toBe(true);
  expect(await db.careerDocumentVersion.count()).toBe(3);
  expect(new TextDecoder().decode((await readVersion(db, store, { userId: viewer.userId, versionId: created.value.versionId }))?.bytes)).toBe("First resume");
});

it("matches confirmed skills, persists feedback and invalidates only the owner's recommendations", async () => {
  const [user, other] = await Promise.all([owner(), owner()]);
  await createSourceAndJob(db, "co-op");
  await db.jobPosting.update({ where: { id: "co-op" }, data: {
    title: "Firmware Software Developer Co-op", description: "Required qualifications\nReal-time scheduling and C++ experience. Build firmware alongside our team.",
    locations: { create: { city: "Calgary", province: "AB", arrangement: "onsite", position: 0 } },
  } });
  const exp = await saveExperience(db, user.id, null, project);
  if (!exp.ok) throw Error(exp.message);
  expect((await saveUserSkill(db, user.id, skill("freertos"))).ok).toBe(true);
  expect((await saveUserSkill(db, user.id, skill("cpp"))).ok).toBe(true);
  expect((await saveSkillEvidence(db, other.id, { skillId: "freertos", experienceId: exp.value.id,
    evidenceType: "project", supportingText: "Claim.", verification: "user_confirmed" })).ok).toBe(false);
  expect((await saveSkillEvidence(db, user.id, { skillId: "freertos", experienceId: exp.value.id,
    evidenceType: "project", supportingText: "Wrote scheduler tasks.", verification: "user_confirmed" })).ok).toBe(true);
  await refreshRecommendations(db, user.id);
  expect(await listRecommendations(db, user.id)).toMatchObject([{ category: "transferable", geoTier: 1 }]);
  expect(await listRecommendations(db, other.id)).toEqual([]);
  expect(await refreshRecommendations(db, user.id)).toBe(0);
  expect((await saveRecommendationFeedback(db, other.id, "co-op", "dismissed")).ok).toBe(false);
  expect((await saveRecommendationFeedback(db, user.id, "co-op", "relevant")).ok).toBe(true);
  expect(await db.recommendationFeedback.count()).toBe(1);
  expect((await saveUserSkill(db, user.id, { ...skill("cpp", "rejected"), version: 1 })).ok).toBe(true);
  expect(await listRecommendations(db, user.id)).toEqual([]);
  await refreshRecommendations(db, user.id);
  expect(await db.jobRecommendation.findFirstOrThrow()).toMatchObject({ userId: user.id, profileVersion: 6 });
});

it("enforces private, single-use, expiring links and recovers a delivery lease with rate-limit backoff", async () => {
  const user = await owner();
  const now = new Date("2026-11-23T18:00:00Z");
  const token = new URL(await issueLink(db, user.id, "fixture_bot", now)).searchParams.get("start");
  const update = (id: number, text: string, type = "private") => ({
    update_id: id, message: { text, chat: { id: 50, type }, from: { id: 50 } },
  });
  await handleTelegramUpdate(db, update(1, `/start ${token}`, "group"), now);
  expect(await db.telegramConnection.count()).toBe(0);
  await handleTelegramUpdate(db, update(2, `/start ${token}`), now);
  await handleTelegramUpdate(db, update(2, `/start ${token}`), now);
  await handleTelegramUpdate(db, update(3, `/start ${token}`), now);
  const expired = new URL(await issueLink(db, user.id, "fixture_bot", new Date(now.getTime() - 3600_000))).searchParams.get("start");
  await handleTelegramUpdate(db, update(4, `/start ${expired}`), now);
  expect(await db.notificationOutbox.count()).toBe(1);
  expect(await db.telegramConnection.findFirstOrThrow()).toMatchObject({ userId: user.id, chatId: BigInt(50) });
  expect(await claimNotifications(db, "crashed", now)).toHaveLength(1);
  expect(await claimNotifications(db, "replacement", now)).toHaveLength(0);
  const later = new Date(now.getTime() + 181_000);
  const api: TelegramApi = { updates: vi.fn(), answerCallback: vi.fn(), getMe: vi.fn(), edit: vi.fn(), sendDocument: vi.fn(), send: vi.fn().mockRejectedValueOnce(new TelegramError(429, 150_000)).mockResolvedValue(BigInt(999)) };
  await deliverNotifications(db, api, "replacement", later);
  expect(await db.notificationOutbox.findFirstOrThrow()).toMatchObject({ status: "failed", attempts: 2 });
  await deliverNotifications(db, api, "replacement", new Date(later.getTime() + 150_001));
  expect(await db.notificationOutbox.findFirstOrThrow()).toMatchObject({ status: "sent", telegramMessageId: BigInt(999) });
  await handleTelegramUpdate(db, update(5, "/unlink"), later);
  expect(await db.telegramConnection.count()).toBe(0);
});

it("queues one eligible alert for a new job and never re-alerts it after a refresh", async () => {
  const user = await owner();
  const now = new Date();
  await db.telegramConnection.create({ data: { userId: user.id, chatId: BigInt(55), telegramUserId: BigInt(55), linkedAt: new Date(now.getTime() - 60_000) } });
  await saveUserSkill(db, user.id, skill("cpp"));
  await createSourceAndJob(db, "new-job");
  await db.jobPosting.update({ where: { id: "new-job" }, data: {
    title: "Junior Software Developer", description: "Required qualifications\nMust have experience with C++. You will build and test software deployed to Canadian customers.",
    locations: { create: { city: "Calgary", province: "AB", arrangement: "onsite", position: 0 } },
  } });
  await refreshRecommendations(db, user.id);
  expect(await enqueueJobNotifications(db, user.id, now)).toBe(1);
  await db.jobPosting.update({ where: { id: "new-job" }, data: { summary: "Updated source summary." } });
  await refreshRecommendations(db, user.id);
  expect(await enqueueJobNotifications(db, user.id, now)).toBe(0);
  expect(await db.notificationOutbox.findFirstOrThrow()).toMatchObject({ type: "job_alert_best", jobId: "new-job" });
  expect((await saveNotificationPreferences(db, user.id, {
    enabled: false, instantAlerts: true, dailyDigest: true, weeklyDigest: true, digestHour: 8, minRelevance: 55, regions: ["calgary"],
    roleCategories: [], bestAlerts: true, transferableAlerts: true, growthDigest: true, stretchAlerts: false,
    quietStart: "", quietEnd: "", timeZone: "America/Edmonton",
  })).ok).toBe(true);
  expect(await db.notificationOutbox.findFirstOrThrow()).toMatchObject({ status: "cancelled" });
});

it("schedules a transferable digest once and answers the private command only to its owner", async () => {
  const user = await owner();
  const now = new Date();
  const linkedAt = new Date(now.getTime() - 3600_000);
  await db.telegramConnection.create({ data: { userId: user.id, chatId: BigInt(66), telegramUserId: BigInt(66), linkedAt } });
  await saveUserSkill(db, user.id, skill("freertos"));
  await saveUserSkill(db, user.id, skill("cpp"));
  await createSourceAndJob(db, "transferable-job");
  await db.jobPosting.update({ where: { id: "transferable-job" }, data: {
    title: "Embedded Developer Co-op", createdAt: new Date(now.getTime() - 60_000),
    description: "Required qualifications\nC++ experience and real-time scheduling. You will write software for local devices.",
    locations: { create: { city: "Calgary", province: "AB", arrangement: "onsite", position: 0 } },
  } });
  expect((await saveNotificationPreferences(db, user.id, {
    enabled: true, instantAlerts: false, dailyDigest: true, weeklyDigest: true, digestHour: 0, minRelevance: 55,
    regions: ["calgary"], roleCategories: ["embedded"], bestAlerts: true, transferableAlerts: true, growthDigest: true,
    stretchAlerts: false, quietStart: "", quietEnd: "", timeZone: "America/Edmonton",
  })).ok).toBe(true);
  await refreshRecommendations(db, user.id);
  expect(await Promise.all([enqueueJobNotifications(db, user.id, now), enqueueJobNotifications(db, user.id, now)])).toContain(1);
  expect(await db.notificationOutbox.count()).toBe(1);
  expect(await db.notificationOutbox.findFirstOrThrow()).toMatchObject({ type: "digest_daily", payload: { jobIds: ["transferable-job"] } });
  await handleTelegramUpdate(db, { update_id: 51, message: { text: "/transferable", chat: { id: 55, type: "private" }, from: { id: 55 } } }, now);
  expect(await db.notificationOutbox.count()).toBe(1);
  await handleTelegramUpdate(db, { update_id: 52, message: { text: "/transferable", chat: { id: 66, type: "private" }, from: { id: 66 } } }, now);
  expect((await db.notificationOutbox.findFirstOrThrow({ where: { type: "command_reply" } })).payload).toMatchObject({ text: expect.stringContaining("Embedded Developer Co-op") });
});
