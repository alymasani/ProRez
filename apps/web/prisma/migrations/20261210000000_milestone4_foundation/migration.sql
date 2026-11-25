-- Milestone 4 foundation: accounts, private documents, Master Skills,
-- recommendations, Telegram and the notification outbox. Additive only.

-- ---------------------------------------------------------------- accounts
CREATE TABLE "app_users" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "auth_subject" TEXT NOT NULL,
  "email" TEXT,
  "display_name" TEXT,
  "role" TEXT NOT NULL DEFAULT 'owner',
  "time_zone" TEXT NOT NULL DEFAULT 'America/Edmonton',
  "skills_version" INTEGER NOT NULL DEFAULT 1,
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "app_users_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "app_users_role" CHECK ("role" IN ('owner', 'member')),
  CONSTRAINT "app_users_skills_version_positive" CHECK ("skills_version" >= 1)
);
CREATE UNIQUE INDEX "app_users_auth_subject_key" ON "app_users" ("auth_subject");
CREATE UNIQUE INDEX "app_users_email_key" ON "app_users" (lower("email")) WHERE "email" IS NOT NULL;
-- The implicit owner of local (single-user) mode; existing personal data belongs to the instance owner.
INSERT INTO "app_users" ("id", "auth_subject", "role", "display_name") VALUES ('00000000-0000-0000-0000-000000000001', 'local', 'owner', 'Local owner');

-- --------------------------------------------------------------- documents
CREATE TABLE "career_documents" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "user_id" UUID NOT NULL,
  "kind" TEXT NOT NULL,
  "title" TEXT NOT NULL,
  "job_id" TEXT,
  "application_id" TEXT,
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "career_documents_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "career_documents_user_fkey" FOREIGN KEY ("user_id") REFERENCES "app_users"("id") ON DELETE CASCADE,
  CONSTRAINT "career_documents_job_fkey" FOREIGN KEY ("job_id") REFERENCES "job_postings"("id") ON DELETE SET NULL,
  CONSTRAINT "career_documents_application_fkey" FOREIGN KEY ("application_id") REFERENCES "applications"("id") ON DELETE SET NULL,
  CONSTRAINT "career_documents_kind" CHECK ("kind" IN ('resume', 'cover_letter', 'other')),
  CONSTRAINT "career_documents_title_not_blank" CHECK (btrim("title") <> '' AND char_length("title") <= 200)
);
CREATE INDEX "career_documents_user_id_idx" ON "career_documents" ("user_id", "updated_at" DESC);

CREATE TABLE "career_document_versions" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "document_id" UUID NOT NULL,
  "version" INTEGER NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'saved',
  "source" TEXT NOT NULL DEFAULT 'upload',
  "sha256" TEXT NOT NULL,
  "size_bytes" INTEGER NOT NULL,
  "mime_type" TEXT NOT NULL,
  "original_filename" TEXT NOT NULL,
  "storage_key" TEXT NOT NULL,
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "career_document_versions_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "career_document_versions_document_fkey" FOREIGN KEY ("document_id") REFERENCES "career_documents"("id") ON DELETE CASCADE,
  CONSTRAINT "career_document_versions_status" CHECK ("status" IN ('draft', 'saved')),
  CONSTRAINT "career_document_versions_source" CHECK ("source" IN ('upload', 'generated', 'imported')),
  CONSTRAINT "career_document_versions_sha256" CHECK ("sha256" ~ '^[0-9a-f]{64}$'),
  CONSTRAINT "career_document_versions_size" CHECK ("size_bytes" > 0 AND "size_bytes" <= 10485760),
  CONSTRAINT "career_document_versions_version_positive" CHECK ("version" >= 1)
);
CREATE UNIQUE INDEX "career_document_versions_document_version_key" ON "career_document_versions" ("document_id", "version");
CREATE UNIQUE INDEX "career_document_versions_storage_key_key" ON "career_document_versions" ("storage_key");
-- Saved versions are immutable: only a draft may be promoted to saved; content never changes.
CREATE FUNCTION "career_document_versions_immutable"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW."sha256" <> OLD."sha256" OR NEW."storage_key" <> OLD."storage_key" OR NEW."version" <> OLD."version"
     OR NEW."size_bytes" <> OLD."size_bytes" OR NEW."document_id" <> OLD."document_id" THEN
    RAISE EXCEPTION 'career document versions are immutable';
  END IF;
  IF OLD."status" = 'saved' AND NEW."status" <> 'saved' THEN
    RAISE EXCEPTION 'a saved document version cannot return to draft';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "career_document_versions_immutable" BEFORE UPDATE ON "career_document_versions"
  FOR EACH ROW EXECUTE FUNCTION "career_document_versions_immutable"();

