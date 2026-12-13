-- M20 Native Application Autofill & Answer Bank (additive only).
--
-- extension_devices    paired browser-extension installs (hashed pairing code and device token only)
-- autofill_sessions    application-bound sessions: owner + device + approved package/revision + approved artifacts and
--                      exported file hashes + provider-specific job identity + expiry/revocation
-- answer_bank_entries  owner answers to application questions that are not profile facts (scoped, versioned)
-- answer_bank_revisions append-only audit history
-- application_event_type: autofill_* preparation events (never a submission; submission stays markSubmitted only)
--
-- Rollback (before any row must be kept):
--   DROP TABLE "answer_bank_revisions"; DROP TABLE "answer_bank_entries"; DROP TABLE "autofill_sessions"; DROP TABLE "extension_devices";
--   DROP INDEX "application_packages_id_owner_key";
--   DELETE FROM "_prisma_migrations" WHERE "migration_name" = '20270120000000_m20_autofill';
--   The added application_event_type values cannot be dropped in PostgreSQL; they are unused once the tables are gone.

-- AlterEnum


ALTER TYPE "application_event_type" ADD VALUE IF NOT EXISTS 'autofill_session_started';
ALTER TYPE "application_event_type" ADD VALUE IF NOT EXISTS 'autofill_fields_filled';
ALTER TYPE "application_event_type" ADD VALUE IF NOT EXISTS 'autofill_document_attached';
ALTER TYPE "application_event_type" ADD VALUE IF NOT EXISTS 'autofill_session_ended';

-- CreateTable
CREATE TABLE "extension_devices" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "user_id" UUID NOT NULL,
    "label" TEXT NOT NULL DEFAULT 'Browser extension',
    "status" TEXT NOT NULL DEFAULT 'pending',
    "pairing_code_hash" TEXT,
    "pairing_expires_at" TIMESTAMPTZ(3),
    "token_hash" TEXT,
    "extension_id" TEXT,
    "expires_at" TIMESTAMPTZ(3),
    "last_used_at" TIMESTAMPTZ(3),
    "revoked_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "extension_devices_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "autofill_sessions" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "user_id" UUID NOT NULL,
    "device_id" UUID NOT NULL,
    "package_id" UUID NOT NULL,
    "application_id" TEXT NOT NULL,
    "job_id" TEXT NOT NULL,
    "package_revision" INTEGER NOT NULL,
    "approved_resume_id" TEXT NOT NULL,
    "approved_resume_hash" TEXT NOT NULL,
    "approved_cover_letter_id" TEXT,
    "approved_cover_letter_hash" TEXT,
    "documents" JSONB NOT NULL DEFAULT '[]',
    "provider" TEXT NOT NULL,
    "board_token" TEXT NOT NULL,
    "posting_id" TEXT NOT NULL,
    "allowed_origin" TEXT NOT NULL,
    "allowed_path_prefix" TEXT NOT NULL,
    "tab_id" INTEGER,
    "frame_id" INTEGER,
    "status" TEXT NOT NULL DEFAULT 'active',
    "status_reason" TEXT,
    "last_seq" INTEGER NOT NULL DEFAULT 0,
    "expires_at" TIMESTAMPTZ(3) NOT NULL,
    "last_seen_at" TIMESTAMPTZ(3),
    "telemetry" JSONB NOT NULL DEFAULT '{}',
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "closed_at" TIMESTAMPTZ(3),

    CONSTRAINT "autofill_sessions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "answer_bank_entries" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "user_id" UUID NOT NULL,
    "intent" TEXT NOT NULL,
    "question_original" TEXT NOT NULL,
    "question_normalized" TEXT NOT NULL,
    "answer_type" TEXT NOT NULL,
    "answer" JSONB,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "source" TEXT NOT NULL DEFAULT 'owner',
    "provenance" JSONB NOT NULL DEFAULT '{}',
    "sensitivity" TEXT NOT NULL DEFAULT 'none',
    "scope" TEXT NOT NULL DEFAULT 'global',
    "employer_key" TEXT,
    "job_id" TEXT,
    "jurisdiction" TEXT,
    "temporal" TEXT,
    "polarity" TEXT,
    "role_family" TEXT,
    "confirmed_at" TIMESTAMPTZ(3),
    "expires_at" TIMESTAMPTZ(3),
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "answer_bank_entries_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "answer_bank_revisions" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "entry_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "version" INTEGER NOT NULL,
    "change" TEXT NOT NULL,
    "snapshot" JSONB NOT NULL,
    "actor" TEXT NOT NULL DEFAULT 'owner',
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "answer_bank_revisions_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "extension_devices_pairing_code_key" ON "extension_devices"("pairing_code_hash");

-- CreateIndex
CREATE UNIQUE INDEX "extension_devices_token_key" ON "extension_devices"("token_hash");

