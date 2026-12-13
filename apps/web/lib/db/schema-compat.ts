/**
 * Database schema compatibility for AI work (2026-12-13).
 *
 * Why: a Prisma schema that declared columns production did not have yet made every read of `project_ai_usage`
 * fail; a model call could then succeed and its result fail to persist. This check compares the columns the generated
 * client expects (its runtime data model) with `information_schema`, once, and caches the answer, so an AI task is
 * refused BEFORE any model call when a table it must write is missing columns.
 *
 * Policies:
 * - Essential persistence (task runs, résumé and letter versions, document checks): incompatible → the task fails
 *   before the model call with an actionable message (run `prisma migrate deploy`, restart the worker).
 * - Optional telemetry (`project_ai_usage`): incompatible → logged once; usage recording stays best-effort (every
 *   recording site already catches) and the task runs.
 * One small `information_schema` query per cache period (10 min when compatible, 60 s after a failure), not per call.
 */
import type { PrismaClient } from "../generated/prisma/client";

export const ESSENTIAL_AI_MODELS = ["WorkflowRun", "ResumeArtifact", "CoverLetterArtifact", "DocumentCheck"] as const;
export const OPTIONAL_AI_MODELS = ["ProjectAiUsage"] as const;

interface RuntimeField { name: string; kind: string; dbName?: string | null }
interface RuntimeModel { fields: RuntimeField[]; dbName?: string | null }
export interface RuntimeDataModel { models: Record<string, RuntimeModel> }

export interface TableGap { model: string; table: string; missingTable: boolean; missingColumns: string[] }
export interface CompatReport { ok: boolean; essential: TableGap[]; optional: TableGap[]; checkedAt: Date; unavailable?: string }

/** Table and column names the generated client reads and writes for a model (scalars and enums only). */
export function expectedColumns(dm: RuntimeDataModel, model: string): { table: string; columns: string[] } | null {
  const m = dm.models[model];
  if (!m) return null;
  return { table: m.dbName ?? model, columns: m.fields.filter((f) => f.kind === "scalar" || f.kind === "enum").map((f) => f.dbName ?? f.name) };
}

/** Pure comparison: expected columns per model against the live columns per table. */
export function compareSchema(dm: RuntimeDataModel, live: Map<string, Set<string>>, models: readonly string[]): TableGap[] {
  const gaps: TableGap[] = [];
  for (const model of models) {
    const exp = expectedColumns(dm, model);
    if (!exp) continue;
    const have = live.get(exp.table);
    if (!have) { gaps.push({ model, table: exp.table, missingTable: true, missingColumns: [] }); continue; }
    const missing = exp.columns.filter((c) => !have.has(c));
    if (missing.length) gaps.push({ model, table: exp.table, missingTable: false, missingColumns: missing });
  }
  return gaps;
}

function runtimeModel(db: PrismaClient): RuntimeDataModel | null {
  const dm = (db as unknown as { _runtimeDataModel?: RuntimeDataModel })._runtimeDataModel;
  return dm && typeof dm === "object" && dm.models ? dm : null;
}

export async function checkSchemaCompat(db: PrismaClient, now = new Date()): Promise<CompatReport> {
  const dm = runtimeModel(db);
  if (!dm) return { ok: true, essential: [], optional: [], checkedAt: now, unavailable: "client data model not exposed; check skipped" };
  const models = [...ESSENTIAL_AI_MODELS, ...OPTIONAL_AI_MODELS];
  const tables = models.map((m) => expectedColumns(dm, m)?.table).filter((t): t is string => !!t);
  const rows = await db.$queryRaw<{ table_name: string; column_name: string }[]>`
    SELECT table_name, column_name FROM information_schema.columns
    WHERE table_schema = current_schema() AND table_name = ANY(${tables})`;
  const live = new Map<string, Set<string>>();
  for (const r of rows) (live.get(r.table_name) ?? live.set(r.table_name, new Set()).get(r.table_name)!).add(r.column_name);
  const essential = compareSchema(dm, live, ESSENTIAL_AI_MODELS);
  const optional = compareSchema(dm, live, OPTIONAL_AI_MODELS);
  return { ok: essential.length === 0, essential, optional, checkedAt: now };
}

export function describeGaps(gaps: TableGap[]): string {
  return gaps.map((g) => g.missingTable ? `${g.table} (table missing)` : `${g.table} (missing ${g.missingColumns.slice(0, 6).join(", ")}${g.missingColumns.length > 6 ? ", …" : ""})`).join("; ");
}

const OK_TTL_MS = 10 * 60_000;
const FAIL_TTL_MS = 60_000;
const cache = new WeakMap<object, { at: number; report: CompatReport }>();

/**
 * Cached gate for AI tasks. Returns null when the task may call a model, else the reason it must not.
 * A failure of the check itself (e.g. no permission on information_schema) does not block work: it is reported via
 * `onReport` and treated as unknown, since the essential write paths fail loudly on their own.
 */
export async function aiPersistenceBlocker(db: PrismaClient, opts: { now?: Date; onReport?: (r: CompatReport) => void } = {}): Promise<string | null> {
  const now = opts.now ?? new Date();
  const hit = cache.get(db);
  let report = hit && now.getTime() - hit.at < (hit.report.ok ? OK_TTL_MS : FAIL_TTL_MS) ? hit.report : null;
  if (!report) {
    try { report = await checkSchemaCompat(db, now); }
    catch (e) { report = { ok: true, essential: [], optional: [], checkedAt: now, unavailable: `schema check failed: ${String((e as Error).message ?? e).slice(0, 160)}` }; }
    cache.set(db, { at: now.getTime(), report });
    opts.onReport?.(report);
  }
  if (report.ok) return null;
  return `The database is missing columns this build writes (${describeGaps(report.essential)}). Nothing was sent to the model. Apply the pending migrations (prisma migrate deploy), then restart the worker.`;
}

/** Test helper: forget cached reports. */
export function resetSchemaCompatCache(db: PrismaClient) { cache.delete(db); }
