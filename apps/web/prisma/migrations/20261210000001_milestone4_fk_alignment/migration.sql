-- Milestone 4: align foreign keys (ON UPDATE CASCADE) and index names with the Prisma schema. New, empty tables only.
-- DropForeignKey
ALTER TABLE "career_document_versions" DROP CONSTRAINT "career_document_versions_document_fkey";

-- DropForeignKey
ALTER TABLE "career_documents" DROP CONSTRAINT "career_documents_application_fkey";

-- DropForeignKey
ALTER TABLE "career_documents" DROP CONSTRAINT "career_documents_job_fkey";

-- DropForeignKey
ALTER TABLE "career_documents" DROP CONSTRAINT "career_documents_user_fkey";

-- DropForeignKey
ALTER TABLE "experiences" DROP CONSTRAINT "experiences_user_fkey";

-- DropForeignKey
ALTER TABLE "job_recommendations" DROP CONSTRAINT "job_recommendations_job_fkey";

-- DropForeignKey
ALTER TABLE "job_recommendations" DROP CONSTRAINT "job_recommendations_user_fkey";

-- DropForeignKey
ALTER TABLE "notification_delivery_attempts" DROP CONSTRAINT "notification_delivery_attempts_outbox_fkey";

-- DropForeignKey
ALTER TABLE "notification_outbox" DROP CONSTRAINT "notification_outbox_job_fkey";

-- DropForeignKey
ALTER TABLE "notification_outbox" DROP CONSTRAINT "notification_outbox_user_fkey";

-- DropForeignKey
ALTER TABLE "notification_preferences" DROP CONSTRAINT "notification_preferences_user_fkey";

-- DropForeignKey
ALTER TABLE "recommendation_feedback" DROP CONSTRAINT "recommendation_feedback_job_fkey";

-- DropForeignKey
ALTER TABLE "recommendation_feedback" DROP CONSTRAINT "recommendation_feedback_user_fkey";

-- DropForeignKey
ALTER TABLE "recommendation_preferences" DROP CONSTRAINT "recommendation_preferences_user_fkey";

-- DropForeignKey
ALTER TABLE "skill_aliases" DROP CONSTRAINT "skill_aliases_skill_fkey";

-- DropForeignKey
ALTER TABLE "skill_evidence" DROP CONSTRAINT "skill_evidence_experience_fkey";

-- DropForeignKey
ALTER TABLE "skill_evidence" DROP CONSTRAINT "skill_evidence_skill_fkey";

-- DropForeignKey
ALTER TABLE "skill_evidence" DROP CONSTRAINT "skill_evidence_user_fkey";

-- DropForeignKey
ALTER TABLE "skill_relationships" DROP CONSTRAINT "skill_relationships_from_fkey";

-- DropForeignKey
ALTER TABLE "skill_relationships" DROP CONSTRAINT "skill_relationships_to_fkey";

-- DropForeignKey
ALTER TABLE "skills" DROP CONSTRAINT "skills_parent_fkey";

-- DropForeignKey
ALTER TABLE "telegram_connections" DROP CONSTRAINT "telegram_connections_user_fkey";

-- DropForeignKey
ALTER TABLE "telegram_link_tokens" DROP CONSTRAINT "telegram_link_tokens_user_fkey";

-- DropForeignKey
ALTER TABLE "user_skills" DROP CONSTRAINT "user_skills_skill_fkey";

-- DropForeignKey
ALTER TABLE "user_skills" DROP CONSTRAINT "user_skills_user_fkey";

