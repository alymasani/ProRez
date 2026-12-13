/**
 * Offline composition benchmark on the frozen Astra vs Sol results (0 model calls). For each saved résumé it compares:
 *   baseline     the writer's saved document (M18D.4 reserve fitting at the time)
 *   structure-v1 bullet-structure.ts (current default)
 *   structure-v2 composition-v2.ts (PROREZ_INTEL_COMPOSITION=structure-v2)
 * on structure, job coverage, information retention (metrics, mechanisms, high-value bullets), redundancy, page use
 * and cost. Limits: the saved runs kept no reserve bullets (only verbatim verified master text can raise an entry
 * here), and recomposing saved content cannot show the effect of a changed writer prompt.
 *
 *   node node_modules/tsx/dist/cli.mjs scripts/bullet-structure-benchmark.ts <bench dir>   (…/benchmarks/astra-vs-sol)
 *
 * Writes <bench dir>/structure/ (private: contains résumé text, never commit) and prints per-row and aggregate lines.
 */
import { pathToFileURL } from "node:url";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { atsReportV3, type AtsContext } from "../lib/intelligence/ats-context";
import { fitStructure, guardedCandidates, masterCandidates, structureViolations } from "../lib/intelligence/bullet-structure";
import { bulletValue, COMPOSITION_V2_VERSION, composeV2, redundant, valueContext } from "../lib/intelligence/composition-v2";
import { interpretJob } from "../lib/intelligence/job";
import { measurePages } from "../lib/intelligence/pipeline";
import { layoutMetrics } from "../lib/intelligence/review";
import { contentHash, type ResumeContent } from "../lib/studio/content";
import { blocking, guardResume } from "../lib/studio/facts";
import { TEMPLATE_CAPABILITIES, type FormatSettings } from "../lib/studio/format";
import type { Evidence } from "../lib/studio/master";
import { createChromiumRenderer, type PdfRenderer } from "../lib/studio/pdf";
import type { JobContext } from "../lib/studio/proposals";

const dir = process.argv[2];
if (!dir || !existsSync(path.join(dir, "inputs", "snapshot.json"))) throw new Error("usage: bullet-structure-benchmark.ts <astra-vs-sol bench dir>");
const read = <T,>(p: string): T => JSON.parse(readFileSync(p, "utf8")) as T;
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/;
const snapshot = JSON.parse(readFileSync(path.join(dir, "inputs", "snapshot.json"), "utf8"), (k, v) =>
  typeof v === "string" && ["startDate", "endDate", "createdAt", "updatedAt"].includes(k) && ISO.test(v) ? new Date(v) : v) as { format: FormatSettings; fillConfig: { min: number; max: number }; eligibleEvidence: Evidence };
// Optional "--template <id>": recompose in another template than the frozen one (the frozen runs used "classic").
const tplArg = process.argv.indexOf("--template");
const TEMPLATE_OVERRIDE = tplArg > 0 ? process.argv[tplArg + 1] as FormatSettings["template"] : null;
if (TEMPLATE_OVERRIDE) snapshot.format = { ...snapshot.format, template: TEMPLATE_OVERRIDE };
const evidence = snapshot.eligibleEvidence;
const fill = { ...snapshot.fillConfig };
// Optional fourth arm: the previous composer, loaded from an uncommitted copy (git show dfbc8a6:.../composition-v2.ts > lib/intelligence/_composition-v2-0.bench.ts).
const V20_PATH = path.join(process.cwd(), "lib", "intelligence", "_composition-v2-0.bench.ts");
const HAS_V20 = existsSync(V20_PATH);
const ARMS = (HAS_V20 ? ["baseline", "structure-v1", "structure-v2.0", "structure-v2"] : ["baseline", "structure-v1", "structure-v2"]) as readonly ("baseline" | "structure-v1" | "structure-v2.0" | "structure-v2")[];
type Arm = typeof ARMS[number];
type ComposeFn = typeof composeV2;

