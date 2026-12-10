/**
 * S2/S3 (M17 Studio): raw provider responses persisted at receipt, replayed by exact request hash, and per-task ceilings.
 *
 * Every Studio call made through `persistedProvider` writes the provider's unparsed output to document_checks
 * (`intel:<kind>:<requestHash>`, artifact `raw:<requestHash>`) BEFORE validation, assembly, rendering or any transaction,
 * so a downstream failure never loses a paid response. A later request with the same hash (same system prompt, prompt,
 * schema, provider, model and effort) is answered from the stored text with 0 calls, re-validated with today's schema.
 * Generation responses are replayed only until a version was created from them (`consumedBy`): asking for a new
 * generation of unchanged inputs after a successful one is a real new request. Critique responses always replay.
 *
 * `ceilingProvider` enforces the per-task limits of `TASK_CEILINGS` (config.ts) with the benchmark RunLedger rules:
 * refuse BEFORE sending when the call count or the estimated input would exceed the ceiling; count what was used.
 *
 * The request hash is byte-identical to the benchmark journal's (`lib/benchmark/m16j.ts` re-exports it), so an
 * approved benchmark plan hash and a Studio replay agree on what "the same request" means.
 */
import { createHash } from "node:crypto";
import type { PrismaClient } from "../generated/prisma/client";
import { cliJsonSchema } from "../projects/providers/planner";
import { parseStructured, type GenerateRequest, type GenerateResult, type StudioProvider, type Usage } from "../studio/providers";
import { providerTag, type IntelKind } from "./cache";
import { INTEL_SCHEMA_VERSION } from "./config";

export const sha256 = (s: string | Uint8Array) => createHash("sha256").update(s).digest("hex");

/** Codex CLI input estimate (measured 2026-12-07: fixed harness overhead + ~2.95 characters per token). */
export const CODEX_OVERHEAD_TOKENS = 9_700;
export const CODEX_CHARS_PER_TOKEN = 2.95;
export const codexInputTokens = (chars: number) => CODEX_OVERHEAD_TOKENS + Math.ceil(chars / CODEX_CHARS_PER_TOKEN);

export interface RequestIdentity { provider: string; model: string; effort?: string | null }
export function requestHash(req: Pick<GenerateRequest<unknown>, "system" | "prompt" | "schema">, id: RequestIdentity): string {
  return sha256(JSON.stringify({ v: 1, provider: id.provider, model: id.model, effort: id.effort ?? null, system: req.system, prompt: req.prompt, schema: cliJsonSchema(req.schema) }));
}

export interface RawEntry {
  step: string; requestHash: string; receivedAt: string; ok: boolean; error: string | null; normalized: boolean;
  /** Unparsed provider output; null when the provider exposed none. */ raw: string | null; rawSha256: string | null;
  usage: Pick<Usage, "provider" | "model" | "inputTokens" | "outputTokens" | "latencyMs" | "cachedInputTokens" | "reasoningTokens">;
  /** Generation only: the version created from this response (it is not replayed again once consumed). */
  consumedBy?: string | null;
  attempts?: number;
}

export interface RawStore {
  find(hash: string): Promise<RawEntry | null>;
  record(e: RawEntry): Promise<void>;
}

export type RawKind = Extract<IntelKind, "generation-raw" | "critique-raw" | "ats-context-raw">;
type Db = Pick<PrismaClient, "documentCheck">;

const rawWhere = (kind: RawKind, hash: string, jobHash: string) => ({ artifactId: `raw:${hash}`, kind: "alignment", provider: providerTag(kind, hash), jobDescriptionHash: jobHash, schemaVersion: INTEL_SCHEMA_VERSION });

/** document_checks-backed store, scoped to one owner and job (the owner id is part of every lookup). */
export function dbRawStore(db: Db, scope: { userId: string; applicationId: string; jobHash: string; kind: RawKind }): RawStore {
  return {
    async find(hash) {
      const row = await db.documentCheck.findFirst({ where: { ...rawWhere(scope.kind, hash, scope.jobHash), userId: scope.userId }, select: { result: true } });
      return (row?.result as unknown as RawEntry | undefined) ?? null;
    },
    async record(e) {
      const where = rawWhere(scope.kind, e.requestHash, scope.jobHash);
      const prev = await db.documentCheck.findFirst({ where: { ...where, userId: scope.userId }, select: { result: true } });
      const attempts = ((prev?.result as unknown as RawEntry | undefined)?.attempts ?? 0) + 1;
      const result = { ...e, attempts } as unknown as object;
      await db.documentCheck.upsert({
        where: { artifactId_kind_provider_jobDescriptionHash_schemaVersion: where },
        create: { ...where, userId: scope.userId, applicationId: scope.applicationId, artifactKind: "resume", result },
        update: { result },
      });
    },
  };
}

/** Marks a generation response as used by a version (call inside the version's transaction). */
export async function markRawConsumed(db: Db, scope: { userId: string; jobHash: string }, hashes: readonly string[], versionId: string): Promise<void> {
  for (const hash of hashes) {
    const where = rawWhere("generation-raw", hash, scope.jobHash);
    const row = await db.documentCheck.findFirst({ where: { ...where, userId: scope.userId }, select: { id: true, result: true } });
    if (row) await db.documentCheck.update({ where: { id: row.id }, data: { result: { ...(row.result as object), consumedBy: versionId } } });
  }
}

