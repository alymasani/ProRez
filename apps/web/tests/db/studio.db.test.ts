/**
 * Milestone 6 Application Studio against a real PostgreSQL test database.
 * AI providers are FAKES (no model is called); PDF export uses real headless
 * Chromium and a temporary local object store.
 */
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createLocalStore } from "@/lib/documents/store";
import { readVersion } from "@/lib/documents/service";
import { ensureSkillCatalog } from "@/lib/skills/catalog";
import { saveUserSkill } from "@/lib/skills/service";
import { importMasterResume, loadEvidence, parseMasterMarkdown } from "@/lib/studio/master";
import { extractPdf } from "@/lib/studio/pdf";
import type { StudioProvider, GenerateRequest, GenerateResult } from "@/lib/studio/providers";
import { docxText } from "@/lib/studio/docx";
import {
  applyProposal, approveVersion, cancelTask, enqueueTask, hasGeminiConsent, markSubmitted, saveGeminiConsent, ownedResume, resumeReview, restoreVersion, saveResumeEdit, saveTemplatePreference, startWorkspace, supplementDescription,
} from "@/lib/studio/service";
import { processNextStudioTask } from "@/lib/studio/worker";
import { createTestPrisma, truncateAll } from "./helpers";

process.env.PROREZ_STUDIO_SKIP_PROVIDER_CHECK = "1";
const db = createTestPrisma();
let storeDir = "";
beforeAll(async () => { storeDir = await mkdtemp(path.join(tmpdir(), "prorez-store-")); });
afterAll(async () => { await db.$disconnect(); await rm(storeDir, { recursive: true, force: true }); });
beforeEach(() => truncateAll(db));
const log = () => undefined;

/** A fake provider: returns whatever `respond` builds from the prompt (aliases A1.., E1..). */
function fake(respond: (prompt: string) => unknown, opts: { fail?: string; delayMs?: number } = {}): StudioProvider {
  return {
    name: "fixture", model: "fake",
    async generate<T>(req: GenerateRequest<T>): Promise<GenerateResult<T>> {
      const usage = { provider: "fixture", model: "fake", inputTokens: 0, outputTokens: 0, costUsd: 0, costNote: "" };
      if (opts.delayMs) {
        await new Promise<void>((resolve) => { const t = setTimeout(resolve, opts.delayMs); req.signal?.addEventListener("abort", () => { clearTimeout(t); resolve(); }); });
        if (req.signal?.aborted) return { ok: false, error: "Cancelled.", usage, cancelled: true };
      }
      if (opts.fail) return { ok: false, error: opts.fail, usage };
      const parsed = req.schema.safeParse(respond(req.prompt));
      return parsed.success ? { ok: true, value: parsed.data, usage } : { ok: false, error: "schema", usage };
    },
  };
}
const aliasOf = (prompt: string, text: string) => new RegExp(`(A\\d+): ${text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`).exec(prompt)?.[1] ?? "A0";
const entryAlias = (prompt: string, title: string) => new RegExp(`(E\\d+) \\| \\w+ \\| ${title}`).exec(prompt)?.[1] ?? "E0";

async function seed() {
  const user = await db.appUser.create({ data: { authSubject: randomUUID(), role: "owner", email: `${randomUUID()}@t.test` } });
  await ensureSkillCatalog(db);
  for (const skillId of ["python", "postgresql", "react", "cpp"]) {
    const r = await saveUserSkill(db, user.id, { skillId, selfProficiency: "4", evidenceProficiency: "", years: "", firstUsed: "", lastUsed: "", verification: "user_confirmed", interest: 2, learningGoal: false, notes: "", version: 0 });
    if (!r.ok) throw new Error(r.message);
  }
  const md = `# Sam Rivera\n\n+1 403 555 0100 | [sam@example.com](mailto:sam@example.com) | Calgary, AB | [github.com/sam](https://github.com/sam)\n\n## Education\n\n### Example University — Calgary, AB\n*BSc Software Engineering* | Sep. 2022 – May 2027 (expected)\n\n## Experience\n\n### Software Developer Intern — Northwind Energy\n*Python, PostgreSQL* | Calgary, AB | May 2025 – Aug. 2025\n\n- Cut report generation time from 2 minutes to 15 seconds by rewriting Python ETL jobs\n- Built dashboards on PostgreSQL data used by 3 teams\n  - ⚠ **Verify:** team count\n\n## Projects\n\n### High priority\n\n#### Telemetry Viewer | *C++, React* — Jan. 2024 – Apr. 2024\n\n- Streamed sensor data from a C++ service to a React dashboard\n`;
  const summary = await importMasterResume(db, user.id, parseMasterMarkdown(md));
  const job = await db.jobPosting.create({ data: {
    id: `job-${randomUUID()}`, dedupeKey: `t|${randomUUID()}`, company: "Acme Analytics", title: "Data Engineering Intern", jobType: "internship",
    firstDiscoveredAt: new Date(), primarySourceId: "src-company-site", postingUrl: "https://jobs.example.com/acme/123",
    description: ["About the role: build data pipelines for Acme.", "Requirements:", "Experience with Python and PostgreSQL is required.", "Must be able to build dashboards.", "Preferred: Kubernetes."].join("\n"),
  } });
  return { user, job, summary };
}

