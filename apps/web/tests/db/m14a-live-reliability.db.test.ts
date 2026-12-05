/**
 * M14A Live Review Reliability Recovery against a real PostgreSQL test database:
 * - Mixed-build workers (protocol 1 vs protocol 2) sharing the same queue (LIVE-01)
 * - Worker restart / crash mid-task with lease expiry recovery (LIVE-01)
 * - Cache hit & historical twin reuse returning valid checkId (LIVE-05)
 * - Compatible check selection over newer incompatible / legacy rows (LIVE-03, LIVE-05)
 * - Template switch mid-run preserving bound snapshot & honest staleness (LIVE-04)
 * - Rapid concurrent format persistence without clobbering (LIVE-04)
 * - Failed, cancelled, skipped, duplicate submissions, cover letter completion, missing check row (LIVE-06)
 *
 * Model providers are deterministic fakes (zero live AI spend); PDF layout measurement uses real Chromium.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { ensureSkillCatalog } from "@/lib/skills/catalog";
import { saveUserSkill } from "@/lib/skills/service";
import { importMasterResume, parseMasterMarkdown } from "@/lib/studio/master";
import type { GenerateRequest, GenerateResult, StudioProvider } from "@/lib/studio/providers";
import {
  approveVersion, cancelTask, enqueueTask, followUpDedupeKey, restoreVersion, saveApplicationFormat, saveResumeEdit, saveTemplatePreference, startWorkspace,
} from "@/lib/studio/service";
import { claimStudioTask, processNextStudioTask } from "@/lib/studio/worker";
import { loadWorkspace } from "@/lib/studio/load";
import { defaultFormat, formatKey, type FormatPreferences } from "@/lib/studio/format";
import { INTEL_REVIEW_CONTRACT, STUDIO_TASK_PROTOCOL } from "@/lib/studio/protocol";
import { HIRING_CATEGORIES, INTEL_SCHEMA_VERSION, LETTER_CATEGORIES } from "@/lib/intelligence/config";
import { providerTag } from "@/lib/intelligence/cache";
import { applyResumeRecommendationsAction } from "@/lib/intelligence/service";
import { createTestPrisma, truncateAll } from "./helpers";

process.env.PROREZ_STUDIO_SKIP_PROVIDER_CHECK = "1";
process.env.PROREZ_INTEL_CONTEXTUAL_ATS = "0";
const db = createTestPrisma();
afterAll(async () => { await db.$disconnect(); });
beforeEach(() => truncateAll(db));
const log = () => undefined;

interface Fake { calls: string[]; failReview?: boolean; level?: number }
function fakeModel(f: Fake): StudioProvider {
  return {
    name: "codex",
    model: "gpt-6.2-sol",
    async generate<T>(req: GenerateRequest<T>): Promise<GenerateResult<T>> {
      const usage = { provider: "codex", model: "gpt-6.2-sol", inputTokens: 100, outputTokens: 50, costUsd: 0, costNote: "fake" };
      const a = (start: string) => new RegExp(`(A\\d+): ${start}`).exec(req.prompt)?.[1] ?? "A0";
      let out: unknown;
      if (req.system.startsWith("You are reviewing a résumé")) {
        f.calls.push("review");
        if (f.failReview) return { ok: false, error: "simulated provider outage", usage };
        const loc = (start: string) => new RegExp(`\\[(X\\d+\\.\\d+)\\] ${start}`).exec(req.prompt)?.[1] ?? "X0.0";
        out = {
          categories: Object.fromEntries(HIRING_CATEGORIES.map((k) => [k, { level: f.level ?? 4, rationale: "Strong evidence.", locators: [] }])),
          assessment: "Solid engineering resume.",
          strengths: [],
          weaknesses: [],
          underrepresented: [],
          uncertainty: "Deterministic test fake.",
          recommendations: [{
            title: "Lead with the ETL speed-up",
            issueType: "weak_bullet",
            priority: "high",
            explanation: "Method and result first.",
            improves: ["impact"],
            action: null,
            tradeoffs: null,
            confirmations: [],
            operations: [{ op: "replace_bullet", target: loc("Cut report"), targets: [], text: "Rewrote Python ETL jobs, cutting report generation from 2 minutes to 15 seconds", sources: [a("Cut report")], bullets: [], skills: [] }],
          }],
        };
      } else if (req.system.startsWith("You write a cover letter")) {
        f.calls.push("letter");
        out = {
          paragraphs: [
            { text: "I am applying for the Data Engineering Intern role at Acme Analytics because the work centres on Python and PostgreSQL pipelines.", sources: [] },
            { text: "At Northwind Energy I rewrote Python ETL jobs so reports finished in 15 seconds instead of 2 minutes.", sources: [a("Cut report")] },
          ],
          motivationQuestions: [],
        };
      } else if (req.system.startsWith("You review a cover letter")) {
        f.calls.push("letter-review");
        out = {
          categories: Object.fromEntries(LETTER_CATEGORIES.map((k) => [k, { level: 4, rationale: "Clear and relevant." }])),
          assessment: "Well-aligned cover letter.",
          issues: [],
          uncertainty: "Deterministic test fake.",
          recommendations: [],
        };
      } else {
        f.calls.push("other");
        out = {};
      }
      const parsed = req.schema.safeParse(out);
      return parsed.success ? { ok: true, value: parsed.data, usage } : { ok: false, error: `schema: ${parsed.error.message.slice(0, 300)}`, usage };
    },
  };
}

const MD = `# Sam Rivera

+1 403 555 0100 | [sam@example.com](mailto:sam@example.com) | Calgary, AB

## Education

### Example University — Calgary, AB
*BSc Software Engineering* | Sep. 2022 – May 2027 (expected)

## Experience

### Software Developer Intern — Northwind Energy
*Python, PostgreSQL* | Calgary, AB | May 2025 – Aug. 2025

- Cut report generation time from 2 minutes to 15 seconds by rewriting Python ETL jobs
- Built dashboards on PostgreSQL data used by 3 teams
`;

async function seed() {
  const user = await db.appUser.create({ data: { authSubject: randomUUID(), role: "owner", email: `${randomUUID()}@t.test` } });
  await ensureSkillCatalog(db);
  for (const skillId of ["python", "postgresql"]) {
    const r = await saveUserSkill(db, user.id, { skillId, selfProficiency: "4", evidenceProficiency: "", years: "", firstUsed: "", lastUsed: "", verification: "user_confirmed", interest: 2, learningGoal: false, notes: "", version: 0 });
    if (!r.ok) throw new Error(r.message);
  }
  await importMasterResume(db, user.id, parseMasterMarkdown(MD));
  const job = await db.jobPosting.create({
    data: {
      id: `job-${randomUUID()}`, dedupeKey: `t|${randomUUID()}`, company: "Acme Analytics", title: "Data Engineering Intern", jobType: "internship",
      firstDiscoveredAt: new Date(), primarySourceId: "src-company-site", postingUrl: "https://jobs.example.com/acme/123",
      description: "Requirements:\nExperience with Python and PostgreSQL is required.\nPreferred: Kubernetes.",
    },
  });
  const ws = await startWorkspace(db, user.id, job.id, 1, { seedStarterDraft: true });
  if (!ws.ok) throw new Error(ws.message);
  const v1 = await db.resumeArtifact.findFirstOrThrow({ where: { applicationId: ws.value.applicationId } });
  return { user, job, applicationId: ws.value.applicationId, v1 };
}

describe("M14A live review reliability recovery (PostgreSQL)", () => {
  it("LIVE-01: old protocol-1 worker cannot steal a protocol-2 review task; protocol-2 worker completes it cleanly with no duplicate claim", async () => {
    const { user, job, applicationId, v1 } = await seed();
    const fmt = defaultFormat("jakes");
    const fmtKey = formatKey(fmt);
    const enq = await enqueueTask(db, user.id, {
      applicationId,
      task: "alignment",
      provider: "codex",
      payload: { kind: "intel_review", artifactId: v1.id, mode: "professional", format: fmt, formatKey: fmtKey },
      dedupeKey: followUpDedupeKey("resume", v1.id, "professional", null, fmtKey),
    });
    if (!enq.ok) throw new Error(enq.message);

    // Pre-M14 worker (protocol 1) must NOT claim the protocol-2 task.
    const oldClaim = await claimStudioTask(db, "old-worker-pid-41906", 60_000, new Date(), { protocol: 1 });
    expect(oldClaim).toBeNull();
    const fOld: Fake = { calls: [] };
    expect(await processNextStudioTask(db, "old-worker-pid-41906", log, { protocol: 1, buildId: "pre-m13", provider: () => fakeModel(fOld) })).toBe(false);
    expect(fOld.calls).toHaveLength(0);

    // Two concurrent protocol-2 workers racing to claim: exactly ONE succeeds.
    const [c1, c2] = await Promise.all([
      claimStudioTask(db, "worker-a", 60_000, new Date(), { protocol: STUDIO_TASK_PROTOCOL }),
      claimStudioTask(db, "worker-b", 60_000, new Date(), { protocol: STUDIO_TASK_PROTOCOL }),
    ]);
    expect([c1, c2].filter(Boolean)).toHaveLength(1);
    const claimedId = (c1 ?? c2)!;
    expect(claimedId).toBe(enq.value.id);

    // Release lease (simulate restart before execution) so processNextStudioTask executes it cleanly.
    await db.workflowRun.update({ where: { id: claimedId }, data: { status: "queued", leaseOwner: null, leaseExpiresAt: null, attempts: 0 } });
    const fNew: Fake = { calls: [] };
    expect(await processNextStudioTask(db, "worker-m14a", log, { protocol: STUDIO_TASK_PROTOCOL, buildId: "m14a-test", provider: () => fakeModel(fNew) })).toBe(true);
    expect(fNew.calls).toEqual(["review"]);

    const run = await db.workflowRun.findUniqueOrThrow({ where: { id: enq.value.id } });
    expect(run.status).toBe("succeeded");
    expect(run.result).toMatchObject({
      workerProtocol: STUDIO_TASK_PROTOCOL,
      workerBuild: "m14a-test",
      contract: INTEL_REVIEW_CONTRACT,
      formatKey: "jakes",
    });

    const view = (await loadWorkspace(db, user.id, job.id))!.resume!.intel;
    expect(view.state).toBe("current");
    expect(view.overall.score).not.toBeNull();
    expect(view.review?.hiring.score).toBe(80);
    expect(view.run?.status).toBe("succeeded");
    expect(view.run?.workerProtocol).toBe(STUDIO_TASK_PROTOCOL);
    expect(view.runIssue).toBeNull();
  });

  it("LIVE-01: worker crash/restart mid-task reclaims expired lease and completes cleanly", async () => {
    const { user, job, applicationId, v1 } = await seed();
    const fmt = defaultFormat("jakes");
    const enq = await enqueueTask(db, user.id, {
      applicationId, task: "alignment", provider: "codex",
      payload: { kind: "intel_review", artifactId: v1.id, mode: "professional", format: fmt, formatKey: formatKey(fmt) },
      dedupeKey: followUpDedupeKey("resume", v1.id, "professional", null, formatKey(fmt)),
    });
    if (!enq.ok) throw new Error(enq.message);

    // Worker A claims the task, then crashes (lease expires while status="running").
    const claimedId = await claimStudioTask(db, "worker-crashed", 60_000, new Date(), { protocol: STUDIO_TASK_PROTOCOL });
    expect(claimedId).toBe(enq.value.id);
    await db.workflowRun.update({ where: { id: enq.value.id }, data: { leaseExpiresAt: new Date(Date.now() - 60_000) } });

    // Worker B starts up, reclaims the expired lease, and completes the review.
    const f: Fake = { calls: [] };
    expect(await processNextStudioTask(db, "worker-restarted", log, { protocol: STUDIO_TASK_PROTOCOL, buildId: "m14a-restarted", provider: () => fakeModel(f) })).toBe(true);
    const run = await db.workflowRun.findUniqueOrThrow({ where: { id: enq.value.id } });
    expect(run.status).toBe("succeeded");
    expect(run.attempts).toBe(2);
    expect((await loadWorkspace(db, user.id, job.id))!.resume!.intel.state).toBe("current");
  });

  it("LIVE-04: template change mid-run executes the bound snapshot, shows exact format_changed staleness, and switching back reuses cache with 0 AI calls", async () => {
    const { user, job, applicationId, v1 } = await seed();
    const jakes = defaultFormat("jakes");
    await saveApplicationFormat(db, user.id, applicationId, jakes);

    // Enqueue review while format is jakes.
    const enq = await enqueueTask(db, user.id, {
      applicationId, task: "alignment", provider: "codex",
      payload: { kind: "intel_review", artifactId: v1.id, mode: "professional", format: jakes, formatKey: formatKey(jakes) },
      dedupeKey: followUpDedupeKey("resume", v1.id, "professional", null, formatKey(jakes)),
    });
    if (!enq.ok) throw new Error(enq.message);

    // User switches template to modern BEFORE worker runs.
    await saveApplicationFormat(db, user.id, applicationId, defaultFormat("modern"));

    const f: Fake = { calls: [] };
    await processNextStudioTask(db, "worker-m14a", log, { provider: () => fakeModel(f) });
    expect(f.calls).toEqual(["review"]);

    // Under modern, the jakes review is honestly stale with code="format_changed" and exact format names.
    const underModern = (await loadWorkspace(db, user.id, job.id))!.resume!.intel;
    expect(underModern.state).toBe("stale");
    expect(underModern.overall.score).toBeNull();
    expect(underModern.stale?.code).toBe("format_changed");
    expect(underModern.stale?.detail).toContain("jakes");
    expect(underModern.stale?.detail).toContain("modern");

    // Switching back to jakes immediately restores current results from cache with 0 new AI calls.
    await saveApplicationFormat(db, user.id, applicationId, jakes);
    const backToJakes = (await loadWorkspace(db, user.id, job.id))!.resume!.intel;
    expect(backToJakes.state).toBe("current");
    expect(backToJakes.overall.score).not.toBeNull();
    expect(f.calls).toEqual(["review"]);

    // Approved version stays current under its approved format even when application format changes.
    const approved = await approveVersion(db, user.id, { kind: "resume", id: v1.id, acknowledged: [] });
    if (!approved.ok) throw new Error(approved.message);
    await saveApplicationFormat(db, user.id, applicationId, defaultFormat("classic"));
    const afterApproveSwitch = (await loadWorkspace(db, user.id, job.id))!.resume!.intel;
    expect(afterApproveSwitch.state).toBe("current");
  });

  it("LIVE-04: rapid concurrent format saves serialize atomically without clobbering applicationFormats", async () => {
    const { user, applicationId } = await seed();
    const otherAppId = "app-concurrent-other";
    await Promise.all([
      saveApplicationFormat(db, user.id, applicationId, defaultFormat("classic")),
      saveApplicationFormat(db, user.id, otherAppId, { ...defaultFormat("compact"), density: "compact" }),
      saveTemplatePreference(db, user.id, "modern"),
      saveApplicationFormat(db, user.id, applicationId, defaultFormat("modern")),
    ]);
    const row = await db.masterResume.findUniqueOrThrow({ where: { userId: user.id }, select: { letterPreferences: true } });
    const prefs = row.letterPreferences as FormatPreferences;
    expect(prefs.template).toBe("modern");
    expect(prefs.applicationFormats?.[otherAppId]).toMatchObject({ template: "compact", density: "compact" });
    const appFmt = prefs.applicationFormats?.[applicationId] as { template?: string } | undefined;
    expect(["classic", "modern"]).toContain(appFmt?.template);
  });

  it("LIVE-05: cache hit & historical twin reuse succeed with 0 AI calls, and newer incompatible check never obscures valid cached review", async () => {
    const { user, job, applicationId, v1 } = await seed();
    const fmt = defaultFormat("jakes");
    const f: Fake = { calls: [] };

    const enq1 = await enqueueTask(db, user.id, {
      applicationId, task: "alignment", provider: "codex",
      payload: { kind: "intel_review", artifactId: v1.id, mode: "professional", format: fmt, formatKey: formatKey(fmt) },
      dedupeKey: followUpDedupeKey("resume", v1.id, "professional", null, formatKey(fmt)),
    });
    if (!enq1.ok) throw new Error(enq1.message);
    await processNextStudioTask(db, "worker-m14a", log, { provider: () => fakeModel(f) });
    expect(f.calls).toEqual(["review"]);

    // Insert a newer legacy incompatible check row on v1 (simulating an old worker writing later).
    const validCheck = await db.documentCheck.findFirstOrThrow({ where: { artifactId: v1.id, userId: user.id } });
    const legacyResult = structuredClone(validCheck.result as Record<string, unknown>);
    (legacyResult.versions as Record<string, unknown>).prompt = "hiring-review-v1";
    (legacyResult.versions as Record<string, unknown>).template = "classic";
    ((legacyResult.hiring as Record<string, unknown>).rubric as Record<string, unknown>).id = "hiring-review-v1";
    legacyResult.cacheKey = "legacy-incompatible-key";
    await db.documentCheck.create({
      data: {
        userId: user.id, applicationId, artifactKind: "resume", artifactId: v1.id,
        kind: "alignment", provider: providerTag("review", "legacy-incompatible-key"),
        jobDescriptionHash: validCheck.jobDescriptionHash, schemaVersion: INTEL_SCHEMA_VERSION,
        result: legacyResult as object,
        createdAt: new Date(validCheck.createdAt.getTime() + 60_000),
      },
    });

    // Compatible row STILL wins over the newer incompatible row!
    const stillCurrent = (await loadWorkspace(db, user.id, job.id))!.resume!.intel;
    expect(stillCurrent.state).toBe("current");
    expect(stillCurrent.checkId).toBe(validCheck.id);

    // Restore v1 as v2 → review reuses identical content cache with 0 AI calls.
    const restored = await restoreVersion(db, user.id, { kind: "resume", id: v1.id });
    if (!restored.ok) throw new Error(restored.message);
    const enq2 = await enqueueTask(db, user.id, {
      applicationId, task: "alignment", provider: "codex",
      payload: { kind: "intel_review", artifactId: restored.value.id, mode: "professional", format: fmt, formatKey: formatKey(fmt) },
      dedupeKey: followUpDedupeKey("resume", restored.value.id, "professional", null, formatKey(fmt)),
    });
    if (!enq2.ok) throw new Error(enq2.message);
    await processNextStudioTask(db, "worker-m14a", log, { provider: () => fakeModel(f) });
    expect(f.calls).toEqual(["review"]); // 0 new model calls
    const run2 = await db.workflowRun.findUniqueOrThrow({ where: { id: enq2.value.id } });
    expect(run2.result).toMatchObject({ cached: true });
    expect((run2.result as { checkId?: string }).checkId).toBeTruthy();
    const v2View = (await loadWorkspace(db, user.id, job.id))!.resume!.intel;
    expect(v2View.state).toBe("current");
  });

  it("LIVE-06: covers duplicate submissions, cancelled, failed, superseded/skipped, missing result, and cover letter review completion", async () => {
    const { user, job, applicationId, v1 } = await seed();
    const fmt = defaultFormat("jakes");
    const fmtKey = formatKey(fmt);

    // Duplicate submissions return the same open run.
    const dedupeKey = followUpDedupeKey("resume", v1.id, "professional", null, fmtKey);
    const d1 = await enqueueTask(db, user.id, { applicationId, task: "alignment", provider: "codex", payload: { kind: "intel_review", artifactId: v1.id, mode: "professional", format: fmt, formatKey: fmtKey }, dedupeKey });
    const d2 = await enqueueTask(db, user.id, { applicationId, task: "alignment", provider: "codex", payload: { kind: "intel_review", artifactId: v1.id, mode: "professional", format: fmt, formatKey: fmtKey }, dedupeKey });
    if (!d1.ok || !d2.ok) throw new Error("enqueue failed");
    expect(d1.value.existing).toBe(false);
    expect(d2.value.existing).toBe(true);
    expect(d2.value.id).toBe(d1.value.id);

    // Cancel queued run → distinct cancelled state.
    const c = await cancelTask(db, user.id, d1.value.id);
    expect(c.ok).toBe(true);
    const cancelledView = (await loadWorkspace(db, user.id, job.id))!.resume!.intel;
    expect(cancelledView.run?.status).toBe("cancelled");
    expect(cancelledView.state).toBe("missing");

    // Failed review → distinct failed state with error, then retry succeeds.
    const f: Fake = { calls: [], failReview: true };
    const failEnq = await enqueueTask(db, user.id, { applicationId, task: "alignment", provider: "codex", payload: { kind: "intel_review", artifactId: v1.id, mode: "professional", format: fmt, formatKey: fmtKey }, dedupeKey });
    if (!failEnq.ok) throw new Error(failEnq.message);
    await processNextStudioTask(db, "worker-m14a", log, { provider: () => fakeModel(f) });
    const failedView = (await loadWorkspace(db, user.id, job.id))!.resume!.intel;
    expect(failedView.state).toBe("failed");
    expect(failedView.run?.status).toBe("failed");
    expect(failedView.error).toMatch(/outage/);

    // Succeed, apply rec → auto-review queued, then manual edit supersedes auto-review → skipped state.
    f.failReview = false;
    await enqueueTask(db, user.id, { applicationId, task: "alignment", provider: "codex", payload: { kind: "intel_review", artifactId: v1.id, mode: "professional", format: fmt, formatKey: fmtKey }, dedupeKey });
    await processNextStudioTask(db, "worker-m14a", log, { provider: () => fakeModel(f) });
    const v1Ready = (await loadWorkspace(db, user.id, job.id))!.resume!.intel;
    expect(v1Ready.state).toBe("current");
    const rec = v1Ready.review!.recommendations.find((r) => r.autoApplicable)!;
    const ap = await applyResumeRecommendationsAction(db, user.id, { checkId: v1Ready.checkId!, recommendationIds: [rec.id] });
    if (!ap.ok) throw new Error(ap.message);
    const v2 = await db.resumeArtifact.findUniqueOrThrow({ where: { id: ap.value.id } });
    await saveResumeEdit(db, user.id, { parentId: v2.id, content: { ...(v2.content as object), summary: { text: "Manual edit superseding v2 review.", origin: "manual", sourceIds: [] } } });
    await processNextStudioTask(db, "worker-m14a", log, { provider: () => fakeModel(f) });
    const v2Inspect = (await loadWorkspace(db, user.id, job.id, { resume: v2.id }))!.resume!.intel;
    expect(v2Inspect.run?.status).toBe("skipped");
    expect(v2Inspect.run?.skippedReason).toBe("superseded");

    // Missing check row after succeeded run → explicit runIssue, never fabricated score.
    await db.documentCheck.deleteMany({ where: { artifactId: v1.id, provider: { startsWith: "intel:review:" } } });
    const missingView = (await loadWorkspace(db, user.id, job.id, { resume: v1.id }))!.resume!.intel;
    expect(missingView.state).toBe("missing");
    expect(missingView.overall.score).toBeNull();
    expect(missingView.runIssue?.code).toBe("missing_result");

    // Cover letter generation + automatic review completion.
    const clEnq = await enqueueTask(db, user.id, {
      applicationId, task: "cover_letter", provider: "codex",
      payload: { engine: "intel", mode: "professional", options: { tone: "formal", length: "standard", instructions: "" }, resumeVersionId: v1.id },
      dedupeKey: "cover_letter",
    });
    if (!clEnq.ok) throw new Error(clEnq.message);
    while (await processNextStudioTask(db, "worker-m14a", log, { provider: () => fakeModel(f) })) { /* drain */ }
    // Viewing latest résumé (v3) while letter was reviewed against v1 → honestly stale (resume_changed).
    const letterVsLatest = (await loadWorkspace(db, user.id, job.id))!.letter!.intel;
    expect(letterVsLatest.state).toBe("stale");
    expect(letterVsLatest.stale?.code).toBe("resume_changed");
    // Viewing the matched résumé (v1) → current cover letter review with score 80.
    const letterView = (await loadWorkspace(db, user.id, job.id, { resume: v1.id }))!.letter!.intel;
    expect(letterView.state).toBe("current");
    expect(letterView.review?.review.score).toBe(80);
    expect(letterView.run?.status).toBe("succeeded");
  });
});
