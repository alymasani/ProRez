/**
 * Board reliability (docs/BOARD_RELIABILITY_AUDIT.md) against real PostgreSQL:
 * board editing, duplicate prevention across registration paths, linking a
 * duplicate candidate, leftover verified candidates, review-queue overlap
 * filters and server-side pagination. No network.
 */
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { fakeTransport } from "@/lib/ats/__fixtures__/transport";
import { createBoard, updateBoard } from "@/lib/boards/service";
import { DEFAULT_DISCOVERY_CONFIG } from "@/lib/discovery/config";
import { loadDiscoveryDashboard } from "@/lib/discovery/dashboard";
import { markCandidateDuplicate, registerCandidate } from "@/lib/discovery/register";
import { runDiscovery, SCHEDULE_ID } from "@/lib/discovery/run";
import { createPrismaRepository } from "@/lib/repositories/prisma-repository";
import type { SiteFetcher } from "@/lib/discovery/net";
import type { AtsProvider } from "@/lib/types";
import { createTestPrisma, truncateAll } from "./helpers";

const db = createTestPrisma();
afterAll(() => db.$disconnect());
const now = new Date("2030-03-01T12:00:00Z");
/** No website is reachable: nothing here may touch the network. */
const noSites: SiteFetcher = { requests: 0, fetchPage: async (url) => ({ ok: false, url, failure: "http_error", message: "offline" }) };

beforeEach(() => truncateAll(db));

const gh = (token: string, employerName = token) => ({
  provider: "greenhouse" as const, employerName, boardToken: token, boardUrl: `https://job-boards.greenhouse.io/${token}`,
  pollIntervalMinutes: 360, enabled: true, region: null,
});

async function board(provider: AtsProvider, token: string, url: string, employerName: string, over: Record<string, unknown> = {}) {
  return db.employerBoard.create({ data: { provider, boardToken: token, boardUrl: url, employerName, ...over } });
}

async function candidate(provider: AtsProvider, token: string, url: string, over: Record<string, unknown> = {}) {
  return db.discoveryCandidate.create({ data: {
    provider, boardToken: token, boardUrl: url, discoveredUrl: url, source: "search", status: "pending_review",
    firstDiscoveredAt: now, lastDiscoveredAt: now, ...over,
  } });
}

describe("board editing", () => {
  it("edits display name and check interval, never identity", async () => {
    const created = await createBoard(db, gh("acme", "Acme"));
    if (!created.ok) throw new Error(created.message);
    const id = created.value.id;
    const before = await db.employerBoard.findUniqueOrThrow({ where: { id } });

    const ok = await updateBoard(db, id, { employerName: "  Acme Robotics ", pollIntervalMinutes: 720 });
    expect(ok).toMatchObject({ ok: true, value: { employerName: "Acme Robotics", pollIntervalMinutes: 720, boardToken: "acme" } });
    const after = await db.employerBoard.findUniqueOrThrow({ where: { id } });
    expect(after.nextSyncAt).toEqual(before.nextSyncAt); // schedule kept

    expect(await updateBoard(db, id, { employerName: "x", pollIntervalMinutes: 360, boardToken: "other" })).toMatchObject({ ok: false, code: "validation" });
    expect(await updateBoard(db, id, { employerName: "", pollIntervalMinutes: 5 })).toMatchObject({
      ok: false, fieldErrors: { employerName: expect.any(String), pollIntervalMinutes: expect.any(String) },
    });
    expect(await updateBoard(db, "00000000-0000-4000-8000-000000000000", { employerName: "A", pollIntervalMinutes: 360 })).toMatchObject({ ok: false, code: "not_found" });
    expect((await db.employerBoard.findUniqueOrThrow({ where: { id } })).boardToken).toBe("acme");
  });

  it("respects a career manifest's minimum poll interval", async () => {
    const b = await board("company_site", "acme.ca/careers", "https://acme.ca/careers", "Acme", { sourceConfig: { canadianCareerManifest: true, minPollMinutes: 1440, maxRequestsPerSync: 5 } });
    expect(await updateBoard(db, b.id, { employerName: "Acme", pollIntervalMinutes: 60 })).toMatchObject({ ok: false, fieldErrors: { pollIntervalMinutes: expect.stringMatching(/1440/) } });
    expect(await updateBoard(db, b.id, { employerName: "Acme", pollIntervalMinutes: 2880 })).toMatchObject({ ok: true });
  });
});

