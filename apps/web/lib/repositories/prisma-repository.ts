/** PostgreSQL-backed repository. Read-only in Milestone 2A. */
import type { PrismaClient } from "../generated/prisma/client";
import {
  applicationRunSelect,
  coverLetterSummarySelect,
  evaluationInclude,
  jobInclude,
  jobSummarySelect,
  profileInclude,
  projectInclude,
  resumeSummarySelect,
  toApplication,
  toApplicationRun,
  toEmployerBoard,
  toBoardSyncRun,
  toJobSourceRecord,
  toApprovalRequest,
  toCoverLetter,
  toJobMatch,
  toJobPosting,
  toJobPostingSummary,
  toJobProfileMatch,
  toJobSource,
  toProject,
  toResume,
  toSearchProfile,
} from "./prisma-mappers";
import { countProfileHistory } from "../profiles/service";
import { DEFAULT_PAGE_SIZE, pageWindow } from "../pagination";
import type { AtsProvider } from "../types";
import { DEFAULT_PREFERENCES, type DataRepository } from "./repository";

export function createPrismaRepository(prisma: PrismaClient): DataRepository {
  /** Boards ordered by employer, provider, id (stable for pagination), with live sync state. */
  async function employerBoards(window?: { skip: number; take: number }) {
    const [rows, running] = await Promise.all([
      prisma.employerBoard.findMany({
        orderBy: [{ employerName: "asc" }, { provider: "asc" }, { id: "asc" }],
        include: { company: { select: { domain: true } } },
        ...window,
      }),
      prisma.boardSyncRun.findMany({ where: { status: "running" }, select: { boardId: true } }),
    ]);
    // Active = currently listed sightings, one per job per board.
    const active = rows.length ? await prisma.sourceObservation.groupBy({
      by: ["boardId"], where: { boardId: { in: rows.map((r) => r.id) }, closedAt: null }, _count: { _all: true },
    }) : [];
    const runningIds = new Set(running.map((r) => r.boardId));
    const activeById = new Map(active.map((a) => [a.boardId, a._count._all]));
    return rows.map((row) =>
      toEmployerBoard(row, { syncing: runningIds.has(row.id), activeJobCount: activeById.get(row.id) ?? 0, companyDomain: row.company?.domain ?? null }),
    );
  }

  return {
    async listJobSources() {
      // Postgres sorts enums by declaration order, which matches the UI order.
      const rows = await prisma.jobSource.findMany({ orderBy: { provider: "asc" } });
      return rows.map(toJobSource);
    },

    async listJobs() {
      const rows = await prisma.jobPosting.findMany({ include: jobInclude, orderBy: { id: "asc" } });
      return rows.map(toJobPosting);
    },

    async listJobsSummary() {
      const rows = await prisma.jobPosting.findMany({ select: jobSummarySelect, orderBy: { id: "asc" } });
      return rows.map(toJobPostingSummary);
    },

    async listJobsWithMatches() {
      const rows = await prisma.jobPosting.findMany({ include: jobInclude, orderBy: { id: "asc" } });
      return rows.map((row) => ({ job: toJobPosting(row), match: row.match ? toJobMatch(row.match) : null }));
    },

    async listJobsWithMatchesSummary() {
      const rows = await prisma.jobPosting.findMany({ select: jobSummarySelect, orderBy: { id: "asc" } });
      return rows.map((row) => ({ job: toJobPostingSummary(row), match: row.match ? toJobMatch(row.match) : null }));
    },

    async getJobWithMatch(id) {
      const row = await prisma.jobPosting.findUnique({ where: { id }, include: jobInclude });
      return row ? { job: toJobPosting(row), match: row.match ? toJobMatch(row.match) : null } : null;
    },

    async listApplications() {
      const rows = await prisma.application.findMany({ orderBy: { id: "asc" } });
      return rows.map(toApplication);
    },

    async getApplicationForJob(jobId) {
      const row = await prisma.application.findUnique({ where: { jobId } });
      return row ? toApplication(row) : null;
    },

    async listApplicationRuns() {
      const rows = await prisma.workflowRun.findMany({ select: applicationRunSelect, orderBy: { id: "asc" } });
      return rows.map(toApplicationRun);
    },

    async listApprovals() {
      const rows = await prisma.approvalRequest.findMany({ orderBy: { id: "asc" } });
      return rows.map(toApprovalRequest);
    },

    async listResumes() {
      // Legacy metadata rows only; Milestone 6 studio versions (user_id set) are listed by the Studio library.
      const rows = await prisma.resumeArtifact.findMany({ where: { userId: null }, select: resumeSummarySelect, orderBy: { id: "asc" } });
      return rows.map(toResume);
    },

    async listCoverLetters() {
      const rows = await prisma.coverLetterArtifact.findMany({ where: { userId: null }, select: coverLetterSummarySelect, orderBy: { id: "asc" } });
      return rows.map(toCoverLetter);
    },

    async listProjects() {
      const rows = await prisma.project.findMany({ include: projectInclude, orderBy: { id: "asc" } });
      return rows.map(toProject);
    },

    async listSearchProfiles() {
      const rows = await prisma.searchProfile.findMany({
        where: { archivedAt: null },
        include: profileInclude,
        orderBy: [{ createdAt: "asc" }, { name: "asc" }],
      });
      return rows.map(toSearchProfile);
    },

    async listArchivedSearchProfiles() {
      const rows = await prisma.searchProfile.findMany({
        where: { archivedAt: { not: null } },
        include: profileInclude,
        orderBy: [{ archivedAt: "desc" }, { name: "asc" }],
      });
      return rows.map(toSearchProfile);
    },

    async countProfileHistory(profileId) {
      return countProfileHistory(prisma, profileId);
    },

    async listEmployerBoards() {
      return employerBoards();
    },

    async pageEmployerBoards(requested, pageSize = DEFAULT_PAGE_SIZE) {
      const total = await prisma.employerBoard.count();
      const w = pageWindow(requested, total, pageSize);
      const items = await employerBoards({ skip: w.skip, take: w.pageSize });
      // Latest run of each board on this page only (DISTINCT ON board_id).
      const runs = items.length ? await prisma.boardSyncRun.findMany({
        where: { boardId: { in: items.map((b) => b.id) } },
        orderBy: [{ boardId: "asc" }, { startedAt: "desc" }, { id: "desc" }],
        distinct: ["boardId"],
      }) : [];
      const latest = new Map(runs.map((r) => [r.boardId, toBoardSyncRun(r)]));
      return { items: items.map((b) => ({ ...b, latestRun: latest.get(b.id) ?? null })), total, page: w.page, pageSize: w.pageSize, pages: w.pages };
    },

    async getSearchProfile(id) {
      const row = await prisma.searchProfile.findUnique({ where: { id }, include: profileInclude });
      return row ? toSearchProfile(row) : null;
    },

    async getProfileMatchForJob(jobId) {
      const row = await prisma.jobProfileEvaluation.findUnique({ where: { jobId }, include: evaluationInclude });
      return row ? toJobProfileMatch(row) : null;
    },

    async pageBoardSyncRuns(requested, pageSize = DEFAULT_PAGE_SIZE) {
      const total = await prisma.boardSyncRun.count();
      const w = pageWindow(requested, total, pageSize);
      const rows = await prisma.boardSyncRun.findMany({
        orderBy: [{ startedAt: "desc" }, { id: "desc" }],
        skip: w.skip,
        take: w.pageSize,
        include: { board: { select: { employerName: true, provider: true } } },
      });
      const items = rows.map(({ board, ...run }) => ({ ...toBoardSyncRun(run), employerName: board.employerName, provider: board.provider as AtsProvider }));
      return { items, total, page: w.page, pageSize: w.pageSize, pages: w.pages };
    },

    async listJobSightings(jobId) {
      const rows = await prisma.sourceObservation.findMany({
        where: { jobId },
        include: {
          source: { select: { provider: true } },
          board: { select: { employerName: true } },
          revalidations: { orderBy: { checkedAt: "desc" }, take: 5, select: { checkedAt: true, outcome: true, evidence: true, detail: true } },
        },
        orderBy: [{ firstSeenAt: "asc" }, { id: "asc" }],
      });
      return rows.map(toJobSourceRecord);
    },

    async getDefaultPreferences() {
      // Preferences are not persisted yet (Milestone 2B+); return static defaults.
      return structuredClone(DEFAULT_PREFERENCES);
    },
  };
}
