/**
 * M12A/B/F against a real PostgreSQL test database: every AI mutation path
 * schedules exactly one review of the version it creates (in the same
 * transaction), the review is version-bound, superseded automatic reviews make
 * no model call, comparisons appear only after the new review completes, and
 * apply-time revalidation, idempotency, revert and failure handling hold.
 * Model providers are FAKES; page measurement uses real headless Chromium.
 */
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createLocalStore } from "@/lib/documents/store";
import { readVersion } from "@/lib/documents/service";
import { extractPdf } from "@/lib/studio/pdf";
import { measurePdfLayout } from "@/lib/studio/pdf-layout";
import { ensureSkillCatalog } from "@/lib/skills/catalog";
import { saveUserSkill } from "@/lib/skills/service";
import { importMasterResume, parseMasterMarkdown } from "@/lib/studio/master";
import type { GenerateRequest, GenerateResult, StudioProvider } from "@/lib/studio/providers";
import { applyProposal, approveVersion, enqueueTask, ownedLetter, ownedResume, restoreVersion, saveResumeEdit, startWorkspace } from "@/lib/studio/service";
import { processNextStudioTask } from "@/lib/studio/worker";
import { loadWorkspace } from "@/lib/studio/load";
import { HIRING_CATEGORIES, LETTER_CATEGORIES } from "@/lib/intelligence/config";
import { applyLetterRecommendationsAction, applyResumeRecommendationsAction, revertResumeRecommendationAction } from "@/lib/intelligence/service";
import { createTestPrisma, truncateAll } from "./helpers";

process.env.PROREZ_STUDIO_SKIP_PROVIDER_CHECK = "1";
// These suites count model calls exactly and predate M13: they run with the deterministic ATS
// (a supported setting). The contextual ATS call path is covered by m13-contextual.db.test.ts.
process.env.PROREZ_INTEL_CONTEXTUAL_ATS = "0";
const db = createTestPrisma();
let storeDir = "";
beforeAll(async () => { storeDir = await mkdtemp(path.join(tmpdir(), "prorez-m12-store-")); });
afterAll(async () => { await db.$disconnect(); await rm(storeDir, { recursive: true, force: true }); });
beforeEach(() => truncateAll(db));
const log = () => undefined;