describe("duplicate prevention", () => {
  it("concurrent registrations of one board create exactly one row", async () => {
    const results = await Promise.all([createBoard(db, gh("racer")), createBoard(db, gh("racer")), createBoard(db, gh("RACER"))]);
    expect(results.filter((r) => r.ok)).toHaveLength(1);
    expect(results.filter((r) => !r.ok).every((r) => !r.ok && r.code === "duplicate")).toBe(true);
    expect(await db.employerBoard.count()).toBe(1);
  });

  it("manual approval refuses a candidate that is the same page as a registered board under another token", async () => {
    const existing = await board("company_site", "acme.ca/careers", "https://acme.ca/careers", "Acme");
    const c = await candidate("company_site", "www.acme.ca/careers", "https://www.acme.ca/careers", { companyName: "Acme" });
    const result = await registerCandidate(db, { candidateId: c.id, mode: "manual_approval", now });
    expect(result).toMatchObject({ ok: false, code: "duplicate", message: expect.stringMatching(/same source/) });
    expect(await db.employerBoard.count()).toBe(1);
    expect((await db.discoveryCandidate.findUniqueOrThrow({ where: { id: c.id } })).status).toBe("pending_review");

    // The reviewer links it instead: rejected with the link recorded, nothing deleted, idempotent.
    expect(await markCandidateDuplicate(db, c.id, existing.id, now)).toMatchObject({ ok: true });
    expect(await markCandidateDuplicate(db, c.id, existing.id, now)).toMatchObject({ ok: true });
    const linked = await db.discoveryCandidate.findUniqueOrThrow({ where: { id: c.id }, include: { evidence: true } });
    expect(linked.status).toBe("rejected");
    expect(linked.statusReason).toMatch(/Duplicate of Acme/);
    expect(linked.evidence.filter((e) => e.dedupeKey === "manual_review|duplicate")).toHaveLength(1);
    expect(linked.evidence[0].metadata).toMatchObject({ duplicateOfBoardId: existing.id, overlap: "confirmed_duplicate" });
    expect(await db.employerBoard.count()).toBe(1);
  });

  it("only a related board can be chosen as the canonical source", async () => {
    const other = await board("greenhouse", "unrelated", "https://job-boards.greenhouse.io/unrelated", "Unrelated");
    const c = await candidate("ashby", "acme", "https://jobs.ashbyhq.com/acme", { companyName: "Acme" });
    expect(await markCandidateDuplicate(db, c.id, other.id, now)).toMatchObject({ ok: false, code: "validation" });
    // Different Workday sites of one tenant are distinct boards, not duplicates.
    const site = await board("workday", "acme.wd3/careers", "https://acme.wd3.myworkdayjobs.com/careers", "Acme");
    const early = await candidate("workday", "acme.wd3/early", "https://acme.wd3.myworkdayjobs.com/early", { companyName: "Acme" });
    expect(await markCandidateDuplicate(db, early.id, site.id, now)).toMatchObject({ ok: false, code: "validation" });
    expect((await db.discoveryCandidate.findUniqueOrThrow({ where: { id: c.id } })).status).toBe("pending_review");
  });

  it("a cross-provider overlap can be linked; a registered candidate cannot be re-marked", async () => {
    const ats = await board("ashby", "benevity", "https://jobs.ashbyhq.com/benevity", "Benevity");
    const page = await candidate("company_site", "benevity.com/join-the-team", "https://benevity.com/join-the-team", { companyName: "Benevity Inc.", status: "unsupported" });
    expect(await markCandidateDuplicate(db, page.id, ats.id, now)).toMatchObject({ ok: true });
    const own = await board("ashby", "benevity2", "https://jobs.ashbyhq.com/benevity2", "Benevity 2");
    const registered = await candidate("ashby", "benevity2", "https://jobs.ashbyhq.com/benevity2", { companyName: "Benevity", status: "registered", registeredBoardId: own.id });
    expect(await markCandidateDuplicate(db, registered.id, ats.id, now)).toMatchObject({ ok: false, code: "invalid_transition" });
  });
});

describe("leftover verified candidates", () => {
  it("a candidate left verified by an earlier run is registered on the next run, once", async () => {
    await db.discoverySchedule.create({ data: { id: SCHEDULE_ID, nextRunAt: now } });
    const c = await candidate("lever", "policyme", "https://jobs.lever.co/policyme", {
      status: "verified", companyName: "PolicyMe", companyDomain: "policyme.com", ownershipVerifiedAt: now, boardVerifiedAt: now, lastVerifiedAt: now,
    });
    const deps = {
      prisma: db,
      config: { ...DEFAULT_DISCOVERY_CONFIG, enabled: true, autoRegister: true },
      atsTransport: fakeTransport({}).transport,
      siteFetcher: noSites,
      search: null,
      now: () => now,
      random: () => 0.5,
    };
    const first = await runDiscovery(deps, { trigger: "manual" });
    expect(first?.registered).toBe(1);
    const after = await db.discoveryCandidate.findUniqueOrThrow({ where: { id: c.id }, include: { registeredBoard: { include: { company: true } } } });
    expect(after.status).toBe("registered");
    expect(after.registeredBoard).toMatchObject({ provider: "lever", boardToken: "policyme", origin: "discovered", company: { domain: "policyme.com" } });
    expect((await runDiscovery(deps, { trigger: "manual" }))?.registered ?? 0).toBe(0);
    expect(await db.employerBoard.count()).toBe(1);
  });

  it("is not registered when auto-registration is off", async () => {
    await db.discoverySchedule.create({ data: { id: SCHEDULE_ID, nextRunAt: now } });
    await candidate("lever", "policyme", "https://jobs.lever.co/policyme", { status: "verified", ownershipVerifiedAt: now });
    await runDiscovery({ prisma: db, config: { ...DEFAULT_DISCOVERY_CONFIG, enabled: true, autoRegister: false }, atsTransport: fakeTransport({}).transport, siteFetcher: noSites, search: null, now: () => now, random: () => 0.5 }, { trigger: "manual" });
    expect(await db.employerBoard.count()).toBe(0);
  });
});

