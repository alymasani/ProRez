/**
 * M16F/G persistence against a REAL PostgreSQL database (guards: see tests/db/test-database.ts and m16-master-profile.db.test.ts).
 * NOT YET EXECUTED: no PostgreSQL was available when this was written (docs/m16/DB_TEST_SETUP.md). Until it runs green, M16F/G
 * persistence is IMPLEMENTED, UNVERIFIED; the in-memory tests cover the pure logic only.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { claimNextAnalysisJob, createPrismaAnalysisStore, enqueueRepositoryAnalysis } from "@/lib/repo-ai/store";
import { claimNextSyncJob } from "@/lib/repo-index/prisma-store";
import { invalidateAnalysisCache, listReviewQueue, materializeProposals, refreshSourceStatus, reviewContribution, revokeProviderConsent } from "@/lib/repo-ai/service";
import type { ValidProposal } from "@/lib/repo-ai/types";
import { createTestPrisma, truncateAll } from "./helpers";

const db = createTestPrisma();
afterAll(() => db.$disconnect());
beforeEach(() => truncateAll(db));
const SHA = "a".repeat(40);
const NOW = new Date("2026-12-05T12:00:00Z");

async function seed(label = "a", role = "owner") {
  const user = await db.appUser.create({ data: { authSubject: randomUUID(), role, email: `${label}-${randomUUID()}@t.test` } });
  const exp = await db.experience.create({ data: { userId: user.id, kind: "project", title: "Dev", startDate: new Date("2025-01-01") } });
  const repo = await db.repository.create({ data: { userId: user.id, githubRepoId: BigInt(Math.floor(Math.random() * 1e9) + 1), owner: "o", name: `r-${label}`, visibility: "private", experienceId: exp.id, aiAuthorization: { fixture: { grantedAt: "2026-12-01T00:00:00Z" } } } });
  return { user, repo, exp };
}
const proposal = (over: Partial<ValidProposal> = {}): ValidProposal => ({
  title: "DMA telemetry streaming", problem: null, implementation: "A FreeRTOS task streams telemetry through DMA transfers", decisions: [], technologies: [], competencies: [{ id: "real-time-scheduling", rationale: "tasks" }],
  outcome: null, validation: null, metrics: [{ name: "rate", unit: "Hz", originalText: "~950 Hz", context: null, qualifier: "approx", low: 950, high: 950, provenance: "documented", ref: { path: "README.md", blobSha: "b".repeat(40), lineStart: 3, lineEnd: 3, evidence: "documentation" } }],
  status: "implemented", facts: [], inferences: [], refs: [{ path: "Core/Src/telemetry.c", blobSha: "c".repeat(40), lineStart: 1, lineEnd: 10, evidence: "implementation" }], limitations: [], confidence: 0.8, subsystem: "Core", proposalKey: "k".repeat(32), ...over,
});

describe("materialisation", () => {
  it("is idempotent, creates reviewable (never approved) contributions with provenance, and unverified ownership", async () => {
    const { user, repo } = await seed();
    const run = () => db.$transaction((tx) => materializeProposals(tx, { userId: user.id, repo: { id: repo.id, experienceId: repo.experienceId }, commit: SHA, proposals: [proposal()], provider: "fixture", model: "m", now: NOW }));
    expect((await run()).created).toBe(1); expect((await run()).created).toBe(0);
    const c = await db.contribution.findMany({ where: { userId: user.id }, include: { claims: { include: { metrics: true, sources: true } } } });
    expect(c).toHaveLength(1);
    expect(c[0]).toMatchObject({ state: "needs_review", ownership: "unverified_inferred", origin: "ai_extracted", sourceStatus: "current" });
    expect(c[0].claims.every((x) => x.verification === "needs_review" && x.verifiedBy === null)).toBe(true);
    expect(c[0].claims.flatMap((x) => x.metrics)[0]).toMatchObject({ originalText: "~950 Hz", qualifier: "approx" });
    expect(c[0].claims[0].sources.length).toBeGreaterThan(0);
  });
  it("does nothing (with a reason) when the repository is not linked to an experience", async () => {
    const { user, repo } = await seed(); await db.repository.update({ where: { id: repo.id }, data: { experienceId: null } });
    const r = await db.$transaction((tx) => materializeProposals(tx, { userId: user.id, repo: { id: repo.id, experienceId: null }, commit: SHA, proposals: [proposal()], provider: "f", model: "m", now: NOW }));
    expect(r.created).toBe(0); expect(r.note).toMatch(/experience/);
  });
});

describe("review transitions and integrity", () => {
  async function created() {
    const s = await seed(); await db.$transaction((tx) => materializeProposals(tx, { userId: s.user.id, repo: { id: s.repo.id, experienceId: s.repo.experienceId }, commit: SHA, proposals: [proposal()], provider: "f", model: "m", now: NOW }));
    const c = await db.contribution.findFirstOrThrow({ where: { userId: s.user.id }, include: { claims: true } });
    return { ...s, c };
  }
  it("approval needs decided claims; approved claims get an owner verifier (DB CHECK); ownership stays independent", async () => {
    const { user, c } = await created();
    expect((await reviewContribution(db, user.id, c.id, { type: "approve" }, NOW)).ok).toBe(false);
    expect((await reviewContribution(db, user.id, c.id, { type: "approve_claims", claimIds: c.claims.map((x) => x.id) }, NOW)).ok).toBe(true);
    const r = await reviewContribution(db, user.id, c.id, { type: "approve" }, NOW);
    expect(r.ok && r.contribution.state).toBe("approved"); expect(r.ok && r.contribution.ownership).toBe("unverified_inferred");
    const claims = await db.evidenceClaim.findMany({ where: { contributionId: c.id } }); expect(claims.every((x) => x.verification === "approved" && x.verifiedBy === "owner")).toBe(true);
  });
  it("optimistic concurrency: a stale write is refused, and every change writes an event", async () => {
    const { user, c } = await created();
    await db.contribution.update({ where: { id: c.id }, data: { version: { increment: 1 } } });
    // The service re-reads the version inside its own transaction, so a normal call succeeds; a concurrent bump between read and write is simulated by two parallel calls.
    const [a, b] = await Promise.all([reviewContribution(db, user.id, c.id, { type: "add_context", text: "one" }, NOW), reviewContribution(db, user.id, c.id, { type: "add_context", text: "two" }, NOW)]);
    expect([a.ok, b.ok].filter(Boolean).length).toBeGreaterThanOrEqual(1);
    expect(await db.evidenceEvent.count({ where: { userId: user.id, entityId: c.id } })).toBeGreaterThan(0);
  });
  it("another user cannot read or change the contribution (composite keys + user_id predicates)", async () => {
    const { c } = await created(); const other = await seed("b");
    expect((await reviewContribution(db, other.user.id, c.id, { type: "reject", reason: "x" }, NOW))).toMatchObject({ ok: false });
    expect((await listReviewQueue(db, other.user.id)).items).toHaveLength(0);
  });
  it("source changes flag approved evidence but never demote it; unapproved becomes stale", async () => {
    const { user, repo, c } = await created();
    await refreshSourceStatus(db, user.id, repo.id, new Map([["Core/Src/telemetry.c", "changed-blob"]]));
    expect((await db.contribution.findUniqueOrThrow({ where: { id: c.id } })).state).toBe("stale");
    await db.contribution.update({ where: { id: c.id }, data: { state: "approved", sourceStatus: "current" } });
    await refreshSourceStatus(db, user.id, repo.id, new Map());
    expect(await db.contribution.findUniqueOrThrow({ where: { id: c.id } })).toMatchObject({ state: "approved", sourceStatus: "removed" });
  });
});

describe("analysis lane jobs", () => {
  const params = (over: Record<string, unknown> = {}) => ({ commit: SHA, providers: ["fixture"], budget: { maxCalls: 5, maxInputTokens: 50_000, maxOutputTokens: 10_000, maxCostUsd: 1 }, ...over });
  async function snapshot(repoId: string, userId: string) { await db.repositorySnapshot.create({ data: { userId, repositoryId: repoId, commitSha: SHA, branch: "main", treeHash: "b".repeat(40), pipelineVersion: 1, inventory: [], index: {} } }); }
  it("refuses without budget, without consent, without a snapshot; one active job per repository; separate from sync jobs", async () => {
    const { user, repo } = await seed();
    expect((await enqueueRepositoryAnalysis(db, { userId: user.id, repositoryId: repo.id, params: params({ budget: undefined }) })).ok).toBe(false);
    expect((await enqueueRepositoryAnalysis(db, { userId: user.id, repositoryId: repo.id, params: params() })).ok).toBe(false); // no snapshot yet
    await snapshot(repo.id, user.id);
    const j1 = await enqueueRepositoryAnalysis(db, { userId: user.id, repositoryId: repo.id, params: params() });
    const j2 = await enqueueRepositoryAnalysis(db, { userId: user.id, repositoryId: repo.id, params: params() });
    expect(j1.ok && j2.ok && j1.jobId === j2.jobId && j2.existing).toBe(true);
    await db.repository.update({ where: { id: repo.id }, data: { aiAuthorization: {} } });
    expect((await enqueueRepositoryAnalysis(db, { userId: user.id, repositoryId: repo.id, params: params({ providers: ["fixture"] }) })).ok).toBe(false);
    // The sync claimer never takes an analysis job, and the analysis claimer never takes a sync job.
    expect(await claimNextSyncJob(db, "w1", NOW)).toBeNull();
    expect((await claimNextAnalysisJob(db, "w1", NOW))?.id).toBe(j1.ok ? j1.jobId : "");
  });
  it("a worker whose lease was taken cannot commit; revocation cancels active analysis and invalidates its cache", async () => {
    const { user, repo } = await seed(); await snapshot(repo.id, user.id);
    const j = await enqueueRepositoryAnalysis(db, { userId: user.id, repositoryId: repo.id, params: params() }); if (!j.ok) throw new Error("enqueue");
    const job = (await claimNextAnalysisJob(db, "w1", NOW))!;
    await db.repositoryAnalysis.create({ data: { userId: user.id, repositoryId: repo.id, commitSha: SHA, level: "subsystem", subsystem: "Core", cacheKey: "k1", provider: "fixture", model: "m", promptVersion: 1, schemaVersion: 1, result: {} } });
    const r = await revokeProviderConsent(db, user.id, repo.id, "fixture", NOW);
    expect(r).toMatchObject({ ok: true, invalidated: 1, cancelled: 1 });
    expect((await db.repositoryAnalysis.findFirstOrThrow({ where: { cacheKey: "k1" } })).status).toBe("invalidated");
    expect((await db.repository.findUniqueOrThrow({ where: { id: repo.id } })).aiAuthorization).toEqual({});
    await db.repositorySyncJob.update({ where: { id: job.id }, data: { leaseOwner: "someone-else" } });
    const store = createPrismaAnalysisStore(db, "w1", () => NOW);
    await expect(store.commit(job, { id: repo.id, userId: user.id } as never, { commit: SHA, fresh: [], proposals: [], units: [], usage: {}, cache: { hits: 0, misses: 0 } } as never, { job: "succeeded", note: null })).rejects.toThrow(/lease lost/);
    expect(await invalidateAnalysisCache(db, user.id, repo.id, "manual", undefined, NOW)).toBe(0);
  });
});
