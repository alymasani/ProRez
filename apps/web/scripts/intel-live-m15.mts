/**
 * M15H live pilot (SYNTHETIC data only). Hard budget: --budget (default 20) model calls; a call beyond it
 * is refused before it is sent. Same evidence, posting, template (Jake's), page target (1) and model
 * configuration (Professional: Sol medium via Codex) for every arm.
 *
 * Per posting: 1 contextual-ATS call (shared by all arms) → M14B independent generation (real writer) →
 * M15 composition with the writer bank → M15 composition with the master bank (0 calls).
 * Writes raw outputs and blinded A/B packets (M14B vs M15-writer, randomized order) for HUMAN review.
 *
 *   npx tsx --env-file-if-exists=.env.worker.local scripts/intel-live-m15.mts [--budget 20] [--postings id,id]
 */
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { createHash } from "node:crypto";
import { runComposition } from "../lib/composition/pipeline";
import { DEV_POSTINGS, PROFILE_OF, PROFILES, SYNTHETIC_LABELS } from "../lib/composition/benchmark-fixtures";
import { runAtsContext, type AtsContext } from "../lib/intelligence/ats-context";
import { intelConfigFromEnv, modelFor } from "../lib/intelligence/config";
import { runFreshGeneration } from "../lib/intelligence/fresh-generation";
import { defaultMakeProvider, renderAndMeasure } from "../lib/intelligence/pipeline";
import { resumeText, type ResumeContent } from "../lib/studio/content";
import { blocking, guardResume } from "../lib/studio/facts";
import { defaultFormat } from "../lib/studio/format";
import { createChromiumRenderer, type PdfRenderer } from "../lib/studio/pdf";
import type { GenerateRequest, StudioProvider, Usage } from "../lib/studio/providers";

const arg = (k: string, d: string) => (process.argv.includes(k) ? process.argv[process.argv.indexOf(k) + 1] : d);
const BUDGET = Number(arg("--budget", "20"));
const IDS = arg("--postings", "m12-embedded,m12-backend,m15-rivian-like-de,m12-h-systems").split(",");
const OUT = path.resolve("docs/benchmarks/intel-m15-2026-12-05/live");
const layout = defaultFormat("jakes");
let sent = 0;
const log: { step: string; posting: string; usage: Usage | null; ok: boolean; ms: number; error?: string }[] = [];

const base = defaultMakeProvider();
function wrap(step: string, posting: string, p: StudioProvider): StudioProvider {
  return {
    ...p,
    async generate<T>(req: GenerateRequest<T>) {
      if (sent >= BUDGET) { log.push({ step, posting, usage: null, ok: false, ms: 0, error: "budget reached (not sent)" }); return { ok: false as const, error: `live budget of ${BUDGET} calls reached (not sent)`, usage: { provider: p.name, model: p.model, inputTokens: 0, outputTokens: 0, costUsd: 0, costNote: "not sent" } as Usage }; }
      sent++;
      const t = Date.now();
      const r = await p.generate(req);
      log.push({ step, posting, usage: r.usage, ok: r.ok, ms: Date.now() - t, error: r.ok ? undefined : r.error.slice(0, 300) });
      console.log(`[${sent}/${BUDGET}] ${posting} ${step} ${r.ok ? "ok" : "FAIL"} ${Math.round((Date.now() - t) / 1000)}s in=${r.usage.inputTokens} out=${r.usage.outputTokens}`);
      return r;
    },
  };
}

const ids = (c: ResumeContent) => [...new Set(c.entries.filter((e) => e.section !== "education").flatMap((e) => e.bullets.flatMap((b) => b.sourceIds)))];