-- ------------------------------------------------------------ Master Skills
CREATE TABLE "skills" (
  "id" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "category" TEXT NOT NULL,
  "description" TEXT NOT NULL DEFAULT '',
  "parent_id" TEXT,
  "deprecated" BOOLEAN NOT NULL DEFAULT false,
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "skills_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "skills_parent_fkey" FOREIGN KEY ("parent_id") REFERENCES "skills"("id") ON DELETE SET NULL,
  CONSTRAINT "skills_id_format" CHECK ("id" ~ '^[a-z0-9][a-z0-9+#.-]{0,60}$')
);
CREATE UNIQUE INDEX "skills_name_key" ON "skills" (lower("name"));
CREATE INDEX "skills_category_idx" ON "skills" ("category");

CREATE TABLE "skill_aliases" (
  "alias" TEXT NOT NULL,
  "skill_id" TEXT NOT NULL,
  CONSTRAINT "skill_aliases_pkey" PRIMARY KEY ("alias"),
  CONSTRAINT "skill_aliases_skill_fkey" FOREIGN KEY ("skill_id") REFERENCES "skills"("id") ON DELETE CASCADE,
  CONSTRAINT "skill_aliases_normalized" CHECK ("alias" = lower("alias") AND btrim("alias") <> '')
);
CREATE INDEX "skill_aliases_skill_id_idx" ON "skill_aliases" ("skill_id");

CREATE TABLE "skill_relationships" (
  "from_id" TEXT NOT NULL,
  "to_id" TEXT NOT NULL,
  "type" TEXT NOT NULL,
  "strength" DOUBLE PRECISION NOT NULL DEFAULT 0.5,
  "note" TEXT,
  CONSTRAINT "skill_relationships_pkey" PRIMARY KEY ("from_id", "to_id", "type"),
  CONSTRAINT "skill_relationships_from_fkey" FOREIGN KEY ("from_id") REFERENCES "skills"("id") ON DELETE CASCADE,
  CONSTRAINT "skill_relationships_to_fkey" FOREIGN KEY ("to_id") REFERENCES "skills"("id") ON DELETE CASCADE,
  CONSTRAINT "skill_relationships_type" CHECK ("type" IN ('equivalent', 'closely_related', 'transferable_foundation', 'prerequisite', 'complementary', 'distinct')),
  CONSTRAINT "skill_relationships_strength" CHECK ("strength" >= 0 AND "strength" <= 1),
  CONSTRAINT "skill_relationships_not_self" CHECK ("from_id" <> "to_id")
);
CREATE INDEX "skill_relationships_to_id_idx" ON "skill_relationships" ("to_id");

