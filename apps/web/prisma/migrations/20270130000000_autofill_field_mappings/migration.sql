-- Resolver v2 field knowledge base (additive only).
--
-- autofill_field_mappings  owner-scoped "question -> canonical field" mappings (never an answer value).
--   status   proposed  (AI identification, unreviewed; expires, re-evaluated when the canonical vocabulary changes)
--            confirmed (the owner approved an application whose review DISPLAYED this question and its answer)
--            verified  (explicit owner correction or confirmation)   rejected (owner: not a profile field)
--            disabled  (owner: outdated, ignored)
--   approvals          approval history (authorization id, snapshot hash/version, question and answer shown), max 10
--   fill_verified_*    browser execution evidence only (never promotes a mapping)
--   qualifiers         jurisdiction / temporal / polarity the mapping was made for (must match to be reused)
--   scope              global | provider:<ats> | host:<hostname>
--
-- Code reads this table best-effort: until the migration is applied, the knowledge base is empty and writes are skipped.
--
-- Rollback (before any row must be kept):
--   DROP TABLE "autofill_field_mappings";
--   DELETE FROM "_prisma_migrations" WHERE "migration_name" = '20270130000000_autofill_field_mappings';

-- CreateTable
CREATE TABLE "autofill_field_mappings" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "user_id" UUID NOT NULL,
    "scope" TEXT NOT NULL DEFAULT 'global',
    "question_normalized" TEXT NOT NULL,
    "control_class" TEXT NOT NULL,
    "options_signature" TEXT NOT NULL DEFAULT '',
    "canonical_id" TEXT,
    "status" TEXT NOT NULL,
    "source" TEXT NOT NULL,
    "confidence" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "qualifiers" JSONB NOT NULL DEFAULT '{}',
    "canonical_version" TEXT NOT NULL DEFAULT '',
    "version" INTEGER NOT NULL DEFAULT 1,
    "approvals" JSONB NOT NULL DEFAULT '[]',
    "status_reason" TEXT,
    "contradictions" INTEGER NOT NULL DEFAULT 0,
    "fill_verified_count" INTEGER NOT NULL DEFAULT 0,
    "last_fill_verified_at" TIMESTAMPTZ(3),
    "expires_at" TIMESTAMPTZ(3),
    "hits" INTEGER NOT NULL DEFAULT 0,
    "last_used_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "autofill_field_mappings_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "autofill_field_mappings_key" ON "autofill_field_mappings"("user_id", "scope", "question_normalized", "control_class", "options_signature");

-- AddForeignKey
ALTER TABLE "autofill_field_mappings" ADD CONSTRAINT "autofill_field_mappings_user_fkey" FOREIGN KEY ("user_id") REFERENCES "app_users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "autofill_field_mappings" ADD CONSTRAINT "autofill_field_mappings_status" CHECK ("status" IN ('proposed', 'confirmed', 'verified', 'rejected', 'disabled'));
ALTER TABLE "autofill_field_mappings" ADD CONSTRAINT "autofill_field_mappings_source" CHECK ("source" IN ('owner', 'ai', 'semantic'));
ALTER TABLE "autofill_field_mappings" ADD CONSTRAINT "autofill_field_mappings_rejected" CHECK ("status" <> 'rejected' OR "canonical_id" IS NULL);
ALTER TABLE "autofill_field_mappings" ADD CONSTRAINT "autofill_field_mappings_confirmed" CHECK ("status" NOT IN ('confirmed', 'verified') OR "canonical_id" IS NOT NULL);
ALTER TABLE "autofill_field_mappings" ADD CONSTRAINT "autofill_field_mappings_confidence" CHECK ("confidence" >= 0 AND "confidence" <= 1);
ALTER TABLE "autofill_field_mappings" ADD CONSTRAINT "autofill_field_mappings_scope" CHECK ("scope" ~ '^(global|provider:[a-z0-9_-]{2,40}|host:[a-z0-9.-]{3,200})$');

-- Same Data API posture as every other application table (row security on, no browser-role policies or grants).
DO $$
BEGIN
  ALTER TABLE public."autofill_field_mappings" ENABLE ROW LEVEL SECURITY;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN REVOKE ALL ON public."autofill_field_mappings" FROM anon; END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN REVOKE ALL ON public."autofill_field_mappings" FROM authenticated; END IF;
END $$;
