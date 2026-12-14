/**
 * PostgreSQL adapter for the semantic analysis lane (M16F). NOT YET EXECUTED against a database: type-checked only; see
 * tests/db/m16-ai-evidence.db.test.ts (BLOCKED). Reuses repository_sync_jobs (kind = 'analyze'), the lease pattern and FOR UPDATE
 * SKIP LOCKED claim from the M16E lane, so semantic analysis has its own job rows, status, attempts, budget and cancellation
 * without a second queue table. A partial unique index allows one active job per (repository, kind).
 */
import { randomUUID } from "node:crypto";
import { Prisma, type PrismaClient } from "../generated/prisma/client";
import { notifyWorkerLane } from "../worker/pg-wakeup";
import { mayAnalyse } from "../github/consent";
import { joinIndex } from "../repo-index/prisma-store";
import { LEASE_MS, LeaseLostError, MAX_ATTEMPTS, type JobRow } from "../repo-index/sync";
import { PIPELINE_VERSION } from "../repo-index/types";
import { createPrismaSyncStore } from "../repo-index/prisma-store";
import { parseAnalysisParams, type AnalysisJob, type AnalysisStore, type CacheEntry, type UnitResult } from "./analyze";
import { materializeProposals, refreshSourceStatus } from "./service";
import { PROMPT_VERSION, SCHEMA_VERSION } from "./types";

const json = (v: unknown) => v as Prisma.InputJsonValue;

export async function claimNextAnalysisJob(db: PrismaClient, owner: string, now: Date, opts: { sweepStale?: boolean } = {}): Promise<AnalysisJob | null> {
  if (opts.sweepStale === false) {
    const rows = await db.$queryRaw<{ id: string; user_id: string; repository_id: string; trigger: string; branch: string | null; attempts: number; params: unknown }[]>`
      UPDATE repository_sync_jobs j SET status='running', lease_owner=${owner}, lease_expires_at=${new Date(now.getTime() + LEASE_MS)}, attempts=j.attempts+1, started_at=COALESCE(j.started_at, ${now}), updated_at=${now}
      WHERE j.id = (SELECT id FROM repository_sync_jobs WHERE kind='analyze' AND status='queued' AND NOT cancel_requested AND (run_after IS NULL OR run_after <= ${now}) ORDER BY created_at LIMIT 1 FOR UPDATE SKIP LOCKED)
      RETURNING j.id, j.user_id, j.repository_id, j.trigger, j.branch, j.attempts, j.params`;
    const r = rows[0];
    return r ? { id: r.id, userId: r.user_id, repositoryId: r.repository_id, kind: "analyze", trigger: "manual" as const, branch: r.branch, attempts: r.attempts, params: r.params } : null;
  }
  return db.$transaction(async (tx) => {
    await tx.$executeRaw`UPDATE repository_sync_jobs SET status='cancelled', finished_at=${now}, error='cancelled before start', lease_owner=NULL, lease_expires_at=NULL WHERE kind='analyze' AND status='queued' AND cancel_requested`;
    await tx.$executeRaw`UPDATE repository_sync_jobs SET status='failed', finished_at=${now}, error='worker lease expired after the maximum number of attempts', lease_owner=NULL, lease_expires_at=NULL WHERE kind='analyze' AND status='running' AND lease_expires_at < ${now} AND attempts >= ${MAX_ATTEMPTS}`;
    await tx.$executeRaw`UPDATE repository_sync_jobs SET status='queued', lease_owner=NULL, lease_expires_at=NULL, error='recovered after interrupted run' WHERE kind='analyze' AND status='running' AND lease_expires_at < ${now} AND attempts < ${MAX_ATTEMPTS}`;
    const rows = await tx.$queryRaw<{ id: string; user_id: string; repository_id: string; trigger: string; branch: string | null; attempts: number; params: unknown }[]>`
      UPDATE repository_sync_jobs j SET status='running', lease_owner=${owner}, lease_expires_at=${new Date(now.getTime() + LEASE_MS)}, attempts=j.attempts+1, started_at=COALESCE(j.started_at, ${now}), updated_at=${now}
      WHERE j.id = (SELECT id FROM repository_sync_jobs WHERE kind='analyze' AND status='queued' AND NOT cancel_requested AND (run_after IS NULL OR run_after <= ${now}) ORDER BY created_at LIMIT 1 FOR UPDATE SKIP LOCKED)
      RETURNING j.id, j.user_id, j.repository_id, j.trigger, j.branch, j.attempts, j.params`;
    const r = rows[0];
    return r ? { id: r.id, userId: r.user_id, repositoryId: r.repository_id, kind: "analyze", trigger: "manual" as const, branch: r.branch, attempts: r.attempts, params: r.params } : null;
  });
}

