/**
 * Repository synchronisation orchestration (M16E). Storage and GitHub are injected ports so the whole state machine
 * is tested without PostgreSQL or the network; `prisma-store.ts` is the PostgreSQL adapter.
 *
 * Invariants:
 *  - Authorisation, credential and consent are re-checked here at EXECUTION time, not only at enqueue.
 *  - `last_synced_sha` advances only when the snapshot is COMPLETE. A partial snapshot is stored but the job ends `failed`
 *    ("partial: ...") and is never retried automatically (retrying cannot fix a budget).
 *  - Every write verifies the job lease still belongs to this worker; a lost lease aborts without writing.
 *  - No external AI is called anywhere in this lane. Repository content is only parsed as text.
 */
import { mayAnalyse, LOCAL_ANALYSIS } from "../github/consent";
import { GithubError, type GithubHealth } from "../github/client";
import { redactSecrets } from "../github/secrets";
import { buildIndex, CancelledError, type BuildResult } from "./build";
import { DEFAULT_LIMITS, type BuildLimits, type RepositoryIndex, type TreeEntry } from "./types";

export const MAX_ATTEMPTS = 3;
export const LEASE_MS = 5 * 60_000;
export class LeaseLostError extends Error { constructor() { super("lease lost"); } }

export interface JobRow { id: string; userId: string; repositoryId: string; kind: string; trigger: "manual" | "scheduled"; branch: string | null; attempts: number }
export interface RepoRow {
  id: string; userId: string; userRole: string; connection: string; owner: string; name: string; visibility: string; status: string; health: string;
  aiAuthorization: unknown; disclosure: string; defaultBranch: string | null; selectedBranch: string | null; excludeGlobs: string[]; subsystemMap: Record<string, string[]>; budget: unknown; lastSyncedSha: string | null;
}

export interface GithubReader {
  getBranch(owner: string, name: string, branch: string): Promise<{ sha: string; treeSha: string }>;
  getTree(owner: string, name: string, treeSha: string): Promise<{ truncated: boolean; entries: TreeEntry[] }>;
  getBlob(owner: string, name: string, sha: string): Promise<string | null>;
}

export interface SyncStore {
  loadRepo(userId: string, repositoryId: string): Promise<RepoRow | null>;
  loadPrevious(repositoryId: string, branch: string): Promise<RepositoryIndex | null>;
  /** Extends the lease; false = lease lost. */
  extendLease(job: JobRow): Promise<boolean>;
  isCancelRequested(job: JobRow): Promise<boolean>;
  setProgress(job: JobRow, p: { phase: string; done: number; total: number }): Promise<void>;
  setHealth(repo: RepoRow, health: GithubHealth, detail: string | null): Promise<void>;
  /** Atomically (lease verified): store the snapshot and subsystems, flag affected evidence, advance last_synced_sha only if complete, finish the job. */
  commit(job: JobRow, repo: RepoRow, result: BuildResult, head: { sha: string; treeSha: string }, branch: string): Promise<void>;
  /** Marks the job finished without a snapshot (no-op, cancelled, terminal failure). */
  finish(job: JobRow, repo: RepoRow | null, status: "succeeded" | "failed" | "cancelled", note: string | null): Promise<void>;
  requeue(job: JobRow, runAfter: Date, note: string): Promise<void>;
}

export interface SyncDeps {
  store: SyncStore;
  /** Resolves the read-only client for a connection name; null = no credential configured. */
  reader: (connection: string) => GithubReader | null;
  now: () => Date;
  log: (event: string, data?: Record<string, unknown>) => void;
  knownSecrets?: readonly string[];
  limits?: Partial<BuildLimits>;
  maxAttempts?: number;
}

