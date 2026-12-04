-- Milestone 6: Application Preparation Studio (additive only; no existing data is changed or removed
-- except the backfill of resume_accomplishments from experiences.achievements, which copies).

-- 1. Master résumé header/summary (one per user). Experiences/skills stay authoritative in their own tables.
CREATE TABLE "master_resumes" (
  "user_id" UUID NOT NULL,
  "full_name" TEXT NOT NULL DEFAULT '',
  "headline" TEXT NOT NULL DEFAULT '',
  "email" TEXT NOT NULL DEFAULT '',
  "phone" TEXT NOT NULL DEFAULT '',
  "location" TEXT NOT NULL DEFAULT '',
  "links" JSONB NOT NULL DEFAULT '[]',
  "summary" TEXT NOT NULL DEFAULT '',
  "awards" JSONB NOT NULL DEFAULT '[]',
  "letter_preferences" JSONB NOT NULL DEFAULT '{}',
  "version" INTEGER NOT NULL DEFAULT 1,
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "master_resumes_pkey" PRIMARY KEY ("user_id"),
  CONSTRAINT "master_resumes_user_fkey" FOREIGN KEY ("user_id") REFERENCES "app_users"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- 2. Accomplishments: bullet-level evidence with verification state.
CREATE TABLE "resume_accomplishments" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "user_id" UUID NOT NULL,
  "experience_id" UUID NOT NULL,
  "text" TEXT NOT NULL,
  "verification" TEXT NOT NULL DEFAULT 'verified',
  "note" TEXT NOT NULL DEFAULT '',
  "tags" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  "position" INTEGER NOT NULL DEFAULT 0,
  "archived" BOOLEAN NOT NULL DEFAULT false,
  "source" TEXT NOT NULL DEFAULT 'manual',
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "resume_accomplishments_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "resume_accomplishments_experience_fkey" FOREIGN KEY ("experience_id", "user_id") REFERENCES "experiences"("id", "user_id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "resume_accomplishments_user_fkey" FOREIGN KEY ("user_id") REFERENCES "app_users"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "resume_accomplishments_verification" CHECK ("verification" IN ('verified', 'needs_verification', 'unverified')),
  CONSTRAINT "resume_accomplishments_text_len" CHECK (char_length("text") BETWEEN 1 AND 1000)
);
CREATE INDEX "resume_accomplishments_experience_idx" ON "resume_accomplishments" ("experience_id", "position");
CREATE INDEX "resume_accomplishments_user_idx" ON "resume_accomplishments" ("user_id");

-- Backfill (copy) from experiences.achievements. AI-assisted Project Builder records stay unverified.
INSERT INTO "resume_accomplishments" ("user_id", "experience_id", "text", "verification", "position", "source")
SELECT e."user_id", e."id", left(a.txt, 1000),
       CASE WHEN e."source" = 'project_builder' THEN 'unverified' ELSE 'verified' END,
       a.ord::int - 1, 'experience_backfill'
FROM "experiences" e
CROSS JOIN LATERAL unnest(e."achievements") WITH ORDINALITY AS a(txt, ord)
WHERE btrim(a.txt) <> '';

-- 3. Tailored document versions reuse resume_artifacts / cover_letter_artifacts: one row = one immutable version.
ALTER TABLE "resume_artifacts"
  ADD COLUMN "user_id" UUID,
  ADD COLUMN "content" JSONB,
  ADD COLUMN "content_hash" TEXT,
  ADD COLUMN "source" TEXT,
  ADD COLUMN "parent_id" TEXT,
  ADD COLUMN "job_description_hash" TEXT,
  ADD COLUMN "approved_at" TIMESTAMPTZ(3),
  ADD COLUMN "approval" JSONB;
ALTER TABLE "cover_letter_artifacts"
  ADD COLUMN "user_id" UUID,
  ADD COLUMN "content" JSONB,
  ADD COLUMN "content_hash" TEXT,
  ADD COLUMN "source" TEXT,
  ADD COLUMN "parent_id" TEXT,
  ADD COLUMN "job_description_hash" TEXT,
  ADD COLUMN "approved_at" TIMESTAMPTZ(3),
  ADD COLUMN "approval" JSONB;
