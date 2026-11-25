import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { fakeTransport } from "@/lib/ats/__fixtures__/transport";
import { DEFAULT_WORKER_CONFIG } from "@/lib/ats/schedule";
import { syncBoard } from "@/lib/ats/sync";
import { drainDueBoards } from "@/lib/ats/worker";
import { createBoard, deleteBoard } from "@/lib/boards/service";
import { previewCareerUrl } from "@/lib/careers/importer";
import { claimRevalidations } from "@/lib/careers/revalidate";
import { classifyManifest, compareManifestRegistry, stageManifestRows } from "@/lib/discovery/career-manifest";
import { approveDirectorySource, registerCandidate, requeueCandidate } from "@/lib/discovery/register";
import { verifyManifestRow } from "@/lib/discovery/manifest-review";
import { canadianCareerSources, directoryBoard } from "@/lib/discovery/source-directory";
import { loadDiscoveryDashboard } from "@/lib/discovery/dashboard";
import { claimCandidates } from "@/lib/discovery/verify";
import { API, NOW, approvalReview, fixtureSite, jobFixture, source } from "@/lib/discovery/__fixtures__/career-manifest";
import { parseDescription } from "@/lib/jobs/description";
import { createTestPrisma, truncateAll } from "./helpers";

const db = createTestPrisma();
afterAll(() => db.$disconnect());
beforeEach(() => truncateAll(db));

it("finds older manifest entries throughout a paginated approval queue", async () => {
  const [row] = classifyManifest([source({ company_name: "Older Manifest Fixture" })]);
  await stageManifestRows(db, [row], NOW);
  await db.discoveryCandidate.update({ where: { id: row.candidateId! }, data: { updatedAt: NOW } });
  const newer = new Date(NOW.getTime() + 60_000);
  await db.discoveryCandidate.createMany({ data: Array.from({ length: 205 }, (_, index) => ({
    provider: "greenhouse", boardToken: `newer-${index}`, boardUrl: `https://job-boards.greenhouse.io/newer-${index}`,
    discoveredUrl: `https://job-boards.greenhouse.io/newer-${index}`, source: "manual", status: "pending_review",
    firstDiscoveredAt: newer, lastDiscoveredAt: newer, updatedAt: newer,
  })) });
  const first = await loadDiscoveryDashboard(db, {}, { filter: "review", page: 1, query: "" });
  expect(first.queue).toMatchObject({
    page: 1, pages: Math.ceil((206 + canadianCareerSources.length) / 20),
    total: 206 + canadianCareerSources.length, linkCount: canadianCareerSources.filter((entry) => !directoryBoard(entry)).length,
  });
  expect(first.candidates).toHaveLength(20);
  expect(first.candidates.some((candidate) => candidate.id === row.candidateId)).toBe(false);
  const last = await loadDiscoveryDashboard(db, {}, { filter: "review", page: 11, query: "" });
  expect(last.candidates.at(-1)?.id).toBe(row.candidateId);
  expect(last.links).toHaveLength(14);
  const search = await loadDiscoveryDashboard(db, {}, { filter: "review", page: 1, query: "older manifest" });
  expect(search.candidates.map((candidate) => candidate.id)).toEqual([row.candidateId]);
});

it("shows manifest rows with no registry candidate once, in the same queue search", async () => {
  const url = "https://jobs.ashbyhq.com/absorblms";
  const [row] = classifyManifest([source({ careers_url: url, company_name: "Absorb fixture alias" })]);
  await stageManifestRows(db, [row], NOW);

  const matched = await loadDiscoveryDashboard(db, {}, { filter: "review", page: 1, query: "Absorb Software" });
  expect(matched.candidates.map((candidate) => candidate.id)).toEqual([row.candidateId]);
  expect(matched.links).toEqual([]);

  const unqueued = await loadDiscoveryDashboard(db, {}, { filter: "review", page: 1, query: "apply.workable.com/borrowell" });
  expect(unqueued.candidates).toEqual([]);
  expect(unqueued.links).toMatchObject([{ employer: "Borrowell", url: "https://apply.workable.com/borrowell", provider: "Workable" }]);
  const allLinks = await loadDiscoveryDashboard(db, {}, { filter: "links", page: 1, query: "" });
  expect(allLinks.queue.total).toBe(canadianCareerSources.filter((entry) => !directoryBoard(entry)).length);
  expect(allLinks.candidates).toEqual([]);
});

