import { createHash } from "node:crypto";
import { z } from "zod";
import type { PrismaClient } from "../generated/prisma/client";
import { ANALYSIS_VERSION, defaultWeights, rankJob, recommendationCategories, roleCategories, type RecommendationProfile, type Weights } from "./engine";
import { fail } from "../mutations/result";

const amount = z.coerce.number().finite().min(0).max(100);
const weightSchema = z.object({ direct: amount, transfer: amount, geography: amount, seniority: amount, interests: amount }).refine(
  (value) => Object.values(value).some((weight) => weight > 0),
);
const preferenceSchema = z.object({
  careerLevel: z.enum(["student", "early_career", "intermediate"]),
  roleCategories: z.array(z.enum(roleCategories)).max(roleCategories.length),
  hasCanadianWorkAuthorization: z.boolean(),
  hasSecurityClearance: z.boolean(),
  weights: weightSchema,
});

export function readWeights(value: unknown): Weights {
  const check = weightSchema.safeParse(value);
  return check.success ? check.data : defaultWeights;
}

export async function recommendationProfile(db: PrismaClient, userId: string) {
  const [user, skills, evidence, prefs] = await db.$transaction([
    db.appUser.findUnique({ where: { id: userId }, select: { skillsVersion: true } }),
    db.userSkill.findMany({ where: { userId }, take: 300, orderBy: { skillId: "asc" } }),
    db.skillEvidence.findMany({ where: { userId, verification: "user_confirmed", experience: { userId } }, take: 1000, orderBy: { id: "asc" } }),
    db.recommendationPreferences.findUnique({ where: { userId } }),
  ], { isolationLevel: "RepeatableRead" });
  if (!user) return null;
  const bySkill = new Map<string, RecommendationProfile["claims"][number]["evidence"]>();
  for (const item of evidence) {
    const existing = bySkill.get(item.skillId) ?? [];
    existing.push({ id: item.id, experienceId: item.experienceId, evidenceType: item.evidenceType, text: item.supportingText.slice(0, 420) });
    bySkill.set(item.skillId, existing);
  }
  const profile: RecommendationProfile = {
    claims: skills.map((skill) => ({ ...skill, evidence: bySkill.get(skill.skillId) ?? [] })),
    careerLevel: prefs?.careerLevel ?? "early_career",
    roles: prefs?.roleCategories ?? [],
    workAuthorized: prefs?.hasCanadianWorkAuthorization ?? null,
    clearance: prefs?.hasSecurityClearance ?? false,
    weights: readWeights(prefs?.weights),
  };
  return { version: user.skillsVersion, profile };
}

export async function refreshRecommendations(db: PrismaClient, userId: string, limit = 40) {
  if (process.env.PROREZ_WRITE_FREEZE === "true") return 0;
  // Fast check before hydrating up to 300 skills + 1000 evidence rows inside RepeatableRead (M20.1A).
  const user = await db.appUser.findUnique({ where: { id: userId }, select: { skillsVersion: true } });
  if (!user) return 0;
  const pending = await db.$queryRaw<{ id: string }[]>`
    SELECT j.id FROM job_postings j
    LEFT JOIN job_recommendations r ON r.job_id = j.id AND r.user_id = ${userId}::uuid
    WHERE NOT j.is_demo AND j.discovery_status NOT IN ('expired', 'dismissed')
      AND (r.job_id IS NULL OR r.profile_version <> ${user.skillsVersion} OR r.analysis_version <> ${ANALYSIS_VERSION}
        OR r.updated_at < j.updated_at)
    ORDER BY j.first_discovered_at DESC, j.id LIMIT ${Math.min(100, Math.max(1, limit))}
  `;
  if (pending.length === 0) return 0;
  const loaded = await recommendationProfile(db, userId);
  if (!loaded) return 0;
  const { version, profile } = loaded;
  const jobs = await db.jobPosting.findMany({
    where: { id: { in: pending.map(({ id }) => id) } },
    include: { locations: { orderBy: { position: "asc" } } },
  });
  for (const job of jobs) {
    const claims = {
      title: job.title, summary: job.summary, description: job.description,
      qualifications: job.qualifications, responsibilities: job.responsibilities,
      experienceRequirement: job.experienceRequirement, jobType: job.jobType,
      locations: job.locations.map(({ city, province, arrangement, arrangementStated }) => ({ city, province, arrangement, arrangementStated })),
    };
    const jobHash = createHash("sha256").update(JSON.stringify(claims)).digest("hex");
    const previous = await db.jobRecommendation.findUnique({ where: { userId_jobId: { userId, jobId: job.id } } });
    if (previous?.jobHash === jobHash && previous.profileVersion === version && previous.analysisVersion === ANALYSIS_VERSION) {
      await db.jobRecommendation.updateMany({
        where: { userId, jobId: job.id, profileVersion: version, jobHash },
        data: { updatedAt: new Date() },
      });
      continue;
    }
    const ranked = rankJob(claims, profile);
    await db.$transaction(async (tx) => {
      const latest = await tx.$queryRaw<{ skills_version: number }[]>`SELECT skills_version FROM app_users WHERE id = ${userId}::uuid FOR SHARE`;
      if (latest[0]?.skills_version !== version) return;
      const current = await tx.$queryRaw<{ updated_at: Date }[]>`SELECT updated_at FROM job_postings WHERE id = ${job.id} FOR SHARE`;
      if (current[0]?.updated_at.getTime() !== job.updatedAt.getTime()) return;
      const data = { ...ranked, profileVersion: version, jobHash, analysisVersion: ANALYSIS_VERSION };
      await tx.jobRecommendation.upsert({
        where: { userId_jobId: { userId, jobId: job.id } },
        create: { ...data, userId, jobId: job.id }, update: data,
      });
    });
  }
  return jobs.length;
}