-- CreateIndex
CREATE INDEX "extension_devices_user_idx" ON "extension_devices"("user_id", "created_at" DESC);

-- CreateIndex
CREATE INDEX "autofill_sessions_user_idx" ON "autofill_sessions"("user_id", "created_at" DESC);

-- CreateIndex
CREATE INDEX "autofill_sessions_package_idx" ON "autofill_sessions"("package_id");

-- CreateIndex
CREATE INDEX "answer_bank_entries_question_idx" ON "answer_bank_entries"("user_id", "question_normalized");

-- CreateIndex
CREATE INDEX "answer_bank_entries_intent_idx" ON "answer_bank_entries"("user_id", "intent");

-- CreateIndex
CREATE UNIQUE INDEX "answer_bank_revisions_version_key" ON "answer_bank_revisions"("entry_id", "version");

-- Composite owner keys (M16 pattern): child rows can only reference rows of the same owner.
CREATE UNIQUE INDEX "extension_devices_id_owner_key" ON "extension_devices"("id", "user_id");
CREATE UNIQUE INDEX "answer_bank_entries_id_owner_key" ON "answer_bank_entries"("id", "user_id");
-- Additive index on the existing M19 table (its primary key already makes (id, user_id) unique).
CREATE UNIQUE INDEX "application_packages_id_owner_key" ON "application_packages"("id", "user_id");

-- AddForeignKey
ALTER TABLE "extension_devices" ADD CONSTRAINT "extension_devices_user_fkey" FOREIGN KEY ("user_id") REFERENCES "app_users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "autofill_sessions" ADD CONSTRAINT "autofill_sessions_user_fkey" FOREIGN KEY ("user_id") REFERENCES "app_users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "autofill_sessions" ADD CONSTRAINT "autofill_sessions_device_fkey" FOREIGN KEY ("device_id", "user_id") REFERENCES "extension_devices"("id", "user_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "autofill_sessions" ADD CONSTRAINT "autofill_sessions_package_fkey" FOREIGN KEY ("package_id", "user_id") REFERENCES "application_packages"("id", "user_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Application lineage: sessions belong to the application and job they prepare.
ALTER TABLE "autofill_sessions" ADD CONSTRAINT "autofill_sessions_application_fkey" FOREIGN KEY ("application_id") REFERENCES "applications"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "autofill_sessions" ADD CONSTRAINT "autofill_sessions_job_fkey" FOREIGN KEY ("job_id") REFERENCES "job_postings"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "answer_bank_entries" ADD CONSTRAINT "answer_bank_entries_user_fkey" FOREIGN KEY ("user_id") REFERENCES "app_users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "answer_bank_revisions" ADD CONSTRAINT "answer_bank_revisions_entry_fkey" FOREIGN KEY ("entry_id", "user_id") REFERENCES "answer_bank_entries"("id", "user_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Job-scoped answers belong to their job.
ALTER TABLE "answer_bank_entries" ADD CONSTRAINT "answer_bank_entries_job_fkey" FOREIGN KEY ("job_id") REFERENCES "job_postings"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- Value checks (the application validates too; the database refuses anything else).
ALTER TABLE "extension_devices" ADD CONSTRAINT "extension_devices_status" CHECK ("status" IN ('pending', 'active', 'revoked'));
ALTER TABLE "autofill_sessions" ADD CONSTRAINT "autofill_sessions_status" CHECK ("status" IN ('active', 'closed', 'revoked', 'expired', 'invalidated'));
ALTER TABLE "answer_bank_entries" ADD CONSTRAINT "answer_bank_entries_status" CHECK ("status" IN ('pending', 'draft', 'confirmed', 'retired'));
ALTER TABLE "answer_bank_entries" ADD CONSTRAINT "answer_bank_entries_scope" CHECK (("scope" = 'global' AND "employer_key" IS NULL AND "job_id" IS NULL) OR ("scope" = 'employer' AND "employer_key" IS NOT NULL) OR ("scope" = 'job' AND "job_id" IS NOT NULL));
ALTER TABLE "answer_bank_entries" ADD CONSTRAINT "answer_bank_entries_sensitivity" CHECK ("sensitivity" IN ('none', 'personal', 'sensitive'));
-- A confirmed answer always records when it was confirmed.
ALTER TABLE "answer_bank_entries" ADD CONSTRAINT "answer_bank_entries_confirmed" CHECK ("status" <> 'confirmed' OR ("confirmed_at" IS NOT NULL AND "answer" IS NOT NULL));

-- Same Data API posture as every other application table (row security on, no browser-role policies or grants).
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['extension_devices', 'autofill_sessions', 'answer_bank_entries', 'answer_bank_revisions'] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN EXECUTE format('REVOKE ALL ON public.%I FROM anon', t); END IF;
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN EXECUTE format('REVOKE ALL ON public.%I FROM authenticated', t); END IF;
  END LOOP;
END $$;