export function sanitizeError(e: unknown, known: readonly string[] = []): string {
  const raw = e instanceof Error ? e.message : String(e);
  return redactSecrets(raw.replace(/(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|Bearer\s+\S+/g, "[REDACTED]"), known).text.slice(0, 300);
}

/** Exponential back-off with a cap; a provider-supplied Retry-After wins. */
export function backoffMs(attempt: number, retryAfterSec: number | null): number {
  if (retryAfterSec && retryAfterSec > 0) return Math.min(retryAfterSec, 3600) * 1000;
  return Math.min(60_000 * 2 ** Math.max(0, attempt - 1), 3_600_000);
}

/** Owner budgets may only tighten the hard ceilings. */
export function limitsFromBudget(budget: unknown, base: BuildLimits = DEFAULT_LIMITS): BuildLimits {
  const b = budget && typeof budget === "object" ? (budget as Record<string, unknown>) : {};
  const pick = (key: string, ceil: number) => (typeof b[key] === "number" && Number.isFinite(b[key]) && (b[key] as number) > 0 ? Math.min(Math.floor(b[key] as number), ceil) : ceil);
  return { ...base, maxFetches: pick("maxFiles", base.maxFetches), maxTotalBytes: pick("maxBytes", base.maxTotalBytes), maxEntries: pick("maxEntries", base.maxEntries) };
}

const NON_RETRY: GithubHealth[] = ["auth_failed", "access_revoked", "not_found"];

export async function processJob(deps: SyncDeps, job: JobRow): Promise<"succeeded" | "failed" | "cancelled" | "requeued" | "lease_lost"> {
  const { store, log } = deps; const max = deps.maxAttempts ?? MAX_ATTEMPTS;
  let repo: RepoRow | null = null;
  try {
    repo = await store.loadRepo(job.userId, job.repositoryId); // scoped to the job's user
    if (!repo) { await store.finish(job, null, "failed", "repository not found for this user"); return "failed"; }
    // Execution-time authorisation.
    if (repo.userRole !== "owner") { await store.finish(job, repo, "failed", "user is not authorised for repository sync"); return "failed"; }
    if (repo.status !== "linked") { await store.finish(job, repo, "cancelled", `repository is ${repo.status}`); return "cancelled"; }
    const consent = mayAnalyse(repo, LOCAL_ANALYSIS);
    if (!consent.allowed) { await store.finish(job, repo, "cancelled", consent.reason); return "cancelled"; }
    const reader = deps.reader(repo.connection);
    if (!reader) { await store.setHealth(repo, "auth_failed", "no credential configured for this connection"); await store.finish(job, repo, "failed", "no credential configured for this connection"); return "failed"; }
    if (await store.isCancelRequested(job)) { await store.finish(job, repo, "cancelled", "cancel requested"); return "cancelled"; }

    const branch = job.branch ?? repo.selectedBranch ?? repo.defaultBranch ?? "main";
    await store.setProgress(job, { phase: "resolve", done: 0, total: 1 });
    const head = await reader.getBranch(repo.owner, repo.name, branch);
    if (!/^[0-9a-f]{40}$/.test(head.sha) || !/^[0-9a-f]{40}$/.test(head.treeSha)) throw new Error("provider returned an invalid revision");
    const previous = await store.loadPrevious(repo.id, branch);
    if (previous && previous.commitSha === head.sha && previous.branch === branch && previous.status === "complete" && repo.lastSyncedSha === head.sha) {
      await store.setHealth(repo, "ok", null);
      await store.finish(job, repo, "succeeded", "up to date"); log("repo_sync_up_to_date", { repository: repo.id }); return "succeeded";
    }
    await store.setProgress(job, { phase: "tree", done: 0, total: 1 });
    const tree = await reader.getTree(repo.owner, repo.name, head.treeSha);
    let fetched = 0;
    const result = await buildIndex({
      repository: { owner: repo.owner, name: repo.name }, branch, commitSha: head.sha, treeSha: head.treeSha, treeTruncated: tree.truncated, entries: tree.entries,
      previous, limits: { ...limitsFromBudget(repo.budget, { ...DEFAULT_LIMITS, ...deps.limits }) }, excludeGlobs: repo.excludeGlobs, subsystemMap: repo.subsystemMap, knownSecrets: deps.knownSecrets,
      readBlob: async (_path, sha) => { await new Promise((r) => setImmediate(r)); return reader.getBlob(repo!.owner, repo!.name, sha); },
      shouldCancel: async () => { if (++fetched % 10 !== 0) return false; if (!(await store.extendLease(job))) throw new LeaseLostError(); return store.isCancelRequested(job); },
      onProgress: (p) => store.setProgress(job, p),
    });
    // Re-check at commit time: the owner may have excluded/disconnected the repository while we were reading.
    const fresh = await store.loadRepo(job.userId, job.repositoryId);
    if (!fresh || fresh.status !== "linked" || !mayAnalyse(fresh, LOCAL_ANALYSIS).allowed) { await store.finish(job, fresh, "cancelled", "repository was excluded or disconnected during analysis"); return "cancelled"; }
    await store.commit(job, fresh, result, head, branch);
    await store.setHealth(fresh, "ok", null);
    log("repo_sync_done", { repository: repo.id, commit: head.sha, status: result.index.status, mode: result.mode, stats: result.index.stats });
    return result.index.status === "complete" ? "succeeded" : "failed";
  } catch (e) {
    if (e instanceof LeaseLostError) { log("repo_sync_lease_lost", { job: job.id }); return "lease_lost"; }
    if (e instanceof CancelledError) { await store.finish(job, repo, "cancelled", "cancel requested"); return "cancelled"; }
    const msg = sanitizeError(e, deps.knownSecrets);
    if (e instanceof GithubError) {
      if (repo) await store.setHealth(repo, e.health, msg).catch(() => undefined);
      if (!NON_RETRY.includes(e.health) && job.attempts < max) { await store.requeue(job, new Date(deps.now().getTime() + backoffMs(job.attempts, e.retryAfterSec)), msg); return "requeued"; }
    } else if (job.attempts < max && !/invalid revision/.test(msg)) { await store.requeue(job, new Date(deps.now().getTime() + backoffMs(job.attempts, null)), msg); return "requeued"; }
    await store.finish(job, repo, "failed", msg).catch(() => undefined);
    log("repo_sync_failed", { job: job.id, error: msg });
    return "failed";
  }
}
