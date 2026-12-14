/**
 * M19 Telegram Quick Apply on PostgreSQL: the real Telegram update handler, outbox, Studio worker and package
 * coordinator, with a mocked Telegram API and scripted model providers (0 model calls, nothing sent).
 */
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createLocalStore } from "@/lib/documents/store";
import { scriptedProvider } from "@/lib/benchmark/cross-role";
import { freshResumeOutputSchema } from "@/lib/intelligence/fresh-generation";
import { letterGenerateOutputSchema, letterReviewOutputSchema, letterReviewOutputSchemaV2 } from "@/lib/intelligence/prompts";
import { LETTER_CATEGORIES } from "@/lib/intelligence/config";
import { scriptedCritique, type CritiqueCallKind } from "@/lib/intelligence/test-critique";
import { importMasterResume, parseMasterMarkdown } from "@/lib/studio/master";
import type { GenerateRequest, GenerateResult, StudioProvider } from "@/lib/studio/providers";
import { saveResumeEdit } from "@/lib/studio/service";
import { processNextStudioTask } from "@/lib/studio/worker";
import { TelegramError, type InlineKeyboard, type TelegramApi, type TelegramUpdate } from "@/lib/telegram/api";
import { handleTelegramUpdate } from "@/lib/telegram/commands";
import { deliverNotifications } from "@/lib/telegram/outbox";
import { quickApplyDeliveryHooks } from "@/lib/telegram/worker";
import { callbackSecret, packageCallback, planCallback, startCallback, type PackageAction } from "@/lib/quick-apply/callbacks";
import { answerQuickApplyCallback, runPackageCoordinator } from "@/lib/quick-apply/telegram";
import { advancePackage, approvePackage, claimPackages, requestPackage } from "@/lib/quick-apply/service";
import { createTestPrisma, truncateAll } from "./helpers";
import { recordTelegram, type MessageRecorder } from "@/lib/telegram/recorder";

const db = createTestPrisma();
const log = () => undefined;
const storeDir = mkdtempSync(join(tmpdir(), "prorez-m19-db-"));
const now = () => new Date();

const MD = `# Sam Rivera

+1 403 555 0100 | [sam@example.com](mailto:sam@example.com) | Calgary, AB

## Education

### Example University — Calgary, AB
*BSc Software Engineering* | Sep. 2022 – May 2027
- GPA 3.92/4.00

## Experience

### Data & Software Intern — Northwind Energy
*Python, PostgreSQL* | Calgary, AB | May 2025 – Aug. 2025
- Cut daily ETL pipeline runtime from 42 minutes to 4 minutes across 12M telemetry rows using Python and PostgreSQL partitioning
- Authored 18 incremental data models with automated schema tests serving 4 operations teams
- Built batch ingestion jobs processing 80 GB/day of smart-meter readings with zero missed SLAs

## Projects

### Technical Projects

#### Campus Transit Ingestion Pipeline — Personal Project | Python, PostgreSQL — Jan. 2025 – Apr. 2025
- Designed a streaming GTFS-RT ingestion pipeline in Python and PostgreSQL processing 250k bus positions/day with 99.8% uptime
- Wrote an alerting service that flags stale feeds within 30 seconds
`;

type Call = "generate" | "letter" | "letter_review" | CritiqueCallKind;
interface State { calls: Call[]; fail?: (k: Call) => boolean }
const usage = { provider: "codex" as const, model: "gpt-6.2-sol", inputTokens: 1000, outputTokens: 200, costUsd: 0, costNote: "scripted" };

function model(state: State): StudioProvider {
  const gen = scriptedProvider().provider;
  return {
    name: "codex", model: "gpt-6.2-sol",
    async generate<T>(req: GenerateRequest<T>): Promise<GenerateResult<T>> {
      const s = req.schema as unknown;
      if (s === freshResumeOutputSchema) {
        state.calls.push("generate");
        if (state.fail?.("generate")) return { ok: false, error: "scripted generation failure", usage };
        return gen.generate(req);
      }
      if (s === letterGenerateOutputSchema) {
        state.calls.push("letter");
        if (state.fail?.("letter")) return { ok: false, error: "Codex usage limit reached; try again later (scripted)", usage };
        const aliases = [...new Set([...req.prompt.matchAll(/\b(A\d+)\b/g)].map((m) => m[1]))].slice(0, 3);
        const value = { paragraphs: [
          { text: "This internship centres on dependable data pipelines, which is the core of the work in my record.", sources: aliases.slice(0, 1) },
          { text: "At Northwind Energy I worked on the ingestion jobs and data models that the operations teams relied on every day.", sources: aliases.slice(0, 2) },
          { text: "I would welcome the chance to discuss how that experience applies to your team's pipelines.", sources: [] },
        ], motivationQuestions: [] };
        return { ok: true, value: req.schema.parse(value) as T, usage };
      }
      if (s === letterReviewOutputSchema || s === letterReviewOutputSchemaV2) {
        state.calls.push("letter_review");
        if (state.fail?.("letter_review")) return { ok: false, error: "scripted letter review failure", usage };
        const value = { categories: Object.fromEntries(LETTER_CATEGORIES.map((c) => [c, { level: 4, rationale: "Clear." }])), assessment: "Solid.", issues: [], uncertainty: "", recommendations: [], factualReview: [] };
        return { ok: true, value: req.schema.parse(value) as T, usage };
      }
      const crit = scriptedCritique({ fail: state.fail as never });
      const r = await crit.provider.generate(req);
      state.calls.push(crit.calls[0]);
      return r;
    },
  };
}
const drain = async (state: State) => { while (await processNextStudioTask(db, "m19-worker", log, { pollCancelMs: 50, provider: () => model(state), store: createLocalStore(storeDir) })) { /* drain */ } };

function mockApi() {
  return {
    updates: vi.fn(), getMe: vi.fn(), answerCallback: vi.fn().mockResolvedValue(undefined),
    send: vi.fn().mockImplementation(async () => BigInt(7000 + Math.floor(Math.random() * 1000))),
    edit: vi.fn().mockResolvedValue(undefined), sendDocument: vi.fn().mockResolvedValue(BigInt(9001)),
  } satisfies TelegramApi;
}
const fakeRenderer = async () => ({ render: async () => new TextEncoder().encode("%PDF-1.7 scripted"), close: async () => undefined });

const ENV = {
  PROREZ_INTEL_GENERATOR: "direct-v2.1", PROREZ_INTEL_REVIEW_ENGINE: "v3", PROREZ_INTEL_CRITIQUE: "separate",
  PROREZ_QUICK_APPLY: "on", PROREZ_QUICK_APPLY_SECRET: "m19-db-test-secret-0123456789", PROREZ_PUBLIC_URL: "https://prorez.example.com",
  PROREZ_STUDIO_SKIP_PROVIDER_CHECK: "1", PROREZ_INTEL_CORRECTIVE_PASSES: "0", // as in production
} as const;
let saved: Record<string, string | undefined> = {};
const setEnv = (e: Record<string, string>) => { for (const [k, v] of Object.entries(e)) { if (!(k in saved)) saved[k] = process.env[k]; process.env[k] = v; } };
const secret = () => callbackSecret()!;

