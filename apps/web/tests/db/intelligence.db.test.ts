/**
 * Resume Intelligence 2.0 against a real PostgreSQL test database: queued
 * review → cached result → workspace view → apply selected recommendations
 * as a new version → staleness and version conflicts. Model providers are
 * FAKES (no model is called); page measurement uses real headless Chromium.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { ensureSkillCatalog } from "@/lib/skills/catalog";
import { saveUserSkill } from "@/lib/skills/service";
import { importMasterResume, parseMasterMarkdown } from "@/lib/studio/master";
import type { GenerateRequest, GenerateResult, StudioProvider } from "@/lib/studio/providers";
import { enqueueTask, ownedResume, startWorkspace } from "@/lib/studio/service";
import { processNextStudioTask } from "@/lib/studio/worker";
import { loadWorkspace } from "@/lib/studio/load";
import { HIRING_CATEGORIES, PREFERRED_CODEX_MODEL } from "@/lib/intelligence/config";
import { applyResumeRecommendationsAction } from "@/lib/intelligence/service";
import { createTestPrisma, truncateAll } from "./helpers";

process.env.PROREZ_STUDIO_SKIP_PROVIDER_CHECK = "1";
// These suites count model calls exactly and predate M13: they run with the deterministic ATS
// (a supported setting). The contextual ATS call path is covered by m13-contextual.db.test.ts.
process.env.PROREZ_INTEL_CONTEXTUAL_ATS = "0";
const db = createTestPrisma();
afterAll(async () => { await db.$disconnect(); });
beforeEach(() => truncateAll(db));
const log = () => undefined;

/** Fake reviewer: one recommendation that rewrites the "Cut report" bullet, citing its own evidence. */
function fakeReviewer(calls: string[]): StudioProvider {
  return {
    name: "codex", model: "gpt-6.2-sol",
    async generate<T>(req: GenerateRequest<T>): Promise<GenerateResult<T>> {
      calls.push(req.prompt);
      const usage = { provider: "codex", model: "gpt-6.2-sol", inputTokens: 100, outputTokens: 50, costUsd: 0, costNote: "fake" };
      const loc = /\[(X\d+\.\d+)\] Cut report/.exec(req.prompt)?.[1] ?? "X0.0";
      const alias = /(A\d+): Cut report/.exec(req.prompt)?.[1] ?? "A0";
      const out = {
        categories: Object.fromEntries(HIRING_CATEGORIES.map((k) => [k, { level: 3, rationale: "adequate", locators: [] }])),
        assessment: "Relevant intern experience; the strongest outcome is buried.", strengths: [], weaknesses: [], underrepresented: [], prioritization: [], writing: [], technical: [], uncertainty: "Fake reviewer.",
        recommendations: [{ title: "Lead with the ETL speed-up", issueType: "weak_bullet", priority: "high", explanation: "Put the method and result first.", improves: ["impact"], action: null, tradeoffs: null, confirmations: [],
          operations: [{ op: "replace_bullet", target: loc, targets: [], text: "Rewrote Python ETL jobs, cutting report generation from 2 minutes to 15 seconds", sources: [alias], bullets: [], skills: [] }] }],
      };
      const parsed = req.schema.safeParse(out);
      return parsed.success ? { ok: true, value: parsed.data, usage } : { ok: false, error: `schema: ${parsed.error.message.slice(0, 300)}`, usage };
    },
  };
}

async function seed() {
  const user = await db.appUser.create({ data: { authSubject: randomUUID(), role: "owner", email: `${randomUUID()}@t.test` } });
  await ensureSkillCatalog(db);
  for (const skillId of ["python", "postgresql"]) {
    const r = await saveUserSkill(db, user.id, { skillId, selfProficiency: "4", evidenceProficiency: "", years: "", firstUsed: "", lastUsed: "", verification: "user_confirmed", interest: 2, learningGoal: false, notes: "", version: 0 });
    if (!r.ok) throw new Error(r.message);
  }
  const md = `# Sam Rivera\n\n+1 403 555 0100 | [sam@example.com](mailto:sam@example.com) | Calgary, AB\n\n## Education\n\n### Example University — Calgary, AB\n*BSc Software Engineering* | Sep. 2022 – May 2027 (expected)\n\n## Experience\n\n### Software Developer Intern — Northwind Energy\n*Python, PostgreSQL* | Calgary, AB | May 2025 – Aug. 2025\n\n- Cut report generation time from 2 minutes to 15 seconds by rewriting Python ETL jobs\n- Built dashboards on PostgreSQL data used by 3 teams\n`;
  await importMasterResume(db, user.id, parseMasterMarkdown(md));
  const job = await db.jobPosting.create({ data: {
    id: `job-${randomUUID()}`, dedupeKey: `t|${randomUUID()}`, company: "Acme Analytics", title: "Data Engineering Intern", jobType: "internship",
    firstDiscoveredAt: new Date(), primarySourceId: "src-company-site", postingUrl: "https://jobs.example.com/acme/123",
    description: ["Requirements:", "Experience with Python and PostgreSQL is required.", "Experience with Java, Kotlin, or Go.", "Preferred: Kubernetes."].join("\n"),
  } });
  const ws = await startWorkspace(db, user.id, job.id, 1, { seedStarterDraft: true });
  if (!ws.ok) throw new Error(ws.message);
  const v1 = await db.resumeArtifact.findFirstOrThrow({ where: { applicationId: ws.value.applicationId } });
  return { user, job, applicationId: ws.value.applicationId, v1 };
}

