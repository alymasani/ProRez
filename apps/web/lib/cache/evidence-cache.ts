/**
 * Single-Writer, Revision-Driven Local SQLite Evidence Cache (M20.1 §C / §D / §E / §H).
 *
 * Key invariants:
 *  - ONLY the synchronization worker writes to SQLite (`syncEvidenceDomainToSqlite`).
 *  - `web:cloud` and other consumers open strictly READ-ONLY connections
 *    (`openLocalSqliteReadOnly`) and NEVER write to SQLite.
 *  - Revision authority is `public.sync_revisions(user_id, 'evidence', rev)` read inside
 *    the SAME `REPEATABLE READ` PostgreSQL transaction as `loadEvidenceAuthoritative(tx, userId)`
 *    (replaces the superseded timestamp/count fingerprint mechanism).
 *  - Read-after-write (§E): after an authoritative commit in `web:cloud`, `markEvidenceMutated`
 *    records an in-process post-write fence and notifies the worker via `pg_notify('prorez_sync')`.
 *    Web reads temporarily read authoritatively from Supabase until the worker publishes a
 *    newer revision in SQLite — never copying writes into SQLite from the web process.
 *  - Freshness boundaries (§H):
 *      * `routine_display`: serves read-only SQLite (0 remote queries) when hydrated,
 *        unfenced, matching `mode:eligibility`, and within `PROREZ_LOCAL_CACHE_RECONCILE_MS` (60–300s).
 *      * `authoritative_boundary` (résumé / cover letter generation): verifies authoritative
 *        `sync_revisions.rev` at the operation boundary; refreshes/fetches authoritatively on
 *        mismatch or if `sync_revisions` is unavailable; NEVER silently serves stale offline data!
 *  - All cache flags remain DISABLED by default (`PROREZ_LOCAL_CACHE_ENABLED=false`).
 */
import type { PrismaClient } from "../generated/prisma/client";
import { eligibilityFromEnv } from "../intelligence/eligibility";
import { evidenceModeFromEnv } from "../profile/load";
import type { Award, Evidence, EvidenceAccomplishment, EvidenceExperience, EvidenceSkill } from "../studio/master";
import type { ResumeHeader } from "../studio/content";
import type { StructuredEvidence } from "../profile/types";
import { notifyPgScope, PROREZ_SYNC_CHANNEL } from "../worker/pg-wakeup";
import {
  isLocalCacheEnabled,
  openLocalSqlite,
  openLocalSqliteReadOnly,
  readGenerationPointer,
  workspaceCacheKey,
  workspaceCachePath,
  type LocalSqliteReader,
  type LocalSqliteWriter,
} from "./sqlite";
import { readAuthoritativeDomainRevision } from "./sync-protocol";

export type EvidenceReadPolicy = "routine_display" | "authoritative_boundary" | "bypass";

export interface EvidenceFreshness {
  source: "sqlite_readonly" | "supabase" | "sqlite_offline_fallback";
  policy: EvidenceReadPolicy;
  stale: boolean;
  unverified: boolean;
  syncedAt: string;
  validatedAt: string;
  evidenceRevision: number | null;
}

export interface CachedEvidenceResult {
  evidence: Evidence;
  freshness: EvidenceFreshness;
}

export interface EvidenceCacheMetrics {
  hits: number;
  zeroRemoteHits: number;
  misses: number;
  fencedAuthoritativeReads: number;
  remoteQueries: number;
  offlineFallbacks: number;
  syncRefreshes: number;
  syncNoops: number;
  syncFailures: number;
  staleWriteRejected: number;
  coalescedRefreshes: number;
  lastSyncLagMs: number | null;
}

const inProcessMetrics: EvidenceCacheMetrics = {
  hits: 0,
  zeroRemoteHits: 0,
  misses: 0,
  fencedAuthoritativeReads: 0,
  remoteQueries: 0,
  offlineFallbacks: 0,
  syncRefreshes: 0,
  syncNoops: 0,
  syncFailures: 0,
  staleWriteRejected: 0,
  coalescedRefreshes: 0,
  lastSyncLagMs: null,
};

