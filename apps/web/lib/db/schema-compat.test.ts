import { describe, expect, it, vi } from "vitest";
import type { PrismaClient } from "../generated/prisma/client";
import { aiPersistenceBlocker, compareSchema, expectedColumns, type RuntimeDataModel } from "./schema-compat";

const dm: RuntimeDataModel = { models: {
  WorkflowRun: { dbName: "workflow_runs", fields: [{ name: "id", kind: "scalar" }, { name: "status", kind: "enum" }, { name: "application", kind: "object" }] },
  ResumeArtifact: { dbName: "resume_artifacts", fields: [{ name: "id", kind: "scalar" }, { name: "contentHash", kind: "scalar", dbName: "content_hash" }] },
  CoverLetterArtifact: { dbName: "cover_letter_artifacts", fields: [{ name: "id", kind: "scalar" }] },
  DocumentCheck: { dbName: "document_checks", fields: [{ name: "id", kind: "scalar" }] },
  ProjectAiUsage: { dbName: "project_ai_usage", fields: [{ name: "id", kind: "scalar" }, { name: "runId", kind: "scalar", dbName: "run_id" }] },
} };
const rows = (drop: string[] = []) => [
  ["workflow_runs", "id"], ["workflow_runs", "status"], ["resume_artifacts", "id"], ["resume_artifacts", "content_hash"],
  ["cover_letter_artifacts", "id"], ["document_checks", "id"], ["project_ai_usage", "id"], ["project_ai_usage", "run_id"],
].filter(([t, c]) => !drop.includes(`${t}.${c}`)).map(([table_name, column_name]) => ({ table_name, column_name }));
const fakeDb = (r: ReturnType<typeof rows>) => ({ _runtimeDataModel: dm, $queryRaw: vi.fn(async () => r) }) as unknown as PrismaClient & { $queryRaw: ReturnType<typeof vi.fn> };

describe("schema compatibility gate for AI work", () => {
  it("expected columns use database names and skip relations", () => {
    expect(expectedColumns(dm, "ResumeArtifact")).toEqual({ table: "resume_artifacts", columns: ["id", "content_hash"] });
    expect(expectedColumns(dm, "WorkflowRun")!.columns).toEqual(["id", "status"]);
  });

  it("reports missing tables and columns", () => {
    const live = new Map([["resume_artifacts", new Set(["id"])]]);
    expect(compareSchema(dm, live, ["ResumeArtifact", "DocumentCheck"])).toEqual([
      { model: "ResumeArtifact", table: "resume_artifacts", missingTable: false, missingColumns: ["content_hash"] },
      { model: "DocumentCheck", table: "document_checks", missingTable: true, missingColumns: [] },
    ]);
  });

  it("a compatible database lets the task run; the result is cached (one query)", async () => {
    const db = fakeDb(rows());
    expect(await aiPersistenceBlocker(db)).toBeNull();
    expect(await aiPersistenceBlocker(db)).toBeNull();
    expect(db.$queryRaw).toHaveBeenCalledTimes(1);
  });

  it("an essential table missing a column blocks before the model call, with an actionable message", async () => {
    const msg = await aiPersistenceBlocker(fakeDb(rows(["resume_artifacts.content_hash"])));
    expect(msg).toMatch(/resume_artifacts \(missing content_hash\).*Nothing was sent to the model.*migrate deploy/);
  });

  it("missing optional telemetry columns (the 2026-12-12 incident shape) do not block; they are reported", async () => {
    const reports: unknown[] = [];
    expect(await aiPersistenceBlocker(fakeDb(rows(["project_ai_usage.run_id"])), { onReport: (r) => reports.push(r) })).toBeNull();
    expect(reports[0]).toMatchObject({ ok: true, optional: [{ table: "project_ai_usage", missingColumns: ["run_id"] }] });
  });

  it("a failed check is reported and does not block; a failure result is re-checked after 60 s", async () => {
    const broken = { _runtimeDataModel: dm, $queryRaw: vi.fn(async () => { throw new Error("permission denied"); }) } as unknown as PrismaClient;
    const seen: { unavailable?: string }[] = [];
    expect(await aiPersistenceBlocker(broken, { onReport: (r) => seen.push(r) })).toBeNull();
    expect(seen[0].unavailable).toMatch(/permission denied/);
    const bad = fakeDb(rows(["document_checks.id"]));
    const t0 = new Date("2026-12-13T00:00:00Z");
    expect(await aiPersistenceBlocker(bad, { now: t0 })).not.toBeNull();
    (bad.$queryRaw as ReturnType<typeof vi.fn>).mockResolvedValue(rows());
    expect(await aiPersistenceBlocker(bad, { now: new Date(t0.getTime() + 30_000) })).not.toBeNull();
    expect(await aiPersistenceBlocker(bad, { now: new Date(t0.getTime() + 61_000) })).toBeNull();
  });
});
