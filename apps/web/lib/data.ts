/**
 * The data boundary for pages. Every page reads through these functions and
 * never imports fixtures or Prisma directly.
 *
 * The backing store is chosen by PROREZ_DATA_SOURCE (see lib/repositories/source.ts):
 * - "fixtures" (default): fictional demo data, fully static and deterministic.
 * - "database": PostgreSQL via Prisma. Reads are deferred to request time with
 *   `connection()`, so builds never contact the database and data is never
 *   baked into prerendered HTML.
 */
import { createFixtureRepository } from "@/lib/repositories/fixture-repository";
import type { DataRepository } from "@/lib/repositories/repository";
import type { Page } from "@/lib/pagination";
import { resolveDataSource } from "@/lib/repositories/source";
import type {
  EmployerBoardWithRun,
  SyncHistoryRun,
  JobSourceRecord,
  Application,
  ApplicationEvent,
  ApplicationInterview,
  ApplicationRun,
  ApprovalRequest,
  CoverLetterArtifact,
  EmployerBoard,
  JobPosting,
  JobProfileMatch,
  JobSource,
  JobWithMatch,
  Project,
  ResumeArtifact,
  SearchPreferences,
  AppSettings,
  SearchProfile,
} from "@/lib/types";

let fixtureRepository: DataRepository | undefined;
let databaseRepository: DataRepository | undefined;

async function repository(): Promise<DataRepository> {
  if (resolveDataSource(process.env) === "fixtures") {
    fixtureRepository ??= createFixtureRepository();
    return fixtureRepository;
  }
  const { connection } = await import("next/server");
  await connection();
  // Milestone 4A: every database read requires the instance owner's session (a no-op in local mode).
  const { requireOwner } = await import("@/lib/auth/session");
  await requireOwner();
  if (!databaseRepository) {
    const [{ getPrisma }, { createPrismaRepository }] = await Promise.all([
      import("@/lib/db/client"),
      import("@/lib/repositories/prisma-repository"),
    ]);
    databaseRepository = createPrismaRepository(getPrisma());
  }
  return databaseRepository;
}

export async function getJobSources(): Promise<JobSource[]> {
  return (await repository()).listJobSources();
}

export async function getJobs(): Promise<JobPosting[]> {
  return (await repository()).listJobs();
}

export async function getJobsSummary(): Promise<JobPosting[]> {
  const repo = await repository();
  return repo.listJobsSummary ? repo.listJobsSummary() : repo.listJobs();
}

export async function getJobsWithMatches(): Promise<JobWithMatch[]> {
  return (await repository()).listJobsWithMatches();
}

export async function getJobsWithMatchesSummary(): Promise<JobWithMatch[]> {
  const repo = await repository();
  return repo.listJobsWithMatchesSummary ? repo.listJobsWithMatchesSummary() : repo.listJobsWithMatches();
}

export async function getJobWithMatch(id: string): Promise<JobWithMatch | null> {
  return (await repository()).getJobWithMatch(id);
}

export async function getApplications(): Promise<Application[]> {
  return (await repository()).listApplications();
}

export async function getApplicationForJob(jobId: string): Promise<Application | null> {
  return (await repository()).getApplicationForJob(jobId);
}

export async function getApplicationRuns(): Promise<ApplicationRun[]> {
  return (await repository()).listApplicationRuns();
}

export async function getApplicationEvents(): Promise<ApplicationEvent[]> {
  if (resolveDataSource(process.env) === "fixtures") return [];
  const { connection } = await import("next/server"); await connection();
  await (await import("@/lib/auth/session")).requireOwner();
  const { getPrisma } = await import("@/lib/db/client");
  const rows = await getPrisma().applicationEvent.findMany({ orderBy: [{ occurredAt: "desc" }, { id: "desc" }] });
  return rows.map((r) => ({ id: r.id, applicationId: r.applicationId, type: r.type, fromValue: r.fromValue, toValue: r.toValue, message: r.message, occurredAt: r.occurredAt.toISOString(), isDemo: r.isDemo }));
}

export async function getApplicationInterviews(): Promise<ApplicationInterview[]> {
  if (resolveDataSource(process.env) === "fixtures") return [];
  const { connection } = await import("next/server"); await connection();
  await (await import("@/lib/auth/session")).requireOwner();
  const { getPrisma } = await import("@/lib/db/client");
  const rows = await getPrisma().applicationInterview.findMany({ orderBy: [{ occurredOn: "desc" }, { createdAt: "desc" }] });
  return rows.map((r) => ({ id: r.id, applicationId: r.applicationId, stage: r.stage, occurredOn: r.occurredOn.toISOString().slice(0, 10), notes: r.notes, createdAt: r.createdAt.toISOString(), isDemo: r.isDemo }));
}

