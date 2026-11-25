-- Milestone 3E: new enum values (separate migration: a new enum value cannot
-- be used in the transaction that adds it).
ALTER TYPE "source_provider" ADD VALUE IF NOT EXISTS 'bamboohr';
ALTER TYPE "source_provider" ADD VALUE IF NOT EXISTS 'taleo';
ALTER TYPE "source_provider" ADD VALUE IF NOT EXISTS 'successfactors';
ALTER TYPE "source_provider" ADD VALUE IF NOT EXISTS 'avature';
ALTER TYPE "source_provider" ADD VALUE IF NOT EXISTS 'icims';
CREATE TYPE "job_freshness" AS ENUM ('active', 'uncertain', 'suspected_closed', 'confirmed_closed');
