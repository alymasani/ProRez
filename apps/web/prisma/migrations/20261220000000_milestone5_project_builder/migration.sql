-- Milestone 5: AI Portfolio Project Builder. Additive only (docs/MILESTONE_5_ARCHITECTURE.md).

CREATE TABLE "project_builds" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "user_id" UUID NOT NULL,
  "job_id" TEXT,
  "title" TEXT NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'draft',
  "tier" TEXT NOT NULL DEFAULT 'advanced',
  "constraints" JSONB NOT NULL DEFAULT '{}',
  "gap_analysis_id" UUID,
  "selected_proposal_id" UUID,
  "current_blueprint_id" UUID,
  "version" INTEGER NOT NULL DEFAULT 1,
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "project_builds_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "project_builds_user_fkey" FOREIGN KEY ("user_id") REFERENCES "app_users"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "project_builds_job_fkey" FOREIGN KEY ("job_id") REFERENCES "job_postings"("id") ON DELETE SET NULL ON UPDATE CASCADE,
  CONSTRAINT "project_builds_status" CHECK ("status" IN ('draft','analyzed','proposals_ready','proposal_selected','blueprint_ready','awaiting_approval','approved','queued','preparing_workspace','implementing','testing','repairing','awaiting_review','completed','failed','cancelled')),
  CONSTRAINT "project_builds_tier" CHECK ("tier" IN ('standard','advanced','flagship')),
  CONSTRAINT "project_builds_title" CHECK (btrim("title") <> '' AND char_length("title") <= 200)
);
CREATE INDEX "project_builds_user_updated_idx" ON "project_builds" ("user_id", "updated_at" DESC);
CREATE INDEX "project_builds_job_idx" ON "project_builds" ("job_id");

CREATE TABLE "project_gap_analyses" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "user_id" UUID NOT NULL,
  "job_id" TEXT NOT NULL,
  "job_hash" TEXT NOT NULL,
  "job_version" INTEGER NOT NULL,
  "profile_version" INTEGER NOT NULL,
  "evidence_hash" TEXT NOT NULL,
  "analysis_version" INTEGER NOT NULL,
  "provider" TEXT NOT NULL DEFAULT 'deterministic',
  "model" TEXT,
  "result" JSONB NOT NULL,
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "project_gap_analyses_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "project_gap_analyses_user_fkey" FOREIGN KEY ("user_id") REFERENCES "app_users"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "project_gap_analyses_job_fkey" FOREIGN KEY ("job_id") REFERENCES "job_postings"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "project_gap_analyses_inputs_key" ON "project_gap_analyses" ("user_id", "job_id", "job_hash", "profile_version", "evidence_hash", "analysis_version");
ALTER TABLE "project_builds" ADD CONSTRAINT "project_builds_gap_fkey" FOREIGN KEY ("gap_analysis_id") REFERENCES "project_gap_analyses"("id") ON DELETE SET NULL ON UPDATE CASCADE;

CREATE TABLE "project_proposals" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "build_id" UUID NOT NULL,
  "user_id" UUID NOT NULL,
  "batch" INTEGER NOT NULL,
  "rank" INTEGER NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'proposed',
  "title" TEXT NOT NULL,
  "content" JSONB NOT NULL,
  "scores" JSONB NOT NULL,
  "total_score" DOUBLE PRECISION NOT NULL,
  "provider" TEXT NOT NULL,
  "model" TEXT,
  "prompt_version" INTEGER NOT NULL,
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "project_proposals_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "project_proposals_build_fkey" FOREIGN KEY ("build_id") REFERENCES "project_builds"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "project_proposals_user_fkey" FOREIGN KEY ("user_id") REFERENCES "app_users"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "project_proposals_status" CHECK ("status" IN ('proposed','selected','rejected','saved'))
);
CREATE UNIQUE INDEX "project_proposals_batch_rank_key" ON "project_proposals" ("build_id", "batch", "rank");
ALTER TABLE "project_builds" ADD CONSTRAINT "project_builds_proposal_fkey" FOREIGN KEY ("selected_proposal_id") REFERENCES "project_proposals"("id") ON DELETE SET NULL ON UPDATE CASCADE;

