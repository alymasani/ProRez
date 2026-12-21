/**
 * Resolver v2 AI fallback benchmark (A6). Synthetic corpus only (`lib/autofill/semantic/benchmark/corpus.ts`).
 *
 *   plan (default)  0 model calls. Runs the offline stages, lists exactly what ONE batched call would receive, and
 *                   estimates its size. Writes nothing unless --out is given.
 *   run             LIVE: one batched identification call per repetition. Refused unless
 *                   PROREZ_BENCH_APPROVED=autofill-ai-v1 is set (owner approval) and the AI fallback is configured
 *                   (PROREZ_AUTOFILL_RESOLVER=v2, PROREZ_AUTOFILL_AI_FALLBACK=on, optional PROREZ_AUTOFILL_AI_PROVIDER).
 *
 * Measures correct / incorrect / abstained identifications, correct "no field" answers, coverage, accuracy by
 * category, precision at the acceptance threshold, confidence calibration bins, latency and tokens.
 *
 *   npx tsx scripts/m20/autofill-ai-benchmark.ts plan
 *   PROREZ_BENCH_APPROVED=autofill-ai-v1 npx tsx --env-file=.env.supabase.local scripts/m20/autofill-ai-benchmark.ts run --reps 1 --out <path outside the repo>
 */
import { writeFileSync } from "node:fs";
import { AI_PROMPT_VERSION, buildPrompt, type AiFieldQuery, type AiIdentifier } from "../../lib/autofill/semantic/ai";
import { CANONICAL_FIELDS } from "../../lib/autofill/semantic/canonical";
import { aiIdentifierFromEnv } from "../../lib/autofill/semantic/config";
import { AI_ACCEPT } from "../../lib/autofill/semantic/knowledge";
import { groundedIds, resolvePlanV2 } from "../../lib/autofill/semantic/pipeline";
import { BENCH_CORPUS } from "../../lib/autofill/semantic/benchmark/corpus";
import { BENCH_BANK, BENCH_FACTS, benchCtx, descriptorOf, expectedId } from "../../lib/autofill/semantic/benchmark/fixture";
import { scoreAiVerdicts, type AiCase } from "../../lib/autofill/semantic/benchmark/score";

const APPROVAL = "autofill-ai-v1";
const args = process.argv.slice(2);
const mode = args[0] ?? "plan";
const flag = (name: string) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };
const out = flag("--out");
const reps = Math.max(1, Math.min(Number(flag("--reps") ?? 1), 3));

async function candidates(): Promise<{ queries: AiFieldQuery[]; allowed: { id: string; description: string }[] }> {
  const queries: AiFieldQuery[] = [];
  const recorder: AiIdentifier = { async identify(fields) { queries.push(...fields); return { ok: true, results: [], usage: null }; } };
  await resolvePlanV2("bench", BENCH_CORPUS.map(descriptorOf), BENCH_FACTS, BENCH_BANK, benchCtx(false), { ai: recorder, aiMaxFields: 500 });
  const ids = groundedIds(BENCH_FACTS, BENCH_BANK, benchCtx(false));
  return { queries, allowed: CANONICAL_FIELDS.filter((c) => ids.has(c.id)).map((c) => ({ id: c.id, description: c.description })) };
}

async function main() {
  const { queries, allowed } = await candidates();
  const byId = new Map(BENCH_CORPUS.map((c) => [c.id, c]));
  const cases: AiCase[] = queries.map((q) => ({ fieldId: q.fieldId, caseId: q.fieldId, category: byId.get(q.fieldId)!.category, expected: expectedId(byId.get(q.fieldId)!) }));
  const prompt = buildPrompt(queries.slice(0, 25), allowed);
  const plan = {
    promptVersion: AI_PROMPT_VERSION, corpus: BENCH_CORPUS.length, sentToAi: queries.length, expectingAnId: cases.filter((c) => c.expected).length,
    expectingNoField: cases.filter((c) => !c.expected).length, allowedIds: allowed.length, batches: Math.ceil(queries.length / 25),
    estimatedInputTokensFirstBatch: Math.round(prompt.length / 4) + 150, acceptThreshold: AI_ACCEPT,
  };
  console.log(JSON.stringify(plan, null, 2));
  if (mode !== "run") { if (out) writeFileSync(out, JSON.stringify({ plan, cases }, null, 2)); console.log("plan only: 0 model calls"); return; }

  if (process.env.PROREZ_BENCH_APPROVED !== APPROVAL) throw new Error(`Live run refused: set PROREZ_BENCH_APPROVED=${APPROVAL} after owner approval.`);
  const ai = aiIdentifierFromEnv(process.env);
  if (!ai) throw new Error("AI fallback is not configured (PROREZ_AUTOFILL_RESOLVER=v2 and PROREZ_AUTOFILL_AI_FALLBACK=on).");
  if (!out) throw new Error("--out <path outside the repository> is required for a live run.");
  const runs = [];
  for (let r = 0; r < reps; r++) {
    const answers = [];
    let inputTokens = 0, outputTokens = 0, ms = 0, calls = 0;
    for (let i = 0; i < queries.length; i += 25) {
      const t0 = Date.now();
      const res = await ai.identifier.identify(queries.slice(i, i + 25), allowed);
      ms += Date.now() - t0; calls++;
      inputTokens += res.usage?.inputTokens ?? 0; outputTokens += res.usage?.outputTokens ?? 0;
      if (res.ok) answers.push(...res.results); else console.error("call failed:", res.error.slice(0, 200));
    }
    runs.push({ rep: r + 1, calls, ms, inputTokens, outputTokens, score: scoreAiVerdicts(cases, answers, AI_ACCEPT), answers });
    console.log(`rep ${r + 1}: ${calls} call(s), ${ms} ms, ${inputTokens} in / ${outputTokens} out tokens`);
  }
  writeFileSync(out, JSON.stringify({ plan, provider: ai.provider, model: ai.model, runs }, null, 2));
  console.log(`wrote ${out}`);
}

main().catch((e) => { console.error(String(e)); process.exit(1); });
