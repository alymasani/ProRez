ALTER TABLE "career_document_versions" ADD COLUMN "structured_content" JSONB;

ALTER TABLE "career_document_versions"
  ADD CONSTRAINT "career_document_versions_structured_content_object"
  CHECK ("structured_content" IS NULL OR jsonb_typeof("structured_content") = 'object');

CREATE OR REPLACE FUNCTION "career_document_versions_immutable"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (to_jsonb(NEW) - 'status') IS DISTINCT FROM (to_jsonb(OLD) - 'status') THEN
    RAISE EXCEPTION 'career document versions are immutable';
  END IF;
  IF OLD."status" = 'saved' AND NEW."status" <> 'saved' THEN
    RAISE EXCEPTION 'a saved document version cannot return to draft';
  END IF;
  RETURN NEW;
END $$;

CREATE UNIQUE INDEX "experiences_owner_source_key" ON "experiences" ("user_id", "source_ref");
CREATE UNIQUE INDEX "experiences_id_owner_key" ON "experiences" ("id", "user_id");
ALTER TABLE "skill_evidence" DROP CONSTRAINT "skill_evidence_experience_fkey";
ALTER TABLE "skill_evidence" ADD CONSTRAINT "skill_evidence_experience_fkey"
  FOREIGN KEY ("experience_id", "user_id") REFERENCES "experiences" ("id", "user_id")
  ON DELETE CASCADE ON UPDATE CASCADE;
CREATE INDEX "notification_outbox_expired_lease_idx" ON "notification_outbox" ("lease_expires_at") WHERE "status" = 'sending';