export function getEvidenceCacheMetrics(): EvidenceCacheMetrics {
  return { ...inProcessMetrics };
}

export function resetEvidenceCacheMetrics(): void {
  inProcessMetrics.hits = 0;
  inProcessMetrics.zeroRemoteHits = 0;
  inProcessMetrics.misses = 0;
  inProcessMetrics.fencedAuthoritativeReads = 0;
  inProcessMetrics.remoteQueries = 0;
  inProcessMetrics.offlineFallbacks = 0;
  inProcessMetrics.syncRefreshes = 0;
  inProcessMetrics.syncNoops = 0;
  inProcessMetrics.syncFailures = 0;
  inProcessMetrics.staleWriteRejected = 0;
  inProcessMetrics.coalescedRefreshes = 0;
  inProcessMetrics.lastSyncLagMs = null;
}

export function evidenceModeKey(env: Readonly<Record<string, string | undefined>> = process.env): string {
  return `${evidenceModeFromEnv(env)}:${eligibilityFromEnv(env)}`;
}

/** Default routine display freshness window: 120s (clamped to 60–300s). */
export function reconcileIntervalMsFromEnv(env: Readonly<Record<string, string | undefined>> = process.env): number {
  const raw = Number(env.PROREZ_LOCAL_CACHE_RECONCILE_MS);
  if (!Number.isFinite(raw) || raw <= 0) return 120_000;
  return Math.max(60_000, Math.min(300_000, Math.floor(raw)));
}

/**
 * Fetches BOTH authoritative `sync_revisions.rev` (`domain = 'evidence'`) AND full `Evidence`
 * inside ONE `REPEATABLE READ` PostgreSQL transaction so revision and snapshot come from the
 * exact same MVCC snapshot (§D / §H).
 */
export async function fetchConsistentEvidenceWithRevision(
  db: PrismaClient,
  userId: string,
  fetchAuthoritativeTx: (tx: PrismaClient) => Promise<Evidence>,
): Promise<{ evidence: Evidence; revision: number | null }> {
  return db.$transaction(
    async (tx) => {
      const txClient = tx as unknown as PrismaClient;
      const revision = await readAuthoritativeDomainRevision(tx, userId, "evidence");
      const raw = await fetchAuthoritativeTx(txClient);
      const evidence: Evidence = revision === null ? raw : { ...raw, evidenceRevision: revision };
      return { evidence, revision };
    },
    { isolationLevel: "RepeatableRead", timeout: 30_000 },
  );
}

/**
 * Single-writer publish into SQLite (worker ONLY!).
 * Refuses to overwrite a strictly newer committed domain revision (`existing.rev > domainRev`)
 * unless `modeKey` changed (e.g., `legacy` <-> `structured` switch).
 */