/** In-memory store (tests, harnesses). */
export function memoryRawStore(): RawStore & { entries: RawEntry[] } {
  const entries: RawEntry[] = [];
  return {
    entries,
    async find(hash) { return entries.filter((e) => e.requestHash === hash).at(-1) ?? null; },
    async record(e) { entries.push({ ...e, attempts: entries.filter((x) => x.requestHash === e.requestHash).length + 1 }); },
  };
}

export interface PersistLog { sent: string[]; replayed: string[]; hashes: string[] }

/**
 * Wraps a provider so its raw output is persisted at receipt and exact requests replay. `replay: "unconsumed"` (generation)
 * skips responses a version was already created from. A stored response that no longer validates is not replayed; the
 * request is sent (subject to the ceilings), so a schema change can never trap a task in a failing replay.
 */
export function persistedProvider(inner: StudioProvider, store: RawStore, step: string, id: RequestIdentity, opts: { replay: "always" | "unconsumed"; log?: PersistLog }): StudioProvider {
  let n = 0;
  return {
    name: inner.name, model: inner.model,
    async generate<T>(req: GenerateRequest<T>): Promise<GenerateResult<T>> {
      const label = n++ ? `${step}#${n}` : step;
      const hash = requestHash(req as GenerateRequest<unknown>, id);
      opts.log?.hashes.push(hash);
      const saved = await store.find(hash).catch(() => null);
      const usable = saved && saved.ok && saved.raw !== null && saved.rawSha256 === sha256(saved.raw) && (opts.replay === "always" || !saved.consumedBy);
      if (usable) {
        let json: unknown = null; try { json = JSON.parse(saved.raw!); } catch { /* stays invalid */ }
        const { parsed, normalized } = parseStructured(req, json);
        if (parsed.success) {
          opts.log?.replayed.push(label);
          const zero: Usage = { provider: id.provider as Usage["provider"], model: id.model, inputTokens: 0, outputTokens: 0, costUsd: 0, costNote: `replayed stored response (${saved.receivedAt}); no call` };
          return { ok: true, value: parsed.data, usage: zero, raw: saved.raw, normalized };
        }
      }
      const r = await inner.generate(req);
      if (r.usage.costNote !== "not sent") {
        opts.log?.sent.push(label);
        const raw = r.raw ?? null;
        await store.record({
          step: label, requestHash: hash, receivedAt: new Date().toISOString(), ok: r.ok, error: r.ok ? null : r.error, normalized: r.ok ? !!r.normalized : false,
          raw, rawSha256: raw === null ? null : sha256(raw), consumedBy: null,
          usage: { provider: r.usage.provider, model: r.usage.model, inputTokens: r.usage.inputTokens, outputTokens: r.usage.outputTokens, latencyMs: r.usage.latencyMs, cachedInputTokens: r.usage.cachedInputTokens, reasoningTokens: r.usage.reasoningTokens },
        }).catch(() => undefined);
      }
      return r;
    },
  };
}

export interface Ceiling { calls: number; inputTokens: number; outputTokens: number }
export interface CeilingLedger { calls: number; inputTokens: number; outputTokens: number; refusals: string[] }

/**
 * Refuses a call before sending when it would exceed the task's ceiling (calls, estimated input, output already used).
 * Replayed responses cost nothing and are not counted. A refusal is reported like a provider failure ("not sent").
 */
export function ceilingProvider(inner: StudioProvider, ceiling: Ceiling, ledger: CeilingLedger = { calls: 0, inputTokens: 0, outputTokens: 0, refusals: [] }): StudioProvider & { ledger: CeilingLedger } {
  return {
    name: inner.name, model: inner.model, ledger,
    async generate<T>(req: GenerateRequest<T>): Promise<GenerateResult<T>> {
      const est = codexInputTokens(req.system.length + req.prompt.length);
      const refuse = ledger.calls + 1 > ceiling.calls ? `call ${ledger.calls + 1} exceeds this task's ceiling of ${ceiling.calls}`
        : ledger.inputTokens + est > ceiling.inputTokens ? `estimated input ${est} tokens would exceed this task's ceiling (${ledger.inputTokens} of ${ceiling.inputTokens} used)`
        : ledger.outputTokens >= ceiling.outputTokens ? `output ceiling ${ceiling.outputTokens} reached` : null;
      if (refuse) {
        ledger.refusals.push(refuse);
        return { ok: false, error: `Not sent: ${refuse}.`, usage: { provider: inner.name, model: inner.model, inputTokens: 0, outputTokens: 0, costUsd: 0, costNote: "not sent" } };
      }
      const r = await inner.generate(req);
      if (r.usage.costNote !== "not sent" && !/^replayed/.test(r.usage.costNote)) {
        ledger.calls++;
        ledger.inputTokens += r.usage.inputTokens || est;
        ledger.outputTokens += r.usage.outputTokens;
      }
      return r;
    },
  };
}

/** The ceiling sits OUTSIDE persistence: a replay passes through without counting, a real call is counted once. */
export function studioProvider(inner: StudioProvider, store: RawStore | null, step: string, id: RequestIdentity, opts: { replay: "always" | "unconsumed"; ceiling: Ceiling; ledger?: CeilingLedger; log?: PersistLog }): StudioProvider & { ledger: CeilingLedger } {
  const capped = ceilingProvider(inner, opts.ceiling, opts.ledger);
  if (!store) return capped;
  const persisted = persistedProvider(capped, store, step, id, { replay: opts.replay, log: opts.log });
  return Object.assign(persisted, { ledger: capped.ledger });
}