interface Fake { calls: string[]; failReview?: boolean; level?: number; letterLevel?: number }
/** One fake model for every operation, routed by the system prompt. */
function fakeModel(f: Fake): StudioProvider {
  return {
    name: "codex", model: "gpt-6.2-sol",
    async generate<T>(req: GenerateRequest<T>): Promise<GenerateResult<T>> {
      const usage = { provider: "codex", model: "gpt-6.2-sol", inputTokens: 100, outputTokens: 50, costUsd: 0, costNote: "fake" };
      const a = (start: string) => new RegExp(`(A\\d+): ${start}`).exec(req.prompt)?.[1] ?? "A0";
      let out: unknown;
      if (req.system.startsWith("You are reviewing a résumé")) {
        f.calls.push("review");
        if (f.failReview) return { ok: false, error: "provider outage", usage };
        const loc = (start: string) => new RegExp(`\\[(X\\d+\\.\\d+)\\] ${start}`).exec(req.prompt)?.[1] ?? "X0.0";
        out = {
          categories: Object.fromEntries(HIRING_CATEGORIES.map((k) => [k, { level: f.level ?? 3, rationale: "adequate", locators: [] }])),
          assessment: "Relevant intern experience.", strengths: [], weaknesses: [], underrepresented: [], uncertainty: "Fake reviewer.",
          recommendations: [
            { title: "Lead with the ETL speed-up", issueType: "weak_bullet", priority: "high", explanation: "Method and result first.", improves: ["impact"], action: null, tradeoffs: null, confirmations: [],
              operations: [{ op: "replace_bullet", target: loc("Cut report"), targets: [], text: "Rewrote Python ETL jobs, cutting report generation from 2 minutes to 15 seconds", sources: [a("Cut report")], bullets: [], skills: [] }] },
            { title: "Name the dashboard users", issueType: "weak_bullet", priority: "medium", explanation: "Say who used it.", improves: ["impact"], action: null, tradeoffs: null, confirmations: [],
              operations: [{ op: "replace_bullet", target: loc("Built dashboards"), targets: [], text: "Built PostgreSQL-backed dashboards used by 3 teams", sources: [a("Built dashboards")], bullets: [], skills: [] }] },
          ],
        };
      } else if (req.system.startsWith("You are an experienced technical résumé writer")) {
        f.calls.push("generate");
        const e = /(E\d+) \| employment/.exec(req.prompt)?.[1] ?? "E0";
        out = { summary: null, order: [e], skills: null, gaps: [], strategy: { roleFocus: "Data pipelines", lead: [], excluded: [], spacePlan: "All evidence", risks: [] },
          entries: [{ entry: e, reason: "core", bullets: [
            { text: "Rewrote Python ETL jobs, cutting report generation from 2 minutes to 15 seconds", sources: [a("Cut report")] },
            { text: "Built dashboards on PostgreSQL data used by 3 teams", sources: [a("Built dashboards")] }] }] };
      } else if (req.system.startsWith("You write a cover letter")) {
        f.calls.push("letter");
        out = { paragraphs: [{ text: "I am applying for the Data Engineering Intern role at Acme Analytics because the work centres on Python and PostgreSQL pipelines.", sources: [] }, { text: "At Northwind Energy I rewrote Python ETL jobs so that reports finished in 15 seconds instead of 2 minutes.", sources: [a("Cut report")] }], motivationQuestions: [] };
      } else if (req.system.startsWith("You review a cover letter")) {
        f.calls.push("letter-review");
        out = { categories: Object.fromEntries(LETTER_CATEGORIES.map((k) => [k, { level: f.letterLevel ?? 3, rationale: "ok" }])), assessment: "Adequate.", issues: [], uncertainty: "Fake.",
          recommendations: [{ title: "Name the pipeline method", priority: "high", level: "paragraph", explanation: "Say how the speed-up was achieved.", action: null, confirmations: [],
            operations: [{ op: "replace_paragraph", target: "P2", targets: [], text: "At Northwind Energy I rewrote the Python ETL jobs behind our reports, cutting generation from 2 minutes to 15 seconds.", sources: [a("Cut report")] }] }] };
      } else {
        f.calls.push("other");
        out = {};
      }
      const parsed = req.schema.safeParse(out);
      return parsed.success ? { ok: true, value: parsed.data, usage } : { ok: false, error: `schema: ${parsed.error.message.slice(0, 300)}`, usage };
    },
  };
}

const MD = (extra = "") => `# Sam Rivera\n\n+1 403 555 0100 | [sam@example.com](mailto:sam@example.com) | Calgary, AB\n\n## Education\n\n### Example University — Calgary, AB\n*BSc Software Engineering* | Sep. 2022 – May 2027 (expected)\n\n## Experience\n\n### Software Developer Intern — Northwind Energy\n*Python, PostgreSQL* | Calgary, AB | May 2025 – Aug. 2025\n\n- Cut report generation time from 2 minutes to 15 seconds by rewriting Python ETL jobs\n- Built dashboards on PostgreSQL data used by 3 teams\n${extra}`;

async function seed() {
  const user = await db.appUser.create({ data: { authSubject: randomUUID(), role: "owner", email: `${randomUUID()}@t.test` } });
  await ensureSkillCatalog(db);
  for (const skillId of ["python", "postgresql"]) {
    const r = await saveUserSkill(db, user.id, { skillId, selfProficiency: "4", evidenceProficiency: "", years: "", firstUsed: "", lastUsed: "", verification: "user_confirmed", interest: 2, learningGoal: false, notes: "", version: 0 });
    if (!r.ok) throw new Error(r.message);
  }
  await importMasterResume(db, user.id, parseMasterMarkdown(MD()));
  const job = await db.jobPosting.create({ data: {
    id: `job-${randomUUID()}`, dedupeKey: `t|${randomUUID()}`, company: "Acme Analytics", title: "Data Engineering Intern", jobType: "internship",
    firstDiscoveredAt: new Date(), primarySourceId: "src-company-site", postingUrl: "https://jobs.example.com/acme/123",
    description: ["Requirements:", "Experience with Python and PostgreSQL is required.", "Preferred: Kubernetes."].join("\n"),
  } });
  const ws = await startWorkspace(db, user.id, job.id, 1, { seedStarterDraft: true });
  if (!ws.ok) throw new Error(ws.message);
  const v1 = await db.resumeArtifact.findFirstOrThrow({ where: { applicationId: ws.value.applicationId } });
  return { user, job, applicationId: ws.value.applicationId, v1 };
}