async function main() {
  const chromium = await createChromiumRenderer();
  const renderer = async (): Promise<PdfRenderer> => ({ render: (h) => chromium.render(h), measure: chromium.measure ? (h) => chromium.measure!(h) : undefined, close: async () => undefined });
  const out = path.join(dir, "structure");
  mkdirSync(out, { recursive: true });
  const rows: Record<string, unknown>[] = [];
  try {
    for (const job of readdirSync(path.join(dir, "results"))) {
      const jobCtx = read<JobContext>(path.join(dir, "inputs", `${job}-job.json`));
      const ats = read<AtsContext>(path.join(dir, "evaluations", `${job}-ats-context.json`));
      const interp = interpretJob(jobCtx);
      const vctx = valueContext([jobCtx.title, jobCtx.description, ...jobCtx.responsibilities, ...jobCtx.qualifications].join("\n"), evidence.experiences.flatMap((x) => x.technologies), interp.concepts);
      const score = (d: ResumeContent) => atsReportV3({ content: d, documentHash: contentHash(d), job: jobCtx, evidence, file: null }, ats).qualification.score ?? 0;
      let measures = 0;
      const measure = async (d: ResumeContent) => {
        measures++;
        const m = await measurePages(d, snapshot.format, renderer, jobCtx.company);
        const lay = layoutMetrics(d, snapshot.format, m.basis === "measured" ? m.pages : null, m.layout, { ...fill } as never);
        return { pages: m.pages, fill: lay.targetFill };
      };
      const assess = async (c: ResumeContent, base: ResumeContent) => {
        const m = await measurePages(c, snapshot.format, renderer, jobCtx.company);
        const lay = layoutMetrics(c, snapshot.format, m.basis === "measured" ? m.pages : null, m.layout, { ...fill } as never);
        const rep = atsReportV3({ content: c, documentHash: contentHash(c), job: jobCtx, evidence, file: m.rendered?.measurement ?? null }, ats);
        const reqs = "contextual" in rep ? rep.contextual.requirements : [];
        const bullets = c.entries.flatMap((e) => e.bullets);
        const shown = new Set(bullets.map((b) => b.text));
        const baseBullets = base.entries.flatMap((e) => e.bullets).map((b) => ({ text: b.text, v: bulletValue(b.text, vctx) }));
        const sorted = [...baseBullets].sort((a, b) => b.v.value - a.v.value);
        const top = sorted.slice(0, Math.max(1, Math.ceil(sorted.length / 4)));
        const kept = (xs: typeof baseBullets) => (xs.length ? Math.round((xs.filter((x) => shown.has(x.text)).length / xs.length) * 1000) / 1000 : 1);
        let pairs = 0;
        for (let a = 0; a < bullets.length; a++) for (let b = a + 1; b < bullets.length; b++) if (redundant(bullets[a], bullets[b])) pairs++;
        const proj = c.entries.filter((e) => e.section === "projects").map((e) => e.bullets.length);
        return {
          pages: m.pages, fill: Math.round(lay.targetFill * 1000) / 1000,
          qualification: rep.qualification.score,
          requirementsShown: reqs.filter((r) => "assessment" in r && (r.assessment === "demonstrated" || r.assessment === "partial")).length,
          requirements: reqs.length,
          blocking: blocking(guardResume(c, evidence)).length,
          experience: c.entries.filter((e) => e.section === "experience").map((e) => e.bullets.length),
          projects: proj,
          mixedProjects: proj.length > 0 && !(proj.every((k) => k === 1) || proj.every((k) => k >= 2)),
          v1Breaks: structureViolations(c).length,
          bullets: bullets.length,
          metricBullets: bullets.filter((b) => bulletValue(b.text, vctx).metric).length,
          mechanismBullets: bullets.filter((b) => bulletValue(b.text, vctx).mechanism).length,
          value: Math.round(bullets.reduce((s, b) => s + bulletValue(b.text, vctx).value, 0) * 10) / 10,
          retention: { metric: kept(baseBullets.filter((x) => x.v.metric)), mechanism: kept(baseBullets.filter((x) => x.v.mechanism)), topQuartile: kept(top), all: kept(baseBullets) },
          redundantPairs: pairs,
          sources: new Set(bullets.flatMap((b) => b.sourceIds)).size,
        };
      };
      for (const f of readdirSync(path.join(dir, "results", job)).filter((x) => x.endsWith(".content.json"))) {
        const model = f.replace(".content.json", "");
        const base = read<ResumeContent>(path.join(dir, "results", job, f));
        const row: Record<string, unknown> = { job, model, modelCalls: 0 };
        for (const arm of ARMS) {
          measures = 0;
          const t0 = performance.now();
          let doc = base, extra: Record<string, unknown> = {};
          if (arm === "structure-v1") {
            const r = await fitStructure(base, guardedCandidates(base, masterCandidates(base, evidence), evidence), measure, { targetPages: 1, minFill: fill.min, maxFill: fill.max, score });
            doc = r.resume; extra = { actions: r.report.actions, remaining: r.report.violations };
          } else if (arm === "structure-v2.0") {
            const old = (await import(pathToFileURL(V20_PATH).href)) as { composeV2: ComposeFn };
            const r = await old.composeV2(base, guardedCandidates(base, masterCandidates(base, evidence), evidence), measure, { targetPages: 1, minFill: fill.min, maxFill: fill.max, score, value: vctx, template: TEMPLATE_CAPABILITIES[snapshot.format.template] });
            doc = r.resume; extra = { profile: r.report.profile, actions: r.report.actions, soft: r.report.soft, removed: r.report.removed.length };
          } else if (arm === "structure-v2") {
            const r = await composeV2(base, guardedCandidates(base, masterCandidates(base, evidence), evidence), measure, { targetPages: 1, minFill: fill.min, maxFill: fill.max, score, value: vctx, template: TEMPLATE_CAPABILITIES[snapshot.format.template] });
            doc = r.resume; extra = { profile: r.report.profile, preferred: r.report.preferred, actions: r.report.actions, soft: r.report.soft, removed: r.report.removed.length };
          }
          const ms = Math.round(performance.now() - t0);
          row[arm] = { ...(await assess(doc, base)), measures, ms, ...extra };
          if (arm !== "baseline") writeFileSync(path.join(out, `${job}-${model}.${arm}${TEMPLATE_OVERRIDE ? `.${TEMPLATE_OVERRIDE}` : ""}.content.json`), JSON.stringify(doc, null, 2));
        }
        rows.push(row);
        const s = (a: Arm) => row[a] as Record<string, unknown> & { retention: Record<string, number> };
        console.log(`${job}/${model}: ` + ARMS.map((a) => `${a} exp ${JSON.stringify(s(a).experience)} proj ${JSON.stringify(s(a).projects)} qual ${s(a).qualification} fill ${s(a).fill} metric ${s(a).metricBullets} value ${s(a).value} top-kept ${s(a).retention.topQuartile}${a === "structure-v2" ? ` profile ${(s(a).profile as { id: string }).id}` : ""}`).join(" | "));
      }
    }
  } finally {
    await chromium.close();
  }
  writeFileSync(path.join(out, `summary-${COMPOSITION_V2_VERSION.replace("composition-", "")}${TEMPLATE_OVERRIDE ? `-${TEMPLATE_OVERRIDE}` : ""}.json`), JSON.stringify(rows, null, 2));
  const agg = (arm: Arm, k: string) => rows.map((r) => (r[arm] as Record<string, number>)[k]);
  const mean = (xs: number[]) => Math.round((xs.reduce((a, b) => a + b, 0) / xs.length) * 1000) / 1000;
  for (const arm of ARMS) {
    const ret = rows.map((r) => (r[arm] as { retention: Record<string, number> }).retention);
    console.log(`${arm}: rule-breaking ${rows.filter((r) => ((r[arm] as Record<string, number>).v1Breaks) > 0).length}/9, mixed projects ${rows.filter((r) => (r[arm] as Record<string, boolean>).mixedProjects).length}, pages>1 ${agg(arm, "pages").filter((p) => p > 1).length}, blocking ${agg(arm, "blocking").reduce((a, b) => a + b, 0)}, qual mean ${mean(agg(arm, "qualification"))} min ${Math.min(...agg(arm, "qualification"))}, shown ${mean(agg(arm, "requirementsShown"))}, fill mean ${mean(agg(arm, "fill"))} min ${Math.min(...agg(arm, "fill"))}, metric bullets ${mean(agg(arm, "metricBullets"))}, value ${mean(agg(arm, "value"))}, retention metric ${mean(ret.map((x) => x.metric))} mechanism ${mean(ret.map((x) => x.mechanism))} top ${mean(ret.map((x) => x.topQuartile))}, redundant pairs ${agg(arm, "redundantPairs").reduce((a, b) => a + b, 0)}, measures ${agg(arm, "measures").reduce((a, b) => a + b, 0)}, ms ${agg(arm, "ms").reduce((a, b) => a + b, 0)}`);
  }
}

main().catch((e) => { console.error(e); process.exit(1); });
