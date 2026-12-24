/**
 * ProRez Bridge API on PostgreSQL (synthetic data, 0 model calls): device scoping (a Bridge token never reaches autofill
 * or M21 and an autofill token never reaches Bridge), job create/find, deterministic fit check, package start through
 * the Quick Apply pipeline without Telegram, status projection, approved-only documents with checksums.
 */
import { createHash, randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { createLocalStore } from "@/lib/documents/store";
import { authenticateDevice, createPairingCode, pairDevice, revokeDevice } from "@/lib/autofill/service";
import { bridgeDocument, bridgeDraft, bridgeFit, bridgeHistory, bridgeJob, bridgePackageStatus, bridgeStartPackage, bridgeVersions } from "@/lib/bridge/service";
import { claimStudioTask, processNextStudioTask, startStudioWorker } from "@/lib/studio/worker";
import { importMasterResume, parseMasterMarkdown } from "@/lib/studio/master";
import { createTestPrisma, truncateAll } from "./helpers";
import { seedApprovedPackage, seedOwner } from "./m20-seed";

const db = createTestPrisma();
const dir = mkdtempSync(join(tmpdir(), "prorez-bridge-db-"));
const store = createLocalStore(dir);
const AUTOFILL = "bckkegajekbejppafailgbclppmfmbnl";
const BRIDGE = "pkhgpjjofgnmdmmgfdmcmbjmbfbpelec";
const origin = (id: string) => `chrome-extension://${id}`;

const ENV: Record<string, string> = {
  PROREZ_EXTENSION_IDS: AUTOFILL, PROREZ_BRIDGE_API: "on", PROREZ_BRIDGE_EXTENSION_IDS: BRIDGE,
  PROREZ_INTEL_GENERATOR: "direct-v2.1", PROREZ_INTEL_REVIEW_ENGINE: "v3", PROREZ_INTEL_CRITIQUE: "separate",
  PROREZ_QUICK_APPLY: "on", PROREZ_QUICK_APPLY_SECRET: "bridge-db-test-secret-0123456789", PROREZ_PUBLIC_URL: "https://prorez.example.com",
  PROREZ_STUDIO_SKIP_PROVIDER_CHECK: "1", PROREZ_INTEL_CORRECTIVE_PASSES: "0",
};
let saved: Record<string, string | undefined> = {};
const setEnv = (e: Record<string, string | undefined>) => { for (const [k, v] of Object.entries(e)) { if (!(k in saved)) saved[k] = process.env[k]; if (v === undefined) delete process.env[k]; else process.env[k] = v; } };
beforeEach(async () => { saved = {}; setEnv(ENV); await truncateAll(db); });
afterEach(() => { for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; } });
afterAll(async () => { await db.$disconnect(); rmSync(dir, { recursive: true, force: true }); });

const MD = `# Sam Rivera

+1 403 555 0100 | [sam@example.com](mailto:sam@example.com) | Calgary, AB

## Education

### Example University — Calgary, AB
*BSc Software Engineering* | Sep. 2022 – May 2027

## Experience

### Software Intern — Northwind Energy
*Python, PostgreSQL, React* | Calgary, AB | May 2025 – Aug. 2025
- Cut daily ETL pipeline runtime from 42 minutes to 4 minutes using Python and PostgreSQL partitioning
- Built a React dashboard for 4 operations teams
`;

async function owner() {
  const user = await db.appUser.create({ data: { authSubject: randomUUID(), role: "owner" } });
  await importMasterResume(db, user.id, parseMasterMarkdown(MD));
  return user.id;
}
async function pair(userId: string, ext: string) {
  const { code } = await createPairingCode(db, userId);
  const r = await pairDevice(db, { code, origin: origin(ext) });
  if (!r.ok) throw new Error(`${r.code}: ${r.message}`);
  return r.value.token;
}
const auth = (token: string, ext: string, scope: "autofill" | "bridge") => authenticateDevice(db, { authorization: `Bearer ${token}`, origin: origin(ext) }, new Date(), scope);
const posting = (over: Partial<{ url: string; title: string; company: string; description: string }> = {}) => ({
  url: over.url ?? `https://www.linkedin.com/jobs/view/${4_000_000_000 + Math.floor(Math.random() * 99_999_999)}/`,
  title: over.title ?? "Software Developer Intern", company: over.company ?? "Northwind Robotics",
  description: over.description ?? "We are hiring a software developer intern. Required: Python, PostgreSQL and React. You will build internal tools and data pipelines with the platform team in Calgary.",
  city: "Calgary", province: "AB", arrangement: "hybrid", jobType: "internship",
});

