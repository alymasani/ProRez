/**
 * M20.1A egress-mitigation regression tests against isolated PostgreSQL (_test DB).
 * Uses bounded query instrumentation (`instrumentPool`) to verify query-count and
 * payload-byte reductions while preserving Quick Apply approval safety, ATS sync
 * correctness, and Telegram alert delivery (0 AI calls, 0 live Telegram requests).
 */
import { randomUUID } from "node:crypto";
import pg from "pg";
import { PrismaPg } from "@prisma/adapter-pg";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PrismaClient } from "@/lib/generated/prisma/client";
import { createDbDiagnostics, instrumentPool } from "@/lib/db/diagnostics";
import { fakeTransport } from "@/lib/ats/__fixtures__/transport";
import { syncBoard } from "@/lib/ats/sync";
import type { AtsAdapter, ProviderPosting } from "@/lib/ats/types";
import { refreshRecommendations } from "@/lib/recommend/service";
import { enqueueJobNotifications, saveNotificationPreferences } from "@/lib/telegram/alerts";
import type { TelegramApi } from "@/lib/telegram/api";
import { runPackageCoordinator } from "@/lib/quick-apply/telegram";
import { approvePackage, claimPackages, packageView, releasePackage } from "@/lib/quick-apply/service";
import { importMasterResume, loadEvidence, parseMasterMarkdown } from "@/lib/studio/master";
import { claimNotifications } from "@/lib/telegram/outbox";
import { saveResumeEdit } from "@/lib/studio/service";
import { createSourceAndJob, truncateAll } from "./helpers";
import { requireTestDatabaseUrl } from "./test-database";

const pool = new pg.Pool({ connectionString: requireTestDatabaseUrl(), max: 5 });
const diag = createDbDiagnostics({ maxEntries: 300 });
instrumentPool(pool, diag);
const db = new PrismaClient({ adapter: new PrismaPg(pool) });

const ENV = {
  PROREZ_QUICK_APPLY: "on",
  PROREZ_QUICK_APPLY_SECRET: "m20-1-egress-test-secret-0123456789",
  PROREZ_PUBLIC_URL: "https://prorez.example.com",
  PROREZ_INTEL_EVIDENCE: "structured",
} as const;
let savedEnv: Record<string, string | undefined> = {};

function setEnv(entries: Record<string, string>) {
  for (const [k, v] of Object.entries(entries)) {
    if (!(k in savedEnv)) savedEnv[k] = process.env[k];
    process.env[k] = v;
  }
}

function mockTelegram(): TelegramApi {
  return {
    updates: vi.fn(),
    getMe: vi.fn(),
    answerCallback: vi.fn().mockResolvedValue(undefined),
    send: vi.fn().mockResolvedValue(BigInt(7001)),
    edit: vi.fn().mockResolvedValue(undefined),
    sendDocument: vi.fn().mockResolvedValue(BigInt(9001)),
  };
}

const MD = `# Jordan Lee

+1 403 555 0199 | [jordan@example.com](mailto:jordan@example.com) | Calgary, AB

## Experience

### Software Intern — Acme Systems
*TypeScript, PostgreSQL* | Calgary, AB | May 2025 – Aug. 2025
- Built automated test pipelines reducing build failures by 35%
`;

beforeEach(async () => {
  savedEnv = {};
  setEnv(ENV);
  await truncateAll(db);
  diag.reset();
});

