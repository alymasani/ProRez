import { z } from "zod";
import { displayEmployerName } from "../jobs/employer-display";
import type { PrismaClient } from "../generated/prisma/client";
import { listAlertRecommendations } from "../recommend/service";
import { ANALYSIS_VERSION, geographyTier, recommendationLabels, roleCategories } from "../recommend/engine";
import { areaLabels, areaRole, technicalInternship, type TechnicalArea } from "./technical";
import { fail } from "../mutations/result";
import { enqueueNotification, type NotificationType } from "./outbox";
import { formatJobs } from "./commands";
import { afterQuietHours, localClock, validTimeZone } from "./time";

export const regions = ["calgary", "alberta", "remote_canada", "other_canada"] as const;
export const defaultNotifications = {
  enabled: true, instantAlerts: true, dailyDigest: true, weeklyDigest: false, digestHour: 8, minRelevance: 55,
  regions: ["calgary", "alberta", "remote_canada"], roleCategories: [] as string[],
  bestAlerts: true, transferableAlerts: true, growthDigest: true, stretchAlerts: false, technicalInternships: false,
  quietStart: null as number | null, quietEnd: null as number | null, timeZone: "America/Edmonton",
};

const quietTime = z.union([z.literal(""), z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/)]).transform((value) => {
  if (!value) return null;
  const [hours, minutes] = value.split(":").map(Number);
  return hours * 60 + minutes;
});
const settingsSchema = z.object({
  enabled: z.boolean(), instantAlerts: z.boolean(), dailyDigest: z.boolean(), weeklyDigest: z.boolean(),
  digestHour: z.coerce.number().int().min(0).max(23), minRelevance: z.coerce.number().int().min(0).max(100),
  regions: z.array(z.enum(regions)).max(regions.length), roleCategories: z.array(z.enum(roleCategories)).max(roleCategories.length),
  bestAlerts: z.boolean(), transferableAlerts: z.boolean(), growthDigest: z.boolean(), stretchAlerts: z.boolean(),
  technicalInternships: z.boolean().default(false),
  quietStart: quietTime, quietEnd: quietTime, timeZone: z.string().trim().max(80).refine(validTimeZone),
}).refine((value) => (value.quietStart === null) === (value.quietEnd === null));

export async function saveNotificationPreferences(db: PrismaClient, userId: string, input: unknown) {
  const parsed = settingsSchema.safeParse(input);
  if (!parsed.success) return fail("validation", "Check the time zone, quiet-hours range, and notification filters.");
  const values = parsed.data;
  await db.$transaction(async (tx) => {
    await tx.notificationPreferences.upsert({ where: { userId }, create: { userId, ...values }, update: values });
    if (!values.enabled) await tx.notificationOutbox.updateMany({
      where: { userId, status: { in: ["pending", "failed", "sending"] }, type: { notIn: ["test", "command_reply"] } },
      data: { status: "cancelled", leaseOwner: null, leaseExpiresAt: null },
    });
  });
  return { ok: true as const, value: { id: userId } };
}

function notificationRegion(tier: number) {
  if (tier <= 3) return "calgary";
  if (tier <= 5) return "alberta";
  return tier === 6 ? "remote_canada" : "other_canada";
}

const instantTypes: Record<string, NotificationType> = {
  best: "job_alert_best", transferable: "job_alert_transferable", stretch: "job_alert_stretch",
};
const regionLabels: Record<ReturnType<typeof notificationRegion>, string> = {
  calgary: "Calgary and area", alberta: "Alberta", remote_canada: "Canada-wide remote", other_canada: "Other Canadian locations",
};