let updateSeq = 1000;
const CHAT = 50;
async function tap(api: TelegramApi, data: string, opts: { chat?: number; from?: number; type?: string; updateId?: number; messageId?: number } = {}) {
  const update: TelegramUpdate = { update_id: opts.updateId ?? ++updateSeq, callback_query: { id: `cb-${randomUUID()}`, from: { id: opts.from ?? CHAT }, message: { message_id: opts.messageId ?? 1, chat: { id: opts.chat ?? CHAT, type: opts.type ?? "private" } }, data } };
  const r = await handleTelegramUpdate(db, update, now());
  if (r && "quickApply" in r && r.quickApply) return answerQuickApplyCallback(db, api, r.quickApply, update.update_id);
  return r === null ? "(duplicate update ignored)" : "(not a quick-apply callback)";
}
const pkgTap = async (api: TelegramApi, action: PackageAction, pkgId?: string, revision?: number, messageId?: number) => {
  const p = await db.applicationPackage.findFirstOrThrow({ where: pkgId ? { id: pkgId } : {}, orderBy: { createdAt: "desc" } });
  return tap(api, packageCallback(action, p.id, revision ?? p.revision, secret()), { messageId: messageId ?? (p.progressMessageId !== null ? Number(p.progressMessageId) : undefined) });
};
const deliver = (api: TelegramApi) => deliverNotifications(db, api, "m19-delivery", now(), undefined, { ...quickApplyDeliveryHooks(db), renderDocument: async (row) => {
  const { parseDocumentRef, renderPackageDocument } = await import("@/lib/quick-apply/documents");
  const ref = parseDocumentRef(row.payload);
  return ref ? renderPackageDocument(db, row.userId, ref, fakeRenderer) : { ok: false, reason: "bad" };
} });
const coordinate = (api: TelegramApi | null) => runPackageCoordinator(db, "m19-coordinator", api, now());
/** Worker + coordinator until nothing moves (what the background process does every few seconds). */
async function settle(api: TelegramApi, state: State) {
  for (let i = 0; i < 8; i++) { await drain(state); await coordinate(api); await deliver(api); }
}

async function seed(opts: { description?: string; withTelegram?: boolean; owner?: boolean } = {}) {
  const user = await db.appUser.create({ data: { authSubject: randomUUID(), role: opts.owner === false ? "viewer" : "owner" } });
  await importMasterResume(db, user.id, parseMasterMarkdown(MD));
  if (opts.withTelegram !== false) await db.telegramConnection.create({ data: { userId: user.id, chatId: BigInt(CHAT), telegramUserId: BigInt(CHAT), linkedAt: now() } });
  const job = await db.jobPosting.create({ data: {
    id: `job-${randomUUID()}`, dedupeKey: `m19|${randomUUID()}`, company: "Rivian", title: "Data Engineering Intern", jobType: "internship", firstDiscoveredAt: now(),
    primarySourceId: "src-company-site", postingUrl: "https://jobs.example.com/m19",
    description: opts.description ?? "Build scalable ETL pipelines.\nRequired:\n- Python and PostgreSQL\nPreferred: React.\nYou must be legally eligible to work in Canada. Please include a cover letter.",
  } });
  const alert = await db.notificationOutbox.create({ data: { userId: user.id, type: "job_alert_best", dedupeKey: `alert:${job.id}`, jobId: job.id, payload: { text: "New match", jobIds: [job.id] }, status: "sent", sentAt: now() } });
  return { user, job, alert };
}
const replies = async () => (await db.notificationOutbox.findMany({ where: { type: { in: ["command_reply", "package_progress", "package_ready"] } }, orderBy: { createdAt: "asc" } })).map((r) => ({ type: r.type, text: (r.payload as { text: string }).text, keyboard: (r.payload as { keyboard?: { inline_keyboard: { text: string; callback_data?: string }[][] } }).keyboard }));

beforeEach(async () => { saved = {}; setEnv(ENV); await truncateAll(db); });
afterEach(() => { for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; } });
afterAll(async () => { await db.$disconnect(); rmSync(storeDir, { recursive: true, force: true }); });