async function main() {
  await mkdir(OUT, { recursive: true });
  const cfg = intelConfigFromEnv();
  const mode = "professional" as const;
  const writerChoice = modelFor(mode, cfg, "generate");
  const atsChoice = modelFor(mode, cfg, "atsContext");
  const shared: PdfRenderer = await createChromiumRenderer();
  const renderer = async (): Promise<PdfRenderer> => ({ render: (h) => shared.render(h), measure: (h) => shared.measure!(h), close: async () => undefined });
  const rows: Record<string, unknown>[] = [];
  const blind: string[] = [];
  try {
    for (const id of IDS) {
      const p = DEV_POSTINGS.find((x) => x.id === id);
      if (!p) continue;
      const ev = PROFILES[PROFILE_OF[id] ?? "rich"]();
      const row: Record<string, unknown> = { posting: id, writer: writerChoice, ats: atsChoice };
      // 1) contextual ATS (shared)
      const ctxR = await runAtsContext({ provider: wrap("ats-context", id, base(atsChoice)), choice: atsChoice, userId: ev.userId, evidence: ev, job: p.job });
      const ctx: AtsContext | null = ctxR.ok ? ctxR.context : null;
      row.atsContext = ctxR.ok ? { requirements: ctx!.requirements.length, validation: ctx!.validation } : { error: ctxR.error };
      if (ctx) await writeFile(path.join(OUT, `${id}.ats-context.json`), JSON.stringify(ctx, null, 1));
      const outcome = async (name: string, content: ResumeContent | null, extra: Record<string, unknown>) => {
        if (!content) return { arm: name, ...extra };
        const rd = await renderAndMeasure(content, layout, shared, p.job.company);
        const lab = SYNTHETIC_LABELS[id];
        const s = new Set(ids(content));
        await writeFile(path.join(OUT, `${id}.${name}.json`), JSON.stringify(content, null, 1));
        return { arm: name, pages: rd.pages, fill: rd.layout?.lastPageUtilization ?? null, bullets: s.size, blocking: blocking(guardResume(content, ev)).map((i) => i.message), essentialRecall: lab ? lab.essential.filter((x) => s.has(x)).length / lab.essential.length : null, ...extra };
      };
      // 2) M14B (real writer)
      const m14 = await runFreshGeneration({ evidence: ev, job: p.job, mode, choice: writerChoice, makeProvider: (c) => wrap("m14b", id, base(c)), template: layout, pageLimit: 1, renderer, atsContext: ctx });
      row.m14b = await outcome("m14b", m14.ok ? m14.content : null, m14.ok ? { usage: m14.usage, correction: m14.correction.status } : { error: m14.error });
      // 3) M15 writer bank
      const e = await runComposition({ evidence: ev, job: p.job, layout, pageLimit: 1, atsContext: ctx, bankSource: "ai", provider: wrap("m15-writer", id, base(writerChoice)), providerMeta: { provider: writerChoice.provider, model: writerChoice.model, effort: writerChoice.effort }, renderer });
      row.m15ai = await outcome("m15ai", e.ok ? e.content : null, e.ok ? { status: e.diagnostics.status, bank: { candidates: e.bank.candidates.length, ai: e.bank.candidates.filter((c) => c.provenance.origin === "ai").length, rejected: e.bank.rejected.length, rejectedSamples: e.bank.rejected.slice(0, 6) }, timings: e.diagnostics.timings, calls: e.usages.length, tokens: e.usages.reduce((s, u) => s + u.inputTokens + u.outputTokens, 0) } : { error: e.error });
      if (e.ok) await writeFile(path.join(OUT, `${id}.m15ai.bank.json`), JSON.stringify(e.bank, null, 1));
      // 4) M15 master bank with the same context (0 calls)
      const m = await runComposition({ evidence: ev, job: p.job, layout, pageLimit: 1, atsContext: ctx, bankSource: "master", renderer });
      row.m15master = await outcome("m15master", m.ok ? m.content : null, m.ok ? { status: m.diagnostics.status } : { error: m.error });
      rows.push(row);
      // Blinded packet: M14B vs M15-writer, order from a hash (recorded in the key file, not the packet).
      if (m14.ok && e.ok) {
        const flip = createHash("sha256").update(id).digest()[0] % 2 === 1;
        const [x, y] = flip ? [e.content, m14.content] : [m14.content, e.content];
        blind.push(`## ${id}: ${p.job.title}\n\n### Résumé 1\n\n${resumeText(x)}\n\n### Résumé 2\n\n${resumeText(y)}\n`);
        await writeFile(path.join(OUT, `blind-key.${id}.json`), JSON.stringify({ "Résumé 1": flip ? "m15ai" : "m14b", "Résumé 2": flip ? "m14b" : "m15ai" }));
      }
      await writeFile(path.join(OUT, "results.json"), JSON.stringify({ budget: BUDGET, sent, rows, log }, null, 1));
    }
  } finally { await shared.close(); }
  await writeFile(path.join(OUT, "blind-packets.md"), `# Blinded pairs (HUMAN review pending)\n\nQuestion: which presentation of the same candidate is more likely to merit initial interview advancement for this posting, and why? Record win/tie/loss, strength, reasons and any unsupported claim. Keys are in blind-key.*.json; do not open them before judging.\n\n${blind.join("\n---\n\n")}`);
  await writeFile(path.join(OUT, "results.json"), JSON.stringify({ budget: BUDGET, sent, rows, log }, null, 1));
  console.log("done; calls sent:", sent);
}
await main();