export type EnqueueAnalysisResult = { ok: true; jobId: string; existing: boolean } | { ok: false; reason: string };
/**
 * Manual request only (analysis is never scheduled). Refused unless: the user is the owner, the repository is linked, a snapshot
 * for the pinned commit exists, an explicit budget is given, and at least one named provider is already authorised for this repository.
 */
export async function enqueueRepositoryAnalysis(db: PrismaClient, input: { userId: string; repositoryId: string; params: unknown }): Promise<EnqueueAnalysisResult> {
  const parsed = parseAnalysisParams(input.params);
  if (!parsed.ok) return { ok: false, reason: parsed.reason };
  const repo = await db.repository.findFirst({ where: { id: input.repositoryId, userId: input.userId }, select: { id: true, status: true, visibility: true, aiAuthorization: true, user: { select: { role: true } } } });
  if (!repo || repo.user.role !== "owner") return { ok: false, reason: "repository not found" };
  if (repo.status !== "linked") return { ok: false, reason: `repository is ${repo.status}` };
  const consented = parsed.value.providers.filter((p) => mayAnalyse({ visibility: repo.visibility, status: repo.status, aiAuthorization: repo.aiAuthorization, disclosure: "undecided" }, p).allowed);
  if (!consented.length) return { ok: false, reason: "no requested provider is authorised for this repository; grant it explicitly first" };
  const snap = await db.repositorySnapshot.findFirst({ where: { repositoryId: repo.id, userId: input.userId, commitSha: parsed.value.commit, pipelineVersion: PIPELINE_VERSION }, select: { id: true } });
  if (!snap) return { ok: false, reason: "no indexed snapshot for that commit; run repository sync first" };
  try {
    const j = await db.repositorySyncJob.create({ data: { userId: input.userId, repositoryId: repo.id, kind: "analyze", trigger: "manual", idempotencyKey: `analyze:${randomUUID()}`, params: json(parsed.value) } });
    notifyWorkerLane(db, "repoAi");
    return { ok: true, jobId: j.id, existing: false };
  } catch (e) {
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") {
      const active = await db.repositorySyncJob.findFirst({ where: { repositoryId: repo.id, userId: input.userId, kind: "analyze", status: { in: ["queued", "running"] } }, select: { id: true } });
      if (active) return { ok: true, jobId: active.id, existing: true };
    }
    throw e;
  }
}