it("approves an unstaged company page and keeps it registered when its sync extracts no jobs", async () => {
  const review = await loadDiscoveryDashboard(db, {}, { filter: "review", page: 1, query: "careers.atco.com" });
  const [entry] = review.links;
  expect(entry).toMatchObject({ employer: "ATCO", approvable: true });
  const approved = await approveDirectorySource(db, entry.id);
  expect(approved).toMatchObject({ ok: true, value: { created: true } });
  const board = await db.employerBoard.findFirstOrThrow();
  expect(board).toMatchObject({ provider: "company_site", enabled: true, employerName: "ATCO", nextSyncAt: expect.any(Date) });
  const { transport } = fakeTransport({});
  transport.site = () => fixtureSite("<h1>Careers</h1>");
  const synced = await syncBoard(db, board.id, { transport, schedule: DEFAULT_WORKER_CONFIG });
  expect(synced).toMatchObject({ ok: true, value: { status: "partial", fetched: 0, created: 0 } });
  expect(await db.discoveryCandidate.findFirstOrThrow()).toMatchObject({ status: "registered", registeredBoardId: board.id });
  expect(await approveDirectorySource(db, entry.id)).toMatchObject({ ok: true, value: { created: false } });
  expect(await db.employerBoard.count()).toBe(1);

  expect(await deleteBoard(db, board.id)).toMatchObject({ ok: true });
  const queue = await loadDiscoveryDashboard(db, {}, { filter: "review", page: 1, query: "ATCO" });
  expect(queue.candidates).toMatchObject([{ status: "pending_review", registeredBoardId: null }]);
  expect(await registerCandidate(db, { candidateId: queue.candidates[0].id, mode: "manual_approval" })).toMatchObject({
    ok: true, value: { created: true },
  });
});

describe("career manifest canary with recorded fixture data", () => {
  it("keeps a repeatable review queue and registers once, then imports full descriptions through the worker", async () => {
    const rows = classifyManifest([source()]);
    const initial = await stageManifestRows(db, rows, NOW);
    const rerun = await stageManifestRows(db, rows, NOW);
    expect(initial.newCandidates).toBe(1);
    expect(rerun.newCandidates).toBe(0);
    expect(await db.discoveryEvidence.count()).toBe(1);
    const candidateId = rows[0].candidateId!;
    expect(await db.discoveryCandidate.findUnique({ where: { id: candidateId } })).toMatchObject({ status: "pending_review", companyDomain: null });
    expect(await claimCandidates(db, { limit: 5, now: NOW, leaseMs: 60000 })).toEqual([]);
    expect((await requeueCandidate(db, candidateId, NOW)).ok).toBe(false);

    const { transport, requested } = fakeTransport({ [API]: { jobs: [jobFixture(1), jobFixture(2, "Senior Software Engineer")] } });
    expect((await registerCandidate(db, { candidateId, mode: "automatic", now: NOW })).ok).toBe(false);
    expect((await createBoard(db, {
      provider: "greenhouse", boardToken: "manifestfixture", boardUrl: approvalReview.canonicalBoardUrl,
      employerName: "Fixture", enabled: true, pollIntervalMinutes: 360,
    })).ok).toBe(false);
    expect((await previewCareerUrl(db, approvalReview.canonicalBoardUrl, { transport })).ok).toBe(false);
    expect(requested).toEqual([]);
    transport.manifestApiSite = () => fixtureSite();
    const checked = await verifyManifestRow(rows[0], approvalReview, { transport, employerSite: fixtureSite(), now: NOW });
    expect(checked.approval).toBeDefined();
    const results = await Promise.all([1, 2].map(() => registerCandidate(db, {
      candidateId, mode: "manual_approval", manifestApproval: checked.approval, now: NOW,
    })));
    expect(results.filter((r) => r.ok && r.value.created)).toHaveLength(1);
    const board = await db.employerBoard.findFirstOrThrow();
    expect(await db.company.count()).toBe(1);
    expect(await db.discoveryEvidence.count()).toBe(4);
    expect(board.nextSyncAt?.toISOString()).toBe("2026-11-24T20:00:00.000Z");
    expect((await syncBoard(db, board.id, { transport, now: () => NOW })).ok).toBe(false);
    expect(requested).toEqual([API]);

    const summaries = await drainDueBoards({ prisma: db, owner: "manifest-fixture", transport, config: DEFAULT_WORKER_CONFIG, now: () => board.nextSyncAt! });
    expect(summaries).toMatchObject([{ status: "succeeded", created: 1, filteredEmploymentType: 1 }]);
    const saved = await db.jobPosting.findFirstOrThrow({ include: { descriptionSnapshots: true } });
    expect(saved.descriptionSnapshots).toHaveLength(1);
    expect(parseDescription(saved.description)).toContainEqual({ kind: "heading", text: "Responsibilities:" });
    expect(parseDescription(saved.description)).toContainEqual({ kind: "heading", text: "Qualifications:" });
    expect(await claimRevalidations(db, { owner: "revalidation-fixture", now: new Date("2027-01-01T00:00:00Z"), limit: 5, staleSnapshotDays: 3, leaseMs: 60000 })).toEqual([]);
    await compareManifestRegistry(db, rows);
    expect(rows[0].disposition).toBe("already_registered");
    const afterSync = await db.employerBoard.findFirstOrThrow();
    await stageManifestRows(db, rows, NOW);
    expect(await db.employerBoard.findFirstOrThrow()).toEqual(afterSync);
    expect(await db.jobPosting.count()).toBe(1);
  });
});
