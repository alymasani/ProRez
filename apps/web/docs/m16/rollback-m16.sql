-- Rollback for migration 20270105000000_milestone16_master_profile.
-- Executed 2026-12-05 against a disposable local PostgreSQL 19 (empty and populated M16; see HANDOFF.md).
-- Safe order: first set PROREZ_INTEL_EVIDENCE=legacy (default) and stop the worker so nothing reads the new tables.
-- Legacy data (experiences, resume_accomplishments, user_skills, skill_evidence, master_resumes content) is never modified
-- by the migration, so dropping the additions restores the previous schema. Contributions created by the owner after the
-- migration (GitHub-derived, AI-proposed, owner-reviewed, owner answers) are lost by this script. RUN preserve-m16-evidence.sql FIRST
-- (copies them into the separate schema m16_preserved, which this script never touches) and verify the row counts it prints.
-- Run as the migration owner role, inside a transaction, on a backup-verified database only.
-- After running, delete the row for this migration from _prisma_migrations (or use `prisma migrate resolve --rolled-back`).

BEGIN;

DROP TABLE IF EXISTS "contribution_competencies";
DROP TABLE IF EXISTS "contribution_skills";
DROP TABLE IF EXISTS "claim_sources";
DROP TABLE IF EXISTS "evidence_metrics";
DROP TABLE IF EXISTS "evidence_claims";
DROP TABLE IF EXISTS "contributions";
DROP TABLE IF EXISTS "evidence_sources";
DROP TABLE IF EXISTS "repository_analyses";
DROP TABLE IF EXISTS "repository_sync_jobs";
DROP TABLE IF EXISTS "repository_subsystems";
DROP TABLE IF EXISTS "repository_snapshots";
DROP TABLE IF EXISTS "repositories";
DROP TABLE IF EXISTS "competencies";
DROP TABLE IF EXISTS "evidence_events";
DROP FUNCTION IF EXISTS "m16_reject_update"();

ALTER TABLE "resume_accomplishments" DROP CONSTRAINT IF EXISTS "resume_accomplishments_id_owner_key";
DROP INDEX IF EXISTS "resume_accomplishments_id_owner_key";
ALTER TABLE "experiences" DROP CONSTRAINT IF EXISTS "experiences_status_check";
ALTER TABLE "experiences" DROP COLUMN IF EXISTS "status", DROP COLUMN IF EXISTS "team_context", DROP COLUMN IF EXISTS "responsibilities";
ALTER TABLE "master_resumes" DROP CONSTRAINT IF EXISTS "master_resumes_languages_array", DROP CONSTRAINT IF EXISTS "master_resumes_identities_array";
ALTER TABLE "master_resumes" DROP COLUMN IF EXISTS "languages", DROP COLUMN IF EXISTS "identities";

COMMIT;