async function drain(deps: Parameters<typeof processNextStudioTask>[3]) {
  while (await processNextStudioTask(db, "test-worker", log, { pollCancelMs: 50, ...deps })) { /* drain */ }
}

describe("master résumé import", () => {
  it("creates experiences and accomplishments with verification flags, idempotently and without deleting", async () => {
    const { user, summary } = await seed();
    expect(summary.createdEntries).toHaveLength(3);
    expect(summary.addedBullets).toBe(3);
    const ev = await loadEvidence(db, user.id);
    expect(ev.header).toMatchObject({ name: "Sam Rivera", email: "sam@example.com" });
    const bullets = ev.experiences.flatMap((x) => x.accomplishments);
    expect(bullets.find((b) => b.text.startsWith("Built dashboards"))?.verification).toBe("needs_verification");
    const exp = await db.experience.findFirstOrThrow({ where: { userId: user.id, title: "Software Developer Intern" } });
    expect(exp.achievements).toHaveLength(2); // mirrored for recommendations
    const again = await importMasterResume(db, user.id, parseMasterMarkdown(`# Sam Rivera\n\n## Experience\n\n### Software Developer Intern — Northwind Energy\n\n- Cut report generation time from 2 minutes to 15 seconds by rewriting Python ETL jobs\n`));
    expect(again).toMatchObject({ matchedEntries: 1, addedBullets: 0, createdEntries: [] });
    expect(await db.resumeAccomplishment.count({ where: { userId: user.id } })).toBe(3);
  });
});

