/**
 * M20.1 Simplified Revision-Counter Synchronization, 15-Table Trigger Coverage,
 * Single-Writer SQLite, Rollback, Cascading Delete, Reconnection, Freshness,
 * Event-Driven 60s Queue Wake-Up, and PDF Cache DB Integration Proofs.
 *
 * Runs against isolated local PostgreSQL (`prorez_test`, zero production impact,
 * zero AI calls, zero live Telegram requests). Installs and cleanly tears down
 * the exact SQL from `docs/m20-1/SYNC_REVISIONS_MIGRATION_PROPOSAL.sql`.
 */
import { randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { performance } from "node:perf_hooks";
import pg from "pg";
import { PrismaPg } from "@prisma/adapter-pg";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { PrismaClient } from "@/lib/generated/prisma/client";
import { createDbDiagnostics, instrumentPool } from "@/lib/db/diagnostics";
import {
  addAccomplishment,
  baseResume,
  importMasterResume,
  loadEvidence,
  loadEvidenceAuthoritative,
  parseMasterMarkdown,
  saveMasterHeader,
  updateAccomplishment,
} from "@/lib/studio/master";
import { approveVersion } from "@/lib/studio/service";
import {
  closeAllLocalCaches,
  getEvidenceCacheMetrics,
  resetEvidenceCacheMetrics,
  syncEvidenceDomainToSqlite,
} from "@/lib/cache/evidence-cache";
import {
  notifyPgScope,
  readAuthoritativeDomainRevision,
  readAuthoritativeRevisions,
  startDomainRevisionSyncListener,
  startPgWakeupListener,
} from "@/lib/cache/sync-protocol";
import { createLaneWakeup, type WorkerLane } from "@/lib/worker/backoff";
import { saveExperience, saveUserSkill, saveSkillEvidence, removeProfileRecord } from "@/lib/skills/service";
import { renderPackageDocument } from "@/lib/quick-apply/documents";
import { createSourceAndJob, truncateAll } from "./helpers";
import { requireTestDatabaseUrl } from "./test-database";

const TEST_URL = requireTestDatabaseUrl();
const pool = new pg.Pool({ connectionString: TEST_URL, max: 6 });
const diag = createDbDiagnostics({ maxEntries: 300 });
instrumentPool(pool, diag);
const db = new PrismaClient({ adapter: new PrismaPg(pool) });

const PROPOSAL_SQL = readFileSync(
  path.resolve(process.cwd(), "docs/m20-1/SYNC_REVISIONS_MIGRATION_PROPOSAL.sql"),
  "utf8",
);

const TEARDOWN_SQL = `
DROP TRIGGER IF EXISTS sync_rev_ev_master_resumes_ins ON public.master_resumes;
DROP TRIGGER IF EXISTS sync_rev_ev_master_resumes_upd ON public.master_resumes;
DROP TRIGGER IF EXISTS sync_rev_ev_master_resumes_del ON public.master_resumes;
DROP TRIGGER IF EXISTS sync_rev_ev_app_users_upd ON public.app_users;
DROP TRIGGER IF EXISTS sync_rev_ev_user_skills_ins ON public.user_skills;
DROP TRIGGER IF EXISTS sync_rev_ev_user_skills_upd ON public.user_skills;
DROP TRIGGER IF EXISTS sync_rev_ev_user_skills_del ON public.user_skills;
DROP TRIGGER IF EXISTS sync_rev_ev_skills_ins ON public.skills;
DROP TRIGGER IF EXISTS sync_rev_ev_skills_upd ON public.skills;
DROP TRIGGER IF EXISTS sync_rev_ev_skills_del ON public.skills;
DROP TRIGGER IF EXISTS sync_rev_ev_skill_evidence_ins ON public.skill_evidence;
DROP TRIGGER IF EXISTS sync_rev_ev_skill_evidence_upd ON public.skill_evidence;
DROP TRIGGER IF EXISTS sync_rev_ev_skill_evidence_del ON public.skill_evidence;
DROP TRIGGER IF EXISTS sync_rev_ev_experiences_ins ON public.experiences;
DROP TRIGGER IF EXISTS sync_rev_ev_experiences_upd ON public.experiences;
DROP TRIGGER IF EXISTS sync_rev_ev_experiences_del ON public.experiences;
DROP TRIGGER IF EXISTS sync_rev_ev_accomplishments_ins ON public.resume_accomplishments;
DROP TRIGGER IF EXISTS sync_rev_ev_accomplishments_upd ON public.resume_accomplishments;
DROP TRIGGER IF EXISTS sync_rev_ev_accomplishments_del ON public.resume_accomplishments;
DROP TRIGGER IF EXISTS sync_rev_ev_contributions_ins ON public.contributions;
DROP TRIGGER IF EXISTS sync_rev_ev_contributions_upd ON public.contributions;
DROP TRIGGER IF EXISTS sync_rev_ev_contributions_del ON public.contributions;
DROP TRIGGER IF EXISTS sync_rev_ev_claims_ins ON public.evidence_claims;
DROP TRIGGER IF EXISTS sync_rev_ev_claims_upd ON public.evidence_claims;
DROP TRIGGER IF EXISTS sync_rev_ev_claims_del ON public.evidence_claims;
DROP TRIGGER IF EXISTS sync_rev_ev_metrics_ins ON public.evidence_metrics;
DROP TRIGGER IF EXISTS sync_rev_ev_metrics_upd ON public.evidence_metrics;
DROP TRIGGER IF EXISTS sync_rev_ev_metrics_del ON public.evidence_metrics;
DROP TRIGGER IF EXISTS sync_rev_ev_claim_sources_ins ON public.claim_sources;
DROP TRIGGER IF EXISTS sync_rev_ev_claim_sources_upd ON public.claim_sources;
DROP TRIGGER IF EXISTS sync_rev_ev_claim_sources_del ON public.claim_sources;
DROP TRIGGER IF EXISTS sync_rev_ev_evidence_sources_ins ON public.evidence_sources;
DROP TRIGGER IF EXISTS sync_rev_ev_evidence_sources_upd ON public.evidence_sources;
DROP TRIGGER IF EXISTS sync_rev_ev_evidence_sources_del ON public.evidence_sources;
DROP TRIGGER IF EXISTS sync_rev_ev_contrib_skills_ins ON public.contribution_skills;
DROP TRIGGER IF EXISTS sync_rev_ev_contrib_skills_upd ON public.contribution_skills;
DROP TRIGGER IF EXISTS sync_rev_ev_contrib_skills_del ON public.contribution_skills;
DROP TRIGGER IF EXISTS sync_rev_ev_contrib_comp_ins ON public.contribution_competencies;
DROP TRIGGER IF EXISTS sync_rev_ev_contrib_comp_upd ON public.contribution_competencies;
DROP TRIGGER IF EXISTS sync_rev_ev_contrib_comp_del ON public.contribution_competencies;
DROP TRIGGER IF EXISTS sync_rev_ev_repositories_ins ON public.repositories;
DROP TRIGGER IF EXISTS sync_rev_ev_repositories_upd ON public.repositories;
DROP TRIGGER IF EXISTS sync_rev_ev_repositories_del ON public.repositories;
DROP TABLE IF EXISTS public.sync_revisions;
DROP FUNCTION IF EXISTS public.trg_sync_rev_evidence_ins();
DROP FUNCTION IF EXISTS public.trg_sync_rev_evidence_upd();
DROP FUNCTION IF EXISTS public.trg_sync_rev_evidence_del();
DROP FUNCTION IF EXISTS public.trg_sync_rev_app_users_upd();
DROP FUNCTION IF EXISTS public.trg_sync_rev_repositories_upd();
DROP FUNCTION IF EXISTS public.trg_sync_rev_skills_change();
DROP FUNCTION IF EXISTS public.bump_sync_revisions_for_users(UUID[], TEXT);
`;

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

beforeAll(async () => {
  await pool.query(TEARDOWN_SQL);
  await pool.query(PROPOSAL_SQL);
});

beforeEach(async () => {
  savedEnv = {};
  closeAllLocalCaches();
  resetEvidenceCacheMetrics();
  await truncateAll(db);
  await pool.query("DELETE FROM public.sync_revisions");
  diag.reset();
});

afterEach(() => {
  closeAllLocalCaches();
  resetEvidenceCacheMetrics();
  for (const [k, v] of Object.entries(savedEnv)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  while (tempDirs.length) rmSync(tempDirs.pop()!, { recursive: true, force: true });
});

afterAll(async () => {
  await pool.query(TEARDOWN_SQL);
  await db.$disconnect();
  await pool.end();
});

describe("M20.1 §C/§D Authoritative sync_revisions triggers: complete 15-table coverage, bulk amortization, rollback & cascading deletes", () => {
  it("increments evidence rev atomically on all 15 tables, amortizes bulk writes, skips heartbeats, rolls back cleanly, and catches raw SQL edits", async () => {
    const user = await db.appUser.create({ data: { authSubject: randomUUID(), role: "owner" } });
    let lastRev = (await readAuthoritativeDomainRevision(db, user.id, "evidence")) ?? 0;
    expect(lastRev).toBe(0);

    const expectBumped = async (label: string, exactDelta?: number) => {
      const cur = (await readAuthoritativeDomainRevision(db, user.id, "evidence")) ?? 0;
      expect(cur, `rev did NOT increment after: ${label}`).toBeGreaterThan(lastRev);
      if (exactDelta !== undefined) expect(cur - lastRev, `delta mismatch for ${label}`).toBe(exactDelta);
      lastRev = cur;
    };
    const expectUnchanged = async (label: string) => {
      const cur = (await readAuthoritativeDomainRevision(db, user.id, "evidence")) ?? 0;
      expect(cur, `rev SHOULD NOT have incremented after: ${label}`).toBe(lastRev);
    };

    // 1. Master résumé import (master_resumes + experiences + resume_accomplishments + app_users.skills_version)
    await importMasterResume(db, user.id, parseMasterMarkdown(SAMPLE_MD));
    await expectBumped("importMasterResume");

    // 2. Unrelated app_users update does NOT bump rev; skills_version update DOES
    await pool.query("UPDATE public.app_users SET display_name = 'Jordan L.' WHERE id = $1::uuid", [user.id]);
    await expectUnchanged("app_users_display_name");
    await db.appUser.update({ where: { id: user.id }, data: { skillsVersion: { increment: 1 } } });
    await expectBumped("app_users_skills_version", 1);

    // 3. Bulk insert of 10 resume_accomplishments in ONE statement -> rev increments by EXACTLY 1 (statement-level trigger!)
    const exp = await db.experience.findFirstOrThrow({ where: { userId: user.id } });
    await db.resumeAccomplishment.createMany({
      data: Array.from({ length: 10 }, (_, i) => ({
        userId: user.id,
        experienceId: exp.id,
        text: `Bulk bullet ${i}`,
        verification: "verified",
        position: 50 + i,
        source: "manual",
      })),
    });
    await expectBumped("bulk_10_accomplishments_single_increment", 1);

    // 4. Raw SQL update without touching updated_at -> bumps rev
    await pool.query("UPDATE public.resume_accomplishments SET text = 'Raw SQL bullet' WHERE user_id = $1::uuid AND position = 50", [user.id]);
    await expectBumped("raw_sql_accomplishment_update", 1);

    // 5. Transaction rollback leaves rev completely unchanged!
    const rollbackClient = new pg.Client({ connectionString: TEST_URL });
    await rollbackClient.connect();
    try {
      await rollbackClient.query("BEGIN");
      await rollbackClient.query("UPDATE public.master_resumes SET summary = 'Should roll back' WHERE user_id = $1::uuid", [user.id]);
      await rollbackClient.query("ROLLBACK");
    } finally {
      await rollbackClient.end();
    }
    await expectUnchanged("rolled_back_transaction");

    // 6. user_skills + skill_evidence + shared skills table
    const sk = await saveUserSkill(db, user.id, {
      skillId: "typescript",
      selfProficiency: 4, evidenceProficiency: "", years: 2, firstUsed: "", lastUsed: "",
      verification: "user_confirmed", interest: 3, learningGoal: false, notes: "", version: 0,
    });
    expect(sk.ok).toBe(true);
    await expectBumped("user_skills_insert");

    const se = await saveSkillEvidence(db, user.id, {
      skillId: "typescript", experienceId: exp.id, evidenceType: "employment",
      supportingText: "Used TypeScript daily", verification: "user_confirmed",
    });
    expect(se.ok).toBe(true);
    await expectBumped("skill_evidence_insert");

    await pool.query("UPDATE public.skills SET name = 'TypeScript' WHERE id = 'typescript'");
    await expectUnchanged("skills_noop_same_name");
    await pool.query("UPDATE public.skills SET name = 'TypeScript (TS)' WHERE id = 'typescript'");
    await expectBumped("skills_name_change", 1);

    // 7. repositories: disclosure change bumps rev; sync heartbeat last_attempt_at does NOT!
    const repo = await db.repository.create({
      data: {
        userId: user.id, githubRepoId: BigInt(9001), owner: "jordan", name: "telemetry",
        visibility: "public", defaultBranch: "main", selectedBranch: "main", disclosure: "undecided", status: "linked",
      },
    });
    await expectBumped("repository_insert", 1);
    await db.repository.update({ where: { id: repo.id }, data: { lastAttemptAt: new Date() } });
    await expectUnchanged("repository_sync_heartbeat_ignored");
    await db.repository.update({ where: { id: repo.id }, data: { disclosure: "allowed" } });
    await expectBumped("repository_disclosure_change", 1);

    // 8. contributions, evidence_claims, evidence_metrics, evidence_sources, claim_sources, contribution_skills, contribution_competencies
    const contrib = await db.contribution.create({
      data: {
        userId: user.id, experienceId: exp.id, repositoryId: repo.id, title: "Ring Buffer",
        origin: "ai_extracted", ownership: "owner_confirmed", involvement: "implemented",
        implementationStatus: "implemented", disclosure: "public", state: "approved",
      },
    });
    await expectBumped("contribution_insert", 1);

    const claim = await db.evidenceClaim.create({
      data: {
        userId: user.id, contributionId: contrib.id, claimType: "outcome",
        statement: "120k eps", statementHash: "h-120k", verification: "approved", verifiedBy: "owner",
      },
    });
    await expectBumped("evidence_claim_insert", 1);

    const metric = await db.evidenceMetric.create({
      data: {
        userId: user.id, claimId: claim.id, name: "throughput", unit: "eps",
        resultLow: 120000, resultHigh: 120000, qualifier: "exact", originalText: "120k/s", attribution: "personal",
      },
    });
    await expectBumped("evidence_metric_insert", 1);
    await db.evidenceMetric.delete({ where: { id: metric.id } });
    await expectBumped("evidence_metric_delete", 1);

    const src = await db.evidenceSource.create({
      data: { userId: user.id, kind: "owner_statement", contentHash: "h-src", locator: {}, trust: "owner_entered", sourceKey: "sk-1" },
    });
    await expectBumped("evidence_source_insert", 1);

    await db.claimSource.create({ data: { userId: user.id, claimId: claim.id, sourceId: src.id, role: "supports" } });
    await expectBumped("claim_source_insert", 1);
    await db.claimSource.deleteMany({ where: { claimId: claim.id, sourceId: src.id } });
    await expectBumped("claim_source_delete", 1);

    await db.contributionSkill.create({ data: { userId: user.id, contributionId: contrib.id, skillId: "typescript", role: "language", level: "exposure" } });
    await expectBumped("contribution_skill_insert", 1);

    await db.competency.upsert({ where: { id: "systems" }, create: { id: "systems", name: "Systems", category: "engineering", description: "Systems" }, update: {} });
    await db.contributionCompetency.create({ data: { userId: user.id, contributionId: contrib.id, competencyId: "systems", level: "inferred" } });
    await expectBumped("contribution_competency_insert", 1);

    // 9. Cascading delete of an experience (cascades to accomplishments & skill_evidence) bumps rev
    const exp2 = await saveExperience(db, user.id, null, {
      kind: "project", title: "Temp Proj", organization: "", role: "Dev", location: "Calgary, AB",
      startDate: "", endDate: "", isCurrent: false, description: "Temp", technologies: "Rust", achievements: "", url: "", completion: "",
    });
    expect(exp2.ok).toBe(true);
    await expectBumped("experience_insert");
    if (exp2.ok) {
      await addAccomplishment(db, user.id, { experienceId: exp2.value.id, text: "Cascaded child bullet", verification: "verified" });
      await expectBumped("child_accomplishment_insert");
      await removeProfileRecord(db, user.id, "experience", exp2.value.id);
      await expectBumped("cascading_experience_delete");
    }

    // 10. Single query reads all domain revisions cleanly
    const allRevs = await readAuthoritativeRevisions(db, user.id);
    expect(allRevs.available).toBe(true);
    expect(allRevs.revisions.evidence).toBe(lastRev);
  });
});

describe("M20.1 §E/§F/§G/§H Single-writer SQLite, read-after-write, generation provenance & event-driven 60s wake-up", () => {
  it("single-writer publishes revisions, consumer reads strictly read-only with 0 remote queries, fences post-write until worker syncs, and records evidenceRevision provenance", async () => {
    const cacheDir = makeTempDir();
    setEnv({
      PROREZ_LOCAL_CACHE_ENABLED: "true",
      PROREZ_LOCAL_CACHE_DIR: cacheDir,
      PROREZ_LOCAL_CACHE_RECONCILE_MS: "120000",
      PROREZ_INTEL_EVIDENCE: "structured",
    });

    const user = await db.appUser.create({ data: { authSubject: randomUUID(), role: "owner" } });
    await importMasterResume(db, user.id, parseMasterMarkdown(SAMPLE_MD));

    // 1. Worker (sole writer) hydrates SQLite atomically with authoritative rev
    const sync1 = await syncEvidenceDomainToSqlite(db, user.id, (tx) => loadEvidenceAuthoritative(tx, user.id));
    expect(sync1.refreshed).toBe(true);
    expect(sync1.rev).toBeGreaterThan(0);

    // No-op second sync skips full hydration
    const syncNoop = await syncEvidenceDomainToSqlite(db, user.id, (tx) => loadEvidenceAuthoritative(tx, user.id));
    expect(syncNoop.refreshed).toBe(false);
    expect(syncNoop.rev).toBe(sync1.rev);

    // 2. Consumer routine_display read: strictly READ-ONLY SQLite, 0 Supabase queries!
    const authSnapshot = await loadEvidenceAuthoritative(db, user.id);
    diag.reset();
    const routine = await loadEvidence(db, user.id, { policy: "routine_display" });
    expect(routine.hash).toBe(authSnapshot.hash);
    expect(routine.evidenceRevision).toBe(sync1.rev);
    expect(diag.snapshot(20).totalQueries).toBe(0);

    // 3. Authoritative boundary read (generation/approval): 1 tiny sync_revisions query, exact match!
    diag.reset();
    const boundary = await loadEvidence(db, user.id, { policy: "authoritative_boundary" });
    expect(boundary.hash).toBe(authSnapshot.hash);
    expect(boundary.evidenceRevision).toBe(sync1.rev);
    const bSnap = diag.snapshot(20);
    expect(bSnap.totalQueries).toBe(1);
    expect(bSnap.totalEstimatedBytes).toBeLessThan(128);

    // 4. Read-after-write (§E): web commits to Supabase -> fence redirects web to Supabase immediately WITHOUT writing SQLite!
    await saveMasterHeader(db, user.id, {
      fullName: "Jordan R. Lee", email: "jordan@example.com", phone: "+1 403 555 0199",
      location: "Calgary, AB", links: "github.com/jordan-lee", summary: "Fresh post-write summary",
    });
    const immediateAfterWrite = await loadEvidence(db, user.id, { policy: "routine_display" });
    expect(immediateAfterWrite.header.name).toBe("Jordan R. Lee");
    expect(immediateAfterWrite.summary).toBe("Fresh post-write summary");
    expect(immediateAfterWrite.evidenceRevision).toBe((sync1.rev ?? 0) + 1);
    expect(getEvidenceCacheMetrics().fencedAuthoritativeReads).toBeGreaterThanOrEqual(1);

    // Worker syncs the new revision -> fence auto-clears -> next consumer read is 0 remote queries again!
    const sync2 = await syncEvidenceDomainToSqlite(db, user.id, (tx) => loadEvidenceAuthoritative(tx, user.id));
    expect(sync2.refreshed).toBe(true);
    expect(sync2.rev).toBe((sync1.rev ?? 0) + 1);

    diag.reset();
    const postSyncRoutine = await loadEvidence(db, user.id, { policy: "routine_display" });
    expect(postSyncRoutine.header.name).toBe("Jordan R. Lee");
    expect(postSyncRoutine.evidenceRevision).toBe(sync2.rev);
    expect(diag.snapshot(20).totalQueries).toBe(0);

    // 5. §H Provenance: approveVersion records BOTH evidenceHash and evidenceRevision!
    const exp = await db.experience.findFirstOrThrow({ where: { userId: user.id } });
    const acc = await db.resumeAccomplishment.findFirstOrThrow({ where: { userId: user.id, experienceId: exp.id } });
    await updateAccomplishment(db, user.id, { id: acc.id, text: acc.text, verification: "verified", archived: false, note: "" });
    const sync3 = await syncEvidenceDomainToSqlite(db, user.id, (tx) => loadEvidenceAuthoritative(tx, user.id));

    await createSourceAndJob(db, "job-prov-1");
    const app = await db.application.create({ data: { id: "app-prov-1", jobId: "job-prov-1", mode: "quick_apply", userId: user.id } });
    const res = await db.resumeArtifact.create({
      data: {
        id: "res-prov-1", applicationId: app.id, jobId: "job-prov-1", userId: user.id, version: "1", title: "V1", baseTemplate: "classic",
        content: baseResume(postSyncRoutine, []) as object,
        contentHash: "hash-prov-1",
      },
    });
    const approved = await approveVersion(db, user.id, { kind: "resume", id: res.id, acknowledged: [] });
    expect(approved.ok).toBe(true);
    const stored = await db.resumeArtifact.findUniqueOrThrow({ where: { id: res.id } });
    const approvalMeta = stored.approval as { evidenceHash?: string; evidenceRevision?: number };
    expect(approvalMeta.evidenceHash).toBeTruthy();
    expect(approvalMeta.evidenceRevision).toBe(sync3.rev);
  });

  it("§F/§G Notification-driven domain sync & event-driven 60s worker queue wake-up latency", async () => {
    const cacheDir = makeTempDir();
    setEnv({ PROREZ_LOCAL_CACHE_DIR: cacheDir, PROREZ_INTEL_EVIDENCE: "legacy" });
    const user = await db.appUser.create({ data: { authSubject: randomUUID(), role: "owner" } });
    await importMasterResume(db, user.id, parseMasterMarkdown(SAMPLE_MD));

    // 1. Domain sync listener: commits LISTEN BEFORE initial reconcile, then catches trigger pg_notify automatically!
    const syncRunner = startDomainRevisionSyncListener({
      url: TEST_URL,
      coalesceMs: 50,
      reconcileMs: 60_000,
      onReconcile: async () => {
        const r = await syncEvidenceDomainToSqlite(db, user.id, (tx) => loadEvidenceAuthoritative(tx, user.id));
        return r.refreshed;
      },
    });

    try {
      // Wait for initial LISTEN + initial reconcile to hydrate SQLite
      const deadline = Date.now() + 5_000;
      while (syncRunner.health().refreshes < 1 && Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 25));
      }
      expect(syncRunner.health().connected).toBe(true);
      expect(syncRunner.health().refreshes).toBe(1);

      // Trigger an authoritative DB mutation -> DB trigger emits pg_notify('prorez_sync') -> worker refreshes automatically!
      await pool.query("UPDATE public.master_resumes SET summary = 'Trigger-driven auto-sync' WHERE user_id = $1::uuid", [user.id]);
      const deadline2 = Date.now() + 5_000;
      while (syncRunner.health().refreshes < 2 && Date.now() < deadline2) {
        await new Promise((r) => setTimeout(r, 25));
      }
      expect(syncRunner.health().refreshes).toBe(2);
    } finally {
      await syncRunner.stop();
    }

    // 2. Event-driven 60s worker queue wake-up latency test
    const wakeCh = `prorez_wake_${randomUUID().replace(/-/g, "").slice(0, 12)}`;
    const wakeup = createLaneWakeup<WorkerLane>();
    const wakeListener = startPgWakeupListener({
      url: TEST_URL,
      channel: wakeCh,
      coalesceMs: 30,
      reconcileMs: 60_000,
      onWakeup: (scopes) => {
        for (const s of scopes) if (s === "studio") wakeup.notify("studio");
      },
    });
    try {
      const deadline = Date.now() + 5_000;
      while (!wakeListener.connected() && Date.now() < deadline) await new Promise((r) => setTimeout(r, 20));
      const sleep60s = wakeup.wait("studio", 60_000);
      const t0 = performance.now();
      await notifyPgScope(db, wakeCh, "studio");
      expect(await sleep60s).toBe(true);
      const wakeMs = performance.now() - t0;
      console.log(JSON.stringify({ benchmark: "event_driven_60s_queue_wakeup", wakeMs: Number(wakeMs.toFixed(2)) }));
      expect(wakeMs).toBeLessThan(500);
    } finally {
      await wakeListener.stop();
    }
  });

  it("Quick Apply PDF cache: reuses identical approved PDF on retry while enforcing authoritative binding & supersession", async () => {
    const pdfDir = makeTempDir("prorez-m201-qa-pdf-");
    setEnv({ PROREZ_PDF_CACHE_ENABLED: "true", PROREZ_PDF_CACHE_DIR: pdfDir });

    const user = await db.appUser.create({ data: { authSubject: randomUUID(), role: "owner" } });
    await createSourceAndJob(db, "job-pdf-cache");
    const app = await db.application.create({ data: { id: "app-pdf-cache", jobId: "job-pdf-cache", mode: "quick_apply", userId: user.id } });
    const now = new Date();
    const resume = await db.resumeArtifact.create({
      data: {
        id: "res-pdf-1", applicationId: app.id, jobId: "job-pdf-cache", userId: user.id, version: "1", title: "V1", baseTemplate: "classic",
        content: {
          kind: "resume",
          header: { name: "Jordan Lee", headline: "", email: "jordan@example.com", phone: "", location: "Calgary, AB", links: [] },
          summary: { text: "", sourceIds: [], origin: "master" },
          skills: [], entries: [], awards: [], sectionOrder: ["experience"], pageLimit: 1,
        },
        contentHash: "hash-pdf-v1", approvedAt: now,
      },
    });
    const pkg = await db.applicationPackage.create({
      data: {
        userId: user.id, applicationId: app.id, jobId: "job-pdf-cache", generation: 1, status: "approved",
        letterMode: "resume_only", source: "telegram", revision: 1, resumeId: resume.id,
        approvedResumeId: resume.id, approvedResumeHash: "hash-pdf-v1", approvedAt: now, approvedBy: user.id,
      },
    });

    let renderCalls = 0;
    const fakePdf = new Uint8Array(Buffer.from("%PDF-1.7\n1 0 obj\n<<>>\nendobj\n%%EOF\n"));
    const fakeRenderer = async () => ({ render: async () => { renderCalls++; return fakePdf; }, close: async () => undefined });

    expect((await renderPackageDocument(db, user.id, { packageId: pkg.id, artifactKind: "resume", artifactId: resume.id }, fakeRenderer)).ok).toBe(true);
    expect(renderCalls).toBe(1);
    expect((await renderPackageDocument(db, user.id, { packageId: pkg.id, artifactKind: "resume", artifactId: resume.id }, fakeRenderer)).ok).toBe(true);
    expect(renderCalls).toBe(1);

    await db.applicationPackage.update({ where: { id: pkg.id }, data: { status: "superseded" } });
    expect((await renderPackageDocument(db, user.id, { packageId: pkg.id, artifactKind: "resume", artifactId: resume.id }, fakeRenderer)).ok).toBe(false);
  });
});