CREATE TABLE "user_skills" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "user_id" UUID NOT NULL,
  "skill_id" TEXT NOT NULL,
  "self_proficiency" INTEGER,
  "evidence_proficiency" INTEGER,
  "years" DOUBLE PRECISION,
  "first_used" DATE,
  "last_used" DATE,
  "verification" TEXT NOT NULL DEFAULT 'unverified',
  "interest" INTEGER NOT NULL DEFAULT 1,
  "learning_goal" BOOLEAN NOT NULL DEFAULT false,
  "notes" TEXT NOT NULL DEFAULT '',
  "version" INTEGER NOT NULL DEFAULT 1,
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "user_skills_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "user_skills_user_fkey" FOREIGN KEY ("user_id") REFERENCES "app_users"("id") ON DELETE CASCADE,
  CONSTRAINT "user_skills_skill_fkey" FOREIGN KEY ("skill_id") REFERENCES "skills"("id") ON DELETE RESTRICT,
  CONSTRAINT "user_skills_verification" CHECK ("verification" IN ('user_confirmed', 'document_supported', 'project_supported', 'inferred', 'unverified', 'rejected')),
  CONSTRAINT "user_skills_proficiency" CHECK (("self_proficiency" IS NULL OR "self_proficiency" BETWEEN 1 AND 5) AND ("evidence_proficiency" IS NULL OR "evidence_proficiency" BETWEEN 1 AND 5)),
  CONSTRAINT "user_skills_interest" CHECK ("interest" BETWEEN 0 AND 3),
  CONSTRAINT "user_skills_years" CHECK ("years" IS NULL OR ("years" >= 0 AND "years" <= 60)),
  CONSTRAINT "user_skills_dates" CHECK ("first_used" IS NULL OR "last_used" IS NULL OR "first_used" <= "last_used"),
  CONSTRAINT "user_skills_notes_length" CHECK (char_length("notes") <= 2000)
);
CREATE UNIQUE INDEX "user_skills_user_skill_key" ON "user_skills" ("user_id", "skill_id");

CREATE TABLE "experiences" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "user_id" UUID NOT NULL,
  "kind" TEXT NOT NULL,
  "title" TEXT NOT NULL,
  "organization" TEXT,
  "role" TEXT,
  "location" TEXT,
  "start_date" DATE,
  "end_date" DATE,
  "is_current" BOOLEAN NOT NULL DEFAULT false,
  "description" TEXT NOT NULL DEFAULT '',
  "achievements" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  "technologies" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  "url" TEXT,
  "completion" TEXT,
  "source" TEXT NOT NULL DEFAULT 'manual',
  "source_ref" TEXT,
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "experiences_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "experiences_user_fkey" FOREIGN KEY ("user_id") REFERENCES "app_users"("id") ON DELETE CASCADE,
  CONSTRAINT "experiences_kind" CHECK ("kind" IN ('employment', 'project', 'education', 'certification', 'hackathon', 'open_source', 'research', 'training', 'work_sample')),
  CONSTRAINT "experiences_title_not_blank" CHECK (btrim("title") <> '' AND char_length("title") <= 200),
  CONSTRAINT "experiences_dates" CHECK ("start_date" IS NULL OR "end_date" IS NULL OR "start_date" <= "end_date"),
  CONSTRAINT "experiences_url_http" CHECK ("url" IS NULL OR "url" ~ '^https?://'),
  CONSTRAINT "experiences_source" CHECK ("source" IN ('manual', 'imported', 'document', 'project_builder')),
  CONSTRAINT "experiences_description_length" CHECK (char_length("description") <= 10000)
);
CREATE INDEX "experiences_user_id_idx" ON "experiences" ("user_id", "kind");
CREATE UNIQUE INDEX "experiences_user_source_ref_key" ON "experiences" ("user_id", "source_ref") WHERE "source_ref" IS NOT NULL;