afterEach(() => {
  for (const [k, v] of Object.entries(savedEnv)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
});

afterAll(async () => {
  await db.$disconnect();
  await pool.end();
});

describe("M20.1A egress mitigations", () => {
  it("Quick Apply coordinator: zero leases, zero evidence loads, and zero document_checks reads on idle settled packages, while preserving Studio edit invalidation", async () => {
    const user = await db.appUser.create({ data: { authSubject: randomUUID(), role: "owner" } });
    await importMasterResume(db, user.id, parseMasterMarkdown(MD));
    const now = new Date();
    await db.telegramConnection.create({ data: { userId: user.id, chatId: BigInt(99), telegramUserId: BigInt(99), linkedAt: now } });
    await createSourceAndJob(db, "job-m201-qa");
    await db.jobPosting.update({ where: { id: "job-m201-qa" }, data: { title: "Software Intern", company: "Northwind", description: "Required: TypeScript and PostgreSQL." } });
    const app = await db.application.create({ data: { id: "app-m201-qa", jobId: "job-m201-qa", mode: "quick_apply", userId: user.id } });
    const resumeContent = {
      kind: "resume" as const,
      header: { name: "Jordan Lee", headline: "", email: "jordan@example.com", phone: "+1 403 555 0199", location: "Calgary, AB", links: [] },
      summary: { text: "", sourceIds: [], origin: "master" as const },
      skills: [], entries: [], awards: [], sectionOrder: ["experience" as const], pageLimit: 1 as const,
    };
    const resume = await db.resumeArtifact.create({
      data: { id: "res-m201-1", applicationId: app.id, jobId: "job-m201-qa", userId: user.id, version: "1", title: "V1", baseTemplate: "classic", content: resumeContent as object, contentHash: "hash-res-1", approvedAt: now },
    });
    const letter = await db.coverLetterArtifact.create({
      data: {
        id: "let-m201-1", applicationId: app.id, jobId: "job-m201-qa", userId: user.id, version: "1", title: "L1", baseTemplate: "classic", tone: "formal", wordCount: 50,
        content: {
          kind: "cover_letter",
          header: resumeContent.header,
          date: "2026-12-14",
          recipient: { company: "Northwind", lines: ["Hiring Team", "Calgary, AB"] },
          greeting: "Dear Hiring Team,",
          paragraphs: [{ id: "p-1", text: "Interest in building automated test pipelines.", sourceIds: [], origin: "ai" }],
          closing: "Sincerely,",
          signature: "Jordan Lee",
          tone: "formal",
          length: "standard",
          basis: { resumeVersionId: resume.id, resumeContentHash: "hash-res-1" },
        } as object,
        contentHash: "hash-let-1", approvedAt: now,
      },
    });
    const reviewRun = await db.workflowRun.create({ data: { id: "run-rev-1", applicationId: app.id, userId: user.id, kind: "resume", task: "alignment", status: "succeeded", startedAt: now } });
    const letterRevRun = await db.workflowRun.create({ data: { id: "run-lrev-1", applicationId: app.id, userId: user.id, kind: "cover_letter", task: "alignment", status: "succeeded", startedAt: now } });
    const pkg = await db.applicationPackage.create({
      data: {
        userId: user.id, applicationId: app.id, jobId: "job-m201-qa", generation: 1, status: "approved",
        letterMode: "with_letter", source: "telegram", revision: 1,
        resumeId: resume.id, coverLetterId: letter.id, reviewRunId: reviewRun.id, letterReviewRunId: letterRevRun.id,
        approvedResumeId: resume.id, approvedCoverLetterId: letter.id, approvedResumeHash: "hash-res-1", approvedCoverLetterHash: "hash-let-1",
        approvedAt: now, approvedBy: user.id, telegramChatId: BigInt(99), progressMessageId: BigInt(7001), progressHash: "settled-hash",
        readyNotifiedRevision: 1, createdAt: now, updatedAt: now,
      },
    });

    const api = mockTelegram();
    diag.reset();

    // 5 consecutive idle coordinator passes: must claim 0 packages and perform 0 evidence/check queries.
    for (let i = 0; i < 5; i++) {
      expect(await runPackageCoordinator(db, "worker-idle", api, new Date(now.getTime() + i * 5000))).toBe(0);
    }
    const idleSnap = diag.snapshot(50);
    const hasTable = (tbl: string) => idleSnap.topByCalls.some((q) => q.fingerprint.includes(`"${tbl}"`) || q.fingerprint.includes(tbl));
    expect(hasTable("resume_accomplishments")).toBe(false);
    expect(hasTable("evidence_claims")).toBe(false);
    expect(hasTable("contributions")).toBe(false);
    expect(hasTable("experiences")).toBe(false);
    expect(hasTable("document_checks")).toBe(false);
    expect(idleSnap.totalRowsAffected).toBe(0);

    // `updated_at` must not have been bumped by idle passes or by releasePackage.
    const unchangedPkg = await db.applicationPackage.findUniqueOrThrow({ where: { id: pkg.id } });
    expect(unchangedPkg.updatedAt.getTime()).toBe(now.getTime());

    // Explicit releasePackage test: must not bump updated_at.
    await db.applicationPackage.update({ where: { id: pkg.id }, data: { leaseOwner: "w-rel", leaseExpiresAt: new Date(now.getTime() + 60_000) } });
    const beforeRelease = (await db.applicationPackage.findUniqueOrThrow({ where: { id: pkg.id } })).updatedAt.getTime();
    await new Promise((r) => setTimeout(r, 15));
    await releasePackage(db, "w-rel", pkg.id);
    const afterRelease = (await db.applicationPackage.findUniqueOrThrow({ where: { id: pkg.id } })).updatedAt.getTime();
    expect(afterRelease).toBe(beforeRelease);

    // Studio edit after approval: coordinator MUST immediately claim, rebind, and invalidate approval!
    const edit = await saveResumeEdit(db, user.id, { parentId: resume.id, content: { ...resumeContent, header: { ...resumeContent.header, name: "Jordan R. Lee" } } });
    expect(edit.ok).toBe(true);
    expect(await runPackageCoordinator(db, "worker-edit", api, new Date(now.getTime() + 30_000))).toBe(1);
    const invalidated = await db.applicationPackage.findUniqueOrThrow({ where: { id: pkg.id } });
    expect(invalidated.status).toBe("review_ready");
    expect(invalidated.approvedAt).toBeNull();
    expect(invalidated.approvedResumeId).toBeNull();
    expect(invalidated.revision).toBe(2);
    expect(invalidated.resumeId).not.toBe(resume.id);

    // Stale approval with old revision must still fail closed.
    const staleApprove = await approvePackage(db, user.id, pkg.id, 1, new Date(now.getTime() + 31_000));
    expect(staleApprove.ok).toBe(false);

    // Once settled again, idle coordinator returns to 0 claims.
    expect(await claimPackages(db, "worker-after", new Date(now.getTime() + 35_000))).toEqual([]);

    // Dirty panel (M20E progressHash: null): claimed when Telegram API is present, skipped when api is null.
    await db.applicationPackage.update({ where: { id: pkg.id }, data: { progressHash: null } });
    expect(await runPackageCoordinator(db, "worker-no-api", null, new Date(now.getTime() + 40_000))).toBe(0);
    expect(await runPackageCoordinator(db, "worker-with-api", api, new Date(now.getTime() + 41_000))).toBe(1);
    expect((await db.applicationPackage.findUniqueOrThrow({ where: { id: pkg.id } })).progressHash).toBeTruthy();

    // Revoked Telegram connection + unnotified ready package: never loops on claimPackages.
    await db.applicationPackage.update({ where: { id: pkg.id }, data: { readyNotifiedRevision: null } });
    await db.telegramConnection.deleteMany({ where: { userId: user.id } });
    expect(await runPackageCoordinator(db, "worker-revoked", api, new Date(now.getTime() + 45_000))).toBe(0);
  });

  it("ATS sync: eliminates no-op source_observations UPDATEs for skipped unknown postings while still touching known ones", async () => {
    await db.jobSource.upsert({
      where: { id: "src-greenhouse" },
      create: { id: "src-greenhouse", provider: "greenhouse", label: "Greenhouse", description: "Greenhouse ATS", enabled: true, integrationStatus: "connected" },
      update: {},
    });
    const board = await db.employerBoard.create({
      data: {
        provider: "greenhouse", employerName: "GlobalCo", boardToken: "globalco", boardUrl: "https://boards.greenhouse.io/globalco",
        enabled: true, pollIntervalMinutes: 360,
      },
    });
    // One previously known observation that now fails filtering (e.g. role became US-only).
    await createSourceAndJob(db, "job-known-1");
    const knownObs = await db.sourceObservation.create({
      data: {
        jobId: "job-known-1", sourceId: "src-greenhouse", boardId: board.id,
        atsProvider: "greenhouse", atsBoardToken: "globalco", atsPostingId: "known-1",
        firstSeenAt: new Date(Date.now() - 86_400_000), lastSeenAt: new Date(Date.now() - 86_400_000),
      },
    });

    const postings: ProviderPosting[] = [
      // 1 previously known posting that is now skipped (US location)
      {
        postingId: "known-1", title: "Software Engineer Intern", locationTexts: ["San Francisco, CA, USA"], structuredLocations: [], workplace: "onsite",
        url: "https://boards.greenhouse.io/globalco/jobs/known-1", descriptionText: "Work in SF.", publishedAt: null, publishedAtKind: "none",
        metadata: {}, employmentType: "intern", department: "Eng",
      },
      // 40 unknown skipped postings (US / Senior)
      ...Array.from({ length: 40 }, (_, i) => ({
        postingId: `us-${i}`, title: "Senior Staff Engineer", locationTexts: ["New York, NY, USA"], structuredLocations: [], workplace: "onsite" as const,
        url: `https://boards.greenhouse.io/globalco/jobs/us-${i}`, descriptionText: "Senior role in NYC.",
        publishedAt: null, publishedAtKind: "none" as const, metadata: {}, employmentType: "full-time", department: "Eng",
      })),
    ];

    const adapter: AtsAdapter = {
      provider: "greenhouse",
      documentation: "test",
      fetchPostings: async () => ({ postings, complete: true, incompleteReason: null, requests: 1, warnings: [] }),
    };
    const { transport } = fakeTransport({});

    diag.reset();
    const res = await syncBoard(db, board.id, { transport, adapter, trigger: "scheduled" });
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.value.fetched).toBe(41);
      expect(res.value.skipped).toBe(41);
    }

    // Known observation WAS touched.
    const refreshed = await db.sourceObservation.findUniqueOrThrow({ where: { id: knownObs.id } });
    expect(refreshed.lastSeenAt.getTime()).toBeGreaterThan(knownObs.lastSeenAt.getTime());

    // Total source_observations UPDATEs must be 1 (only the known one), NOT 41!
    const snap = diag.snapshot(50);
    const obsUpdates = snap.topByCalls
      .filter((q) => q.fingerprint.startsWith('UPDATE "public"."source_observations"'))
      .reduce((sum, q) => sum + q.calls, 0);
    expect(obsUpdates).toBe(1);
  });

  it("Recommendations & alerts: skips profile hydration when 0 jobs pending and skips already-handled jobs on idle alert passes", async () => {
    const user = await db.appUser.create({ data: { authSubject: randomUUID(), role: "owner" } });
    const now = new Date();
    await db.telegramConnection.create({ data: { userId: user.id, chatId: BigInt(88), telegramUserId: BigInt(88), linkedAt: new Date(now.getTime() - 86_400_000) } });
    await saveNotificationPreferences(db, user.id, {
      enabled: true, instantAlerts: true, dailyDigest: false, weeklyDigest: false, digestHour: 8, minRelevance: 55,
      regions: ["calgary", "alberta", "remote_canada", "other_canada"], roleCategories: [],
      bestAlerts: true, transferableAlerts: true, growthDigest: true, stretchAlerts: false, technicalInternships: true,
      quietStart: "", quietEnd: "", timeZone: "America/Edmonton",
    });

    await createSourceAndJob(db, "job-m201-rec");
    await db.jobPosting.update({
      where: { id: "job-m201-rec" },
      data: {
        title: "Software Developer Intern", company: "MapleTech", jobType: "internship",
        description: "Build APIs with Python, TypeScript, and PostgreSQL. " + "x".repeat(4000),
        createdAt: new Date(now.getTime() - 3600_000),
        locations: { create: { position: 0, city: "Calgary", province: "AB", arrangement: "hybrid" } },
      },
    });

    // Initial pass: scores the job and enqueues its alert.
    expect(await refreshRecommendations(db, user.id)).toBe(1);
    expect(await enqueueJobNotifications(db, user.id, now)).toBe(1);

    // Idle second pass: must NOT load user_skills/skill_evidence and must return 0 job_postings rows.
    diag.reset();
    expect(await refreshRecommendations(db, user.id)).toBe(0);
    expect(await enqueueJobNotifications(db, user.id, now)).toBe(0);

    const snap = diag.snapshot(50);
    const callsFor = (tbl: string) => snap.topByCalls.filter((q) => q.fingerprint.includes(`"${tbl}"`)).reduce((s, q) => s + q.calls, 0);
    const rowsFor = (tbl: string) => snap.topByCalls.filter((q) => q.fingerprint.includes(`"${tbl}"`)).reduce((s, q) => s + q.rowsReturned, 0);
    expect(callsFor("user_skills")).toBe(0);
    expect(callsFor("skill_evidence")).toBe(0);
    expect(rowsFor("job_postings")).toBe(0);
    expect(rowsFor("job_recommendations")).toBe(0);

    // A brand-new job arriving later is still scored and alerted immediately!
    await createSourceAndJob(db, "job-m201-rec-2");
    await db.jobPosting.update({
      where: { id: "job-m201-rec-2" },
      data: {
        title: "Backend Co-op Student", company: "Chinook Labs", jobType: "co_op",
        description: "Build distributed services in Go and PostgreSQL.",
        createdAt: new Date(now.getTime() - 60_000),
        locations: { create: { position: 0, city: "Calgary", province: "AB", arrangement: "onsite" } },
      },
    });
    expect(await refreshRecommendations(db, user.id)).toBe(1);
    expect(await enqueueJobNotifications(db, user.id, now)).toBe(1);

    // Changed preferences: a previously skipped job (outside region filter) becomes eligible immediately once preferences expand.
    await saveNotificationPreferences(db, user.id, {
      enabled: true, instantAlerts: true, dailyDigest: false, weeklyDigest: false, digestHour: 8, minRelevance: 55,
      regions: ["calgary"], roleCategories: [], bestAlerts: true, transferableAlerts: true, growthDigest: true,
      stretchAlerts: false, technicalInternships: true, quietStart: "", quietEnd: "", timeZone: "America/Edmonton",
    });
    await createSourceAndJob(db, "job-m201-ontario");
    await db.jobPosting.update({
      where: { id: "job-m201-ontario" },
      data: {
        title: "Software Engineering Intern", company: "TorontoTech", jobType: "internship",
        description: "Build TypeScript services in Toronto.",
        createdAt: new Date(now.getTime() - 30_000),
        locations: { create: { position: 0, city: "Toronto", province: "ON", arrangement: "hybrid" } },
      },
    });
    expect(await refreshRecommendations(db, user.id)).toBe(1);
    expect(await enqueueJobNotifications(db, user.id, now)).toBe(0); // skipped due to region=calgary
    await saveNotificationPreferences(db, user.id, {
      enabled: true, instantAlerts: true, dailyDigest: false, weeklyDigest: false, digestHour: 8, minRelevance: 55,
      regions: ["calgary", "other_canada"], roleCategories: [], bestAlerts: true, transferableAlerts: true, growthDigest: true,
      stretchAlerts: false, technicalInternships: true, quietStart: "", quietEnd: "", timeZone: "America/Edmonton",
    });
    expect(await enqueueJobNotifications(db, user.id, now)).toBe(1); // immediately alerted once region expanded
  });

  it("Phase 1 (M20.1F): batches unchanged ATS observation touches into 1 UPDATE, reuses preloaded evidence in packageView, and gates stale outbox sweeps", async () => {
    await db.jobSource.upsert({
      where: { id: "src-greenhouse" },
      create: { id: "src-greenhouse", provider: "greenhouse", label: "Greenhouse", description: "Greenhouse ATS", enabled: true, integrationStatus: "connected" },
      update: {},
    });
    const board = await db.employerBoard.create({
      data: {
        provider: "greenhouse", employerName: "BatchCo", boardToken: "batchco", boardUrl: "https://boards.greenhouse.io/batchco",
        enabled: true, pollIntervalMinutes: 360,
      },
    });

    const postings: ProviderPosting[] = Array.from({ length: 10 }, (_, i) => ({
      postingId: `ca-${i}`,
      title: `Software Developer Intern ${i}`,
      locationTexts: ["Calgary, AB, Canada"],
      structuredLocations: [],
      workplace: "hybrid" as const,
      url: `https://boards.greenhouse.io/batchco/jobs/ca-${i}`,
      descriptionText: "Entry-level Canadian software internship building TypeScript and PostgreSQL services.",
      publishedAt: null,
      publishedAtKind: "none" as const,
      metadata: {},
      employmentType: "intern",
      department: "Engineering",
    }));

    const adapter: AtsAdapter = {
      provider: "greenhouse",
      documentation: "test",
      fetchPostings: async () => ({ postings, complete: true, incompleteReason: null, requests: 1, warnings: [] }),
    };
    const { transport } = fakeTransport({});

    // First sync: ingests all 10 jobs
    const first = await syncBoard(db, board.id, { transport, adapter, trigger: "scheduled" });
    expect(first.ok).toBe(true);
    if (first.ok) expect(first.value.created).toBe(10);

    // Second sync with identical postings: must batch all 10 unchanged observation touches into ONE UPDATE!
    diag.reset();
    const second = await syncBoard(db, board.id, { transport, adapter, trigger: "scheduled" });
    expect(second.ok).toBe(true);
    if (second.ok) {
      expect(second.value.unchanged).toBe(10);
      expect(second.value.created).toBe(0);
    }
    const batchSnap = diag.snapshot(50);
    const obsUpdates = batchSnap.topByCalls
      .filter((q) => q.fingerprint.startsWith('UPDATE "public"."source_observations"'))
      .reduce((sum, q) => sum + q.calls, 0);
    expect(obsUpdates).toBe(1);

    // packageView with preloaded evidence performs ZERO evidence-table queries
    const user = await db.appUser.create({ data: { authSubject: randomUUID(), role: "owner" } });
    await importMasterResume(db, user.id, parseMasterMarkdown(MD));
    const preloadedEvidence = await loadEvidence(db, user.id);
    const firstJob = await db.jobPosting.findFirstOrThrow();
    const app = await db.application.create({ data: { id: "app-m201-p1", jobId: firstJob.id, mode: "quick_apply", userId: user.id } });
    const pkg = await db.applicationPackage.create({
      data: {
        userId: user.id, applicationId: app.id, jobId: firstJob.id, generation: 1,
        status: "review_ready", letterMode: "resume_only", source: "web", revision: 1,
      },
    });

    diag.reset();
    const view = await packageView(db, pkg, { evidence: preloadedEvidence });
    expect(view.package.id).toBe(pkg.id);
    const viewSnap = diag.snapshot(50);
    expect(viewSnap.topByCalls.some((q) => q.fingerprint.includes("resume_accomplishments"))).toBe(false);
    expect(viewSnap.topByCalls.some((q) => q.fingerprint.includes("evidence_claims"))).toBe(false);
    expect(viewSnap.topByCalls.some((q) => q.fingerprint.includes("experiences"))).toBe(false);

    // claimNotifications with sweepStale=false skips the stale-reset UPDATE query
    diag.reset();
    expect(await claimNotifications(db, "worker-nosweep", new Date(), 5, { sweepStale: false })).toEqual([]);
    const outboxSnap = diag.snapshot(50);
    const staleResetUpdates = outboxSnap.topByCalls.filter(
      (q) => q.fingerprint.startsWith('UPDATE "public"."notification_outbox"') && q.fingerprint.includes("pending"),
    );
    expect(staleResetUpdates.length).toBe(0);
  });
});
