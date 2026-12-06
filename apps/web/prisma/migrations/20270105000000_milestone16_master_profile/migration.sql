-- Milestone 16: Master Profile and GitHub evidence (additive only).
-- Design: apps/web/docs/m16/02-evidence-architecture.md. Rollback: apps/web/docs/m16/rollback-m16.sql.
-- Adds 13 tables, nullable columns on experiences/master_resumes, and one unique index on resume_accomplishments.
-- Nothing is dropped, rewritten or backfilled here; legacy rows are linked by the idempotent
-- lib/profile/backfill.ts reconcile. Requires PostgreSQL 15+ (ON DELETE SET NULL (column)).
-- NOT YET EXECUTED against any database (no PostgreSQL available when written): see docs/m16/HANDOFF.md.

-- AlterTable
ALTER TABLE "experiences" ADD COLUMN     "responsibilities" TEXT[] DEFAULT ARRAY[]::TEXT[],
ADD COLUMN     "status" TEXT,
ADD COLUMN     "team_context" TEXT;

-- AlterTable
ALTER TABLE "master_resumes" ADD COLUMN     "identities" JSONB NOT NULL DEFAULT '[]',
ADD COLUMN     "languages" JSONB NOT NULL DEFAULT '[]';

-- CreateTable
CREATE TABLE "repositories" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "user_id" UUID NOT NULL,
    "connection" TEXT NOT NULL DEFAULT 'default',
    "provider" TEXT NOT NULL DEFAULT 'github',
    "github_repo_id" BIGINT NOT NULL,
    "owner" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "visibility" TEXT NOT NULL,
    "is_fork" BOOLEAN NOT NULL DEFAULT false,
    "is_archived" BOOLEAN NOT NULL DEFAULT false,
    "default_branch" TEXT,
    "selected_branch" TEXT,
    "experience_id" UUID,
    "status" TEXT NOT NULL DEFAULT 'linked',
    "health" TEXT NOT NULL DEFAULT 'ok',
    "health_detail" TEXT,
    "ai_authorization" JSONB NOT NULL DEFAULT '{}',
    "disclosure" TEXT NOT NULL DEFAULT 'undecided',
    "exclude_globs" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "budget" JSONB NOT NULL DEFAULT '{}',
    "sync_interval_minutes" INTEGER,
    "last_attempt_at" TIMESTAMPTZ(3),
    "subsystem_map" JSONB NOT NULL DEFAULT '{}',
    "last_synced_sha" TEXT,
    "last_synced_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "repositories_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "repository_snapshots" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "user_id" UUID NOT NULL,
    "repository_id" UUID NOT NULL,
    "commit_sha" TEXT NOT NULL,
    "branch" TEXT NOT NULL,
    "tree_hash" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'complete',
    "limitations" JSONB NOT NULL DEFAULT '[]',
    "stats" JSONB NOT NULL DEFAULT '{}',
    "index" JSONB NOT NULL DEFAULT '{}',
    "inventory" JSONB NOT NULL,
    "manifests" JSONB NOT NULL DEFAULT '{}',
    "pipeline_version" INTEGER NOT NULL,
    "analyzed_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "repository_snapshots_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "repository_subsystems" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "user_id" UUID NOT NULL,
    "repository_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "paths" TEXT[],
    "content_hash" TEXT NOT NULL,
    "deterministic" JSONB NOT NULL DEFAULT '{}',
    "analysis" JSONB,
    "analysis_key" TEXT,
    "state" TEXT NOT NULL DEFAULT 'current',
    "first_seen_sha" TEXT NOT NULL,
    "last_seen_sha" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "repository_subsystems_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "repository_sync_jobs" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "user_id" UUID NOT NULL,
    "repository_id" UUID NOT NULL,
    "kind" TEXT NOT NULL,
    "trigger" TEXT NOT NULL DEFAULT 'manual',
    "branch" TEXT,
    "run_after" TIMESTAMPTZ(3),
    "progress" JSONB NOT NULL DEFAULT '{}',
    "params" JSONB NOT NULL DEFAULT '{}',
    "status" TEXT NOT NULL DEFAULT 'queued',
    "from_sha" TEXT,
    "to_sha" TEXT,
    "idempotency_key" TEXT NOT NULL,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "lease_owner" TEXT,
    "lease_expires_at" TIMESTAMPTZ(3),
    "cancel_requested" BOOLEAN NOT NULL DEFAULT false,
    "usage" JSONB NOT NULL DEFAULT '{}',
    "error" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "started_at" TIMESTAMPTZ(3),
    "finished_at" TIMESTAMPTZ(3),
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "repository_sync_jobs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "repository_analyses" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "user_id" UUID NOT NULL,
    "repository_id" UUID NOT NULL,
    "commit_sha" TEXT NOT NULL,
    "level" TEXT NOT NULL,
    "subsystem" TEXT,
    "cache_key" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "model" TEXT NOT NULL,
    "prompt_version" INTEGER NOT NULL,
    "schema_version" INTEGER NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'valid',
    "result" JSONB NOT NULL,
    "usage" JSONB NOT NULL DEFAULT '{}',
    "invalidated_reason" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "invalidated_at" TIMESTAMPTZ(3),

    CONSTRAINT "repository_analyses_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "evidence_sources" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "user_id" UUID NOT NULL,
    "kind" TEXT NOT NULL,
    "repository_id" UUID,
    "commit_sha" TEXT,
    "path" TEXT,
    "line_start" INTEGER,
    "line_end" INTEGER,
    "symbol" TEXT,
    "content_hash" TEXT NOT NULL,
    "locator" JSONB NOT NULL DEFAULT '{}',
    "trust" TEXT NOT NULL,
    "source_key" TEXT NOT NULL,
    "captured_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "evidence_sources_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "contributions" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "user_id" UUID NOT NULL,
    "experience_id" UUID NOT NULL,
    "repository_id" UUID,
    "subsystem_id" UUID,
    "legacy_accomplishment_id" UUID,
    "title" TEXT NOT NULL,
    "detail" JSONB NOT NULL DEFAULT '{}',
    "implementation_status" TEXT NOT NULL DEFAULT 'unknown',
    "ownership" TEXT NOT NULL DEFAULT 'unverified_inferred',
    "ownership_basis" TEXT,
    "involvement" TEXT NOT NULL DEFAULT 'unknown',
    "disclosure" TEXT NOT NULL DEFAULT 'public',
    "state" TEXT NOT NULL DEFAULT 'needs_review',
    "origin" TEXT NOT NULL,
    "canonical_text" TEXT,
    "enriched" BOOLEAN NOT NULL DEFAULT false,
    "proposal_key" TEXT,
    "source_status" TEXT NOT NULL DEFAULT 'current',
    "owner_edited_at" TIMESTAMPTZ(3),
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "contributions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "evidence_claims" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "user_id" UUID NOT NULL,
    "contribution_id" UUID NOT NULL,
    "claim_type" TEXT NOT NULL,
    "statement" TEXT NOT NULL,
    "statement_hash" TEXT NOT NULL,
    "structured" JSONB NOT NULL DEFAULT '{}',
    "verification" TEXT NOT NULL DEFAULT 'needs_review',
    "verified_by" TEXT,
    "extraction_confidence" DOUBLE PRECISION,
    "limitations" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "supersedes_id" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "evidence_claims_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "evidence_metrics" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "user_id" UUID NOT NULL,
    "claim_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "unit" TEXT NOT NULL DEFAULT '',
    "baseline_low" DOUBLE PRECISION,
    "baseline_high" DOUBLE PRECISION,
    "result_low" DOUBLE PRECISION,
    "result_high" DOUBLE PRECISION,
    "qualifier" TEXT NOT NULL DEFAULT 'exact',
    "original_text" TEXT NOT NULL,
    "context" TEXT,
    "methodology" TEXT,
    "derived" JSONB,
    "attribution" TEXT NOT NULL DEFAULT 'unknown',
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "evidence_metrics_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "claim_sources" (
    "user_id" UUID NOT NULL,
    "claim_id" UUID NOT NULL,
    "source_id" UUID NOT NULL,
    "role" TEXT NOT NULL DEFAULT 'supports',

    CONSTRAINT "claim_sources_pkey" PRIMARY KEY ("claim_id","source_id","role")
);

