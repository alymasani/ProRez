/**
 * M13 live smoke test: minimal, bounded, synthetic. NOT a quality benchmark
 * (the Luna/Sol benchmark is deferred). Fixtures: richBenchmarkEvidence +
 * one M12 posting and one held-out posting. No owner records, no database.
 *
 *   A  contextual ATS interpretation → generation (plan, layout tools, ≤1 corrective pass) → review
 *   B  contextual ATS interpretation (held-out posting) → generation
 *
 * Hard cap: --budget (default 8) model calls; a call beyond it is refused before it is sent.
 *   npx tsx scripts/intel-smoke-m13.mts [--budget 8] [--out docs/benchmarks/intel-m13-2026-12-04/smoke]
 */
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { M12_HOLDOUT, M12_POSTINGS, richBenchmarkEvidence } from "../lib/studio/benchmark-fixtures";
import { contentHash } from "../lib/studio/content";
import { defaultFormat } from "../lib/studio/format";
import { baseResume } from "../lib/studio/master";
import { createChromiumRenderer, type PdfRenderer } from "../lib/studio/pdf";
import { applyDecisions } from "../lib/studio/proposals";
import type { GenerateRequest, Usage } from "../lib/studio/providers";
import { atsCompatibility } from "../lib/intelligence/ats-engine";
import { contextualAts, runAtsContext, type AtsContext } from "../lib/intelligence/ats-context";
import { intelConfigFromEnv, modelFor } from "../lib/intelligence/config";
import { defaultMakeProvider, renderAndMeasure, runGeneration, runResumeReview, type MakeProvider } from "../lib/intelligence/pipeline";

const arg = (k: string, d: string) => { const i = process.argv.indexOf(k); return i >= 0 ? process.argv[i + 1] : d; };
const BUDGET = Number(arg("--budget", "8"));
const OUT = arg("--out", "docs/benchmarks/intel-m13-2026-12-04/smoke");
const evidence = richBenchmarkEvidence();
const cfg = intelConfigFromEnv();
const layout = defaultFormat("jakes");

let sent = 0;
const log: { step: string; ok: boolean; model: string; inputTokens: number; cachedInputTokens: number | null; outputTokens: number; reasoningTokens: number | null; ms: number; error?: string }[] = [];
const base = defaultMakeProvider();
/** Every provider is wrapped: the budget is checked before a call is sent, and each call is logged. */
const makeProvider = (step: string): MakeProvider => (choice) => {
  const p = base(choice);
  return { ...p, async generate<T>(req: GenerateRequest<T>) {
    if (sent >= BUDGET) return { ok: false as const, error: `smoke budget of ${BUDGET} calls reached (not sent)`, usage: { provider: "codex", model: choice.model, inputTokens: 0, outputTokens: 0, costUsd: 0, costNote: "not sent" } as Usage };
    sent++;
    const t = Date.now();
    const r = await p.generate(req);
    const u = r.usage as Usage & { cachedInputTokens?: number; reasoningTokens?: number };
    log.push({ step, ok: r.ok, model: `${choice.model} (${choice.effort ?? "-"})`, inputTokens: u.inputTokens, cachedInputTokens: u.cachedInputTokens ?? null, outputTokens: u.outputTokens, reasoningTokens: u.reasoningTokens ?? null, ms: Date.now() - t, ...(r.ok ? {} : { error: r.error.slice(0, 200) }) });
    console.log(`[${sent}/${BUDGET}] ${step} ${r.ok ? "ok" : `FAIL ${r.error.slice(0, 120)}`} ${Math.round((Date.now() - t) / 1000)}s`);
    return r;
  } };
};

let shared: PdfRenderer | null = null;
const renderer = async () => { shared ??= await createChromiumRenderer(); return { ...shared, close: async () => undefined } as PdfRenderer; };