describe("M19 Quick Apply", () => {
  it("K3: alert → plan → start → generation → critique → letter → ready → PDFs → approve → employer handoff → submission", async () => {
    const { user, job, alert } = await seed();
    const api = mockApi();
    const state: State = { calls: [] };

    // Plan: what will happen, eligibility quotes, no model call, nothing created.
    expect(await tap(api, planCallback(alert.id))).toBe("Here's what Quick Apply will do.");
    let r = await replies();
    expect(r.at(-1)!.text).toMatch(/What happens if you start/);
    expect(r.at(-1)!.text).toMatch(/Work authorization: “.*legally eligible to work in Canada/);
    expect(r.at(-1)!.text).toMatch(/The posting asks for a cover letter/);
    expect(r.at(-1)!.keyboard!.inline_keyboard[0][0].text).toBe("★ Résumé + cover letter");
    expect(await db.applicationPackage.count()).toBe(0);
    expect(state.calls).toEqual([]);

    // Start, then double-tap and a replayed update: one package, one résumé task, one progress message.
    const startData = startCallback(alert.id, true, false);
    expect(await tap(api, startData, { updateId: 5001 })).toMatch(/^Started/);
    expect(await tap(api, startData, { updateId: 5001 })).toBe("(duplicate update ignored)");
    expect(await tap(api, startData)).toMatch(/Already prepared or in progress/);
    expect(await db.applicationPackage.count()).toBe(1);
    expect(await db.workflowRun.count({ where: { task: "tailor_resume" } })).toBe(1);
    const app = await db.application.findFirstOrThrow({ where: { jobId: job.id } });
    expect(app).toMatchObject({ userId: user.id, submissionStatus: "not_submitted" });
    await deliver(api);
    const progress = await db.notificationOutbox.findFirstOrThrow({ where: { type: "package_progress" } });
    expect(progress.status).toBe("sent");
    expect((await db.applicationPackage.findFirstOrThrow()).progressMessageId).toBe(progress.telegramMessageId);

    // Background: generation, automatic critique, letter for that résumé, letter review.
    await settle(api, state);
    expect(state.calls.filter((c) => c === "generate")).toHaveLength(1);
    expect(state.calls).toEqual(expect.arrayContaining(["generate", "ats", "hm", "letter", "letter_review"]));
    expect(state.calls.indexOf("letter")).toBeGreaterThan(state.calls.indexOf("generate"));
    let pkg = await db.applicationPackage.findFirstOrThrow();
    expect(pkg.status).toBe("review_ready");
    expect(pkg.resumeId).toBeTruthy();
    expect(pkg.coverLetterId).toBeTruthy();
    const letter = await db.coverLetterArtifact.findUniqueOrThrow({ where: { id: pkg.coverLetterId! } });
    expect((letter.content as { basis?: { resumeVersionId?: string } }).basis?.resumeVersionId).toBe(pkg.resumeId);
    expect(api.edit).toHaveBeenCalled(); // progress edited in place, not re-sent
    expect(await db.notificationOutbox.count({ where: { type: "package_progress" } })).toBe(1);
    const ready = await db.notificationOutbox.findMany({ where: { type: "package_ready" } });
    expect(ready).toHaveLength(1);
    expect((ready[0].payload as { text: string }).text).toMatch(/ProRez assessment \(internal estimate/);
    expect((ready[0].payload as { text: string }).text).toMatch(/Hiring-manager review: \d+%/);
    expect(await db.applicationEvent.count({ where: { applicationId: app.id, type: "package_ready" } })).toBe(1);
    // Telemetry from this package's own runs.
    const tel = pkg.telemetry as { stages: { stage: string; inputTokens: number | null }[]; timeToFirstResumeMs: number | null };
    expect(tel.stages.map((s) => s.stage)).toEqual(["resume", "review", "letter", "letter_review"]);
    expect(tel.timeToFirstResumeMs).not.toBeNull();

    // Coordinator passes after ready: no extra tasks, no extra notifications.
    const runsBefore = await db.workflowRun.count();
    await settle(api, state);
    expect(await db.workflowRun.count()).toBe(runsBefore);
    expect(await db.notificationOutbox.count({ where: { type: "package_ready" } })).toBe(1);

    // PDFs: rendered from the immutable versions; a double tap within minutes sends once.
    expect(await pkgTap(api, "documents")).toBe("Sending 2 PDFs.");
    expect(await pkgTap(api, "documents")).toMatch(/already sent/);
    await deliver(api);
    expect(api.sendDocument).toHaveBeenCalledTimes(2);
    expect(api.sendDocument.mock.calls[0][1].filename).toMatch(/-draft\.pdf$/);

    // Approve (current revision) → approved pair with hashes; old revision rejected.
    expect(await pkgTap(api, "approve", pkg.id, pkg.revision + 1)).toBe("These documents changed since that message. Showing the latest.");
    expect(await pkgTap(api, "approve")).toBe("Package approved.");
    pkg = await db.applicationPackage.findFirstOrThrow();
    expect(pkg).toMatchObject({ status: "approved", approvedResumeId: pkg.resumeId, approvedCoverLetterId: pkg.coverLetterId, approvedBy: user.id });
    expect(pkg.approvedResumeHash).toBeTruthy();
    expect((await db.resumeArtifact.findUniqueOrThrow({ where: { id: pkg.resumeId! } })).approvedAt).not.toBeNull();

    // Employer handoff: an observed event, never a submission.
    expect(await pkgTap(api, "open_employer")).toBe("Here's the employer's page.");
    r = await replies();
    expect(JSON.stringify(r.at(-1)!.keyboard)).toContain("https://jobs.example.com/m19");
    expect(r.at(-1)!.text).toMatch(/Opening the page is not applying/);
    expect(await db.applicationEvent.count({ where: { applicationId: app.id, type: "employer_application_opened" } })).toBe(1);
    expect((await db.application.findUniqueOrThrow({ where: { id: app.id } })).submissionStatus).toBe("not_submitted");

    // Owner-confirmed submission pins exactly the approved versions.
    expect(await pkgTap(api, "submitted")).toBe("Confirm the submission record.");
    expect(await pkgTap(api, "submitted_confirm")).toBe("Recorded as submitted.");
    const done = await db.application.findUniqueOrThrow({ where: { id: app.id } });
    expect(done).toMatchObject({ submissionStatus: "submitted", submittedResumeId: pkg.approvedResumeId, submittedCoverLetterId: pkg.approvedCoverLetterId });
    expect((await db.applicationPackage.findFirstOrThrow()).status).toBe("submitted");
    expect(state.calls.filter((c) => c === "generate")).toHaveLength(1);
  });

  async function readyPackage(state: State, letter = true) {
    const ctx = await seed();
    const api = mockApi();
    await tap(api, startCallback(ctx.alert.id, letter, false));
    await settle(api, state);
    return { ...ctx, api, pkg: await db.applicationPackage.findFirstOrThrow() };
  }

  it("K4: editing a résumé after approval withdraws the approval; an old Approve button cannot approve the new version", async () => {
    const state: State = { calls: [] };
    const { user, api, pkg } = await readyPackage(state);
    expect(await pkgTap(api, "approve")).toBe("Package approved.");
    const approved = await db.applicationPackage.findFirstOrThrow();
    const oldRevision = approved.revision;
    // Owner edits the résumé in the Studio: a new immutable version.
    const base = await db.resumeArtifact.findUniqueOrThrow({ where: { id: pkg.resumeId! } });
    const content = base.content as { header: { name: string } };
    const edit = await saveResumeEdit(db, user.id, { parentId: base.id, content: { ...content, header: { ...content.header, name: "Sam R. Rivera" } } });
    expect(edit.ok).toBe(true);
    await coordinate(api);
    const after = await db.applicationPackage.findFirstOrThrow();
    expect(after).toMatchObject({ status: "review_ready", approvedAt: null, approvedResumeId: null });
    expect(after.resumeId).not.toBe(base.id);
    expect(after.revision).toBe(oldRevision + 1);
    expect((await db.resumeArtifact.findUniqueOrThrow({ where: { id: base.id } })).approvedAt).not.toBeNull(); // old version kept, still approved
    expect(await db.applicationEvent.count({ where: { type: "package_approval_invalidated" } })).toBe(1);
    // The old button (old revision) fails closed.
    expect(await pkgTap(api, "approve", after.id, oldRevision)).toBe("These documents changed since that message. Showing the latest.");
    expect(await pkgTap(api, "submitted_confirm", after.id, oldRevision)).toBe("These documents changed since that message. Showing the latest.");
    // The letter was written for the old résumé: package approval refuses it (no silent reuse against the wrong version).
    expect(await pkgTap(api, "approve")).toMatch(/cover letter was written for résumé v1/);
    expect((await db.applicationPackage.findFirstOrThrow()).status).toBe("review_ready");
    // Never reviewed: no score shown for the new version.
    const status = await pkgTap(api, "status");
    expect(status).toBe("Latest status.");
    expect((await replies()).at(-1)!.text).toMatch(/Not assessed for this version yet/);
  });

  it("K4: cover letter failure (subscription limit) keeps the résumé; retry repeats only the letter", async () => {
    let letterFails = true;
    const state: State = { calls: [], fail: (k) => k === "letter" && letterFails };
    const { api, pkg } = await readyPackage(state);
    expect(pkg.status).toBe("review_ready");
    expect(pkg.resumeId).toBeTruthy();
    expect(pkg.coverLetterId).toBeNull();
    const letterRun = await db.workflowRun.findUniqueOrThrow({ where: { id: pkg.letterRunId! } });
    expect(letterRun).toMatchObject({ status: "failed", attempts: 1 }); // never retried automatically
    expect((await replies()).find((r) => r.type === "package_ready")!.text).toMatch(/Failed steps: cover letter/);
    expect(await pkgTap(api, "approve")).toMatch(/cover letter is missing/);
    letterFails = false;
    const before = state.calls.filter((c) => c === "generate").length;
    expect(await pkgTap(api, "retry")).toBe("Retrying: cover letter.");
    await settle(api, state);
    const after = await db.applicationPackage.findFirstOrThrow();
    expect(after.coverLetterId).toBeTruthy();
    expect(after.status).toBe("review_ready");
    expect(state.calls.filter((c) => c === "generate").length).toBe(before); // no new résumé generation
  });

  it("K4: critique failure leaves a readable draft and is retried without regenerating", async () => {
    let hmFails = true;
    const state: State = { calls: [], fail: (k) => k === "hm" && hmFails };
    const { api, pkg } = await readyPackage(state, false);
    expect(pkg.status).toBe("review_ready");
    const review = await db.workflowRun.findUniqueOrThrow({ where: { id: pkg.reviewRunId! } });
    expect(review.status).toBe("failed");
    const text = (await replies()).find((r) => r.type === "package_ready")!.text;
    expect(text).toMatch(/Not assessed for this version yet/);
    expect(text).toMatch(/Failed steps: ats \+ hiring-manager review/);
    hmFails = false;
    expect(await pkgTap(api, "retry")).toBe("Retrying: résumé review.");
    await settle(api, state);
    expect(state.calls.filter((c) => c === "generate")).toHaveLength(1);
    const view = (await replies()).at(-1);
    expect((await db.workflowRun.findUniqueOrThrow({ where: { id: (await db.applicationPackage.findFirstOrThrow()).reviewRunId! } })).status).toBe("succeeded");
    expect(view).toBeTruthy();
  });

  it("K4: résumé-only and reuse-draft packages make no letter / generation calls", async () => {
    const state: State = { calls: [] };
    const { api, alert, pkg } = await readyPackage(state, false);
    expect(state.calls).not.toContain("letter");
    expect(pkg.letterMode).toBe("resume_only");
    expect(pkg.status).toBe("review_ready");
    // Regenerate requires confirmation; a cancelled/superseded package's buttons stop working.
    expect(await pkgTap(api, "regenerate")).toBe("Confirm regeneration.");
    await db.applicationPackage.update({ where: { id: pkg.id }, data: { status: "cancelled", finishedAt: new Date() } });
    // Reuse the existing draft: no generation call; the review is cached by content (no new critique call).
    const calls = state.calls.length;
    expect(await tap(api, startCallback(alert.id, false, true))).toMatch(/^Started/);
    await settle(api, state);
    const reused = await db.applicationPackage.findFirstOrThrow({ where: { status: { in: ["review_ready", "preparing"] } } });
    expect(reused).toMatchObject({ resumeId: pkg.resumeId, status: "review_ready" });
    expect(state.calls.length).toBe(calls);
    expect(await pkgTap(api, "approve", pkg.id, pkg.revision)).toBe("This package was cancelled.");
  });

  it("G1: reusing a draft with its current letter makes no model call; a letter for another résumé version is not reused", async () => {
    const state: State = { calls: [] };
    const { user, api, alert, pkg } = await readyPackage(state, true);
    expect(pkg.coverLetterId).toBeTruthy();
    await db.applicationPackage.update({ where: { id: pkg.id }, data: { status: "cancelled", finishedAt: new Date() } });
    const calls = state.calls.length;
    expect(await tap(api, startCallback(alert.id, true, true))).toMatch(/^Started/);
    await settle(api, state);
    const reused = await db.applicationPackage.findFirstOrThrow({ where: { generation: 2 } });
    expect(reused).toMatchObject({ status: "review_ready", resumeId: pkg.resumeId, coverLetterId: pkg.coverLetterId, letterRunId: null });
    expect(reused.letterReviewRunId).toBeTruthy();
    expect(state.calls.length).toBe(calls);
    // A newer résumé version: its letter was written for the old one, so reuse writes a new letter for the new version.
    const base = await db.resumeArtifact.findUniqueOrThrow({ where: { id: pkg.resumeId! } });
    const content = base.content as { header: { name: string } };
    expect((await saveResumeEdit(db, user.id, { parentId: base.id, content: { ...content, header: { ...content.header, name: "Sam R. Rivera" } } })).ok).toBe(true);
    await db.applicationPackage.update({ where: { id: reused.id }, data: { status: "cancelled", finishedAt: new Date() } });
    expect(await tap(api, startCallback(alert.id, true, true))).toMatch(/^Started/);
    await settle(api, state);
    const third = await db.applicationPackage.findFirstOrThrow({ where: { generation: 3 } });
    expect(third.resumeId).not.toBe(pkg.resumeId);
    expect(third.coverLetterId).not.toBe(pkg.coverLetterId);
    expect(state.calls.filter((c) => c === "letter").length).toBe(2);
    expect(state.calls.filter((c) => c === "generate").length).toBe(1);
  });

  it("K4: cancelling a queued package drops its work before any model call", async () => {
    const { alert } = await seed();
    const api = mockApi();
    const state: State = { calls: [] };
    await tap(api, startCallback(alert.id, true, false));
    expect(await pkgTap(api, "cancel")).toBe("Cancelled. Finished documents are kept.");
    await settle(api, state);
    expect(state.calls).toEqual([]);
    expect((await db.workflowRun.findFirstOrThrow({ where: { task: "tailor_resume" } })).status).toBe("cancelled");
    expect((await db.applicationPackage.findFirstOrThrow()).status).toBe("cancelled");
    expect(await db.applicationEvent.count({ where: { type: "package_cancelled" } })).toBe(1);
  });

  it("K4: explicit regeneration supersedes exactly the shown package; a stale confirm is refused", async () => {
    const state: State = { calls: [] };
    const { api, pkg } = await readyPackage(state, false);
    expect(await pkgTap(api, "regenerate_confirm", pkg.id, pkg.revision + 5)).toBe("These documents changed since that message. Showing the latest.");
    expect(await pkgTap(api, "regenerate_confirm")).toBe("Regenerating.");
    const all = await db.applicationPackage.findMany({ orderBy: { generation: "asc" } });
    expect(all.map((p) => [p.generation, p.status])).toEqual([[1, "superseded"], [2, "preparing"]]);
    await settle(api, state);
    expect(state.calls.filter((c) => c === "generate")).toHaveLength(2);
    expect((await db.applicationPackage.findFirstOrThrow({ where: { generation: 2 } })).status).toBe("review_ready");
  });

  it("K2: concurrent Quick Apply requests create one package and one generation task", async () => {
    const { user, job } = await seed();
    const outs = await Promise.all(Array.from({ length: 6 }, () => requestPackage(db, user.id, { jobId: job.id, letterMode: "with_letter", reuseDraft: false, source: "telegram", chatId: BigInt(CHAT) })));
    expect(outs.filter((o) => o.kind === "started")).toHaveLength(1);
    expect(outs.every((o) => o.kind !== "blocked")).toBe(true);
    expect(await db.applicationPackage.count()).toBe(1);
    expect(await db.application.count()).toBe(1);
    expect(await db.workflowRun.count({ where: { task: "tailor_resume" } })).toBe(1);
    expect(await db.applicationEvent.count({ where: { type: "package_requested" } })).toBe(1);
  });

  it("K2: two coordinators never claim the same package; an expired lease is reclaimed", async () => {
    const { user, job } = await seed();
    await requestPackage(db, user.id, { jobId: job.id, letterMode: "resume_only", reuseDraft: false, source: "web" });
    const t = new Date();
    const [a, b] = await Promise.all([claimPackages(db, "w1", t), claimPackages(db, "w2", t)]);
    expect(a.length + b.length).toBe(1);
    expect(await claimPackages(db, "w3", new Date(t.getTime() + 61_000))).toHaveLength(1);
  });

  it("K4: worker crash after generation but before notification: the next pass notifies exactly once", async () => {
    const { alert } = await seed();
    const api = mockApi();
    const state: State = { calls: [] };
    await tap(api, startCallback(alert.id, false, false));
    await drain(state);
    // Advanced (became ready) but "crashed" before notify ran.
    let pkg = await db.applicationPackage.findFirstOrThrow();
    for (let i = 0; i < 3 && pkg.status !== "review_ready"; i++) { pkg = (await advancePackage(db, pkg.id))!.package; await drain(state); }
    expect(pkg.status).toBe("review_ready");
    expect(await db.notificationOutbox.count({ where: { type: "package_ready" } })).toBe(0);
    await coordinate(api); await coordinate(api);
    expect(await db.notificationOutbox.count({ where: { type: "package_ready" } })).toBe(1);
  });

  it("K4: crash between queueing a task and binding it: the finished run is adopted, never generated twice", async () => {
    const { user, job } = await seed();
    const api = mockApi();
    const state: State = { calls: [] };
    const out = await requestPackage(db, user.id, { jobId: job.id, letterMode: "with_letter", reuseDraft: false, source: "telegram", chatId: BigInt(CHAT) });
    expect(out.kind).toBe("started");
    // The run was queued, but the package never recorded it (crash between the two writes), and it then finished.
    const pkg = await db.applicationPackage.findFirstOrThrow();
    const runId = pkg.resumeRunId!;
    await db.applicationPackage.update({ where: { id: pkg.id }, data: { resumeRunId: null } });
    await drain(state);
    expect(state.calls.filter((c) => c === "generate")).toHaveLength(1);
    // Same for the letter: queued, binding lost, finished.
    await advancePackage(db, pkg.id); // adopts the finished résumé run
    expect((await db.applicationPackage.findFirstOrThrow()).resumeRunId).toBe(runId);
    await advancePackage(db, pkg.id); // binds the version, queues the letter
    const bound = await db.applicationPackage.findFirstOrThrow();
    expect(bound.letterRunId).toBeTruthy();
    const letterRunId = bound.letterRunId!;
    await db.applicationPackage.update({ where: { id: pkg.id }, data: { letterRunId: null } });
    await drain(state);
    await settle(api, state);
    const done = await db.applicationPackage.findFirstOrThrow();
    expect(done).toMatchObject({ status: "review_ready", resumeRunId: runId, letterRunId });
    expect(state.calls.filter((c) => c === "generate")).toHaveLength(1);
    expect(state.calls.filter((c) => c === "letter")).toHaveLength(1);
    expect(await db.workflowRun.count({ where: { task: "tailor_resume" } })).toBe(1);
    expect(await db.workflowRun.count({ where: { task: "cover_letter" } })).toBe(1);
  });

  it("K4: an approval tap that races a Studio edit is refused instead of approving the older version", async () => {
    const state: State = { calls: [] };
    const { user, pkg } = await readyPackage(state, false);
    const base = await db.resumeArtifact.findUniqueOrThrow({ where: { id: pkg.resumeId! } });
    const content = base.content as { header: { name: string } };
    // The edit lands, but no coordinator pass has advanced the package yet: approve with the shown revision.
    expect((await saveResumeEdit(db, user.id, { parentId: base.id, content: { ...content, header: { ...content.header, name: "Sam R. Rivera" } } })).ok).toBe(true);
    const res = await approvePackage(db, user.id, pkg.id, pkg.revision);
    expect(res.ok).toBe(false);
    const after = await db.applicationPackage.findFirstOrThrow();
    expect(after.status).toBe("review_ready");
    expect(after.approvedResumeId).toBeNull();
  });

  it("K4: document delivery failure is retried without regenerating; a superseded document is never sent", async () => {
    const state: State = { calls: [] };
    const { user, api, pkg } = await readyPackage(state, false);
    api.sendDocument.mockRejectedValueOnce(new (await import("@/lib/telegram/api")).TelegramError(502));
    expect(await pkgTap(api, "documents")).toBe("Sending 1 PDF.");
    await deliver(api);
    const row = await db.notificationOutbox.findFirstOrThrow({ where: { type: "package_document" } });
    expect(row.status).toBe("failed");
    await db.notificationOutbox.update({ where: { id: row.id }, data: { scheduledAt: new Date(0) } });
    await deliver(api);
    expect((await db.notificationOutbox.findUniqueOrThrow({ where: { id: row.id } })).status).toBe("sent");
    expect(state.calls.filter((c) => c === "generate")).toHaveLength(1);
    // A new version supersedes the bound one before a queued PDF goes out: that PDF is cancelled.
    expect(await pkgTap(api, "documents", pkg.id, pkg.revision)).toMatch(/already sent/);
    await db.notificationOutbox.create({ data: { userId: user.id, type: "package_document", dedupeKey: `doc-stale:${randomUUID()}`, payload: { text: "x", packageId: pkg.id, artifactKind: "resume", artifactId: "res-not-bound" } } });
    await deliver(api);
    expect(await db.notificationOutbox.findFirstOrThrow({ where: { dedupeKey: { startsWith: "doc-stale:" } } })).toMatchObject({ status: "cancelled", lastError: "document superseded" });
  });

  it("I1: forged, cross-user, group-chat, unlinked and disabled callbacks fail closed", async () => {
    const state: State = { calls: [] };
    const { api, alert, pkg } = await readyPackage(state, false);
    // Forged signature.
    const forged = packageCallback("approve", pkg.id, pkg.revision, Buffer.alloc(32, 7));
    expect(await tap(api, forged)).toBe("This button is not recognised or has expired.");
    // Group chat / another Telegram user.
    expect(await tap(api, planCallback(alert.id), { chat: -100123, type: "supergroup" })).toBe("Use this button in your private ProRez chat.");
    expect(await tap(api, planCallback(alert.id), { chat: 77, from: 77 })).toBe("This chat is not connected to ProRez.");
    // Another owner's package and alert.
    const other = await db.appUser.create({ data: { authSubject: randomUUID(), role: "owner" } });
    await db.telegramConnection.create({ data: { userId: other.id, chatId: BigInt(88), telegramUserId: BigInt(88), linkedAt: new Date() } });
    expect(await tap(api, packageCallback("approve", pkg.id, pkg.revision, secret()), { chat: 88, from: 88 })).toBe("This application package is no longer available.");
    expect(await tap(api, startCallback(alert.id, true, false), { chat: 88, from: 88 })).toBe("This alert is no longer available.");
    expect((await db.applicationPackage.findFirstOrThrow()).status).toBe("review_ready");
    // Revoked pairing: no further package messages are sent to the old chat.
    await db.telegramConnection.deleteMany({ where: { chatId: BigInt(CHAT) } });
    expect(await tap(api, packageCallback("status", pkg.id, pkg.revision, secret()))).toBe("This chat is not connected to ProRez.");
    // Feature flag off: Quick Apply buttons are refused.
    await db.telegramConnection.create({ data: { userId: pkg.userId, chatId: BigInt(CHAT), telegramUserId: BigInt(CHAT), linkedAt: new Date() } });
    process.env.PROREZ_QUICK_APPLY = "off";
    expect(await tap(api, planCallback(alert.id))).toBe("Quick Apply is not enabled on this ProRez instance.");
  });

  it("A2: preflight blocks expired postings, missing descriptions and missing evidence without creating anything", async () => {
    const { alert, job } = await seed();
    const api = mockApi();
    await db.jobPosting.update({ where: { id: job.id }, data: { discoveryStatus: "expired" } });
    expect(await tap(api, startCallback(alert.id, true, false))).toMatch(/posting has expired/);
    await db.jobPosting.update({ where: { id: job.id }, data: { discoveryStatus: "saved", description: null, summary: "" } });
    expect(await tap(api, startCallback(alert.id, true, false))).toMatch(/no description/);
    const bare = await db.appUser.create({ data: { authSubject: randomUUID(), role: "owner" } });
    const job2 = await db.jobPosting.create({ data: { id: `job-${randomUUID()}`, dedupeKey: `m19|${randomUUID()}`, company: "X", title: "Intern", jobType: "internship", firstDiscoveredAt: new Date(), description: "Build pipelines.\nRequired: Python." } });
    expect(await requestPackage(db, bare.id, { jobId: job2.id, letterMode: "resume_only", reuseDraft: false, source: "web" })).toMatchObject({ kind: "blocked", reason: expect.stringMatching(/master résumé has no experience/) });
    expect(await db.applicationPackage.count()).toBe(0);
    expect(await db.workflowRun.count()).toBe(0);
  });

  // ---------------------------------------------------------------------------------------------------------------
  // Telegram message audit (2026-12-13): counts per workflow through the real handlers, outbox and coordinator, with
  // a recorder at the transport boundary (no text, ids or tokens kept). The harness finishes each Studio stage between
  // coordinator passes, so edits counted here are the MINIMUM; production's 5 s passes can also observe "running".
  describe("message audit (recorder)", () => {
    const report: Record<string, ReturnType<MessageRecorder["counts"]>> = {};
    afterAll(async () => { if (process.env.PROREZ_TELEGRAM_AUDIT_OUT) (await import("node:fs")).writeFileSync(process.env.PROREZ_TELEGRAM_AUDIT_OUT, JSON.stringify(report, null, 1)); });
    const step = async (rec: MessageRecorder, name: string, fn: () => Promise<unknown>) => { rec.mark(name); await fn(); report[name] = rec.counts(name); };

    it("B/C: plan → start (résumé only) → generation + critique → ready → PDFs on request", async () => {
      const { alert } = await seed();
      const rec = recordTelegram(mockApi());
      const state: State = { calls: [] };
      await step(rec, "B1 tap Quick Apply (plan)", async () => { await tap(rec.api, planCallback(alert.id)); await deliver(rec.api); });
      await step(rec, "B2 tap Résumé only (start)", async () => { await tap(rec.api, startCallback(alert.id, false, false)); await deliver(rec.api); });
      await step(rec, "B3 background: generation + ATS/HM review → ready", async () => { await settle(rec.api, state); });
      await step(rec, "B4 tap Send PDFs here", async () => { await pkgTap(rec.api, "documents"); await deliver(rec.api); });
      await step(rec, "B5 idle coordinator passes after ready", async () => { await settle(rec.api, state); });
      expect(report["B3 background: generation + ATS/HM review → ready"].new_message).toBe(1);
      expect(report["B5 idle coordinator passes after ready"].apiRequests).toBe(0);
    });

    it("E: full package (résumé + cover letter) with automatic PDFs", async () => {
      const { alert, user } = await seed();
      await db.masterResume.update({ where: { userId: user.id }, data: { letterPreferences: { quickApply: { sendDocuments: true } } } });
      const rec = recordTelegram(mockApi());
      const state: State = { calls: [] };
      await step(rec, "E1 tap Quick Apply (plan)", async () => { await tap(rec.api, planCallback(alert.id)); await deliver(rec.api); });
      await step(rec, "E2 tap Résumé + cover letter (start)", async () => { await tap(rec.api, startCallback(alert.id, true, false)); await deliver(rec.api); });
      await step(rec, "E3 background: résumé, review, letter, letter review → ready (+auto PDFs)", async () => { await settle(rec.api, state); });
    });

    it("D: targeted regeneration after ready", async () => {
      const state: State = { calls: [] };
      const { pkg } = await readyPackage(state, false);
      const rec = recordTelegram(mockApi());
      await step(rec, "D1 tap Regenerate…", async () => { await pkgTap(rec.api, "regenerate", pkg.id); await deliver(rec.api); });
      await step(rec, "D2 tap Yes, regenerate", async () => { await pkgTap(rec.api, "regenerate_confirm", pkg.id); await deliver(rec.api); });
      await step(rec, "D3 background: new generation + review → ready", async () => { await settle(rec.api, state); });
    });

    it("F: approve → employer handoff → submission confirmation", async () => {
      const state: State = { calls: [] };
      await readyPackage(state, false);
      const rec = recordTelegram(mockApi());
      await step(rec, "F1 tap Approve package", async () => { await pkgTap(rec.api, "approve"); await deliver(rec.api); });
      await step(rec, "F2 tap Open employer application", async () => { await pkgTap(rec.api, "open_employer"); await deliver(rec.api); });
      await step(rec, "F3 tap I submitted it", async () => { await pkgTap(rec.api, "submitted"); await deliver(rec.api); });
      await step(rec, "F4 tap Yes, I submitted it", async () => { await pkgTap(rec.api, "submitted_confirm"); await deliver(rec.api); });
      await step(rec, "F5 coordinator after submission", async () => { await settle(rec.api, state); });
    });

    it("G: generation failure, then the owner's retry (no automatic retry)", async () => {
      let fails = true;
      const state: State = { calls: [], fail: (k) => k === "generate" && fails };
      const { alert } = await seed();
      const rec = recordTelegram(mockApi());
      await step(rec, "G1 start (résumé only)", async () => { await tap(rec.api, startCallback(alert.id, false, false)); await deliver(rec.api); });
      await step(rec, "G2 background: generation fails", async () => { await settle(rec.api, state); });
      fails = false;
      await step(rec, "G3 tap Retry failed step", async () => { await pkgTap(rec.api, "retry"); await deliver(rec.api); });
      await step(rec, "G4 background after retry", async () => { await settle(rec.api, state); });
    });

    it("cancel while preparing", async () => {
      const { alert } = await seed();
      const rec = recordTelegram(mockApi());
      const state: State = { calls: [] };
      await step(rec, "X1 start (résumé only)", async () => { await tap(rec.api, startCallback(alert.id, false, false)); await deliver(rec.api); });
      await step(rec, "X2 tap Cancel preparation", async () => { await pkgTap(rec.api, "cancel"); await deliver(rec.api); });
      await step(rec, "X3 background after cancel", async () => { await settle(rec.api, state); });
    });
  });
});

/**
 * Telegram Option B (panel v2, PROREZ_TELEGRAM_PANEL=v2): a fake chat that keeps every message, its keyboard and
 * whether it rang the phone. Synthetic data, mocked providers, no Telegram API and 0 model calls.
 */
describe("Telegram panel v2 (Option B)", () => {
  type Msg = { id: number; text: string; keyboard: InlineKeyboard | undefined; silent: boolean; kind: "message" | "document"; deleted?: boolean };
  function chat() {
    const msgs = new Map<number, Msg>();
    let next = 600;
    const api: TelegramApi = {
      updates: vi.fn(), getMe: vi.fn(), answerCallback: vi.fn().mockResolvedValue(undefined),
      send: vi.fn(async (_c: bigint, text: string, _s?: AbortSignal, keyboard?: InlineKeyboard, opts?: { silent?: boolean }) => { const id = ++next; msgs.set(id, { id, text, keyboard, silent: !!opts?.silent, kind: "message" }); return BigInt(id); }),
      edit: vi.fn(async (_c: bigint, messageId: bigint, text: string, _s?: AbortSignal, keyboard?: InlineKeyboard) => {
        const m = msgs.get(Number(messageId));
        if (!m || m.deleted) throw new TelegramError(400, undefined, "Bad Request: message to edit not found");
        m.text = text; m.keyboard = keyboard;
      }),
      sendDocument: vi.fn(async (_c: bigint, _f: unknown, caption: string, _s?: AbortSignal, opts?: { silent?: boolean }) => { const id = ++next; msgs.set(id, { id, text: caption, keyboard: undefined, silent: !!opts?.silent, kind: "document" }); return BigInt(id); }),
    };
    const rec = recordTelegram(api);
    const last = () => [...msgs.values()].at(-1)!;
    const callbacks = (m: Msg) => (m.keyboard?.inline_keyboard ?? []).flat().filter((b) => "callback_data" in b).map((b) => b.text);
    return { rec, api: rec.api, msgs, last, callbacks };
  }
  const panelId = async (id?: string) => Number((await db.applicationPackage.findFirstOrThrow({ where: id ? { id } : {}, orderBy: { createdAt: "desc" } })).progressMessageId);
  const v2Report: Record<string, ReturnType<MessageRecorder["counts"]>> = {};
  afterAll(async () => { if (process.env.PROREZ_TELEGRAM_AUDIT_OUT) (await import("node:fs")).writeFileSync(process.env.PROREZ_TELEGRAM_AUDIT_OUT.replace(/(\.json)?$/, ".v2.json"), JSON.stringify(v2Report, null, 1)); });
  const step = async (c: ReturnType<typeof chat>, name: string, fn: () => Promise<unknown>) => { c.rec.mark(name); await fn(); v2Report[name] = c.rec.counts(name); };
  beforeEach(() => setEnv({ PROREZ_TELEGRAM_PANEL: "v2" }));

  it("full journey: plan → start → ready → PDFs → approve → employer → submitted: one panel, one notifying message, no stale buttons", async () => {
    const { alert, user } = await seed();
    await db.masterResume.update({ where: { userId: user.id }, data: { letterPreferences: { quickApply: { sendDocuments: true } } } });
    const c = chat();
    const state: State = { calls: [] };
    await step(c, "V1 tap Quick Apply (plan)", async () => { await tap(c.api, planCallback(alert.id), { messageId: 500 }); await deliver(c.api); });
    const plan = c.last();
    expect(plan.silent).toBe(true);
    await step(c, "V2 tap Résumé + cover letter (start)", async () => { await tap(c.api, startCallback(alert.id, true, false), { messageId: plan.id }); await deliver(c.api); });
    expect(await panelId()).toBe(plan.id); // the plan message became the panel
    await step(c, "V3 background → ready (+ auto PDFs)", async () => { await settle(c.api, state); });
    await step(c, "V4 tap Approve package", async () => { await pkgTap(c.api, "approve"); await deliver(c.api); });
    await step(c, "V5 tap Open employer application", async () => { await pkgTap(c.api, "open_employer"); await deliver(c.api); });
    expect(c.callbacks(c.msgs.get(plan.id)!)).toEqual(expect.arrayContaining(["I submitted it", "‹ Back to application"]));
    await step(c, "V6 tap I submitted it", async () => { await pkgTap(c.api, "submitted"); await deliver(c.api); });
    await step(c, "V7 tap Yes, I submitted it", async () => { await pkgTap(c.api, "submitted_confirm"); await deliver(c.api); });
    await step(c, "V8 idle coordinator passes", async () => { await settle(c.api, state); });
    const all = c.rec.counts();
    // Besides the job alert (sent earlier, outside this chat log): exactly one notifying message, the "ready" line.
    expect(all.notifying).toBe(1);
    expect(all.new_message).toBe(2); // the plan (silent, later the panel) and the ready line
    expect(all.document).toBe(2);   // résumé + letter, both silent
    expect([...c.msgs.values()].filter((m) => m.kind === "document").every((m) => m.silent)).toBe(true);
    expect(all.duplicates).toBe(0);
    expect(v2Report["V8 idle coordinator passes"].apiRequests).toBe(0);
    // Submitted: the panel keeps no action buttons (stale Approve / Submit buttons are gone).
    const panel = c.msgs.get(plan.id)!;
    expect(panel.text).toMatch(/submitted/i);
    expect(c.callbacks(panel)).toEqual([]);
    expect((await db.applicationPackage.findFirstOrThrow()).status).toBe("submitted");
  });

  it("failure → owner retry → success: one notifying line per outcome (the success after a retry is announced)", async () => {
    let fails = true;
    const state: State = { calls: [], fail: (k) => k === "generate" && fails };
    const { alert } = await seed();
    const c = chat();
    await tap(c.api, planCallback(alert.id), { messageId: 500 }); await deliver(c.api);
    const plan = c.last();
    await step(c, "W1 start", async () => { await tap(c.api, startCallback(alert.id, false, false), { messageId: plan.id }); await deliver(c.api); });
    await step(c, "W2 background: generation fails", async () => { await settle(c.api, state); });
    expect(c.last().text).toMatch(/^Needs your attention/);
    expect(v2Report["W2 background: generation fails"].notifying).toBe(1);
    fails = false;
    await step(c, "W3 tap Retry failed step", async () => { await pkgTap(c.api, "retry"); await deliver(c.api); });
    expect(v2Report["W3 tap Retry failed step"]).toMatchObject({ new_message: 0, notifying: 0 });
    await step(c, "W4 background after retry → ready", async () => { await settle(c.api, state); });
    expect(v2Report["W4 background after retry → ready"].notifying).toBe(1);
    expect(c.last().text).toMatch(/^Ready for your review/);
    expect(await panelId()).toBe(plan.id);
  });

  it("cancel: the panel shows the cancellation and loses its action buttons; nothing follows", async () => {
    const { alert } = await seed();
    const c = chat();
    const state: State = { calls: [] };
    await tap(c.api, planCallback(alert.id), { messageId: 500 }); await deliver(c.api);
    const plan = c.last();
    await tap(c.api, startCallback(alert.id, false, false), { messageId: plan.id }); await deliver(c.api);
    await step(c, "Y1 tap Cancel preparation", async () => { await pkgTap(c.api, "cancel"); await deliver(c.api); });
    await step(c, "Y2 background after cancel", async () => { await settle(c.api, state); });
    expect(v2Report["Y1 tap Cancel preparation"]).toMatchObject({ new_message: 0, edit: 1 });
    expect(v2Report["Y2 background after cancel"].notifying).toBe(0);
    expect(c.msgs.get(plan.id)!.text).toMatch(/cancelled/i);
    expect(c.callbacks(c.msgs.get(plan.id)!)).toEqual([]);
  });

  it("a deleted panel is replaced once, silently; the outcome still notifies once", async () => {
    const { alert } = await seed();
    const c = chat();
    const state: State = { calls: [] };
    await tap(c.api, planCallback(alert.id), { messageId: 500 }); await deliver(c.api);
    const plan = c.last();
    await tap(c.api, startCallback(alert.id, false, false), { messageId: plan.id }); await deliver(c.api);
    plan.deleted = true; // the owner deleted the panel
    await step(c, "Z1 background with the panel deleted", async () => { await settle(c.api, state); });
    const pkg = await db.applicationPackage.findFirstOrThrow();
    expect(pkg.status).toBe("review_ready");
    expect(Number(pkg.progressMessageId)).not.toBe(plan.id);
    const fresh = c.msgs.get(Number(pkg.progressMessageId))!;
    expect(fresh.deleted).toBeUndefined();
    expect(c.rec.counts("Z1 background with the panel deleted").notifying).toBe(1);
    expect([...c.msgs.values()].filter((m) => m.kind === "message" && m.id !== plan.id && !m.silent)).toHaveLength(1);
  });

  it("two applications at once keep separate panels; a tap on one never touches the other", async () => {
    const a = await seed();
    const job2 = await db.jobPosting.create({ data: { id: `job-${randomUUID()}`, dedupeKey: `m19|${randomUUID()}`, company: "Shopify", title: "Backend Intern", jobType: "internship", firstDiscoveredAt: now(), primarySourceId: "src-company-site", postingUrl: "https://jobs.example.com/m19b", description: "Build APIs.\nRequired:\n- Python" } });
    const alert2 = await db.notificationOutbox.create({ data: { userId: a.user.id, type: "job_alert_best", dedupeKey: `alert:${job2.id}`, jobId: job2.id, payload: { text: "New match", jobIds: [job2.id] }, status: "sent", sentAt: now() } });
    const c = chat();
    const state: State = { calls: [] };
    await tap(c.api, planCallback(a.alert.id), { messageId: 500 }); await deliver(c.api);
    const p1 = c.last();
    await tap(c.api, planCallback(alert2.id), { messageId: 501 }); await deliver(c.api);
    const p2 = c.last();
    await tap(c.api, startCallback(a.alert.id, false, false), { messageId: p1.id }); await deliver(c.api);
    await tap(c.api, startCallback(alert2.id, false, false), { messageId: p2.id }); await deliver(c.api);
    await settle(c.api, state);
    const [k1, k2] = await Promise.all([db.applicationPackage.findFirstOrThrow({ where: { jobId: a.job.id } }), db.applicationPackage.findFirstOrThrow({ where: { jobId: job2.id } })]);
    expect([Number(k1.progressMessageId), Number(k2.progressMessageId)]).toEqual([p1.id, p2.id]);
    expect(c.msgs.get(p1.id)!.text).toMatch(/Rivian/);
    expect(c.msgs.get(p2.id)!.text).toMatch(/Shopify/);
    expect(c.rec.counts().notifying).toBe(2); // one "ready" line per application
    const before = c.msgs.get(p2.id)!.text;
    await pkgTap(c.api, "approve", k1.id); await deliver(c.api);
    expect(c.msgs.get(p1.id)!.text).toMatch(/approved/i);
    expect(c.msgs.get(p2.id)!.text).toBe(before);
  });

  it("a stale Approve button (documents changed since) cannot approve; the panel is redrawn with the current revision", async () => {
    const { alert } = await seed();
    const c = chat();
    const state: State = { calls: [] };
    await tap(c.api, planCallback(alert.id), { messageId: 500 }); await deliver(c.api);
    const plan = c.last();
    await tap(c.api, startCallback(alert.id, false, false), { messageId: plan.id }); await deliver(c.api);
    await settle(c.api, state);
    const pkg = await db.applicationPackage.findFirstOrThrow();
    await db.applicationPackage.update({ where: { id: pkg.id }, data: { revision: { increment: 1 } } });
    expect(await pkgTap(c.api, "approve", pkg.id, pkg.revision)).toMatch(/changed since/);
    await deliver(c.api);
    expect((await db.applicationPackage.findFirstOrThrow()).status).toBe("review_ready");
    expect(c.rec.counts().notifying).toBe(1); // only the ready line; the redraw is an edit
  });

  it("worker restart: a fresh coordinator edits the stored panel and does not repeat the ready line", async () => {
    const { alert } = await seed();
    const c = chat();
    const state: State = { calls: [] };
    await tap(c.api, planCallback(alert.id), { messageId: 500 }); await deliver(c.api);
    const plan = c.last();
    await tap(c.api, startCallback(alert.id, false, false), { messageId: plan.id }); await deliver(c.api);
    await settle(c.api, state);
    // "Restart": new recorder, new coordinator owner, same database.
    const c2 = chat();
    for (const m of c.msgs.values()) c2.msgs.set(m.id, m);
    await runPackageCoordinator(db, "m19-coordinator-restarted", c2.api, now());
    await deliverNotifications(db, c2.api, "m19-delivery-restarted", now(), undefined, quickApplyDeliveryHooks(db));
    expect(c2.rec.counts()).toMatchObject({ new_message: 0, notifying: 0, document: 0 });
    expect(await panelId()).toBe(plan.id);
  });
});