-- CreateTable
CREATE TABLE "contribution_skills" (
    "user_id" UUID NOT NULL,
    "contribution_id" UUID NOT NULL,
    "skill_id" TEXT NOT NULL,
    "role" TEXT NOT NULL DEFAULT 'tool',
    "level" TEXT NOT NULL DEFAULT 'direct',

    CONSTRAINT "contribution_skills_pkey" PRIMARY KEY ("contribution_id","skill_id")
);

-- CreateTable
CREATE TABLE "competencies" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "category" TEXT NOT NULL,
    "description" TEXT NOT NULL DEFAULT '',
    "parent_id" TEXT,

    CONSTRAINT "competencies_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "contribution_competencies" (
    "user_id" UUID NOT NULL,
    "contribution_id" UUID NOT NULL,
    "competency_id" TEXT NOT NULL,
    "level" TEXT NOT NULL DEFAULT 'inferred',
    "claim_id" UUID,

    CONSTRAINT "contribution_competencies_pkey" PRIMARY KEY ("contribution_id","competency_id")
);

-- CreateTable
CREATE TABLE "evidence_events" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "user_id" UUID NOT NULL,
    "entity_type" TEXT NOT NULL,
    "entity_id" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "from_state" TEXT,
    "to_state" TEXT,
    "actor" TEXT NOT NULL,
    "diff" JSONB,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "evidence_events_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "repositories_user_id_status_idx" ON "repositories"("user_id", "status");

