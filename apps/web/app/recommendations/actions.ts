"use server";

import { refresh } from "next/cache";
import { z } from "zod";
import { requireMutationAccess } from "@/lib/auth/server-actor";
import { getPrisma } from "@/lib/db/client";
import { changeDiscoveryStatus } from "@/lib/jobs/service";
import { fail, type MutationResult } from "@/lib/mutations/result";
import { saveRecommendationFeedback, saveRecommendationPreferences } from "@/lib/recommend/service";

export async function updateRecommendationAction(form: FormData): Promise<MutationResult<unknown>> {
  const access = await requireMutationAccess();
  if (!access.ok) return fail(access.code, access.message);
  const userId = access.actor.userId;
  if (!userId) return fail("forbidden", "Sign in to update recommendations.");
  const db = getPrisma();
  let result: MutationResult<unknown>;
  if (form.get("intent") === "preferences") {
    result = await saveRecommendationPreferences(db, userId, {
      careerLevel: form.get("careerLevel"), roleCategories: form.getAll("roles"),
      hasCanadianWorkAuthorization: form.get("workAuthorized") === "on",
      hasSecurityClearance: form.get("clearance") === "on",
      weights: Object.fromEntries(["direct", "transfer", "geography", "seniority", "interests"].map((key) => [key, form.get(key)])),
    });
  } else {
    const parsed = z.object({
      id: z.string().min(1).max(200), intent: z.enum(["relevant", "irrelevant", "dismissed", "save"]),
    }).safeParse(Object.fromEntries(form));
    if (!parsed.success) return fail("validation", "Invalid recommendation.");
    const { id, intent } = parsed.data;
    if (intent === "save") {
      const job = await db.jobPosting.findFirst({ where: { id, isDemo: false, recommendations: { some: { userId } } }, select: { discoveryStatus: true } });
      if (!job) return fail("not_found", "Recommendation not found.");
      result = job.discoveryStatus === "saved" ? { ok: true, value: { id } } : await changeDiscoveryStatus(db, id, "save", job.discoveryStatus);
    } else result = await saveRecommendationFeedback(db, userId, id, intent);
  }
  if (result.ok) refresh();
  return result;
}
