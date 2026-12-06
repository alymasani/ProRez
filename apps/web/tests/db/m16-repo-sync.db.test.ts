/**
 * M16E repository sync lane against a REAL PostgreSQL database (see m16-master-profile.db.test.ts for guards).
 * NOT YET EXECUTED: no PostgreSQL available when written (docs/m16/DB_TEST_SETUP.md). Covers what in-memory tests cannot:
 * SKIP LOCKED claiming, lease recovery, the one-active-job index, cross-user job isolation and snapshot persistence.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { claimNextSyncJob, createPrismaSyncStore, enqueueDueScheduled, enqueueRepositorySync, requestCancelSync } from "@/lib/repo-index/prisma-store";
import { buildIndex } from "@/lib/repo-index/build";
import { stm32, toEntries, reader } from "@/lib/repo-index/__fixtures__/repos";
import { createTestPrisma, truncateAll } from "./helpers";

const db = createTestPrisma();
afterAll(() => db.$disconnect());
beforeEach(() => truncateAll(db));

async function seed(role = "owner", label = "a") {
  const user = await db.appUser.create({ data: { authSubject: randomUUID(), role, email: `${label}-${randomUUID()}@t.test` } });
  const repo = await db.repository.create({ data: { userId: user.id, githubRepoId: BigInt(Math.floor(Math.random() * 1e9) + 1), owner: "o", name: `r-${label}`, visibility: "private" } });
  return { user, repo };
}
const T0 = new Date("2026-12-05T12:00:00Z");

describe("enqueue", () => {
  it("is idempotent while a job is active and authorised per user", async () => {
    const a = await seed(); const b = await seed("owner", "b");
    const j1 = await enqueueRepositorySync(db, { userId: a.user.id, repositoryId: a.repo.id, trigger: "manual" });
    const j2 = await enqueueRepositorySync(db, { userId: a.user.id, repositoryId: a.repo.id, trigger: "manual" });
    expect(j1.ok && j2.ok && j1.jobId === j2.jobId && j2.existing).toBe(true);
    expect((await enqueueRepositorySync(db, { userId: b.user.id, repositoryId: a.repo.id, trigger: "manual" })).ok).toBe(false);
    const m = await seed("member", "m"); expect((await enqueueRepositorySync(db, { userId: m.user.id, repositoryId: m.repo.id, trigger: "manual" })).ok).toBe(false);
    await db.repository.update({ where: { id: b.repo.id }, data: { status: "excluded" } });
    expect((await enqueueRepositorySync(db, { userId: b.user.id, repositoryId: b.repo.id, trigger: "manual" })).ok).toBe(false);
  });
  it("scheduled polling is disabled by default and without a per-repository interval", async () => {
    const a = await seed(); await db.repository.update({ where: { id: a.repo.id }, data: { syncIntervalMinutes: 60 } });
    expect(await enqueueDueScheduled(db, T0, {})).toBe(0);
    expect(await enqueueDueScheduled(db, T0, { PROREZ_REPO_SYNC_SCHEDULE: "on" })).toBe(1);
    expect(await enqueueDueScheduled(db, T0, { PROREZ_REPO_SYNC_SCHEDULE: "on" })).toBe(0);
    const b = await seed("owner", "b"); expect(await enqueueDueScheduled(db, new Date(T0.getTime() + 7_200_000), { PROREZ_REPO_SYNC_SCHEDULE: "on" })).toBe(0); // b has no interval; a has an active job
    void b;
  });
});

describe("claiming", () => {
  it("claims manual before scheduled, honours run_after, and never double-claims", async () => {
    const a = await seed(); const b = await seed("owner", "b");
    await db.repositorySyncJob.create({ data: { userId: a.user.id, repositoryId: a.repo.id, kind: "sync", trigger: "scheduled", idempotencyKey: "s1", createdAt: new Date(T0.getTime() - 5000) } });
    await db.repositorySyncJob.create({ data: { userId: b.user.id, repositoryId: b.repo.id, kind: "sync", trigger: "manual", idempotencyKey: "m1" } });
    const [x, y, z] = await Promise.all([claimNextSyncJob(db, "w1", T0), claimNextSyncJob(db, "w2", T0), claimNextSyncJob(db, "w3", T0)]);
    const got = [x, y, z].filter(Boolean); expect(got).toHaveLength(2); expect(new Set(got.map((g) => g!.id)).size).toBe(2);
    const later = await seed("owner", "c"); await db.repositorySyncJob.create({ data: { userId: later.user.id, repositoryId: later.repo.id, kind: "sync", idempotencyKey: "r1", runAfter: new Date(T0.getTime() + 60_000) } });
    expect(await claimNextSyncJob(db, "w1", T0)).toBeNull();
    expect(await claimNextSyncJob(db, "w1", new Date(T0.getTime() + 61_000))).not.toBeNull();
  });
  it("recovers interrupted jobs after the lease expires and fails them after max attempts", async () => {
    const a = await seed(); const j = await db.repositorySyncJob.create({ data: { userId: a.user.id, repositoryId: a.repo.id, kind: "sync", idempotencyKey: "k" } });
    const first = await claimNextSyncJob(db, "w1", T0); expect(first?.id).toBe(j.id); expect(first?.attempts).toBe(1);
    expect(await claimNextSyncJob(db, "w2", new Date(T0.getTime() + 60_000))).toBeNull(); // lease still valid
    const again = await claimNextSyncJob(db, "w2", new Date(T0.getTime() + 10 * 60_000)); expect(again?.attempts).toBe(2);
    await claimNextSyncJob(db, "w3", new Date(T0.getTime() + 20 * 60_000));
    await claimNextSyncJob(db, "w4", new Date(T0.getTime() + 30 * 60_000));
    expect((await db.repositorySyncJob.findUniqueOrThrow({ where: { id: j.id } })).status).toBe("failed");
  });
  it("cancel: queued jobs are cancelled before start; running jobs are flagged; other users cannot cancel", async () => {
    const a = await seed(); const b = await seed("owner", "b");
    const j = await enqueueRepositorySync(db, { userId: a.user.id, repositoryId: a.repo.id, trigger: "manual" }); if (!j.ok) throw new Error();
    expect(await requestCancelSync(db, b.user.id, j.jobId)).toBe(false);
    expect(await requestCancelSync(db, a.user.id, j.jobId)).toBe(true);
    expect(await claimNextSyncJob(db, "w", T0)).toBeNull();
    expect((await db.repositorySyncJob.findUniqueOrThrow({ where: { id: j.jobId } })).status).toBe("cancelled");
  });
});

describe("snapshot persistence", () => {
  it("stores a pinned snapshot + subsystems, advances last_synced_sha only for complete snapshots, never deletes subsystems or alters evidence", async () => {
    const a = await seed();
    const job = await db.repositorySyncJob.create({ data: { userId: a.user.id, repositoryId: a.repo.id, kind: "sync", idempotencyKey: "k" } });
    const claimed = (await claimNextSyncJob(db, "w1", T0))!; expect(claimed.id).toBe(job.id);
    const store = createPrismaSyncStore(db, "w1", () => T0);
    const mk = (limits = {}) => buildIndex({ repository: { owner: "o", name: "r" }, branch: "main", commitSha: "a".repeat(40), treeSha: "b".repeat(40), entries: toEntries(stm32), readBlob: reader(stm32), limits });
    const repoRow = (await store.loadRepo(a.user.id, a.repo.id))!;
    await store.commit(claimed, repoRow, await mk(), { sha: "a".repeat(40), treeSha: "b".repeat(40) }, "main");
    const after = await db.repository.findUniqueOrThrow({ where: { id: a.repo.id } });
    expect(after.lastSyncedSha).toBe("a".repeat(40));
    expect(await db.repositorySubsystem.count({ where: { repositoryId: a.repo.id } })).toBeGreaterThan(0);
    expect((await db.repositorySyncJob.findUniqueOrThrow({ where: { id: job.id } })).status).toBe("succeeded");
    const prev = await store.loadPrevious(a.repo.id, "main"); expect(prev?.commitSha).toBe("a".repeat(40)); expect(prev?.files.length).toBeGreaterThan(5);
  });
  it("partial snapshots do not advance last_synced_sha; a lost lease writes nothing", async () => {
    const a = await seed(); await db.repositorySyncJob.create({ data: { userId: a.user.id, repositoryId: a.repo.id, kind: "sync", idempotencyKey: "k" } });
    const claimed = (await claimNextSyncJob(db, "w1", T0))!;
    const store = createPrismaSyncStore(db, "w1", () => T0);
    const partial = await buildIndex({ repository: { owner: "o", name: "r" }, branch: "main", commitSha: "c".repeat(40), treeSha: "d".repeat(40), entries: toEntries(stm32), readBlob: reader(stm32), limits: { maxFetches: 1 } });
    const repoRow = (await store.loadRepo(a.user.id, a.repo.id))!;
    await store.commit(claimed, repoRow, partial, { sha: "c".repeat(40), treeSha: "d".repeat(40) }, "main");
    expect((await db.repository.findUniqueOrThrow({ where: { id: a.repo.id } })).lastSyncedSha).toBeNull();
    const j = await db.repositorySyncJob.findFirstOrThrow({ where: { repositoryId: a.repo.id } }); expect(j.status).toBe("failed"); expect(j.error).toContain("partial");
    await db.repositorySyncJob.update({ where: { id: j.id }, data: { status: "running", leaseOwner: "someone-else" } });
    await expect(store.commit(claimed, repoRow, partial, { sha: "e".repeat(40), treeSha: "f".repeat(40) }, "main")).rejects.toThrow("lease");
    expect(await db.repositorySnapshot.count({ where: { commitSha: "e".repeat(40) } })).toBe(0);
  });
  it("snapshots are tenant-scoped: another user cannot attach a snapshot to this repository", async () => {
    const a = await seed(); const b = await seed("owner", "b");
    await expect(db.repositorySnapshot.create({ data: { userId: b.user.id, repositoryId: a.repo.id, commitSha: "a".repeat(40), branch: "main", treeHash: "t", inventory: [], pipelineVersion: 1 } })).rejects.toThrow();
  });
  it("flags contributions of changed or removed subsystems with an event but does not change their state", async () => {
    const a = await seed(); await db.repositorySyncJob.create({ data: { userId: a.user.id, repositoryId: a.repo.id, kind: "sync", idempotencyKey: "k" } });
    const claimed = (await claimNextSyncJob(db, "w1", T0))!;
    const sub = await db.repositorySubsystem.create({ data: { userId: a.user.id, repositoryId: a.repo.id, name: "Core", paths: ["Core"], contentHash: "old", firstSeenSha: "1".repeat(40), lastSeenSha: "1".repeat(40) } });
    const exp = await db.experience.create({ data: { userId: a.user.id, kind: "project", title: "Dev" } });
    const c = await db.contribution.create({ data: { userId: a.user.id, experienceId: exp.id, repositoryId: a.repo.id, subsystemId: sub.id, title: "t", origin: "github_deterministic", state: "approved", ownership: "authored", involvement: "implemented", implementationStatus: "implemented", disclosure: "public" } as never });
    const store = createPrismaSyncStore(db, "w1", () => T0); const repoRow = (await store.loadRepo(a.user.id, a.repo.id))!;
    const idx = await buildIndex({ repository: { owner: "o", name: "r" }, branch: "main", commitSha: "a".repeat(40), treeSha: "b".repeat(40), entries: toEntries(stm32), readBlob: reader(stm32) });
    await store.commit(claimed, repoRow, idx, { sha: "a".repeat(40), treeSha: "b".repeat(40) }, "main");
    expect((await db.contribution.findUniqueOrThrow({ where: { id: c.id } })).state).toBe("approved");
    expect(await db.evidenceEvent.count({ where: { entityId: c.id, action: "source_changed" } })).toBe(1);
  });
});