CREATE TABLE "project_blueprints" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "build_id" UUID NOT NULL,
  "proposal_id" UUID NOT NULL,
  "user_id" UUID NOT NULL,
  "version" INTEGER NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'draft',
  "content" JSONB NOT NULL,
  "content_hash" TEXT NOT NULL,
  "provider" TEXT NOT NULL,
  "model" TEXT,
  "change_note" TEXT NOT NULL DEFAULT '',
  "approval" JSONB,
  "approved_at" TIMESTAMPTZ(3),
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "project_blueprints_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "project_blueprints_build_fkey" FOREIGN KEY ("build_id") REFERENCES "project_builds"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "project_blueprints_proposal_fkey" FOREIGN KEY ("proposal_id") REFERENCES "project_proposals"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "project_blueprints_user_fkey" FOREIGN KEY ("user_id") REFERENCES "app_users"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "project_blueprints_status" CHECK ("status" IN ('draft','approved','superseded')),
  CONSTRAINT "project_blueprints_approved_has_time" CHECK (("status" = 'draft') = ("approved_at" IS NULL) OR "status" = 'superseded')
);
CREATE UNIQUE INDEX "project_blueprints_build_version_key" ON "project_blueprints" ("build_id", "version");
ALTER TABLE "project_builds" ADD CONSTRAINT "project_builds_blueprint_fkey" FOREIGN KEY ("current_blueprint_id") REFERENCES "project_blueprints"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- An approved blueprint is immutable: only approved -> superseded is allowed, content untouched.
CREATE FUNCTION "project_blueprints_immutable"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD."status" IN ('approved', 'superseded') THEN
    IF NEW."content" IS DISTINCT FROM OLD."content" OR NEW."content_hash" IS DISTINCT FROM OLD."content_hash"
       OR NEW."version" IS DISTINCT FROM OLD."version" OR NEW."approval" IS DISTINCT FROM OLD."approval"
       OR NEW."approved_at" IS DISTINCT FROM OLD."approved_at"
       OR NOT (NEW."status" = OLD."status" OR (OLD."status" = 'approved' AND NEW."status" = 'superseded')) THEN
      RAISE EXCEPTION 'approved project blueprints are immutable' USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "project_blueprints_immutable" BEFORE UPDATE ON "project_blueprints"
  FOR EACH ROW EXECUTE FUNCTION "project_blueprints_immutable"();

CREATE TABLE "project_tasks" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "build_id" UUID NOT NULL,
  "user_id" UUID NOT NULL,
  "kind" TEXT NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'queued',
  "payload" JSONB NOT NULL DEFAULT '{}',
  "result" JSONB,
  "error" TEXT,
  "attempts" INTEGER NOT NULL DEFAULT 0,
  "lease_owner" TEXT,
  "lease_expires_at" TIMESTAMPTZ(3),
  "heartbeat_at" TIMESTAMPTZ(3),
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "project_tasks_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "project_tasks_build_fkey" FOREIGN KEY ("build_id") REFERENCES "project_builds"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "project_tasks_user_fkey" FOREIGN KEY ("user_id") REFERENCES "app_users"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "project_tasks_kind" CHECK ("kind" IN ('ideate','blueprint','execute','publish','review')),
  CONSTRAINT "project_tasks_status" CHECK ("status" IN ('queued','running','done','failed','cancelled'))
);
CREATE INDEX "project_tasks_claim_idx" ON "project_tasks" ("status", "created_at");
-- One open task of each kind per build (idempotent enqueue).
CREATE UNIQUE INDEX "project_tasks_open_key" ON "project_tasks" ("build_id", "kind") WHERE "status" IN ('queued', 'running');