const drain = async (f: Fake) => { while (await processNextStudioTask(db, "test-worker", log, { pollCancelMs: 50, provider: () => fakeModel(f), store: createLocalStore(storeDir) })) { /* drain */ } };
/** Export the version through the worker and return the stored PDF's text, pages and measured utilization. */
async function exportPdf(userId: string, applicationId: string, kind: "resume" | "cover_letter", artifactId: string, f: Fake) {
  const t = await enqueueTask(db, userId, { applicationId, task: "export", payload: { artifactKind: kind, artifactId }, dedupeKey: `export:${artifactId}` });
  if (!t.ok) throw new Error(t.message);
  await drain(f);
  const run = await db.workflowRun.findUniqueOrThrow({ where: { id: t.value.id } });
  expect(run.status, run.errorMessage ?? "").toBe("succeeded");
  const pdfFile = (run.result as { exports: { format: string; versionId: string }[] }).exports.find((e) => e.format === "pdf")!;
  const file = await readVersion(db, createLocalStore(storeDir), { userId, versionId: pdfFile.versionId });
  const bytes = new Uint8Array((file as unknown as { bytes: Uint8Array }).bytes);
  return { info: await extractPdf(bytes), layout: await measurePdfLayout(bytes, { template: "jakes", kind }) };
}
async function manualReview(userId: string, applicationId: string, artifactId: string, f: Fake) {
  const t = await enqueueTask(db, userId, { applicationId, task: "alignment", provider: "codex", payload: { kind: "intel_review", artifactId, mode: "professional" }, dedupeKey: `intel_review:${artifactId}:professional` });
  if (!t.ok) throw new Error(t.message);
  await drain(f);
}
const openReviews = (applicationId: string) => db.workflowRun.findMany({ where: { applicationId, task: "alignment", status: { in: ["queued", "running"] } } });

