/**
 * Before/after check of the Direct V2.1 bullet structure policy on the frozen Astra vs Sol results
 * (0 model calls). Re-applies only the deterministic policy to each saved résumé: the saved runs did not
 * keep their reserve bullets, so short entries can only be raised with the entry's own verified master
 * accomplishments here; a live generation also has its fact-guarded reserves.
 *
 *   node --import tsx scripts/bullet-structure-benchmark.ts <bench dir>   (…/benchmarks/astra-vs-sol)
 *
 * Writes <bench dir>/structure/ (private: contains résumé text, never commit) and prints an aggregate table.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { atsReportV3, type AtsContext } from "../lib/intelligence/ats-context";
import { fitStructure, masterCandidates, structureViolations } from "../lib/intelligence/bullet-structure";
import { measurePages } from "../lib/intelligence/pipeline";
import { layoutMetrics } from "../lib/intelligence/review";
import { contentHash, type ResumeContent } from "../lib/studio/content";
import { blocking, guardResume } from "../lib/studio/facts";
import type { FormatSettings } from "../lib/studio/format";
import type { Evidence } from "../lib/studio/master";
import { createChromiumRenderer, type PdfRenderer } from "../lib/studio/pdf";
import type { JobContext } from "../lib/studio/proposals";

const dir = process.argv[2];
if (!dir || !existsSync(path.join(dir, "inputs", "snapshot.json"))) throw new Error("usage: bullet-structure-benchmark.ts <astra-vs-sol bench dir>");
const read = <T,>(p: string): T => JSON.parse(readFileSync(p, "utf8")) as T;
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/;
const snapshot = JSON.parse(readFileSync(path.join(dir, "inputs", "snapshot.json"), "utf8"), (k, v) =>
  typeof v === "string" && ["startDate", "endDate", "createdAt", "updatedAt"].includes(k) && ISO.test(v) ? new Date(v) : v) as { format: FormatSettings; fillConfig: { min: number; max: number }; eligibleEvidence: Evidence };
const evidence = snapshot.eligibleEvidence;
const fill = { ...snapshot.fillConfig };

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
      const assess = async (c: ResumeContent) => {
        const m = await measurePages(c, snapshot.format, renderer, jobCtx.company);
        const lay = layoutMetrics(c, snapshot.format, m.basis === "measured" ? m.pages : null, m.layout, { ...fill } as never);
        const rep = atsReportV3({ content: c, documentHash: contentHash(c), job: jobCtx, evidence, file: m.rendered?.measurement ?? null }, ats);
        const reqs = "contextual" in rep ? rep.contextual.requirements : [];
        return {
          pages: m.pages, fill: Math.round(lay.targetFill * 1000) / 1000, freeLines: lay.freeLines ?? null,
          qualification: rep.qualification.score,
          requirementsShown: reqs.filter((r) => "assessment" in r && (r.assessment === "demonstrated" || r.assessment === "partial")).length,
          requirements: reqs.length,
          blocking: blocking(guardResume(c, evidence)).length,
          experience: c.entries.filter((e) => e.section === "experience").map((e) => e.bullets.length),
          projects: c.entries.filter((e) => e.section === "projects").map((e) => e.bullets.length),
          violations: structureViolations(c),
        };
      };
      for (const f of readdirSync(path.join(dir, "results", job)).filter((x) => x.endsWith(".content.json"))) {
        const model = f.replace(".content.json", "");
        const before = read<ResumeContent>(path.join(dir, "results", job, f));
        const t0 = performance.now();
        let measures = 0;
        const fitted = await fitStructure(before, masterCandidates(before, evidence), async (d) => {
          measures++;
          const m = await measurePages(d, snapshot.format, renderer, jobCtx.company);
          const lay = layoutMetrics(d, snapshot.format, m.basis === "measured" ? m.pages : null, m.layout, { ...fill } as never);
          return { pages: m.pages, fill: lay.targetFill };
        }, { targetPages: 1, minFill: fill.min, maxFill: fill.max, score: (d) => atsReportV3({ content: d, documentHash: contentHash(d), job: jobCtx, evidence, file: null }, ats).qualification.score ?? 0 });
        const ms = Math.round(performance.now() - t0);
        const row = { job, model, before: await assess(before), after: await assess(fitted.resume), actions: fitted.report.actions, projectMode: fitted.report.projectMode, experienceShare: fitted.report.experienceShare, remaining: fitted.report.violations, modelCalls: 0, measures, policyMs: ms };
        rows.push(row);
        writeFileSync(path.join(out, `${job}-${model}.after.content.json`), JSON.stringify(fitted.resume, null, 2));
        console.log(`${job}/${model}: exp ${JSON.stringify(row.before.experience)}→${JSON.stringify(row.after.experience)} proj ${JSON.stringify(row.before.projects)}→${JSON.stringify(row.after.projects)} (${row.projectMode}) fill ${row.before.fill}→${row.after.fill} pages ${row.before.pages}→${row.after.pages} qual ${row.before.qualification}→${row.after.qualification} shown ${row.before.requirementsShown}→${row.after.requirementsShown}/${row.after.requirements} blocking ${row.before.blocking}→${row.after.blocking} measures ${measures} ${ms}ms`);
      }
    }
  } finally {
    await chromium.close();
  }
  writeFileSync(path.join(out, "summary.json"), JSON.stringify(rows, null, 2));
}

main().catch((e) => { console.error(e); process.exit(1); });
