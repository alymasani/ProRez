/**
 * M16 Master Profile against a REAL PostgreSQL database (loopback, name must end in _test; see test-database.ts).
 * global-setup.ts applies every committed migration (including M16) before this file runs, so a green run proves the
 * migration executes.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { competencyCatalog } from "@/lib/profile/competencies";
import { reconcileLegacyContributions } from "@/lib/profile/backfill";
import { loadEvidence } from "@/lib/studio/master";
import { createTestPrisma, truncateAll } from "./helpers";

const db = createTestPrisma();
afterAll(() => db.$disconnect());
beforeEach(() => truncateAll(db));

async function seedUser(label: string) {
  const user = await db.appUser.create({ data: { authSubject: randomUUID(), role: "owner", email: `${label}-${randomUUID()}@t.test` } });
  const exp = await db.experience.create({ data: { userId: user.id, kind: "project", title: `${label} project`, source: "manual" } });
  const acc = await db.resumeAccomplishment.create({ data: { userId: user.id, experienceId: exp.id, text: `Built the ${label} service`, verification: "verified", source: "manual" } as never });
  return { user, exp, acc };
}
const repoData = (userId: string, n = 1) => ({ userId, githubRepoId: BigInt(n), owner: "o", name: `r${n}`, visibility: "private" });

describe("M16 schema", () => {
  it("creates all 14 tables and seeds the competency catalogue", async () => {
    const t = await db.$queryRaw<{ tablename: string }[]>`SELECT tablename FROM pg_tables WHERE schemaname='public' AND tablename IN ('repositories','repository_snapshots','repository_subsystems','repository_sync_jobs','evidence_sources','contributions','evidence_claims','evidence_metrics','claim_sources','contribution_skills','competencies','contribution_competencies','evidence_events','repository_analyses')`;
    expect(t).toHaveLength(14);
    expect(Number((await db.$queryRaw<{ n: bigint }[]>`SELECT count(*) AS n FROM competencies`)[0].n)).toBe(competencyCatalog.length);
  });
  it("defaults private repositories to no AI authorisation and undecided disclosure", async () => {
    const { user } = await seedUser("a");
    const r = await db.repository.create({ data: repoData(user.id) });
    expect(r.aiAuthorization).toEqual({});
    expect(r.disclosure).toBe("undecided");
  });
  it("rejects approved claims without a verifier and malformed commit shas", async () => {
    const { user, exp } = await seedUser("a");
    const c = await db.contribution.create({ data: { userId: user.id, experienceId: exp.id, title: "t", origin: "owner_entered", state: "needs_review", ownership: "authored", involvement: "implemented", implementationStatus: "implemented", disclosure: "public" } as never });
    await expect(db.evidenceClaim.create({ data: { userId: user.id, contributionId: c.id, claimType: "action", statement: "s", statementHash: "h", verification: "approved", limitations: [] } as never })).rejects.toThrow();
    await expect(db.$executeRaw`INSERT INTO evidence_sources (user_id, kind, commit_sha) VALUES (${user.id}::uuid, 'commit', 'nothex')`).rejects.toThrow();
  });
  it("keeps evidence_events append-only", async () => {
    const { user } = await seedUser("a");
    const e = await db.evidenceEvent.create({ data: { userId: user.id, entityType: "contribution", entityId: randomUUID(), action: "x", actor: "system" } });
    await expect(db.evidenceEvent.update({ where: { id: e.id }, data: { action: "y" } })).rejects.toThrow();
  });
  it("allows only one queued/running sync job per repository", async () => {
    const { user } = await seedUser("a");
    const r = await db.repository.create({ data: repoData(user.id) });
    await db.repositorySyncJob.create({ data: { userId: user.id, repositoryId: r.id, kind: "sync", idempotencyKey: "k1", status: "queued" } });
    await expect(db.repositorySyncJob.create({ data: { userId: user.id, repositoryId: r.id, kind: "sync", idempotencyKey: "k2", status: "running" } })).rejects.toThrow(/unique/i);
    // a different kind (index vs analyze) is allowed concurrently: the active-job index is (repository_id, kind)
    await db.repositorySyncJob.create({ data: { userId: user.id, repositoryId: r.id, kind: "analyze", idempotencyKey: "k3", status: "queued" } });
  });
});

describe("M16 cross-user isolation (foreign keys; the app role bypasses RLS, so this is the enforced layer)", () => {
  it("cannot attach a contribution, repository link or job to another user's parent row", async () => {
    const a = await seedUser("a"); const b = await seedUser("b");
    const repoB = await db.repository.create({ data: repoData(b.user.id) });
    await expect(db.contribution.create({ data: { userId: a.user.id, experienceId: b.exp.id, title: "x", origin: "owner_entered", state: "needs_review", ownership: "authored", involvement: "implemented", implementationStatus: "implemented", disclosure: "public" } as never })).rejects.toThrow(/foreign key/i);
    await expect(db.contribution.create({ data: { userId: a.user.id, experienceId: a.exp.id, repositoryId: repoB.id, title: "x", origin: "owner_entered", state: "needs_review", ownership: "authored", involvement: "implemented", implementationStatus: "implemented", disclosure: "public" } as never })).rejects.toThrow(/foreign key/i);
    await expect(db.repositorySyncJob.create({ data: { userId: a.user.id, repositoryId: repoB.id, kind: "sync", idempotencyKey: "x", status: "queued" } })).rejects.toThrow(/foreign key/i);
    await expect(db.repository.create({ data: { ...repoData(a.user.id, 2), experienceId: b.exp.id } as never })).rejects.toThrow(/foreign key/i);
  });
  it("tenant-scoped reads and joins never return another user's rows", async () => {
    const a = await seedUser("a"); const b = await seedUser("b");
    await reconcileLegacyContributions(db, a.user.id); await reconcileLegacyContributions(db, b.user.id);
    const mine = await db.contribution.findMany({ where: { userId: a.user.id }, include: { claims: true, experience: true } });
    expect(mine).toHaveLength(1);
    expect(mine.every((c) => c.userId === a.user.id && c.experience?.userId === a.user.id && c.claims.every((cl) => cl.userId === a.user.id))).toBe(true);
    const ev = await loadEvidence(db, a.user.id);
    expect(JSON.stringify(ev)).not.toContain("Built the b service");
  });
  it("a user-scoped update cannot touch another user's contribution", async () => {
    const a = await seedUser("a"); const b = await seedUser("b");
    await reconcileLegacyContributions(db, b.user.id);
    const cb = await db.contribution.findFirstOrThrow({ where: { userId: b.user.id } });
    const r = await db.contribution.updateMany({ where: { id: cb.id, userId: a.user.id }, data: { state: "rejected" } });
    expect(r.count).toBe(0);
  });
  it("deleting an experience nulls repository links without touching other columns; deleting a user cascades", async () => {
    const a = await seedUser("a");
    const r = await db.repository.create({ data: { ...repoData(a.user.id), experienceId: a.exp.id } as never });
    await db.experience.delete({ where: { id: a.exp.id } });
    const after = await db.repository.findUniqueOrThrow({ where: { id: r.id } });
    expect(after.experienceId).toBeNull(); expect(after.userId).toBe(a.user.id);
    await db.appUser.delete({ where: { id: a.user.id } });
    expect(await db.repository.count()).toBe(0);
  });
});

describe("M16 RLS policies (enforced only for a NON-bypass role)", () => {
  it("a restricted role sees only rows whose app.user_id matches", async () => {
    const a = await seedUser("a"); const b = await seedUser("b");
    await db.repository.create({ data: repoData(a.user.id, 1) }); await db.repository.create({ data: repoData(b.user.id, 2) });
    await db.$executeRawUnsafe(`DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='m16_probe') THEN CREATE ROLE m16_probe NOLOGIN NOBYPASSRLS; END IF; END $$`);
    await db.$executeRawUnsafe(`GRANT USAGE ON SCHEMA public TO m16_probe`);
    await db.$executeRawUnsafe(`GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO m16_probe`);
    const seen = await db.$transaction(async (tx) => {
      await tx.$executeRawUnsafe(`SET LOCAL ROLE m16_probe`);
      await tx.$executeRawUnsafe(`SELECT set_config('app.user_id', '${a.user.id}', true)`);
      return tx.$queryRawUnsafe<{ user_id: string }[]>(`SELECT user_id FROM repositories`);
    });
    expect(seen).toHaveLength(1); expect(seen[0].user_id).toBe(a.user.id);
    const none = await db.$transaction(async (tx) => { await tx.$executeRawUnsafe(`SET LOCAL ROLE m16_probe`); return tx.$queryRawUnsafe<unknown[]>(`SELECT 1 FROM repositories`); });
    expect(none).toHaveLength(0); // no app.user_id set => no rows
  });
});

describe("M16 legacy backfill", () => {
  it("is idempotent, preserves wording and trust, and never forces re-approval", async () => {
    const a = await seedUser("a");
    const before = await db.resumeAccomplishment.findMany({ where: { userId: a.user.id }, orderBy: { id: "asc" } });
    const first = await reconcileLegacyContributions(db, a.user.id);
    expect(first.created).toBe(before.length);
    expect(await reconcileLegacyContributions(db, a.user.id)).toEqual({ created: 0, stateUpdated: 0, claimsUpdated: 0 });
    const after = await db.resumeAccomplishment.findMany({ where: { userId: a.user.id }, orderBy: { id: "asc" } });
    expect(after).toEqual(before); // legacy rows untouched
    const [c] = await db.contribution.findMany({ where: { userId: a.user.id }, include: { claims: true } });
    expect(c.state).toBe("approved"); expect(c.enriched).toBe(false); expect(c.claims[0].verifiedBy).toBe("owner_legacy");
  });
  it("legacy evidence hash is unchanged by an un-enriched backfill (structured mode)", async () => {
    const a = await seedUser("a");
    const legacy = (await loadEvidence(db, a.user.id)).hash;
    await reconcileLegacyContributions(db, a.user.id);
    process.env.PROREZ_INTEL_EVIDENCE = "structured";
    try { expect((await loadEvidence(db, a.user.id)).hash).toBe(legacy); } finally { delete process.env.PROREZ_INTEL_EVIDENCE; }
  });
  it("concurrent reconciles do not duplicate", async () => {
    const a = await seedUser("a");
    await Promise.allSettled([reconcileLegacyContributions(db, a.user.id), reconcileLegacyContributions(db, a.user.id)]);
    expect(await db.contribution.count({ where: { userId: a.user.id } })).toBe(1);
  });
});
