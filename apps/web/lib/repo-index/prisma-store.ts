/**
 * PostgreSQL adapter for the repository sync lane (M16E). NOT YET EXECUTED against a database (no PostgreSQL
 * available): type-checked only; behaviour is covered by tests/db/m16-repo-sync.db.test.ts (BLOCKED) and, for the
 * state machine, by in-memory tests of processJob.
 */
import { createHash, randomUUID } from "node:crypto";
import { Prisma, type PrismaClient } from "../generated/prisma/client";
import { notifyWorkerLane } from "../worker/pg-wakeup";
import type { BuildResult } from "./build";
import { LEASE_MS, LeaseLostError, MAX_ATTEMPTS, type JobRow, type SyncStore } from "./sync";
import { PIPELINE_VERSION, type FileAnalysis, type IndexedFile, type RepositoryIndex } from "./types";

/** Snapshot storage split: lightweight inventory vs per-file analyses (kept together in `index` for M16F). */
export function splitIndex(i: RepositoryIndex) {
  const analyses: Record<string, FileAnalysis> = {}; const inventory = i.files.map(({ analysis, ...f }) => { if (analysis) analyses[f.path] = analysis; return f; });
  const manifests = i.files.flatMap((f) => (f.analysis?.observations ?? []).filter((o) => o.kind === "dependency" || o.kind === "build_target"));
  return { inventory, manifests: { observations: manifests }, index: { analyses, subsystems: i.subsystems, edges: i.edges, languages: i.languages, stats: i.stats } };
}
export function joinIndex(row: { commitSha: string; branch: string; treeHash: string; status: string; limitations: unknown; pipelineVersion: number; inventory: unknown; index: unknown }, repository: { owner: string; name: string }): RepositoryIndex | null {
  const ix = row.index as { analyses?: Record<string, FileAnalysis>; subsystems?: RepositoryIndex["subsystems"]; edges?: RepositoryIndex["edges"]; languages?: Record<string, number>; stats?: RepositoryIndex["stats"] } | null;
  if (!ix?.analyses || !Array.isArray(row.inventory)) return null;
  const files = (row.inventory as IndexedFile[]).map((f) => ({ ...f, ...(ix.analyses![f.path] ? { analysis: ix.analyses![f.path] } : {}) }));
  return { pipelineVersion: row.pipelineVersion, repository, branch: row.branch, commitSha: row.commitSha, treeSha: row.treeHash, status: row.status as "complete" | "partial", limitations: Array.isArray(row.limitations) ? (row.limitations as string[]) : [], files, subsystems: ix.subsystems ?? [], edges: ix.edges ?? [], languages: ix.languages ?? {}, stats: ix.stats ?? { files: files.length, analyzed: 0, excluded: 0, skipped: 0, fetched: 0, reused: 0, bytesFetched: 0, observations: 0 } };
}

const toJob = (r: { id: string; userId: string; repositoryId: string; kind: string; trigger: string; branch: string | null; attempts: number }): JobRow => ({ id: r.id, userId: r.userId, repositoryId: r.repositoryId, kind: r.kind, trigger: r.trigger === "scheduled" ? "scheduled" : "manual", branch: r.branch, attempts: r.attempts });
const asRecord = (v: unknown): Record<string, string[]> => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, string[]>) : {});