CREATE TABLE "project_executions" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "build_id" UUID NOT NULL,
  "blueprint_id" UUID NOT NULL,
  "user_id" UUID NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'queued',
  "agent_provider" TEXT NOT NULL,
  "agent_model" TEXT,
  "workspace_path" TEXT,
  "milestone_index" INTEGER NOT NULL DEFAULT 0,
  "current_milestone" TEXT,
  "attempt" INTEGER NOT NULL DEFAULT 0,
  "repairs" INTEGER NOT NULL DEFAULT 0,
  "verified_commit" TEXT,
  "last_commit" TEXT,
  "cancel_requested_at" TIMESTAMPTZ(3),
  "pause_requested" BOOLEAN NOT NULL DEFAULT false,
  "lease_owner" TEXT,
  "lease_expires_at" TIMESTAMPTZ(3),
  "heartbeat_at" TIMESTAMPTZ(3),
  "usage" JSONB NOT NULL DEFAULT '{}',
  "error" TEXT,
  "started_at" TIMESTAMPTZ(3),
  "finished_at" TIMESTAMPTZ(3),
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "project_executions_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "project_executions_build_fkey" FOREIGN KEY ("build_id") REFERENCES "project_builds"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "project_executions_blueprint_fkey" FOREIGN KEY ("blueprint_id") REFERENCES "project_blueprints"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "project_executions_user_fkey" FOREIGN KEY ("user_id") REFERENCES "app_users"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "project_executions_status" CHECK ("status" IN ('queued','running','paused','cancelling','succeeded','failed','cancelled'))
);
-- At most one active execution per build.
CREATE UNIQUE INDEX "project_executions_active_key" ON "project_executions" ("build_id") WHERE "status" IN ('queued','running','paused','cancelling');
CREATE INDEX "project_executions_claim_idx" ON "project_executions" ("status", "created_at");

CREATE TABLE "project_execution_events" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "execution_id" UUID NOT NULL,
  "at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "level" TEXT NOT NULL DEFAULT 'info',
  "kind" TEXT NOT NULL,
  "milestone" TEXT,
  "message" TEXT NOT NULL,
  "data" JSONB,
  CONSTRAINT "project_execution_events_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "project_execution_events_execution_fkey" FOREIGN KEY ("execution_id") REFERENCES "project_executions"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "project_execution_events_level" CHECK ("level" IN ('info','warn','error'))
);
CREATE INDEX "project_execution_events_execution_idx" ON "project_execution_events" ("execution_id", "at");

CREATE TABLE "project_test_results" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "execution_id" UUID NOT NULL,
  "milestone_key" TEXT NOT NULL,
  "attempt" INTEGER NOT NULL,
  "step" TEXT NOT NULL,
  "command" TEXT NOT NULL,
  "exit_code" INTEGER,
  "timed_out" BOOLEAN NOT NULL DEFAULT false,
  "passed" INTEGER,
  "failed" INTEGER,
  "skipped" INTEGER,
  "duration_ms" INTEGER NOT NULL,
  "output_tail" TEXT NOT NULL DEFAULT '',
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "project_test_results_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "project_test_results_execution_fkey" FOREIGN KEY ("execution_id") REFERENCES "project_executions"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "project_test_results_step" CHECK ("step" IN ('install','build','lint','typecheck','test','benchmark','security','agent'))
);
CREATE INDEX "project_test_results_execution_idx" ON "project_test_results" ("execution_id", "created_at");

