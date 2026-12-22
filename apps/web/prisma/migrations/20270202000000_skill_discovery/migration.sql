-- Stage 2 GitHub skill discovery (additive only; lib/skill-discovery/).
--
-- repository_skill_scans  one deterministic scan per accessible GitHub repository (read-only data, no AI).
-- skill_inventories       the consolidated Master Skills inventory per user.
--
-- Nothing reads these tables unless PROREZ_SKILL_DISCOVERY=github (worker) or the discovery script runs with --store db.
--
-- Rollback (unset PROREZ_SKILL_DISCOVERY first; nothing else depends on these):
--   DROP TABLE "skill_inventories"; DROP TABLE "repository_skill_scans";
--   DELETE FROM "_prisma_migrations" WHERE "migration_name" = '20270202000000_skill_discovery';

-- CreateTable
CREATE TABLE "repository_skill_scans" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "user_id" UUID NOT NULL,
    "github_repo_id" BIGINT NOT NULL,
    "full_name" TEXT NOT NULL,
    "scan_version" INTEGER NOT NULL,
    "pushed_at" TEXT,
    "head_sha" TEXT,
    "status" TEXT NOT NULL,
    "scan" JSONB NOT NULL,
    "calls" INTEGER NOT NULL DEFAULT 0,
    "scanned_at" TIMESTAMPTZ(3) NOT NULL,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "repository_skill_scans_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "skill_inventories" (
    "user_id" UUID NOT NULL,
    "version" INTEGER NOT NULL,
    "inventory" JSONB NOT NULL,
    "input_hash" TEXT NOT NULL,
    "generated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "skill_inventories_pkey" PRIMARY KEY ("user_id")
);

-- CreateIndex
CREATE UNIQUE INDEX "repository_skill_scans_owner_repo_key" ON "repository_skill_scans"("user_id", "github_repo_id");

-- AddForeignKey
ALTER TABLE "repository_skill_scans" ADD CONSTRAINT "repository_skill_scans_user_fkey" FOREIGN KEY ("user_id") REFERENCES "app_users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "skill_inventories" ADD CONSTRAINT "skill_inventories_user_fkey" FOREIGN KEY ("user_id") REFERENCES "app_users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