describe("workspace, tailoring and approval", () => {
  it("runs the full flow: workspace → AI proposal → per-change decisions → guarded approval → export → submission", async () => {
    const { user, job } = await seed();
    const ws = await startWorkspace(db, user.id, job.id, 1, { seedStarterDraft: true });
    expect(ws.ok).toBe(true);
    if (!ws.ok) return;
    const again = await startWorkspace(db, user.id, job.id, 1, { seedStarterDraft: true });
    expect(again.ok && again.value.applicationId).toBe(ws.value.applicationId);
    const app = await db.application.findUniqueOrThrow({ where: { id: ws.value.applicationId } });
    expect(app).toMatchObject({ userId: user.id, applicationUrl: "https://jobs.example.com/acme/123" });
    const v1 = await db.resumeArtifact.findFirstOrThrow({ where: { applicationId: app.id } });
    expect(v1).toMatchObject({ version: "1", source: "master" });

    // Duplicate requests are deduplicated while the first is open.
    const t1 = await enqueueTask(db, user.id, { applicationId: app.id, task: "tailor_resume", payload: { baseVersionId: v1.id }, dedupeKey: `tailor:${v1.id}` });
    const t2 = await enqueueTask(db, user.id, { applicationId: app.id, task: "tailor_resume", payload: { baseVersionId: v1.id }, dedupeKey: `tailor:${v1.id}` });
    expect(t1.ok && t2.ok && t2.value).toEqual({ id: t1.ok ? t1.value.id : "", existing: true });

    const provider = fake((prompt) => ({
      summary: { text: "Software engineering student who rewrites Python ETL jobs and builds PostgreSQL dashboards.", sources: [aliasOf(prompt, "Cut report"), aliasOf(prompt, "Built dashboards")] },
      order: [entryAlias(prompt, "Software Developer Intern")],
      entries: [{ entry: entryAlias(prompt, "Software Developer Intern"), reason: "Most relevant", bullets: [
        { text: "Rewrote Python ETL jobs, cutting report generation from 2 minutes to 15 seconds", sources: [aliasOf(prompt, "Cut report")] },
        { text: "Built PostgreSQL dashboards used by 3 teams, deployed on Kubernetes", sources: [aliasOf(prompt, "Built dashboards")] },
        { text: "Mentored 12 interns", sources: [aliasOf(prompt, "Streamed sensor")] },
      ] }],
      skills: [{ group: "Languages", items: ["Python", "C++"] }, { group: "Data", items: ["PostgreSQL", "Kubernetes"] }],
      gaps: [{ requirement: "Kubernetes", note: "No evidence" }],
    }));
    await drain({ provider: () => provider });
    const run = await db.workflowRun.findUniqueOrThrow({ where: { id: t1.ok ? t1.value.id : "" } });
    expect(run.status).toBe("succeeded");
    const proposal = (run.result as unknown as { proposal: import("@/lib/studio/proposals").Proposal }).proposal;
    // The bullet citing another experience's evidence is discarded; the Kubernetes claim is flagged.
    expect(proposal.dropped.join()).toContain("another experience");
    const bulletsChange = proposal.changes.find((c) => c.type === "bullets")!;
    expect(bulletsChange.items).toHaveLength(2);
    expect(bulletsChange.issues.some((i) => i.kind === "unsupported_skill")).toBe(true);
    expect(proposal.changes.find((c) => c.type === "exclude")?.title).toContain("Telemetry Viewer");
    expect(proposal.gaps[0].requirement).toBe("Kubernetes");

    // Accept summary and bullets (editing out the unsupported claim), reject the removal and skills.
    const decisions = Object.fromEntries(proposal.changes.map((c) => [c.id, { accept: c.type === "summary" || c.type === "bullets", items: c.type === "bullets" ? [{ accept: true, text: c.items![0].text }, { accept: true, text: "Built PostgreSQL dashboards used by 3 teams" }] : undefined }]));
    const applied = await applyProposal(db, user.id, { runId: run.id, decisions });
    expect(applied.ok).toBe(true);
    const dup = await applyProposal(db, user.id, { runId: run.id, decisions });
    expect(dup.ok).toBe(false);
    const v2 = await ownedResume(db, user.id, applied.ok ? applied.value.id : "");
    expect(v2?.parsed.entries.map((e) => e.title)).toContain("Telemetry Viewer");
    expect(v2?.parsed.entries[0].bullets.map((b) => b.origin)).toEqual(["ai", "manual"]);
    expect(v2?.source).toBe("ai_proposal");

    // Unsupported claim added by hand → approval refused until fixed or individually confirmed.
    const tampered = structuredClone(v2!.parsed);
    tampered.entries[0].bullets.push({ id: "m1", text: "Led a Kubernetes migration for 40 services", sourceIds: [], origin: "manual" });
    const v3 = await saveResumeEdit(db, user.id, { parentId: v2!.id, content: tampered });
    if (!v3.ok) throw new Error(v3.message);
    const refused = await approveVersion(db, user.id, { kind: "resume", id: v3.value.id, acknowledged: [] });
    expect(refused.ok).toBe(false);
    const review = resumeReview((await ownedResume(db, user.id, v3.value.id))!.parsed, await loadEvidence(db, user.id));
    expect(review.blockingIssues.map((i) => i.kind)).toEqual(expect.arrayContaining(["unsupported_skill", "unsupported_number", "needs_verification"]));
    // Undo to v2 instead, and approve after confirming only the "verify" item.
    const restored = await restoreVersion(db, user.id, { kind: "resume", id: v2!.id });
    if (!restored.ok) throw new Error(restored.message);
    const restoredReview = resumeReview((await ownedResume(db, user.id, restored.value.id))!.parsed, await loadEvidence(db, user.id));
    expect(restoredReview.blockingIssues.map((i) => i.kind)).toEqual(["needs_verification", "needs_verification"]);
    const approved = await approveVersion(db, user.id, { kind: "resume", id: restored.value.id, acknowledged: restoredReview.blockingIssues.map((i) => i.id) });
    expect(approved.ok).toBe(true);
    const approvedRow = await db.resumeArtifact.findUniqueOrThrow({ where: { id: restored.value.id } });
    expect((approvedRow.approval as { confirmed: unknown[] }).confirmed).toHaveLength(2);

    // Versions are immutable in the database.
    await expect(db.resumeArtifact.update({ where: { id: restored.value.id }, data: { content: { kind: "resume" } } })).rejects.toThrow(/immutable/);
    await expect(db.resumeArtifact.update({ where: { id: restored.value.id }, data: { approvedAt: null } })).rejects.toThrow(/approved/);

    // Export (real Chromium) → stored PDF + DOCX with passing checks.
    const ex = await enqueueTask(db, user.id, { applicationId: app.id, task: "export", payload: { artifactKind: "resume", artifactId: restored.value.id }, dedupeKey: `export:${restored.value.id}` });
    const store = createLocalStore(storeDir);
    await drain({ store });
    const exRun = await db.workflowRun.findUniqueOrThrow({ where: { id: ex.ok ? ex.value.id : "" } });
    expect(exRun.errorMessage).toBeNull();
    expect(exRun.status).toBe("succeeded");
    const exports = (exRun.result as { exports: { format: string; versionId: string }[] }).exports;
    const pdf = await readVersion(db, store, { userId: user.id, versionId: exports.find((e) => e.format === "pdf")!.versionId });
    const info = await extractPdf(pdf!.bytes);
    expect(info.pages).toBe(1);
    expect(info.text).toContain("Rewrote Python ETL jobs");
    expect(pdf!.filename).toBe("Sam_Rivera_Resume_Acme_Analytics.pdf");
    const docx = await readVersion(db, store, { userId: user.id, versionId: exports.find((e) => e.format === "docx")!.versionId });
    expect(docxText(docx!.bytes)).toContain("Rewrote Python ETL jobs");
    // Another account cannot read the exported file.
    const other = await db.appUser.create({ data: { authSubject: randomUUID(), role: "owner" } });
    expect(await readVersion(db, store, { userId: other.id, versionId: exports[0].versionId })).toBeNull();

    // Manual submission pins the exact approved version; repeat submissions are refused; history is immutable.
    const today = new Date().toISOString().slice(0, 10);
    const notApproved = await markSubmitted(db, user.id, { applicationId: app.id, resumeId: v2!.id, coverLetterId: null, submittedOn: today, today, applicationUrl: null, requisitionId: "REQ-9", note: null });
    expect(notApproved.ok).toBe(false);
    const sub = await markSubmitted(db, user.id, { applicationId: app.id, resumeId: restored.value.id, coverLetterId: null, submittedOn: today, today, applicationUrl: null, requisitionId: "REQ-9", note: "Applied on portal" });
    expect(sub.ok).toBe(true);
    const repeat = await markSubmitted(db, user.id, { applicationId: app.id, resumeId: restored.value.id, coverLetterId: null, submittedOn: today, today, applicationUrl: null, requisitionId: null, note: null });
    expect(repeat.ok).toBe(false);
    const submitted = await db.application.findUniqueOrThrow({ where: { id: app.id } });
    expect(submitted).toMatchObject({ submissionStatus: "submitted", submittedResumeId: restored.value.id, requisitionId: "REQ-9" });
    await expect(db.application.update({ where: { id: app.id }, data: { submittedResumeId: v2!.id } })).rejects.toThrow(/cannot be changed/);
    await expect(db.resumeArtifact.delete({ where: { id: restored.value.id } })).rejects.toThrow();
    const events = await db.applicationEvent.findMany({ where: { applicationId: app.id }, orderBy: { occurredAt: "asc" } });
    expect(events.map((e) => e.type)).toEqual(expect.arrayContaining(["created", "submission_recorded", "artifact_linked", "preparation_status_changed"]));
    // Later edits create new versions; the submitted one is unchanged.
    const later = await saveResumeEdit(db, user.id, { parentId: restored.value.id, content: { ...restored.ok && (await ownedResume(db, user.id, restored.value.id))!.parsed, summary: { text: "Changed later.", sourceIds: [], origin: "manual" } } });
    expect(later.ok && later.value.id).not.toBe(restored.value.id);
    expect((await db.resumeArtifact.findUniqueOrThrow({ where: { id: restored.value.id } })).contentHash).toBe(approvedRow.contentHash);
  }, 90_000);

  it("generates, regenerates a paragraph in, approves and exports a cover letter", async () => {
    const { user, job } = await seed();
    const ws = await startWorkspace(db, user.id, job.id, 1, { seedStarterDraft: true });
    if (!ws.ok) throw new Error(ws.message);
    const letterProvider = fake((prompt) => prompt.includes("Rewrite only paragraph")
      ? { text: "At Northwind Energy I rewrote Python ETL jobs and cut report generation from 2 minutes to 15 seconds, which is the kind of pipeline work this role describes.", sources: [aliasOf(prompt, "Cut report")] }
      : { paragraphs: [
        { text: "I am applying for the Data Engineering Intern role at Acme Analytics. My recent internship work in Python and PostgreSQL maps closely to the pipelines this team builds.", sources: [aliasOf(prompt, "Cut report")] },
        { text: "At Northwind Energy I cut report generation time from 2 minutes to 15 seconds by rewriting Python ETL jobs.", sources: [aliasOf(prompt, "Cut report")] },
        { text: "Thank you for considering my application. I would welcome the chance to discuss the role.", sources: [] },
      ] });
    const t = await enqueueTask(db, user.id, { applicationId: ws.value.applicationId, task: "cover_letter", payload: { options: { tone: "formal", length: "short", instructions: "Keep it plain." } }, dedupeKey: "letter" });
    expect(t.ok).toBe(true);
    await drain({ provider: () => letterProvider });
    const letter = await db.coverLetterArtifact.findFirstOrThrow({ where: { applicationId: ws.value.applicationId } });
    expect(letter.source).toBe("ai");
    expect((await db.masterResume.findUniqueOrThrow({ where: { userId: user.id } })).letterPreferences).toMatchObject({ instructions: "Keep it plain." });
    await enqueueTask(db, user.id, { applicationId: ws.value.applicationId, task: "regenerate_paragraph", payload: { letterVersionId: letter.id, index: 1 }, dedupeKey: "p1" });
    await drain({ provider: () => letterProvider });
    const v2 = await db.coverLetterArtifact.findFirstOrThrow({ where: { applicationId: ws.value.applicationId, version: "2" } });
    expect(v2).toMatchObject({ source: "ai_paragraph", parentId: letter.id });
    const approved = await approveVersion(db, user.id, { kind: "cover_letter", id: v2.id, acknowledged: [] });
    expect(approved.ok).toBe(true);
    await enqueueTask(db, user.id, { applicationId: ws.value.applicationId, task: "export", payload: { artifactKind: "cover_letter", artifactId: v2.id }, dedupeKey: "x" });
    await drain({ store: createLocalStore(storeDir) });
    const exRun = await db.workflowRun.findFirstOrThrow({ where: { applicationId: ws.value.applicationId, task: "export" } });
    expect(exRun.status).toBe("succeeded");
    // The template choice merges into the saved preferences, and each template gets its own files.
    await saveTemplatePreference(db, user.id, "classic");
    expect((await db.masterResume.findUniqueOrThrow({ where: { userId: user.id } })).letterPreferences).toMatchObject({ instructions: "Keep it plain.", template: "classic" });
    expect((await loadEvidence(db, user.id)).letterPreferences.template).toBe("classic");
    // M13D: the approved version keeps the format it was approved with (Jake's): a plain export is a cache hit.
    await enqueueTask(db, user.id, { applicationId: ws.value.applicationId, task: "export", payload: { artifactKind: "cover_letter", artifactId: v2.id }, dedupeKey: "x:approved" });
    await drain({ store: createLocalStore(storeDir) });
    expect((await db.workflowRun.findFirstOrThrow({ where: { applicationId: ws.value.applicationId, dedupeKey: "x:approved" } })).summary).toBe("Already exported.");
    // Another format only on the owner's explicit request; each format gets its own files.
    await enqueueTask(db, user.id, { applicationId: ws.value.applicationId, task: "export", payload: { artifactKind: "cover_letter", artifactId: v2.id, useCurrentFormat: true }, dedupeKey: "x:classic" });
    await drain({ store: createLocalStore(storeDir) });
    const files = await db.careerDocumentVersion.findMany({ where: { document: { userId: user.id }, structuredContent: { path: ["artifactId"], equals: v2.id } }, select: { structuredContent: true } });
    expect(files.map((f) => (f.structuredContent as { template: string }).template).sort()).toEqual(["classic", "classic", "jakes", "jakes"]);
    await enqueueTask(db, user.id, { applicationId: ws.value.applicationId, task: "export", payload: { artifactKind: "cover_letter", artifactId: v2.id, useCurrentFormat: true }, dedupeKey: "x:classic2" });
    await drain({ store: createLocalStore(storeDir) });
    const again = await db.workflowRun.findFirstOrThrow({ where: { applicationId: ws.value.applicationId, dedupeKey: "x:classic2" } });
    expect(again.summary).toBe("Already exported.");
  }, 60_000);
});