export function writeEvidenceToSqlite(
  handle: LocalSqliteWriter,
  evidence: Evidence,
  domainRev: number,
  modeKey: string,
  syncedAt = new Date().toISOString(),
): { written: boolean; reason?: "stale_revision" } {
  return handle.transaction(() => {
    const existing = handle.getDomainRevision(evidence.userId, "evidence");
    if (existing && existing.modeKey === modeKey && existing.rev > domainRev) {
      inProcessMetrics.staleWriteRejected += 1;
      return { written: false, reason: "stale_revision" as const };
    }

    handle.db.prepare("DELETE FROM cache_accomplishments WHERE user_id = ?").run(evidence.userId);
    handle.db.prepare("DELETE FROM cache_experiences WHERE user_id = ?").run(evidence.userId);
    handle.db.prepare("DELETE FROM cache_evidence_claims WHERE user_id = ?").run(evidence.userId);
    handle.db.prepare("DELETE FROM cache_contributions WHERE user_id = ?").run(evidence.userId);

    handle.db
      .prepare(
        `INSERT INTO cache_master_resumes
          (user_id, master_version, evidence_hash, domain_rev, header_json, summary, awards_json, letter_preferences_json, skills_json, synced_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(user_id) DO UPDATE SET
          master_version = excluded.master_version,
          evidence_hash = excluded.evidence_hash,
          domain_rev = excluded.domain_rev,
          header_json = excluded.header_json,
          summary = excluded.summary,
          awards_json = excluded.awards_json,
          letter_preferences_json = excluded.letter_preferences_json,
          skills_json = excluded.skills_json,
          synced_at = excluded.synced_at`,
      )
      .run(
        evidence.userId,
        evidence.masterVersion,
        evidence.hash,
        domainRev,
        JSON.stringify(evidence.header),
        evidence.summary,
        JSON.stringify(evidence.awards),
        JSON.stringify(evidence.letterPreferences),
        JSON.stringify(evidence.skills),
        syncedAt,
      );

    const insExp = handle.db.prepare(
      `INSERT INTO cache_experiences
        (id, user_id, position_order, kind, title, organization, role, location, start_date, end_date, is_current, description, technologies_json, source, attribution)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    const insAcc = handle.db.prepare(
      `INSERT INTO cache_accomplishments
        (id, user_id, experience_id, position_order, text, verification, note, archived, position, structured_json)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    const insContrib = handle.db.prepare(
      `INSERT OR REPLACE INTO cache_contributions (id, user_id, experience_id, legacy_accomplishment_id, state, disclosure, payload_json)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    );
    const insClaim = handle.db.prepare(
      `INSERT OR REPLACE INTO cache_evidence_claims (id, user_id, contribution_id, verification, payload_json)
       VALUES (?, ?, ?, ?, ?)`,
    );

    evidence.experiences.forEach((exp, expIdx) => {
      insExp.run(
        exp.id,
        evidence.userId,
        expIdx,
        exp.kind,
        exp.title,
        exp.organization,
        exp.role,
        exp.location,
        exp.startDate ? exp.startDate.toISOString() : null,
        exp.endDate ? exp.endDate.toISOString() : null,
        exp.isCurrent ? 1 : 0,
        exp.description,
        JSON.stringify(exp.technologies),
        exp.source,
        exp.attribution ?? null,
      );
      exp.accomplishments.forEach((acc, accIdx) => {
        insAcc.run(
          acc.id,
          evidence.userId,
          exp.id,
          accIdx,
          acc.text,
          acc.verification,
          acc.note,
          acc.archived ? 1 : 0,
          acc.position,
          acc.structured ? JSON.stringify(acc.structured) : null,
        );
        if (acc.structured) {
          const contribId = acc.structured.contributionId;
          insContrib.run(contribId, evidence.userId, exp.id, acc.id, "approved", "public", JSON.stringify(acc.structured));
          acc.structured.claimIds.forEach((claimId) => {
            insClaim.run(claimId, evidence.userId, contribId, "approved", JSON.stringify({ claimId, ownership: acc.structured!.ownership }));
          });
        }
      });
    });

    handle.setDomainRevision(evidence.userId, "evidence", domainRev, modeKey, syncedAt, syncedAt);
    return { written: true };
  });
}

/** Reads a cached Evidence snapshot from a read-only (or writer) SQLite handle. Never writes. */
export function readEvidenceFromSqlite(
  handle: LocalSqliteReader,
  userId: string,
): { evidence: Evidence; rev: number; modeKey: string; syncedAt: string; validatedAt: string } | null {
  const dom = handle.getDomainRevision(userId, "evidence");
  if (!dom) return null;
  const master = handle.db.prepare("SELECT * FROM cache_master_resumes WHERE user_id = ?").get(userId);
  if (!master) return null;

  const expRows = handle.db
    .prepare("SELECT * FROM cache_experiences WHERE user_id = ? ORDER BY position_order ASC")
    .all(userId);
  const accRows = handle.db
    .prepare("SELECT * FROM cache_accomplishments WHERE user_id = ? ORDER BY experience_id ASC, position_order ASC")
    .all(userId);

  const accByExp = new Map<string, EvidenceAccomplishment[]>();
  for (const r of accRows) {
    const expId = String(r.experience_id);
    const list = accByExp.get(expId) ?? [];
    const item: EvidenceAccomplishment = {
      id: String(r.id),
      text: String(r.text),
      verification: String(r.verification) as EvidenceAccomplishment["verification"],
      note: String(r.note),
      archived: Number(r.archived) === 1,
      position: Number(r.position),
      ...(r.structured_json ? { structured: JSON.parse(String(r.structured_json)) as StructuredEvidence } : {}),
    };
    list.push(item);
    accByExp.set(expId, list);
  }

  const experiences: EvidenceExperience[] = expRows.map((e) => ({
    id: String(e.id),
    kind: String(e.kind),
    title: String(e.title),
    organization: e.organization === null ? null : String(e.organization),
    role: e.role === null ? null : String(e.role),
    location: e.location === null ? null : String(e.location),
    startDate: e.start_date ? new Date(String(e.start_date)) : null,
    endDate: e.end_date ? new Date(String(e.end_date)) : null,
    isCurrent: Number(e.is_current) === 1,
    description: String(e.description),
    technologies: JSON.parse(String(e.technologies_json)) as string[],
    source: String(e.source),
    accomplishments: accByExp.get(String(e.id)) ?? [],
    ...(e.attribution ? { attribution: String(e.attribution) as "team" | "units" } : {}),
  }));

  const evidence: Evidence = {
    userId,
    header: JSON.parse(String(master.header_json)) as ResumeHeader,
    summary: String(master.summary),
    awards: JSON.parse(String(master.awards_json)) as Award[],
    letterPreferences: JSON.parse(String(master.letter_preferences_json)) as Evidence["letterPreferences"],
    masterVersion: Number(master.master_version),
    experiences,
    skills: JSON.parse(String(master.skills_json)) as EvidenceSkill[],
    hash: String(master.evidence_hash),
    evidenceRevision: dom.rev,
  };

  return {
    evidence,
    rev: dom.rev,
    modeKey: dom.modeKey,
    syncedAt: dom.syncedAt,
    validatedAt: dom.validatedAt,
  };
}

// ---------------------------------------------------------------------------
// Handle management: separate READ-ONLY consumer handles vs single-writer handle
// ---------------------------------------------------------------------------

const readerHandles = new Map<string, LocalSqliteReader>();
const writerHandles = new Map<string, LocalSqliteWriter>();
const inflightSyncs = new Map<string, Promise<{ refreshed: boolean; rev: number | null; syncedAt: string | null }>>();
/**
 * Per-user post-write read-through fence in consumer processes (`web:cloud`):
 * After an authoritative Supabase write commits, web NEVER writes to SQLite; instead
 * it reads authoritatively from Supabase until the worker publishes a strictly newer
 * revision (`localRev > minRevExclusive`) or the short fence TTL expires.
 */
const postWriteFences = new Map<string, { minRevExclusive: number | null; createdAtMs: number; expiresAtMs: number }>();

function resolvePathAndWorkspace(
  userId: string,
  opts: { filePath?: string; databaseUrl?: string; env?: Readonly<Record<string, string | undefined>> } = {},
) {
  const env = opts.env ?? process.env;
  const dbUrl = opts.databaseUrl ?? env.DATABASE_URL ?? "postgresql://localhost/prorez";
  const basePath = opts.filePath ?? workspaceCachePath(dbUrl, userId, env);
  const workspaceKey = opts.filePath && !opts.databaseUrl ? undefined : workspaceCacheKey(dbUrl, userId);
  return { basePath, workspaceKey, env };
}

function getReadOnlyHandle(
  userId: string,
  opts: { filePath?: string; databaseUrl?: string; env?: Readonly<Record<string, string | undefined>> } = {},
): LocalSqliteReader | null {
  const { basePath, workspaceKey } = resolvePathAndWorkspace(userId, opts);
  const currentGen = readGenerationPointer(basePath);
  const existing = readerHandles.get(basePath);
  if (existing) {
    if (existing.generation === currentGen) return existing;
    try {
      existing.close();
    } catch {
      /* ignore */
    }
    readerHandles.delete(basePath);
  }
  const h = openLocalSqliteReadOnly(basePath, { workspaceKey });
  if (h) readerHandles.set(basePath, h);
  return h;
}

/** Reserved for the single synchronization worker process. */
export function getWriterHandle(
  userId: string,
  opts: { filePath?: string; databaseUrl?: string; env?: Readonly<Record<string, string | undefined>> } = {},
): LocalSqliteWriter {
  const { basePath, workspaceKey } = resolvePathAndWorkspace(userId, opts);
  const currentGen = readGenerationPointer(basePath);
  const existing = writerHandles.get(basePath);
  if (existing) {
    if (existing.generation === currentGen) return existing;
    try {
      existing.close();
    } catch {
      /* ignore */
    }
    writerHandles.delete(basePath);
  }
  const h = openLocalSqlite(basePath, { workspaceKey });
  writerHandles.set(basePath, h);
  return h;
}

export function closeAllLocalCaches(): void {
  for (const h of readerHandles.values()) {
    try {
      h.close();
    } catch {
      /* ignore */
    }
  }
  for (const h of writerHandles.values()) {
    try {
      h.close();
    } catch {
      /* ignore */
    }
  }
  readerHandles.clear();
  writerHandles.clear();
  inflightSyncs.clear();
  postWriteFences.clear();
}

/**
 * Post-commit hook wired across all evidence mutation paths (§E):
 * 1. NEVER writes to SQLite from the web application!
 * 2. Records a short in-process read-after-write fence so immediate follow-up reads in
 *    this process read authoritatively from Supabase until the worker publishes a newer rev.
 * 3. Emits a lightweight non-sensitive `pg_notify('prorez_sync', '{"scope":"evidence"}')`
 *    to wake the single-writer synchronization worker immediately.
 */
export function markEvidenceMutated(
  db: Pick<PrismaClient, "$executeRaw">,
  userId: string,
  opts: { filePath?: string; databaseUrl?: string; env?: Readonly<Record<string, string | undefined>>; fenceTtlMs?: number } = {},
): void {
  const env = opts.env ?? process.env;
  let lastSeenRev: number | null = null;
  if (opts.filePath || isLocalCacheEnabled(env)) {
    const reader = getReadOnlyHandle(userId, opts);
    lastSeenRev = reader?.getDomainRevision(userId, "evidence")?.rev ?? null;
  }
  const nowMs = Date.now();
  postWriteFences.set(userId, {
    minRevExclusive: lastSeenRev,
    createdAtMs: nowMs,
    expiresAtMs: nowMs + Math.max(1_000, opts.fenceTtlMs ?? 15_000),
  });
  if (isLocalCacheEnabled(env)) {
    void notifyPgScope(db, PROREZ_SYNC_CHANNEL, "evidence", env);
  }
}

/**
 * Single-writer synchronization step (worker ONLY!):
 * Reads authoritative `sync_revisions.rev` (1 tiny query); skips if local SQLite already
 * matches `(rev, modeKey)`. Otherwise fetches `(evidence, rev)` inside ONE `REPEATABLE READ`
 * transaction and publishes atomically into SQLite.
 */
export async function syncEvidenceDomainToSqlite(
  db: PrismaClient,
  userId: string,
  fetchAuthoritativeTx: (tx: PrismaClient) => Promise<Evidence>,
  opts: {
    filePath?: string;
    databaseUrl?: string;
    env?: Readonly<Record<string, string | undefined>>;
    forceRefresh?: boolean;
  } = {},
): Promise<{ refreshed: boolean; rev: number | null; syncedAt: string | null }> {
  const { basePath, env } = resolvePathAndWorkspace(userId, opts);
  const modeKey = evidenceModeKey(env);
  const flightKey = `${basePath}|${userId}|${modeKey}`;
  const existing = inflightSyncs.get(flightKey);
  if (existing) {
    inProcessMetrics.coalescedRefreshes += 1;
    return existing;
  }

  const p = (async () => {
    const writer = getWriterHandle(userId, opts);
    const local = writer.getDomainRevision(userId, "evidence");

    const authRev = await readAuthoritativeDomainRevision(db, userId, "evidence");
    inProcessMetrics.remoteQueries += 1;
    if (authRev === null) {
      // `sync_revisions` migration not yet applied; do not publish unversioned snapshots.
      return { refreshed: false, rev: null, syncedAt: local?.syncedAt ?? null };
    }

    if (!opts.forceRefresh && local && local.rev === authRev && local.modeKey === modeKey) {
      const nowIso = new Date().toISOString();
      writer.touchDomainValidated(userId, "evidence", nowIso);
      inProcessMetrics.syncNoops += 1;
      inProcessMetrics.lastSyncLagMs = 0;
      return { refreshed: false, rev: authRev, syncedAt: local.syncedAt };
    }

    const snap = await fetchConsistentEvidenceWithRevision(db, userId, fetchAuthoritativeTx);
    inProcessMetrics.remoteQueries += 1;
    if (snap.revision === null) return { refreshed: false, rev: null, syncedAt: local?.syncedAt ?? null };
    const syncedAt = new Date().toISOString();
    writeEvidenceToSqlite(writer, snap.evidence, snap.revision, modeKey, syncedAt);
    writer.checkpointWal("PASSIVE");
    inProcessMetrics.syncRefreshes += 1;
    inProcessMetrics.lastSyncLagMs = 0;
    return { refreshed: true, rev: snap.revision, syncedAt };
  })().finally(() => {
    inflightSyncs.delete(flightKey);
  });

  inflightSyncs.set(flightKey, p);
  return p;
}

/**
 * Centralized READ-ONLY consumer router for Evidence (§B / §E / §H):
 *  - NEVER writes to SQLite!
 *  - Default (`PROREZ_LOCAL_CACHE_ENABLED=false`): reads directly from Supabase.
 *  - `routine_display` (when enabled): returns read-only SQLite (0 remote queries) if
 *    hydrated, matching `modeKey`, unfenced, and within `reconcileIntervalMs` (60–300s).
 *  - `authoritative_boundary` (résumé/cover-letter generation): verifies authoritative
 *    `sync_revisions.rev` against SQLite; serves SQLite ONLY on exact match, otherwise
 *    fetches authoritatively from Supabase (NEVER silently uses stale offline evidence!).
 */
export async function readEvidenceWithLocalCache(
  db: PrismaClient,
  userId: string,
  fetchAuthoritativeTx: (tx: PrismaClient) => Promise<Evidence>,
  opts: {
    policy?: EvidenceReadPolicy;
    enabled?: boolean;
    filePath?: string;
    databaseUrl?: string;
    env?: Readonly<Record<string, string | undefined>>;
    allowOfflineFallback?: boolean;
    reconcileIntervalMs?: number;
  } = {},
): Promise<CachedEvidenceResult> {
  const env = opts.env ?? process.env;
  const policy: EvidenceReadPolicy = opts.policy ?? "routine_display";
  const enabled = opts.enabled ?? isLocalCacheEnabled(env);
  const modeKey = evidenceModeKey(env);

  if (policy === "bypass" || !enabled) {
    const evidence = await fetchAuthoritativeTx(db);
    inProcessMetrics.remoteQueries += 1;
    const nowIso = new Date().toISOString();
    return {
      evidence,
      freshness: {
        source: "supabase",
        policy,
        stale: false,
        unverified: false,
        syncedAt: nowIso,
        validatedAt: nowIso,
        evidenceRevision: evidence.evidenceRevision ?? null,
      },
    };
  }

  const reader = getReadOnlyHandle(userId, opts);
  const cached = reader ? readEvidenceFromSqlite(reader, userId) : null;
  const modeMatches = Boolean(cached && cached.modeKey === modeKey);

  // Check post-write read-after-write fence (cleared automatically once worker publishes newer rev)
  const fence = postWriteFences.get(userId);
  let fenced = false;
  if (fence) {
    const syncedAfterFence = Boolean(cached && modeMatches && Date.parse(cached.syncedAt) >= fence.createdAtMs);
    if (Date.now() > fence.expiresAtMs) {
      postWriteFences.delete(userId);
    } else if (cached && modeMatches && fence.minRevExclusive !== null && cached.rev > fence.minRevExclusive) {
      postWriteFences.delete(userId);
    } else if (fence.minRevExclusive === null && syncedAfterFence) {
      postWriteFences.delete(userId);
    } else {
      fenced = true;
    }
  }

  if (fenced) {
    inProcessMetrics.fencedAuthoritativeReads += 1;
    const snap = await fetchConsistentEvidenceWithRevision(db, userId, fetchAuthoritativeTx);
    inProcessMetrics.remoteQueries += 1;
    const nowIso = new Date().toISOString();
    return {
      evidence: snap.evidence,
      freshness: {
        source: "supabase",
        policy,
        stale: false,
        unverified: false,
        syncedAt: nowIso,
        validatedAt: nowIso,
        evidenceRevision: snap.revision,
      },
    };
  }

  const reconcileMs = opts.reconcileIntervalMs ?? reconcileIntervalMsFromEnv(env);

  // Policy 1: routine_display -> pure READ-ONLY SQLite (0 remote queries!) when fresh.
  if (policy === "routine_display" && cached && modeMatches) {
    const ageMs = Date.now() - Date.parse(cached.validatedAt);
    if (Number.isFinite(ageMs) && ageMs >= 0 && ageMs <= reconcileMs) {
      inProcessMetrics.hits += 1;
      inProcessMetrics.zeroRemoteHits += 1;
      inProcessMetrics.lastSyncLagMs = ageMs;
      return {
        evidence: cached.evidence,
        freshness: {
          source: "sqlite_readonly",
          policy,
          stale: false,
          unverified: false,
          syncedAt: cached.syncedAt,
          validatedAt: cached.validatedAt,
          evidenceRevision: cached.rev,
        },
      };
    }
  }

  // Authoritative boundary OR expired routine window: check authoritative `sync_revisions.rev`.
  let authRev: number | null;
  try {
    authRev = await readAuthoritativeDomainRevision(db, userId, "evidence");
    inProcessMetrics.remoteQueries += 1;
  } catch (err) {
    inProcessMetrics.syncFailures += 1;
    // §H: NEVER silently use stale offline evidence at generation/approval boundaries!
    const allowOffline = policy === "routine_display" && opts.allowOfflineFallback !== false;
    if (allowOffline && cached && modeMatches) {
      inProcessMetrics.offlineFallbacks += 1;
      return {
        evidence: cached.evidence,
        freshness: {
          source: "sqlite_offline_fallback",
          policy,
          stale: true,
          unverified: true,
          syncedAt: cached.syncedAt,
          validatedAt: cached.validatedAt,
          evidenceRevision: cached.rev,
        },
      };
    }
    throw err;
  }

  if (authRev !== null && cached && modeMatches && cached.rev === authRev) {
    inProcessMetrics.hits += 1;
    inProcessMetrics.lastSyncLagMs = Math.max(0, Date.now() - Date.parse(cached.syncedAt));
    return {
      evidence: cached.evidence,
      freshness: {
        source: "sqlite_readonly",
        policy,
        stale: false,
        unverified: false,
        syncedAt: cached.syncedAt,
        validatedAt: new Date().toISOString(),
        evidenceRevision: authRev,
      },
    };
  }

  // Cache miss, revision mismatch, or pre-migration DB -> read authoritatively from Supabase (never write SQLite from consumer!)
  inProcessMetrics.misses += 1;
  const snap = await fetchConsistentEvidenceWithRevision(db, userId, fetchAuthoritativeTx);
  inProcessMetrics.remoteQueries += 1;
  const nowIso = new Date().toISOString();
  return {
    evidence: snap.evidence,
    freshness: {
      source: "supabase",
      policy,
      stale: false,
      unverified: false,
      syncedAt: nowIso,
      validatedAt: nowIso,
      evidenceRevision: snap.revision,
    },
  };
}
