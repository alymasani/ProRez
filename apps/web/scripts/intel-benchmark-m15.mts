/**
 * M15 benchmark (M15A infrastructure + M15H deterministic experiments). 0 model calls by default.
 * Synthetic fixtures only (lib/composition/benchmark-fixtures.ts). Real Chromium rendering.
 *
 *   npx tsx scripts/intel-benchmark-m15.mts            # development set: arms, search, sweeps, ablations, renderer calibration
 *   npx tsx scripts/intel-benchmark-m15.mts --holdout  # sealed fresh holdouts with the frozen configuration only
 *   options: --out <dir> (default docs/benchmarks/intel-m15-2026-12-05)
 *
 * Arms (identical evidence, posting, template, page target):
 *   A  generic deterministic base (baseResume + fit; the pre-M14 starting document)
 *   C' M14B deterministic proxy (independent pack + planFreshResume, verbatim master bullets). The real
 *      M14B arm needs a writer call per posting and is NOT re-run here (historical artifacts only).
 *   D  M15 composition without renderer local search
 *   E  M15 full composition (master-sentence bank; the writer bank needs live calls)
 * Internal metrics (objective F/C, synthetic-label recall) are diagnostics, not resume quality.
 */
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { assembleBank, masterDrafts } from "../lib/composition/bank";
import { beamSearch, buildCostModel, entryPackages, exactSearch, greedySearch, skillGroups, skillsPx, techLine, type SearchProblem } from "../lib/composition/compose";
import { evidenceUnits, retrieve } from "../lib/composition/evidence";
import { runComposition, type CompositionInput } from "../lib/composition/pipeline";
import { buildMatrix } from "../lib/composition/requirements";
import { DEFAULT_POLICY, objective, rankSkills, scoreCandidates, withWeights, type ScoringPolicy } from "../lib/composition/scoring";
import { DEV_POSTINGS, FORBIDDEN_IDS, FRESH_HOLDOUT_POSTINGS, FROZEN_CONFIG_ID, PROFILE_OF, PROFILES, SYNTHETIC_LABELS, adversarialEvidence } from "../lib/composition/benchmark-fixtures";
import { postingText } from "../lib/intelligence/ats-context";
import { independentEvidencePack } from "../lib/intelligence/evidence";
import { assembleFreshResume, type FreshResumeOutput } from "../lib/intelligence/fresh-generation";
import { interpretJob } from "../lib/intelligence/job";
import { evidenceInventory, planFreshResume } from "../lib/intelligence/plan";
import { renderAndMeasure } from "../lib/intelligence/pipeline";
import { skillMentions } from "../lib/recommend/engine";
import { contentHash, type ResumeContent } from "../lib/studio/content";
import { blocking, guardResume } from "../lib/studio/facts";
import { estimateHeight, fitResumeToPages } from "../lib/studio/fit";
import { defaultFormat, TEMPLATE_IDS, type Layout } from "../lib/studio/format";
import { baseResume, type Evidence } from "../lib/studio/master";
import { createChromiumRenderer, type PdfRenderer } from "../lib/studio/pdf";
import type { BenchmarkPosting } from "../lib/studio/benchmark-fixtures";
import type { JobContext } from "../lib/studio/proposals";

const args = process.argv.slice(2);
const HOLDOUT = args.includes("--holdout");
const OUT = path.resolve(args[args.indexOf("--out") + 1] && args.includes("--out") ? args[args.indexOf("--out") + 1] : "docs/benchmarks/intel-m15-2026-12-05");
const NOW = new Date("2026-12-05T00:00:00Z");
const layout = defaultFormat("jakes");
const r3 = (n: number) => Math.round(n * 1000) / 1000;
const median = (xs: number[]) => { const s = [...xs].sort((a, b) => a - b); return s.length ? (s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2) : NaN; };
const p95 = (xs: number[]) => { const s = [...xs].sort((a, b) => a - b); return s.length ? s[Math.min(s.length - 1, Math.ceil(0.95 * s.length) - 1)] : NaN; };
const mean = (xs: number[]) => (xs.length ? xs.reduce((s, x) => s + x, 0) / xs.length : NaN);
const jaccard = (a: Set<string>, b: Set<string>) => { const u = new Set([...a, ...b]); if (!u.size) return 1; let i = 0; for (const x of a) if (b.has(x)) i++; return i / u.size; };
const sources = (c: ResumeContent) => new Set(c.entries.filter((e) => e.section !== "education").flatMap((e) => e.bullets.flatMap((b) => b.sourceIds)));