describe("device scoping", () => {
  it("a Bridge token reaches only Bridge routes; an autofill token never reaches Bridge", async () => {
    const userId = await seedOwner(db);
    const bridgeToken = await pair(userId, BRIDGE);
    const autofillToken = await pair(userId, AUTOFILL);
    expect((await auth(bridgeToken, BRIDGE, "bridge")).ok).toBe(true);
    expect(await auth(bridgeToken, BRIDGE, "autofill")).toMatchObject({ ok: false, code: "forbidden_origin" });
    expect((await auth(autofillToken, AUTOFILL, "autofill")).ok).toBe(true);
    expect(await auth(autofillToken, AUTOFILL, "bridge")).toMatchObject({ ok: false, code: "forbidden_origin" });
    // The default scope is autofill, so every existing route keeps refusing Bridge.
    expect((await authenticateDevice(db, { authorization: `Bearer ${bridgeToken}`, origin: origin(BRIDGE) })).ok).toBe(false);
  });

  it("listing the Bridge ID in PROREZ_EXTENSION_IDS too does not open autofill or M21 to it", async () => {
    setEnv({ PROREZ_EXTENSION_IDS: `${AUTOFILL},${BRIDGE}` });
    const userId = await seedOwner(db);
    const token = await pair(userId, BRIDGE);
    expect(await auth(token, BRIDGE, "autofill")).toMatchObject({ ok: false, code: "forbidden_origin" });
    expect((await auth(token, BRIDGE, "bridge")).ok).toBe(true);
  });

  it("with PROREZ_BRIDGE_API off, a Bridge extension can neither pair nor authenticate; autofill is unchanged", async () => {
    const userId = await seedOwner(db);
    const token = await pair(userId, BRIDGE);
    setEnv({ PROREZ_BRIDGE_API: undefined });
    expect((await auth(token, BRIDGE, "bridge")).ok).toBe(false);
    const { code } = await createPairingCode(db, userId);
    expect(await pairDevice(db, { code, origin: origin(BRIDGE) })).toMatchObject({ ok: false, code: "forbidden_origin" });
    const autofillToken = await pair(userId, AUTOFILL);
    expect((await auth(autofillToken, AUTOFILL, "autofill")).ok).toBe(true);
  });
});

describe("job", () => {
  it("creates the job once and returns the same job for the same posting", async () => {
    const userId = await owner();
    const p = posting();
    const a = await bridgeJob(db, userId, p);
    expect(a).toMatchObject({ ok: true, value: { outcome: "created", package: null } });
    const b = await bridgeJob(db, userId, p);
    expect(b).toMatchObject({ ok: true, value: { outcome: "existing" } });
    expect(a.ok && b.ok && a.value.job.id === b.value.job.id).toBe(true);
    expect(await db.jobPosting.count()).toBe(1);
    expect(a.ok && a.value.job.reviewUrl).toBe(`/jobs/${a.ok ? a.value.job.id : ""}/apply`);
  });

  it("rejects an invalid posting without writing anything", async () => {
    const userId = await owner();
    const r = await bridgeJob(db, userId, { ...posting(), title: "", description: "short" });
    expect(r).toMatchObject({ ok: false, status: 400, code: "invalid_job" });
    expect(await db.jobPosting.count()).toBe(0);
  });
});