CREATE TABLE "skill_evidence" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "user_id" UUID NOT NULL,
  "skill_id" TEXT NOT NULL,
  "experience_id" UUID NOT NULL,
  "evidence_type" TEXT NOT NULL,
  "supporting_text" TEXT NOT NULL DEFAULT '',
  "verification" TEXT NOT NULL DEFAULT 'unverified',
  "source" TEXT NOT NULL DEFAULT 'manual',
  "reviewed_at" TIMESTAMPTZ(3),
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "skill_evidence_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "skill_evidence_user_fkey" FOREIGN KEY ("user_id") REFERENCES "app_users"("id") ON DELETE CASCADE,
  CONSTRAINT "skill_evidence_skill_fkey" FOREIGN KEY ("skill_id") REFERENCES "skills"("id") ON DELETE CASCADE,
  CONSTRAINT "skill_evidence_experience_fkey" FOREIGN KEY ("experience_id") REFERENCES "experiences"("id") ON DELETE CASCADE,
  CONSTRAINT "skill_evidence_type" CHECK ("evidence_type" IN ('employment', 'project', 'education', 'certification', 'hackathon', 'open_source', 'research', 'training', 'work_sample', 'document')),
  CONSTRAINT "skill_evidence_verification" CHECK ("verification" IN ('user_confirmed', 'inferred', 'unverified', 'rejected')),
  CONSTRAINT "skill_evidence_source" CHECK ("source" IN ('manual', 'imported', 'document', 'project_builder')),
  CONSTRAINT "skill_evidence_text_length" CHECK (char_length("supporting_text") <= 2000)
);
CREATE UNIQUE INDEX "skill_evidence_user_skill_experience_key" ON "skill_evidence" ("user_id", "skill_id", "experience_id");
CREATE INDEX "skill_evidence_experience_id_idx" ON "skill_evidence" ("experience_id");

-- ---------------------------------------------------------- recommendations
CREATE TABLE "job_recommendations" (
  "user_id" UUID NOT NULL,
  "job_id" TEXT NOT NULL,
  "profile_version" INTEGER NOT NULL,
  "job_hash" TEXT NOT NULL,
  "analysis_version" INTEGER NOT NULL,
  "category" TEXT NOT NULL,
  "score" DOUBLE PRECISION NOT NULL,
  "components" JSONB NOT NULL,
  "requirements" JSONB NOT NULL,
  "gates" JSONB NOT NULL,
  "geo_tier" INTEGER NOT NULL,
  "explanation" TEXT NOT NULL,
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "job_recommendations_pkey" PRIMARY KEY ("user_id", "job_id"),
  CONSTRAINT "job_recommendations_user_fkey" FOREIGN KEY ("user_id") REFERENCES "app_users"("id") ON DELETE CASCADE,
  CONSTRAINT "job_recommendations_job_fkey" FOREIGN KEY ("job_id") REFERENCES "job_postings"("id") ON DELETE CASCADE,
  CONSTRAINT "job_recommendations_category" CHECK ("category" IN ('best', 'transferable', 'growth', 'stretch', 'not_relevant')),
  CONSTRAINT "job_recommendations_score" CHECK ("score" >= 0 AND "score" <= 100)
);
CREATE INDEX "job_recommendations_user_category_idx" ON "job_recommendations" ("user_id", "category", "score" DESC);

CREATE TABLE "recommendation_feedback" (
  "user_id" UUID NOT NULL,
  "job_id" TEXT NOT NULL,
  "feedback" TEXT NOT NULL,
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "recommendation_feedback_pkey" PRIMARY KEY ("user_id", "job_id"),
  CONSTRAINT "recommendation_feedback_user_fkey" FOREIGN KEY ("user_id") REFERENCES "app_users"("id") ON DELETE CASCADE,
  CONSTRAINT "recommendation_feedback_job_fkey" FOREIGN KEY ("job_id") REFERENCES "job_postings"("id") ON DELETE CASCADE,
  CONSTRAINT "recommendation_feedback_value" CHECK ("feedback" IN ('relevant', 'irrelevant', 'dismissed'))
);

