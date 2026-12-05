/** Client-safe provider metadata (no node:* imports). */
export type ProviderName = "plan" | "auto" | "gemini" | "codex" | "claude-code" | "openai";
/** In order of preference: the first available one is the default choice. */
export const PROVIDER_NAMES: readonly ProviderName[] = ["plan", "auto", "gemini", "codex", "claude-code", "openai"];
/** Two-stage "plan" only applies to résumé proposals; other tasks treat it as "auto". */
export const RESUME_ONLY: readonly ProviderName[] = ["plan"];
export const isProviderName = (v: unknown): v is ProviderName =>
  typeof v === "string" && (PROVIDER_NAMES as readonly string[]).includes(v);
export const PROVIDER_LABEL: Record<string, string> = {
  plan: "Codex CLI + Gemini",
  auto: "Gemini router",
  gemini: "Gemini",
  codex: "Codex CLI",
  "claude-code": "Claude Code",
  openai: "OpenAI API",
};

export interface ModelAttributionInput {
  provider?: string | null;
  model?: string | null;
  effort?: string | null;
  requestedProvider?: string | null;
  requestedModel?: string | null;
  modelVerified?: boolean;
  cached?: boolean;
  fallback?: { from: string; to: string; reason?: string | null } | null;
}

/** Human-readable provider display name (never conflates a transport provider with a specific model). */
export function providerDisplayName(provider: string | null | undefined): string {
  if (!provider) return "unknown provider";
  return PROVIDER_LABEL[provider] ?? provider;
}

/**
 * Formats a concise, honest model attribution string (LIVE-08):
 * - Separates provider identity, model id, reasoning effort, and verification status.
 * - Only mentions fallback when a fallback actually occurred.
 */
export function formatModelAttribution(a: ModelAttributionInput, phase: "configured" | "recorded" = "recorded"): string {
  const provider = providerDisplayName(a.provider);
  const model = a.model?.trim() || null;
  const effort = a.effort?.trim() || null;
  const parts: string[] = [];
  if (model) {
    parts.push(effort ? `${model} (${effort})` : model);
    parts.push(`via ${provider}`);
  } else {
    parts.push(provider);
  }
  if (phase === "recorded" && !a.cached) {
    if (a.modelVerified === true) parts.push("verified");
    else if (a.modelVerified === false) parts.push("requested");
  }
  if (a.cached) parts.push("cached · no model call");
  if (a.fallback) {
    const reason = a.fallback.reason ? `: ${a.fallback.reason}` : "";
    parts.push(`fallback from ${a.fallback.from} to ${a.fallback.to}${reason}`);
  }
  return parts.join(" · ");
}
/** Gemini free-tier terms version the owner consented to (terms effective 2026-03-23). */
export const GEMINI_CONSENT_VERSION = "gemini-unpaid-terms-2026-03-23";
/** The first available provider in preference order (Luna when nothing is available, so errors name a real provider). */
export const defaultProvider = (availability: Record<ProviderName, string | null>): ProviderName => PROVIDER_NAMES.find((p) => !RESUME_ONLY.includes(p) && !availability[p]) ?? "codex";
/** Résumé proposals: GPT-6 Luna decides what to change and Gemini writes it (owner preference); otherwise Luna alone, then the general default. */
export const resumeProvider = (availability: Record<ProviderName, string | null>): ProviderName =>
  !availability.plan ? "plan" : !availability.codex ? "codex" : defaultProvider(availability);