describe("M12A: automatic post-edit review", () => {
  it("apply → one review queued in the same transaction → comparison after it completes; repeat submits are idempotent", async () => {
    const { user, job, applicationId, v1 } = await seed();
    const f: Fake = { calls: [] };
    await manualReview(user.id, applicationId, v1.id, f);
    const intel = (await loadWorkspace(db, user.id, job.id))!.resume!.intel;
    expect(intel.comparison).toBeNull();
    const ids = intel.review!.recommendations.filter((r) => r.autoApplicable && r.title !== "Use the free space").map((r) => r.id).slice(0, 2);
    expect(ids).toHaveLength(2);

    // Double click: both submissions together create ONE version and ONE review.
    const [a, b] = await Promise.all([
      applyResumeRecommendationsAction(db, user.id, { checkId: intel.checkId!, recommendationIds: ids }),
      applyResumeRecommendationsAction(db, user.id, { checkId: intel.checkId!, recommendationIds: [...ids].reverse() }),
    ]);
    expect(a.ok && b.ok).toBe(true);
    if (!a.ok || !b.ok) return;
    expect(a.value.id).toBe(b.value.id);
    expect(await db.resumeArtifact.count({ where: { applicationId } })).toBe(2);
    const queued = await openReviews(applicationId);
    expect(queued).toHaveLength(1);
    expect(queued[0].payload).toMatchObject({ kind: "intel_review", artifactId: a.value.id, auto: true, trigger: "applied_recommendations", previousCheckId: intel.checkId });
    expect([a.value.review, b.value.review].some((r) => r?.scheduled)).toBe(true);

    // Before the review runs: pending, nothing claimed.
    const pending = (await loadWorkspace(db, user.id, job.id))!.resume!.intel;
    expect(pending.state).toBe("running");
    expect(pending.autoReview?.trigger).toBe("applied_recommendations");
    expect(pending.comparison?.pending).toBeTruthy();
    expect(pending.comparison?.scores.every((s) => s.d.verdict === "pending")).toBe(true);

    await drain(f);
    expect(f.calls.filter((c) => c === "review")).toHaveLength(2);
    const done = (await loadWorkspace(db, user.id, job.id))!.resume!.intel;
    expect(done.state).toBe("current");
    expect(done.overall.score).not.toBeNull();
    expect(done.comparison).toMatchObject({ pending: null, caveats: [], applied: expect.arrayContaining(["Lead with the ETL speed-up", "Name the dashboard users"]) });
    expect(done.comparison!.baseline.versionId).toBe(v1.id);
    expect(done.comparison!.scores.find((s) => s.key === "hiring")!.d.verdict).toBe("unchanged");
    expect(done.comparison!.factual.after).not.toBeNull();
  });

  it("accepting an AI proposal schedules one review and records what was applied", async () => {
    const { user, job, applicationId, v1 } = await seed();
    const f: Fake = { calls: [] };
    const t = await enqueueTask(db, user.id, { applicationId, task: "tailor_resume", provider: "codex", payload: { engine: "intel", mode: "professional", baseVersionId: v1.id, scope: "all" }, dedupeKey: `intel_generate:${v1.id}:professional` });
    if (!t.ok) throw new Error(t.message);
    await drain(f);
    expect(f.calls).toEqual(["generate"]);
    const run = await db.workflowRun.findUniqueOrThrow({ where: { id: t.value.id } });
    expect(run.status).toBe("succeeded");
    const proposal = (run.result as { proposal: { changes: { id: string }[] }; intel: { correction: { kind: string | null } } });
    expect(proposal.proposal.changes.length).toBeGreaterThan(0);
    const applied = await applyProposal(db, user.id, { runId: run.id, decisions: Object.fromEntries(proposal.proposal.changes.map((c) => [c.id, { accept: true }])) });
    if (!applied.ok) throw new Error(applied.message);
    if (applied.value.unchanged) return; // fake output may equal the base; nothing to review
    expect(applied.value.review).toMatchObject({ scheduled: true });
    expect((await openReviews(applicationId))[0].payload).toMatchObject({ artifactId: applied.value.id, auto: true, trigger: "proposal_accepted" });
    const view = (await loadWorkspace(db, user.id, job.id))!.resume!.intel;
    expect(view.applied?.fromVersionId).toBe(v1.id);
    await drain(f);
    expect(f.calls).toEqual(["generate", "review"]);
  });

  it("skips a superseded automatic review without a model call; manual edits only mark reviews stale", async () => {
    const { user, job, applicationId, v1 } = await seed();
    const f: Fake = { calls: [] };
    await manualReview(user.id, applicationId, v1.id, f);
    const intel = (await loadWorkspace(db, user.id, job.id))!.resume!.intel;
    const rec = intel.review!.recommendations.find((r) => r.title === "Lead with the ETL speed-up")!;
    const ap = await applyResumeRecommendationsAction(db, user.id, { checkId: intel.checkId!, recommendationIds: [rec.id] });
    if (!ap.ok) throw new Error(ap.message);
    // The owner edits again before the worker picks the review up.
    const v2 = (await ownedResume(db, user.id, ap.value.id))!;
    const edit = await saveResumeEdit(db, user.id, { parentId: v2.id, content: { ...v2.parsed, summary: { ...v2.parsed.summary, text: "Software engineering student building Python data pipelines.", origin: "manual", sourceIds: [] } } });
    if (!edit.ok) throw new Error(edit.message);
    expect(await openReviews(applicationId)).toHaveLength(1); // the manual edit queued nothing
    await drain(f);
    expect(f.calls.filter((c) => c === "review")).toHaveLength(1); // only the first, manual review
    const skipped = await db.workflowRun.findFirstOrThrow({ where: { applicationId, task: "alignment", payload: { path: ["auto"], equals: true } } });
    expect(skipped.status).toBe("succeeded");
    expect(skipped.result).toMatchObject({ skipped: "superseded" });
    const view = (await loadWorkspace(db, user.id, job.id))!.resume!.intel;
    expect(view.state).toBe("stale");
    expect(view.review).toBeNull();
  });

  it("keeps the saved version when its review fails, and a retry succeeds", async () => {
    const { user, job, applicationId, v1 } = await seed();
    const f: Fake = { calls: [] };
    await manualReview(user.id, applicationId, v1.id, f);
    const intel = (await loadWorkspace(db, user.id, job.id))!.resume!.intel;
    const rec = intel.review!.recommendations.find((r) => r.title === "Lead with the ETL speed-up")!;
    const ap = await applyResumeRecommendationsAction(db, user.id, { checkId: intel.checkId!, recommendationIds: [rec.id] });
    if (!ap.ok) throw new Error(ap.message);
    f.failReview = true;
    await drain(f);
    const failed = (await loadWorkspace(db, user.id, job.id))!.resume!;
    expect(failed.row.id).toBe(ap.value.id);
    expect(failed.intel.state).toBe("failed");
    expect(failed.intel.error).toMatch(/outage/);
    f.failReview = false;
    await manualReview(user.id, applicationId, ap.value.id, f);
    expect((await loadWorkspace(db, user.id, job.id))!.resume!.intel.state).toBe("current");
  });
});

