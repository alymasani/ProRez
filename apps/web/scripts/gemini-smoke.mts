/**
 * One live Gemini call with SYNTHETIC data (no résumé, no personal details) to
 * verify the key, model IDs, structured output and token reporting.
 * Usage: npm run gemini:smoke   (reads .env.worker.local; uses 1–2 requests of quota)
 */
import { z } from "zod";
import { providerFor, studioAiConfigFromEnv } from "../lib/studio/providers";

const config = studioAiConfigFromEnv();
if (!config.gemini.key) { console.error("GEMINI_API_KEY is not set (add it to apps/web/.env.worker.local)."); process.exit(1); }
const schema = z.object({ bullet: z.string().max(200), sources: z.array(z.string()).max(4) });
const r = await providerFor("gemini", config).generate({
  system: "You rewrite résumé bullets using only the evidence given. Never add facts or numbers.",
  prompt: "<evidence>\nA1: Rewrote Python ETL jobs at ORG_A, cutting report generation from 2 minutes to 15 seconds\n</evidence>\nTask: write one résumé bullet from A1 and cite it in sources. Respond only with JSON matching the schema.",
  schema,
});
const u = r.usage;
console.log(JSON.stringify({ ok: r.ok, ...(r.ok ? { value: r.value } : { error: r.error }), routing: u.routing, attempts: u.attempts?.map((a) => ({ model: a.model, ok: a.ok, failure: a.failure, latencyMs: a.latencyMs, input: a.inputTokens, output: a.outputTokens, thought: a.reasoningTokens })) }, null, 2));
process.exit(r.ok ? 0 : 1);
