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
import { ATS_CONTEXT_RUBRIC_V2, ATS_RUBRIC, critiqueModeFromEnv, HIRING_RUBRIC, HIRING_RUBRIC_V3, INTEL_SCHEMA_VERSION, LETTER_RUBRIC, LETTER_RUBRIC_V2, LETTER_RUBRIC_V3, LETTER_RUBRIC_V4, LETTER_VERSIONS, OVERALL_WEIGHTS, OVERALL_WEIGHTS_V2, PROMPT_VERSIONS, PROMPT_VERSIONS_V3, reviewEngineFromEnv, type CritiqueMode, type LetterVersion, type ModelChoice, type ReviewEngine } from "./config";
import { JOB_INTERPRETATION_VERSION } from "./job";

export type IntelKind = "review" | "letter-review" | "applied" | "ats-context" | "generation" | "bank" | "generation-raw" | "critique-raw" | "ats-context-raw";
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
  /** M17: review engine and critique path (default: from the environment). v2 keys are byte-identical to before M17. */
  engine?: ReviewEngine;
  critique?: CritiqueMode;
  /** CL3: letter review version. v1 keys are byte-identical to before CL3. */
  letterReview?: LetterVersion;
  /** CL3 (v2 only): hash of the confirmed Voice Profile, application notes and employer notes the review saw. */
  profileHash?: string | null;
}

/**
 * The rubric and prompt ids a résumé review key binds (T4: the key changes with these, and only with these, among versions).
 * The deterministic qualification rubric is deliberately NOT bound: it is recomputed by code from the cached interpretation,
 * so a rubric change must never stale a hiring-manager review and force a provider call (the view rescores, labelled).
 */
export function reviewVersions(engine: ReviewEngine, critique: CritiqueMode): string[] {
  return engine === "v3"
    ? [PROMPT_VERSIONS_V3.hiringReview, HIRING_RUBRIC_V3.id, ATS_RUBRIC.id, ATS_CONTEXT_RUBRIC_V2.id, OVERALL_WEIGHTS_V2.id, critique === "combined" ? PROMPT_VERSIONS_V3.critique : "critique-separate"]
    : [PROMPT_VERSIONS.hiringReview, HIRING_RUBRIC.id, ATS_RUBRIC.id, OVERALL_WEIGHTS.id];
}

export function cacheKey(i: CacheInputs): string {
  const versions = i.kind === "letter-review"
    ? (i.letterReview === "v4" ? [LETTER_VERSIONS.v4.review, LETTER_RUBRIC_V4.id, i.profileHash ?? null] : i.letterReview === "v3" ? [LETTER_VERSIONS.v3.review, LETTER_RUBRIC_V3.id, i.profileHash ?? null] : i.letterReview === "v2" ? [LETTER_VERSIONS.v2.review, LETTER_RUBRIC_V2.id, i.profileHash ?? null] : [PROMPT_VERSIONS.letterReview, LETTER_RUBRIC.id])
    : reviewVersions(i.engine ?? reviewEngineFromEnv(), i.critique ?? critiqueModeFromEnv());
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
  /** Independently reported model from the provider/CLI, or null when unavailable. */
  servedModel?: string | null;
  /** True only when the provider/CLI independently reported the served model id. */
  modelVerified?: boolean;
  /** Present ONLY when a runtime fallback actually occurred. */
  fallback?: { from: string; to: string; reason: string } | null;
  inputTokens: number;
  cachedInputTokens: number | null;
  uncachedInputTokens?: number | null;
  cacheWriteInputTokens?: number | null;
  outputTokens: number;
  reasoningTokens: number | null;
  totalTokens?: number | null;
  usageSource?: "provider_reported" | "estimated" | "replayed";
  sessionId?: string | null;
  startedAt?: string;
  completedAt?: string;
  durationMs: number;
  providerDurationMs?: number | null;
  calls: number; retries: number;
  /** Measured provider charge (0 for plan/free providers); not plan-allowance consumption, which is not exposed. */
  costUsd: number; costNote: string;
  cache: "hit" | "miss";
  failure?: string;
  errorCategory?: string | null;
  rateLimits?: import("../studio/providers").CodexRateLimitsSnapshot | null;
}
