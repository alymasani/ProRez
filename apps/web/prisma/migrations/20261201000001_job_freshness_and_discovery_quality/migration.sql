-- Milestone 3E. Additive only: existing rows keep their values (freshness
-- defaults to 'active', which matches every currently open sighting).

-- Job sources for the new providers, mirroring the existing ATS rows.
INSERT INTO "job_sources" ("id", "provider", "label", "description", "enabled", "integration_status", "updated_at")
SELECT v.id, v.provider::"source_provider", v.label, v.description, g."enabled", g."integration_status", CURRENT_TIMESTAMP
FROM (VALUES
  ('src-bamboohr', 'bamboohr', 'BambooHR job boards', 'Public BambooHR careers pages ({company}.bamboohr.com/careers).'),
  ('src-taleo', 'taleo', 'Oracle Taleo career sections', 'Public Taleo Enterprise career sections ({tenant}.taleo.net/careersection/{section}).'),
  ('src-successfactors', 'successfactors', 'SAP SuccessFactors career sites', 'Public SuccessFactors Recruiting Marketing career sites (job sitemaps).'),
  ('src-avature', 'avature', 'Avature career portals', 'Public Avature career portals (job feeds and sitemaps).'),
  ('src-icims', 'icims', 'iCIMS career portals', 'iCIMS portals are recognised; most disallow automated access (robots.txt).')
) AS v(id, provider, label, description)
CROSS JOIN (SELECT "enabled", "integration_status" FROM "job_sources" WHERE "provider" = 'greenhouse') g
ON CONFLICT ("provider") DO NOTHING;

-- Provider and identifier rules (earlier providers unchanged).
ALTER TABLE "employer_boards" DROP CONSTRAINT "employer_boards_source_provider";
ALTER TABLE "employer_boards" ADD CONSTRAINT "employer_boards_source_provider" CHECK ("provider"::text IN
  ('greenhouse', 'lever', 'ashby', 'smartrecruiters', 'workday', 'company_site', 'bamboohr', 'taleo', 'successfactors', 'avature', 'icims'));
ALTER TABLE "employer_boards" DROP CONSTRAINT "employer_boards_token_format";
ALTER TABLE "employer_boards" ADD CONSTRAINT "employer_boards_token_format" CHECK (
  CASE "provider"::text
    WHEN 'workday' THEN "board_token" ~ '^[a-z0-9][a-z0-9.-]{0,120}(/[a-z0-9][a-z0-9._-]{0,120}){1,2}$'
    WHEN 'company_site' THEN "board_token" ~ '^[a-z0-9][a-z0-9.-]{0,252}(/[A-Za-z0-9._~%!$&''()*+,;=:@-]*)*$' AND length("board_token") <= 500
    WHEN 'avature' THEN "board_token" ~ '^[a-z0-9][a-z0-9.-]{0,252}(/[A-Za-z0-9._-]+){1,2}$'
    WHEN 'successfactors' THEN "board_token" ~ '^[a-z0-9][a-z0-9.-]{0,252}$'
    WHEN 'taleo' THEN "board_token" ~ '^[a-z0-9][a-z0-9-]{0,62}/[a-z0-9][a-z0-9._-]{0,80}$'
    WHEN 'bamboohr' THEN "board_token" ~ '^[a-z0-9][a-z0-9-]{0,62}$'
    WHEN 'icims' THEN "board_token" ~ '^[a-z0-9][a-z0-9-]{0,62}$'
    ELSE "board_token" ~ '^[a-z0-9][a-z0-9._-]{0,99}$'
  END);
ALTER TABLE "employer_boards" DROP CONSTRAINT "employer_boards_strategy";
ALTER TABLE "employer_boards" ADD CONSTRAINT "employer_boards_strategy" CHECK ("extraction_strategy" IS NULL OR "extraction_strategy" IN
  ('ats_api', 'workday_cxs', 'json_ld', 'sitemap', 'static_html', 'rendered', 'provider_json', 'provider_feed'));

ALTER TABLE "discovery_candidates" DROP CONSTRAINT "discovery_candidates_source_provider";
ALTER TABLE "discovery_candidates" ADD CONSTRAINT "discovery_candidates_source_provider" CHECK ("provider"::text IN
  ('greenhouse', 'lever', 'ashby', 'smartrecruiters', 'workday', 'company_site', 'bamboohr', 'taleo', 'successfactors', 'avature', 'icims'));
ALTER TABLE "discovery_candidates" DROP CONSTRAINT "discovery_candidates_token_format";
ALTER TABLE "discovery_candidates" ADD CONSTRAINT "discovery_candidates_token_format" CHECK (
  CASE "provider"::text
    WHEN 'workday' THEN "board_token" ~ '^[a-z0-9][a-z0-9.-]{0,120}(/[a-z0-9][a-z0-9._-]{0,120}){1,2}$'
    WHEN 'company_site' THEN "board_token" ~ '^[a-z0-9][a-z0-9.-]{0,252}(/[A-Za-z0-9._~%!$&''()*+,;=:@-]*)*$' AND length("board_token") <= 500
    WHEN 'avature' THEN "board_token" ~ '^[a-z0-9][a-z0-9.-]{0,252}(/[A-Za-z0-9._-]+){1,2}$'
    WHEN 'successfactors' THEN "board_token" ~ '^[a-z0-9][a-z0-9.-]{0,252}$'
    WHEN 'taleo' THEN "board_token" ~ '^[a-z0-9][a-z0-9-]{0,62}/[a-z0-9][a-z0-9._-]{0,80}$'
    WHEN 'bamboohr' THEN "board_token" ~ '^[a-z0-9][a-z0-9-]{0,62}$'
    WHEN 'icims' THEN "board_token" ~ '^[a-z0-9][a-z0-9-]{0,62}$'
    ELSE "board_token" ~ '^[a-z0-9][a-z0-9._-]{0,99}$'
  END);