ALTER TABLE "resume_artifacts" ADD CONSTRAINT "resume_artifacts_user_fkey" FOREIGN KEY ("user_id") REFERENCES "app_users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "cover_letter_artifacts" ADD CONSTRAINT "cover_letter_artifacts_user_fkey" FOREIGN KEY ("user_id") REFERENCES "app_users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "resume_artifacts" ADD CONSTRAINT "resume_artifacts_source" CHECK ("source" IS NULL OR "source" IN ('master', 'ai_proposal', 'manual', 'restore'));
ALTER TABLE "cover_letter_artifacts" ADD CONSTRAINT "cover_letter_artifacts_source" CHECK ("source" IS NULL OR "source" IN ('ai', 'ai_paragraph', 'manual', 'restore'));
CREATE INDEX "resume_artifacts_user_idx" ON "resume_artifacts" ("user_id", "application_id");
CREATE INDEX "cover_letter_artifacts_user_idx" ON "cover_letter_artifacts" ("user_id", "application_id");

-- Studio versions are immutable: content, ownership and lineage never change; approval is set at most once.
CREATE FUNCTION "studio_artifact_immutable"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD."content" IS NOT NULL AND (
       NEW."content" IS DISTINCT FROM OLD."content" OR NEW."content_hash" IS DISTINCT FROM OLD."content_hash"
    OR NEW."user_id" IS DISTINCT FROM OLD."user_id" OR NEW."job_id" IS DISTINCT FROM OLD."job_id"
    OR NEW."application_id" IS DISTINCT FROM OLD."application_id" OR NEW."version" IS DISTINCT FROM OLD."version"
    OR NEW."parent_id" IS DISTINCT FROM OLD."parent_id" OR NEW."job_description_hash" IS DISTINCT FROM OLD."job_description_hash"
    OR NEW."source" IS DISTINCT FROM OLD."source") THEN
    RAISE EXCEPTION 'studio document versions are immutable' USING ERRCODE = 'check_violation';
  END IF;
  IF OLD."approved_at" IS NOT NULL AND (NEW."approved_at" IS DISTINCT FROM OLD."approved_at" OR NEW."approval" IS DISTINCT FROM OLD."approval") THEN
    RAISE EXCEPTION 'an approved document version cannot be changed' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "resume_artifacts_immutable" BEFORE UPDATE ON "resume_artifacts" FOR EACH ROW EXECUTE FUNCTION "studio_artifact_immutable"();
CREATE TRIGGER "cover_letter_artifacts_immutable" BEFORE UPDATE ON "cover_letter_artifacts" FOR EACH ROW EXECUTE FUNCTION "studio_artifact_immutable"();

-- 4. Applications: the exact submitted versions (pinned, never changed), URL and requisition ID.
ALTER TABLE "applications"
  ADD COLUMN "user_id" UUID,
  ADD COLUMN "application_url" TEXT,
  ADD COLUMN "requisition_id" TEXT,
  ADD COLUMN "submitted_resume_id" TEXT,
  ADD COLUMN "submitted_cover_letter_id" TEXT;
ALTER TABLE "applications" ADD CONSTRAINT "applications_user_fkey" FOREIGN KEY ("user_id") REFERENCES "app_users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "applications" ADD CONSTRAINT "applications_submitted_resume_fkey" FOREIGN KEY ("submitted_resume_id") REFERENCES "resume_artifacts"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "applications" ADD CONSTRAINT "applications_submitted_cover_letter_fkey" FOREIGN KEY ("submitted_cover_letter_id") REFERENCES "cover_letter_artifacts"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "applications" ADD CONSTRAINT "applications_application_url_len" CHECK ("application_url" IS NULL OR char_length("application_url") <= 2000);