CREATE TABLE "project_quality_reviews" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "execution_id" UUID NOT NULL,
  "outcome" TEXT NOT NULL,
  "checks" JSONB NOT NULL,
  "trace" JSONB NOT NULL,
  "findings" JSONB NOT NULL,
  "review_provider" TEXT,
  "review_text" TEXT,
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "project_quality_reviews_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "project_quality_reviews_execution_fkey" FOREIGN KEY ("execution_id") REFERENCES "project_executions"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "project_quality_reviews_outcome" CHECK ("outcome" IN ('passed','passed_with_warnings','needs_repair','failed','awaiting_human_review'))
);
CREATE INDEX "project_quality_reviews_execution_idx" ON "project_quality_reviews" ("execution_id", "created_at");

CREATE TABLE "project_publications" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "build_id" UUID NOT NULL,
  "execution_id" UUID NOT NULL,
  "user_id" UUID NOT NULL,
  "owner" TEXT NOT NULL,
  "repo_name" TEXT NOT NULL,
  "visibility" TEXT NOT NULL DEFAULT 'private',
  "status" TEXT NOT NULL DEFAULT 'awaiting_approval',
  "approved_at" TIMESTAMPTZ(3),
  "approved_commit" TEXT,
  "repo_url" TEXT,
  "pushed_commit" TEXT,
  "error" TEXT,
  "attempts" INTEGER NOT NULL DEFAULT 0,
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "project_publications_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "project_publications_build_fkey" FOREIGN KEY ("build_id") REFERENCES "project_builds"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "project_publications_execution_fkey" FOREIGN KEY ("execution_id") REFERENCES "project_executions"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "project_publications_user_fkey" FOREIGN KEY ("user_id") REFERENCES "app_users"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "project_publications_visibility" CHECK ("visibility" IN ('private','public')),
  CONSTRAINT "project_publications_status" CHECK ("status" IN ('awaiting_approval','approved','publishing','published','failed')),
  CONSTRAINT "project_publications_names" CHECK ("owner" ~ '^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$' AND "repo_name" ~ '^[A-Za-z0-9._-]{1,100}$'),
  CONSTRAINT "project_publications_approved_has_commit" CHECK ("status" = 'awaiting_approval' OR ("approved_at" IS NOT NULL AND "approved_commit" IS NOT NULL))
);
CREATE UNIQUE INDEX "project_publications_build_key" ON "project_publications" ("build_id");

CREATE TABLE "project_ai_usage" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "user_id" UUID NOT NULL,
  "build_id" UUID,
  "purpose" TEXT NOT NULL,
  "provider" TEXT NOT NULL,
  "model" TEXT,
  "input_tokens" INTEGER NOT NULL DEFAULT 0,
  "output_tokens" INTEGER NOT NULL DEFAULT 0,
  "cost_usd" NUMERIC(10, 4) NOT NULL DEFAULT 0,
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "project_ai_usage_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "project_ai_usage_user_fkey" FOREIGN KEY ("user_id") REFERENCES "app_users"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "project_ai_usage_build_fkey" FOREIGN KEY ("build_id") REFERENCES "project_builds"("id") ON DELETE SET NULL ON UPDATE CASCADE
);
CREATE INDEX "project_ai_usage_user_created_idx" ON "project_ai_usage" ("user_id", "created_at");

-- Telegram: a "project published" notification type.
ALTER TABLE "notification_outbox" DROP CONSTRAINT "notification_outbox_type";
ALTER TABLE "notification_outbox" ADD CONSTRAINT "notification_outbox_type" CHECK ("type" IN (
  'job_alert_best', 'job_alert_transferable', 'job_alert_stretch', 'digest_daily', 'digest_weekly', 'test', 'command_reply',
  'project_proposed', 'project_awaiting_approval', 'project_implementation_started', 'project_milestone_completed',
  'project_tests_passed', 'project_tests_failed', 'project_manual_review_required', 'project_publication_approval_required',
  'project_published'));

-- Same Data API posture as every other application table (row security, no browser-role policies).
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['project_builds','project_gap_analyses','project_proposals','project_blueprints','project_tasks','project_executions','project_execution_events','project_test_results','project_quality_reviews','project_publications','project_ai_usage'] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
  END LOOP;
END $$;
