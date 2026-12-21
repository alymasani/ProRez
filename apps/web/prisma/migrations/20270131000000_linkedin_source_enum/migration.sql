-- Workstream C (LinkedIn discovery): a discovery source provider for LinkedIn job alerts and owner-pasted links.
-- Separate migration: a new enum value cannot be used in the transaction that adds it.
ALTER TYPE "source_provider" ADD VALUE IF NOT EXISTS 'linkedin';
