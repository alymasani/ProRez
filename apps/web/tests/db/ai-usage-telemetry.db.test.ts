/** Telemetry persistence on a migrated database (synthetic rows, 0 model calls). */
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { recordAiUsage, resetTelemetryColumnCache, telemetryColumnsPresent } from "@/lib/projects/usage";
import { createTestPrisma, truncateAll } from "./helpers";
import { seedOwner } from "./m20-seed";

const db = createTestPrisma();
afterAll(async () => { await db.$disconnect(); });
beforeEach(async () => { await truncateAll(db); resetTelemetryColumnCache(db); });

type Row = { requested_model: string | null; reasoning_effort: string | null; cached_input_tokens: number | null; reasoning_output_tokens: number | null; completion_status: string | null; started_at: Date | null; subscription_limits: unknown; input_tokens: number };

describe("AI usage telemetry columns", () => {
  it("are present on the migrated test database", async () => {
    expect(await telemetryColumnsPresent(db)).toBe(true);
  });

  it("are written alongside the base row when telemetry is given; unknown values stay NULL", async () => {
    const userId = await seedOwner(db);
    await recordAiUsage(db, {
      userId, purpose: "studio.generate", provider: "codex", model: "gpt-6.3-astra", inputTokens: 22000, outputTokens: 2300,
      telemetry: { requestedModel: "gpt-6.3-astra", reasoningEffort: "medium", cachedInputTokens: 12000, reasoningOutputTokens: null, completionStatus: "succeeded", startedAt: "2026-12-14T10:00:00.000Z", subscriptionLimits: null },
    });
    const [r] = await db.$queryRaw<Row[]>`SELECT * FROM project_ai_usage WHERE user_id = ${userId}::uuid`;
    expect(r).toMatchObject({ requested_model: "gpt-6.3-astra", reasoning_effort: "medium", cached_input_tokens: 12000, reasoning_output_tokens: null, completion_status: "succeeded", input_tokens: 22000, subscription_limits: null });
    expect(r.started_at?.toISOString()).toBe("2026-12-14T10:00:00.000Z");
  });

  it("leaves them NULL when no telemetry is given (base row unchanged)", async () => {
    const userId = await seedOwner(db);
    await recordAiUsage(db, { userId, purpose: "p", provider: "codex", model: "m", inputTokens: 5, outputTokens: 1 });
    const [r] = await db.$queryRaw<Row[]>`SELECT * FROM project_ai_usage WHERE user_id = ${userId}::uuid`;
    expect(r).toMatchObject({ requested_model: null, completion_status: null, input_tokens: 5 });
  });
});
