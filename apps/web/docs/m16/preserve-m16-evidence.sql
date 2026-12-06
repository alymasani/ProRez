-- Preservation step to run BEFORE rollback-m16.sql on any database that holds real M16 evidence.
-- Rolling back drops every structured contribution, claim, metric, source, event, repository record and AI analysis created after
-- the migration, and the five columns the migration added to experiences and master_resumes. This script copies all of it into a
-- separate schema (m16_preserved) that the rollback never touches, then verifies the row counts and aborts if any differ.
-- A later re-apply of the migration can be followed by a manual INSERT ... SELECT restore, or the data can just be inspected.
--
-- Executed 2026-12-05 against a disposable local PostgreSQL 19 (see HANDOFF.md). It only reads application tables.
-- Row counts are verified inside one transaction: any mismatch or error leaves m16_preserved untouched, and the rollback must NOT then be run.
-- Run as the migration owner, on a backup-verified database. Legacy résumé data is never modified by the migration.

BEGIN;
CREATE SCHEMA IF NOT EXISTS m16_preserved;

DO $$
DECLARE
  stamp text := to_char(now() AT TIME ZONE 'UTC', 'YYYYMMDD_HH24MISS');
  t text; copied bigint; live bigint;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'repositories', 'repository_snapshots', 'repository_subsystems', 'repository_sync_jobs', 'repository_analyses', 'evidence_sources', 'contributions',
    'evidence_claims', 'evidence_metrics', 'claim_sources', 'contribution_skills', 'contribution_competencies', 'evidence_events'
  ] LOOP
    EXECUTE format('CREATE TABLE m16_preserved.%I AS SELECT * FROM public.%I', t || '_' || stamp, t);
    EXECUTE format('SELECT count(*) FROM m16_preserved.%I', t || '_' || stamp) INTO copied;
    EXECUTE format('SELECT count(*) FROM public.%I', t) INTO live;
    IF copied <> live THEN RAISE EXCEPTION 'preservation of % is incomplete (% of % rows); nothing was committed', t, copied, live; END IF;
    RAISE NOTICE 'preserved % rows of % into m16_preserved.%', copied, t, t || '_' || stamp;
  END LOOP;
  EXECUTE format('CREATE TABLE m16_preserved.%I AS SELECT id, user_id, status, team_context, responsibilities FROM public.experiences', 'experiences_m16_cols_' || stamp);
  EXECUTE format('CREATE TABLE m16_preserved.%I AS SELECT user_id, languages, identities FROM public.master_resumes', 'master_resumes_m16_cols_' || stamp);
END $$;

COMMIT;