-- CreateIndex
CREATE UNIQUE INDEX "repositories_id_owner_key" ON "repositories"("id", "user_id");

-- CreateIndex
CREATE UNIQUE INDEX "repositories_owner_github_key" ON "repositories"("user_id", "github_repo_id");

-- CreateIndex
CREATE UNIQUE INDEX "repository_snapshots_commit_key" ON "repository_snapshots"("repository_id", "commit_sha", "pipeline_version");

-- CreateIndex
CREATE INDEX "repository_subsystems_repository_id_state_idx" ON "repository_subsystems"("repository_id", "state");

-- CreateIndex
CREATE UNIQUE INDEX "repository_subsystems_id_owner_key" ON "repository_subsystems"("id", "user_id");

-- CreateIndex
CREATE UNIQUE INDEX "repository_subsystems_name_key" ON "repository_subsystems"("repository_id", "name");

-- CreateIndex
CREATE UNIQUE INDEX "repository_sync_jobs_idempotency_key" ON "repository_sync_jobs"("repository_id", "idempotency_key");

-- CreateIndex
CREATE UNIQUE INDEX "evidence_sources_id_owner_key" ON "evidence_sources"("id", "user_id");

-- CreateIndex
CREATE UNIQUE INDEX "evidence_sources_key" ON "evidence_sources"("user_id", "source_key");

-- CreateIndex
CREATE UNIQUE INDEX "contributions_legacy_key" ON "contributions"("legacy_accomplishment_id");

-- CreateIndex
CREATE UNIQUE INDEX "repository_analyses_key" ON "repository_analyses"("user_id", "repository_id", "cache_key");

-- CreateIndex
CREATE INDEX "repository_analyses_lookup_idx" ON "repository_analyses"("repository_id", "level", "subsystem", "status");

-- CreateIndex (idempotent materialisation of proposals; NULL for legacy and owner-entered rows)
CREATE UNIQUE INDEX "contributions_proposal_key" ON "contributions"("user_id", "proposal_key") WHERE "proposal_key" IS NOT NULL;

-- CreateIndex
CREATE INDEX "contributions_user_id_experience_id_state_idx" ON "contributions"("user_id", "experience_id", "state");

-- CreateIndex
CREATE UNIQUE INDEX "contributions_id_owner_key" ON "contributions"("id", "user_id");

-- CreateIndex
CREATE UNIQUE INDEX "contributions_legacy_owner_key" ON "contributions"("legacy_accomplishment_id", "user_id");

-- CreateIndex
CREATE INDEX "evidence_claims_contribution_id_verification_idx" ON "evidence_claims"("contribution_id", "verification");

-- CreateIndex
CREATE UNIQUE INDEX "evidence_claims_id_owner_key" ON "evidence_claims"("id", "user_id");

-- CreateIndex
CREATE UNIQUE INDEX "evidence_claims_statement_key" ON "evidence_claims"("contribution_id", "statement_hash");

-- CreateIndex
CREATE INDEX "evidence_metrics_claim_id_idx" ON "evidence_metrics"("claim_id");

-- CreateIndex
CREATE INDEX "claim_sources_source_id_idx" ON "claim_sources"("source_id");

-- CreateIndex
CREATE INDEX "contribution_skills_skill_id_idx" ON "contribution_skills"("skill_id");

-- CreateIndex
CREATE INDEX "contribution_competencies_competency_id_idx" ON "contribution_competencies"("competency_id");