describe("review queue overlaps and filters", () => {
  it("annotates overlaps, filters by provider and by possible duplicates", async () => {
    await board("ashby", "jobber", "https://jobs.ashbyhq.com/jobber", "Jobber");
    await candidate("company_site", "www.getjobber.com/about/careers", "https://www.getjobber.com/about/careers", { companyName: "Jobber", status: "unsupported" });
    await candidate("company_site", "www.cnrl.com/careers/all", "https://www.cnrl.com/careers/all", { companyName: "CNRL", status: "unsupported" });
    await candidate("company_site", "www.cnrl.com/careers/students", "https://www.cnrl.com/careers/students", { companyName: "CNRL Students", status: "unsupported" });
    await candidate("greenhouse", "loner", "https://job-boards.greenhouse.io/loner", { companyName: "Loner" });

    const env = { PROREZ_DISCOVERY_ENABLED: "false" };
    const review = await loadDiscoveryDashboard(db, env, { filter: "review", query: "", page: 1 });
    const jobber = review.candidates.find((c) => c.companyName === "Jobber")!;
    expect(jobber.overlaps).toEqual([expect.objectContaining({ kind: "cross_provider_overlap", boardId: expect.any(String), name: "Jobber" })]);
    expect(review.candidates.find((c) => c.companyName === "Loner")!.overlaps).toEqual([]);

    const dupes = await loadDiscoveryDashboard(db, env, { filter: "overlaps", query: "", page: 1 });
    expect(dupes.candidates.map((c) => c.companyName).sort()).toEqual(["CNRL", "CNRL Students", "Jobber"]);
    expect(dupes.links).toEqual([]);

    const greenhouse = await loadDiscoveryDashboard(db, env, { filter: "review", query: "", page: 1, provider: "greenhouse" });
    expect(greenhouse.candidates.map((c) => c.companyName)).toEqual(["Loner"]);
    expect(greenhouse.links).toEqual([]); // directory entries are not provider-filtered rows
    const bogus = await loadDiscoveryDashboard(db, env, { filter: "review", query: "", page: 1, provider: "not-a-provider" });
    expect(bogus.queue.provider).toBeNull();
  });
});

describe("server-side pagination", () => {
  it("pages boards with their latest run, and sync history independently, newest first", async () => {
    const repo = createPrismaRepository(db);
    for (let i = 0; i < 23; i++) await board("greenhouse", `b${String(i).padStart(2, "0")}`, `https://job-boards.greenhouse.io/b${String(i).padStart(2, "0")}`, `Employer ${String(i).padStart(2, "0")}`);
    const all = await db.employerBoard.findMany({ orderBy: { employerName: "asc" } });
    // Two runs for the first board, one for the second.
    const t = (m: number) => new Date(now.getTime() + m * 60_000);
    await db.boardSyncRun.create({ data: { boardId: all[0].id, status: "succeeded", startedAt: t(0), finishedAt: t(1), fetched: 5, created: 1 } });
    const latest = await db.boardSyncRun.create({ data: { boardId: all[0].id, status: "partial", startedAt: t(10), finishedAt: t(11), fetched: 9, created: 2, updated: 1, skipped: 6, filteredLocation: 6 } });
    await db.boardSyncRun.create({ data: { boardId: all[1].id, status: "failed", startedAt: t(5), finishedAt: t(6), errorMessage: "boom", errorCode: "network", errorCount: 1 } });

    const p1 = await repo.pageEmployerBoards(1);
    expect(p1).toMatchObject({ total: 23, page: 1, pages: 3, pageSize: 10 });
    expect(p1.items).toHaveLength(10);
    expect(p1.items[0]).toMatchObject({ employerName: "Employer 00", latestRun: { id: latest.id, fetched: 9, created: 2, updated: 1, skipped: 6 } });
    expect(p1.items[1].latestRun).toMatchObject({ status: "failed" });
    expect(p1.items[2].latestRun).toBeNull();
    const p3 = await repo.pageEmployerBoards(3);
    expect(p3.items.map((b) => b.employerName)).toEqual(["Employer 20", "Employer 21", "Employer 22"]);
    expect((await repo.pageEmployerBoards(99)).page).toBe(3); // clamped when the list shrinks
    const seen = new Set([...p1.items, ...(await repo.pageEmployerBoards(2)).items, ...p3.items].map((b) => b.id));
    expect(seen.size).toBe(23); // stable order: no row on two pages, none missing

    const runs = await repo.pageBoardSyncRuns(1);
    expect(runs).toMatchObject({ total: 3, pages: 1 });
    expect(runs.items.map((r) => r.status)).toEqual(["partial", "failed", "succeeded"]);
    expect(runs.items[0]).toMatchObject({ employerName: "Employer 00", provider: "greenhouse" });
  });
});