let shared: PdfRenderer;
const rendererFactory = async (): Promise<PdfRenderer> => ({ render: (h) => shared.render(h), measure: (h) => shared.measure!(h), close: async () => undefined });

function evidenceFor(p: BenchmarkPosting): Evidence { return PROFILES[PROFILE_OF[p.id] ?? "rich"](); }

// --- Arm A: generic deterministic base ------------------------------------------------
function armA(ev: Evidence, job: JobContext): ResumeContent {
  const text = postingText(job);
  const ids = [...new Set(skillMentions(text).map((m) => m.skillId))];
  return fitResumeToPages(baseResume(ev, ids, 1), layout, 1).content;
}

// --- Arm C': M14B deterministic proxy --------------------------------------------------
function armC(ev: Evidence, job: JobContext): ResumeContent | null {
  const interp = interpretJob(job);
  const jobText = [job.title, job.description, ...job.qualifications].join("\n");
  const pack = independentEvidencePack(ev, interp, jobText, { pageLimit: 1 });
  const inv = evidenceInventory({ evidence: ev, ranked: pack.ranked, aliases: pack.aliases, context: null, layout, job: interp, jobText });
  const plan = planFreshResume(inv, ev, layout, 1);
  const byExp = new Map<string, typeof plan.selected>();
  for (const it of plan.selected) byExp.set(it.experienceId, [...(byExp.get(it.experienceId) ?? []), it]);
  const jobLower = jobText.toLowerCase();
  const entries = [...byExp.keys()].sort((a, b) => byExp.get(b)!.reduce((s, x) => s + x.score, 0) - byExp.get(a)!.reduce((s, x) => s + x.score, 0)).flatMap((id) => {
    const x = ev.experiences.find((e) => e.id === id); const alias = pack.aliases.toAlias.get(id);
    if (!x || !alias || ["education", "certification", "training"].includes(x.kind)) return [];
    const rel = x.technologies.filter((t) => jobLower.includes(t.toLowerCase()));
    return [{ entry: alias, reason: "plan", technologies: (rel.length ? rel : x.technologies).slice(0, 6), bullets: byExp.get(id)!.filter((it) => it.alias).map((it) => ({ text: it.text, sources: [it.alias!] })) }];
  }).filter((e) => e.bullets.length);
  if (!entries.length) return null;
  const skills = ev.skills.filter((s) => ["user_confirmed", "document_supported", "project_supported"].includes(s.verification) && jobLower.includes(s.name.toLowerCase())).map((s) => s.name);
  const hasExp = entries.some((e) => ev.experiences.find((x) => x.id === pack.aliases.toId.get(e.entry))?.kind === "employment");
  const out: FreshResumeOutput = {
    strategy: { roleFocus: `Target ${job.title}`, lead: [entries[0].entry], excluded: [], spacePlan: "planFreshResume allocation", risks: [] },
    summary: { include: false, text: null, sources: [], reason: "proxy" },
    sectionOrder: (["education", ...(hasExp ? ["experience"] : []), "projects", "skills"]) as FreshResumeOutput["sectionOrder"],
    entries, skills: skills.length ? [{ group: "Technical Skills", items: skills.slice(0, 14) }] : [], awards: [], gaps: [],
  };
  const a = assembleFreshResume(out, ev, pack.aliases, 1);
  return a.ok ? a.content : null;
}

