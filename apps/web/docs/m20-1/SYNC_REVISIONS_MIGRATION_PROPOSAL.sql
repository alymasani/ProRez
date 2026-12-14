-- ============================================================================
-- M20.1 PROPOSED ADDITIVE MIGRATION (NOT YET APPLIED TO PRODUCTION)
-- Authoritative Domain Revision Counters: public.sync_revisions
--
-- Supersedes the row-level sync_change_journal architecture (§C / §D).
-- Sequence AFTER pending production migrations:
--   1. 20270120000000_m20_autofill
--   2. 20270125000000_ai_usage_telemetry
--   3. (Proposed) 20270130000000_m20_1_sync_revisions
--
-- Design guarantees:
--  * Strictly additive; RLS enabled; revoked from anon and authenticated.
--  * Atomic upsert increments rev within the mutating transaction (rolls back
--    automatically if the transaction aborts, including pg_notify).
--  * FOR EACH STATEMENT triggers with transition tables amortize bulk writes
--    (e.g. master import of 60 bullets = 1 revision increment, not 60).
--  * Deterministic ORDER BY user_id ASC lock ordering prevents deadlocks.
--  * Skips unrelated operational heartbeats (e.g. repositories.last_attempt_at,
--    app_users columns other than skills_version).
--  * Initial domain coverage: 'evidence' (all 15 tables consumed by loadEvidence
--    in both legacy and structured modes).
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.sync_revisions (
  user_id    UUID NOT NULL REFERENCES public.app_users(id) ON DELETE CASCADE,
  domain     TEXT NOT NULL CHECK (domain IN ('evidence', 'jobs', 'recommendations', 'settings', 'documents', 'applications')),
  rev        BIGINT NOT NULL DEFAULT 1,
  updated_at TIMESTAMPTZ(3) NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, domain)
);

ALTER TABLE public.sync_revisions ENABLE ROW LEVEL SECURITY;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    EXECUTE 'REVOKE ALL ON public.sync_revisions FROM anon';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    EXECUTE 'REVOKE ALL ON public.sync_revisions FROM authenticated';
  END IF;
END;
$$;

-- Atomic batch revision increment with deterministic UUID lock ordering.
CREATE OR REPLACE FUNCTION public.bump_sync_revisions_for_users(p_user_ids UUID[], p_domain TEXT)
RETURNS VOID
LANGUAGE plpgsql
AS $$
DECLARE
  v_uid UUID;
  v_bumped BOOLEAN := FALSE;
BEGIN
  IF p_user_ids IS NULL OR array_length(p_user_ids, 1) IS NULL THEN
    RETURN;
  END IF;

  -- Lock & upsert in deterministic ascending user_id order to prevent deadlocks
  -- across concurrent multi-user statements, skipping deleted users safely.
  FOR v_uid IN
    SELECT DISTINCT u.id
    FROM unnest(p_user_ids) AS inp(uid)
    JOIN public.app_users u ON u.id = inp.uid
    ORDER BY u.id ASC
  LOOP
    INSERT INTO public.sync_revisions (user_id, domain, rev, updated_at)
    VALUES (v_uid, p_domain, 1, now())
    ON CONFLICT (user_id, domain)
    DO UPDATE SET rev = public.sync_revisions.rev + 1, updated_at = now();
    v_bumped := TRUE;
  END LOOP;

  IF v_bumped THEN
    -- Transactional: delivered only if the enclosing transaction commits; zero PII.
    PERFORM pg_notify('prorez_sync', json_build_object('scope', p_domain)::text);
  END IF;
END;
$$;

-- Generic statement-level trigger helpers (INSERT / UPDATE / DELETE) for user-owned tables.
CREATE OR REPLACE FUNCTION public.trg_sync_rev_evidence_ins()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
DECLARE v_ids UUID[];
BEGIN
  SELECT array_agg(DISTINCT user_id) INTO v_ids FROM new_rows WHERE user_id IS NOT NULL;
  PERFORM public.bump_sync_revisions_for_users(v_ids, 'evidence');
  RETURN NULL;
END;
$$;

CREATE OR REPLACE FUNCTION public.trg_sync_rev_evidence_del()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
DECLARE v_ids UUID[];
BEGIN
  SELECT array_agg(DISTINCT user_id) INTO v_ids FROM old_rows WHERE user_id IS NOT NULL;
  PERFORM public.bump_sync_revisions_for_users(v_ids, 'evidence');
  RETURN NULL;
