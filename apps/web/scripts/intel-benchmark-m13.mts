/**
 * M13 deterministic benchmark (no model calls). Re-measures the stored M12
 * benchmark artifacts (synthetic fixtures only: richBenchmarkEvidence +
 * M12_POSTINGS / M12_HOLDOUT) with the M13 tooling:
 *   - technologies the pre-M13 single-line layout would hide (fitTech)
 *   - Chromium DOM + PDF layout inspection (full technologies), all five templates
 *   - estimate vs measurement
 *   - deterministic ATS (ats-compat-v1) on structured content vs the rendered file
 *   - M13B plan + retention ledger against the same evidence
 *   - writing-quality proxies (never evidence of better writing)
 *
 *   npx tsx scripts/intel-benchmark-m13.mts [--in docs/benchmarks/intel-m12-2026-12-04] [--out docs/benchmarks/intel-m13-2026-12-04]
 */
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { ResumeContent } from "../lib/studio/content";
import { contentHash } from "../lib/studio/content";
import { estimatePages } from "../lib/studio/fit";
import { defaultFormat, TEMPLATE_IDS, type FormatSettings } from "../lib/studio/format";
import { inspectLayout } from "../lib/studio/layout-tools";
import { createChromiumRenderer } from "../lib/studio/pdf";
import { hiddenTechnologies } from "../lib/studio/render";
import { M12_HOLDOUT, M12_POSTINGS, richBenchmarkEvidence } from "../lib/studio/benchmark-fixtures";
import { atsCompatibility } from "../lib/intelligence/ats-engine";
import { evidencePack } from "../lib/intelligence/evidence";
import { interpretJob } from "../lib/intelligence/job";
import { renderAndMeasure } from "../lib/intelligence/pipeline";
import { evidenceInventory, planResume, retentionLedger } from "../lib/intelligence/plan";
import { qualityProfile } from "../lib/intelligence/quality";

const arg = (k: string, d: string) => { const i = process.argv.indexOf(k); return i >= 0 ? process.argv[i + 1] : d; };
const IN = arg("--in", "docs/benchmarks/intel-m12-2026-12-04");
const OUT = arg("--out", "docs/benchmarks/intel-m13-2026-12-04");
const evidence = richBenchmarkEvidence();
const postings = new Map([...M12_POSTINGS, ...M12_HOLDOUT].map((p) => [p.id, p]));

interface Artifact { file: string; set: string; posting: string; writer: string; content: ResumeContent; m12Pages?: { final: number; fill: number; basis: string } }
async function load(dir: string, set: string): Promise<Artifact[]> {
  const files = await readdir(dir).catch(() => [] as string[]);
  const out: Artifact[] = [];
  for (const f of files.filter((x) => x.endsWith(".json")).sort()) {
    const d = JSON.parse(await readFile(join(dir, f), "utf8"));
    if (!d.content) continue;
    out.push({ file: `${set}/${f}`, set, posting: d.posting, writer: d.writer ?? "pre-m12", content: d.content, m12Pages: d.pages ? { final: d.pages.final, fill: d.pages.fill, basis: d.pages.basis } : undefined });
  }
  return out;
}

const artifacts = [...await load(join(IN, "raw/pre-m12"), "pre-m12"), ...await load(join(IN, "raw/gen"), "gen"), ...await load(join(IN, "holdout/raw/gen"), "holdout")];
const renderer = await createChromiumRenderer();
const t0 = Date.now();
const rows: Record<string, unknown>[] = [];
try {
  for (const a of artifacts) {
    const p = postings.get(a.posting);
    if (!p) { rows.push({ file: a.file, skipped: "unknown posting" }); continue; }
    const job = p.job;
    const full: FormatSettings = defaultFormat("jakes"), legacy: FormatSettings = { ...full, technologies: "fit" };
    const hidden = hiddenTechnologies(a.content);
    const r = await renderAndMeasure(a.content, full, renderer, job.company);
    const ins = inspectLayout(a.content, full, { dom: r.dom, pdf: r.layout, pages: r.pages }, 0.85);
    const perTemplate: Record<string, { pages: number; estimate: number; freeLines: number; shortLastLines: number; wrappedEntryRows: number }> = {};
    for (const t of TEMPLATE_IDS) {
      const f = defaultFormat(t);
      const m = t === "jakes" ? r : await renderAndMeasure(a.content, f, renderer, job.company);
      const i = t === "jakes" ? ins : inspectLayout(a.content, f, { dom: m.dom, pdf: m.layout, pages: m.pages }, 0.85);
      perTemplate[t] = { pages: m.pages, estimate: estimatePages(a.content, f), freeLines: i.freeLines, shortLastLines: i.shortLastLines.length, wrappedEntryRows: i.wrappedEntryRows };
    }
    const structured = atsCompatibility({ content: a.content, documentHash: contentHash(a.content), job, evidence, file: null });
    const rendered = atsCompatibility({ content: a.content, documentHash: contentHash(a.content), job, evidence, file: r.measurement });
    const pack = evidencePack(evidence, interpretJob(job), [job.title, job.description].join("\n"), { pageLimit: a.content.pageLimit });
    const plan = planResume(evidenceInventory({ evidence, ranked: pack.ranked, aliases: pack.aliases, context: null, layout: full }), a.content, full, 0.91);
    const ledger = retentionLedger({ plan, first: a.content, final: a.content, renderedText: r.measurement.text });
    rows.push({
      file: a.file, set: a.set, posting: a.posting, writer: a.writer,
      hiddenTechnologies: { entries: hidden.length, items: hidden.reduce((s, h) => s + h.hidden.length, 0), examples: hidden.slice(0, 2) },
      estimatePagesLegacy: estimatePages(a.content, legacy), estimatePagesFull: estimatePages(a.content, full),
      measured: { pages: r.pages, freeLines: ins.freeLines, remainingPx: ins.remainingPx, usablePx: ins.usablePx, status: ins.status, shortLastLines: ins.shortLastLines.length, longBullets: ins.bullets.filter((b) => b.lines >= 3).length, wrappedEntryRows: ins.wrappedEntryRows, orphanedHeadings: ins.orphanedHeadings, sections: ins.sections, domMatched: !!r.dom && r.dom.bullets.length === ins.bullets.length },
      m12: a.m12Pages ?? null,
      perTemplate,
      ats: { structured: structured.score, rendered: rendered.score, parsingRendered: rendered.categories.parsing.score },
      retention: { ...ledger.counts, strongNotShown: ledger.strongDropped.length, capacityLines: plan.capacityLines },
      quality: qualityProfile(a.content).criteria,
    });
    process.stdout.write(`${a.file}: ${r.pages}p, free ${ins.freeLines} lines, hidden tech ${hidden.length}\n`);
  }
} finally {
  await renderer.close();
}