async function review(userId: string, applicationId: string, artifactId: string, calls: string[]) {
  const t = await enqueueTask(db, userId, { applicationId, task: "alignment", provider: "codex", payload: { kind: "intel_review", artifactId, mode: "professional" }, dedupeKey: `intel_review:${artifactId}:professional:${randomUUID()}` });
  if (!t.ok) throw new Error(t.message);
  while (await processNextStudioTask(db, "test-worker", log, { pollCancelMs: 50, provider: () => fakeReviewer(calls) })) { /* drain */ }
  return db.workflowRun.findUniqueOrThrow({ where: { id: t.value.id } });
}

describe("Resume Intelligence: review, cache, apply, staleness", () => {
  it("reviews in one call, caches the result, applies a recommendation as a new version and refuses stale applies", async () => {
    const { user, job, applicationId, v1 } = await seed();
    const calls: string[] = [];

    const run = await review(user.id, applicationId, v1.id, calls);
    expect(run.status).toBe("succeeded");
    expect(calls).toHaveLength(1);

    // Same document, job, evidence and model: served from cache with no model call.
    const again = await review(user.id, applicationId, v1.id, calls);
    expect(again.status).toBe("succeeded");
    expect(calls).toHaveLength(1);
    expect((again.result as { cached?: boolean }).cached).toBe(true);

    const ws = await loadWorkspace(db, user.id, job.id);
    const intel = ws!.resume!.intel;
    expect(intel.state).toBe("current");
    expect(intel.review!.usage.calls).toBe(1);
    expect(intel.review!.model.model).toBe(PREFERRED_CODEX_MODEL);
    expect(intel.overall.score).not.toBeNull();
    // "Java, Kotlin, or Go" is one OR-group: never three separate mandatory gaps.
    expect(intel.ats.mandatory.filter((q) => /Java|Kotlin|\bGo\b/.test(q.text)).length).toBeLessThanOrEqual(1);
    const rec = intel.review!.recommendations.find((r) => r.title === "Lead with the ETL speed-up")!;
    expect(rec.autoApplicable).toBe(true);

    const applied = await applyResumeRecommendationsAction(db, user.id, { checkId: intel.checkId!, recommendationIds: [rec.id] });
    expect(applied.ok).toBe(true);
    const v2 = await ownedResume(db, user.id, applied.ok ? applied.value.id : "");
    expect(v2?.source).toBe("ai_proposal");
    expect(v2?.parsed.entries.flatMap((e) => e.bullets.map((b) => b.text))).toContain("Rewrote Python ETL jobs, cutting report generation from 2 minutes to 15 seconds");

    // Re-submitting the same selection is idempotent (M12A): it returns v2 instead of creating another version.
    const dup = await applyResumeRecommendationsAction(db, user.id, { checkId: intel.checkId!, recommendationIds: [rec.id] });
    expect(dup.ok && dup.value).toMatchObject({ id: v2!.id, existing: true });
    // A different selection from v1's review can no longer be applied: v2 exists.
    const otherRec = intel.review!.recommendations.find((r) => r.id !== rec.id && r.autoApplicable);
    if (otherRec) {
      const conflict = await applyResumeRecommendationsAction(db, user.id, { checkId: intel.checkId!, recommendationIds: [otherRec.id] });
      expect(conflict.ok).toBe(false);
      if (!conflict.ok) expect(conflict.code).toBe("version_conflict");
    }

    // The new version shows v1's review as stale context, with no overall score and no recommendations to apply,
    // while its own automatic review (M12A) is queued.
    const ws2 = await loadWorkspace(db, user.id, job.id);
    expect(ws2!.resume!.row.id).toBe(v2!.id);
    expect(ws2!.resume!.intel.state).toBe("running");
    expect(ws2!.resume!.intel.stale?.fromVersion).toBe(v1.version);
    expect(ws2!.resume!.intel.review).toBeNull();
    expect(ws2!.resume!.intel.overall.score).toBeNull();
    expect(ws2!.resume!.intel.applied?.titles).toContain("Lead with the ETL speed-up");

    // Another user cannot apply this review.
    const other = await db.appUser.create({ data: { authSubject: randomUUID(), role: "owner", email: `${randomUUID()}@t.test` } });
    const foreign = await applyResumeRecommendationsAction(db, other.id, { checkId: intel.checkId!, recommendationIds: [rec.id] });
    expect(foreign.ok).toBe(false);
  });
});