ALTER TABLE "source_observations" DROP CONSTRAINT "source_observations_ats_provider";
ALTER TABLE "source_observations" ADD CONSTRAINT "source_observations_ats_provider" CHECK ("ats_provider" IS NULL OR "ats_provider"::text IN
  ('greenhouse', 'lever', 'ashby', 'smartrecruiters', 'workday', 'company_site', 'bamboohr', 'taleo', 'successfactors', 'avature', 'icims'));

-- Job-level freshness (per sighting) and revalidation scheduling/lease.
ALTER TABLE "source_observations"
  ADD COLUMN "freshness" "job_freshness" NOT NULL DEFAULT 'active',
  ADD COLUMN "freshness_changed_at" TIMESTAMPTZ(3),
  ADD COLUMN "closed_by" TEXT,
  ADD COLUMN "last_revalidated_at" TIMESTAMPTZ(3),
  ADD COLUMN "next_revalidation_at" TIMESTAMPTZ(3),
  ADD COLUMN "revalidation_lease_owner" TEXT,
  ADD COLUMN "revalidation_lease_expires_at" TIMESTAMPTZ(3),
  ADD COLUMN "ambiguous_checks" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "closure_signals" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "first_closure_signal_at" TIMESTAMPTZ(3);
ALTER TABLE "source_observations" ADD CONSTRAINT "source_observations_closed_by" CHECK ("closed_by" IS NULL OR "closed_by" IN ('snapshot', 'revalidation'));
ALTER TABLE "source_observations" ADD CONSTRAINT "source_observations_revalidation_lease" CHECK (("revalidation_lease_owner" IS NULL) = ("revalidation_lease_expires_at" IS NULL));
ALTER TABLE "source_observations" ADD CONSTRAINT "source_observations_revalidation_counts" CHECK ("ambiguous_checks" >= 0 AND "closure_signals" >= 0);
-- Existing closed sightings were closed by complete snapshots.
UPDATE "source_observations" SET "closed_by" = 'snapshot', "freshness" = 'confirmed_closed' WHERE "closed_at" IS NOT NULL;
CREATE INDEX "source_observations_revalidation_due_idx" ON "source_observations" ("next_revalidation_at")
  WHERE "board_id" IS NOT NULL AND "source_url" IS NOT NULL;
CREATE INDEX "source_observations_freshness_idx" ON "source_observations" ("freshness");

CREATE TABLE "job_revalidations" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "observation_id" UUID NOT NULL,
  "checked_at" TIMESTAMPTZ(3) NOT NULL,
  "outcome" TEXT NOT NULL,
  "evidence" TEXT,
  "http_status" INTEGER,
  "detail" TEXT,
  "freshness_before" "job_freshness" NOT NULL,
  "freshness_after" "job_freshness" NOT NULL,
  "duration_ms" INTEGER,
  CONSTRAINT "job_revalidations_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "job_revalidations_observation_id_fkey" FOREIGN KEY ("observation_id") REFERENCES "source_observations"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "job_revalidations_outcome" CHECK ("outcome" IN ('active', 'closure_signal', 'ambiguous', 'blocked')),
  CONSTRAINT "job_revalidations_detail_length" CHECK ("detail" IS NULL OR char_length("detail") <= 500)
);
CREATE INDEX "job_revalidations_observation_id_checked_at_idx" ON "job_revalidations" ("observation_id", "checked_at" DESC);
CREATE INDEX "job_revalidations_checked_at_idx" ON "job_revalidations" ("checked_at" DESC);

-- Discovery quality: per-query yield and separated verification stages.
ALTER TABLE "discovery_queries"
  ADD COLUMN "credits" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "recognized" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "registered" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "discovery_queries" ADD CONSTRAINT "discovery_queries_yield_non_negative" CHECK ("credits" >= 0 AND "recognized" >= 0 AND "registered" >= 0);
ALTER TABLE "discovery_candidates"
  ADD COLUMN "board_verified_at" TIMESTAMPTZ(3),
  ADD COLUMN "identity_verified_at" TIMESTAMPTZ(3),
  ADD COLUMN "ownership_verified_at" TIMESTAMPTZ(3),
  ADD COLUMN "approved_at" TIMESTAMPTZ(3);
-- Backfill stages from existing evidence-derived statuses.
UPDATE "discovery_candidates" SET "board_verified_at" = "last_verified_at" WHERE "status" IN ('verified', 'pending_review', 'registered') AND "last_verified_at" IS NOT NULL;
UPDATE "discovery_candidates" SET "ownership_verified_at" = "last_verified_at", "identity_verified_at" = "last_verified_at"
  WHERE "status" IN ('verified', 'registered') AND "company_domain" IS NOT NULL AND "last_verified_at" IS NOT NULL
    AND EXISTS (SELECT 1 FROM "discovery_evidence" e WHERE e."candidate_id" = "discovery_candidates"."id" AND e."status" = 'validated' AND e."type" IN ('official_site_link', 'official_site_redirect'));
UPDATE "discovery_candidates" SET "approved_at" = "updated_at" WHERE "status" = 'registered';
CREATE INDEX "discovery_candidates_status_first_discovered_at_idx" ON "discovery_candidates" ("status", "first_discovered_at");
CREATE INDEX "board_sync_runs_started_at_idx" ON "board_sync_runs" ("started_at" DESC);