END;
$$;

CREATE OR REPLACE FUNCTION public.trg_sync_rev_evidence_upd()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
DECLARE v_ids UUID[];
BEGIN
  SELECT array_agg(DISTINCT uid) INTO v_ids
  FROM (
    SELECT user_id AS uid FROM new_rows WHERE user_id IS NOT NULL
    UNION
    SELECT user_id AS uid FROM old_rows WHERE user_id IS NOT NULL
  ) s;
  PERFORM public.bump_sync_revisions_for_users(v_ids, 'evidence');
  RETURN NULL;
END;
$$;

-- Narrow trigger for app_users: only when skills_version actually changes.
CREATE OR REPLACE FUNCTION public.trg_sync_rev_app_users_upd()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
DECLARE v_ids UUID[];
BEGIN
  SELECT array_agg(DISTINCT n.id) INTO v_ids
  FROM new_rows n
  JOIN old_rows o ON o.id = n.id
  WHERE o.skills_version IS DISTINCT FROM n.skills_version;
  PERFORM public.bump_sync_revisions_for_users(v_ids, 'evidence');
  RETURN NULL;
END;
$$;

-- Narrow trigger for repositories: only when disclosure or status changes
-- (never bumps on sync heartbeats like last_attempt_at / last_synced_at).
CREATE OR REPLACE FUNCTION public.trg_sync_rev_repositories_upd()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
DECLARE v_ids UUID[];
BEGIN
  SELECT array_agg(DISTINCT n.user_id) INTO v_ids
  FROM new_rows n
  JOIN old_rows o ON o.id = n.id
  WHERE o.disclosure IS DISTINCT FROM n.disclosure
     OR o.status IS DISTINCT FROM n.status;
  PERFORM public.bump_sync_revisions_for_users(v_ids, 'evidence');
  RETURN NULL;
END;
$$;

-- Shared skills catalogue table: bumps evidence revision for all users only when
-- a skill is inserted, deleted, or its name/category changes.
CREATE OR REPLACE FUNCTION public.trg_sync_rev_skills_change()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
DECLARE
  v_ids UUID[];
  v_changed BOOLEAN := TRUE;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    SELECT EXISTS (
      SELECT 1 FROM new_rows n JOIN old_rows o ON o.id = n.id
      WHERE o.name IS DISTINCT FROM n.name OR o.category IS DISTINCT FROM n.category
    ) INTO v_changed;
  END IF;
  IF NOT v_changed THEN RETURN NULL; END IF;
  SELECT array_agg(id ORDER BY id ASC) INTO v_ids FROM public.app_users;
  PERFORM public.bump_sync_revisions_for_users(v_ids, 'evidence');
  RETURN NULL;
END;
$$;

-- ============================================================================
-- Attach triggers across ALL 15 tables consumed by loadEvidence() (legacy + structured)
-- ============================================================================

-- 1. master_resumes
DROP TRIGGER IF EXISTS sync_rev_ev_master_resumes_ins ON public.master_resumes;
DROP TRIGGER IF EXISTS sync_rev_ev_master_resumes_upd ON public.master_resumes;
DROP TRIGGER IF EXISTS sync_rev_ev_master_resumes_del ON public.master_resumes;
CREATE TRIGGER sync_rev_ev_master_resumes_ins AFTER INSERT ON public.master_resumes REFERENCING NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION public.trg_sync_rev_evidence_ins();
CREATE TRIGGER sync_rev_ev_master_resumes_upd AFTER UPDATE ON public.master_resumes REFERENCING OLD TABLE AS old_rows NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION public.trg_sync_rev_evidence_upd();
CREATE TRIGGER sync_rev_ev_master_resumes_del AFTER DELETE ON public.master_resumes REFERENCING OLD TABLE AS old_rows FOR EACH STATEMENT EXECUTE FUNCTION public.trg_sync_rev_evidence_del();

-- 2. app_users (skills_version only)
DROP TRIGGER IF EXISTS sync_rev_ev_app_users_upd ON public.app_users;
CREATE TRIGGER sync_rev_ev_app_users_upd AFTER UPDATE ON public.app_users REFERENCING OLD TABLE AS old_rows NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION public.trg_sync_rev_app_users_upd();