describe("M12B/F: revalidation, revert, restore reuse", () => {
  it("refuses to apply a review after the master records changed", async () => {
    const { user, applicationId, v1, job } = await seed();
    const f: Fake = { calls: [] };
    await manualReview(user.id, applicationId, v1.id, f);
    const intel = (await loadWorkspace(db, user.id, job.id))!.resume!.intel;
    await importMasterResume(db, user.id, parseMasterMarkdown(MD("- Automated nightly data quality checks\n")));
    const r = await applyResumeRecommendationsAction(db, user.id, { checkId: intel.checkId!, recommendationIds: [intel.review!.recommendations[0].id] });
    expect(r.ok).toBe(false);
    if (!r.ok) { expect(r.code).toBe("version_conflict"); expect(r.message).toMatch(/master résumé changed/); }
    expect(await db.resumeArtifact.count({ where: { applicationId } })).toBe(1);
  });

  it("reverts one change of a batch without touching the other, only while unedited; restore reuses the identical review", async () => {
    const { user, job, applicationId, v1 } = await seed();
    const f: Fake = { calls: [] };
    await manualReview(user.id, applicationId, v1.id, f);
    const intel = (await loadWorkspace(db, user.id, job.id))!.resume!.intel;
    const ids = ["Lead with the ETL speed-up", "Name the dashboard users"].map((t) => intel.review!.recommendations.find((r) => r.title === t)!.id);
    const ap = await applyResumeRecommendationsAction(db, user.id, { checkId: intel.checkId!, recommendationIds: ids });
    if (!ap.ok) throw new Error(ap.message);
    const rv = await revertResumeRecommendationAction(db, user.id, { versionId: ap.value.id, recommendationId: ids[1] });
    if (!rv.ok) throw new Error(rv.message);
    const v3 = (await ownedResume(db, user.id, rv.value.id))!;
    const texts = v3.parsed.entries.flatMap((e) => e.bullets.map((b) => b.text));
    expect(texts).toContain("Rewrote Python ETL jobs, cutting report generation from 2 minutes to 15 seconds");
    expect(texts).toContain("Built dashboards on PostgreSQL data used by 3 teams");
    // v2 is no longer newest: reverting there could undo later edits.
    const late = await revertResumeRecommendationAction(db, user.id, { versionId: ap.value.id, recommendationId: ids[0] });
    expect(late.ok).toBe(false);
    if (!late.ok) expect(late.code).toBe("version_conflict");

    // Undo to v1 (identical content): its review is reused for the restored version, no model call.
    const restored = await restoreVersion(db, user.id, { kind: "resume", id: v1.id });
    if (!restored.ok) throw new Error(restored.message);
    const before = f.calls.length;
    await drain(f); // the auto review of v2 is superseded; nothing for v3 (manual) or the restore
    await manualReview(user.id, applicationId, restored.value.id, f);
    expect(f.calls.length).toBe(before);
    const view = (await loadWorkspace(db, user.id, job.id))!.resume!.intel;
    expect(view.state).toBe("current");
    expect(view.review!.versions.document).toBe(restored.value.id);
    expect(view.review!.recommendations.every((r) => r.documentId === restored.value.id)).toBe(true);
  });
});