describe("fit check", () => {
  it("is deterministic, reports matched and missing skills and writes nothing", async () => {
    const userId = await owner();
    const before = { jobs: await db.jobPosting.count(), recs: await db.jobRecommendation.count() };
    const input = { posting: { title: "Software Developer Intern", description: "Required: Python, PostgreSQL and Kubernetes. Preferred: React.", jobType: "internship", city: "Calgary", province: "AB" } };
    const a = await bridgeFit(db, userId, input);
    const b = await bridgeFit(db, userId, input);
    expect(a.ok && a.value.modelCalls).toBe(0);
    expect(a).toEqual(b);
    expect(a.ok && a.value.missing.map((m) => m.skill)).toContain("Kubernetes");
    expect({ jobs: await db.jobPosting.count(), recs: await db.jobRecommendation.count() }).toEqual(before);
  });

  it("works on a stored job and refuses an unknown one", async () => {
    const userId = await owner();
    const j = await bridgeJob(db, userId, posting());
    expect((await bridgeFit(db, userId, { jobId: j.ok ? j.value.job.id : "" })).ok).toBe(true);
    expect(await bridgeFit(db, userId, { jobId: "job-missing" })).toMatchObject({ ok: false, status: 404 });
  });
});

describe("documents and versions", () => {
  it("never generates a résumé for a letter-only request, and lists versions to the owner only", async () => {
    const userId = await owner();
    const j = await bridgeJob(db, userId, posting());
    const jobId = j.ok ? j.value.job.id : "";
    expect(await bridgeStartPackage(db, userId, { jobId, documents: "cover_letter" })).toMatchObject({ ok: false, status: 409, code: "no_resume" });
    expect(await db.applicationPackage.count()).toBe(0);
    const started = await bridgeStartPackage(db, userId, { jobId, documents: "resume" });
    const packageId = started.ok ? started.value.package.id : "";
    expect(await bridgeVersions(db, userId, packageId)).toEqual({ ok: true, value: { resume: [], letter: [] } });
    expect(await bridgeVersions(db, randomUUID(), packageId)).toMatchObject({ ok: false, status: 404 });
  });
  it("reports required and preferred skill coverage", async () => {
    const userId = await owner();
    const fit = await bridgeFit(db, userId, { posting: { title: "Developer Intern", description: "Requirements:\nPython\nKubernetes\nNice to have: React" } });
    expect(fit.ok && fit.value.coverage.required).toMatchObject({ total: 2 });
  });
});

describe("history", () => {
  it("lists each job's latest package for its owner only, without writing", async () => {
    const userId = await owner();
    const j = await bridgeJob(db, userId, posting());
    const jobId = j.ok ? j.value.job.id : "";
    await bridgeStartPackage(db, userId, { jobId });
    const before = await db.applicationPackage.count();
    const h = await bridgeHistory(db, userId);
    expect(h.value.items).toMatchObject([{ jobId, client: "bridge", submissionStatus: "not_submitted", submittedAt: null, reviewUrl: `/jobs/${jobId}/apply` }]);
    expect((await bridgeHistory(db, randomUUID())).value.items).toEqual([]);
    expect(await db.applicationPackage.count()).toBe(before);
  });
});