-- 3. user_skills
DROP TRIGGER IF EXISTS sync_rev_ev_user_skills_ins ON public.user_skills;
DROP TRIGGER IF EXISTS sync_rev_ev_user_skills_upd ON public.user_skills;
DROP TRIGGER IF EXISTS sync_rev_ev_user_skills_del ON public.user_skills;
CREATE TRIGGER sync_rev_ev_user_skills_ins AFTER INSERT ON public.user_skills REFERENCING NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION public.trg_sync_rev_evidence_ins();
CREATE TRIGGER sync_rev_ev_user_skills_upd AFTER UPDATE ON public.user_skills REFERENCING OLD TABLE AS old_rows NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION public.trg_sync_rev_evidence_upd();
CREATE TRIGGER sync_rev_ev_user_skills_del AFTER DELETE ON public.user_skills REFERENCING OLD TABLE AS old_rows FOR EACH STATEMENT EXECUTE FUNCTION public.trg_sync_rev_evidence_del();

-- 4. skills (shared catalogue: name/category)
DROP TRIGGER IF EXISTS sync_rev_ev_skills_ins ON public.skills;
DROP TRIGGER IF EXISTS sync_rev_ev_skills_upd ON public.skills;
DROP TRIGGER IF EXISTS sync_rev_ev_skills_del ON public.skills;
CREATE TRIGGER sync_rev_ev_skills_ins AFTER INSERT ON public.skills REFERENCING NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION public.trg_sync_rev_skills_change();
CREATE TRIGGER sync_rev_ev_skills_upd AFTER UPDATE ON public.skills REFERENCING OLD TABLE AS old_rows NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION public.trg_sync_rev_skills_change();
CREATE TRIGGER sync_rev_ev_skills_del AFTER DELETE ON public.skills REFERENCING OLD TABLE AS old_rows FOR EACH STATEMENT EXECUTE FUNCTION public.trg_sync_rev_skills_change();

-- 5. skill_evidence
DROP TRIGGER IF EXISTS sync_rev_ev_skill_evidence_ins ON public.skill_evidence;
DROP TRIGGER IF EXISTS sync_rev_ev_skill_evidence_upd ON public.skill_evidence;
DROP TRIGGER IF EXISTS sync_rev_ev_skill_evidence_del ON public.skill_evidence;
CREATE TRIGGER sync_rev_ev_skill_evidence_ins AFTER INSERT ON public.skill_evidence REFERENCING NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION public.trg_sync_rev_evidence_ins();
CREATE TRIGGER sync_rev_ev_skill_evidence_upd AFTER UPDATE ON public.skill_evidence REFERENCING OLD TABLE AS old_rows NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION public.trg_sync_rev_evidence_upd();
CREATE TRIGGER sync_rev_ev_skill_evidence_del AFTER DELETE ON public.skill_evidence REFERENCING OLD TABLE AS old_rows FOR EACH STATEMENT EXECUTE FUNCTION public.trg_sync_rev_evidence_del();

-- 6. experiences
DROP TRIGGER IF EXISTS sync_rev_ev_experiences_ins ON public.experiences;
DROP TRIGGER IF EXISTS sync_rev_ev_experiences_upd ON public.experiences;
DROP TRIGGER IF EXISTS sync_rev_ev_experiences_del ON public.experiences;
CREATE TRIGGER sync_rev_ev_experiences_ins AFTER INSERT ON public.experiences REFERENCING NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION public.trg_sync_rev_evidence_ins();
CREATE TRIGGER sync_rev_ev_experiences_upd AFTER UPDATE ON public.experiences REFERENCING OLD TABLE AS old_rows NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION public.trg_sync_rev_evidence_upd();
CREATE TRIGGER sync_rev_ev_experiences_del AFTER DELETE ON public.experiences REFERENCING OLD TABLE AS old_rows FOR EACH STATEMENT EXECUTE FUNCTION public.trg_sync_rev_evidence_del();

