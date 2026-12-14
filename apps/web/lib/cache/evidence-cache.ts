/**
 * Local-first SQLite read cache for the Evidence domain (M20.1B/C/E/F):
 * Master Résumé, Experiences, Accomplishments, Contributions, Evidence Claims,
 * Evidence Metrics, Skills, and Repositories — guaranteeing 100% read parity with
 * `loadEvidence()`.
 *
 * Freshness policies (§B):
 *  - `routine_display` (default when cache enabled): serves local SQLite with ZERO remote
 *    queries when initialized, un-invalidated, and within `PROREZ_LOCAL_CACHE_RECONCILE_MS`
 *    (default 120s, configurable 60–300s). Reconciles via 1 lightweight revision fingerprint
 *    once expired or invalidated.
 *  - `authoritative_boundary`: verifies the authoritative revision fingerprint against
 *    Supabase at the operation boundary (résumé/cover-letter generation, Quick Apply approval).
 *  - `bypass`: reads directly from Supabase without touching SQLite.
 *
 * Correctness guarantees (§C/§D/§F):
 *  - Snapshot + revision fingerprint + `pg_snapshot_xmax` are captured inside ONE
 *    `REPEATABLE READ` transaction so cached data and fingerprint represent the exact same state.
 *  - `fetchEvidenceRevisionFingerprint` uses `count(*)` + `max(updated_at)` + order-independent
 *    `bit_xor(hashtextextended(...))` across ALL evidence tables to catch inserts, updates,
 *    deletions, and external SQL modifications.
 *  - Concurrent refreshes are coalesced in-process (`inflightRefreshes`) and guarded across
 *    processes via monotonic `snapshot_xmax` inside SQLite `BEGIN IMMEDIATE` so an older
 *    refresh can NEVER overwrite a newer committed snapshot.
 *  - Bounded evidence-only shadow mode (`PROREZ_LOCAL_CACHE_SHADOW=true`, default OFF) compares
 *    SQLite vs authoritative PostgreSQL at bounded intervals without changing production reads.
 */
import { isDeepStrictEqual } from "node:util";
import type { Prisma, PrismaClient } from "../generated/prisma/client";
import { eligibilityFromEnv } from "../intelligence/eligibility";
import { evidenceModeFromEnv } from "../profile/load";
import type { Award, Evidence, EvidenceAccomplishment, EvidenceExperience, EvidenceSkill } from "../studio/master";
import type { ResumeHeader } from "../studio/content";
import type { StructuredEvidence } from "../profile/types";
import { notifyPgScope, PROREZ_SYNC_CHANNEL } from "../worker/pg-wakeup";
import {
  isLocalCacheEnabled,
  isLocalCacheShadowEnabled,
  openLocalSqlite,
  readGenerationPointer,
  workspaceCacheKey,
  workspaceCachePath,
  type LocalSqliteHandle,
} from "./sqlite";

export type EvidenceReadPolicy = "routine_display" | "authoritative_boundary" | "bypass";

export interface EvidenceFreshness {
  source: "sqlite" | "supabase" | "sqlite_offline_fallback";
  policy: EvidenceReadPolicy;
  stale: boolean;
  unverified: boolean;
  syncedAt: string;
  validatedAt: string;
  revisionFingerprint: string;
  snapshotXmax: string;
}

export interface CachedEvidenceResult {
  evidence: Evidence;
  freshness: EvidenceFreshness;
}

export interface ShadowCompareResult {
  sampled: boolean;
  matched: boolean;
  cacheHit: boolean;
  reason: string;
  sqliteHash: string | null;
  authoritativeHash: string;
  sqliteReadMs: number;
  authoritativeReadMs: number;
  syncLagMs: number | null;
}

type SqlExecutor = Pick<PrismaClient, "$queryRaw"> | Pick<Prisma.TransactionClient, "$queryRaw">;

/** Default routine reconciliation window: 120s (clamped to 60–300s unless explicit test override). */
export function reconcileIntervalMsFromEnv(env: Readonly<Record<string, string | undefined>> = process.env): number {
  const raw = Number(env.PROREZ_LOCAL_CACHE_RECONCILE_MS);
  if (!Number.isFinite(raw) || raw <= 0) return 120_000;
  return Math.max(60_000, Math.min(300_000, Math.floor(raw)));
}