describe("package", () => {
  it("starts one Quick Apply package marked as Bridge (in handoff), never bound to Telegram; a repeat returns it", async () => {
    const userId = await owner();
    const j = await bridgeJob(db, userId, posting());
    const jobId = j.ok ? j.value.job.id : "";
    const [a, b] = await Promise.all([bridgeStartPackage(db, userId, { jobId }), bridgeStartPackage(db, userId, { jobId })]);
    expect([a, b].filter((x) => x.ok && x.value.outcome === "started")).toHaveLength(1);
    const pkg = await db.applicationPackage.findFirstOrThrow();
    expect(pkg).toMatchObject({ source: "web", telegramChatId: null, letterMode: "with_letter", status: "preparing", handoff: { client: "bridge" } });
    expect((await db.applicationEvent.findFirstOrThrow({ where: { type: "package_requested" } })).metadata).toMatchObject({ channel: "bridge" });
    expect(await db.applicationPackage.count()).toBe(1);
    expect(await db.notificationOutbox.count()).toBe(0);
    const again = await bridgeJob(db, userId, posting({ url: (await db.jobPosting.findFirstOrThrow()).postingUrl! }));
    expect(again.ok && again.value.package?.id).toBe(pkg.id);
  });

  it("regenerates one document: a letter keeps the résumé, a résumé starts afresh, and only the package shown is replaced", async () => {
    const userId = await seedOwner(db);
    const seeded = await seedApprovedPackage(db, store, { userId, withLetter: true });
    const old = await db.applicationPackage.findUniqueOrThrow({ where: { id: seeded.packageId } });
    const ask = (documents: "both" | "cover_letter", packageId: string, revision: number) => bridgeStartPackage(db, userId, { jobId: old.jobId, documents, regenerate: { packageId, revision } });
    expect(await ask("cover_letter", old.id, old.revision + 1)).toMatchObject({ ok: false, status: 409, code: "blocked" });
    expect(await db.applicationPackage.count()).toBe(1);

    const letter = await ask("cover_letter", old.id, old.revision);
    expect(letter).toMatchObject({ ok: true, value: { outcome: "started" } });
    const second = await db.applicationPackage.findUniqueOrThrow({ where: { id: letter.ok ? letter.value.package.id : "" } });
    // The résumé is kept, the old letter is not reused, and nothing is approved.
    expect(second).toMatchObject({ resumeId: old.resumeId, coverLetterId: null, resumeRunId: null, letterMode: "with_letter", approvedResumeId: null });
    expect(second.letterRunId).toBeTruthy();
    expect((await db.applicationPackage.findUniqueOrThrow({ where: { id: old.id } })).status).toBe("superseded");
    expect(await ask("both", second.id, second.revision)).toMatchObject({ ok: false, status: 409, code: "still_running" });

    await db.applicationPackage.update({ where: { id: second.id }, data: { status: "review_ready" } });
    const both = await ask("both", second.id, second.revision);
    const third = await db.applicationPackage.findUniqueOrThrow({ where: { id: both.ok ? both.value.package.id : "" } });
    expect(third).toMatchObject({ resumeId: null, coverLetterId: null, letterMode: "with_letter" });
    expect(third.resumeRunId).toBeTruthy();
  });

  it("is blocked when Quick Apply is off", async () => {
    setEnv({ PROREZ_QUICK_APPLY: "off" });
    const userId = await owner();
    const j = await bridgeJob(db, userId, posting());
    expect(await bridgeStartPackage(db, userId, { jobId: j.ok ? j.value.job.id : "" })).toMatchObject({ ok: false, status: 409, code: "blocked" });
    expect(await db.applicationPackage.count()).toBe(0);
  });

  it("status reports the stages while running, hides other owners' packages", async () => {
    const userId = await owner();
    const j = await bridgeJob(db, userId, posting());
    const s = await bridgeStartPackage(db, userId, { jobId: j.ok ? j.value.job.id : "" });
    const id = s.ok ? s.value.package.id : "";
    const st = await bridgePackageStatus(db, userId, id);
    expect(st).toMatchObject({ ok: true, value: { running: true, package: { client: "bridge" }, documents: { resume: false, coverLetter: false } } });
    expect(st.ok && st.value.stages.length).toBeGreaterThan(0);
    const other = await owner();
    expect(await bridgePackageStatus(db, other, id)).toMatchObject({ ok: false, status: 404 });
  });
});