CREATE TABLE "recommendation_preferences" (
  "user_id" UUID NOT NULL,
  "career_level" TEXT NOT NULL DEFAULT 'early_career',
  "weights" JSONB,
  "role_categories" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  "has_canadian_work_authorization" BOOLEAN NOT NULL DEFAULT true,
  "has_security_clearance" BOOLEAN NOT NULL DEFAULT false,
  "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "recommendation_preferences_pkey" PRIMARY KEY ("user_id"),
  CONSTRAINT "recommendation_preferences_user_fkey" FOREIGN KEY ("user_id") REFERENCES "app_users"("id") ON DELETE CASCADE,
  CONSTRAINT "recommendation_preferences_level" CHECK ("career_level" IN ('student', 'early_career', 'intermediate'))
);

-- ---------------------------------------------------------------- Telegram
CREATE TABLE "telegram_connections" (
  "user_id" UUID NOT NULL,
  "chat_id" BIGINT NOT NULL,
  "telegram_user_id" BIGINT NOT NULL,
  "username" TEXT,
  "active" BOOLEAN NOT NULL DEFAULT true,
  "linked_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "telegram_connections_pkey" PRIMARY KEY ("user_id"),
  CONSTRAINT "telegram_connections_user_fkey" FOREIGN KEY ("user_id") REFERENCES "app_users"("id") ON DELETE CASCADE
);
CREATE UNIQUE INDEX "telegram_connections_chat_id_key" ON "telegram_connections" ("chat_id");

CREATE TABLE "telegram_link_tokens" (
  "token_hash" TEXT NOT NULL,
  "user_id" UUID NOT NULL,
  "expires_at" TIMESTAMPTZ(3) NOT NULL,
  "used_at" TIMESTAMPTZ(3),
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "telegram_link_tokens_pkey" PRIMARY KEY ("token_hash"),
  CONSTRAINT "telegram_link_tokens_user_fkey" FOREIGN KEY ("user_id") REFERENCES "app_users"("id") ON DELETE CASCADE,
  CONSTRAINT "telegram_link_tokens_hash" CHECK ("token_hash" ~ '^[0-9a-f]{64}$')
);
CREATE INDEX "telegram_link_tokens_user_id_idx" ON "telegram_link_tokens" ("user_id");

CREATE TABLE "telegram_state" (
  "id" TEXT NOT NULL DEFAULT 'default',
  "update_offset" BIGINT NOT NULL DEFAULT 0,
  "lease_owner" TEXT,
  "lease_expires_at" TIMESTAMPTZ(3),
  "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "telegram_state_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "telegram_state_lease" CHECK (("lease_owner" IS NULL) = ("lease_expires_at" IS NULL))
);
INSERT INTO "telegram_state" ("id") VALUES ('default');

CREATE TABLE "telegram_processed_updates" (
  "update_id" BIGINT NOT NULL,
  "processed_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "telegram_processed_updates_pkey" PRIMARY KEY ("update_id")
);

CREATE TABLE "notification_preferences" (
  "user_id" UUID NOT NULL,
  "enabled" BOOLEAN NOT NULL DEFAULT true,
  "instant_alerts" BOOLEAN NOT NULL DEFAULT true,
  "daily_digest" BOOLEAN NOT NULL DEFAULT true,
  "weekly_digest" BOOLEAN NOT NULL DEFAULT false,
  "digest_hour" INTEGER NOT NULL DEFAULT 8,
  "min_relevance" INTEGER NOT NULL DEFAULT 55,
  "regions" TEXT[] NOT NULL DEFAULT ARRAY['calgary', 'alberta', 'remote_canada']::TEXT[],
  "role_categories" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  "best_alerts" BOOLEAN NOT NULL DEFAULT true,
  "transferable_alerts" BOOLEAN NOT NULL DEFAULT true,
  "growth_digest" BOOLEAN NOT NULL DEFAULT true,
  "stretch_alerts" BOOLEAN NOT NULL DEFAULT false,
  "quiet_start" INTEGER,
  "quiet_end" INTEGER,
  "time_zone" TEXT NOT NULL DEFAULT 'America/Edmonton',
  "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "notification_preferences_pkey" PRIMARY KEY ("user_id"),
  CONSTRAINT "notification_preferences_user_fkey" FOREIGN KEY ("user_id") REFERENCES "app_users"("id") ON DELETE CASCADE,
  CONSTRAINT "notification_preferences_hour" CHECK ("digest_hour" BETWEEN 0 AND 23),
  CONSTRAINT "notification_preferences_relevance" CHECK ("min_relevance" BETWEEN 0 AND 100),
  CONSTRAINT "notification_preferences_quiet" CHECK (("quiet_start" IS NULL) = ("quiet_end" IS NULL) AND ("quiet_start" IS NULL OR ("quiet_start" BETWEEN 0 AND 1439 AND "quiet_end" BETWEEN 0 AND 1439)))
);

