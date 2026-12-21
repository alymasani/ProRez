-- LinkedIn discovery source (disabled; the PROREZ_LINKEDIN_DISCOVERY flag also gates every import).
-- Only owner-configured job-alert emails and owner-pasted links are ingested: no LinkedIn API, no scraping.
INSERT INTO "job_sources" ("id", "provider", "label", "description", "enabled", "integration_status", "updated_at")
VALUES ('src-linkedin', 'linkedin', 'LinkedIn (job alerts)', 'Jobs from your own LinkedIn job-alert emails and links you paste. ProRez never signs in to or scrapes LinkedIn.', false, 'not_configured', CURRENT_TIMESTAMP)
ON CONFLICT ("id") DO NOTHING;

-- Idempotency: the existing UNIQUE (source_id, external_id) keeps one observation per LinkedIn job id (and indexes source_id).
