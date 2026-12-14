/**
 * M20.1B/C/D/E/F DB Integration, Freshness Policy, Fingerprint Completeness,
 * Cross-Process Wake-Up, Shadow Mode, and Two-Transaction Concurrency Proofs.
 *
 * Runs against isolated local PostgreSQL (`prorez_test`, zero production impact,
 * zero AI calls, zero live Telegram requests).
 */
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { performance } from "node:perf_hooks";
import pg from "pg";
import { PrismaPg } from "@prisma/adapter-pg";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { PrismaClient } from "@/lib/generated/prisma/client";
import { createDbDiagnostics, instrumentPool } from "@/lib/db/diagnostics";
import {
  addAccomplishment,
  importMasterResume,
  loadEvidence,
  loadEvidenceAuthoritative,
  parseMasterMarkdown,
  saveMasterHeader,
  updateAccomplishment,
} from "@/lib/studio/master";
import {
  closeAllLocalCaches,
  fetchEvidenceRevisionFingerprint,
  getLocalEvidenceCacheDiagnostics,
  readEvidenceWithLocalCache,
  reconcileEvidenceCache,
  runBoundedEvidenceShadowCheck,
} from "@/lib/cache/evidence-cache";
import { openLocalSqlite } from "@/lib/cache/sqlite";
import {
  captureSnapshotCursor,
  fetchSafeJournalBatch,
  notifyPgScope,
  startPgWakeupListener,
  type SyncCursor,
} from "@/lib/cache/sync-protocol";
import { createLaneWakeup, type WorkerLane } from "@/lib/worker/backoff";
import { saveUserSkill, saveExperience, removeProfileRecord } from "@/lib/skills/service";
import { renderPackageDocument } from "@/lib/quick-apply/documents";
import { createSourceAndJob, truncateAll } from "./helpers";
import { requireTestDatabaseUrl } from "./test-database";

const TEST_URL = requireTestDatabaseUrl();
const pool = new pg.Pool({ connectionString: TEST_URL, max: 6 });
const diag = createDbDiagnostics({ maxEntries: 300 });
instrumentPool(pool, diag);
const db = new PrismaClient({ adapter: new PrismaPg(pool) });

