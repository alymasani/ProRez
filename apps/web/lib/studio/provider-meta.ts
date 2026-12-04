/** Client-safe provider metadata (no node:* imports). */
export type ProviderName = "plan" | "auto" | "gemini" | "codex" | "claude-code" | "openai";
/** In order of preference: the first available one is the default choice. */
export const PROVIDER_NAMES: readonly ProviderName[] = ["plan", "auto", "gemini", "codex", "claude-code", "openai"];
/** Two-stage "plan" only applies to résumé proposals; other tasks treat it as "auto". */
export const RESUME_ONLY: readonly ProviderName[] = ["plan"];
export const isProviderName = (v: unknown): v is ProviderName =>
  typeof v === "string" && (PROVIDER_NAMES as readonly string[]).includes(v);
export const PROVIDER_LABEL: Record<string, string> = {
  plan: "Luna plans, Gemini writes",
  auto: "Gemini → GPT-6 Luna",
  gemini: "Gemini",
  codex: "GPT-6 Luna",
  "claude-code": "Claude Code",
  openai: "GPT (API)",
};
/** Gemini free-tier terms version the owner consented to (terms effective 2026-03-23). */
export const GEMINI_CONSENT_VERSION = "gemini-unpaid-terms-2026-03-23";
/** The first available provider in preference order (Luna when nothing is available, so errors name a real provider). */
export const defaultProvider = (availability: Record<ProviderName, string | null>): ProviderName => PROVIDER_NAMES.find((p) => !RESUME_ONLY.includes(p) && !availability[p]) ?? "codex";
/** Résumé proposals: GPT-6 Luna decides what to change and Gemini writes it (owner preference); otherwise Luna alone, then the general default. */
export const resumeProvider = (availability: Record<ProviderName, string | null>): ProviderName =>
  !availability.plan ? "plan" : !availability.codex ? "codex" : defaultProvider(availability);