async function measureArm(name: string, content: ResumeContent, ev: Evidence, job: JobContext, postingId: string) {
  const rendered = await renderAndMeasure(content, layout, shared, job.company);
  const ids = sources(content);
  const lab = SYNTHETIC_LABELS[postingId];
  const recall = (xs: string[]) => (xs.length ? xs.filter((x) => ids.has(x)).length / xs.length : null);
  // Internal coverage/objective under the default policy using the master bank (same texts).
  const interp = interpretJob(job);
  const matrix = buildMatrix({ interp, context: null, evidence: ev, now: NOW, postingText: postingText(job) });
  const retrieved = retrieve({ units: evidenceUnits(ev), matrix, context: null, pageLimit: 1, limit: 200 }).retrieved;
  const bank = assembleBank({ drafts: masterDrafts(retrieved, "bench"), retrieved, evidence: ev, matrix, context: null, key: "bench" });
  const scored = scoreCandidates(bank.candidates, matrix);
  const byText = new Map(bank.candidates.map((c) => [`${c.sourceEvidenceIds.join("+")}|${c.text}`, c.id]));
  const candIds = content.entries.flatMap((e) => e.bullets.map((b) => byText.get(`${b.sourceIds.join("+")}|${b.text.replace(/\.$/, "")}`) ?? byText.get(`${b.sourceIds.join("+")}|${b.text}`))).filter((x): x is string => !!x);
  const disc = [content.skills.flatMap((g) => g.items).join(", "), ...content.entries.map((e) => e.technologies)].join(" | ");
  const obj = objective({ candidateIds: candIds, discoverableText: disc }, scored, matrix, DEFAULT_POLICY);
  const page = rendered.layout?.pages[0];
  return {
    arm: name, pages: rendered.pages, utilization: rendered.layout ? r3(rendered.layout.lastPageUtilization) : null, bottomWhitespacePt: page ? Math.round(page.bottomWhitespacePt) : null,
    entries: content.entries.filter((e) => e.section !== "education").length, bullets: content.entries.filter((e) => e.section !== "education").reduce((s, e) => s + e.bullets.length, 0),
    skills: content.skills.reduce((s, g) => s + g.items.length, 0), blocking: blocking(guardResume(content, ev)).length, failedChecks: rendered.measurement.checks.filter((c) => c.status === "fail").map((c) => c.id),
    essentialRecall: lab ? recall(lab.essential) : null, strongRecall: lab ? recall(lab.strong) : null,
    forbidden: FORBIDDEN_IDS.filter((x) => ids.has(x)),
    internal: { F: obj.F, C: obj.Cdemonstrated, A: obj.A, matchedBullets: candIds.length },
    ids: [...ids],
  };
}

async function compose(ev: Evidence, job: JobContext, extra: Partial<CompositionInput> = {}) {
  const t0 = performance.now();
  const r = await runComposition({ evidence: ev, job, layout, pageLimit: 1, atsContext: null, bankSource: "master", renderer: rendererFactory, now: NOW, ...extra });
  return { r, ms: Math.round(performance.now() - t0) };
}