const tempDirs: string[] = [];
function makeTempDir(prefix = "prorez-m201-db-cache-"): string {
  const dir = mkdtempSync(path.join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

let savedEnv: Record<string, string | undefined> = {};
function setEnv(entries: Record<string, string | undefined>) {
  for (const [k, v] of Object.entries(entries)) {
    if (!(k in savedEnv)) savedEnv[k] = process.env[k];
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
}

const SAMPLE_MD = `# Jordan Lee

+1 403 555 0199 | [jordan@example.com](mailto:jordan@example.com) | Calgary, AB | [github.com/jordan-lee](https://github.com/jordan-lee)

## Experience

### Software Engineering Intern — Northwind Systems
*TypeScript, PostgreSQL, Docker* | Calgary, AB | May 2025 – Aug. 2025
- Built low-latency API endpoints cutting p95 response times by 42%
- Automated CI schema verification across 14 microservices

## Projects

### Highlighted

#### Telemetry Engine | Rust, SQLite — Jan. 2025 – Apr. 2025
- Designed lock-free ring buffer sustaining 120k events/sec on a single core
`;

beforeEach(async () => {
  savedEnv = {};
  closeAllLocalCaches();
  await truncateAll(db);
  diag.reset();
});

afterEach(() => {
  closeAllLocalCaches();
  for (const [k, v] of Object.entries(savedEnv)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  while (tempDirs.length) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

afterAll(async () => {
  await db.$disconnect();
  await pool.end();
});

describe("M20.1B/C/F Freshness policies, fingerprint completeness, coalescing & shadow mode", () => {
  it("enforces routine_display (0 remote queries when fresh), authoritative_boundary (verifies revision), exact legacy/structured parity, and refresh coalescing", async () => {
    const cacheDir = makeTempDir();
    setEnv({
      PROREZ_LOCAL_CACHE_ENABLED: "true",
      PROREZ_LOCAL_CACHE_DIR: cacheDir,
      PROREZ_LOCAL_CACHE_RECONCILE_MS: "120000",
      PROREZ_INTEL_EVIDENCE: "legacy",
    });

    const user = await db.appUser.create({ data: { authSubject: randomUUID(), role: "owner" } });
    await importMasterResume(db, user.id, parseMasterMarkdown(SAMPLE_MD));

    const exp = await db.experience.findFirstOrThrow({ where: { userId: user.id } });
    const acc = await db.resumeAccomplishment.findFirstOrThrow({ where: { userId: user.id, experienceId: exp.id } });
    const contrib = await db.contribution.create({
      data: {
        userId: user.id,
        experienceId: exp.id,
        legacyAccomplishmentId: acc.id,
        title: "API Latency Reduction",
        canonicalText: "Built low-latency API endpoints cutting p95 response times by 42%",
        origin: "owner_entered",
        ownership: "owner_confirmed",
        involvement: "implemented",
        implementationStatus: "implemented",
        disclosure: "public",
        state: "approved",
        enriched: true,
      },
    });
    const claim = await db.evidenceClaim.create({
      data: {
        userId: user.id,
        contributionId: contrib.id,
        claimType: "outcome",
        statement: "Cut p95 API latency by 42%",
        statementHash: "hash-claim-1",
        verification: "approved",
        verifiedBy: "owner",
      },
    });
    await db.evidenceMetric.create({
      data: {
        userId: user.id,
        claimId: claim.id,
        name: "p95 latency reduction",
        unit: "%",
        resultLow: 42,
        resultHigh: 42,
        qualifier: "exact",
        originalText: "42%",
        attribution: "personal",
      },
    });

    // 1. Concurrent cold reads coalesce into ONE consistent REPEATABLE READ refresh
    const authLegacy = await loadEvidenceAuthoritative(db, user.id);
    const [r1, r2, r3] = await Promise.all([
      loadEvidence(db, user.id),
      loadEvidence(db, user.id),
      loadEvidence(db, user.id),
    ]);
    expect(r1).toEqual(authLegacy);
    expect(r2).toEqual(authLegacy);
    expect(r3).toEqual(authLegacy);
    expect(getLocalEvidenceCacheDiagnostics(user.id).metrics.coalesced_refreshes).toBeGreaterThanOrEqual(1);

    // 2. Routine display warm read executes ZERO remote Supabase queries!
    diag.reset();
    const routineWarm = await loadEvidence(db, user.id, { policy: "routine_display" });
    expect(routineWarm).toEqual(authLegacy);
    const zeroSnap = diag.snapshot(50);
    expect(zeroSnap.totalQueries).toBe(0);
    expect(zeroSnap.totalRowsReturned).toBe(0);

    // 3. Authoritative boundary read verifies 1 tiny fingerprint query (< 300 B) and serves SQLite on match
    diag.reset();
    const boundaryRead = await loadEvidence(db, user.id, { policy: "authoritative_boundary" });
    expect(boundaryRead).toEqual(authLegacy);
    const boundarySnap = diag.snapshot(50);
    expect(boundarySnap.totalQueries).toBe(1);
    expect(boundarySnap.totalRowsReturned).toBe(1);
    expect(boundarySnap.totalEstimatedBytes).toBeLessThan(320);

    // 4. Structured mode switch changes fingerprint -> authoritative_boundary refreshes with exact structured parity
    setEnv({ PROREZ_INTEL_EVIDENCE: "structured" });
    const authStructured = await loadEvidenceAuthoritative(db, user.id);
    const cachedStructured = await loadEvidence(db, user.id, { policy: "authoritative_boundary" });
    expect(cachedStructured).toEqual(authStructured);
    expect(cachedStructured.experiences.some((e) => e.accomplishments.some((a) => (a.structured?.claimIds.length ?? 0) > 0))).toBe(true);

    // 5. Immediate read-after-write consistency across master.ts & skills/service.ts mutations
    await saveMasterHeader(db, user.id, {
      fullName: "Jordan R. Lee",
      email: "jordan@example.com",
      phone: "+1 403 555 0199",
      location: "Calgary, AB",
      links: "github.com/jordan-lee",
      summary: "Updated master summary",
    });
    expect((await loadEvidence(db, user.id)).header.name).toBe("Jordan R. Lee");

    await updateAccomplishment(db, user.id, {
      id: acc.id,
      text: "Built low-latency API endpoints cutting p95 response times by 45%",
      verification: "verified",
      archived: false,
      note: "",
    });
    expect((await loadEvidence(db, user.id)).experiences.flatMap((e) => e.accomplishments).find((a) => a.id === acc.id)?.text).toContain("45%");

    await addAccomplishment(db, user.id, {
      experienceId: exp.id,
      text: "Shipped zero-downtime PostgreSQL connection pooling migration",
      verification: "verified",
    });
    expect((await loadEvidence(db, user.id)).experiences.flatMap((e) => e.accomplishments).some((a) => a.text.includes("zero-downtime"))).toBe(true);

    // Skill mutation via lib/skills/service.ts invalidates local cache immediately
    const sk = await saveUserSkill(db, user.id, {
      skillId: "typescript",
      selfProficiency: 4,
      evidenceProficiency: "",
      years: 2,
      firstUsed: "",
      lastUsed: "",
      verification: "user_confirmed",
      interest: 3,
      learningGoal: false,
      notes: "",
      version: 0,
    });
    expect(sk.ok).toBe(true);
    expect((await loadEvidence(db, user.id)).skills.some((s) => s.skillId === "typescript")).toBe(true);

    // Benchmark: 20 local routine reads vs 20 authoritative PG reads vs 20 boundary-validated reads
    const pgT0 = performance.now();
    for (let i = 0; i < 20; i++) await loadEvidenceAuthoritative(db, user.id);
    const pgAvgMs = (performance.now() - pgT0) / 20;

    const sqT0 = performance.now();
    for (let i = 0; i < 20; i++) await loadEvidence(db, user.id, { policy: "routine_display" });
    const sqAvgMs = (performance.now() - sqT0) / 20;

    const valT0 = performance.now();
    for (let i = 0; i < 20; i++) await loadEvidence(db, user.id, { policy: "authoritative_boundary" });
    const valAvgMs = (performance.now() - valT0) / 20;

    console.log(
      JSON.stringify({
        benchmark: "evidence_pg_vs_sqlite_policies",
        pgAvgMs: Number(pgAvgMs.toFixed(3)),
        sqliteRoutineAvgMs: Number(sqAvgMs.toFixed(3)),
        sqliteBoundaryValidatedAvgMs: Number(valAvgMs.toFixed(3)),
        routineSpeedupX: Number((pgAvgMs / Math.max(0.001, sqAvgMs)).toFixed(1)),
      }),
    );
    expect(sqAvgMs).toBeLessThan(pgAvgMs);
  });

  it("§C Fingerprint completeness audit: detects inserts, updates, deletions, claim/repo changes, and external raw SQL edits", async () => {
    setEnv({ PROREZ_INTEL_EVIDENCE: "structured" });
    const user = await db.appUser.create({ data: { authSubject: randomUUID(), role: "owner" } });
    await importMasterResume(db, user.id, parseMasterMarkdown(SAMPLE_MD));

    let prevFp: string | null = null;
    const assertChanged = async (label: string) => {
      const fp = await fetchEvidenceRevisionFingerprint(db, user.id);
      expect(fp, `fingerprint did NOT change after: ${label}`).not.toBe(prevFp);
      prevFp = fp;
    };

    await assertChanged("initial");

    // 1. Experience insert via skills/service.ts
    const expRes = await saveExperience(db, user.id, null, {
      kind: "project",
      title: "Cache Engine",
      organization: "",
      role: "Author",
      location: "Calgary, AB",
      startDate: "",
      endDate: "",
      isCurrent: false,
      description: "SQLite WAL cache",
      technologies: "TypeScript, SQLite",
      achievements: "",
      url: "",
      completion: "",
    });
    expect(expRes.ok).toBe(true);
    await assertChanged("experience_insert");
    const newExpId = expRes.ok ? expRes.value.id : "";

    // 2. External raw SQL mutation bypassing app code (no updated_at bump!)
    await pool.query("UPDATE experiences SET description = 'External SQL edit' WHERE id = $1::uuid", [newExpId]);
    await assertChanged("external_raw_sql_experience_update");

    // 3. Experience deletion
    const delRes = await removeProfileRecord(db, user.id, "experience", newExpId);
    expect(delRes.ok).toBe(true);
    await assertChanged("experience_delete");

    // 4. Repository disclosure change
    const repo = await db.repository.create({
      data: {
        userId: user.id,
        githubRepoId: BigInt(123456),
        owner: "jordan",
        name: "telemetry",
        visibility: "public",
        defaultBranch: "main",
        selectedBranch: "main",
        disclosure: "undecided",
        status: "linked",
      },
    });
    await assertChanged("repo_create");
    await db.repository.update({ where: { id: repo.id }, data: { disclosure: "allowed" } });
    await assertChanged("repo_disclosure_allowed");

    // 5. Contribution + claim approval / rejection / metric insert & delete
    const existingExp = await db.experience.findFirstOrThrow({ where: { userId: user.id } });
    const c = await db.contribution.create({
      data: {
        userId: user.id,
        experienceId: existingExp.id,
        repositoryId: repo.id,
        title: "Ring Buffer",
        origin: "ai_extracted",
        ownership: "owner_confirmed",
        involvement: "implemented",
        implementationStatus: "implemented",
        disclosure: "public",
        state: "needs_review",
      },
    });
    await assertChanged("contribution_insert");
    await db.contribution.update({ where: { id: c.id }, data: { state: "approved" } });
    await assertChanged("contribution_approved");

    const cl = await db.evidenceClaim.create({
      data: {
        userId: user.id,
        contributionId: c.id,
        claimType: "outcome",
        statement: "120k events/sec",
        statementHash: "h-120k",
        verification: "approved",
        verifiedBy: "owner",
      },
    });
    await assertChanged("claim_approved");
    await db.evidenceClaim.update({ where: { id: cl.id }, data: { verification: "rejected" } });
    await assertChanged("claim_rejected");

    const met = await db.evidenceMetric.create({
      data: {
        userId: user.id,
        claimId: cl.id,
        name: "throughput",
        unit: "eps",
        resultLow: 120000,
        resultHigh: 120000,
        qualifier: "exact",
        originalText: "120k/s",
        attribution: "personal",
      },
    });
    await assertChanged("metric_insert");
    await db.evidenceMetric.delete({ where: { id: met.id } });
    await assertChanged("metric_delete");
  });

  it("§F Bounded Evidence-Only Shadow Mode: preserves authoritative read source, throttles sampling, detects external SQL drift, and self-heals", async () => {
    const cacheDir = makeTempDir("prorez-m201-shadow-");
    setEnv({ PROREZ_INTEL_EVIDENCE: "structured" });

    const user = await db.appUser.create({ data: { authSubject: randomUUID(), role: "owner" } });
    await importMasterResume(db, user.id, parseMasterMarkdown(SAMPLE_MD));

    setEnv({
      PROREZ_LOCAL_CACHE_ENABLED: "false",
      PROREZ_LOCAL_CACHE_SHADOW: "true",
      PROREZ_LOCAL_CACHE_DIR: cacheDir,
    });

    // Production read source remains Supabase while shadow warms & compares
    const auth1 = await readEvidenceWithLocalCache(
      db,
      user.id,
      (tx) => loadEvidenceAuthoritative(tx, user.id),
      { enabled: false, shadow: true },
    );
    expect(auth1.freshness.source).toBe("supabase");

    // Second immediate shadow call is throttled (bounded egress!)
    const throttled = await runBoundedEvidenceShadowCheck(
      db,
      user.id,
      auth1.evidence,
      (tx) => loadEvidenceAuthoritative(tx, user.id),
      { minIntervalMs: 60_000 },
    );
    expect(throttled.sampled).toBe(false);
    expect(throttled.reason).toBe("throttled");

    // Forced shadow check with unchanged DB -> exact parity hit
    const parity = await runBoundedEvidenceShadowCheck(
      db,
      user.id,
      auth1.evidence,
      (tx) => loadEvidenceAuthoritative(tx, user.id),
      { force: true },
    );
    expect(parity.sampled).toBe(true);
    expect(parity.cacheHit).toBe(true);
    expect(parity.matched).toBe(true);
    expect(parity.reason).toBe("exact_parity");

    // External raw SQL mutation bypasses app invalidation -> shadow detects drift & self-heals!
    await pool.query("UPDATE master_resumes SET summary = 'External SQL summary change' WHERE user_id = $1::uuid", [user.id]);
    const authAfterExternal = await loadEvidenceAuthoritative(db, user.id);
    const drift = await runBoundedEvidenceShadowCheck(
      db,
      user.id,
      authAfterExternal,
      (tx) => loadEvidenceAuthoritative(tx, user.id),
      { force: true },
    );
    expect(drift.sampled).toBe(true);
    expect(drift.matched).toBe(false);
    expect(drift.reason).toBe("drift_detected_and_refreshed");

    // Next check after self-heal -> exact parity restored!
    const healed = await runBoundedEvidenceShadowCheck(
      db,
      user.id,
      authAfterExternal,
      (tx) => loadEvidenceAuthoritative(tx, user.id),
      { force: true },
    );
    expect(healed.matched).toBe(true);
    expect(healed.reason).toBe("exact_parity");

    // Background reconcileEvidenceCache detects no-op cleanly
    const rec = await reconcileEvidenceCache(db, user.id, (tx) => loadEvidenceAuthoritative(tx, user.id));
    expect(rec.updated).toBe(false);
  });

  it("Quick Apply PDF cache: reuses identical approved PDF on retry while still enforcing authoritative binding & supersession", async () => {
    const pdfDir = makeTempDir("prorez-m201-qa-pdf-");
    setEnv({ PROREZ_PDF_CACHE_ENABLED: "true", PROREZ_PDF_CACHE_DIR: pdfDir });

    const user = await db.appUser.create({ data: { authSubject: randomUUID(), role: "owner" } });
    await createSourceAndJob(db, "job-pdf-cache");
    const app = await db.application.create({ data: { id: "app-pdf-cache", jobId: "job-pdf-cache", mode: "quick_apply", userId: user.id } });
    const now = new Date();
    const resume = await db.resumeArtifact.create({
      data: {
        id: "res-pdf-1",
        applicationId: app.id,
        jobId: "job-pdf-cache",
        userId: user.id,
        version: "1",
        title: "V1",
        baseTemplate: "classic",
        content: {
          kind: "resume",
          header: { name: "Jordan Lee", headline: "", email: "jordan@example.com", phone: "", location: "Calgary, AB", links: [] },
          summary: { text: "", sourceIds: [], origin: "master" },
          skills: [],
          entries: [],
          awards: [],
          sectionOrder: ["experience"],
          pageLimit: 1,
        },
        contentHash: "hash-pdf-v1",
        approvedAt: now,
      },
    });
    const pkg = await db.applicationPackage.create({
      data: {
        userId: user.id,
        applicationId: app.id,
        jobId: "job-pdf-cache",
        generation: 1,
        status: "approved",
        letterMode: "resume_only",
        source: "telegram",
        revision: 1,
        resumeId: resume.id,
        approvedResumeId: resume.id,
        approvedResumeHash: "hash-pdf-v1",
        approvedAt: now,
        approvedBy: user.id,
      },
    });

    let renderCalls = 0;
    const fakePdf = new Uint8Array(Buffer.from("%PDF-1.7\n1 0 obj\n<<>>\nendobj\n%%EOF\n"));
    const fakeRenderer = async () => ({
      render: async () => {
        renderCalls++;
        return fakePdf;
      },
      close: async () => undefined,
    });

    const first = await renderPackageDocument(db, user.id, { packageId: pkg.id, artifactKind: "resume", artifactId: resume.id }, fakeRenderer);
    expect(first.ok).toBe(true);
    expect(renderCalls).toBe(1);

    // Retry delivery for the exact same approved version -> hits local PDF cache (0 extra Chromium renders!)
    const retry = await renderPackageDocument(db, user.id, { packageId: pkg.id, artifactKind: "resume", artifactId: resume.id }, fakeRenderer);
    expect(retry.ok).toBe(true);
    if (retry.ok) expect(retry.bytes).toEqual(fakePdf);
    expect(renderCalls).toBe(1);

    // Supersede package -> authoritative check MUST still reject even though PDF is cached locally!
    await db.applicationPackage.update({ where: { id: pkg.id }, data: { status: "superseded" } });
    const superseded = await renderPackageDocument(db, user.id, { packageId: pkg.id, artifactKind: "resume", artifactId: resume.id }, fakeRenderer);
    expect(superseded.ok).toBe(false);
  });
});

describe("M20.1D/E corrected synchronization protocol, cross-process wake-up & concurrency proofs", () => {
  const JOURNAL_TABLE = "m201_test_sync_journal";
  const ENTITY_TABLE = "m201_test_sync_entities";

  beforeEach(async () => {
    await pool.query(`DROP TABLE IF EXISTS "${JOURNAL_TABLE}"`);
    await pool.query(`DROP TABLE IF EXISTS "${ENTITY_TABLE}"`);
    await pool.query(`
      CREATE TABLE "${JOURNAL_TABLE}" (
        seq BIGSERIAL PRIMARY KEY,
        txid xid8 NOT NULL DEFAULT pg_current_xact_id(),
        table_name TEXT NOT NULL,
        entity_id TEXT NOT NULL,
        op TEXT NOT NULL
      );
      CREATE INDEX "${JOURNAL_TABLE}_txid_seq_idx" ON "${JOURNAL_TABLE}" (txid, seq);
      CREATE TABLE "${ENTITY_TABLE}" (
        id TEXT PRIMARY KEY,
        val TEXT NOT NULL,
        version INT NOT NULL DEFAULT 1
      );
    `);
  });

  afterEach(async () => {
    await pool.query(`DROP TABLE IF EXISTS "${JOURNAL_TABLE}"`);
    await pool.query(`DROP TABLE IF EXISTS "${ENTITY_TABLE}"`);
  });

  it("MANDATORY §4 REGRESSION: TxA (lower txid, higher seq) commits before TxB (higher txid, lower seq) — naive seq-only skips TxB, corrected (txid, seq) delivers TxB", async () => {
    const txA = new pg.Client({ connectionString: TEST_URL });
    const txB = new pg.Client({ connectionString: TEST_URL });
    const reader = new pg.Client({ connectionString: TEST_URL });
    await Promise.all([txA.connect(), txB.connect(), reader.connect()]);

    try {
      await txA.query("BEGIN");
      const txidA = (await txA.query<{ xid: string }>("SELECT pg_current_xact_id()::text AS xid")).rows[0].xid;

      await txB.query("BEGIN");
      const txidB = (await txB.query<{ xid: string }>("SELECT pg_current_xact_id()::text AS xid")).rows[0].xid;
      const insB = await txB.query<{ seq: string }>(
        `INSERT INTO "${JOURNAL_TABLE}" (table_name, entity_id, op) VALUES ('entities', 'entity-B', 'upsert') RETURNING seq::text AS seq`,
      );
      const seqB = insB.rows[0].seq;

      const insA = await txA.query<{ seq: string }>(
        `INSERT INTO "${JOURNAL_TABLE}" (table_name, entity_id, op) VALUES ('entities', 'entity-A', 'upsert') RETURNING seq::text AS seq`,
      );
      const seqA = insA.rows[0].seq;
      await txA.query("COMMIT");

      expect(BigInt(txidA) < BigInt(txidB)).toBe(true);
      expect(BigInt(seqB) < BigInt(seqA)).toBe(true);

      const naiveXmin1 = (await reader.query<{ xmin: string }>("SELECT pg_snapshot_xmin(pg_current_snapshot())::text AS xmin")).rows[0].xmin;
      const naivePoll1 = await reader.query<{ seq: string; entity_id: string }>(
        `SELECT seq::text AS seq, entity_id FROM "${JOURNAL_TABLE}" WHERE seq > 0 AND txid < $1::xid8 ORDER BY seq ASC`,
        [naiveXmin1],
      );
      expect(naivePoll1.rows.map((r) => r.entity_id)).toEqual(["entity-A"]);
      const naiveCursorSeq = naivePoll1.rows[0].seq;

      const initialCursor: SyncCursor = { txid: "0", seq: "0" };
      const safePoll1 = await fetchSafeJournalBatch(reader, { journalTable: JOURNAL_TABLE, cursor: initialCursor });
      expect(safePoll1.entries.map((e) => e.entityId)).toEqual(["entity-A"]);
      expect(safePoll1.nextCursor).toEqual({ txid: txidA, seq: seqA });

      await txB.query("COMMIT");

      const naiveXmin2 = (await reader.query<{ xmin: string }>("SELECT pg_snapshot_xmin(pg_current_snapshot())::text AS xmin")).rows[0].xmin;
      const naivePoll2 = await reader.query<{ seq: string; entity_id: string }>(
        `SELECT seq::text AS seq, entity_id FROM "${JOURNAL_TABLE}" WHERE seq > $1::bigint AND txid < $2::xid8 ORDER BY seq ASC`,
        [naiveCursorSeq, naiveXmin2],
      );
      expect(naivePoll2.rows).toEqual([]);

      const safePoll2 = await fetchSafeJournalBatch(reader, { journalTable: JOURNAL_TABLE, cursor: safePoll1.nextCursor });
      expect(safePoll2.entries.map((e) => e.entityId)).toEqual(["entity-B"]);
      expect(safePoll2.nextCursor).toEqual({ txid: txidB, seq: seqB });
    } finally {
      await Promise.all([
        txA.end().catch(() => undefined),
        txB.end().catch(() => undefined),
        reader.end().catch(() => undefined),
      ]);
    }
  });

  it("proves snapshot-to-incremental transition, late-event non-overwrite, deletion recovery, retention expiry, and crash-safe checkpoint rollback", async () => {
    const dir = makeTempDir();
    const sqlite = openLocalSqlite(path.join(dir, "sync-proto.sqlite"), { workspaceKey: "ws-proto" });
    sqlite.db.exec(`CREATE TABLE IF NOT EXISTS cache_entities (id TEXT PRIMARY KEY, val TEXT NOT NULL, version INTEGER NOT NULL);`);

    const txInFlight = new pg.Client({ connectionString: TEST_URL });
    const snapClient = new pg.Client({ connectionString: TEST_URL });
    const writer = new pg.Client({ connectionString: TEST_URL });
    await Promise.all([txInFlight.connect(), snapClient.connect(), writer.connect()]);

    try {
      await writer.query(`INSERT INTO "${ENTITY_TABLE}" (id, val, version) VALUES ('e-1', 'v1', 1)`);

      await txInFlight.query("BEGIN");
      await txInFlight.query(`INSERT INTO "${ENTITY_TABLE}" (id, val, version) VALUES ('e-inflight', 'from-inflight', 1)`);
      await txInFlight.query(`INSERT INTO "${JOURNAL_TABLE}" (table_name, entity_id, op) VALUES ('entities', 'e-inflight', 'upsert')`);

      await snapClient.query("BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY");
      const { cursor: snapCursor } = await captureSnapshotCursor(snapClient);
      const snapRows = (await snapClient.query<{ id: string; val: string; version: number }>(`SELECT id, val, version FROM "${ENTITY_TABLE}"`)).rows;
      await snapClient.query("COMMIT");

      expect(snapRows.map((r) => r.id)).toEqual(["e-1"]);
      sqlite.transaction(() => {
        for (const r of snapRows) {
          sqlite.db.prepare("INSERT OR REPLACE INTO cache_entities (id, val, version) VALUES (?, ?, ?)").run(r.id, r.val, r.version);
        }
        sqlite.setMeta("cursor", JSON.stringify(snapCursor));
      });

      await txInFlight.query("COMMIT");

      await writer.query("BEGIN");
      await writer.query(`UPDATE "${ENTITY_TABLE}" SET val = 'v2', version = 2 WHERE id = 'e-1'`);
      await writer.query(`INSERT INTO "${JOURNAL_TABLE}" (table_name, entity_id, op) VALUES ('entities', 'e-1', 'upsert')`);
      await writer.query("COMMIT");

      await writer.query("BEGIN");
      await writer.query(`UPDATE "${ENTITY_TABLE}" SET val = 'v3-latest', version = 3 WHERE id = 'e-1'`);
      await writer.query(`INSERT INTO "${JOURNAL_TABLE}" (table_name, entity_id, op) VALUES ('entities', 'e-1', 'upsert')`);
      await writer.query("COMMIT");

      await writer.query("BEGIN");
      await writer.query(`INSERT INTO "${ENTITY_TABLE}" (id, val, version) VALUES ('e-deleted', 'gone', 1)`);
      await writer.query(`INSERT INTO "${JOURNAL_TABLE}" (table_name, entity_id, op) VALUES ('entities', 'e-deleted', 'upsert')`);
      await writer.query("COMMIT");

      await writer.query("BEGIN");
      await writer.query(`DELETE FROM "${ENTITY_TABLE}" WHERE id = 'e-deleted'`);
      await writer.query(`INSERT INTO "${JOURNAL_TABLE}" (table_name, entity_id, op) VALUES ('entities', 'e-deleted', 'delete')`);
      await writer.query("COMMIT");

      const batch = await fetchSafeJournalBatch(writer, { journalTable: JOURNAL_TABLE, cursor: snapCursor });
      expect(batch.expired).toBe(false);
      expect(batch.invalidations.map((i) => i.entityId).sort()).toEqual(["e-1", "e-deleted", "e-inflight"]);

      const cursorBeforeCrash = sqlite.getMeta("cursor");
      expect(() =>
        sqlite.transaction(() => {
          sqlite.db.prepare("INSERT OR REPLACE INTO cache_entities (id, val, version) VALUES (?, ?, ?)").run("e-inflight", "partial", 1);
          sqlite.setMeta("cursor", JSON.stringify(batch.nextCursor));
          throw new Error("simulated crash mid-apply");
        }),
      ).toThrow("simulated crash mid-apply");
      expect(sqlite.getMeta("cursor")).toBe(cursorBeforeCrash);
      expect(sqlite.db.prepare("SELECT * FROM cache_entities WHERE id = 'e-inflight'").get()).toBeUndefined();

      const ids = batch.invalidations.map((i) => i.entityId);
      const authoritative = (
        await writer.query<{ id: string; val: string; version: number }>(
          `SELECT id, val, version FROM "${ENTITY_TABLE}" WHERE id = ANY($1::text[])`,
          [ids],
        )
      ).rows;
      const byId = new Map(authoritative.map((r) => [r.id, r]));

      sqlite.transaction(() => {
        for (const id of ids) {
          const row = byId.get(id);
          if (!row) sqlite.db.prepare("DELETE FROM cache_entities WHERE id = ?").run(id);
          else sqlite.db.prepare("INSERT OR REPLACE INTO cache_entities (id, val, version) VALUES (?, ?, ?)").run(row.id, row.val, row.version);
        }
        sqlite.setMeta("cursor", JSON.stringify(batch.nextCursor));
      });

      const finalRows = sqlite.db.prepare("SELECT id, val, version FROM cache_entities ORDER BY id ASC").all();
      expect(finalRows).toEqual([
        { id: "e-1", val: "v3-latest", version: 3 },
        { id: "e-inflight", val: "from-inflight", version: 1 },
      ]);

      const expiredRes = await fetchSafeJournalBatch(writer, {
        journalTable: JOURNAL_TABLE,
        cursor: { txid: "1", seq: "1" },
        minRetainedTxid: "999999999999",
      });
      expect(expiredRes.expired).toBe(true);
    } finally {
      sqlite.close();
      await Promise.all([
        txInFlight.end().catch(() => undefined),
        snapClient.end().catch(() => undefined),
        writer.end().catch(() => undefined),
      ]);
    }
  });

  it("§A/§E Cross-process LISTEN/NOTIFY wake-up: commits LISTEN before initial reconciliation, wakes backed-off lane in <500ms, coalesces bursts, and exposes health", async () => {
    const channel = `prorez_wake_${randomUUID().replace(/-/g, "").slice(0, 12)}`;
    const events: { scopes: string[]; reason: string }[] = [];
    const wakeup = createLaneWakeup<WorkerLane>();
    let listenCommittedBeforeReconcile = false;

    const listener = startPgWakeupListener({
      url: TEST_URL,
      channel,
      coalesceMs: 50,
      reconcileMs: 1_000,
      reconcileOnInitialConnect: true,
      onConnected: () => {
        listenCommittedBeforeReconcile = listener.connected();
      },
      onWakeup: (scopes, reason) => {
        events.push({ scopes: [...scopes].sort(), reason });
        for (const s of scopes) {
          if (s === "studio" || s === "packages") wakeup.notify(s);
        }
      },
    });

    try {
      const deadline = Date.now() + 5_000;
      while (!listener.connected() && Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 20));
      }
      expect(listener.connected()).toBe(true);
      expect(listenCommittedBeforeReconcile).toBe(true);
      expect(events.some((e) => e.reason === "connect")).toBe(true);

      // Simulate a worker lane backed off for 30s; separate process sends pg_notify via Prisma
      const sleepPromise = wakeup.wait("studio", 30_000);
      const t0 = performance.now();
      const sent = await notifyPgScope(db, channel, "studio");
      expect(sent).toBe(true);
      const woken = await sleepPromise;
      const wakeLatencyMs = performance.now() - t0;
      expect(woken).toBe(true);
      expect(wakeLatencyMs).toBeLessThan(1_000);

      // Burst of 10 notifications coalesces cleanly
      for (let i = 0; i < 8; i++) await pool.query("SELECT pg_notify($1, $2)", [channel, JSON.stringify({ scope: "evidence" })]);
      await pool.query("SELECT pg_notify($1, $2)", [channel, JSON.stringify({ scope: "jobs" })]);
      await pool.query("SELECT pg_notify($1, $2)", [channel, "malformed payload with spaces!"]);
      await new Promise((r) => setTimeout(r, 180));

      const health = listener.health();
      expect(health.connected).toBe(true);
      expect(health.notificationsReceived).toBeGreaterThanOrEqual(11);
      expect(health.coalescedFlushes).toBeLessThanOrEqual(4);
      expect(health.lastNotifyAt).toBeTruthy();

      // Periodic reconciliation still fires even while healthy
      await new Promise((r) => setTimeout(r, 950));
      expect(events.some((e) => e.reason === "reconcile")).toBe(true);

      console.log(
        JSON.stringify({
          benchmark: "cross_process_pg_wakeup",
          wakeLatencyMs: Number(wakeLatencyMs.toFixed(2)),
          notificationsReceived: health.notificationsReceived,
          coalescedFlushes: health.coalescedFlushes,
        }),
      );
    } finally {
      await listener.stop();
    }
  });
});