/**
 * Computes a compact (~220-byte) authoritative revision fingerprint across EVERY table
 * that influences `loadEvidence()` in ONE SQL round-trip.
 *
 * Uses `count(*)` + `max(updated_at)` + `bit_xor(hashtextextended(...))` over IDs and
 * mutable fields so inserts, updates, deletions (even same-count swap), and external SQL
 * client mutations are ALL detected deterministically.
 */
export async function fetchEvidenceRevisionFingerprint(
  db: SqlExecutor,
  userId: string,
  env: Readonly<Record<string, string | undefined>> = process.env,
): Promise<string> {
  const mode = evidenceModeFromEnv(env);
  const eligibility = eligibilityFromEnv(env);
  const rows = mode === "structured"
    ? await db.$queryRaw<{ fp: string }[]>`
        SELECT concat_ws('|',
          COALESCE((
            SELECT version::text || ':' || extract(epoch from updated_at)::text || ':' ||
              md5(coalesce(full_name,'') || '|' || coalesce(headline,'') || '|' || coalesce(email,'') || '|' || coalesce(phone,'') || '|' || coalesce(location,'') || '|' || coalesce(summary,'') || '|' || coalesce(links::text,'') || '|' || coalesce(awards::text,'') || '|' || coalesce(letter_preferences::text,''))
            FROM master_resumes WHERE user_id = ${userId}::uuid
          ), '0'),
          COALESCE((SELECT skills_version::text FROM app_users WHERE id = ${userId}::uuid), '0'),
          COALESCE((
            SELECT count(*)::text || ':' || COALESCE(extract(epoch from max(us.updated_at))::text, '0') || ':' ||
              COALESCE(bit_xor(hashtextextended(us.id::text || ':' || us.skill_id || ':' || us.verification || ':' || us.version::text || ':' || s.name || ':' || s.category, 0))::text, '0')
            FROM user_skills us JOIN skills s ON s.id = us.skill_id WHERE us.user_id = ${userId}::uuid
          ), '0:0:0'),
          COALESCE((
            SELECT count(*)::text || ':' ||
              COALESCE(bit_xor(hashtextextended(id::text || ':' || skill_id || ':' || coalesce(experience_id::text,''), 0))::text, '0')
            FROM skill_evidence WHERE user_id = ${userId}::uuid
          ), '0:0'),
          COALESCE((
            SELECT count(*)::text || ':' || COALESCE(extract(epoch from max(updated_at))::text, '0') || ':' ||
              COALESCE(bit_xor(hashtextextended(id::text || ':' || kind || ':' || title || ':' || coalesce(organization,'') || ':' || coalesce(role,'') || ':' || coalesce(location,'') || ':' || coalesce(start_date::text,'') || ':' || coalesce(end_date::text,'') || ':' || is_current::text || ':' || description || ':' || array_to_string(technologies,',') || ':' || source, 0))::text, '0')
            FROM experiences WHERE user_id = ${userId}::uuid
          ), '0:0:0'),
          COALESCE((
            SELECT count(*)::text || ':' || COALESCE(extract(epoch from max(updated_at))::text, '0') || ':' ||
              COALESCE(bit_xor(hashtextextended(id::text || ':' || experience_id::text || ':' || text || ':' || verification || ':' || note || ':' || archived::text || ':' || position::text, 0))::text, '0')
            FROM resume_accomplishments WHERE user_id = ${userId}::uuid
          ), '0:0:0'),
          COALESCE((
            SELECT count(*)::text || ':' || COALESCE(extract(epoch from max(updated_at))::text, '0') || ':' ||
              COALESCE(bit_xor(hashtextextended(id::text || ':' || coalesce(experience_id::text,'') || ':' || coalesce(legacy_accomplishment_id::text,'') || ':' || title || ':' || coalesce(canonical_text,'') || ':' || origin || ':' || ownership || ':' || coalesce(ownership_basis,'') || ':' || involvement || ':' || implementation_status || ':' || disclosure || ':' || state || ':' || enriched::text || ':' || source_status || ':' || coalesce(detail::text,'') || ':' || version::text, 0))::text, '0')
            FROM contributions WHERE user_id = ${userId}::uuid
          ), '0:0:0'),
          COALESCE((
            SELECT count(*)::text || ':' || COALESCE(extract(epoch from max(updated_at))::text, '0') || ':' ||
              COALESCE(bit_xor(hashtextextended(id::text || ':' || contribution_id::text || ':' || claim_type || ':' || statement || ':' || verification || ':' || coalesce(verified_by,'') || ':' || array_to_string(limitations,';'), 0))::text, '0')
            FROM evidence_claims WHERE user_id = ${userId}::uuid
          ), '0:0:0'),
          COALESCE((
            SELECT count(*)::text || ':' ||
              COALESCE(bit_xor(hashtextextended(id::text || ':' || claim_id::text || ':' || name || ':' || unit || ':' || coalesce(result_low::text,'') || ':' || coalesce(result_high::text,'') || ':' || qualifier || ':' || original_text || ':' || attribution, 0))::text, '0')
            FROM evidence_metrics WHERE user_id = ${userId}::uuid
          ), '0:0'),
          COALESCE((
            SELECT count(*)::text || ':' ||
              COALESCE(bit_xor(hashtextextended(cs.claim_id::text || ':' || cs.source_id::text || ':' || cs.role || ':' || es.kind || ':' || coalesce(es.repository_id::text,'') || ':' || coalesce(es.commit_sha,'') || ':' || coalesce(es.path,''), 0))::text, '0')
            FROM claim_sources cs JOIN evidence_sources es ON es.id = cs.source_id WHERE cs.user_id = ${userId}::uuid
          ), '0:0'),
          COALESCE((
            SELECT count(*)::text || ':' ||
              COALESCE(bit_xor(hashtextextended(cs.contribution_id::text || ':' || cs.skill_id || ':' || cs.role || ':' || s.name, 0))::text, '0')
            FROM contribution_skills cs JOIN skills s ON s.id = cs.skill_id WHERE cs.user_id = ${userId}::uuid
          ), '0:0'),
          COALESCE((
            SELECT count(*)::text || ':' ||
              COALESCE(bit_xor(hashtextextended(contribution_id::text || ':' || competency_id || ':' || level, 0))::text, '0')
            FROM contribution_competencies WHERE user_id = ${userId}::uuid
          ), '0:0'),
          COALESCE((
            SELECT count(*)::text || ':' || COALESCE(extract(epoch from max(updated_at))::text, '0') || ':' ||
              COALESCE(bit_xor(hashtextextended(id::text || ':' || disclosure || ':' || status, 0))::text, '0')
            FROM repositories WHERE user_id = ${userId}::uuid
          ), '0:0:0')
        ) AS fp
      `
    : await db.$queryRaw<{ fp: string }[]>`
        SELECT concat_ws('|',
          COALESCE((
            SELECT version::text || ':' || extract(epoch from updated_at)::text || ':' ||
              md5(coalesce(full_name,'') || '|' || coalesce(headline,'') || '|' || coalesce(email,'') || '|' || coalesce(phone,'') || '|' || coalesce(location,'') || '|' || coalesce(summary,'') || '|' || coalesce(links::text,'') || '|' || coalesce(awards::text,'') || '|' || coalesce(letter_preferences::text,''))
            FROM master_resumes WHERE user_id = ${userId}::uuid
          ), '0'),
          COALESCE((SELECT skills_version::text FROM app_users WHERE id = ${userId}::uuid), '0'),
          COALESCE((
            SELECT count(*)::text || ':' || COALESCE(extract(epoch from max(us.updated_at))::text, '0') || ':' ||
              COALESCE(bit_xor(hashtextextended(us.id::text || ':' || us.skill_id || ':' || us.verification || ':' || us.version::text || ':' || s.name || ':' || s.category, 0))::text, '0')
            FROM user_skills us JOIN skills s ON s.id = us.skill_id WHERE us.user_id = ${userId}::uuid
          ), '0:0:0'),
          COALESCE((
            SELECT count(*)::text || ':' || COALESCE(extract(epoch from max(updated_at))::text, '0') || ':' ||
              COALESCE(bit_xor(hashtextextended(id::text || ':' || kind || ':' || title || ':' || coalesce(organization,'') || ':' || coalesce(role,'') || ':' || coalesce(location,'') || ':' || coalesce(start_date::text,'') || ':' || coalesce(end_date::text,'') || ':' || is_current::text || ':' || description || ':' || array_to_string(technologies,',') || ':' || source, 0))::text, '0')
            FROM experiences WHERE user_id = ${userId}::uuid
          ), '0:0:0'),
          COALESCE((
            SELECT count(*)::text || ':' || COALESCE(extract(epoch from max(updated_at))::text, '0') || ':' ||
              COALESCE(bit_xor(hashtextextended(id::text || ':' || experience_id::text || ':' || text || ':' || verification || ':' || note || ':' || archived::text || ':' || position::text, 0))::text, '0')
            FROM resume_accomplishments WHERE user_id = ${userId}::uuid
          ), '0:0:0')
        ) AS fp
      `;
  return `${mode}:${eligibility}|${rows[0]?.fp ?? "empty"}`;
}