/** Claims the next runnable job. Manual before scheduled, then FIFO. Recovers expired leases and sweeps cancelled queued jobs periodically. */
export async function claimNextSyncJob(db: PrismaClient, owner: string, now: Date, opts: { sweepStale?: boolean } = {}): Promise<JobRow | null> {
  if (opts.sweepStale === false) {
    const rows = await db.$queryRaw<{ id: string; user_id: string; repository_id: string; kind: string; trigger: string; branch: string | null; attempts: number }[]>`
      UPDATE repository_sync_jobs j SET status='running', lease_owner=${owner}, lease_expires_at=${new Date(now.getTime() + LEASE_MS)}, attempts=j.attempts+1, started_at=COALESCE(j.started_at, ${now}), updated_at=${now}
      WHERE j.id = (SELECT id FROM repository_sync_jobs WHERE status='queued' AND kind <> 'analyze' AND NOT cancel_requested AND (run_after IS NULL OR run_after <= ${now}) ORDER BY (trigger='manual') DESC, created_at LIMIT 1 FOR UPDATE SKIP LOCKED)
      RETURNING j.id, j.user_id, j.repository_id, j.kind, j.trigger, j.branch, j.attempts`;
    const r = rows[0]; return r ? toJob({ id: r.id, userId: r.user_id, repositoryId: r.repository_id, kind: r.kind, trigger: r.trigger, branch: r.branch, attempts: r.attempts }) : null;
  }
  return db.$transaction(async (tx) => {
    await tx.$executeRaw`UPDATE repository_sync_jobs SET status='cancelled', finished_at=${now}, error='cancelled before start', lease_owner=NULL, lease_expires_at=NULL WHERE status IN ('queued') AND cancel_requested`;
    await tx.$executeRaw`UPDATE repository_sync_jobs SET status='failed', finished_at=${now}, error='worker lease expired after the maximum number of attempts', lease_owner=NULL, lease_expires_at=NULL WHERE status='running' AND lease_expires_at < ${now} AND attempts >= ${MAX_ATTEMPTS}`;
    await tx.$executeRaw`UPDATE repository_sync_jobs SET status='queued', lease_owner=NULL, lease_expires_at=NULL, error='recovered after interrupted run' WHERE status='running' AND lease_expires_at < ${now} AND attempts < ${MAX_ATTEMPTS}`;
    const rows = await tx.$queryRaw<{ id: string; user_id: string; repository_id: string; kind: string; trigger: string; branch: string | null; attempts: number }[]>`
      UPDATE repository_sync_jobs j SET status='running', lease_owner=${owner}, lease_expires_at=${new Date(now.getTime() + LEASE_MS)}, attempts=j.attempts+1, started_at=COALESCE(j.started_at, ${now}), updated_at=${now}
      WHERE j.id = (SELECT id FROM repository_sync_jobs WHERE status='queued' AND kind <> 'analyze' AND NOT cancel_requested AND (run_after IS NULL OR run_after <= ${now}) ORDER BY (trigger='manual') DESC, created_at LIMIT 1 FOR UPDATE SKIP LOCKED)
      RETURNING j.id, j.user_id, j.repository_id, j.kind, j.trigger, j.branch, j.attempts`;
    const r = rows[0]; return r ? toJob({ id: r.id, userId: r.user_id, repositoryId: r.repository_id, kind: r.kind, trigger: r.trigger, branch: r.branch, attempts: r.attempts }) : null;
  });
}

/** Order-independent fingerprint of an owner subsystem map. */
export function subsystemMapHash(map: unknown): string {
  const m = map && typeof map === "object" && !Array.isArray(map) ? (map as Record<string, unknown>) : {};
  const norm = Object.entries(m).map(([k, v]) => [k, (Array.isArray(v) ? v.map(String) : []).sort()] as const).sort((x, y) => x[0].localeCompare(y[0]));
  return createHash("sha256").update(JSON.stringify(norm)).digest("hex").slice(0, 16);
}

export type EnqueueResult = { ok: true; jobId: string; existing: boolean } | { ok: false; reason: string };
/** Manual or scheduled request. Per-user authorised; at most one queued/running job per repository (DB-enforced), so duplicates return the active job. */
export async function enqueueRepositorySync(db: PrismaClient, input: { userId: string; repositoryId: string; trigger: "manual" | "scheduled"; branch?: string | null; now?: Date; bucket?: string }): Promise<EnqueueResult> {
  const repo = await db.repository.findFirst({ where: { id: input.repositoryId, userId: input.userId }, select: { id: true, status: true, user: { select: { role: true } } } });
  if (!repo || repo.user.role !== "owner") return { ok: false, reason: "repository not found" };
  if (repo.status !== "linked") return { ok: false, reason: `repository is ${repo.status}` };
  const key = input.trigger === "scheduled" ? `scheduled:${input.bucket ?? (input.now ?? new Date()).toISOString().slice(0, 13)}` : `manual:${randomUUID()}`;
  try {
    const j = await db.repositorySyncJob.create({ data: { userId: input.userId, repositoryId: repo.id, kind: "sync", trigger: input.trigger, branch: input.branch ?? null, idempotencyKey: key } });
    notifyWorkerLane(db, "repoSync");
    return { ok: true, jobId: j.id, existing: false };
  } catch (e) {
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") {
      const active = await db.repositorySyncJob.findFirst({ where: { repositoryId: repo.id, userId: input.userId, status: { in: ["queued", "running"] } }, select: { id: true } });
      if (active) return { ok: true, jobId: active.id, existing: true };
      return { ok: false, reason: "already requested for this period" };
    }
    throw e;
  }
}

export async function requestCancelSync(db: PrismaClient, userId: string, jobId: string): Promise<boolean> {
  const r = await db.repositorySyncJob.updateMany({ where: { id: jobId, userId, status: { in: ["queued", "running"] } }, data: { cancelRequested: true } });
  return r.count === 1;
}

