/**
 * Resolver v2 activation flags. Both are OFF by default; production behaviour is unchanged until the owner enables them.
 *
 * - `PROREZ_AUTOFILL_RESOLVER=v2`: field context, knowledge base, semantic matcher, unique-only transformations,
 *   exception codes. Zero model calls.
 * - `PROREZ_AUTOFILL_AI_FALLBACK=on` (needs v2): at most ONE batched identification call per scanned form, only
 *   for fields still unfamiliar after the offline stages, only when a verified value exists for some canonical id.
 *   Provider: `PROREZ_AUTOFILL_AI_PROVIDER` (default `codex`, low effort).
 */
import { isProviderName, providerFor, studioAiConfigFromEnv } from "../../studio/providers";
import { providerIdentifier, type AiIdentifier } from "./ai";

type Env = Readonly<Record<string, string | undefined>>;
const isOn = (raw: string | undefined) => ["on", "true", "1"].includes((raw ?? "").trim().toLowerCase());

export const resolverV2Enabled = (env: Env = process.env) => (env.PROREZ_AUTOFILL_RESOLVER ?? "").trim().toLowerCase() === "v2";
export const aiFallbackEnabled = (env: Env = process.env) => resolverV2Enabled(env) && isOn(env.PROREZ_AUTOFILL_AI_FALLBACK);

/** The configured AI identifier, or null when the fallback is off. */
export function aiIdentifierFromEnv(env: Env = process.env): { identifier: AiIdentifier; provider: string; model: string } | null {
  if (!aiFallbackEnabled(env)) return null;
  const raw = (env.PROREZ_AUTOFILL_AI_PROVIDER ?? "codex").trim();
  const name = isProviderName(raw) ? raw : "codex";
  const config = { ...studioAiConfigFromEnv(env), codexEffort: "low" };
  const provider = providerFor(name, config);
  return { identifier: providerIdentifier(provider), provider: provider.name, model: provider.model };
}