/**
 * Fetches `snapshotXmax`, `revisionFingerprint`, and full `Evidence` inside ONE
 * `REPEATABLE READ` PostgreSQL transaction so the cached evidence and its fingerprint
 * are guaranteed to represent the exact same consistent authoritative state (§C).
 */
export async function fetchConsistentEvidenceSnapshot(
  db: PrismaClient,
  userId: string,
  fetchAuthoritativeTx: (tx: PrismaClient) => Promise<Evidence>,
  env: Readonly<Record<string, string | undefined>> = process.env,
): Promise<{ evidence: Evidence; revisionFingerprint: string; snapshotXmax: string }> {
  return db.$transaction(
    async (tx) => {
      const txClient = tx as unknown as PrismaClient;
      const xmaxRows = await tx.$queryRaw<{ xmax: string }[]>`SELECT pg_snapshot_xmax(pg_current_snapshot())::text AS xmax`;
      const revisionFingerprint = await fetchEvidenceRevisionFingerprint(tx, userId, env);
      const evidence = await fetchAuthoritativeTx(txClient);
      return {
        evidence,
        revisionFingerprint,
        snapshotXmax: xmaxRows[0]?.xmax ?? "0",
      };
    },
    { isolationLevel: "RepeatableRead", timeout: 30_000 },
  );
}

