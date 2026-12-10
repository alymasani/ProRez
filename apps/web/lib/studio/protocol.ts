/**
 * Shared web <-> background-worker task compatibility contract (M14A / LIVE-01, VER-07).
 *
 * Prevents mixed-build workers sharing the same PostgreSQL `workflow_runs` queue
 * from claiming tasks whose contract/rubric/format semantics they do not support.
 * Client-safe: no node:* imports.
 */
import { ATS_CONTEXT_RUBRIC, ATS_CONTEXT_RUBRIC_V2, ATS_RUBRIC, HIRING_RUBRIC, HIRING_RUBRIC_V3, INTEL_SCHEMA_VERSION, LETTER_RUBRIC, OVERALL_WEIGHTS_V2, PROMPT_VERSIONS, PROMPT_VERSIONS_V3, reviewEngineFromEnv, type ReviewEngine } from "../intelligence/config";
import { FORMAT_VERSION } from "./format";

/**
 * Monotonic worker/queue protocol version:
 *   1 = pre-M14 tasks (no explicit protocol field in payload)
 *   2 = M14A+ tasks (explicit protocol bounds, committed format snapshots, review contract metadata)
 */
export const STUDIO_TASK_PROTOCOL = 2;

/**
 * Canonical version stamp for Resume Intelligence review results.
 * Recorded on enqueued tasks, persisted `document_checks` rows, and completed `workflow_runs`.
 */
export const INTEL_REVIEW_CONTRACT = [
  `s${INTEL_SCHEMA_VERSION}`,
  `f${FORMAT_VERSION}`,
  PROMPT_VERSIONS.hiringReview,
  HIRING_RUBRIC.id,
  ATS_RUBRIC.id,
  ATS_CONTEXT_RUBRIC.id,
].join(":");

/** Contract of the hiring-review-v3 engine (+ ats-context-v2, overall-v2); the critique path is part of it. */
export const INTEL_REVIEW_CONTRACT_V3 = [
  `s${INTEL_SCHEMA_VERSION}`,
  `f${FORMAT_VERSION}`,
  PROMPT_VERSIONS_V3.hiringReview,
  HIRING_RUBRIC_V3.id,
  ATS_RUBRIC.id,
  ATS_CONTEXT_RUBRIC_V2.id,
  OVERALL_WEIGHTS_V2.id,
].join(":");
/** The review contract the current configuration produces and accepts. */
export const reviewContract = (engine: ReviewEngine = reviewEngineFromEnv()) => (engine === "v3" ? INTEL_REVIEW_CONTRACT_V3 : INTEL_REVIEW_CONTRACT);

export const INTEL_LETTER_CONTRACT = [
  `s${INTEL_SCHEMA_VERSION}`,
  `f${FORMAT_VERSION}`,
  PROMPT_VERSIONS.letterReview,
  LETTER_RUBRIC.id,
].join(":");

export interface TaskContractMeta {
  minProtocol: number;
  maxProtocol: number;
  enqueuedProtocol: number;
  reviewContract: string;
}

/** Build/runtime identity of the current web or worker process (safe to store/log; never contains secrets). */
export function currentBuildId(env: Readonly<Record<string, string | undefined>> = typeof process === "undefined" ? {} : process.env): string {
  const sha = (env.PROREZ_BUILD_SHA || env.VERCEL_GIT_COMMIT_SHA || env.GIT_COMMIT_SHA || "").trim();
  if (sha) return `${sha.slice(0, 12)}-p${STUDIO_TASK_PROTOCOL}`;
  return `m15-p${STUDIO_TASK_PROTOCOL}`;
}

export function intelTaskContract(kind: "resume" | "cover_letter" = "resume", minProtocol = STUDIO_TASK_PROTOCOL): TaskContractMeta {
  return {
    minProtocol,
    maxProtocol: STUDIO_TASK_PROTOCOL,
    enqueuedProtocol: STUDIO_TASK_PROTOCOL,
    reviewContract: kind === "cover_letter" ? INTEL_LETTER_CONTRACT : reviewContract(),
  };
}

/** Reads protocol bounds from a workflow_runs payload; legacy tasks without bounds default to [1, 9999]. */
export function readTaskProtocolBounds(payload: object | null | undefined): { minProtocol: number; maxProtocol: number } {
  const p = payload as Record<string, unknown> | null | undefined;
  const rawMin = p?.minProtocol;
  const rawMax = p?.maxProtocol;
  const minProtocol = typeof rawMin === "number" && Number.isInteger(rawMin) && rawMin >= 1 ? rawMin : 1;
  const maxProtocol = typeof rawMax === "number" && Number.isInteger(rawMax) && rawMax >= minProtocol ? rawMax : 9999;
  return { minProtocol, maxProtocol };
}

export function isTaskProtocolCompatible(payload: object | null | undefined, workerProtocol = STUDIO_TASK_PROTOCOL): boolean {
  const { minProtocol, maxProtocol } = readTaskProtocolBounds(payload);
  return workerProtocol >= minProtocol && workerProtocol <= maxProtocol;
}
