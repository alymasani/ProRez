/**
 * One out-of-process worker step for the M17 e2e (like the real worker), against E2E_DATABASE_URL, with scripted providers
 * only: Direct generation (lib/benchmark/cross-role scriptedProvider) and the v3 critique (lib/intelligence/test-critique).
 * Env: M17_FAIL = comma-separated call kinds to fail (generate, ats, hm, combined); M17_RECOMMEND = "1" for one applicable edit.
 * Prints {"ran":bool,"calls":[...]} as its last line.
 */
import "dotenv/config";
import { PrismaPg } from "@prisma/adapter-pg";
import { scriptedProvider } from "../lib/benchmark/cross-role";
import { createLocalStore } from "../lib/documents/store";
import { PrismaClient } from "../lib/generated/prisma/client";
import { freshResumeOutputSchema } from "../lib/intelligence/fresh-generation";
import { scriptedCritique } from "../lib/intelligence/test-critique";
import type { GenerateRequest, GenerateResult, StudioProvider } from "../lib/studio/providers";
import { processNextStudioTask } from "../lib/studio/worker";

const url = process.env.E2E_DATABASE_URL;
if (!url) throw new Error("E2E_DATABASE_URL is required");
const fail = new Set((process.env.M17_FAIL ?? "").split(",").filter(Boolean));
const recommend = process.env.M17_RECOMMEND === "1";
const calls: string[] = [];

const provider: StudioProvider = {
  name: "codex", model: "gpt-6.2-sol",
  async generate<T>(req: GenerateRequest<T>): Promise<GenerateResult<T>> {
    if (req.schema === (freshResumeOutputSchema as unknown)) {
      calls.push("generate");
      if (fail.has("generate")) return { ok: false, error: "simulated generation outage", usage: { provider: "codex", model: "gpt-6.2-sol", inputTokens: 0, outputTokens: 0, costUsd: 0, costNote: "e2e-fake" } };
      return scriptedProvider().provider.generate(req);
    }
    const c = scriptedCritique({ fail: (k) => fail.has(k), recommend });
    const r = await c.provider.generate(req);
    calls.push(c.calls[0]);
    return r;
  },
};

async function main() {
  const db = new PrismaClient({ adapter: new PrismaPg({ connectionString: url! }) });
  try {
    const ran = await processNextStudioTask(db, "m17-e2e-worker", () => undefined, { pollCancelMs: 50, provider: () => provider, store: process.env.M14B_STORE_DIR ? createLocalStore(process.env.M14B_STORE_DIR) : undefined });
    console.log(JSON.stringify({ ran, calls }));
  } finally { await db.$disconnect(); }
}
main().catch((e) => { console.error(e); process.exit(1); });