export function createPrismaAnalysisStore(db: PrismaClient, owner: string, now: () => Date = () => new Date()): AnalysisStore {
  const sync = createPrismaSyncStore(db, owner, now);
  const leaseWhere = (job: JobRow) => ({ id: job.id, userId: job.userId, leaseOwner: owner, status: "running", kind: "analyze" });
  return {
    loadRepo: (userId, repositoryId) => sync.loadRepo(userId, repositoryId),
    async loadSnapshot(repositoryId, commit) {
      const repo = await db.repository.findUnique({ where: { id: repositoryId }, select: { owner: true, name: true } }); if (!repo) return null;
      const row = await db.repositorySnapshot.findFirst({ where: { repositoryId, commitSha: commit, pipelineVersion: PIPELINE_VERSION } });
      return row ? joinIndex(row, repo) : null;
    },
    async cacheGet(userId, repositoryId, key) {
      const r = await db.repositoryAnalysis.findFirst({ where: { userId, repositoryId, cacheKey: key, status: "valid" } });
      return r ? ({ cacheKey: r.cacheKey, level: r.level as CacheEntry["level"], subsystem: r.subsystem, provider: r.provider, model: r.model, result: r.result as unknown as UnitResult, usage: (r.usage ?? {}) as CacheEntry["usage"], createdAt: r.createdAt }) : null;
    },
    async extendLease(job) { return (await db.repositorySyncJob.updateMany({ where: leaseWhere(job), data: { leaseExpiresAt: new Date(now().getTime() + LEASE_MS) } })).count === 1; },
    isCancelRequested: (job) => sync.isCancelRequested(job),
    async setProgress(job, p) { await db.repositorySyncJob.updateMany({ where: leaseWhere(job), data: { progress: p } }); },
    async finish(job, _repo, status, note) { await db.repositorySyncJob.updateMany({ where: leaseWhere(job), data: { status, error: note, finishedAt: now(), leaseOwner: null, leaseExpiresAt: null } }); },
    async commit(job, repo, outcome, end) {
      const t = now();
      await db.$transaction(async (tx) => {
        if ((await tx.repositorySyncJob.count({ where: leaseWhere(job) })) !== 1) throw new LeaseLostError();
        // Authority is re-read INSIDE the transaction: nothing is persisted for a repository excluded a moment ago.
        const cur = await tx.repository.findFirst({ where: { id: repo.id, userId: repo.userId }, select: { status: true, aiAuthorization: true, visibility: true, experienceId: true, user: { select: { role: true } } } });
        if (!cur || cur.status !== "linked" || cur.user.role !== "owner") { await tx.repositorySyncJob.updateMany({ where: leaseWhere(job), data: { status: "cancelled", error: "repository was excluded or disconnected", finishedAt: t, leaseOwner: null, leaseExpiresAt: null } }); return; }
        const allowed = (p: string) => mayAnalyse({ visibility: cur.visibility, status: cur.status, aiAuthorization: cur.aiAuthorization, disclosure: "undecided" }, p).allowed;
        const fresh = outcome.fresh.filter((e) => allowed(e.provider));
        for (const e of fresh) {
          const data = { commitSha: outcome.commit, level: e.level, subsystem: e.subsystem, provider: e.provider, model: e.model, promptVersion: PROMPT_VERSION, schemaVersion: SCHEMA_VERSION, status: "valid", result: json(e.result), usage: json(e.usage), invalidatedReason: null, invalidatedAt: null };
          await tx.repositoryAnalysis.upsert({ where: { userId_repositoryId_cacheKey: { userId: repo.userId, repositoryId: repo.id, cacheKey: e.cacheKey } }, create: { userId: repo.userId, repositoryId: repo.id, cacheKey: e.cacheKey, ...data }, update: data });
        }
        const proposals = outcome.proposals.filter((p) => fresh.some((e) => e.result.proposals?.includes(p)) || outcome.units.some((u) => u.status === "cache" && u.subsystem === p.subsystem));
        const m = await materializeProposals(tx, { userId: repo.userId, repo: { id: repo.id, experienceId: cur.experienceId }, commit: outcome.commit, proposals, provider: fresh[0]?.provider ?? "cache", model: fresh[0]?.model ?? "cache", now: t });
        const snap = await tx.repositorySnapshot.findFirst({ where: { repositoryId: repo.id, userId: repo.userId, commitSha: outcome.commit, pipelineVersion: PIPELINE_VERSION }, select: { inventory: true } });
        if (snap && Array.isArray(snap.inventory)) await refreshSourceStatus(tx, repo.userId, repo.id, new Map((snap.inventory as { path: string; blobSha: string }[]).map((f) => [f.path, f.blobSha])));
        const usage = { ...outcome.usage, cache: outcome.cache, materialized: m, units: outcome.units.map((u) => ({ l: u.level, s: u.subsystem, st: u.status })) };
        if ("requeueAt" in end) await tx.repositorySyncJob.updateMany({ where: leaseWhere(job), data: { status: "queued", runAfter: end.requeueAt, error: end.note, usage: json(usage), leaseOwner: null, leaseExpiresAt: null } });
        else await tx.repositorySyncJob.updateMany({ where: leaseWhere(job), data: { status: end.job, error: end.note, usage: json(usage), toSha: outcome.commit, finishedAt: t, leaseOwner: null, leaseExpiresAt: null, progress: json({ phase: "done", status: outcome.status }) } });
      }, { timeout: 60_000 });
    },
  };
}