-- CreateIndex
CREATE INDEX "evidence_events_entity_idx" ON "evidence_events"("user_id", "entity_type", "entity_id", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "resume_accomplishments_id_owner_key" ON "resume_accomplishments"("id", "user_id");

-- AddForeignKey
ALTER TABLE "repositories" ADD CONSTRAINT "repositories_user_fkey" FOREIGN KEY ("user_id") REFERENCES "app_users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "repositories" ADD CONSTRAINT "repositories_experience_fkey" FOREIGN KEY ("experience_id", "user_id") REFERENCES "experiences"("id", "user_id") ON DELETE SET NULL ("experience_id") ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "repository_snapshots" ADD CONSTRAINT "repository_snapshots_repository_fkey" FOREIGN KEY ("repository_id", "user_id") REFERENCES "repositories"("id", "user_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "repository_subsystems" ADD CONSTRAINT "repository_subsystems_repository_fkey" FOREIGN KEY ("repository_id", "user_id") REFERENCES "repositories"("id", "user_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "repository_analyses" ADD CONSTRAINT "repository_analyses_repository_fkey" FOREIGN KEY ("repository_id", "user_id") REFERENCES "repositories"("id", "user_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "repository_sync_jobs" ADD CONSTRAINT "repository_sync_jobs_repository_fkey" FOREIGN KEY ("repository_id", "user_id") REFERENCES "repositories"("id", "user_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "evidence_sources" ADD CONSTRAINT "evidence_sources_user_fkey" FOREIGN KEY ("user_id") REFERENCES "app_users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "evidence_sources" ADD CONSTRAINT "evidence_sources_repository_fkey" FOREIGN KEY ("repository_id", "user_id") REFERENCES "repositories"("id", "user_id") ON DELETE SET NULL ("repository_id") ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "contributions" ADD CONSTRAINT "contributions_user_fkey" FOREIGN KEY ("user_id") REFERENCES "app_users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "contributions" ADD CONSTRAINT "contributions_experience_fkey" FOREIGN KEY ("experience_id", "user_id") REFERENCES "experiences"("id", "user_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "contributions" ADD CONSTRAINT "contributions_repository_fkey" FOREIGN KEY ("repository_id", "user_id") REFERENCES "repositories"("id", "user_id") ON DELETE SET NULL ("repository_id") ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "contributions" ADD CONSTRAINT "contributions_subsystem_fkey" FOREIGN KEY ("subsystem_id", "user_id") REFERENCES "repository_subsystems"("id", "user_id") ON DELETE SET NULL ("subsystem_id") ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "contributions" ADD CONSTRAINT "contributions_legacy_fkey" FOREIGN KEY ("legacy_accomplishment_id", "user_id") REFERENCES "resume_accomplishments"("id", "user_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "evidence_claims" ADD CONSTRAINT "evidence_claims_contribution_fkey" FOREIGN KEY ("contribution_id", "user_id") REFERENCES "contributions"("id", "user_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "evidence_metrics" ADD CONSTRAINT "evidence_metrics_claim_fkey" FOREIGN KEY ("claim_id", "user_id") REFERENCES "evidence_claims"("id", "user_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "claim_sources" ADD CONSTRAINT "claim_sources_claim_fkey" FOREIGN KEY ("claim_id", "user_id") REFERENCES "evidence_claims"("id", "user_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "claim_sources" ADD CONSTRAINT "claim_sources_source_fkey" FOREIGN KEY ("source_id", "user_id") REFERENCES "evidence_sources"("id", "user_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "contribution_skills" ADD CONSTRAINT "contribution_skills_contribution_fkey" FOREIGN KEY ("contribution_id", "user_id") REFERENCES "contributions"("id", "user_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "contribution_skills" ADD CONSTRAINT "contribution_skills_skill_fkey" FOREIGN KEY ("skill_id") REFERENCES "skills"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "competencies" ADD CONSTRAINT "competencies_parent_fkey" FOREIGN KEY ("parent_id") REFERENCES "competencies"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "contribution_competencies" ADD CONSTRAINT "contribution_competencies_contribution_fkey" FOREIGN KEY ("contribution_id", "user_id") REFERENCES "contributions"("id", "user_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "contribution_competencies" ADD CONSTRAINT "contribution_competencies_competency_fkey" FOREIGN KEY ("competency_id") REFERENCES "competencies"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "evidence_events" ADD CONSTRAINT "evidence_events_user_fkey" FOREIGN KEY ("user_id") REFERENCES "app_users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- ---------------------------------------------------------------------------
-- Hand-written part (Prisma cannot express these)
-- ---------------------------------------------------------------------------

-- 1. Vocabulary and integrity constraints (TEXT + CHECK, as elsewhere in this schema).
ALTER TABLE "experiences" ADD CONSTRAINT "experiences_status_check" CHECK ("status" IS NULL OR "status" IN ('active', 'completed', 'paused', 'abandoned', 'planned'));
ALTER TABLE "master_resumes" ADD CONSTRAINT "master_resumes_languages_array" CHECK (jsonb_typeof("languages") = 'array');
ALTER TABLE "master_resumes" ADD CONSTRAINT "master_resumes_identities_array" CHECK (jsonb_typeof("identities") = 'array');

ALTER TABLE "repositories" ADD CONSTRAINT "repositories_provider_check" CHECK ("provider" IN ('github'));
ALTER TABLE "repositories" ADD CONSTRAINT "repositories_visibility_check" CHECK ("visibility" IN ('public', 'private', 'internal'));
ALTER TABLE "repositories" ADD CONSTRAINT "repositories_status_check" CHECK ("status" IN ('linked', 'paused', 'excluded', 'disconnected'));
ALTER TABLE "repositories" ADD CONSTRAINT "repositories_health_check" CHECK ("health" IN ('ok', 'auth_failed', 'rate_limited', 'not_found', 'access_revoked', 'error'));
ALTER TABLE "repositories" ADD CONSTRAINT "repositories_disclosure_check" CHECK ("disclosure" IN ('undecided', 'allowed', 'denied'));
ALTER TABLE "repositories" ADD CONSTRAINT "repositories_github_id_check" CHECK ("github_repo_id" > 0);
ALTER TABLE "repositories" ADD CONSTRAINT "repositories_ai_authorization_object" CHECK (jsonb_typeof("ai_authorization") = 'object');

ALTER TABLE "repository_subsystems" ADD CONSTRAINT "repository_subsystems_state_check" CHECK ("state" IN ('current', 'stale', 'removed'));
ALTER TABLE "repository_snapshots" ADD CONSTRAINT "repository_snapshots_status_check" CHECK ("status" IN ('complete', 'partial'));
ALTER TABLE "repository_snapshots" ADD CONSTRAINT "repository_snapshots_commit_sha_check" CHECK ("commit_sha" ~ '^[0-9a-f]{40}$');
ALTER TABLE "repositories" ADD CONSTRAINT "repositories_sync_interval_check" CHECK ("sync_interval_minutes" IS NULL OR "sync_interval_minutes" BETWEEN 15 AND 10080);
ALTER TABLE "repository_sync_jobs" ADD CONSTRAINT "repository_sync_jobs_trigger_check" CHECK ("trigger" IN ('manual', 'scheduled'));
ALTER TABLE "repository_sync_jobs" ADD CONSTRAINT "repository_sync_jobs_kind_check" CHECK ("kind" IN ('index', 'analyze', 'sync'));
ALTER TABLE "repository_sync_jobs" ADD CONSTRAINT "repository_sync_jobs_status_check" CHECK ("status" IN ('queued', 'running', 'succeeded', 'failed', 'cancelled'));

ALTER TABLE "evidence_sources" ADD CONSTRAINT "evidence_sources_kind_check" CHECK ("kind" IN ('resume', 'owner_statement', 'repo', 'commit', 'pull_request', 'file', 'doc', 'test_result', 'benchmark', 'upload'));
ALTER TABLE "evidence_sources" ADD CONSTRAINT "evidence_sources_trust_check" CHECK ("trust" IN ('owner_entered', 'owner_confirmed', 'deterministic', 'ai_extracted'));
ALTER TABLE "evidence_sources" ADD CONSTRAINT "evidence_sources_commit_sha_check" CHECK ("commit_sha" IS NULL OR "commit_sha" ~ '^[0-9a-f]{40}$');
ALTER TABLE "evidence_sources" ADD CONSTRAINT "evidence_sources_pinned_check" CHECK ("kind" NOT IN ('commit', 'file') OR "commit_sha" IS NOT NULL);
ALTER TABLE "evidence_sources" ADD CONSTRAINT "evidence_sources_lines_check" CHECK ("line_end" IS NULL OR "line_start" IS NULL OR "line_end" >= "line_start");

ALTER TABLE "contributions" ADD CONSTRAINT "contributions_status_check" CHECK ("implementation_status" IN ('implemented', 'tested', 'experimental', 'planned', 'abandoned', 'unknown'));
ALTER TABLE "contributions" ADD CONSTRAINT "contributions_ownership_check" CHECK ("ownership" IN ('owner_confirmed', 'authored', 'reviewed_maintained', 'team', 'repo_capability', 'unverified_inferred'));
ALTER TABLE "contributions" ADD CONSTRAINT "contributions_involvement_check" CHECK ("involvement" IN ('led', 'implemented', 'designed', 'integrated', 'tested', 'audited', 'reviewed', 'maintained', 'collaborated', 'unknown'));
ALTER TABLE "contributions" ADD CONSTRAINT "contributions_disclosure_check" CHECK ("disclosure" IN ('public', 'confidential', 'redacted'));
ALTER TABLE "contributions" ADD CONSTRAINT "contributions_state_check" CHECK ("state" IN ('extracted', 'needs_review', 'approved', 'rejected', 'superseded', 'stale'));
ALTER TABLE "contributions" ADD CONSTRAINT "contributions_origin_check" CHECK ("origin" IN ('owner_entered', 'owner_imported', 'github_deterministic', 'ai_extracted'));
ALTER TABLE "contributions" ADD CONSTRAINT "contributions_version_check" CHECK ("version" >= 1);
ALTER TABLE "contributions" ADD CONSTRAINT "contributions_source_status_check" CHECK ("source_status" IN ('current', 'changed', 'removed'));
ALTER TABLE "repository_analyses" ADD CONSTRAINT "repository_analyses_level_check" CHECK ("level" IN ('repository', 'subsystem'));
ALTER TABLE "repository_analyses" ADD CONSTRAINT "repository_analyses_status_check" CHECK ("status" IN ('valid', 'invalidated'));
ALTER TABLE "repository_analyses" ADD CONSTRAINT "repository_analyses_commit_check" CHECK ("commit_sha" ~ '^[0-9a-f]{40}$');
ALTER TABLE "contributions" ADD CONSTRAINT "contributions_detail_object" CHECK (jsonb_typeof("detail") = 'object');

ALTER TABLE "evidence_claims" ADD CONSTRAINT "evidence_claims_type_check" CHECK ("claim_type" IN ('action', 'mechanism', 'technology', 'outcome', 'validation', 'ownership', 'status', 'context'));
ALTER TABLE "evidence_claims" ADD CONSTRAINT "evidence_claims_verification_check" CHECK ("verification" IN ('extracted', 'needs_review', 'approved', 'rejected', 'superseded', 'stale'));
ALTER TABLE "evidence_claims" ADD CONSTRAINT "evidence_claims_verified_by_check" CHECK ("verified_by" IS NULL OR "verified_by" IN ('owner', 'owner_legacy', 'deterministic'));
-- A claim can only be approved with a recorded verifier: model confidence alone never approves anything.
ALTER TABLE "evidence_claims" ADD CONSTRAINT "evidence_claims_approved_needs_verifier" CHECK ("verification" <> 'approved' OR "verified_by" IS NOT NULL);
ALTER TABLE "evidence_claims" ADD CONSTRAINT "evidence_claims_confidence_check" CHECK ("extraction_confidence" IS NULL OR ("extraction_confidence" >= 0 AND "extraction_confidence" <= 1));

ALTER TABLE "evidence_metrics" ADD CONSTRAINT "evidence_metrics_qualifier_check" CHECK ("qualifier" IN ('exact', 'approx', 'at_least', 'at_most', 'range'));
ALTER TABLE "evidence_metrics" ADD CONSTRAINT "evidence_metrics_attribution_check" CHECK ("attribution" IN ('personal', 'team', 'unknown'));
ALTER TABLE "evidence_metrics" ADD CONSTRAINT "evidence_metrics_original_text_check" CHECK (length(btrim("original_text")) > 0);
ALTER TABLE "evidence_metrics" ADD CONSTRAINT "evidence_metrics_baseline_order" CHECK ("baseline_low" IS NULL OR "baseline_high" IS NULL OR "baseline_low" <= "baseline_high");
ALTER TABLE "evidence_metrics" ADD CONSTRAINT "evidence_metrics_result_order" CHECK ("result_low" IS NULL OR "result_high" IS NULL OR "result_low" <= "result_high");

ALTER TABLE "claim_sources" ADD CONSTRAINT "claim_sources_role_check" CHECK ("role" IN ('supports', 'contradicts', 'context'));
ALTER TABLE "contribution_skills" ADD CONSTRAINT "contribution_skills_role_check" CHECK ("role" IN ('language', 'framework', 'library', 'tool', 'hardware', 'platform', 'protocol'));
ALTER TABLE "contribution_skills" ADD CONSTRAINT "contribution_skills_level_check" CHECK ("level" IN ('direct', 'exposure'));
ALTER TABLE "contribution_competencies" ADD CONSTRAINT "contribution_competencies_level_check" CHECK ("level" IN ('direct', 'transferable', 'exposure', 'inferred'));
ALTER TABLE "evidence_events" ADD CONSTRAINT "evidence_events_entity_check" CHECK ("entity_type" IN ('contribution', 'claim', 'repository', 'identity'));
ALTER TABLE "evidence_events" ADD CONSTRAINT "evidence_events_actor_check" CHECK ("actor" IN ('owner', 'system', 'ai'));

-- 2. Partial and supporting indexes.
-- Owner review queue (small: only unreviewed claims).
CREATE INDEX "evidence_claims_review_idx" ON "evidence_claims" ("user_id", "created_at") WHERE "verification" = 'needs_review';
-- Worker claiming, same shape as workflow_runs_task_queue_idx.
CREATE INDEX "repository_sync_jobs_queue_idx" ON "repository_sync_jobs" ("status", "trigger", "created_at") WHERE "status" IN ('queued', 'running');
-- At most one active job per repository: concurrent sync requests collapse into one.
CREATE UNIQUE INDEX "repository_sync_jobs_one_active_key" ON "repository_sync_jobs" ("repository_id", "kind") WHERE "status" IN ('queued', 'running');
-- Foreign-key lookup indexes for the nullable links (cascade and SET NULL scans).
CREATE INDEX "repositories_experience_idx" ON "repositories" ("experience_id") WHERE "experience_id" IS NOT NULL;
CREATE INDEX "contributions_repository_idx" ON "contributions" ("repository_id") WHERE "repository_id" IS NOT NULL;
CREATE INDEX "contributions_subsystem_idx" ON "contributions" ("subsystem_id") WHERE "subsystem_id" IS NOT NULL;
CREATE INDEX "evidence_sources_repository_idx" ON "evidence_sources" ("repository_id") WHERE "repository_id" IS NOT NULL;

-- 3. Append-only protection: provenance rows and the history log cannot be edited (deletes still cascade with the owner).
CREATE FUNCTION "m16_reject_update"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION '% rows are append-only', TG_TABLE_NAME USING ERRCODE = 'restrict_violation';
END $$;
CREATE TRIGGER "evidence_sources_append_only" BEFORE UPDATE ON "evidence_sources"
  FOR EACH ROW WHEN (
    OLD."user_id" IS DISTINCT FROM NEW."user_id" OR OLD."kind" IS DISTINCT FROM NEW."kind" OR (OLD."repository_id" IS DISTINCT FROM NEW."repository_id" AND NEW."repository_id" IS NOT NULL)
    OR OLD."commit_sha" IS DISTINCT FROM NEW."commit_sha" OR OLD."path" IS DISTINCT FROM NEW."path" OR OLD."line_start" IS DISTINCT FROM NEW."line_start"
    OR OLD."line_end" IS DISTINCT FROM NEW."line_end" OR OLD."symbol" IS DISTINCT FROM NEW."symbol" OR OLD."content_hash" IS DISTINCT FROM NEW."content_hash"
    OR OLD."locator" IS DISTINCT FROM NEW."locator" OR OLD."trust" IS DISTINCT FROM NEW."trust" OR OLD."source_key" IS DISTINCT FROM NEW."source_key"
  ) EXECUTE FUNCTION "m16_reject_update"();
CREATE TRIGGER "evidence_events_append_only" BEFORE UPDATE ON "evidence_events" FOR EACH ROW EXECUTE FUNCTION "m16_reject_update"();

-- 4. Row security. Same posture as every application table (RLS on, no browser-role grants), PLUS owner-isolation
-- policies keyed on a per-transaction setting. IMPORTANT: roles that own the tables or have BYPASSRLS (the
-- application, worker and test connections today) are NOT bound by these policies. Effective isolation for those
-- connections comes from the composite (id, user_id) foreign keys above and the user_id predicates in application
-- code. The policies bind any future least-privilege role. See docs/m16/DB_ROLES_AND_RLS.md.
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'repositories', 'repository_snapshots', 'repository_subsystems', 'repository_sync_jobs', 'repository_analyses', 'evidence_sources', 'contributions',
    'evidence_claims', 'evidence_metrics', 'claim_sources', 'contribution_skills', 'contribution_competencies', 'evidence_events', 'competencies'
  ] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN EXECUTE format('REVOKE ALL ON public.%I FROM anon', t); END IF;
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN EXECUTE format('REVOKE ALL ON public.%I FROM authenticated', t); END IF;
    IF t = 'competencies' THEN
      EXECUTE format('CREATE POLICY %I ON public.%I FOR SELECT USING (true)', t || '_read', t);
    ELSE
      EXECUTE format(
        'CREATE POLICY %I ON public.%I FOR ALL USING ("user_id" = NULLIF(current_setting(''app.user_id'', true), '''')::uuid) WITH CHECK ("user_id" = NULLIF(current_setting(''app.user_id'', true), '''')::uuid)',
        t || '_owner_isolation', t);
    END IF;
  END LOOP;
END $$;

-- 5. Competency catalogue (mirrors lib/profile/competencies.ts; checked by a test).
INSERT INTO "competencies" ("id", "name", "category", "description", "parent_id") VALUES
  ('embedded-systems', 'Embedded systems development', 'embedded', '', NULL),
  ('real-time-scheduling', 'Real-time scheduling', 'embedded', '', 'embedded-systems'),
  ('hardware-integration', 'Hardware integration', 'embedded', '', 'embedded-systems'),
  ('sensor-acquisition', 'Sensor data acquisition', 'embedded', '', 'embedded-systems'),
  ('state-estimation', 'State estimation and filtering', 'embedded', '', NULL),
  ('control-systems', 'Control systems', 'embedded', '', NULL),
  ('communication-protocols', 'Communication protocol implementation', 'embedded', '', NULL),
  ('firmware-update', 'Firmware update and bootloaders', 'embedded', '', 'embedded-systems'),
  ('concurrent-architecture', 'Concurrent software architecture', 'systems', '', NULL),
  ('fault-tolerance', 'Fault detection and tolerance', 'systems', '', NULL),
  ('persistent-state', 'Persistent state management', 'systems', '', NULL),
  ('messaging-pubsub', 'Publish-subscribe and message-passing design', 'systems', '', NULL),
  ('operating-systems', 'Operating systems internals', 'systems', '', NULL),
  ('memory-optimization', 'Memory optimization', 'performance', '', NULL),
  ('performance-optimization', 'Performance optimization', 'performance', '', NULL),
  ('profiling-benchmarking', 'Profiling and benchmarking', 'performance', '', NULL),
  ('distributed-systems', 'Distributed systems', 'systems', '', NULL),
  ('scalability', 'Scalable system design', 'systems', '', 'distributed-systems'),
  ('reliability-engineering', 'Reliability engineering and operations', 'operations', '', NULL),
  ('observability', 'Observability and monitoring', 'operations', '', NULL),
  ('api-design', 'API design', 'backend', '', NULL),
  ('backend-development', 'Backend service development', 'backend', '', NULL),
  ('database-design', 'Database design and querying', 'backend', '', NULL),
  ('data-modeling', 'Data modeling', 'data', '', NULL),
  ('data-pipelines', 'Data pipeline engineering', 'data', '', NULL),
  ('etl-processing', 'ETL and batch processing', 'data', '', 'data-pipelines'),
  ('stream-processing', 'Stream processing', 'data', '', 'data-pipelines'),
  ('analytics-reporting', 'Analytics and reporting', 'data', '', NULL),
  ('ml-model-development', 'Machine learning model development', 'ml', '', NULL),
  ('feature-engineering', 'Feature engineering', 'ml', '', NULL),
  ('model-deployment', 'Model deployment and serving', 'ml', '', NULL),
  ('computer-vision', 'Computer vision', 'ml', '', NULL),
  ('web-frontend', 'Web front-end development', 'frontend', '', NULL),
  ('full-stack-development', 'Full-stack application development', 'frontend', '', NULL),
  ('mobile-development', 'Mobile application development', 'frontend', '', NULL),
  ('ci-cd', 'CI/CD pipelines', 'devops', '', NULL),
  ('infrastructure-as-code', 'Infrastructure as code', 'devops', '', NULL),
  ('containerization', 'Containerization and orchestration', 'devops', '', NULL),
  ('cloud-architecture', 'Cloud architecture', 'devops', '', NULL),
  ('networking', 'Networking', 'systems', '', NULL),
  ('security-engineering', 'Security engineering', 'security', '', NULL),
  ('secure-coding', 'Secure coding', 'security', '', 'security-engineering'),
  ('cryptography', 'Applied cryptography', 'security', '', 'security-engineering'),
  ('automated-testing', 'Automated testing', 'quality', '', NULL),
  ('hardware-in-the-loop', 'Hardware-in-the-loop testing', 'quality', '', 'automated-testing'),
  ('simulation', 'Simulation and modeling', 'quality', '', NULL),
  ('debugging-diagnostics', 'Debugging and diagnostics', 'quality', '', NULL),
  ('algorithms-data-structures', 'Algorithms and data structures', 'foundations', '', NULL),
  ('robotics', 'Robotics software', 'embedded', '', NULL),
  ('technical-leadership', 'Technical leadership', 'collaboration', '', NULL),
  ('code-review', 'Code review', 'collaboration', '', NULL),
  ('technical-documentation', 'Technical documentation', 'collaboration', '', NULL)
ON CONFLICT ("id") DO NOTHING;
