-- Telegram maintenance patch (2026-12-10): optional technical-internship alerts.
ALTER TABLE "notification_preferences" ADD COLUMN "technical_internships" BOOLEAN NOT NULL DEFAULT false;

ALTER TABLE "notification_outbox" DROP CONSTRAINT "notification_outbox_type";
ALTER TABLE "notification_outbox" ADD CONSTRAINT "notification_outbox_type" CHECK ("type" IN (
  'job_alert_best', 'job_alert_transferable', 'job_alert_stretch', 'job_alert_internship', 'digest_daily', 'digest_weekly', 'test', 'command_reply',
  'project_proposed', 'project_awaiting_approval', 'project_implementation_started', 'project_milestone_completed',
  'project_tests_passed', 'project_tests_failed', 'project_manual_review_required', 'project_publication_approval_required',
  'project_published'));