describe("M12A: cover letters", () => {
  it("AI letter generation queues one letter review of the new version; it is version-bound", async () => {
    const { user, job, applicationId, v1 } = await seed();
    const f: Fake = { calls: [] };
    const t = await enqueueTask(db, user.id, { applicationId, task: "cover_letter", provider: "codex", payload: { engine: "intel", mode: "professional", options: { tone: "formal", length: "standard", instructions: "" }, resumeVersionId: v1.id }, dedupeKey: "cover_letter" });
    if (!t.ok) throw new Error(t.message);
    await drain(f);
    expect(f.calls).toEqual(["letter", "letter-review"]);
    const letter = await db.coverLetterArtifact.findFirstOrThrow({ where: { applicationId } });
    const reviewRun = await db.workflowRun.findFirstOrThrow({ where: { applicationId, task: "alignment" } });
    expect(reviewRun.payload).toMatchObject({ kind: "intel_letter_review", artifactId: letter.id, auto: true, trigger: "letter_generation", resumeVersionId: v1.id });
    const view = (await loadWorkspace(db, user.id, job.id))!.letter!.intel;
    expect(view.state).toBe("current");
    expect(view.review!.factual).toBeDefined();
  });

  it("never shows one user's workspace or reviews to another", async () => {
    const { user, job, applicationId, v1 } = await seed();
    await manualReview(user.id, applicationId, v1.id, { calls: [] });
    const other = await db.appUser.create({ data: { authSubject: randomUUID(), role: "owner", email: `${randomUUID()}@t.test` } });
    const intel = (await loadWorkspace(db, user.id, job.id))!.resume!.intel;
    expect((await loadWorkspace(db, other.id, job.id))?.app ?? null).toBeNull();
    const r = await revertResumeRecommendationAction(db, other.id, { versionId: v1.id, recommendationId: intel.review!.recommendations[0].id });
    expect(r.ok).toBe(false);
  });
});

