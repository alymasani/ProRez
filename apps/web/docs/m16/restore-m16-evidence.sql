-- Restores evidence copied by preserve-m16-evidence.sql into a database where the M16 migration has been (re)applied.
-- Uses the NEWEST preserved snapshot of each table in schema m16_preserved. Intended order of operations:
--   preserve-m16-evidence.sql -> rollback-m16.sql -> (re)apply migration -> this script.
-- Inserts only columns present in both the preserved copy and the live table, in foreign-key order, inside one transaction.
-- Refuses to run if any target table already contains rows (never merges into live data) and verifies row counts at the end.
-- Executed 2026-12-05 against a disposable local PostgreSQL 19 (see HANDOFF.md). Run as the migration owner.
BEGIN;
DO $$
DECLARE
  t text; src text; cols text; n_src bigint; n_dst bigint;
BEGIN
  FOREACH t IN ARRAY ARRAY['repositories','repository_snapshots','repository_subsystems','repository_sync_jobs','repository_analyses','evidence_sources','contributions',
    'evidence_claims','evidence_metrics','claim_sources','contribution_skills','contribution_competencies','evidence_events'] LOOP
    EXECUTE format('SELECT count(*) FROM public.%I', t) INTO n_dst;
    IF n_dst > 0 THEN RAISE EXCEPTION 'public.% already has % rows; refusing to restore into live data', t, n_dst; END IF;
    SELECT table_name INTO src FROM information_schema.tables
      WHERE table_schema = 'm16_preserved' AND table_name ~ ('^' || t || '_[0-9]{8}_[0-9]{6}$') ORDER BY table_name DESC LIMIT 1;
    IF src IS NULL THEN RAISE EXCEPTION 'no preserved copy of % found in m16_preserved', t; END IF;
    SELECT string_agg(format('%I', a.column_name), ', ' ORDER BY a.ordinal_position) INTO cols
      FROM information_schema.columns a JOIN information_schema.columns b
        ON b.table_schema = 'public' AND b.table_name = t AND b.column_name = a.column_name
      WHERE a.table_schema = 'm16_preserved' AND a.table_name = src;
    EXECUTE format('INSERT INTO public.%I (%s) SELECT %s FROM m16_preserved.%I', t, cols, cols, src);
    EXECUTE format('SELECT count(*) FROM m16_preserved.%I', src) INTO n_src;
    EXECUTE format('SELECT count(*) FROM public.%I', t) INTO n_dst;
    IF n_src <> n_dst THEN RAISE EXCEPTION 'restore of % incomplete (% of % rows)', t, n_dst, n_src; END IF;
    RAISE NOTICE 'restored % rows into % from %', n_dst, t, src;
  END LOOP;
  -- Columns the migration added to existing tables.
  SELECT table_name INTO src FROM information_schema.tables WHERE table_schema = 'm16_preserved' AND table_name ~ '^experiences_m16_cols_[0-9]{8}_[0-9]{6}$' ORDER BY table_name DESC LIMIT 1;
  EXECUTE format('UPDATE public.experiences e SET status = p.status, team_context = p.team_context, responsibilities = p.responsibilities FROM m16_preserved.%I p WHERE p.id = e.id AND p.user_id = e.user_id', src);
  SELECT table_name INTO src FROM information_schema.tables WHERE table_schema = 'm16_preserved' AND table_name ~ '^master_resumes_m16_cols_[0-9]{8}_[0-9]{6}$' ORDER BY table_name DESC LIMIT 1;
  EXECUTE format('UPDATE public.master_resumes m SET languages = p.languages, identities = p.identities FROM m16_preserved.%I p WHERE p.user_id = m.user_id', src);
END $$;
COMMIT;
