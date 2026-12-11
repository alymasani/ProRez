import { randomUUID } from "node:crypto";
import { afterAll, beforeEach, expect, it } from "vitest";
import { createSourceAndJob, createTestPrisma, truncateAll } from "./helpers";
import { refreshRecommendations, saveRecommendationFeedback } from "@/lib/recommend/service";
import { enqueueJobNotifications, saveNotificationPreferences } from "@/lib/telegram/alerts";

const db = createTestPrisma();
afterAll(() => db.$disconnect());
beforeEach(() => truncateAll(db));

const prefs = (over: Record<string, unknown> = {}) => ({
  enabled: true, instantAlerts: true, dailyDigest: false, weeklyDigest: false, digestHour: 8, minRelevance: 55,
  regions: ["calgary", "alberta", "remote_canada", "other_canada"], roleCategories: [], bestAlerts: true, transferableAlerts: true,
  growthDigest: true, stretchAlerts: false, technicalInternships: true, quietStart: "", quietEnd: "", timeZone: "America/Edmonton", ...over,
});

async function setup() {
  const user = await db.appUser.create({ data: { authSubject: randomUUID(), role: "owner" } });
  const now = new Date();
  await db.telegramConnection.create({ data: { userId: user.id, chatId: BigInt(77), telegramUserId: BigInt(77), linkedAt: new Date(now.getTime() - 7 * 86400_000) } });
  const job = async (id: string, title: string, description: string, ageHours: number, location: { city: string; province: "ON" | "AB" | null; arrangement: "onsite" | "remote" | "hybrid" } | null) => {
    await createSourceAndJob(db, id);
    await db.jobPosting.update({ where: { id }, data: {
      title, description, jobType: "internship", createdAt: new Date(now.getTime() - ageHours * 3600_000),
      ...(location ? { locations: { create: { ...location, position: 0 } } } : {}),
    } });
  };
  // No owner skills, so the recommender files everything as "outside your focus" with a low score.
  await job("cap-ds", "Intern, Data Scientist - Summer 2027", "Build models in Python and SQL.", 2, { city: "Toronto", province: "ON", arrangement: "onsite" });
  await job("kep-fpga", "FPGA Digital Design Engineering Intern (May 2027) (4 months)", "Verilog and FPGA prototyping.", 3, { city: "Toronto", province: "ON", arrangement: "hybrid" });
  await job("remote-dev", "Software Developer Co-op", "Remote in Canada. TypeScript and React.", 1, { city: "Canada", province: null, arrangement: "remote" });
  await job("env", "Engineering Intern - Environment & Sustainability", "Environmental site assessments.", 2, { city: "Mississauga", province: "ON", arrangement: "onsite" });
  await job("old-sys", "Systems Engineering Intern", "Python and MATLAB tools for satellite software.", 72, { city: "Toronto", province: "ON", arrangement: "hybrid" });
  await job("us-ml", "Machine Learning Intern", "PyTorch research in Seattle, WA.", 1, null); // outside Canada: no Canadian location
  return { user, now };
}

it("alerts Canadian software and computing internships whatever their score or category, once each", async () => {
  const { user, now } = await setup();
  expect((await saveNotificationPreferences(db, user.id, prefs())).ok).toBe(true);
  await refreshRecommendations(db, user.id);
  expect(await enqueueJobNotifications(db, user.id, now)).toBe(3);
  const sent = await db.notificationOutbox.findMany({ orderBy: { jobId: "asc" } });
  expect(sent.map((s) => [s.jobId, s.type])).toEqual([["cap-ds", "job_alert_internship"], ["kep-fpga", "job_alert_internship"], ["remote-dev", "job_alert_internship"]]);
  expect(sent.find((s) => s.jobId === "kep-fpga")!.payload).toMatchObject({ text: expect.stringContaining("FPGA and digital design. ProRez relevance") });
  // Duplicate prevention: a second pass sends nothing.
  expect(await enqueueJobNotifications(db, user.id, now)).toBe(0);
});

it("keeps the owner's opt-outs, regions, role filter, mutes and the mode switch", async () => {
  const { user, now } = await setup();
  await refreshRecommendations(db, user.id);
  // Mode off: the old rules apply and nothing here passes them.
  expect((await saveNotificationPreferences(db, user.id, prefs({ technicalInternships: false }))).ok).toBe(true);
  expect(await enqueueJobNotifications(db, user.id, now)).toBe(0);
  // Region preference: Ontario jobs are "other Canadian locations".
  expect((await saveNotificationPreferences(db, user.id, prefs({ regions: ["remote_canada"] }))).ok).toBe(true);
  expect(await enqueueJobNotifications(db, user.id, now)).toBe(1);
  expect((await db.notificationOutbox.findFirstOrThrow()).jobId).toBe("remote-dev");
  // Role-category filter and a muted job.
  expect((await saveNotificationPreferences(db, user.id, prefs({ roleCategories: ["data_ai"] }))).ok).toBe(true);
  expect((await saveRecommendationFeedback(db, user.id, "cap-ds", "dismissed")).ok).toBe(true);
  expect(await enqueueJobNotifications(db, user.id, now)).toBe(0);
  // Instant alerts off: nothing.
  expect((await saveNotificationPreferences(db, user.id, prefs({ instantAlerts: false }))).ok).toBe(true);
  expect(await enqueueJobNotifications(db, user.id, now)).toBe(0);
});