CREATE TABLE "notification_outbox" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "user_id" UUID NOT NULL,
  "type" TEXT NOT NULL,
  "dedupe_key" TEXT NOT NULL,
  "job_id" TEXT,
  "payload" JSONB NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'pending',
  "scheduled_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "attempts" INTEGER NOT NULL DEFAULT 0,
  "lease_owner" TEXT,
  "lease_expires_at" TIMESTAMPTZ(3),
  "last_error" TEXT,
  "sent_at" TIMESTAMPTZ(3),
  "telegram_message_id" BIGINT,
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "notification_outbox_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "notification_outbox_user_fkey" FOREIGN KEY ("user_id") REFERENCES "app_users"("id") ON DELETE CASCADE,
  CONSTRAINT "notification_outbox_job_fkey" FOREIGN KEY ("job_id") REFERENCES "job_postings"("id") ON DELETE SET NULL,
  CONSTRAINT "notification_outbox_status" CHECK ("status" IN ('pending', 'sending', 'sent', 'failed', 'dead', 'cancelled')),
  CONSTRAINT "notification_outbox_type" CHECK ("type" IN (
    'job_alert_best', 'job_alert_transferable', 'job_alert_stretch', 'digest_daily', 'digest_weekly', 'test', 'command_reply',
    'project_proposed', 'project_awaiting_approval', 'project_implementation_started', 'project_milestone_completed',
    'project_tests_passed', 'project_tests_failed', 'project_manual_review_required', 'project_publication_approval_required')),
  CONSTRAINT "notification_outbox_attempts" CHECK ("attempts" >= 0),
  CONSTRAINT "notification_outbox_lease" CHECK (("lease_owner" IS NULL) = ("lease_expires_at" IS NULL))
);
CREATE UNIQUE INDEX "notification_outbox_dedupe_key_key" ON "notification_outbox" ("dedupe_key");
CREATE INDEX "notification_outbox_due_idx" ON "notification_outbox" ("scheduled_at") WHERE "status" IN ('pending', 'failed');
CREATE INDEX "notification_outbox_user_created_idx" ON "notification_outbox" ("user_id", "created_at" DESC);

CREATE TABLE "notification_delivery_attempts" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "outbox_id" UUID NOT NULL,
  "attempted_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "ok" BOOLEAN NOT NULL,
  "http_status" INTEGER,
  "error" TEXT,
  "retry_after_ms" INTEGER,
  CONSTRAINT "notification_delivery_attempts_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "notification_delivery_attempts_outbox_fkey" FOREIGN KEY ("outbox_id") REFERENCES "notification_outbox"("id") ON DELETE CASCADE
);
CREATE INDEX "notification_delivery_attempts_outbox_id_idx" ON "notification_delivery_attempts" ("outbox_id", "attempted_at" DESC);

-- ---------------------------------------------------- Row Level Security
-- Defence in depth for Supabase: browser roles (anon/authenticated) get no
-- policies, so the Data API exposes nothing. Prisma connects as the table
-- owner, which RLS does not restrict; authorization is enforced server-side.
DO $$
DECLARE t record;
BEGIN
  FOR t IN SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename <> '_prisma_migrations' LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t.tablename);
  END LOOP;
END $$;