-- 7. resume_accomplishments
DROP TRIGGER IF EXISTS sync_rev_ev_accomplishments_ins ON public.resume_accomplishments;
DROP TRIGGER IF EXISTS sync_rev_ev_accomplishments_upd ON public.resume_accomplishments;
DROP TRIGGER IF EXISTS sync_rev_ev_accomplishments_del ON public.resume_accomplishments;
CREATE TRIGGER sync_rev_ev_accomplishments_ins AFTER INSERT ON public.resume_accomplishments REFERENCING NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION public.trg_sync_rev_evidence_ins();
CREATE TRIGGER sync_rev_ev_accomplishments_upd AFTER UPDATE ON public.resume_accomplishments REFERENCING OLD TABLE AS old_rows NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION public.trg_sync_rev_evidence_upd();
CREATE TRIGGER sync_rev_ev_accomplishments_del AFTER DELETE ON public.resume_accomplishments REFERENCING OLD TABLE AS old_rows FOR EACH STATEMENT EXECUTE FUNCTION public.trg_sync_rev_evidence_del();

-- 8. contributions
DROP TRIGGER IF EXISTS sync_rev_ev_contributions_ins ON public.contributions;
DROP TRIGGER IF EXISTS sync_rev_ev_contributions_upd ON public.contributions;
DROP TRIGGER IF EXISTS sync_rev_ev_contributions_del ON public.contributions;
CREATE TRIGGER sync_rev_ev_contributions_ins AFTER INSERT ON public.contributions REFERENCING NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION public.trg_sync_rev_evidence_ins();
CREATE TRIGGER sync_rev_ev_contributions_upd AFTER UPDATE ON public.contributions REFERENCING OLD TABLE AS old_rows NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION public.trg_sync_rev_evidence_upd();
CREATE TRIGGER sync_rev_ev_contributions_del AFTER DELETE ON public.contributions REFERENCING OLD TABLE AS old_rows FOR EACH STATEMENT EXECUTE FUNCTION public.trg_sync_rev_evidence_del();

-- 9. evidence_claims
DROP TRIGGER IF EXISTS sync_rev_ev_claims_ins ON public.evidence_claims;
DROP TRIGGER IF EXISTS sync_rev_ev_claims_upd ON public.evidence_claims;
DROP TRIGGER IF EXISTS sync_rev_ev_claims_del ON public.evidence_claims;
CREATE TRIGGER sync_rev_ev_claims_ins AFTER INSERT ON public.evidence_claims REFERENCING NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION public.trg_sync_rev_evidence_ins();
CREATE TRIGGER sync_rev_ev_claims_upd AFTER UPDATE ON public.evidence_claims REFERENCING OLD TABLE AS old_rows NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION public.trg_sync_rev_evidence_upd();
CREATE TRIGGER sync_rev_ev_claims_del AFTER DELETE ON public.evidence_claims REFERENCING OLD TABLE AS old_rows FOR EACH STATEMENT EXECUTE FUNCTION public.trg_sync_rev_evidence_del();

-- 10. evidence_metrics
DROP TRIGGER IF EXISTS sync_rev_ev_metrics_ins ON public.evidence_metrics;
DROP TRIGGER IF EXISTS sync_rev_ev_metrics_upd ON public.evidence_metrics;
DROP TRIGGER IF EXISTS sync_rev_ev_metrics_del ON public.evidence_metrics;
CREATE TRIGGER sync_rev_ev_metrics_ins AFTER INSERT ON public.evidence_metrics REFERENCING NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION public.trg_sync_rev_evidence_ins();
CREATE TRIGGER sync_rev_ev_metrics_upd AFTER UPDATE ON public.evidence_metrics REFERENCING OLD TABLE AS old_rows NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION public.trg_sync_rev_evidence_upd();
CREATE TRIGGER sync_rev_ev_metrics_del AFTER DELETE ON public.evidence_metrics REFERENCING OLD TABLE AS old_rows FOR EACH STATEMENT EXECUTE FUNCTION public.trg_sync_rev_evidence_del();

-- 11. claim_sources
DROP TRIGGER IF EXISTS sync_rev_ev_claim_sources_ins ON public.claim_sources;
DROP TRIGGER IF EXISTS sync_rev_ev_claim_sources_upd ON public.claim_sources;
DROP TRIGGER IF EXISTS sync_rev_ev_claim_sources_del ON public.claim_sources;
CREATE TRIGGER sync_rev_ev_claim_sources_ins AFTER INSERT ON public.claim_sources REFERENCING NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION public.trg_sync_rev_evidence_ins();
CREATE TRIGGER sync_rev_ev_claim_sources_upd AFTER UPDATE ON public.claim_sources REFERENCING OLD TABLE AS old_rows NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION public.trg_sync_rev_evidence_upd();
CREATE TRIGGER sync_rev_ev_claim_sources_del AFTER DELETE ON public.claim_sources REFERENCING OLD TABLE AS old_rows FOR EACH STATEMENT EXECUTE FUNCTION public.trg_sync_rev_evidence_del();