/** A job must have been created after linking. Existing records refreshed by ATS sync do not alert. */
export async function enqueueJobNotifications(db: PrismaClient, userId: string, now = new Date()) {
  const connection = await db.telegramConnection.findUnique({
    where: { userId }, include: { user: { select: { role: true, notificationPrefs: true } } },
  });
  if (!connection?.active || connection.user.role !== "owner") return 0;
  const prefs = connection.user.notificationPrefs ?? defaultNotifications;
  if (!prefs.enabled) return 0;
  const cutoff = new Date(Math.max(connection.linkedAt.getTime(), now.getTime() - 7 * 86400_000));
  // Pre-read handled job ids so steady-state 30s passes skip fetching already-notified jobs and their descriptions (M20.1A).
  // The transaction below still re-reads under FOR UPDATE to guarantee concurrency-safe deduplication.
  const preRecent = await db.notificationOutbox.findMany({
    where: { userId, createdAt: { gte: cutoff }, status: { not: "cancelled" },
      type: { in: ["job_alert_best", "job_alert_transferable", "job_alert_stretch", "job_alert_internship", "digest_daily", "digest_weekly"] } },
    select: { jobId: true, payload: true }, take: 1500, orderBy: { createdAt: "desc" },
  });
  const preHandled = [...new Set(preRecent.flatMap(({ jobId, payload }) => jobId ? [jobId] : (payload as { jobIds?: string[] }).jobIds ?? []))];
  const recommendations = (await listAlertRecommendations(db, userId, cutoff, preHandled)).filter((row) =>
    row.score >= prefs.minRelevance &&
    (!prefs.regions.length || prefs.regions.includes(notificationRegion(row.geoTier))) &&
    (!prefs.roleCategories.length || prefs.roleCategories.includes((row.components as { role?: string }).role ?? "")) &&
    (row.category === "best" && prefs.bestAlerts || row.category === "transferable" && prefs.transferableAlerts ||
      row.category === "growth" && prefs.growthDigest || row.category === "stretch" && prefs.stretchAlerts),
  );
  const technical = prefs.technicalInternships ? await technicalInternshipCandidates(db, userId, cutoff, prefs, preHandled) : [];
  if (!recommendations.length && !technical.length) return 0;
  const profiles = await db.searchProfile.findMany({
    where: { enabled: true, archivedAt: null, isDemo: false }, select: { id: true, version: true, notificationsEnabled: true, notificationCadence: true },
  });
  const activeProfiles = new Map(profiles.filter((p) => p.notificationsEnabled).map((p) => [p.id, p]));
  const matches = profiles.length ? await db.jobProfileMatch.findMany({
    where: { jobId: { in: [...recommendations, ...technical].map((row) => row.jobId) }, status: "eligible", profileId: { in: [...activeProfiles.keys()] } },
    select: { jobId: true, profileId: true, profileVersion: true },
  }) : [];
  const eligible = new Set<string>();
  const immediate = new Set<string>();
  for (const row of matches) {
    const profile = activeProfiles.get(row.profileId);
    if (profile?.version !== row.profileVersion) continue;
    eligible.add(row.jobId);
    if (profile.notificationCadence === "immediate") immediate.add(row.jobId);
  }
  const candidates = recommendations.filter((row) => !profiles.length || eligible.has(row.jobId));
  const technicalRows = technical.filter((row) => !profiles.length || eligible.has(row.jobId));
  const due = afterQuietHours(now, prefs);
  return db.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM app_users WHERE id = ${userId}::uuid FOR UPDATE`;
    let added = 0;
    const recent = await tx.notificationOutbox.findMany({
      where: { userId, createdAt: { gte: cutoff }, status: { not: "cancelled" },
        type: { in: ["job_alert_best", "job_alert_transferable", "job_alert_stretch", "job_alert_internship", "digest_daily", "digest_weekly"] } },
      select: { jobId: true, payload: true }, take: 1500, orderBy: { createdAt: "desc" },
    });
    const handled = new Set(recent.flatMap(({ jobId, payload }) => jobId ? [jobId] : (payload as { jobIds?: string[] }).jobIds ?? []));
    for (const row of candidates) {
      const type = instantTypes[row.category];
      if (!prefs.instantAlerts || !type || (profiles.length && !immediate.has(row.jobId)) ||
          row.job.createdAt < new Date(now.getTime() - 24 * 3600_000) || handled.has(row.jobId)) continue;
      const text = `New ${regionLabels[notificationRegion(row.geoTier)]} opportunity\n${formatJobs([row.job])}\n${row.explanation}`;
      if (await enqueueNotification(tx, { userId, type, dedupeKey: `job-alert:${userId}:${row.jobId}`, jobId: row.jobId, text, scheduledAt: due })) added++;
      handled.add(row.jobId);
    }
    // Technical internship mode: relevant software and computing internships alert whatever their score or category.
    for (const row of technicalRows) {
      if (!prefs.instantAlerts || (profiles.length && !immediate.has(row.jobId)) ||
          row.job.createdAt < new Date(now.getTime() - 24 * 3600_000) || handled.has(row.jobId)) continue;
      const text = `New technical internship · ${regionLabels[notificationRegion(row.geoTier)]}\n${formatJobs([row.job])}\n${technicalNote(row)}`;
      if (await enqueueNotification(tx, { userId, type: "job_alert_internship", dedupeKey: `job-alert:${userId}:${row.jobId}`, jobId: row.jobId, text, scheduledAt: due })) added++;
      handled.add(row.jobId);
    }
    const clock = localClock(now, prefs.timeZone);
    if (clock.minutes >= prefs.digestHour * 60) {
      const windows = [
        { enabled: prefs.dailyDigest, type: "digest_daily", key: clock.date, since: now.getTime() - 24 * 3600_000, label: "Daily" },
        { enabled: prefs.weeklyDigest, type: "digest_weekly", key: clock.week, since: now.getTime() - 7 * 86400_000, label: "Weekly" },
      ] as const;
      for (const window of windows) {
        if (!window.enabled) continue;
        const pool: { jobId: string; geoTier: number; job: { id: string; title: string; company: string; postingUrl: string | null; createdAt: Date } }[] = [...candidates];
        for (const row of technicalRows) if (!pool.some((p) => p.jobId === row.jobId)) pool.push(row);
        const rows = pool.filter((row) => row.job.createdAt.getTime() >= window.since && !handled.has(row.jobId)).slice(0, 12);
        if (!rows.length) continue;
        const groups = new Map<string, typeof rows>();
        for (const row of rows) {
          const label = regionLabels[notificationRegion(row.geoTier)];
          groups.set(label, [...(groups.get(label) ?? []), row]);
        }
        const text = `${window.label} ProRez digest\n\n${[...groups].map(([label, items]) =>
          `${label}\n${formatJobs(items.map((item) => item.job))}`).join("\n\n")}`;
        if (await enqueueNotification(tx, {
          userId, type: window.type, dedupeKey: `${window.type}:${userId}:${window.key}`, text,
          jobIds: rows.map((row) => row.jobId), scheduledAt: due,
        })) {
          added++;
          for (const row of rows) handled.add(row.jobId);
        }
      }
    }
    return added;
  }, { timeout: 20_000 });
}

type NotificationPrefs = typeof defaultNotifications & { technicalInternships?: boolean };
export interface TechnicalCandidate {
  jobId: string; geoTier: number; area: TechnicalArea;
  score: number | null; category: string | null;
  job: { id: string; title: string; company: string; postingUrl: string | null; createdAt: Date };
}

/**
 * Canadian software and computing internships for the technical-internship mode: new since `since`, not muted,
 * not expired or dismissed, inside the owner's regions and role categories. Scores are shown, never used as a gate.
 */
export async function technicalInternshipCandidates(
  db: PrismaClient,
  userId: string,
  since: Date,
  prefs: Pick<NotificationPrefs, "regions" | "roleCategories">,
  excludeJobIds: readonly string[] = [],
): Promise<TechnicalCandidate[]> {
  const jobs = await db.jobPosting.findMany({
    where: {
      isDemo: false, discoveryStatus: { notIn: ["expired", "dismissed"] }, createdAt: { gte: since },
      ...(excludeJobIds.length ? { id: { notIn: [...excludeJobIds] } } : {}),
      recommendationFeedback: { none: { userId, feedback: { in: ["dismissed", "irrelevant"] } } },
    },
    select: {
      id: true, title: true, company: true, postingUrl: true, createdAt: true, jobType: true,
      summary: true, description: true, responsibilities: true, qualifications: true,
      locations: { orderBy: { position: "asc" }, select: { city: true, province: true, arrangement: true, arrangementStated: true } },
      recommendations: { where: { userId, analysisVersion: ANALYSIS_VERSION }, select: { score: true, category: true, geoTier: true } },
    },
    orderBy: [{ createdAt: "desc" }, { id: "asc" }], take: 500,
  });
  const out: TechnicalCandidate[] = [];
  for (const job of jobs) {
    const hit = technicalInternship(job);
    if (!hit) continue;
    const rec = job.recommendations[0] ?? null;
    const geoTier = Math.min(rec?.geoTier ?? 8, geographyTier(job.locations.map((l) => ({ city: l.city, province: l.province, arrangement: l.arrangement, arrangementStated: l.arrangementStated }))));
    if (geoTier >= 8) continue; // outside Canada, or the location is unknown
    if (prefs.regions.length && !prefs.regions.includes(notificationRegion(geoTier))) continue;
    if (prefs.roleCategories.length && !prefs.roleCategories.includes(areaRole[hit.area])) continue;
    out.push({ jobId: job.id, geoTier, area: hit.area, score: rec?.score ?? null, category: rec?.category ?? null,
      job: { id: job.id, title: job.title, company: displayEmployerName(job.company), postingUrl: job.postingUrl, createdAt: job.createdAt } });
  }
  return out;
}

export function technicalNote(row: Pick<TechnicalCandidate, "area" | "score" | "category">): string {
  const scored = row.score === null ? "Not scored yet by ProRez recommendations."
    : `ProRez relevance ${Math.round(row.score)}% (${recommendationLabels[row.category as keyof typeof recommendationLabels] ?? row.category}).`;
  return `${areaLabels[row.area]}. ${scored}`;
}