await mkdir(OUT, { recursive: true });
const results = { generatedAt: new Date().toISOString(), durationMs: Date.now() - t0, modelCalls: 0, input: IN, fixtures: "richBenchmarkEvidence + M12_POSTINGS/M12_HOLDOUT (synthetic)", rows };
await writeFile(join(OUT, "results.json"), JSON.stringify(results, null, 2));

// ---- summary -------------------------------------------------------------------------------------
type Row = { file: string; set: string; writer: string; hiddenTechnologies: { entries: number; items: number }; estimatePagesLegacy: number; estimatePagesFull: number; measured: { pages: number; freeLines: number; shortLastLines: number; longBullets: number; wrappedEntryRows: number; orphanedHeadings: string[]; domMatched: boolean }; perTemplate: Record<string, { pages: number; estimate: number }>; ats: { structured: number | null; rendered: number | null }; retention: { planned: number; included: number; omitted_space: number; omitted_relevance: number; not_planned_included: number; strongNotShown: number }; quality: Record<string, number | null> };
const ok = rows.filter((r) => !("skipped" in r)) as unknown as Row[];
const lines: string[] = [
  "# M13 deterministic benchmark (no model calls)", "",
  `Generated ${results.generatedAt} in ${Math.round(results.durationMs / 1000)} s. Input: the stored M12 artifacts (${ok.length} résumés; synthetic fixtures). Model calls: 0.`, "",
  "What this measures: layout and evidence handling of existing drafts with the M13 tools. What it does not measure: whether M13 *generation* writes better résumés (that needs live generation and blind judging; deferred).", "",
  "## Technologies and layout (Jake's, full technologies line, rendered in Chromium)", "",
  "| Artifact | Hidden by old 1-line tech | Est. pages old→full | Measured pages | Free lines | Short last lines | 3+ line bullets | Wrapped entry rows | DOM matched |",
  "|---|---|---|---|---|---|---|---|---|",
  ...ok.map((r) => `| ${r.file} | ${r.hiddenTechnologies.items} in ${r.hiddenTechnologies.entries} entr. | ${r.estimatePagesLegacy}→${r.estimatePagesFull} | ${r.measured.pages} | ${r.measured.freeLines} | ${r.measured.shortLastLines} | ${r.measured.longBullets} | ${r.measured.wrappedEntryRows} | ${r.measured.domMatched ? "yes" : "no"} |`),
  "", "## Five templates: measured pages (estimate)", "",
  `| Artifact | ${TEMPLATE_IDS.join(" | ")} |`, `|---|${TEMPLATE_IDS.map(() => "---").join("|")}|`,
  ...ok.map((r) => `| ${r.file} | ${TEMPLATE_IDS.map((t) => `${r.perTemplate[t].pages} (${r.perTemplate[t].estimate})`).join(" | ")} |`),
  "", `Estimate agreement: ${ok.flatMap((r) => TEMPLATE_IDS.map((t) => r.perTemplate[t].pages === r.perTemplate[t].estimate)).filter(Boolean).length} of ${ok.length * TEMPLATE_IDS.length} template renders.`,
  "", "## Deterministic ATS (ats-compat-v1) and retention against the M13B plan", "",
  "| Artifact | ATS structured | ATS rendered | Planned | Planned & shown | Shown, not planned | Left out (space) | Less relevant | Planned results not shown |",
  "|---|---|---|---|---|---|---|---|---|",
  ...ok.map((r) => `| ${r.file} | ${r.ats.structured ?? "n/a"} | ${r.ats.rendered ?? "n/a"} | ${r.retention.planned} | ${r.retention.included} | ${r.retention.not_planned_included} | ${r.retention.omitted_space} | ${r.retention.omitted_relevance} | ${r.retention.strongNotShown} |`),
  "", "The plan here is computed without a contextual ATS interpretation (no model call), so relevance comes from the job ranking only.",
  "", "## Writing-quality proxies (0–100; deterministic text signals, NOT a quality score)", "",
  `| Artifact | ${Object.keys(ok[0]?.quality ?? {}).join(" | ")} |`, `|---|${Object.keys(ok[0]?.quality ?? {}).map(() => "---").join("|")}|`,
  ...ok.map((r) => `| ${r.file} | ${Object.values(r.quality).map((v) => v ?? "n/a").join(" | ")} |`),
  "", "Proxies cannot show that one draft is better written; they flag patterns (weak ownership phrasing, missing outcomes, buzzwords) for human review.",
];
await writeFile(join(OUT, "summary.md"), `${lines.join("\n")}\n`);
console.log(`wrote ${OUT}/results.json and summary.md (${ok.length} artifacts, ${Math.round((Date.now() - t0) / 1000)} s, 0 model calls)`);