describe("documents", () => {
  it("returns the approved PDF with a matching SHA-256; refuses DOCX until exported", async () => {
    const userId = await seedOwner(db);
    const seeded = await seedApprovedPackage(db, store, { userId, withLetter: true });
    const d = await bridgeDocument(db, store, userId, seeded.packageId, "resume", "pdf");
    expect(d.ok).toBe(true);
    if (d.ok) {
      expect(d.value.sha256).toBe(createHash("sha256").update(d.value.bytes).digest("hex"));
      expect(Buffer.from(d.value.bytes).equals(Buffer.from(seeded.resumePdf))).toBe(true);
      expect(d.value.artifactId).toBe(seeded.resumeId);
    }
    expect((await bridgeDocument(db, store, userId, seeded.packageId, "cover_letter", "pdf")).ok).toBe(true);
    expect(await bridgeDocument(db, store, userId, seeded.packageId, "resume", "docx")).toMatchObject({ ok: false, status: 404, code: "not_exported" });
    expect(await bridgeDocument(db, store, await seedOwner(db), seeded.packageId, "resume", "pdf")).toMatchObject({ ok: false, status: 404 });
  });

  it("refuses a stale approval: a newer version after approval, or a changed approved hash", async () => {
    const userId = await seedOwner(db);
    const seeded = await seedApprovedPackage(db, store, { userId, withLetter: true });
    const pkg = await db.applicationPackage.findUniqueOrThrow({ where: { id: seeded.packageId } });
    // The approved letter's stored hash no longer matches the artifact (tampering or a lost update).
    await db.applicationPackage.update({ where: { id: pkg.id }, data: { approvedCoverLetterHash: "0".repeat(64) } });
    expect(await bridgeDocument(db, store, userId, pkg.id, "cover_letter", "pdf")).toMatchObject({ ok: false, status: 409, code: "stale_approval" });
    // A Studio edit lands after approval: a newer résumé version exists for the application.
    const old = await db.resumeArtifact.findUniqueOrThrow({ where: { id: seeded.resumeId } });
    await db.resumeArtifact.create({ data: { id: `res-${Date.now()}`, applicationId: pkg.applicationId, jobId: pkg.jobId, version: "2", title: "Résumé", generationStatus: "ready", baseTemplate: old.baseTemplate, highlightedSkills: [], userId, content: old.content as object, contentHash: "edited", source: "manual", createdAt: new Date(Date.now() + 1000) } });
    expect(await bridgeDocument(db, store, userId, pkg.id, "resume", "pdf")).toMatchObject({ ok: false, status: 409, code: "stale_approval" });
  });

  it("a revoked Bridge device can no longer authenticate", async () => {
    const userId = await owner();
    const token = await pair(userId, BRIDGE);
    expect((await auth(token, BRIDGE, "bridge")).ok).toBe(true);
    // Revoked through the same function the Settings → Extension page uses.
    for (const d of await db.extensionDevice.findMany({ where: { userId }, select: { id: true } })) await revokeDevice(db, userId, d.id);
    expect((await auth(token, BRIDGE, "bridge")).ok).toBe(false);
  });

  it("builds a draft before approval, stores nothing, and approves nothing", async () => {
    const userId = await seedOwner(db);
    const seeded = await seedApprovedPackage(db, store, { userId, withLetter: true });
    // Back to the state between generation and approval, with the review still running.
    const seen = await db.applicationPackage.findUniqueOrThrow({ where: { id: seeded.packageId } });
    await db.applicationPackage.update({ where: { id: seen.id }, data: { status: "preparing", resumeId: seeded.resumeId, coverLetterId: seen.approvedCoverLetterId, approvedResumeId: null, approvedResumeHash: null, approvedCoverLetterId: null, approvedCoverLetterHash: null, approvedAt: null, approvedBy: null } });
    const snapshot = async () => JSON.stringify([await db.applicationPackage.findMany(), await db.resumeArtifact.findMany(), await db.coverLetterArtifact.findMany(), await db.careerDocumentVersion.findMany(), await db.documentCheck.findMany()]);
    const before = await snapshot();

    const cacheDir = mkdtempSync(join(tmpdir(), "prorez-bridge-drafts-"));
    setEnv({ PROREZ_PDF_CACHE_DIR: cacheDir });
    let html = "", renders = 0;
    const renderer = async () => ({ render: async (h: string) => { html = h; renders++; return Buffer.from("%PDF-1.4 draft"); }, close: async () => undefined });
    const work = () => processNextStudioTask(db, "test-worker", () => undefined, { renderer, store });
    // The web server never renders: the first request queues the worker, and the same request again finds the same task.
    const first = await bridgeDraft(db, userId, seen.id, "resume", "pdf");
    expect(first).toMatchObject({ ok: false, status: 202, code: "preparing", runId: expect.any(String) });
    const runId = String(!first.ok && first.runId);
    expect(await bridgeDraft(db, userId, seen.id, "resume", "pdf")).toMatchObject({ status: 202, runId });
    expect(await bridgeDraft(db, userId, seen.id, "resume", "pdf", runId)).toMatchObject({ status: 202, runId });
    expect(renders).toBe(0);
    expect(await work()).toBe(true);
    const pdf = await bridgeDraft(db, userId, seen.id, "resume", "pdf", runId);
    expect(pdf).toMatchObject({ ok: true, value: { artifactId: seeded.resumeId, format: "pdf", mimeType: "application/pdf", filename: expect.stringMatching(/^DRAFT .*\.pdf$/) } });
    expect(html).toContain("<html");
    // Another click reuses the file; no further task is queued.
    expect(await bridgeDraft(db, userId, seen.id, "resume", "pdf")).toMatchObject({ ok: true });
    expect(await work()).toBe(false);
    // A worker that does not know drafts yet refuses the unapproved version: the owner is told to restart it.
    await db.workflowRun.updateMany({ where: { id: runId }, data: { status: "failed", errorMessage: "Approve this version before exporting it." } });
    rmSync(cacheDir, { recursive: true, force: true });
    expect(await bridgeDraft(db, userId, seen.id, "resume", "pdf", runId)).toMatchObject({ ok: false, status: 409, code: "worker_outdated" });

    const word = await bridgeDraft(db, userId, seen.id, "cover_letter", "docx");
    expect(word.ok && Buffer.from(word.value.bytes.slice(0, 2)).toString()).toBe("PK");
    expect(word.ok && word.value.sha256).toBe(word.ok && createHash("sha256").update(word.value.bytes).digest("hex"));

    expect(await snapshot()).toBe(before);
    // The approved route still refuses, and other owners see nothing.
    expect(await bridgeDocument(db, store, userId, seen.id, "resume", "pdf")).toMatchObject({ ok: false, status: 409, code: "not_approved" });
    expect(await bridgeDraft(db, await seedOwner(db), seen.id, "resume", "pdf", runId)).toMatchObject({ ok: false, status: 404 });
  });

  it("makes a file while the worker is busy with a longer task, and only files", async () => {
    const userId = await seedOwner(db);
    const seeded = await seedApprovedPackage(db, store, { userId, withLetter: true });
    const seen = await db.applicationPackage.findUniqueOrThrow({ where: { id: seeded.packageId } });
    await db.applicationPackage.update({ where: { id: seen.id }, data: { resumeId: seeded.resumeId, coverLetterId: seen.approvedCoverLetterId } });
    const cacheDir = mkdtempSync(join(tmpdir(), "prorez-bridge-lane-"));
    setEnv({ PROREZ_PDF_CACHE_DIR: cacheDir, PROREZ_STUDIO_POLL_SECONDS: "1" });
    let release = () => {}, renders = 0;
    const held = new Promise<void>((done) => { release = done; });
    // The first task takes until it is released, like a review that runs for minutes.
    const renderer = async () => ({ render: async () => { if (++renders === 1) await held; return Buffer.from("%PDF-1.4 draft"); }, close: async () => undefined });
    const long = await bridgeDraft(db, userId, seen.id, "resume", "pdf");
    const longId = String(!long.ok && long.runId);
    const worker = startStudioWorker(db, "test-worker", () => undefined, { renderer, store });
    try {
      await expect.poll(() => renders, { timeout: 10_000 }).toBe(1);
      // An older writing task must wait its turn: the second loop takes files only.
      const writing = `run-${randomUUID()}`;
      await db.workflowRun.create({ data: { id: writing, applicationId: seen.applicationId, userId, kind: "cover_letter", task: "cover_letter", status: "queued", startedAt: new Date(), provider: "codex", payload: {} } });
      const file = await bridgeDraft(db, userId, seen.id, "cover_letter", "pdf");
      const fileId = String(!file.ok && file.runId);
      await expect.poll(async () => (await bridgeDraft(db, userId, seen.id, "cover_letter", "pdf", fileId)).ok, { timeout: 10_000 }).toBe(true);
      const status = async (id: string) => (await db.workflowRun.findUniqueOrThrow({ where: { id } })).status;
      expect(await status(longId)).toBe("running");
      expect(await status(writing)).toBe("queued");
      expect(await claimStudioTask(db, "files", 60_000, new Date(), { only: "export" })).toBeNull();
      await db.workflowRun.delete({ where: { id: writing } });
    } finally {
      release();
      await worker.stop();
      rmSync(cacheDir, { recursive: true, force: true });
    }
    expect((await db.workflowRun.findUniqueOrThrow({ where: { id: longId } })).status).toBe("succeeded");
  });

  it("has the worker export an approved version that has no files yet, then serves them", async () => {
    const userId = await seedOwner(db);
    const seeded = await seedApprovedPackage(db, store, { userId, withLetter: true });
    await db.careerDocument.deleteMany({ where: { userId } });
    const first = await bridgeDocument(db, store, userId, seeded.packageId, "resume", "pdf");
    expect(first).toMatchObject({ ok: false, status: 202, code: "preparing" });
    const runId = String(!first.ok && first.runId);
    expect(await db.workflowRun.findUnique({ where: { id: runId } })).toMatchObject({ task: "export", provider: "local", dedupeKey: `export:${seeded.resumeId}:approved` });
    // Another owner can neither see nor continue the task.
    expect(await bridgeDocument(db, store, await seedOwner(db), seeded.packageId, "resume", "pdf", runId)).toMatchObject({ ok: false, status: 404 });
    expect(await processNextStudioTask(db, "test-worker", () => undefined, { store })).toBe(true);
    const pdf = await bridgeDocument(db, store, userId, seeded.packageId, "resume", "pdf", runId);
    expect(pdf.ok ? Buffer.from(pdf.value.bytes.slice(0, 5)).toString() : pdf).toBe("%PDF-");
    expect(await bridgeDocument(db, store, userId, seeded.packageId, "resume", "docx")).toMatchObject({ ok: true });
  });

  it("has no draft before the document is generated", async () => {
    const userId = await owner();
    const j = await bridgeJob(db, userId, posting());
    const s = await bridgeStartPackage(db, userId, { jobId: j.ok ? j.value.job.id : "" });
    expect(await bridgeDraft(db, userId, s.ok ? s.value.package.id : "", "resume", "docx")).toMatchObject({ ok: false, status: 409, code: "not_generated" });
  });

  it("refuses files of a package that is not approved", async () => {
    const userId = await owner();
    const j = await bridgeJob(db, userId, posting());
    const s = await bridgeStartPackage(db, userId, { jobId: j.ok ? j.value.job.id : "" });
    expect(await bridgeDocument(db, store, userId, s.ok ? s.value.package.id : "", "resume", "pdf")).toMatchObject({ ok: false, status: 409, code: "not_approved" });
  });
});

