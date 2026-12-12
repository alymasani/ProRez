-- M19 Telegram Quick Apply: application package orchestration (additive only).
--
-- One row = one preparation attempt of an application package (résumé, optional cover letter, their reviews) for one
-- application. Document generation and critique stay in workflow_runs / resume_artifacts / cover_letter_artifacts /
-- document_checks; this table only records which runs and versions belong to the package, the owner's package
-- approval (bound to exact versions and content hashes), Telegram progress-message state and handoff metadata.
--
-- Nothing here changes the employer application status (applications.submission_status): that still changes only
-- through the existing submission services.
--
-- Rollback (only before any package exists that must be kept):
--   DROP TABLE "application_packages";
--   ALTER TABLE "notification_outbox" DROP CONSTRAINT "notification_outbox_type"; -- then re-add the previous list
--   The added application_event_type values cannot be dropped in PostgreSQL; they are unused once the table is gone.

ALTER TYPE "application_event_type" ADD VALUE IF NOT EXISTS 'package_requested';
ALTER TYPE "application_event_type" ADD VALUE IF NOT EXISTS 'package_ready';
ALTER TYPE "application_event_type" ADD VALUE IF NOT EXISTS 'package_approved';
ALTER TYPE "application_event_type" ADD VALUE IF NOT EXISTS 'package_approval_invalidated';
ALTER TYPE "application_event_type" ADD VALUE IF NOT EXISTS 'package_cancelled';
ALTER TYPE "application_event_type" ADD VALUE IF NOT EXISTS 'employer_application_opened';

CREATE TABLE "application_packages" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "user_id" UUID NOT NULL,
  "application_id" TEXT NOT NULL,
  "job_id" TEXT NOT NULL,
  -- 1, 2, … per application; an explicit regeneration supersedes the previous package and takes the next number.
  "generation" INTEGER NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'preparing',
  "letter_mode" TEXT NOT NULL,
  "source" TEXT NOT NULL,
  -- Bumped whenever the package's bound document versions change; Telegram buttons carry it, so an old button never
  -- acts on a newer (or older) document than the message showed.
  "revision" INTEGER NOT NULL DEFAULT 1,
  "resume_run_id" TEXT,
  "review_run_id" TEXT,
  "letter_run_id" TEXT,
  "letter_review_run_id" TEXT,
  "resume_id" TEXT,
  "cover_letter_id" TEXT,
  "approved_resume_id" TEXT,
  "approved_cover_letter_id" TEXT,
  "approved_resume_hash" TEXT,
  "approved_cover_letter_hash" TEXT,
  "approved_at" TIMESTAMPTZ(3),
  "approved_by" UUID,
  "telegram_chat_id" BIGINT,
  "progress_message_id" BIGINT,
  "progress_hash" TEXT,
  "ready_notified_revision" INTEGER,
  "handoff" JSONB NOT NULL DEFAULT '{}',
  "telemetry" JSONB NOT NULL DEFAULT '{}',
  "error" TEXT,
  "retries" INTEGER NOT NULL DEFAULT 0,
  "lease_owner" TEXT,
  "lease_expires_at" TIMESTAMPTZ(3),
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "ready_at" TIMESTAMPTZ(3),
  "finished_at" TIMESTAMPTZ(3),

  CONSTRAINT "application_packages_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "application_packages_user_fkey" FOREIGN KEY ("user_id") REFERENCES "app_users"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "application_packages_application_fkey" FOREIGN KEY ("application_id") REFERENCES "applications"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "application_packages_job_fkey" FOREIGN KEY ("job_id") REFERENCES "job_postings"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  -- Single-column foreign keys: ON DELETE SET NULL clears only the referencing column.
  CONSTRAINT "application_packages_resume_run_fkey" FOREIGN KEY ("resume_run_id") REFERENCES "workflow_runs"("id") ON DELETE SET NULL ON UPDATE CASCADE,
  CONSTRAINT "application_packages_review_run_fkey" FOREIGN KEY ("review_run_id") REFERENCES "workflow_runs"("id") ON DELETE SET NULL ON UPDATE CASCADE,
  CONSTRAINT "application_packages_letter_run_fkey" FOREIGN KEY ("letter_run_id") REFERENCES "workflow_runs"("id") ON DELETE SET NULL ON UPDATE CASCADE,
  CONSTRAINT "application_packages_letter_review_run_fkey" FOREIGN KEY ("letter_review_run_id") REFERENCES "workflow_runs"("id") ON DELETE SET NULL ON UPDATE CASCADE,
  CONSTRAINT "application_packages_resume_fkey" FOREIGN KEY ("resume_id") REFERENCES "resume_artifacts"("id") ON DELETE SET NULL ON UPDATE CASCADE,
  CONSTRAINT "application_packages_cover_letter_fkey" FOREIGN KEY ("cover_letter_id") REFERENCES "cover_letter_artifacts"("id") ON DELETE SET NULL ON UPDATE CASCADE,
  -- Approved versions are immutable artifacts; they may not be deleted while a package approval names them.
  CONSTRAINT "application_packages_approved_resume_fkey" FOREIGN KEY ("approved_resume_id") REFERENCES "resume_artifacts"("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "application_packages_approved_cover_letter_fkey" FOREIGN KEY ("approved_cover_letter_id") REFERENCES "cover_letter_artifacts"("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "application_packages_status" CHECK ("status" IN ('preparing', 'review_ready', 'approved', 'submitted', 'failed', 'cancelled', 'superseded')),
  CONSTRAINT "application_packages_letter_mode" CHECK ("letter_mode" IN ('with_letter', 'resume_only')),
  CONSTRAINT "application_packages_source" CHECK ("source" IN ('telegram', 'web')),
  CONSTRAINT "application_packages_generation" CHECK ("generation" >= 1),
  CONSTRAINT "application_packages_retries" CHECK ("retries" >= 0 AND "retries" <= 20),
  -- An approval names an approved résumé, its hash, the time and the approving user, all together.
  CONSTRAINT "application_packages_approval_complete" CHECK (
    ("approved_at" IS NULL AND "approved_resume_id" IS NULL AND "approved_cover_letter_id" IS NULL AND "approved_by" IS NULL)
    OR ("approved_at" IS NOT NULL AND "approved_resume_id" IS NOT NULL AND "approved_resume_hash" IS NOT NULL AND "approved_by" IS NOT NULL
        AND ("approved_cover_letter_id" IS NULL) = ("approved_cover_letter_hash" IS NULL))),
  CONSTRAINT "application_packages_approved_status" CHECK ("status" <> 'approved' OR "approved_at" IS NOT NULL)
);