/** M20E dashboard application queue (reads application packages; narrow projection; database mode only). */
export async function getApplicationAssistQueue(): Promise<import("@/lib/quick-apply/assist").DashboardApplicationQueue | null> {
  if (resolveDataSource(process.env) === "fixtures") return null;
  const { connection } = await import("next/server"); await connection();
  const viewer = await (await import("@/lib/auth/session")).requireOwner();
  const [{ getPrisma }, { dashboardApplicationQueue }] = await Promise.all([
    import("@/lib/db/client"),
    import("@/lib/quick-apply/assist"),
  ]);
  return dashboardApplicationQueue(getPrisma(), viewer.userId);
}

export async function getApprovals(): Promise<ApprovalRequest[]> {
  return (await repository()).listApprovals();
}

export async function getResumes(): Promise<ResumeArtifact[]> {
  return (await repository()).listResumes();
}

export async function getCoverLetters(): Promise<CoverLetterArtifact[]> {
  return (await repository()).listCoverLetters();
}

export async function getProjects(): Promise<Project[]> {
  return (await repository()).listProjects();
}

export async function getSearchProfiles(): Promise<SearchProfile[]> {
  return (await repository()).listSearchProfiles();
}

export async function getSearchProfile(id: string): Promise<SearchProfile | null> {
  return (await repository()).getSearchProfile(id);
}

export async function getProfileMatchForJob(jobId: string): Promise<JobProfileMatch | null> {
  return (await repository()).getProfileMatchForJob(jobId);
}

export async function getArchivedSearchProfiles(): Promise<SearchProfile[]> {
  return (await repository()).listArchivedSearchProfiles();
}

/** Notified-history counts per profile id (drives delete-vs-archive messaging). */
export async function getProfileHistoryCounts(profileIds: readonly string[]): Promise<Record<string, number>> {
  const repo = await repository();
  const counts = await Promise.all(profileIds.map((id) => repo.countProfileHistory(id)));
  return Object.fromEntries(profileIds.map((id, i) => [id, counts[i]]));
}

export async function getEmployerBoards(): Promise<EmployerBoard[]> {
  return (await repository()).listEmployerBoards();
}

export async function getEmployerBoardsPage(page: number): Promise<Page<EmployerBoardWithRun>> {
  return (await repository()).pageEmployerBoards(page);
}

export async function getBoardSyncRunsPage(page: number): Promise<Page<SyncHistoryRun>> {
  return (await repository()).pageBoardSyncRuns(page);
}

export async function getJobSightings(jobId: string): Promise<JobSourceRecord[]> {
  return (await repository()).listJobSightings(jobId);
}

export async function getDefaultPreferences(): Promise<SearchPreferences> {
  return (await repository()).getDefaultPreferences();
}

export async function getAppSettings(): Promise<AppSettings> {
  if (resolveDataSource(process.env) === "fixtures") {
    const { defaultSettings } = await import("@/lib/settings/defaults");
    return defaultSettings();
  }
  const { connection } = await import("next/server");
  await connection();
  await (await import("@/lib/auth/session")).requireOwner();
  const [{ getPrisma }, { readSettings }] = await Promise.all([
    import("@/lib/db/client"), import("@/lib/settings/service"),
  ]);
  return readSettings(getPrisma());
}

// ---------------------------------------------------------------------------
// Lookup helpers
// ---------------------------------------------------------------------------

export interface JobIndex {
  get(id: string | null | undefined): JobPosting | undefined;
}

export function toJobIndex(jobs: readonly JobPosting[]): JobIndex {
  const map = new Map(jobs.map((j) => [j.id, j]));
  return { get: (id) => (id ? map.get(id) : undefined) };
}

export async function getJobIndex(): Promise<JobIndex> {
  return toJobIndex(await getJobs());
}

/** Discovery section of the Boards page (database mode only; fixtures have no discovery). */
/** Source health (Milestone 3E); database mode only. */
export async function getSourceHealth(): Promise<import("@/lib/monitoring/health").SourceHealth | null> {
  if (resolveDataSource(process.env) === "fixtures") return null;
  const { connection } = await import("next/server");
  await connection();
  await (await import("@/lib/auth/session")).requireOwner();
  const [{ getPrisma }, { loadSourceHealth }, { loadGovernedSources }, { trafficPoliciesFromEnv }] = await Promise.all([
    import("@/lib/db/client"), import("@/lib/monitoring/health"), import("@/lib/monitoring/source-traffic"), import("@/lib/ats/source-policy"),
  ]);
  const [health, governed] = await Promise.all([loadSourceHealth(getPrisma()), loadGovernedSources(getPrisma(), trafficPoliciesFromEnv(process.env))]);
  return { ...health, governed };
}

export async function getDiscoveryDashboard(queue?: import("@/lib/discovery/queue-filters").DiscoveryQueueOptions): Promise<import("@/lib/discovery/dashboard").DiscoveryDashboard | null> {
  if (resolveDataSource(process.env) === "fixtures") return null;
  const { connection } = await import("next/server");
  await connection();
  await (await import("@/lib/auth/session")).requireOwner();
  const [{ getPrisma }, { loadDiscoveryDashboard }] = await Promise.all([import("@/lib/db/client"), import("@/lib/discovery/dashboard")]);
  return loadDiscoveryDashboard(getPrisma(), process.env, queue);
}
