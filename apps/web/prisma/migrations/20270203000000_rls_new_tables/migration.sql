-- 2026-12-21: same Data API posture as every other application table (row security on, no browser-role policies or
-- grants) for the three tables added by 20270201000000_source_health and 20270202000000_skill_discovery, which shipped
-- without it. The app connects as the table owner, so its reads and writes are unaffected; anon/authenticated already
-- had no privileges, so nothing was exposed. Rollback: ALTER TABLE … DISABLE ROW LEVEL SECURITY (no data change).
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['source_health', 'repository_skill_scans', 'skill_inventories'] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN EXECUTE format('REVOKE ALL ON public.%I FROM anon', t); END IF;
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN EXECUTE format('REVOKE ALL ON public.%I FROM authenticated', t); END IF;
  END LOOP;
END $$;