function searchProblem(ev: Evidence, job: JobContext, maxEntries: number) {
  const matrix = buildMatrix({ interp: interpretJob(job), context: null, evidence: ev, now: NOW, postingText: postingText(job) });
  const retrieved = retrieve({ units: evidenceUnits(ev), matrix, context: null, pageLimit: 1 }).retrieved;
  const bank = assembleBank({ drafts: masterDrafts(retrieved, "s"), retrieved, evidence: ev, matrix, context: null, key: "s" });
  const scored = scoreCandidates(bank.candidates, matrix);
  const cm = buildCostModel({ evidence: ev, matrix, layout, pages: 1, candidates: bank.candidates, fillMax: 0.97 });
  const skills = skillGroups(rankSkills({ evidence: ev, matrix, candidates: bank.candidates, eligibleEntryIds: new Set(bank.candidates.map((c) => c.experienceId)) }), 12);
  const entries = [...cm.sectionOf.keys()].filter((e) => bank.candidates.some((c) => c.experienceId === e)).map((entryId) => ({ entryId, section: cm.sectionOf.get(entryId)!, preference: "automatic" as const, packages: entryPackages({ entryId, section: cm.sectionOf.get(entryId)!, candidates: [...scored.values()].filter((s) => s.c.experienceId === entryId), cm, byId: scored, preference: "automatic", floor: DEFAULT_POLICY.utilityFloor }).packages }))
    .sort((a, b) => Math.max(...b.packages.map((p) => p.sumU)) - Math.max(...a.packages.map((p) => p.sumU))).slice(0, maxEntries);
  const problem: SearchProblem = { entries, scored, matrix, policy: DEFAULT_POLICY, cm, extraPx: skillsPx(cm, skills), discoverableBase: skills.flatMap((g) => g.items).join(", "), techLineOf: new Map(ev.experiences.map((x) => [x.id, techLine(x, matrix)])) };
  return { problem, all: [...scored.values()].filter((s) => entries.some((e) => e.entryId === s.c.experienceId)) };
}

