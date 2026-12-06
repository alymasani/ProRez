/** M16H owner subsystem map against a REAL PostgreSQL database: persistence, regrouping of an existing snapshot, and explicit-subsystem validation. */
import { randomUUID } from "node:crypto";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { buildIndex } from "@/lib/repo-index/build";
import { claimNextSyncJob, createPrismaSyncStore } from "@/lib/repo-index/prisma-store";
import { reader, stm32, toEntries } from "@/lib/repo-index/__fixtures__/repos";
import { configureRepository, loadRepositories, setProviderConsent, startAnalysis } from "@/lib/repo-ai/workflow";
import { createTestPrisma, truncateAll } from "./helpers";

const db = createTestPrisma();
afterAll(() => db.$disconnect());
beforeEach(() => truncateAll(db));
const T0 = new Date("2026-12-05T12:00:00Z");
const SHA = "a".repeat(40);
const BUDGET = { maxCalls: 5, maxInputTokens: 50_000, maxOutputTokens: 10_000, maxCostUsd: 1 };

async function seed() {
  const user = await db.appUser.create({ data: { authSubject: randomUUID(), role: "owner", email: `a-${randomUUID()}@t.test` } });
  const exp = await db.experience.create({ data: { userId: user.id, kind: "project", title: "FC", startDate: new Date("2025-01-01") } });
  const repo = await db.repository.create({ data: { userId: user.id, githubRepoId: BigInt(Math.floor(Math.random() * 1e9) + 1), owner: "o", name: "r", visibility: "private", experienceId: exp.id, disclosure: "allowed" } });
  return { user, repo };
}
async function indexOnce(userId: string, repoId: string, key: string) {
  await db.repositorySyncJob.create({ data: { userId, repositoryId: repoId, kind: "sync", idempotencyKey: key } });
  const job = (await claimNextSyncJob(db, "w", T0))!; const store = createPrismaSyncStore(db, "w", () => T0);
  const row = (await store.loadRepo(userId, repoId))!;
  const ix = await buildIndex({ repository: { owner: "o", name: "r" }, branch: "main", commitSha: SHA, treeSha: "b".repeat(40), entries: toEntries(stm32), readBlob: reader(stm32), subsystemMap: row.subsystemMap });
  await store.commit(job, row, ix, { sha: SHA, treeSha: "b".repeat(40) }, "main");
}

describe("owner subsystem map", () => {
  it("is validated, persisted per repository, and a map change regroups the SAME commit's snapshot", async () => {
    const { user, repo } = await seed();
    expect((await configureRepository(db, user.id, repo.id, { subsystemMap: "bad line without colon" })).ok).toBe(false);
    expect((await configureRepository(db, user.id, repo.id, { subsystemMap: "x: ../escape" })).ok).toBe(false);
    await indexOnce(user.id, repo.id, "k1");
    const before = (await db.repositorySubsystem.findMany({ where: { repositoryId: repo.id } })).map((s) => s.name).sort();
    expect(before).not.toContain("firmware-core");
    expect((await configureRepository(db, user.id, repo.id, { subsystemMap: "firmware-core: Core/**\nvendor-hal: Drivers/**" })).ok).toBe(true);
    await indexOnce(user.id, repo.id, "k2"); // same commit, new map hash
    const rows = await db.repositorySubsystem.findMany({ where: { repositoryId: repo.id } });
    const current = rows.filter((s) => s.state !== "removed").map((s) => s.name);
    expect(current).toContain("firmware-core");
    expect(current).not.toContain("Core"); // regrouped away: kept as a removed row (never deleted), so analysis cannot select it
    expect(rows.find((s) => s.name === "Core")?.state).toBe("removed");
    expect(await db.repositorySnapshot.count({ where: { repositoryId: repo.id } })).toBe(1); // updated in place, never duplicated
    const snap = await db.repositorySnapshot.findFirstOrThrow({ where: { repositoryId: repo.id } });
    expect((snap.stats as { subsystemMapHash?: string }).subsystemMapHash).toMatch(/^[0-9a-f]{16,}$/);
  });

  it("another user cannot change or read this repository's map", async () => {
    const a = await seed(); const b = await seed();
    expect((await configureRepository(db, b.user.id, a.repo.id, { subsystemMap: "x: y/**" })).ok).toBe(false);
    expect((await db.repository.findUniqueOrThrow({ where: { id: a.repo.id } })).subsystemMap).toEqual({});
    expect(await loadRepositories(db, b.user.id)).toHaveLength(1);
  });

  it("analysis needs explicit, existing subsystems, a grant and an index; it stores exactly what was chosen", async () => {
    const { user, repo } = await seed();
    await configureRepository(db, user.id, repo.id, { subsystemMap: "firmware-core: Core/**" });
    expect((await startAnalysis(db, user.id, repo.id, ["gemini"], BUDGET, ["firmware-core"])).ok).toBe(false); // not indexed, not granted
    await indexOnce(user.id, repo.id, "k1");
    expect((await startAnalysis(db, user.id, repo.id, ["gemini"], BUDGET, ["firmware-core"])).ok).toBe(false); // not granted
    expect((await setProviderConsent(db, user.id, repo.id, "gemini", true)).ok).toBe(true);
    expect((await startAnalysis(db, user.id, repo.id, ["gemini"], BUDGET, [])).ok).toBe(false); // nothing chosen
    expect((await startAnalysis(db, user.id, repo.id, ["gemini"], BUDGET, ["does-not-exist"])).ok).toBe(false);
    expect((await startAnalysis(db, user.id, repo.id, ["openai"], BUDGET, ["firmware-core"])).ok).toBe(false); // provider not granted
    const ok = await startAnalysis(db, user.id, repo.id, ["gemini"], BUDGET, ["firmware-core"]);
    expect(ok.ok).toBe(true);
    const job = await db.repositorySyncJob.findFirstOrThrow({ where: { repositoryId: repo.id, kind: "analyze" } });
    expect(job.params).toMatchObject({ commit: SHA, providers: ["gemini"], subsystems: ["firmware-core"], maxSubsystems: 1, budget: BUDGET });
  });
});