async function scenario(id: string, posting: (typeof M12_POSTINGS)[number], review: boolean) {
  const job = posting.job;
  const out: Record<string, unknown> = { id, posting: posting.id, holdout: !!posting.holdout };
  const atsChoice = modelFor("professional", cfg, "atsContext");
  const ctx = await runAtsContext({ provider: makeProvider(`${id}:ats-context`)(atsChoice), choice: atsChoice, userId: "smoke-user", evidence, job });
  const context: AtsContext | null = ctx.ok ? ctx.context : null;
  out.atsContext = ctx.ok ? { model: context!.model.label, requirements: context!.requirements.length, mandatory: context!.requirements.filter((r) => r.importance === "mandatory").length, unknown: context!.requirements.filter((r) => !r.known).map((r) => r.terms[0] ?? r.text.slice(0, 40)), ungrounded: context!.requirements.filter((r) => !r.grounded).length, validation: context!.validation, requirementsDetail: context!.requirements } : { error: ctx.error };

  const start = baseResume(evidence, []);
  const gen = await runGeneration({ base: start, evidence, job, mode: "professional", choice: modelFor("professional", cfg, "generate"), makeProvider: makeProvider(`${id}:generate`), template: layout, renderer, atsContext: context });
  if (!gen.ok) { out.generation = { error: gen.error }; return out; }
  const content = applyDecisions(start, gen.proposal, Object.fromEntries(gen.proposal.changes.map((c) => [c.id, { accept: true }])), evidence);
  const r = await renderAndMeasure(content, layout, await renderer(), job.company);
  const atsIn = { content, documentHash: contentHash(content), job, evidence, file: r.measurement };
  out.generation = {
    pages: gen.pages, correction: { kind: gen.correction.kind, status: gen.correction.status, reasons: gen.correction.reasons }, layout: gen.layout,
    retention: { counts: gen.retention.counts, strongDropped: gen.retention.strongDropped, capacityLines: gen.retention.capacityLines },
    blockingIssues: gen.proposal.changes.reduce((n, c) => n + c.issues.filter((i) => i.severity === "blocking").length, 0),
    ats: { v1Rendered: atsCompatibility(atsIn).score, contextualRendered: context ? contextualAts(atsIn, context).score : null, note: "different rubrics; not comparable" },
    usage: gen.usage, content,
  };
  if (review) {
    const rv = await runResumeReview({ resume: { id: "smoke", version: 1, content }, evidence, job, mode: "professional", choice: modelFor("professional", cfg, "hiringReview"), makeProvider: makeProvider(`${id}:review`), template: layout, renderer, atsContext: context });
    out.review = rv.ok ? { hiring: rv.result.hiring.score, ats: rv.result.ats.score, atsRubric: rv.result.ats.rubric.id, recommendations: rv.result.recommendations.length, autoApplicable: rv.result.recommendations.filter((x) => x.autoApplicable).length, impacts: Object.values(rv.result.impacts ?? {}).map((i) => ({ atsDelta: i.atsDelta, regressions: i.regressions.map((g) => `${g.severity}:${g.id}`) })), usage: rv.result.usage } : { error: rv.error };
  }
  return out;
}

const t0 = Date.now();
const results: Record<string, unknown>[] = [];
try {
  results.push(await scenario("A", M12_POSTINGS.find((p) => p.id === "m12-backend") ?? M12_POSTINGS[0], true));
  results.push(await scenario("B", M12_HOLDOUT.find((p) => p.id === "m12-h-robotics") ?? M12_HOLDOUT[0], false));
} finally {
  await (shared as PdfRenderer | null)?.close();
}
await mkdir(OUT, { recursive: true });
const total = { calls: sent, budget: BUDGET, failed: log.filter((l) => !l.ok).length, inputTokens: log.reduce((s, l) => s + l.inputTokens, 0), outputTokens: log.reduce((s, l) => s + l.outputTokens, 0), ms: Date.now() - t0 };
await writeFile(join(OUT, "results.json"), JSON.stringify({ generatedAt: new Date().toISOString(), fixtures: "richBenchmarkEvidence + M12 postings (synthetic)", models: { atsContext: modelFor("professional", cfg, "atsContext").label, writer: modelFor("professional", cfg, "generate").label, critic: modelFor("professional", cfg, "hiringReview").label }, total, calls: log, results }, null, 2));
console.log(JSON.stringify(total));
