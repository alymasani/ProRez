/**
 * STATIC checks on the M16 migration file. These read the SQL text only; they do NOT execute it.
 * Execution, cross-user and rollback tests live in tests/db/m16-master-profile.db.test.ts and need PostgreSQL.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { competencySeedSql } from "./competencies";

const APP = path.resolve(__dirname, "../..");
const sql = readFileSync(path.join(APP, "prisma/migrations/20270105000000_milestone16_master_profile/migration.sql"), "utf8");
const schema = readFileSync(path.join(APP, "prisma/schema.prisma"), "utf8");
const NEW_TABLES = [
  "repositories", "repository_snapshots", "repository_subsystems", "repository_sync_jobs", "repository_analyses", "evidence_sources", "contributions", "evidence_claims",
  "evidence_metrics", "claim_sources", "contribution_skills", "competencies", "contribution_competencies", "evidence_events",
];
const create = (t: string) => sql.match(new RegExp(`CREATE TABLE "${t}" \\(([\\s\\S]*?)\\n\\);`))?.[1] ?? "";

describe("M16 migration (static)", () => {
  it("is additive: no drops, truncates, deletes, updates or column rewrites", () => {
    const body = sql.replace(/--.*$/gm, "").replace(/\$\$[\s\S]*?\$\$/g, "");
    expect(body).not.toMatch(/\bDROP\s+(TABLE|COLUMN|INDEX|CONSTRAINT)\b/i);
    expect(body).not.toMatch(/\bTRUNCATE\b|\bDELETE\s+FROM\b|\bUPDATE\s+"/i);
    expect(body).not.toMatch(/ALTER\s+TABLE\s+"[a-z_]+"\s+(?:DROP|ALTER\s+COLUMN|RENAME)/i);
    expect(sql.match(/CREATE TABLE/g)).toHaveLength(NEW_TABLES.length);
  });

  it("scopes every user-owned table to a user and uses composite foreign keys to parents", () => {
    for (const t of NEW_TABLES.filter((x) => x !== "competencies")) expect(create(t), t).toContain('"user_id" UUID NOT NULL');
    // Every FK to another per-user table is composite (parent id + user_id): nothing can point at another user's row.
    const fks = [...sql.matchAll(/ADD CONSTRAINT "([a-z_]+_fkey)" FOREIGN KEY \(([^)]*)\) REFERENCES "([a-z_]+)"\(([^)]*)\)/g)];
    expect(fks.length).toBeGreaterThan(15);
    const perUser = new Set(["repositories", "repository_subsystems", "evidence_sources", "contributions", "evidence_claims", "experiences", "resume_accomplishments"]);
    for (const [, name, cols, parent] of fks) {
      if (perUser.has(parent)) expect(cols, name).toContain('"user_id"');
    }
  });

  it("restricts nullable composite links with SET NULL on the nullable column only", () => {
    for (const name of ["repositories_experience_fkey", "evidence_sources_repository_fkey", "contributions_repository_fkey", "contributions_subsystem_fkey"]) {
      expect(sql, name).toMatch(new RegExp(`"${name}" FOREIGN KEY[^;]*ON DELETE SET NULL \\("[a-z_]+"\\)`));
    }
  });

  it("enables row security, revokes browser roles and defines owner-isolation policies for every new table", () => {
    const block = sql.match(/FOREACH t IN ARRAY ARRAY\[([\s\S]*?)\]\s+LOOP/)?.[1] ?? "";
    for (const t of NEW_TABLES) expect(block, t).toContain(`'${t}'`);
    expect(sql).toContain("ENABLE ROW LEVEL SECURITY");
    expect(sql).toContain("REVOKE ALL ON public.%I FROM anon");
    expect(sql).toContain("current_setting(''app.user_id'', true)");
  });

  it("encodes the integrity rules in the database", () => {
    expect(sql).toContain('"evidence_claims_approved_needs_verifier" CHECK ("verification" <> \'approved\' OR "verified_by" IS NOT NULL)');
    expect(sql).toContain("^[0-9a-f]{40}$");
    expect(sql).toContain('"repository_sync_jobs_one_active_key" ON "repository_sync_jobs" ("repository_id", "kind") WHERE "status" IN (\'queued\', \'running\')');
    expect(sql).toContain('"evidence_claims_statement_key"');
    expect(sql).toContain('"contributions_legacy_key"');
    expect(sql).toContain("evidence_sources_append_only");
    expect(sql).toContain("evidence_events_append_only");
  });

  it("includes the M16E sync/snapshot columns and constraints", () => {
    expect(create("repository_snapshots")).toContain('"branch" TEXT NOT NULL');
    expect(create("repository_snapshots")).toContain('"index" JSONB');
    expect(create("repository_sync_jobs")).toContain('"run_after" TIMESTAMPTZ(3)');
    expect(create("repositories")).toContain('"sync_interval_minutes" INTEGER,'); // nullable: scheduled sync is off by default
    expect(sql).toContain("repository_snapshots_status_check");
    expect(sql).toContain("repositories_sync_interval_check");
  });

  it("includes the M16F/G analysis cache, job params and contribution lifecycle columns", () => {
    expect(create("repository_analyses")).toContain('"cache_key" TEXT NOT NULL');
    expect(create("repository_sync_jobs")).toContain('"params" JSONB');
    expect(create("contributions")).toContain('"proposal_key" TEXT');
    expect(create("contributions")).toContain("\"source_status\" TEXT NOT NULL DEFAULT 'current'");
    expect(sql).toContain('"contributions_proposal_key" ON "contributions"("user_id", "proposal_key") WHERE "proposal_key" IS NOT NULL');
  });

  it("seeds exactly the TypeScript competency catalogue", () => {
    expect(sql).toContain(competencySeedSql());
  });

  it("matches the Prisma schema's table list", () => {
    for (const t of NEW_TABLES) expect(schema, t).toContain(`@@map("${t}")`);
  });
});