-- AddForeignKey
ALTER TABLE "career_documents" ADD CONSTRAINT "career_documents_user_fkey" FOREIGN KEY ("user_id") REFERENCES "app_users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "career_documents" ADD CONSTRAINT "career_documents_job_fkey" FOREIGN KEY ("job_id") REFERENCES "job_postings"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "career_documents" ADD CONSTRAINT "career_documents_application_fkey" FOREIGN KEY ("application_id") REFERENCES "applications"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "career_document_versions" ADD CONSTRAINT "career_document_versions_document_fkey" FOREIGN KEY ("document_id") REFERENCES "career_documents"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "skills" ADD CONSTRAINT "skills_parent_fkey" FOREIGN KEY ("parent_id") REFERENCES "skills"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "skill_aliases" ADD CONSTRAINT "skill_aliases_skill_fkey" FOREIGN KEY ("skill_id") REFERENCES "skills"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "skill_relationships" ADD CONSTRAINT "skill_relationships_from_fkey" FOREIGN KEY ("from_id") REFERENCES "skills"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "skill_relationships" ADD CONSTRAINT "skill_relationships_to_fkey" FOREIGN KEY ("to_id") REFERENCES "skills"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "user_skills" ADD CONSTRAINT "user_skills_user_fkey" FOREIGN KEY ("user_id") REFERENCES "app_users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "user_skills" ADD CONSTRAINT "user_skills_skill_fkey" FOREIGN KEY ("skill_id") REFERENCES "skills"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "experiences" ADD CONSTRAINT "experiences_user_fkey" FOREIGN KEY ("user_id") REFERENCES "app_users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "skill_evidence" ADD CONSTRAINT "skill_evidence_user_fkey" FOREIGN KEY ("user_id") REFERENCES "app_users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "skill_evidence" ADD CONSTRAINT "skill_evidence_skill_fkey" FOREIGN KEY ("skill_id") REFERENCES "skills"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "skill_evidence" ADD CONSTRAINT "skill_evidence_experience_fkey" FOREIGN KEY ("experience_id") REFERENCES "experiences"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "job_recommendations" ADD CONSTRAINT "job_recommendations_user_fkey" FOREIGN KEY ("user_id") REFERENCES "app_users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "job_recommendations" ADD CONSTRAINT "job_recommendations_job_fkey" FOREIGN KEY ("job_id") REFERENCES "job_postings"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "recommendation_feedback" ADD CONSTRAINT "recommendation_feedback_user_fkey" FOREIGN KEY ("user_id") REFERENCES "app_users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "recommendation_feedback" ADD CONSTRAINT "recommendation_feedback_job_fkey" FOREIGN KEY ("job_id") REFERENCES "job_postings"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "recommendation_preferences" ADD CONSTRAINT "recommendation_preferences_user_fkey" FOREIGN KEY ("user_id") REFERENCES "app_users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "telegram_connections" ADD CONSTRAINT "telegram_connections_user_fkey" FOREIGN KEY ("user_id") REFERENCES "app_users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "telegram_link_tokens" ADD CONSTRAINT "telegram_link_tokens_user_fkey" FOREIGN KEY ("user_id") REFERENCES "app_users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "notification_preferences" ADD CONSTRAINT "notification_preferences_user_fkey" FOREIGN KEY ("user_id") REFERENCES "app_users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "notification_outbox" ADD CONSTRAINT "notification_outbox_user_fkey" FOREIGN KEY ("user_id") REFERENCES "app_users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "notification_outbox" ADD CONSTRAINT "notification_outbox_job_fkey" FOREIGN KEY ("job_id") REFERENCES "job_postings"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "notification_delivery_attempts" ADD CONSTRAINT "notification_delivery_attempts_outbox_fkey" FOREIGN KEY ("outbox_id") REFERENCES "notification_outbox"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- RenameIndex
ALTER INDEX "career_documents_user_id_idx" RENAME TO "career_documents_user_id_updated_at_idx";

-- RenameIndex
ALTER INDEX "experiences_user_id_idx" RENAME TO "experiences_user_id_kind_idx";

-- RenameIndex
ALTER INDEX "notification_delivery_attempts_outbox_id_idx" RENAME TO "notification_delivery_attempts_outbox_id_attempted_at_idx";