describe("M12J: end-to-end acceptance (fake models, real PostgreSQL, real Chromium PDFs)", () => {
  it("résumé: generate → render → review → apply → automatic re-review → compare → revert/restore → approve → export a verified PDF", async () => {
    const { user, job, applicationId, v1 } = await seed();
    const f: Fake = { calls: [], level: 3 };
    // Generate (intel pipeline: measured render inside) and accept the proposal → v2 + one automatic review.
    const gen = await enqueueTask(db, user.id, { applicationId, task: "tailor_resume", provider: "codex", payload: { engine: "intel", mode: "professional", baseVersionId: v1.id, scope: "all" }, dedupeKey: `intel_generate:${v1.id}:professional` });
    if (!gen.ok) throw new Error(gen.message);
    await drain(f);
    const run = await db.workflowRun.findUniqueOrThrow({ where: { id: gen.value.id } });
    const result = run.result as { proposal: { changes: { id: string }[] }; intel: { pages: { basis: string; fillBasis: string }; correction: { status: string } } };
    expect(result.intel.pages.basis).toBe("measured");
    expect(result.intel.pages.fillBasis).toBe("measured");
    const accepted = await applyProposal(db, user.id, { runId: run.id, decisions: Object.fromEntries(result.proposal.changes.map((c) => [c.id, { accept: true }])) });
    if (!accepted.ok || accepted.value.unchanged) throw new Error("proposal produced no version");
    expect(accepted.value.review).toMatchObject({ scheduled: true });
    await drain(f);
    expect(f.calls).toEqual(["generate", "review"]);
    const v2view = (await loadWorkspace(db, user.id, job.id))!.resume!;
    expect(v2view.row.id).toBe(accepted.value.id);
    expect(v2view.intel.state).toBe("current");
    expect(v2view.intel.autoReview).toBeNull(); // shown only while queued, running or failed
    expect((await db.workflowRun.findFirstOrThrow({ where: { applicationId, task: "alignment" } })).payload).toMatchObject({ artifactId: accepted.value.id, auto: true, trigger: "proposal_accepted" });
    expect(v2view.intel.pages.fillBasis).toBe("measured");

    // Apply a reviewer recommendation → v3; the next review scores higher (fake level 3 → 4).
    const rec = v2view.intel.review!.recommendations.find((r) => r.title === "Name the dashboard users" && r.autoApplicable)!;
    expect(rec).toBeDefined();
    f.level = 4;
    const ap = await applyResumeRecommendationsAction(db, user.id, { checkId: v2view.intel.checkId!, recommendationIds: [rec.id] });
    if (!ap.ok) throw new Error(ap.message);
    expect(ap.value.review).toMatchObject({ scheduled: true });
    await drain(f);
    expect(f.calls).toEqual(["generate", "review", "review"]);
    const v3view = (await loadWorkspace(db, user.id, job.id))!.resume!.intel;
    expect(v3view.comparison).toMatchObject({ pending: null, caveats: [], applied: ["Name the dashboard users"] });
    expect(v3view.comparison!.baseline.versionId).toBe(accepted.value.id);
    const hiring = v3view.comparison!.scores.find((s) => s.key === "hiring")!.d;
    expect(hiring).toMatchObject({ before: 60, after: 80, delta: 20, verdict: "improved" });
    expect(v3view.comparison!.scores.find((s) => s.key === "ats")!.d.verdict).toBe("unchanged");

    // Revert the single change (no model call), then restore v3 as the newest version: its review is reused.
    const rv = await revertResumeRecommendationAction(db, user.id, { versionId: ap.value.id, recommendationId: rec.id });
    if (!rv.ok) throw new Error(rv.message);
    expect((await ownedResume(db, user.id, rv.value.id))!.parsed.entries.flatMap((e) => e.bullets.map((b) => b.text))).not.toContain("Built PostgreSQL-backed dashboards used by 3 teams");
    const restored = await restoreVersion(db, user.id, { kind: "resume", id: ap.value.id });
    if (!restored.ok) throw new Error(restored.message);
    await manualReview(user.id, applicationId, restored.value.id, f);
    expect(f.calls.filter((c) => c === "review")).toHaveLength(2);
    const final = (await loadWorkspace(db, user.id, job.id))!.resume!;
    expect(final.row.id).toBe(restored.value.id);
    expect(final.intel.state).toBe("current");

    // Approve and export; the stored PDF is one page, contains the applied bullet and is measured.
    const approved = await approveVersion(db, user.id, { kind: "resume", id: restored.value.id, acknowledged: [] });
    if (!approved.ok) throw new Error(approved.message);
    const pdf = await exportPdf(user.id, applicationId, "resume", restored.value.id, f);
    expect(pdf.info.pages).toBe(1);
    expect(pdf.info.text.replace(/\s+/g, " ")).toContain("Built PostgreSQL-backed dashboards used by 3 teams");
    expect(pdf.layout.basis).toBe("measured_pdf");
    expect(pdf.layout.lastPageUtilization).toBeGreaterThan(0.1);
    expect(pdf.layout.clippedItems).toBe(0);
  }, 120_000);

  it("cover letter: generate → automatic review → apply → automatic re-review → compare → undo → approve → export a verified PDF", async () => {
    const { user, job, applicationId, v1 } = await seed();
    const f: Fake = { calls: [], letterLevel: 3 };
    const t = await enqueueTask(db, user.id, { applicationId, task: "cover_letter", provider: "codex", payload: { engine: "intel", mode: "professional", options: { tone: "formal", length: "standard", instructions: "" }, resumeVersionId: v1.id }, dedupeKey: "cover_letter" });
    if (!t.ok) throw new Error(t.message);
    await drain(f);
    expect(f.calls).toEqual(["letter", "letter-review"]);
    const first = (await loadWorkspace(db, user.id, job.id))!.letter!;
    expect(first.intel.state).toBe("current");
    const rec = first.intel.review!.recommendations.find((r) => r.title === "Name the pipeline method")!;
    expect(rec).toBeDefined();

    f.letterLevel = 4;
    const ap = await applyLetterRecommendationsAction(db, user.id, { checkId: first.intel.checkId!, recommendationIds: [rec.id] });
    if (!ap.ok) throw new Error(ap.message);
    expect(ap.value.review).toMatchObject({ scheduled: true });
    await drain(f);
    expect(f.calls).toEqual(["letter", "letter-review", "letter-review"]);
    const second = (await loadWorkspace(db, user.id, job.id))!.letter!;
    expect(second.row.id).toBe(ap.value.id);
    expect(second.intel.comparison).toMatchObject({ pending: null, applied: ["Name the pipeline method"] });
    expect(second.intel.comparison!.scores[0].d).toMatchObject({ before: 60, after: 80, verdict: "improved" });

    // Undo (restore the first letter), approve and export.
    const undo = await restoreVersion(db, user.id, { kind: "cover_letter", id: first.row.id });
    if (!undo.ok) throw new Error(undo.message);
    expect((await ownedLetter(db, user.id, undo.value.id))!.parsed.paragraphs.map((p) => p.text).join(" ")).not.toContain("rewrote the Python ETL jobs behind our reports");
    const approved = await approveVersion(db, user.id, { kind: "cover_letter", id: undo.value.id, acknowledged: [] });
    if (!approved.ok) throw new Error(approved.message);
    const pdf = await exportPdf(user.id, applicationId, "cover_letter", undo.value.id, f);
    expect(pdf.info.pages).toBe(1);
    expect(pdf.info.text.replace(/\s+/g, " ")).toContain("Acme Analytics");
    expect(pdf.layout.clippedItems).toBe(0);
  }, 120_000);
});