describe("failures, cancellation, isolation and incomplete descriptions", () => {
  it("a failing provider leaves existing versions untouched; cancellation stops a running task", async () => {
    const { user, job } = await seed();
    const ws = await startWorkspace(db, user.id, job.id, 1, { seedStarterDraft: true });
    if (!ws.ok) throw new Error(ws.message);
    const v1 = await db.resumeArtifact.findFirstOrThrow({ where: { applicationId: ws.value.applicationId } });
    await enqueueTask(db, user.id, { applicationId: ws.value.applicationId, task: "tailor_resume", payload: { baseVersionId: v1.id }, dedupeKey: "a" });
    await drain({ provider: () => fake(() => ({}), { fail: "Claude Code CLI not found." }) });
    const failed = await db.workflowRun.findFirstOrThrow({ where: { dedupeKey: "a" } });
    expect(failed).toMatchObject({ status: "failed", errorMessage: "Claude Code CLI not found." });
    expect(await db.resumeArtifact.count({ where: { applicationId: ws.value.applicationId } })).toBe(1);
    expect((await db.application.findUniqueOrThrow({ where: { id: ws.value.applicationId } })).preparationStatus).toBe("failed");

    // Malformed output is rejected by schema validation.
    await enqueueTask(db, user.id, { applicationId: ws.value.applicationId, task: "tailor_resume", payload: { baseVersionId: v1.id }, dedupeKey: "b" });
    await drain({ provider: () => fake(() => ({ nonsense: true })) });
    expect((await db.workflowRun.findFirstOrThrow({ where: { dedupeKey: "b" } })).status).toBe("failed");

    // Cancel a queued task; cancel a running one.
    const q = await enqueueTask(db, user.id, { applicationId: ws.value.applicationId, task: "tailor_resume", payload: { baseVersionId: v1.id }, dedupeKey: "c" });
    expect((await cancelTask(db, user.id, q.ok ? q.value.id : "")).ok).toBe(true);
    expect((await db.workflowRun.findFirstOrThrow({ where: { dedupeKey: "c" } })).status).toBe("cancelled");
    const r = await enqueueTask(db, user.id, { applicationId: ws.value.applicationId, task: "tailor_resume", payload: { baseVersionId: v1.id }, dedupeKey: "d" });
    const running = processNextStudioTask(db, "w", log, { provider: () => fake(() => ({}), { delayMs: 5000 }), pollCancelMs: 50 });
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect((await cancelTask(db, user.id, r.ok ? r.value.id : "")).ok).toBe(true);
    await running;
    expect((await db.workflowRun.findFirstOrThrow({ where: { dedupeKey: "d" } })).status).toBe("cancelled");
    expect(await db.resumeArtifact.count({ where: { applicationId: ws.value.applicationId } })).toBe(1);
  }, 30_000);

  it("rejects cross-account access to workspaces, versions and tasks", async () => {
    const { user, job } = await seed();
    const ws = await startWorkspace(db, user.id, job.id, 1, { seedStarterDraft: true });
    if (!ws.ok) throw new Error(ws.message);
    const v1 = await db.resumeArtifact.findFirstOrThrow({ where: { applicationId: ws.value.applicationId } });
    const other = await db.appUser.create({ data: { authSubject: randomUUID(), role: "owner" } });
    await db.experience.create({ data: { userId: other.id, kind: "employment", title: "Other" } });
    expect((await startWorkspace(db, other.id, job.id)).ok).toBe(false);
    expect(await ownedResume(db, other.id, v1.id)).toBeNull();
    expect((await enqueueTask(db, other.id, { applicationId: ws.value.applicationId, task: "export", payload: {}, dedupeKey: "x" })).ok).toBe(false);
    expect((await approveVersion(db, other.id, { kind: "resume", id: v1.id, acknowledged: [] })).ok).toBe(false);
    expect((await saveResumeEdit(db, other.id, { parentId: v1.id, content: {} })).ok).toBe(false);
    expect((await markSubmitted(db, other.id, { applicationId: ws.value.applicationId, resumeId: v1.id, coverLetterId: null, submittedOn: "2026-11-30", today: "2026-11-30", applicationUrl: null, requisitionId: null, note: null })).ok).toBe(false);
    const t = await enqueueTask(db, user.id, { applicationId: ws.value.applicationId, task: "export", payload: {}, dedupeKey: "y" });
    expect((await cancelTask(db, other.id, t.ok ? t.value.id : "")).ok).toBe(false);
  });

  it("refuses to export an unapproved version, and supplements an incomplete description as a snapshot", async () => {
    const { user, job } = await seed();
    await db.jobPosting.update({ where: { id: job.id }, data: { description: "Short." } });
    const ws = await startWorkspace(db, user.id, job.id, 1, { seedStarterDraft: true });
    if (!ws.ok) throw new Error(ws.message);
    const v1 = await db.resumeArtifact.findFirstOrThrow({ where: { applicationId: ws.value.applicationId } });
    await enqueueTask(db, user.id, { applicationId: ws.value.applicationId, task: "export", payload: { artifactKind: "resume", artifactId: v1.id }, dedupeKey: "e" });
    await drain({ store: createLocalStore(storeDir) });
    expect((await db.workflowRun.findFirstOrThrow({ where: { dedupeKey: "e" } })).errorMessage).toContain("Approve");
    const posting = await db.jobPosting.findUniqueOrThrow({ where: { id: job.id } });
    expect((await supplementDescription(db, user.id, { jobId: job.id, description: "too short", expectedVersion: posting.version })).ok).toBe(false);
    const full = "Responsibilities: build pipelines in Python. Qualifications: PostgreSQL experience required; dashboards preferred. ".repeat(3);
    expect((await supplementDescription(db, user.id, { jobId: job.id, description: full, expectedVersion: posting.version })).ok).toBe(true);
    expect((await supplementDescription(db, user.id, { jobId: job.id, description: full, expectedVersion: posting.version })).ok).toBe(false); // stale version
    expect(await db.jobDescriptionSnapshot.count({ where: { jobId: job.id, source: "manual_edit" } })).toBe(1);
  }, 30_000);
});

