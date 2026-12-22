/**
 * Stage 2 GitHub skill discovery on PostgreSQL (synthetic data, fake GitHub, 0 model calls): the Prisma store round-trips
 * scans and the inventory, meta() needs no scan JSON, an unchanged rerun reuses everything and skips the inventory rebuild,
 * and discovery never writes to the master record.
 */
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import type { CommitInfo, RepoInfo } from "@/lib/github/client";
import { runSkillDiscovery, type DiscoveryReader } from "@/lib/skill-discovery/service";
import { createPrismaScanStore } from "@/lib/skill-discovery/store";
import { loadEvidenceAuthoritative } from "@/lib/studio/master";
import { createTestPrisma, truncateAll } from "./helpers";
import { seedOwner } from "./m20-seed";

const db = createTestPrisma();
afterAll(async () => { await db.$disconnect(); });
const now = () => new Date("2026-12-21T12:00:00Z");
const c = (author: string, date: string): CommitInfo => ({ sha: `${author}-${date}`, authorLogin: author, authorName: author, authorEmail: null, date, message: "x" });
const info: RepoInfo = { id: 4242, owner: "owner-login", name: "example-fw", visibility: "public", isFork: false, isArchived: false, defaultBranch: "main", pushedAt: "2026-12-01T00:00:00Z" };

function fakeGithub() {
  const calls: string[] = [];
  const gh: DiscoveryReader = {
    login: async () => { calls.push("login"); return "owner-login"; },
    listRepos: async () => { calls.push("listRepos"); return [info]; },
    getRepo: async () => info,
    searchPullRequestRepos: async () => { calls.push("search"); return { total: 0, repos: [] }; },
    getBranch: async () => { calls.push("branch"); return { sha: "h1", treeSha: "t1" }; },
    getTree: async () => { calls.push("tree"); return { truncated: false, entries: [{ path: "Core/Src/main.c", blobSha: "m", size: 9000 }, { path: "Core/Inc/FreeRTOSConfig.h", blobSha: "f", size: 900 }, { path: ".github/workflows/ci.yml", blobSha: "w", size: 300 }] }; },
    getBlob: async (_o, _n, sha) => { calls.push(`blob ${sha}`); return sha === "w" ? "name: ci\non: push\njobs:\n  build:\n    runs-on: ubuntu-latest\n    steps:\n      - run: make\n" : "#define configUSE_PREEMPTION 1\n"; },
    listCommits: async () => { calls.push("commits"); return [c("owner-login", "2026-11-01T00:00:00Z")]; },
    listPulls: async () => { calls.push("pulls"); return []; },
    listReviewers: async () => [],
  };
  return { gh, calls };
}

describe("skill discovery Prisma store", () => {
  let userId: string;
  beforeEach(async () => { await truncateAll(db); userId = await seedOwner(db); });

  it("persists scans and the inventory, then reruns with enumeration calls only and no rebuild", async () => {
    const store = createPrismaScanStore(db, userId);
    const { gh, calls } = fakeGithub();
    const evidence = await loadEvidenceAuthoritative(db, userId);
    const contributionsBefore = await db.contribution.count(); const skillsBefore = await db.userSkill.count();
    const first = await runSkillDiscovery({ gh, store, identities: [], evidence, now });
    expect(first).toMatchObject({ repos: 1, scanned: 1, stoppedBy: "done", inventoryRebuilt: true });
    const row = await db.repositorySkillScan.findUniqueOrThrow({ where: { userId_githubRepoId: { userId, githubRepoId: BigInt(4242) } } });
    expect(row).toMatchObject({ fullName: "owner-login/example-fw", headSha: "h1", status: "complete", pushedAt: "2026-12-01T00:00:00Z" });
    expect(await store.meta()).toEqual([{ githubRepoId: 4242, fullName: "owner-login/example-fw", scanVersion: row.scanVersion, pushedAt: "2026-12-01T00:00:00Z", headSha: "h1", status: "complete" }]);
    const inv = (await store.loadInventory())!.inventory;
    expect(inv.skills.find((s) => s.id === "freertos")).toMatchObject({ involvement: "authored", eligibility: "needs_confirmation" });
    expect(inv.proposals.some((p) => p.skill === "freertos")).toBe(true);

    calls.length = 0;
    const second = await runSkillDiscovery({ gh, store, identities: [], evidence, now });
    expect(second).toMatchObject({ scanned: 0, reused: 1, inventoryRebuilt: false });
    expect(calls).toEqual(["login", "listRepos", "search"]);
    // Discovery proposes; it never writes the master record.
    expect(await db.contribution.count()).toBe(contributionsBefore);
    expect(await db.userSkill.count()).toBe(skillsBefore);
  });

  it("keeps each user's scans separate", async () => {
    const other = await db.appUser.create({ data: { authSubject: "synthetic-other", email: "other@example.com", role: "member" } });
    await createPrismaScanStore(db, userId).save({ version: 2, repo: { id: 1, owner: "o", name: "a", visibility: "public", isFork: false, isArchived: false, defaultBranch: "main" }, via: "listing", pushedAt: null, headSha: "x", treeSha: "t", scannedAt: now().toISOString(), status: "complete", limitations: [], languages: {}, pathSignals: [], files: [], attribution: {}, involvement: { ownCommits: 0, sampledCommits: 0, historyComplete: true, firstOwn: null, lastOwn: null, ownPulls: 0, mergedOwnPulls: 0, reviews: 0, reviewsSampled: 0 }, calls: 0 });
    expect(await createPrismaScanStore(db, other.id).meta()).toEqual([]);
    expect((await createPrismaScanStore(db, userId).meta()).length).toBe(1);
  });
});