describe("bridge capture from a LinkedIn card", () => {
  const card = { url: "https://www.linkedin.com/jobs/view/4100000555/", company: "Contoso", description: "Required: Python, PostgreSQL and React. You will build internal tools and data pipelines with the platform team." };

  it("takes the level from the title and keeps a stated location", async () => {
    const userId = await seedOwner(db);
    const r = await bridgeJob(db, userId, { ...card, title: "Platform Intern", location: "Calgary, AB (Hybrid)" });
    expect(r.ok).toBe(true);
    const job = await db.jobPosting.findFirstOrThrow({ where: { title: "Platform Intern" }, select: { jobType: true, locations: { select: { city: true } } } });
    expect(job).toEqual({ jobType: "internship", locations: [{ city: "Calgary" }] });
  });

  it("asks for the level when the title states none, and saves no unstated arrangement", async () => {
    const userId = await seedOwner(db);
    const asked = await bridgeJob(db, userId, { ...card, title: "Software Developer", location: "Calgary, AB" });
    expect(asked).toMatchObject({ ok: false, status: 409, code: "job_type_needed" });
    expect(await db.jobPosting.count({ where: { title: "Software Developer" } })).toBe(0);
    const saved = await bridgeJob(db, userId, { ...card, title: "Software Developer", location: "Calgary, AB", jobType: "new_grad" });
    expect(saved.ok).toBe(true);
    expect((await db.jobPosting.findFirstOrThrow({ where: { title: "Software Developer" }, select: { locations: true } })).locations).toEqual([]);
  });

  it("reads a card's location and level for the fit check", async () => {
    const userId = await seedOwner(db);
    const posting = { title: "Software Developer Intern", description: card.description };
    const bare = await bridgeFit(db, userId, { posting });
    const placed = await bridgeFit(db, userId, { posting: { ...posting, location: "Calgary, AB (Hybrid)" } });
    const stated = await bridgeFit(db, userId, { posting: { ...posting, jobType: "internship", city: "Calgary", province: "AB", arrangement: "hybrid" } });
    expect(bare.ok && placed.ok && stated.ok).toBe(true);
    if (placed.ok && stated.ok) expect({ category: placed.value.category, score: placed.value.score }).toEqual({ category: stated.value.category, score: stated.value.score });
  });
});