describe("Gemini consent and routed usage", () => {
  it("refuses Gemini until the owner consents, re-checks consent in the worker, and records every routed attempt", async () => {
    const { user, job } = await seed();
    const started = await startWorkspace(db, user.id, job.id, 1, { seedStarterDraft: true });
    if (!started.ok) throw new Error(started.message);
    const app = await db.application.findFirstOrThrow({ where: { id: started.value.applicationId } });
    const v1 = await db.resumeArtifact.findFirstOrThrow({ where: { applicationId: app.id } });
    const task = (dedupeKey: string) => enqueueTask(db, user.id, { applicationId: app.id, task: "tailor_resume", provider: "auto", payload: { baseVersionId: v1.id }, dedupeKey });

    const refused = await task("t1");
    expect(refused).toMatchObject({ ok: false });
    if (!refused.ok) expect(refused.message).toMatch(/consent/);
    expect(await db.workflowRun.count({ where: { applicationId: app.id } })).toBe(0);

    await saveTemplatePreference(db, user.id, "modern");
    await saveGeminiConsent(db, user.id, true);
    expect(await hasGeminiConsent(db, user.id)).toBe(true);
    expect((await loadEvidence(db, user.id)).letterPreferences.template).toBe("modern"); // other preferences kept

    // A routed provider: Gemini hit its daily quota, Luna answered. Both attempts go to the ledger.
    let sent = 0;
    const routed: StudioProvider = {
      name: "auto", model: "gemini-3.8-flash", internalRetries: true,
      async generate<T>(req: GenerateRequest<T>): Promise<GenerateResult<T>> {
        sent++;
        const attempt = (provider: string, model: string, ok: boolean) => ({ provider, model, inputTokens: 100, outputTokens: 20, costUsd: 0, costNote: "", ok, route: provider });
        const value = req.schema.parse({ summary: null, order: [], entries: [], skills: null, gaps: [] });
        return { ok: true, value, usage: { ...attempt("codex", "gpt-6-luna", true), attempts: [attempt("gemini", "gemini-3.8-flash", false), attempt("codex", "gpt-6-luna", true)], routing: { selected: "codex", model: "gpt-6-luna", reason: "fallback #1", fallbackReason: "Gemini gemini-3.8-flash: daily quota used up" } } };
      },
    };
    expect((await task("t2")).ok).toBe(true);
    await drain({ provider: () => routed });
    const run = await db.workflowRun.findFirstOrThrow({ where: { applicationId: app.id, dedupeKey: "t2" } });
    expect(run.status).toBe("succeeded");
    expect(run.summary).toMatch(/via Codex CLI gpt-6-luna; fallback because Gemini gemini-3\.8-flash: daily quota used up/);
    const ledger = await db.projectAiUsage.findMany({ where: { userId: user.id }, orderBy: { createdAt: "asc" } });
    expect(ledger.map((l) => `${l.provider}:${l.model}`)).toEqual(["gemini:gemini-3.8-flash", "codex:gpt-6-luna"]);

    // Consent withdrawn after queueing: the worker sends nothing.
    expect((await task("t3")).ok).toBe(true);
    await saveGeminiConsent(db, user.id, false);
    expect(await hasGeminiConsent(db, user.id)).toBe(false);
    await drain({ provider: () => routed });
    const blocked = await db.workflowRun.findFirstOrThrow({ where: { applicationId: app.id, dedupeKey: "t3" } });
    expect(blocked.status).toBe("failed");
    expect(blocked.errorMessage).toMatch(/consent was withdrawn/);
    expect(sent).toBe(1);
  }, 30_000);
});