export async function saveRecommendationPreferences(db: PrismaClient, userId: string, input: unknown) {
  const parsed = preferenceSchema.safeParse(input);
  if (!parsed.success) return fail("validation", "Enter valid recommendation settings and at least one positive weight.");
  await db.$transaction(async (tx) => {
    await tx.appUser.update({ where: { id: userId }, data: { skillsVersion: { increment: 1 } } });
    await tx.recommendationPreferences.upsert({
      where: { userId }, create: { userId, ...parsed.data }, update: parsed.data,
    });
  });
  return { ok: true as const, value: { id: userId } };
}

export async function saveRecommendationFeedback(db: PrismaClient, userId: string, jobId: string, feedback: "relevant" | "irrelevant" | "dismissed") {
  const row = await db.jobRecommendation.findUnique({ where: { userId_jobId: { userId, jobId } }, select: { jobId: true } });
  if (!row) return fail("not_found", "Recommendation not found.");
  await db.recommendationFeedback.upsert({ where: { userId_jobId: { userId, jobId } }, create: { userId, jobId, feedback }, update: { feedback } });
  return { ok: true as const, value: { id: jobId } };
}

export async function listRecommendations(db: PrismaClient, userId: string, category?: typeof recommendationCategories[number], createdSince?: Date) {
  const user = await db.appUser.findUnique({ where: { id: userId }, select: { skillsVersion: true } });
  if (!user) return [];
  const muted = await db.recommendationFeedback.findMany({ where: { userId, feedback: { in: ["dismissed", "irrelevant"] } }, select: { jobId: true } });
  const rows = await db.jobRecommendation.findMany({
    where: {
      userId, profileVersion: user.skillsVersion, analysisVersion: ANALYSIS_VERSION,
      category: category ?? { in: [...recommendationCategories] },
      jobId: { notIn: muted.map(({ jobId }) => jobId) },
      job: { isDemo: false, discoveryStatus: { notIn: ["expired", "dismissed"] }, ...(createdSince ? { createdAt: { gte: createdSince } } : {}) },
    },
    include: { job: { include: { locations: { orderBy: { position: "asc" } },
      recommendationFeedback: { where: { userId }, select: { feedback: true } } } } },
    orderBy: [{ geoTier: "asc" }, { score: "desc" }, { jobId: "asc" }], take: 100,
  });
  return rows.sort((a, b) =>
    recommendationCategories.indexOf(a.category as typeof recommendationCategories[number]) - recommendationCategories.indexOf(b.category as typeof recommendationCategories[number]) ||
    a.geoTier - b.geoTier || b.score - a.score);
}

/**
 * Slim projection of recommendations for background Telegram alert evaluation (M20.1A).
 * Omits multi-KB `requirements` JSONB and `job_postings.description` text and excludes already-handled job ids.
 */
export async function listAlertRecommendations(
  db: PrismaClient,
  userId: string,
  createdSince: Date,
  excludeJobIds: readonly string[] = [],
) {
  const user = await db.appUser.findUnique({ where: { id: userId }, select: { skillsVersion: true } });
  if (!user) return [];
  const muted = await db.recommendationFeedback.findMany({ where: { userId, feedback: { in: ["dismissed", "irrelevant"] } }, select: { jobId: true } });
  const skipIds = [...new Set([...muted.map(({ jobId }) => jobId), ...excludeJobIds])];
  const rows = await db.jobRecommendation.findMany({
    where: {
      userId, profileVersion: user.skillsVersion, analysisVersion: ANALYSIS_VERSION,
      category: { in: [...recommendationCategories] },
      ...(skipIds.length ? { jobId: { notIn: skipIds } } : {}),
      job: { isDemo: false, discoveryStatus: { notIn: ["expired", "dismissed"] }, createdAt: { gte: createdSince } },
    },
    select: {
      jobId: true, score: true, geoTier: true, category: true, components: true, explanation: true,
      job: { select: { id: true, title: true, company: true, postingUrl: true, createdAt: true } },
    },
    orderBy: [{ geoTier: "asc" }, { score: "desc" }, { jobId: "asc" }], take: 100,
  });
  return rows.sort((a, b) =>
    recommendationCategories.indexOf(a.category as typeof recommendationCategories[number]) - recommendationCategories.indexOf(b.category as typeof recommendationCategories[number]) ||
    a.geoTier - b.geoTier || b.score - a.score);
}