/** Scheduled polling. Does nothing unless PROREZ_REPO_SYNC_SCHEDULE=on AND the repository has an interval set (both default off). */
export async function enqueueDueScheduled(db: PrismaClient, now: Date, env: Readonly<Record<string, string | undefined>> = process.env): Promise<number> {
  if (env.PROREZ_REPO_SYNC_SCHEDULE !== "on") return 0;
  const due = await db.repository.findMany({
    where: { status: "linked", syncIntervalMinutes: { not: null }, health: { notIn: ["auth_failed", "access_revoked", "not_found"] }, user: { role: "owner" }, syncJobs: { none: { status: { in: ["queued", "running"] } } } },
    select: { id: true, userId: true, syncIntervalMinutes: true, lastAttemptAt: true }, take: 50, orderBy: { lastAttemptAt: { sort: "asc", nulls: "first" } },
  });
  let n = 0;
  for (const r of due) {
    if (r.lastAttemptAt && now.getTime() - r.lastAttemptAt.getTime() < r.syncIntervalMinutes! * 60_000) continue;
    const res = await enqueueRepositorySync(db, { userId: r.userId, repositoryId: r.id, trigger: "scheduled", now, bucket: `${r.id}:${Math.floor(now.getTime() / (r.syncIntervalMinutes! * 60_000))}` });
    await db.repository.updateMany({ where: { id: r.id, userId: r.userId }, data: { lastAttemptAt: now } });
    if (res.ok && !res.existing) n++;
  }
  return n;
}

