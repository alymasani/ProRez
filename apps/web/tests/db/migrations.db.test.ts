import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { createTestPrisma } from "./helpers";
import { APP_ROOT, prisma as prismaCli } from "./test-database";

const db = createTestPrisma();
afterAll(() => db.$disconnect());

const migrationDirs = readdirSync(path.join(APP_ROOT, "prisma", "migrations"), { withFileTypes: true })
  .filter((e) => e.isDirectory())
  .map((e) => e.name)
  .sort();

describe("database connectivity", () => {
  it("connects to the dedicated test database", async () => {
    const [row] = await db.$queryRaw<{ db: string; ok: number }[]>`SELECT current_database() AS db, 1 AS ok`;
    expect(row.ok).toBe(1);
    expect(row.db).toMatch(/_test$/);
  });
});

describe("migrations", () => {
  it("records every committed migration as successfully applied", async () => {
    const applied = await db.$queryRaw<{ migration_name: string }[]>`
      SELECT migration_name FROM _prisma_migrations
      WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL
      ORDER BY migration_name`;
    expect(applied.map((m) => m.migration_name)).toEqual(migrationDirs);
  });

  it("reports the schema as up to date", () => {
    expect(prismaCli(["migrate", "status"])).toMatch(/Database schema is up to date/);
  });

  it("is idempotent: deploying again applies nothing", () => {
    expect(prismaCli(["migrate", "deploy"])).toMatch(/No pending migrations to apply/);
  });

  it("produces exactly the schema in schema.prisma (no drift) apart from the four M16 column-list SET NULL foreign keys", () => {
    // Prisma cannot express `ON DELETE SET NULL (column)` (PostgreSQL 15+), so the M16 migration hand-writes four composite
    // foreign keys that schema.prisma models as NoAction. Any OTHER difference is real drift.
    const known = new Set(["contributions_repository_fkey", "contributions_subsystem_fkey", "evidence_sources_repository_fkey", "repositories_experience_fkey"]);
    // Pending production rollout: the telemetry migration's columns stay undeclared in schema.prisma until production
    // applies it (see the note on ProjectAiUsage). Only exactly those columns are tolerated, read from the migration itself.
    const telemetrySql = readFileSync(path.join(APP_ROOT, "prisma", "migrations", "20270125000000_ai_usage_telemetry", "migration.sql"), "utf8");
    const telemetryCols = new Set([...telemetrySql.matchAll(/ADD COLUMN IF NOT EXISTS "(\w+)"/g)].map((m) => m[1]));
    const telemetryDrop = (l: string) => {
      const m = /^(?:ALTER TABLE "project_ai_usage" )?DROP COLUMN "(\w+)"[,;]?$/.exec(l.trim());
      return !!m && telemetryCols.has(m[1]);
    };
    const script = prismaCli(["migrate", "diff", "--from-config-datasource", "--to-schema", "prisma/schema.prisma", "--script"]);
    const statements = script
      .split(/\r?\n/)
      .filter((l) => l.trim() && !l.startsWith("--") && !l.startsWith("Loaded Prisma config"))
      .filter((l) => {
        const m = /CONSTRAINT "([^"]+)"/.exec(l);
        return !(m && known.has(m[1])) && !telemetryDrop(l) && l.trim() !== "-- AlterTable";
      });
    expect(statements).toEqual([]);
  });

  it("keeps the four M16 composite foreign keys on column-list SET NULL (deleting a parent never nulls user_id)", async () => {
    const rows = await db.$queryRaw<{ conname: string; def: string }[]>`
      SELECT conname, pg_get_constraintdef(oid) AS def FROM pg_constraint
      WHERE conname IN ('contributions_repository_fkey','contributions_subsystem_fkey','evidence_sources_repository_fkey','repositories_experience_fkey')`;
    expect(rows).toHaveLength(4);
    for (const r of rows) expect(r.def).toMatch(/ON DELETE SET NULL \(\w+\)/);
  });

  it("creates the hand-written CHECK constraints and partial unique index", async () => {
    const checks = await db.$queryRaw<{ conname: string }[]>`
      SELECT conname FROM pg_constraint WHERE contype = 'c' AND connamespace = 'public'::regnamespace`;
    const names = checks.map((c) => c.conname);
    for (const expected of [
      "job_matches_fit_score_range",
      "search_profiles_min_fit_score_range",
      "applications_submission_consistency",
      "workflow_runs_finish_after_start",
      "approval_requests_pending_unanswered",
      "projects_published_requires_url",
    ]) {
      expect(names).toContain(expected);
    }
    const [partial] = await db.$queryRaw<{ indexdef: string }[]>`
      SELECT indexdef FROM pg_indexes WHERE indexname = 'approval_requests_one_pending_per_job'`;
    expect(partial.indexdef).toMatch(/UNIQUE INDEX .* WHERE \(decision = 'pending'/);
  });
});
