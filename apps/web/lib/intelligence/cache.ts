/**
 * Cache keys for intelligence results (Resume Intelligence 2.0, M9).
 *
 * Results are stored in document_checks (no schema change): kind "alignment"
 * (the column is CHECK-constrained to ats|alignment), provider
 * `intel:<kind>:<key>` where <key> hashes every material input, and
 * schema_version INTEL_SCHEMA_VERSION. Rows are always read with the owner's
 * userId and the key itself includes the userId, so one owner's result can
 * never satisfy another's lookup. Changing the document, job, evidence,
 * template, page target, prompt, model/effort, rubric or parser version
 * changes the key; unchanged inputs hit the cache and no model is called.
 */
import { createHash } from "node:crypto";
import { ATS_RUBRIC, HIRING_RUBRIC, INTEL_SCHEMA_VERSION, LETTER_RUBRIC, OVERALL_WEIGHTS, PROMPT_VERSIONS, type ModelChoice } from "./config";
import { JOB_INTERPRETATION_VERSION } from "./job";

export type IntelKind = "review" | "letter-review" | "applied" | "ats-context" | "generation" | "bank";
export const INTEL_PARSER_VERSION = "pdfjs+native+mammoth-v1";

export interface CacheInputs {
  userId: string;
  kind: IntelKind;
  documentHash: string;
  jobHash: string;
  evidenceHash: string;
  template: string;
  pageTarget: number;
  model: Pick<ModelChoice, "provider" | "model" | "effort">;
  /** Hash of the associated résumé for letter reviews (cross-document checks). */
  relatedHash?: string | null;
  /** M13A: key of the contextual ATS interpretation the review was scored with (null: deterministic v1). */
  atsContextKey?: string | null;
}

export function cacheKey(i: CacheInputs): string {
  const versions = i.kind === "letter-review"
    ? [PROMPT_VERSIONS.letterReview, LETTER_RUBRIC.id]
    : [PROMPT_VERSIONS.hiringReview, HIRING_RUBRIC.id, ATS_RUBRIC.id, OVERALL_WEIGHTS.id];
  return createHash("sha256").update(JSON.stringify([
    INTEL_SCHEMA_VERSION, i.userId, i.kind, i.documentHash, i.jobHash, i.evidenceHash, i.template, i.pageTarget,
    i.model.provider, i.model.model, i.model.effort, i.relatedHash ?? null, ...(i.atsContextKey ? [i.atsContextKey] : []), JOB_INTERPRETATION_VERSION, INTEL_PARSER_VERSION, ...versions,
  ])).digest("hex").slice(0, 32);
}

export const providerTag = (kind: IntelKind, key: string) => `intel:${kind}:${key}`;
export const isIntelTag = (provider: string, kind: IntelKind) => provider.startsWith(`intel:${kind}:`);

/** Telemetry stored with every result: measured values only; absent values stay absent. */
export interface IntelUsage {
  provider: string; model: string | null; effort: string | null; mode: string;
  /** Provider & model originally requested for this operation (LIVE-08). */
  requestedProvider?: string;
  requestedModel?: string | null;
  /** True only when the provider/CLI independently reported the served model id. */
  modelVerified?: boolean;
  /** Present ONLY when a runtime fallback actually occurred. */
  fallback?: { from: string; to: string; reason: string } | null;
  inputTokens: number; cachedInputTokens: number | null; outputTokens: number; reasoningTokens: number | null;
  durationMs: number; calls: number; retries: number;
  /** Measured provider charge (0 for plan/free providers); not plan-allowance consumption, which is not exposed. */
  costUsd: number; costNote: string;
  cache: "hit" | "miss";
  failure?: string;
}