async function main() {
  await mkdir(OUT, { recursive: true });
  shared = await createChromiumRenderer();
  const results: Record<string, unknown> = { generatedAt: new Date().toISOString(), config: FROZEN_CONFIG_ID, policy: DEFAULT_POLICY, modelCalls: 0, synthetic: true, holdout: HOLDOUT };
  const t0 = performance.now();
  try {
    const postings = HOLDOUT ? FRESH_HOLDOUT_POSTINGS : DEV_POSTINGS;
    // ---- Arms --------------------------------------------------------------------
    const arms: Record<string, unknown>[] = [];
    const eIds = new Map<string, Set<string>>();
    const pdfDir = path.join(OUT, HOLDOUT ? "holdout-pdf" : "pdf");
    await mkdir(pdfDir, { recursive: true });
    for (const p of postings) {
      const ev = evidenceFor(p);
      const row: Record<string, unknown> = { posting: p.id, category: p.category, profile: PROFILE_OF[p.id] ?? "rich" };
      row.A = await measureArm("A", armA(ev, p.job), ev, p.job, p.id);
      const c = armC(ev, p.job); row.C = c ? await measureArm("C'", c, ev, p.job, p.id) : { arm: "C'", error: "assembly failed" };
      if (!HOLDOUT) { const d = await compose(ev, p.job, { ablate: { localSearch: true } }); row.D = d.r.ok ? { ...(await measureArm("D", d.r.content, ev, p.job, p.id)), ms: d.ms } : { arm: "D", error: d.r.error }; }
      const e = await compose(ev, p.job);
      if (e.r.ok) {
        row.E = { ...(await measureArm("E", e.r.content, ev, p.job, p.id)), ms: e.ms, status: e.r.diagnostics.status, timings: e.r.diagnostics.timings, bank: { candidates: e.r.bank.candidates.length, rejected: e.r.bank.rejected.length }, layout: { attempts: e.r.diagnostics.layout.outcome?.attempts.length, measurements: e.r.diagnostics.layout.outcome?.measurements, offsetPx: e.r.diagnostics.layout.outcome?.offsetPx, font: e.r.diagnostics.layout.font, cache: e.r.diagnostics.layout.cache }, search: e.r.diagnostics.search.chosen };
        eIds.set(p.id, sources(e.r.content));
        if (e.r.rendered) await writeFile(path.join(pdfDir, `${p.id}.json`), JSON.stringify(e.r.content, null, 1));
      } else row.E = { arm: "E", error: e.r.error };
      arms.push(row);
      console.log(p.id, JSON.stringify(["A", "C", "D", "E"].map((k) => { const x = row[k] as Record<string, unknown> | undefined; return x ? [k, x.utilization, x.bullets, x.essentialRecall] : null; })));
    }
    results.arms = arms;

    // ---- Pipeline stage tracking (eligible → retrieved → bank → selected → rendered) for labeled postings
    const stages: Record<string, unknown>[] = [];
    for (const p of postings.filter((x) => SYNTHETIC_LABELS[x.id])) {
      const ev = evidenceFor(p); const lab = SYNTHETIC_LABELS[p.id];
      const units = evidenceUnits(ev);
      const matrix = buildMatrix({ interp: interpretJob(p.job), context: null, evidence: ev, now: NOW, postingText: postingText(p.job) });
      const rt = retrieve({ units, matrix, context: null, pageLimit: 1 });
      const bank = assembleBank({ drafts: masterDrafts(rt.retrieved, "st"), retrieved: rt.retrieved, evidence: ev, matrix, context: null, key: "st" });
      const rendered = (arms.find((a) => a.posting === p.id)?.E as { ids?: string[] } | undefined)?.ids ?? [];
      const ess = lab.essential;
      const share = (set: Set<string>) => ess.filter((x) => set.has(x)).length / ess.length;
      stages.push({ posting: p.id, eligible: share(new Set(units.filter((u) => u.eligible).map((u) => u.id))), retrieved: share(new Set(rt.retrieved.map((r) => r.unit.id))), bank: share(new Set(bank.candidates.flatMap((c) => c.sourceEvidenceIds))), rendered: share(new Set(rendered)), missing: ess.filter((x) => !rendered.includes(x)) });
    }
    results.stages = stages;

    if (!HOLDOUT) {
      // ---- Determinism ---------------------------------------------------------------
      const det: Record<string, boolean> = {};
      for (const p of DEV_POSTINGS.slice(0, 3)) { const a = await compose(evidenceFor(p), p.job); const b = await compose(evidenceFor(p), p.job); det[p.id] = a.r.ok && b.r.ok && contentHash(a.r.content) === contentHash(b.r.content); }
      results.determinism = det;

      // ---- Adversarial ----------------------------------------------------------------
      const adv = await compose(adversarialEvidence(), DEV_POSTINGS[1].job);
      results.adversarial = adv.r.ok ? { forbiddenShown: FORBIDDEN_IDS.filter((x) => sources(adv.r.ok ? adv.r.content : ({ entries: [] } as unknown as ResumeContent)).has(x)), blocking: adv.r.blockingIssues.length, excluded: adv.r.diagnostics.retrieval.excluded.filter((x) => FORBIDDEN_IDS.includes(x.id)).map((x) => `${x.id}: ${x.reason}`) } : { error: adv.r.error };

      // ---- Search comparison: exact vs greedy vs beam on small fixtures ------------
      const search: Record<string, unknown>[] = [];
      for (const p of DEV_POSTINGS.filter((x) => (PROFILE_OF[x.id] ?? "rich") === "rich").slice(0, 8)) {
        for (const maxEntries of [4, 5]) {
          const { problem, all } = searchProblem(evidenceFor(p), p.job, maxEntries);
          const ex = exactSearch(problem, 2_000_000);
          const row: Record<string, unknown> = { posting: p.id, entries: maxEntries, exact: { F: ex.best?.F ?? null, ms: ex.stats.ms, expansions: ex.stats.expansions, exhausted: ex.stats.exhausted } };
          const gap = (F: number) => (ex.best && ex.best.F > 0 ? r3((ex.best.F - F) / ex.best.F) : null);
          const g = greedySearch(problem, all); row.greedy = { F: g.best.F, gap: gap(g.best.F), ms: g.stats.ms, expansions: g.stats.expansions };
          for (const w of [8, 16, 32, 64]) { const b = beamSearch(problem, w); row[`beam${w}`] = { F: b.best[0]?.F ?? null, gap: b.best[0] ? gap(b.best[0].F) : null, ms: b.stats.ms, expansions: b.stats.expansions }; }
          search.push(row);
        }
      }
      results.search = search;

      // ---- Policy sweeps (estimate-only; same cached master banks) --------------------
      const labeled = DEV_POSTINGS.filter((p) => SYNTHETIC_LABELS[p.id]);
      const base = new Map<string, Set<string>>();
      const sweepRun = async (policy: ScoringPolicy) => {
        const rows = [];
        for (const p of labeled) {
          const ev = evidenceFor(p); const lab = SYNTHETIC_LABELS[p.id];
          const r = await runComposition({ evidence: ev, job: p.job, layout, pageLimit: 1, atsContext: null, bankSource: "master", estimateOnly: true, policy, now: NOW });
          if (!r.ok) continue;
          const ids = sources(r.content);
          const sc = scoreCandidates(r.bank.candidates, r.matrix, DEFAULT_POLICY);
          const o = objective({ candidateIds: r.diagnostics.selected.candidateIds, discoverableText: "" }, sc, r.matrix, DEFAULT_POLICY);
          rows.push({ p: p.id, ess: lab.essential.filter((x) => ids.has(x)).length / lab.essential.length, strong: lab.strong.filter((x) => ids.has(x)).length / Math.max(1, lab.strong.length), cov: o.Cdemonstrated, bullets: ids.size, util: r.diagnostics.layout.outcome?.utilization ?? 0, ids });
        }
        return rows;
      };
      (await sweepRun(DEFAULT_POLICY)).forEach((x) => base.set(x.p, x.ids));
      const summarize = async (label: string, policy: ScoringPolicy) => {
        const rows = await sweepRun(policy);
        return { label, essentialRecall: r3(mean(rows.map((x) => x.ess))), strongRecall: r3(mean(rows.map((x) => x.strong))), demonstratedCoverage: r3(mean(rows.map((x) => x.cov))), bullets: r3(mean(rows.map((x) => x.bullets))), estUtilization: r3(mean(rows.map((x) => x.util))), jaccardToDefault: r3(mean(rows.map((x) => jaccard(x.ids, base.get(x.p) ?? new Set())))) };
      };
      const sweeps: unknown[] = [];
      for (const [c, a, b] of [[80, 15, 5], [70, 25, 5], [60, 35, 5], [47.5, 47.5, 5], [40, 55, 5], [25, 70, 5], [60, 40, 0], [60, 30, 10]]) sweeps.push(await summarize(`weights ${c}/${a}/${b}`, withWeights(DEFAULT_POLICY, c, a, b)));
      for (const K of [6, 9, 12, 18]) for (const agg of ["linear", "smooth", "quality_sensitive"] as const) sweeps.push(await summarize(`K=${K} ${agg}`, { ...DEFAULT_POLICY, K, aggregation: agg, version: `${DEFAULT_POLICY.version}+K${K}${agg}` }));
      for (const [ctx, tr, me] of [[0.6, 0.15, 0], [0.8, 0.35, 0.1], [1, 0.5, 0.15]]) sweeps.push(await summarize(`credits ctx ${ctx} tr ${tr} mention ${me}`, { ...DEFAULT_POLICY, credits: { ...DEFAULT_POLICY.credits, contextual: ctx, transferable: tr, mention_only: me } }));
      for (const pc of [0, 0.05, 0.1, 0.15]) { const w = { ...DEFAULT_POLICY.qualityWeights, professionalContext: pc }; sweeps.push(await summarize(`professional context ${pc}`, { ...DEFAULT_POLICY, qualityWeights: w })); }
      for (const f of [0.03, 0.05, 0.08]) sweeps.push(await summarize(`utility floor ${f}`, { ...DEFAULT_POLICY, utilityFloor: f }));
      for (const dc of [0, 0.1, 0.2, 0.3]) sweeps.push(await summarize(`domain credit ${dc}`, { ...DEFAULT_POLICY, domainCredit: dc }));
      for (const d of [0, 0.05, 0.1]) sweeps.push(await summarize(`discoverability ${d}`, { ...DEFAULT_POLICY, discoverability: d }));
      sweeps.push(await summarize("no redundancy penalties", { ...DEFAULT_POLICY, penalties: { ...DEFAULT_POLICY.penalties, semantic: 0, techRepeat: 0, fragment: 0 } }));
      // Perturbation ±10%
      for (const s of [0.9, 1.1]) sweeps.push(await summarize(`perturb weights ×${s} coverage`, withWeights(DEFAULT_POLICY, 60 * s, 35, 5)));
      for (const s of [0.9, 1.1]) sweeps.push(await summarize(`perturb credits ×${s}`, { ...DEFAULT_POLICY, credits: { ...DEFAULT_POLICY.credits, contextual: 0.8 * s, transferable: 0.35 * s } }));
      results.sweeps = sweeps;

      // ---- Ablations (rendered) -------------------------------------------------------
      const ablations: unknown[] = [];
      const abl = async (label: string, extra: Partial<CompositionInput>) => {
        const rows = [];
        for (const p of labeled) {
          const ev = evidenceFor(p); const lab = SYNTHETIC_LABELS[p.id];
          const { r, ms } = await compose(ev, p.job, extra);
          if (!r.ok) continue;
          const ids = sources(r.content);
          const sc = scoreCandidates(r.bank.candidates, r.matrix, DEFAULT_POLICY);
          const o = objective({ candidateIds: r.diagnostics.selected.candidateIds, discoverableText: "" }, sc, r.matrix, DEFAULT_POLICY);
          rows.push({ ess: lab.essential.filter((x) => ids.has(x)).length / lab.essential.length, cov: o.Cdemonstrated, F: o.F, fill: r.pages.fill, pages: r.pages.final, ms });
        }
        ablations.push({ label, essentialRecall: r3(mean(rows.map((x) => x.ess))), demonstratedCoverage: r3(mean(rows.map((x) => x.cov))), objectiveDefault: r3(mean(rows.map((x) => x.F))), pdfFill: r3(mean(rows.map((x) => x.fill))), overflow: rows.filter((x) => x.pages > 1).length, msMean: Math.round(mean(rows.map((x) => x.ms))) });
      };
      await abl("full", {});
      await abl("no packages (1 per entry)", { ablate: { packages: true } });
      await abl("no renderer local search", { ablate: { localSearch: true } });
      await abl("no wording variants", { ablate: { variants: true } });
      await abl("no corroboration", { ablate: { corroboration: true } });
      await abl("no redundancy penalties", { ablate: { redundancy: true } });
      await abl("no domain relevance", { policy: { ...DEFAULT_POLICY, domainCredit: 0 } });
      await abl("beam width 8", { beamWidth: 8 });
      results.ablations = ablations;

      // ---- Renderer calibration (L0 vs L1/L2 DOM vs L3 PDF) across templates ------------
      const calib: Record<string, unknown>[] = [];
      for (const t of TEMPLATE_IDS) {
        const lay: Layout = defaultFormat(t);
        for (const p of DEV_POSTINGS.slice(0, 4)) {
          const ev = evidenceFor(p);
          const r = await runComposition({ evidence: ev, job: p.job, layout: lay, pageLimit: 1, atsContext: null, bankSource: "master", renderer: rendererFactory, now: NOW });
          if (!r.ok || !r.rendered) continue;
          const l0 = estimateHeight(r.content, lay);
          const dom = r.rendered.dom?.contentHeightPx ?? null;
          const pg = r.rendered.layout?.pages[0];
          const pdfPx = pg ? (pg.contentBottomPt - pg.contentTopPt) / 0.75 : null;
          calib.push({ template: t, posting: p.id, pages: r.rendered.pages, l0Px: Math.round(l0), domPx: dom && Math.round(dom), pdfPx: pdfPx && Math.round(pdfPx), errL0vsPdfPx: pdfPx ? Math.round(l0 - pdfPx) : null, errDomVsPdfPx: pdfPx && dom ? Math.round(dom - pdfPx) : null, fill: r.pages.fill, font: r.diagnostics.layout.font, clipped: r.rendered.layout?.clippedItems ?? null, orphaned: r.rendered.layout?.orphanedHeadings.length ?? null, ms: r.diagnostics.timings });
        }
      }
      const errs = calib.map((c) => c.errDomVsPdfPx as number | null).filter((x): x is number => x !== null).map(Math.abs);
      const errs0 = calib.map((c) => c.errL0vsPdfPx as number | null).filter((x): x is number => x !== null).map(Math.abs);
      results.renderer = { rows: calib, domVsPdfAbsErrPx: { median: median(errs), p95: p95(errs) }, l0VsPdfAbsErrPx: { median: median(errs0), p95: p95(errs0) }, overflow: calib.filter((c) => (c.pages as number) > 1).length, clipped: calib.filter((c) => (c.clipped as number) > 0).length };

      // ---- Component line-count calibration (L0 vs L1 DOM) on Jake's ---------------------
      {
        const { measureComponents } = await import("../lib/composition/layout");
        const diffs: number[] = []; let n = 0;
        for (const p of DEV_POSTINGS.slice(0, 6)) {
          const ev = evidenceFor(p);
          const matrix = buildMatrix({ interp: interpretJob(p.job), context: null, evidence: ev, now: NOW, postingText: postingText(p.job) });
          const rt = retrieve({ units: evidenceUnits(ev), matrix, context: null, pageLimit: 1 }).retrieved;
          const bank = assembleBank({ drafts: masterDrafts(rt, "c"), retrieved: rt, evidence: ev, matrix, context: null, key: "c" });
          const m = await measureComponents({ renderer: shared, evidence: ev, matrix, candidates: bank.candidates, layout, company: p.job.company });
          const cm = buildCostModel({ evidence: ev, matrix, layout, pages: 1, candidates: bank.candidates, fillMax: 0.97 });
          for (const c of bank.candidates) { const d = m.measurements.get(c.id); if (!d) continue; n++; diffs.push(Math.ceil(c.text.length / cm.m.cpl) - d.lineCount); }
        }
        results.componentLines = { n, exact: diffs.filter((d) => d === 0).length, over: diffs.filter((d) => d > 0).length, under: diffs.filter((d) => d < 0).length, meanAbs: r3(mean(diffs.map(Math.abs))) };
      }

      // ---- Cross-job convergence (E arm, rich profile) ---------------------------------
      const rich = [...eIds].filter(([id]) => (PROFILE_OF[id] ?? "rich") === "rich");
      const pairs: { a: string; b: string; jaccard: number }[] = [];
      for (let i = 0; i < rich.length; i++) for (let j = i + 1; j < rich.length; j++) pairs.push({ a: rich[i][0], b: rich[j][0], jaccard: r3(jaccard(rich[i][1], rich[j][1])) });
      results.convergence = { meanJaccard: r3(mean(pairs.map((p) => p.jaccard))), min: Math.min(...pairs.map((p) => p.jaccard)), max: Math.max(...pairs.map((p) => p.jaccard)), pairs: pairs.sort((a, b) => b.jaccard - a.jaccard).slice(0, 6) };
    }
  } finally {
    await shared.close();
  }
  results.wallMs = Math.round(performance.now() - t0);
  await writeFile(path.join(OUT, HOLDOUT ? "holdout-results.json" : "results.json"), JSON.stringify(results, null, 1));
  console.log("wrote", OUT, results.wallMs, "ms");
}

await main();
