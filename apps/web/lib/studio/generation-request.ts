/**
 * The exact task requests behind the Studio's "Generate résumé", "Write cover letter" and "Run review" buttons, shared
 * by the web actions and M19 Quick Apply so a package prepared from Telegram runs the same generation, guards, page
 * fitting, critique and version binding as one prepared in the Studio (and joins an identical open task instead of
 * starting a second one: the dedupe keys are the same).
 */
import { intelConfigFromEnv, modeLabel, modelFor, type QualityMode } from "../intelligence/config";
import { contentHash } from "./content";
import type { LetterOptions } from "./proposals";
import { applicationFormat, formatKey, versionFormat, type FormatPreferences } from "./format";
import type { Evidence } from "./master";
import type { ProviderName } from "./providers";
import { followUpDedupeKey, type StudioTask } from "./service";

export interface TaskRequest { applicationId: string; task: StudioTask; provider: ProviderName; payload: Record<string, unknown>; dedupeKey: string; label: string }

export function freshGenerationRequest(input: { applicationId: string; evidence: Pick<Evidence, "hash" | "letterPreferences" | "evidenceRevision">; jobHash: string; mode: QualityMode; pageLimit: 1 | 2; instruction?: string }): TaskRequest {
  const cfg = intelConfigFromEnv();
  const choice = modelFor(input.mode, cfg, "generate");
  const instruction = (input.instruction ?? "").trim().slice(0, 1500);
  const committedFormat = applicationFormat(input.evidence.letterPreferences as FormatPreferences, input.applicationId);
  const committedFormatKey = formatKey(committedFormat);
  const instrTag = instruction ? contentHash({ instruction }).slice(0, 8) : "default";
  return {
    applicationId: input.applicationId,
    task: "tailor_resume",
    provider: choice.provider as ProviderName,
    payload: {
      engine: "intel", operation: "fresh_generate", mode: input.mode, pageLimit: input.pageLimit,
      format: committedFormat, formatKey: committedFormatKey, expectedJobHash: input.jobHash, expectedEvidenceHash: input.evidence.hash,
      ...(input.evidence.evidenceRevision !== undefined ? { expectedEvidenceRevision: input.evidence.evidenceRevision } : {}),
      requestedModel: choice, ...(instruction ? { instruction } : {}),
    },
    dedupeKey: `intel_fresh_generate:${input.applicationId}:${input.mode}:${input.pageLimit}:${committedFormatKey}:${instrTag}`,
    label: `Independent résumé generation (${modeLabel(input.mode, cfg, "generate")})`,
  };
}

export function letterRequest(input: { applicationId: string; mode: QualityMode; options: LetterOptions; resumeVersionId: string | null }): TaskRequest {
  const cfg = intelConfigFromEnv();
  const choice = modelFor(input.mode, cfg, "letterGenerate");
  return {
    applicationId: input.applicationId, task: "cover_letter", provider: choice.provider as ProviderName,
    payload: { engine: "intel", mode: input.mode, requestedModel: choice, options: input.options, resumeVersionId: input.resumeVersionId },
    dedupeKey: "cover_letter",
    label: `Cover letter (${modeLabel(input.mode, cfg, "letterGenerate")})`,
  };
}

export function resumeReviewRequest(input: { applicationId: string; artifact: { id: string; approvedAt?: Date | null; approval?: unknown }; letterPreferences: unknown; mode: QualityMode }): TaskRequest {
  const cfg = intelConfigFromEnv();
  const choice = modelFor(input.mode, cfg, "hiringReview");
  const committedFormat = versionFormat(input.letterPreferences as FormatPreferences | null, input.applicationId, input.artifact);
  const committedFormatKey = formatKey(committedFormat);
  return {
    applicationId: input.applicationId, task: "alignment", provider: choice.provider as ProviderName,
    payload: { kind: "intel_review", artifactId: input.artifact.id, mode: input.mode, format: committedFormat, formatKey: committedFormatKey, requestedModel: choice },
    dedupeKey: followUpDedupeKey("resume", input.artifact.id, input.mode, null, committedFormatKey),
    label: `Résumé review (${modeLabel(input.mode, cfg, "hiringReview")})`,
  };
}

export function letterReviewRequest(input: { applicationId: string; artifact: { id: string; approvedAt?: Date | null; approval?: unknown }; resumeVersionId: string | null; letterPreferences: unknown; mode: QualityMode }): TaskRequest {
  const cfg = intelConfigFromEnv();
  const choice = modelFor(input.mode, cfg, "letterReview");
  const committedFormat = versionFormat(input.letterPreferences as FormatPreferences | null, input.applicationId, input.artifact);
  const committedFormatKey = formatKey(committedFormat);
  return {
    applicationId: input.applicationId, task: "alignment", provider: choice.provider as ProviderName,
    payload: { kind: "intel_letter_review", artifactId: input.artifact.id, resumeVersionId: input.resumeVersionId, mode: input.mode, format: committedFormat, formatKey: committedFormatKey, requestedModel: choice },
    dedupeKey: followUpDedupeKey("cover_letter", input.artifact.id, input.mode, input.resumeVersionId, committedFormatKey),
    label: `Cover letter review (${modeLabel(input.mode, cfg, "letterReview")})`,
  };
}
