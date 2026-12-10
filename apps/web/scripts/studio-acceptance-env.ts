/**
 * Environment for the final live Studio acceptance (scripts/studio-acceptance.ts). Imported FIRST so every module sees it.
 * Everything comes from here, never from .env.supabase.local / .env.worker.local: production URLs, API keys and the
 * Telegram / discovery / repository lanes are removed; the run-only Studio flags are set explicitly.
 */
import "dotenv/config";
import path from "node:path";

export const PG = "postgresql://prorez@127.0.0.1:5433";
export const SOURCE_DB = "prorez_affirm";
export const ACC_DB = "prorez_studio_acc";
export const DRY_DB = "prorez_studio_acc_dry";
export const dbUrl = (name: string) => `${PG}/${name}`;
export const PRIV = "docs/m16/m16j/private/affirm/studio";

/** The run-only flags (production defaults stay unchanged; these exist only in this process and its children). */
export const FLAGS = {
  PROREZ_INTEL_GENERATOR: "direct-v2.1",
  PROREZ_INTEL_REVIEW_ENGINE: "v3",
  PROREZ_INTEL_CRITIQUE: "separate",
  PROREZ_INTEL_EVIDENCE: "structured",
  PROREZ_INTEL_ELIGIBILITY: "expanded",
  PROREZ_INTEL_CORRECTIVE_PASSES: "0",
  PROREZ_INTEL_DEFAULT_MODE: "professional",
  PROREZ_INTEL_SOL_MODEL: "gpt-6.2-sol",
  PROREZ_STUDIO_FALLBACK: "none",
} as const;

const DROP = /^(OPENAI_|ANTHROPIC_|GEMINI_|GOOGLE_|SUPABASE_|TELEGRAM_|TAVILY_|PROREZ_INTEL_|PROREZ_TELEGRAM|PROREZ_GITHUB_|PROREZ_SEARCH_|DIRECT_URL|DATABASE_URL|TEST_DATABASE_URL|E2E_DATABASE_URL)/;

/** The complete acceptance environment for a database (web, worker and in-process checks all use it). */
export function acceptanceEnv(base: NodeJS.ProcessEnv, db: string, extra: Record<string, string> = {}): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(base)) if (v !== undefined && !DROP.test(k)) env[k] = v;
  Object.assign(env, {
    DATABASE_URL: dbUrl(db), DIRECT_URL: dbUrl(db), PROREZ_DATA_SOURCE: "database", PROREZ_AUTH_MODE: "local", PROREZ_LOCAL_MUTATIONS: "enabled",
    PROREZ_STORAGE_BACKEND: "local", PROREZ_STORAGE_DIR: path.resolve(PRIV, "storage", db),
    PROREZ_TELEGRAM_ENABLED: "false", PROREZ_DISCOVERY_ENABLED: "false", PROREZ_DISCOVERY_AUTO_REGISTER: "false",
    PROREZ_REPO_AI_ENABLED: "false", PROREZ_REPO_SYNC_ENABLED: "false", PROREZ_PROJECT_BUILDER_ENABLED: "false",
    ...FLAGS, ...extra,
  });
  return env;
}

/** Replaces this process's environment (modules read it at call time). */
export function applyEnv(env: Record<string, string>) {
  for (const k of Object.keys(process.env)) if (!(k in env)) delete process.env[k];
  Object.assign(process.env, env);
}

applyEnv(acceptanceEnv(process.env, ACC_DB));