-- 12. evidence_sources
DROP TRIGGER IF EXISTS sync_rev_ev_evidence_sources_ins ON public.evidence_sources;
DROP TRIGGER IF EXISTS sync_rev_ev_evidence_sources_upd ON public.evidence_sources;
DROP TRIGGER IF EXISTS sync_rev_ev_evidence_sources_del ON public.evidence_sources;
CREATE TRIGGER sync_rev_ev_evidence_sources_ins AFTER INSERT ON public.evidence_sources REFERENCING NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION public.trg_sync_rev_evidence_ins();
CREATE TRIGGER sync_rev_ev_evidence_sources_upd AFTER UPDATE ON public.evidence_sources REFERENCING OLD TABLE AS old_rows NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION public.trg_sync_rev_evidence_upd();
CREATE TRIGGER sync_rev_ev_evidence_sources_del AFTER DELETE ON public.evidence_sources REFERENCING OLD TABLE AS old_rows FOR EACH STATEMENT EXECUTE FUNCTION public.trg_sync_rev_evidence_del();

-- 13. contribution_skills
DROP TRIGGER IF EXISTS sync_rev_ev_contrib_skills_ins ON public.contribution_skills;
DROP TRIGGER IF EXISTS sync_rev_ev_contrib_skills_upd ON public.contribution_skills;
DROP TRIGGER IF EXISTS sync_rev_ev_contrib_skills_del ON public.contribution_skills;
CREATE TRIGGER sync_rev_ev_contrib_skills_ins AFTER INSERT ON public.contribution_skills REFERENCING NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION public.trg_sync_rev_evidence_ins();
CREATE TRIGGER sync_rev_ev_contrib_skills_upd AFTER UPDATE ON public.contribution_skills REFERENCING OLD TABLE AS old_rows NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION public.trg_sync_rev_evidence_upd();
CREATE TRIGGER sync_rev_ev_contrib_skills_del AFTER DELETE ON public.contribution_skills REFERENCING OLD TABLE AS old_rows FOR EACH STATEMENT EXECUTE FUNCTION public.trg_sync_rev_evidence_del();

-- 14. contribution_competencies
DROP TRIGGER IF EXISTS sync_rev_ev_contrib_comp_ins ON public.contribution_competencies;
DROP TRIGGER IF EXISTS sync_rev_ev_contrib_comp_upd ON public.contribution_competencies;
DROP TRIGGER IF EXISTS sync_rev_ev_contrib_comp_del ON public.contribution_competencies;
CREATE TRIGGER sync_rev_ev_contrib_comp_ins AFTER INSERT ON public.contribution_competencies REFERENCING NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION public.trg_sync_rev_evidence_ins();
CREATE TRIGGER sync_rev_ev_contrib_comp_upd AFTER UPDATE ON public.contribution_competencies REFERENCING OLD TABLE AS old_rows NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION public.trg_sync_rev_evidence_upd();
CREATE TRIGGER sync_rev_ev_contrib_comp_del AFTER DELETE ON public.contribution_competencies REFERENCING OLD TABLE AS old_rows FOR EACH STATEMENT EXECUTE FUNCTION public.trg_sync_rev_evidence_del();

-- 15. repositories (disclosure & status changes only; ignores sync heartbeats)
DROP TRIGGER IF EXISTS sync_rev_ev_repositories_ins ON public.repositories;
DROP TRIGGER IF EXISTS sync_rev_ev_repositories_upd ON public.repositories;
DROP TRIGGER IF EXISTS sync_rev_ev_repositories_del ON public.repositories;
CREATE TRIGGER sync_rev_ev_repositories_ins AFTER INSERT ON public.repositories REFERENCING NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION public.trg_sync_rev_evidence_ins();
CREATE TRIGGER sync_rev_ev_repositories_upd AFTER UPDATE ON public.repositories REFERENCING OLD TABLE AS old_rows NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION public.trg_sync_rev_repositories_upd();
CREATE TRIGGER sync_rev_ev_repositories_del AFTER DELETE ON public.repositories REFERENCING OLD TABLE AS old_rows FOR EACH STATEMENT EXECUTE FUNCTION public.trg_sync_rev_evidence_del();