export function createPrismaSyncStore(db: PrismaClient, owner: string, now: () => Date = () => new Date()): SyncStore {
  const leaseWhere = (job: JobRow) => ({ id: job.id, userId: job.userId, leaseOwner: owner, status: "running" });
  const verifyLease = async (tx: Prisma.TransactionClient, job: JobRow) => { if ((await tx.repositorySyncJob.count({ where: leaseWhere(job) })) !== 1) throw new LeaseLostError(); };
  return {
    async loadRepo(userId, repositoryId) {
      const r = await db.repository.findFirst({ where: { id: repositoryId, userId }, include: { user: { select: { role: true } } } });
      return r ? { id: r.id, userId: r.userId, userRole: r.user.role, connection: r.connection, owner: r.owner, name: r.name, visibility: r.visibility, status: r.status, health: r.health, aiAuthorization: r.aiAuthorization, disclosure: r.disclosure, defaultBranch: r.defaultBranch, selectedBranch: r.selectedBranch, excludeGlobs: r.excludeGlobs ?? [], subsystemMap: asRecord(r.subsystemMap), budget: r.budget, lastSyncedSha: r.lastSyncedSha } : null;
    },
    async loadPrevious(repositoryId, branch) {
      const repo = await db.repository.findUnique({ where: { id: repositoryId }, select: { owner: true, name: true } }); if (!repo) return null;
      const rows = await db.repositorySnapshot.findMany({ where: { repositoryId, pipelineVersion: PIPELINE_VERSION }, orderBy: { analyzedAt: "desc" }, take: 10 });
      const row = rows.find((r) => r.branch === branch) ?? rows[0]; // other branch is still a valid content cache
      return row ? joinIndex(row, repo) : null;
    },
    async extendLease(job) { return (await db.repositorySyncJob.updateMany({ where: leaseWhere(job), data: { leaseExpiresAt: new Date(now().getTime() + LEASE_MS) } })).count === 1; },
    async isCancelRequested(job) { return !!(await db.repositorySyncJob.findFirst({ where: { id: job.id, userId: job.userId, cancelRequested: true }, select: { id: true } })); },
    async setProgress(job, p) { await db.repositorySyncJob.updateMany({ where: leaseWhere(job), data: { progress: p } }); },
    async setHealth(repo, health, detail) { await db.repository.updateMany({ where: { id: repo.id, userId: repo.userId }, data: { health, healthDetail: detail, lastAttemptAt: now() } }); },
    async finish(job, repo, status, note) {
      const t = now();
      await db.repositorySyncJob.updateMany({ where: leaseWhere(job), data: { status, error: status === "succeeded" ? null : note, finishedAt: t, leaseOwner: null, leaseExpiresAt: null, ...(status === "succeeded" ? { progress: { phase: "done", note } } : {}) } });
      if (repo) await db.repository.updateMany({ where: { id: repo.id, userId: repo.userId }, data: { lastAttemptAt: t } });
    },
    async requeue(job, runAfter, note) { await db.repositorySyncJob.updateMany({ where: leaseWhere(job), data: { status: "queued", runAfter, error: note, leaseOwner: null, leaseExpiresAt: null } }); },
    async commit(job, repo, result: BuildResult, head, branch) {
      const t = now(); const ix = result.index; const parts = splitIndex(ix);
      // Fingerprint of the owner's subsystem map: a changed map must refresh the grouping of an already-stored snapshot of the same commit.
      const mapHash = subsystemMapHash(repo.subsystemMap);
      await db.$transaction(async (tx) => {
        await verifyLease(tx, job);
        const existing = await tx.repositorySnapshot.findUnique({ where: { repositoryId_commitSha_pipelineVersion: { repositoryId: repo.id, commitSha: head.sha, pipelineVersion: PIPELINE_VERSION } } });
        const data = { branch, treeHash: head.treeSha, status: ix.status, limitations: ix.limitations, stats: { ...ix.stats, subsystemMapHash: mapHash } as unknown as Prisma.InputJsonValue, inventory: parts.inventory as unknown as Prisma.InputJsonValue, manifests: parts.manifests as unknown as Prisma.InputJsonValue, index: parts.index as unknown as Prisma.InputJsonValue };
        if (!existing) await tx.repositorySnapshot.create({ data: { userId: repo.userId, repositoryId: repo.id, commitSha: head.sha, pipelineVersion: PIPELINE_VERSION, ...data } });
        else if ((existing.status === "partial" && ix.status === "complete") || (existing.stats as { subsystemMapHash?: string } | null)?.subsystemMapHash !== mapHash) await tx.repositorySnapshot.update({ where: { id: existing.id }, data }); // otherwise immutable: files and blobs of a commit never change, only an owner map change regroups them
        // Subsystems: never deleted; removed ones are marked, and approved evidence is NEVER altered (events only).
        const old = new Map((await tx.repositorySubsystem.findMany({ where: { repositoryId: repo.id, userId: repo.userId } })).map((s) => [s.name, s]));
        const changed = new Set<string>();
        for (const s of ix.subsystems) {
          const o = old.get(s.name); const det = { basis: s.basis, confidence: s.confidence, ambiguities: s.ambiguities, languages: s.languages, categories: s.categories, dependsOn: s.dependsOn, files: s.files } as unknown as Prisma.InputJsonValue;
          if (!o) await tx.repositorySubsystem.create({ data: { userId: repo.userId, repositoryId: repo.id, name: s.name, paths: s.paths, contentHash: s.contentHash, analysisKey: s.analysisKey, deterministic: det, state: "current", firstSeenSha: head.sha, lastSeenSha: head.sha } });
          else {
            const moved = o.contentHash !== s.contentHash || o.analysisKey !== s.analysisKey || o.state === "removed";
            if (moved) changed.add(o.id);
            await tx.repositorySubsystem.update({ where: { id: o.id }, data: { paths: s.paths, contentHash: s.contentHash, analysisKey: s.analysisKey, deterministic: det, lastSeenSha: head.sha, state: moved && o.analysis ? "stale" : "current" } });
          }
        }
        const now1 = new Set(ix.subsystems.map((s) => s.name));
        for (const [name, o] of old) if (!now1.has(name) && o.state !== "removed") { changed.add(o.id); await tx.repositorySubsystem.update({ where: { id: o.id }, data: { state: "removed" } }); }
        if (changed.size) {
          const linked = await tx.contribution.findMany({ where: { userId: repo.userId, subsystemId: { in: [...changed] } }, select: { id: true, state: true } });
          if (linked.length) await tx.evidenceEvent.createMany({ data: linked.map((c) => ({ userId: repo.userId, entityType: "contribution", entityId: c.id, action: "source_changed", toState: c.state, actor: "system" })) });
        }
        await tx.repository.updateMany({ where: { id: repo.id, userId: repo.userId }, data: { lastAttemptAt: t, ...(ix.status === "complete" ? { lastSyncedSha: head.sha, lastSyncedAt: t } : {}) } });
        await tx.repositorySyncJob.updateMany({ where: leaseWhere(job), data: { status: ix.status === "complete" ? "succeeded" : "failed", error: ix.status === "complete" ? null : `partial: ${ix.limitations[0] ?? "incomplete analysis"}`.slice(0, 300), toSha: head.sha, finishedAt: t, leaseOwner: null, leaseExpiresAt: null, usage: { fetched: ix.stats.fetched, reused: ix.stats.reused, bytes: ix.stats.bytesFetched, mode: result.mode }, progress: { phase: "done", mode: result.mode, modeReason: result.modeReason, status: ix.status } } });
      }, { timeout: 60_000 });
    },
  };
}