/**
 * Persists an Evidence snapshot atomically into SQLite.
 * Enforces monotonic `snapshotXmax` so an older concurrent refresh from another process
 * or fiber can NEVER overwrite a newer committed snapshot (§C).
 */
export function writeEvidenceToSqlite(
  handle: LocalSqliteHandle,
  evidence: Evidence,
  revisionFingerprint: string,
  syncedAt = new Date().toISOString(),
  snapshotXmax = "0",
): { written: boolean; reason?: "stale_snapshot" } {
  return handle.transaction(() => {
    const existingXmax = handle.getMeta(`evidence_xmax:${evidence.userId}`);
    const invalidated = handle.getMeta(`evidence_invalidated:${evidence.userId}`) === "1";
    if (!invalidated && existingXmax && BigInt(snapshotXmax) > BigInt(0) && BigInt(existingXmax) > BigInt(snapshotXmax)) {
      handle.incrementMetric("stale_write_rejected", 1);
      return { written: false, reason: "stale_snapshot" as const };
    }

    handle.db.prepare("DELETE FROM cache_accomplishments WHERE user_id = ?").run(evidence.userId);
    handle.db.prepare("DELETE FROM cache_experiences WHERE user_id = ?").run(evidence.userId);
    handle.db.prepare("DELETE FROM cache_evidence_claims WHERE user_id = ?").run(evidence.userId);
    handle.db.prepare("DELETE FROM cache_contributions WHERE user_id = ?").run(evidence.userId);

    handle.db
      .prepare(
        `INSERT INTO cache_master_resumes
          (user_id, master_version, evidence_hash, domain_revision, header_json, summary, awards_json, letter_preferences_json, skills_json, synced_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(user_id) DO UPDATE SET
          master_version = excluded.master_version,
          evidence_hash = excluded.evidence_hash,
          domain_revision = excluded.domain_revision,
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
        0,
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
          insContrib.run(
            contribId,
            evidence.userId,
            exp.id,
            acc.id,
            "approved",
            "public",
            JSON.stringify(acc.structured),
          );
          acc.structured.claimIds.forEach((claimId) => {
            insClaim.run(claimId, evidence.userId, contribId, "approved", JSON.stringify({ claimId, ownership: acc.structured!.ownership }));
          });
        }
      });
    });

    handle.setMeta(`evidence_fp:${evidence.userId}`, revisionFingerprint);
    handle.setMeta(`evidence_synced_at:${evidence.userId}`, syncedAt);
    handle.setMeta(`evidence_validated_at:${evidence.userId}`, syncedAt);
    handle.setMeta(`evidence_xmax:${evidence.userId}`, snapshotXmax);
    handle.setMeta(`evidence_invalidated:${evidence.userId}`, "0");
    return { written: true };
  });
}

export function readEvidenceFromSqlite(
  handle: LocalSqliteHandle,
  userId: string,
  opts: { allowInvalidated?: boolean } = {},
): { evidence: Evidence; revisionFingerprint: string; syncedAt: string; validatedAt: string; snapshotXmax: string; invalidated: boolean } | null {
  const invalidated = handle.getMeta(`evidence_invalidated:${userId}`) === "1";
  if (invalidated && !opts.allowInvalidated) return null;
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
  };

  return {
    evidence,
    revisionFingerprint: handle.getMeta(`evidence_fp:${userId}`) ?? "",
    syncedAt: String(master.synced_at),
    validatedAt: handle.getMeta(`evidence_validated_at:${userId}`) ?? String(master.synced_at),
    snapshotXmax: handle.getMeta(`evidence_xmax:${userId}`) ?? "0",
    invalidated,
  };
}

export function invalidateEvidenceInSqlite(handle: LocalSqliteHandle, userId: string): void {
  handle.transaction(() => {
    handle.setMeta(`evidence_invalidated:${userId}`, "1");
    handle.incrementMetric("invalidations", 1);
  });
}

const handles = new Map<string, LocalSqliteHandle>();
const inflightRefreshes = new Map<string, Promise<{ evidence: Evidence; revisionFingerprint: string; snapshotXmax: string; syncedAt: string }>>();
const lastShadowRunMs = new Map<string, number>();

function handleFor(
  userId: string,
  opts: { filePath?: string; databaseUrl?: string; env?: Readonly<Record<string, string | undefined>> } = {},
): LocalSqliteHandle {
  const env = opts.env ?? process.env;
  const dbUrl = opts.databaseUrl ?? env.DATABASE_URL ?? "postgresql://localhost/prorez";
  const basePath = opts.filePath ?? workspaceCachePath(dbUrl, userId, env);
  const currentGen = readGenerationPointer(basePath);
  const existing = handles.get(basePath);
  if (existing) {
    if (existing.generation === currentGen) return existing;
    try {
      existing.close();
    } catch {
      /* ignore */
    }
    handles.delete(basePath);
  }
  const workspaceKey = opts.filePath && !opts.databaseUrl ? undefined : workspaceCacheKey(dbUrl, userId);
  const h = openLocalSqlite(basePath, { workspaceKey });
  handles.set(basePath, h);
  return h;
}

export function closeAllLocalCaches(): void {
  for (const h of handles.values()) {
    try {
      h.close();
    } catch {
      /* ignore */
    }
  }
  handles.clear();
  inflightRefreshes.clear();
  lastShadowRunMs.clear();
}

/** Immediate post-commit invalidation hook (no-op when neither cache nor shadow mode is enabled). */
export function invalidateLocalEvidenceCache(
  userId: string,
  opts: { filePath?: string; env?: Readonly<Record<string, string | undefined>> } = {},
): void {
  const env = opts.env ?? process.env;
  if (!opts.filePath && !isLocalCacheEnabled(env) && !isLocalCacheShadowEnabled(env)) return;
  try {
    invalidateEvidenceInSqlite(handleFor(userId, opts), userId);
  } catch {
    /* local cache invalidation never fails an authoritative Supabase write */
  }
}

/**
 * Post-commit hook wired across EVERY evidence mutation path (§C/§E):
 * 1. Immediately invalidates local SQLite cache in this process.
 * 2. Emits a lightweight non-sensitive `pg_notify('prorez_sync', '{"scope":"evidence"}')`
 *    so the separate process (`web:cloud` <-> `worker:cloud`) invalidates too.
 */
export function markEvidenceMutated(
  db: Pick<PrismaClient, "$executeRaw">,
  userId: string,
  opts: { filePath?: string; env?: Readonly<Record<string, string | undefined>> } = {},
): void {
  invalidateLocalEvidenceCache(userId, opts);
  const env = opts.env ?? process.env;
  if (isLocalCacheEnabled(env) || isLocalCacheShadowEnabled(env)) {
    void notifyPgScope(db, PROREZ_SYNC_CHANNEL, "evidence", env);
  }
}

/** Exposes bounded diagnostic metrics for observability without leaking PII. */
export function getLocalEvidenceCacheDiagnostics(
  userId: string,
  opts: { filePath?: string; databaseUrl?: string; env?: Readonly<Record<string, string | undefined>> } = {},
): {
  enabled: boolean;
  shadowEnabled: boolean;
  sqliteVersion: string | null;
  generation: number | null;
  syncedAt: string | null;
  validatedAt: string | null;
  invalidated: boolean;
  metrics: Record<string, number>;
} {
  const env = opts.env ?? process.env;
  const enabled = isLocalCacheEnabled(env);
  const shadowEnabled = isLocalCacheShadowEnabled(env);
  if (!opts.filePath && !enabled && !shadowEnabled) {
    return { enabled, shadowEnabled, sqliteVersion: null, generation: null, syncedAt: null, validatedAt: null, invalidated: false, metrics: {} };
  }
  const h = handleFor(userId, opts);
  return {
    enabled,
    shadowEnabled,
    sqliteVersion: h.sqliteVersion,
    generation: h.generation,
    syncedAt: h.getMeta(`evidence_synced_at:${userId}`),
    validatedAt: h.getMeta(`evidence_validated_at:${userId}`),
    invalidated: h.getMeta(`evidence_invalidated:${userId}`) === "1",
    metrics: h.getMetrics(),
  };
}

/**
 * Coalesced single-flight consistent refresh across concurrent callers in one process,
 * guarded cross-process by monotonic `snapshotXmax` inside SQLite `BEGIN IMMEDIATE`.
 */
async function refreshEvidenceCoalesced(
  db: PrismaClient,
  handle: LocalSqliteHandle,
  userId: string,
  fetchAuthoritativeTx: (tx: PrismaClient) => Promise<Evidence>,
  env: Readonly<Record<string, string | undefined>>,
): Promise<{ evidence: Evidence; revisionFingerprint: string; snapshotXmax: string; syncedAt: string }> {
  const key = `${handle.basePath}|${userId}|${evidenceModeFromEnv(env)}|${eligibilityFromEnv(env)}`;
  const existing = inflightRefreshes.get(key);
  if (existing) {
    handle.incrementMetric("coalesced_refreshes", 1);
    return existing;
  }
  const promise = (async () => {
    const snap = await fetchConsistentEvidenceSnapshot(db, userId, fetchAuthoritativeTx, env);
    const syncedAt = new Date().toISOString();
    handle.incrementMetric("remote_queries", 1);
    writeEvidenceToSqlite(handle, snap.evidence, snap.revisionFingerprint, syncedAt, snap.snapshotXmax);
    return { ...snap, syncedAt };
  })().finally(() => {
    inflightRefreshes.delete(key);
  });
  inflightRefreshes.set(key, promise);
  return promise;
}

/**
 * Reconciles the local Evidence cache in the background (triggered by `LISTEN/NOTIFY` or
 * periodic reconciliation timer). Returns `updated: true` when a new snapshot was written.
 */
export async function reconcileEvidenceCache(
  db: PrismaClient,
  userId: string,
  fetchAuthoritativeTx: (tx: PrismaClient) => Promise<Evidence>,
  opts: {
    filePath?: string;
    databaseUrl?: string;
    env?: Readonly<Record<string, string | undefined>>;
    forceRefresh?: boolean;
  } = {},
): Promise<{ updated: boolean; revisionFingerprint: string; syncedAt: string }> {
  const env = opts.env ?? process.env;
  const handle = handleFor(userId, opts);
  const cached = readEvidenceFromSqlite(handle, userId);

  if (!opts.forceRefresh && cached) {
    const remoteFp = await fetchEvidenceRevisionFingerprint(db, userId, env);
    handle.incrementMetric("remote_queries", 1);
    if (cached.revisionFingerprint === remoteFp) {
      const nowIso = new Date().toISOString();
      handle.transaction(() => {
        handle.setMeta(`evidence_validated_at:${userId}`, nowIso);
        handle.incrementMetric("reconcile_noop", 1);
      });
      return { updated: false, revisionFingerprint: remoteFp, syncedAt: cached.syncedAt };
    }
  }

  const fresh = await refreshEvidenceCoalesced(db, handle, userId, fetchAuthoritativeTx, env);
  handle.incrementMetric("reconcile_refreshes", 1);
  return { updated: true, revisionFingerprint: fresh.revisionFingerprint, syncedAt: fresh.syncedAt };
}

/**
 * Bounded evidence-only shadow comparator (§F):
 * Compares SQLite vs authoritative PostgreSQL WITHOUT changing the returned authoritative data.
 * Sampled by `minIntervalMs` (default 60s) so shadow mode never creates an egress loop.
 */
export async function runBoundedEvidenceShadowCheck(
  db: PrismaClient,
  userId: string,
  authoritative: Evidence,
  fetchAuthoritativeTx: (tx: PrismaClient) => Promise<Evidence>,
  opts: {
    filePath?: string;
    databaseUrl?: string;
    env?: Readonly<Record<string, string | undefined>>;
    minIntervalMs?: number;
    authoritativeReadMs?: number;
    force?: boolean;
  } = {},
): Promise<ShadowCompareResult> {
  const env = opts.env ?? process.env;
  const minIntervalMs = opts.minIntervalMs ?? Math.max(5_000, Number(env.PROREZ_LOCAL_CACHE_SHADOW_MIN_INTERVAL_MS) || 60_000);
  const sampleKey = `${opts.filePath ?? "default"}|${userId}`;
  const now = Date.now();
  const prev = lastShadowRunMs.get(sampleKey) ?? 0;
  if (!opts.force && now - prev < minIntervalMs) {
    return {
      sampled: false,
      matched: true,
      cacheHit: false,
      reason: "throttled",
      sqliteHash: null,
      authoritativeHash: authoritative.hash,
      sqliteReadMs: 0,
      authoritativeReadMs: opts.authoritativeReadMs ?? 0,
      syncLagMs: null,
    };
  }
  lastShadowRunMs.set(sampleKey, now);

  const handle = handleFor(userId, opts);
  const t0 = performance.now();
  const cached = readEvidenceFromSqlite(handle, userId);
  const sqliteReadMs = Number((performance.now() - t0).toFixed(3));
  handle.incrementMetric("shadow_checks", 1);

  if (!cached) {
    handle.incrementMetric("shadow_misses", 1);
    // Warm local shadow cache using a consistent snapshot so subsequent checks test live parity
    const fresh = await refreshEvidenceCoalesced(db, handle, userId, fetchAuthoritativeTx, env);
    const matched = isDeepStrictEqual(fresh.evidence, authoritative);
    handle.incrementMetric(matched ? "shadow_matches" : "shadow_mismatches", 1);
    return {
      sampled: true,
      matched,
      cacheHit: false,
      reason: matched ? "cold_seeded_and_matched" : "cold_seeded_mismatch",
      sqliteHash: fresh.evidence.hash,
      authoritativeHash: authoritative.hash,
      sqliteReadMs,
      authoritativeReadMs: opts.authoritativeReadMs ?? 0,
      syncLagMs: 0,
    };
  }

  handle.incrementMetric("shadow_hits", 1);
  const syncLagMs = Math.max(0, Date.now() - Date.parse(cached.validatedAt));
  const matched = isDeepStrictEqual(cached.evidence, authoritative);
  if (matched) {
    handle.incrementMetric("shadow_matches", 1);
    return {
      sampled: true,
      matched: true,
      cacheHit: true,
      reason: "exact_parity",
      sqliteHash: cached.evidence.hash,
      authoritativeHash: authoritative.hash,
      sqliteReadMs,
      authoritativeReadMs: opts.authoritativeReadMs ?? 0,
      syncLagMs,
    };
  }

  // Detected drift (e.g. external DB mutation between reconciliation windows): record mismatch & self-heal cache
  handle.incrementMetric("shadow_mismatches", 1);
  await refreshEvidenceCoalesced(db, handle, userId, fetchAuthoritativeTx, env);
  return {
    sampled: true,
    matched: false,
    cacheHit: true,
    reason: "drift_detected_and_refreshed",
    sqliteHash: cached.evidence.hash,
    authoritativeHash: authoritative.hash,
    sqliteReadMs,
    authoritativeReadMs: opts.authoritativeReadMs ?? 0,
    syncLagMs,
  };
}

/**
 * Centralized read-path router for Evidence (M20.1B/C/E/F).
 *
 * - Default (`PROREZ_LOCAL_CACHE_ENABLED=false`): returns authoritative PostgreSQL data.
 *   When `PROREZ_LOCAL_CACHE_SHADOW=true`, also runs bounded sampled parity comparison
 *   against SQLite without changing the returned production data.
 * - Enabled (`PROREZ_LOCAL_CACHE_ENABLED=true`):
 *   * `routine_display`: ZERO remote Supabase queries when SQLite is initialized, not
 *     invalidated, and within `reconcileIntervalMs` (default 120s).
 *   * `authoritative_boundary`: verifies the authoritative revision fingerprint at the
 *     operation boundary before serving SQLite or refreshing atomically.
 *   * Offline fallback: if Supabase is unreachable, returns cached data explicitly marked
 *     `{ source: "sqlite_offline_fallback", stale: true, unverified: true }`.
 */
export async function readEvidenceWithLocalCache(
  db: PrismaClient,
  userId: string,
  fetchAuthoritativeTx: (tx: PrismaClient) => Promise<Evidence>,
  opts: {
    policy?: EvidenceReadPolicy;
    enabled?: boolean;
    shadow?: boolean;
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
  const shadow = opts.shadow ?? isLocalCacheShadowEnabled(env);

  if (policy === "bypass" || !enabled) {
    const t0 = performance.now();
    const evidence = await fetchAuthoritativeTx(db);
    const authMs = Number((performance.now() - t0).toFixed(3));
    if (shadow && policy !== "bypass") {
      await runBoundedEvidenceShadowCheck(db, userId, evidence, fetchAuthoritativeTx, {
        filePath: opts.filePath,
        databaseUrl: opts.databaseUrl,
        env,
        authoritativeReadMs: authMs,
      }).catch(() => undefined);
    }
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
        revisionFingerprint: "",
        snapshotXmax: "0",
      },
    };
  }

  let handle: LocalSqliteHandle;
  try {
    handle = handleFor(userId, opts);
  } catch {
    const evidence = await fetchAuthoritativeTx(db);
    const nowIso = new Date().toISOString();
    return {
      evidence,
      freshness: { source: "supabase", policy, stale: false, unverified: false, syncedAt: nowIso, validatedAt: nowIso, revisionFingerprint: "", snapshotXmax: "0" },
    };
  }

  const cached = readEvidenceFromSqlite(handle, userId);
  const reconcileMs = opts.reconcileIntervalMs ?? reconcileIntervalMsFromEnv(env);

  // Policy 1: routine_display -> pure local SQLite read (0 remote queries!) when fresh & un-invalidated.
  if (policy === "routine_display" && cached) {
    const ageMs = Date.now() - Date.parse(cached.validatedAt);
    if (Number.isFinite(ageMs) && ageMs >= 0 && ageMs <= reconcileMs) {
      handle.incrementMetric("hits", 1);
      handle.incrementMetric("zero_remote_hits", 1);
      return {
        evidence: cached.evidence,
        freshness: {
          source: "sqlite",
          policy,
          stale: false,
          unverified: false,
          syncedAt: cached.syncedAt,
          validatedAt: cached.validatedAt,
          revisionFingerprint: cached.revisionFingerprint,
          snapshotXmax: cached.snapshotXmax,
        },
      };
    }
  }

  // Policy 2 / Expired routine window / Authoritative boundary: validate revision fingerprint against Supabase.
  let remoteFp: string;
  try {
    remoteFp = await fetchEvidenceRevisionFingerprint(db, userId, env);
    handle.incrementMetric("remote_queries", 1);
  } catch (err) {
    handle.incrementMetric("sync_failures", 1);
    const offlineFallback = cached ?? readEvidenceFromSqlite(handle, userId, { allowInvalidated: true });
    if (opts.allowOfflineFallback !== false && offlineFallback) {
      handle.incrementMetric("offline_hits", 1);
      return {
        evidence: offlineFallback.evidence,
        freshness: {
          source: "sqlite_offline_fallback",
          policy,
          stale: true,
          unverified: true,
          syncedAt: offlineFallback.syncedAt,
          validatedAt: offlineFallback.validatedAt,
          revisionFingerprint: offlineFallback.revisionFingerprint,
          snapshotXmax: offlineFallback.snapshotXmax,
        },
      };
    }
    throw err;
  }

  if (cached && cached.revisionFingerprint === remoteFp) {
    const nowIso = new Date().toISOString();
    handle.transaction(() => {
      handle.setMeta(`evidence_validated_at:${userId}`, nowIso);
      handle.incrementMetric("hits", 1);
    });
    return {
      evidence: cached.evidence,
      freshness: {
        source: "sqlite",
        policy,
        stale: false,
        unverified: false,
        syncedAt: cached.syncedAt,
        validatedAt: nowIso,
        revisionFingerprint: remoteFp,
        snapshotXmax: cached.snapshotXmax,
      },
    };
  }

  handle.incrementMetric("misses", 1);
  const fresh = await refreshEvidenceCoalesced(db, handle, userId, fetchAuthoritativeTx, env);
  return {
    evidence: fresh.evidence,
    freshness: {
      source: "supabase",
      policy,
      stale: false,
      unverified: false,
      syncedAt: fresh.syncedAt,
      validatedAt: fresh.syncedAt,
      revisionFingerprint: fresh.revisionFingerprint,
      snapshotXmax: fresh.snapshotXmax,
    },
  };
}