CREATE UNIQUE INDEX "application_packages_generation_key" ON "application_packages" ("application_id", "generation");
-- At most one live package per application: a repeated Quick Apply joins it instead of starting another.
CREATE UNIQUE INDEX "application_packages_one_active" ON "application_packages" ("application_id") WHERE "status" IN ('preparing', 'review_ready', 'approved');
CREATE INDEX "application_packages_user_idx" ON "application_packages" ("user_id", "created_at" DESC);
CREATE INDEX "application_packages_active_idx" ON "application_packages" ("status", "updated_at") WHERE "status" IN ('preparing', 'review_ready', 'approved');

ALTER TABLE "notification_outbox" DROP CONSTRAINT "notification_outbox_type";
ALTER TABLE "notification_outbox" ADD CONSTRAINT "notification_outbox_type" CHECK ("type" IN (
  'job_alert_best', 'job_alert_transferable', 'job_alert_stretch', 'job_alert_internship', 'digest_daily', 'digest_weekly', 'test', 'command_reply',
  'project_proposed', 'project_awaiting_approval', 'project_implementation_started', 'project_milestone_completed',
  'project_tests_passed', 'project_tests_failed', 'project_manual_review_required', 'project_publication_approval_required',
  'project_published', 'package_progress', 'package_ready', 'package_document'));

-- Same Data API posture as every other application table (row security, no browser-role policies or grants).
DO $$
BEGIN
  ALTER TABLE public."application_packages" ENABLE ROW LEVEL SECURITY;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN REVOKE ALL ON public."application_packages" FROM anon; END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN REVOKE ALL ON public."application_packages" FROM authenticated; END IF;
END $$;
