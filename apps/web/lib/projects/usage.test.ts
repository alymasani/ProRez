/** recordAiUsage against an unmigrated or failing database: telemetry is optional and never fails the base row. */
import { describe, expect, it, vi } from "vitest";
import type { PrismaClient } from "../generated/prisma/client";
import { recordAiUsage, telemetryValues } from "./usage";

function fakeDb(columns: string[] | Error, update?: Error) {
  const create = vi.fn(async () => ({ id: "00000000-0000-0000-0000-000000000001" }));
  const executeRaw = vi.fn(async () => { if (update) throw update; return 1; });
  const db = { projectAiUsage: { create }, $queryRaw: vi.fn(async () => { if (columns instanceof Error) throw columns; return columns.map((column_name) => ({ column_name })); }), $executeRaw: executeRaw } as unknown as PrismaClient;
  return { db, create, executeRaw };
}
const row = { userId: "u", purpose: "p", provider: "codex", telemetry: { requestedModel: "m", completionStatus: "succeeded" as const } };

describe("recordAiUsage telemetry", () => {
  it("writes only the base row when the telemetry columns are missing (unmigrated production)", async () => {
    const f = fakeDb(["run_id"]);
    await recordAiUsage(f.db, row);
    expect(f.create).toHaveBeenCalledOnce();
    expect(f.executeRaw).not.toHaveBeenCalled();
  });
  it("never throws when the column check or the telemetry update fails", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    await expect(recordAiUsage(fakeDb(new Error("boom")).db, row)).resolves.toBeUndefined();
    const all = (await import("./usage")).TELEMETRY_COLUMNS as readonly string[];
    const f = fakeDb([...all], new Error("column does not exist"));
    await expect(recordAiUsage(f.db, row)).resolves.toBeUndefined();
    expect(f.executeRaw).toHaveBeenCalledOnce();
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });
  it("skips the provider rows that never count (local, fixture)", async () => {
    const f = fakeDb([]);
    await recordAiUsage(f.db, { ...row, provider: "fixture" });
    expect(f.create).not.toHaveBeenCalled();
  });
  it("maps unknown or invalid values to NULL, never to 0", () => {
    const v = telemetryValues({ cachedInputTokens: null, startedAt: "not a date", modelCalls: Number.NaN, requestedModel: "" });
    expect(v).toMatchObject({ cached_input_tokens: null, started_at: null, model_calls: null, requested_model: null });
  });
});