describe("Luna plans, Gemini writes", () => {
  it("sends the planner no final-writing task, gives the writer the plan with the same aliases, and keeps the plan for review", async () => {
    const { user, job } = await seed();
    await saveGeminiConsent(db, user.id, true);
    const started = await startWorkspace(db, user.id, job.id, 1, { seedStarterDraft: true });
    if (!started.ok) throw new Error(started.message);
    const app = await db.application.findFirstOrThrow({ where: { id: started.value.applicationId } });
    const v1 = await db.resumeArtifact.findFirstOrThrow({ where: { applicationId: app.id } });
    const prompts: Record<string, string> = {};
    const planner = fake((prompt) => {
      prompts.plan = prompt;
      const e = entryAlias(prompt, "Software Developer Intern");
      return { order: [], edits: [{ target: e, action: "rewrite", directive: "Lead with the 2 minutes to 15 seconds result; name Python ETL.", evidence: [aliasOf(prompt, "Cut report generation time")] }], gaps: [{ requirement: "Kubernetes", note: "No evidence." }] };
    });
    const writer = fake((prompt) => {
      prompts.write = prompt;
      const e = entryAlias(prompt, "Software Developer Intern");
      return { summary: null, order: [], entries: [{ entry: e, bullets: [{ text: "Rewrote Python ETL jobs, cutting report generation from 2 minutes to 15 seconds", sources: [aliasOf(prompt, "Cut report generation time")] }], reason: "Plan item 1" }], skills: null, gaps: [] };
    });
    const r = await enqueueTask(db, user.id, { applicationId: app.id, task: "tailor_resume", provider: "plan", payload: { baseVersionId: v1.id }, dedupeKey: "plan1" });
    expect(r.ok).toBe(true);
    await drain({ provider: (name) => (name === "codex" ? planner : writer) });
    const run = await db.workflowRun.findFirstOrThrow({ where: { applicationId: app.id, dedupeKey: "plan1" } });
    expect(run.status).toBe("succeeded");
    expect(run.summary).toMatch(/Planned by GPT-6 Luna/);
    expect(prompts.plan).toMatch(/Do NOT write the final text/);
    expect(prompts.write).toMatch(/<edit_plan>[\s\S]*Lead with the 2 minutes to 15 seconds result/);
    // Both calls saw the same alias for the same entry.
    expect(entryAlias(prompts.plan, "Software Developer Intern")).toBe(entryAlias(prompts.write, "Software Developer Intern"));
    const result = run.result as { proposal: { changes: { type: string; items?: { text: string }[] }[]; gaps: { requirement: string }[] }; plan: { edits: { target: string }[] } };
    expect(result.plan.edits[0].target).toMatch(/Software Developer Intern — Northwind Energy/);
    expect(result.proposal.changes.some((c) => c.type === "bullets" && c.items?.[0].text.includes("15 seconds"))).toBe(true);
    expect(result.proposal.gaps.map((g) => g.requirement)).toContain("Kubernetes");
  }, 30_000);

  it("reports a planning failure without calling the writer", async () => {
    const { user, job } = await seed();
    await saveGeminiConsent(db, user.id, true);
    const started = await startWorkspace(db, user.id, job.id, 1, { seedStarterDraft: true });
    if (!started.ok) throw new Error(started.message);
    const v1 = await db.resumeArtifact.findFirstOrThrow({ where: { applicationId: started.value.applicationId } });
    let wrote = 0;
    const writer = fake(() => { wrote++; return {}; });
    await enqueueTask(db, user.id, { applicationId: started.value.applicationId, task: "tailor_resume", provider: "plan", payload: { baseVersionId: v1.id }, dedupeKey: "plan2" });
    await drain({ provider: (name) => (name === "codex" ? fake(() => ({}), { fail: "Codex not signed in" }) : writer) });
    const run = await db.workflowRun.findFirstOrThrow({ where: { dedupeKey: "plan2" } });
    expect(run.status).toBe("failed");
    expect(run.errorMessage).toMatch(/GPT-6 Luna could not plan the changes: Codex not signed in/);
    expect(wrote).toBe(0);
  }, 30_000);
});