CREATE FUNCTION "applications_submitted_documents_pinned"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD."submitted_resume_id" IS NOT NULL AND NEW."submitted_resume_id" IS DISTINCT FROM OLD."submitted_resume_id" THEN
    RAISE EXCEPTION 'the submitted resume version cannot be changed' USING ERRCODE = 'check_violation';
  END IF;
  IF OLD."submitted_cover_letter_id" IS NOT NULL AND NEW."submitted_cover_letter_id" IS DISTINCT FROM OLD."submitted_cover_letter_id" THEN
    RAISE EXCEPTION 'the submitted cover letter version cannot be changed' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW."submitted_resume_id" IS NOT NULL AND NEW."submitted_resume_id" IS DISTINCT FROM OLD."submitted_resume_id"
     AND NOT EXISTS (SELECT 1 FROM "resume_artifacts" WHERE "id" = NEW."submitted_resume_id" AND "approved_at" IS NOT NULL AND "job_id" = NEW."job_id") THEN
    RAISE EXCEPTION 'only an approved resume for this job can be recorded as submitted' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW."submitted_cover_letter_id" IS NOT NULL AND NEW."submitted_cover_letter_id" IS DISTINCT FROM OLD."submitted_cover_letter_id"
     AND NOT EXISTS (SELECT 1 FROM "cover_letter_artifacts" WHERE "id" = NEW."submitted_cover_letter_id" AND "approved_at" IS NOT NULL AND "job_id" = NEW."job_id") THEN
    RAISE EXCEPTION 'only an approved cover letter for this job can be recorded as submitted' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "applications_submitted_documents_pinned" BEFORE UPDATE ON "applications" FOR EACH ROW EXECUTE FUNCTION "applications_submitted_documents_pinned"();

-- 5. Status history: extensible origin and observed-stage fields (future Gmail tracking writes source='email').
ALTER TABLE "application_events"
  ADD COLUMN "source" TEXT NOT NULL DEFAULT 'manual',
  ADD COLUMN "stage" TEXT,
  ADD COLUMN "metadata" JSONB;
ALTER TABLE "application_events" ADD CONSTRAINT "application_events_source" CHECK ("source" IN ('manual', 'system', 'email', 'import'));

-- 6. Generation/export tasks reuse workflow_runs (persistent state, leases, cancellation, dedupe).
ALTER TABLE "workflow_runs"
  ADD COLUMN "user_id" UUID,
  ADD COLUMN "task" TEXT,
  ADD COLUMN "provider" TEXT,
  ADD COLUMN "payload" JSONB,
  ADD COLUMN "result" JSONB,
  ADD COLUMN "dedupe_key" TEXT,
  ADD COLUMN "attempts" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "lease_owner" TEXT,
  ADD COLUMN "lease_expires_at" TIMESTAMPTZ(3),
  ADD COLUMN "cancel_requested" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;
ALTER TABLE "workflow_runs" ADD CONSTRAINT "workflow_runs_user_fkey" FOREIGN KEY ("user_id") REFERENCES "app_users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "workflow_runs" ADD CONSTRAINT "workflow_runs_task" CHECK ("task" IS NULL OR "task" IN ('tailor_resume', 'regenerate_section', 'cover_letter', 'regenerate_paragraph', 'alignment', 'export'));
CREATE UNIQUE INDEX "workflow_runs_open_dedupe_key" ON "workflow_runs" ("application_id", "dedupe_key") WHERE "status" IN ('queued', 'running') AND "dedupe_key" IS NOT NULL;
CREATE INDEX "workflow_runs_task_queue_idx" ON "workflow_runs" ("status", "created_at") WHERE "task" IS NOT NULL;

-- 7. Cached analyses (ATS readability and alignment) keyed by document version + job-description version.
CREATE TABLE "document_checks" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "user_id" UUID NOT NULL,
  "application_id" TEXT NOT NULL,
  "artifact_kind" TEXT NOT NULL,
  "artifact_id" TEXT NOT NULL,
  "kind" TEXT NOT NULL,
  "provider" TEXT NOT NULL,
  "job_description_hash" TEXT NOT NULL,
  "schema_version" INTEGER NOT NULL,
  "result" JSONB NOT NULL,
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "document_checks_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "document_checks_user_fkey" FOREIGN KEY ("user_id") REFERENCES "app_users"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "document_checks_application_fkey" FOREIGN KEY ("application_id") REFERENCES "applications"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "document_checks_artifact_kind" CHECK ("artifact_kind" IN ('resume', 'cover_letter')),
  CONSTRAINT "document_checks_kind" CHECK ("kind" IN ('ats', 'alignment'))
);
CREATE UNIQUE INDEX "document_checks_inputs_key" ON "document_checks" ("artifact_id", "kind", "provider", "job_description_hash", "schema_version");

-- Same Data API posture as every other application table (row security, no browser-role policies or grants).
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['master_resumes', 'resume_accomplishments', 'document_checks'] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN EXECUTE format('REVOKE ALL ON public.%I FROM anon', t); END IF;
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN EXECUTE format('REVOKE ALL ON public.%I FROM authenticated', t); END IF;
  END LOOP;
END $$;
