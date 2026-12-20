-- Adaptive source health and traffic policy (additive only; lib/ats/source-policy.ts).
--
-- source_health   one row per board of a governed provider (PROREZ_SOURCE_GOVERNOR, e.g. "workday"):
--                 healthy | degraded | blocked | recovering | manual_only, cooldown and counters.
-- source_traffic  one row per governed provider: UTC-day request budget, the one-sync slot (lease)
--                 and the last request time, shared by the worker and the web process.
--
-- Nothing reads these tables unless PROREZ_SOURCE_GOVERNOR is set.
--
-- Rollback (unset PROREZ_SOURCE_GOVERNOR first; no other table depends on these):
--   DROP TABLE "source_health"; DROP TABLE "source_traffic";
--   DELETE FROM "_prisma_migrations" WHERE "migration_name" = '20270201000000_source_health';

-- CreateTable
CREATE TABLE "source_health" (
    "board_id" UUID NOT NULL,
    "provider" "source_provider" NOT NULL,
    "state" TEXT NOT NULL DEFAULT 'healthy',
    "state_since" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "reason" TEXT,
    "blocked_count" INTEGER NOT NULL DEFAULT 0,
    "recovery_successes" INTEGER NOT NULL DEFAULT 0,
    "consecutive_failures" INTEGER NOT NULL DEFAULT 0,
    "cooldown_until" TIMESTAMPTZ(3),
    "last_outcome" TEXT,
    "last_requests" INTEGER,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "source_health_pkey" PRIMARY KEY ("board_id")
);

-- CreateTable
CREATE TABLE "source_traffic" (
    "provider" "source_provider" NOT NULL,
    "budget_day" TEXT NOT NULL,
    "requests_used" INTEGER NOT NULL DEFAULT 0,
    "lease_owner" TEXT,
    "lease_expires_at" TIMESTAMPTZ(3),
    "last_request_at" TIMESTAMPTZ(3),
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "source_traffic_pkey" PRIMARY KEY ("provider")
);

-- CreateIndex
CREATE INDEX "source_health_provider_state_idx" ON "source_health"("provider", "state");

-- AddForeignKey
ALTER TABLE "source_health" ADD CONSTRAINT "source_health_board_id_fkey" FOREIGN KEY ("board_id") REFERENCES "employer_boards"("id") ON DELETE CASCADE ON UPDATE CASCADE;