describe("GPT-6 Luna recommended fixes", () => {
  it("reviews a version with Luna once (cached), and Improve with AI hands the fix to the writer without re-planning", async () => {
    const { user, job } = await seed();
    await saveGeminiConsent(db, user.id, true);
    const started = await startWorkspace(db, user.id, job.id, 1, { seedStarterDraft: true });
    if (!started.ok) throw new Error(started.message);
    const appId = started.value.applicationId;
    const v1 = await db.resumeArtifact.findFirstOrThrow({ where: { applicationId: appId } });
    const asked: string[] = [];
    let reviewPrompt = "";
    const luna = fake((prompt) => {
      reviewPrompt = prompt;
      return { recommendations: [{ title: "Lead with the ETL speed-up", severity: "high", target: entryAlias(prompt, "Software Developer Intern"), problem: "The strongest metric is buried.", fix: "Open with the 2 minutes to 15 seconds result.", evidence: [aliasOf(prompt, "Cut report generation time")] }], gaps: [{ requirement: "Kubernetes", note: "Not in evidence." }] };
    });
    let writerPrompt = "";
    const writer = fake((prompt) => {
      writerPrompt = prompt;
      return { summary: null, order: [], entries: [{ entry: entryAlias(prompt, "Software Developer Intern"), bullets: [{ text: "Cut report generation from 2 minutes to 15 seconds by rewriting Python ETL jobs", sources: [aliasOf(prompt, "Cut report generation time")] }], reason: "Luna fix" }], skills: null, gaps: [] };
    });
    const deps = { provider: (name: string) => { asked.push(name); return name === "codex" ? luna : writer; } };

    const first = await enqueueTask(db, user.id, { applicationId: appId, task: "alignment", provider: "codex", payload: { kind: "recommendations", artifactId: v1.id, findings: ["Writing quality: few metrics"] }, dedupeKey: `recommend:${v1.id}` });
    expect(first.ok).toBe(true);
    await drain(deps as never);
    expect(asked).toEqual(["codex"]);
    expect(reviewPrompt).toMatch(/<automatic_checks>\n- Writing quality: few metrics/);
    const check = await db.documentCheck.findFirstOrThrow({ where: { artifactId: v1.id, kind: "alignment", provider: "luna-review" } });
    const stored = check.result as { recommendations: { key: string; scope: string; fix: string; planItem: unknown }[]; gaps: unknown[] };
    expect(stored.recommendations).toHaveLength(1);
    expect(stored.recommendations[0].scope).toMatch(/^entry:/);
    expect(stored.gaps).toHaveLength(1);

    // Same version again: served from the cache, Luna is not called.
    await enqueueTask(db, user.id, { applicationId: appId, task: "alignment", provider: "codex", payload: { kind: "recommendations", artifactId: v1.id }, dedupeKey: `recommend:${v1.id}` });
    await drain(deps as never);
    expect(asked).toEqual(["codex"]);

    // Improve with AI on the card: provider "plan" + the stored plan item → only the writer runs.
    const card = stored.recommendations[0];
    await enqueueTask(db, user.id, { applicationId: appId, task: "regenerate_section", provider: "plan", payload: { baseVersionId: v1.id, scope: card.scope, instruction: card.fix, fixKey: card.key, planItems: [card.planItem] }, dedupeKey: "fix1" });
    await drain(deps as never);
    expect(asked).toEqual(["codex", "plan"]);
    expect(writerPrompt).toMatch(/<edit_plan>[\s\S]*Open with the 2 minutes to 15 seconds result/);
    const run = await db.workflowRun.findFirstOrThrow({ where: { dedupeKey: "fix1" } });
    expect(run.status).toBe("succeeded");
    expect((run.result as { proposal: { changes: unknown[] } }).proposal.changes.length).toBeGreaterThan(0);
  }, 30_000);
});
