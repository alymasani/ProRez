/**
 * Resume Intelligence 2.0 benchmark (M11). Synthetic fixtures only
 * (lib/studio/benchmark-fixtures.ts); nothing is written to any database and
 * nothing is sent anywhere except the configured model provider.
 *
 *   npx tsx scripts/intel-benchmark.mts [--postings embedded,backend] [--review] [--stability]
 *        [--letter] [--deep] [--reference dir] [--out docs/benchmarks/intel-<date>]
 *
 * For each posting it builds the same base résumé, then:
 *   legacy  one call: the pre-2.0 tailoring prompt (RESUME_SYSTEM + tailorPrompt) on GPT-6 Luna via Codex
 *   intel   the 2.0 generation pipeline (Professional = GPT-6.2 Sol medium via Codex; ≤1 condense call)
 * Both outputs (all changes accepted) get deterministic metrics: ATS Compatibility,
 * measured pages, fact-guard blocking issues, length. With --review each output also
 * gets one Hiring Manager Review (same reviewer for both; the generator family is the
 * same, so treat it as indicative, not independent). --stability repeats one review.
 * --letter generates and reviews one cover letter. --deep runs one Sol-High review.
 * --reference dir scores external résumés (ResumeContent JSON) with the ATS engine
 * (and the review with --review) against the first posting.
 *
 * Writes results.json, summary.md and a blind/ folder (A/B per posting, key in
 * blind/key.json) for human side-by-side comparison.
 */
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { benchmarkEvidence, BENCHMARK_POSTINGS, type BenchmarkPosting } from "../lib/studio/benchmark-fixtures";
import { baseResume } from "../lib/studio/master";
import { applyDecisions, RESUME_SYSTEM, tailorOutputSchema, tailorPrompt, toParagraphs, toProposal, type Decision, type Proposal } from "../lib/studio/proposals";
import { codexProvider, studioAiConfigFromEnv, type Usage } from "../lib/studio/providers";
import { loadSkill, withSkill } from "../lib/studio/writing-skills";
import { guardResume } from "../lib/studio/facts";
import { resumeText, type ResumeContent } from "../lib/studio/content";
import { contentHash } from "../lib/studio/content";
import { createChromiumRenderer, type PdfRenderer } from "../lib/studio/pdf";
import { letterScaffold } from "../lib/studio/service";
import { interpretJob } from "../lib/intelligence/job";
import { atsCompatibility } from "../lib/intelligence/ats-engine";
import { intelConfigFromEnv, modelFor } from "../lib/intelligence/config";
import { defaultMakeProvider, renderAndMeasure, runGeneration, runLetterGeneration, runLetterReview, runResumeReview } from "../lib/intelligence/pipeline";

const args = process.argv.slice(2);
const flag = (n: string) => args.includes(`--${n}`);
const opt = (n: string) => { const i = args.indexOf(`--${n}`); return i >= 0 ? args[i + 1] : undefined; };
const categories = (opt("postings") ?? "embedded,backend").split(",");
const out = opt("out") ?? `docs/benchmarks/intel-${new Date().toISOString().slice(0, 10)}`;
mkdirSync(path.join(out, "blind"), { recursive: true });

const evidence = benchmarkEvidence();
const config = intelConfigFromEnv();
const makeProvider = defaultMakeProvider();
let renderer: PdfRenderer | null = null;
const getRenderer = async () => (renderer ??= await createChromiumRenderer());
const postings: BenchmarkPosting[] = categories.map((c) => BENCHMARK_POSTINGS.find((p) => p.category === c)).filter((p): p is BenchmarkPosting => !!p);

function acceptAll(base: ResumeContent, proposal: Proposal): ResumeContent {
  const decisions: Record<string, Decision> = Object.fromEntries(proposal.changes.map((c) => [c.id, { accept: true, items: c.items?.map((i) => ({ accept: true, text: i.text })) }]));
  return applyDecisions(base, proposal, decisions, evidence);
}

async function metrics(content: ResumeContent, posting: BenchmarkPosting) {
  const measured = await renderAndMeasure(content, "jakes", await getRenderer(), posting.job.company);
  const ats = atsCompatibility({ content, documentHash: contentHash(content), job: posting.job, evidence, file: measured.measurement });
  const guard = guardResume(content, evidence);
  const bullets = content.entries.flatMap((e) => e.bullets);
  return {
    atsScore: ats.score, atsCategories: Object.fromEntries(Object.entries(ats.categories).map(([k, c]) => [k, c.score])),
    mandatorySatisfied: `${ats.mandatory.filter((q) => q.status === "satisfied").length}/${ats.mandatory.length}`,
    missingSupported: ats.missingSupported.length, genuineGaps: ats.genuineGaps.length, unsupportedKeywords: ats.keywords.unsupported,
    pages: measured.pages, pageTarget: content.pageLimit, blockingGuardIssues: guard.filter((g) => g.severity === "blocking").map((g) => g.message),
    duplicateEntries: content.entries.length - new Set(content.entries.map((e) => `${e.section}:${e.experienceId}`)).size,
    entries: content.entries.length, bullets: bullets.length, avgBulletChars: Math.round(bullets.reduce((s, b) => s + b.text.length, 0) / Math.max(1, bullets.length)),
  };
}

async function review(id: string, content: ResumeContent, posting: BenchmarkPosting, mode: "professional" | "deep" = "professional") {
  try { return await reviewInner(id, content, posting, mode); } catch (e) { return { ok: false, error: `crashed: ${e instanceof Error ? e.message : String(e)}` }; }
}
async function reviewInner(id: string, content: ResumeContent, posting: BenchmarkPosting, mode: "professional" | "deep") {
  const choice = modelFor(mode, config, "hiringReview");
  const r = await runResumeReview({ resume: { id, version: 1, content }, evidence, job: posting.job, mode, choice, makeProvider, template: "jakes", renderer: createChromiumRenderer });
  if (!r.ok) return { ok: false, error: r.error };
  return { ok: true, model: r.result.model.label, hiring: r.result.hiring.score, dropped: r.result.dropped, ats: r.result.ats.score, categories: Object.fromEntries(Object.entries(r.result.hiring.categories).map(([k, c]) => [k, c.level])), recommendations: r.result.recommendations.map((x) => `${x.priority}: ${x.title}`), assessment: r.result.hiring.assessment, usage: r.result.usage };
}

const summarizeUsage = (u: Usage[], ms: number) => ({ calls: u.length, inputTokens: u.reduce((s, x) => s + x.inputTokens, 0), outputTokens: u.reduce((s, x) => s + x.outputTokens, 0), costUsd: u.reduce((s, x) => s + x.costUsd, 0), durationMs: ms });

const results: Record<string, unknown>[] = [];
const blindKey: Record<string, { A: string; B: string }> = {};
const legacyProvider = codexProvider({ ...studioAiConfigFromEnv() });
const legacySystem = withSkill(RESUME_SYSTEM, "resume-writer", await loadSkill("resume-writer"));

for (const posting of postings) {
  const interp = interpretJob(posting.job);
  const base = baseResume(evidence, interp.concepts, 1);
  const row: Record<string, unknown> = { posting: posting.id, title: posting.job.title, roleFamily: interp.roleFamily, seniority: interp.seniority, base: await metrics(base, posting) };
  console.log(`\n== ${posting.id} ${posting.job.title}`);

  // Legacy: one call, the pre-2.0 prompt.
  const t0 = Date.now();
  const lp = tailorPrompt({ evidence, job: posting.job, current: base, scope: "all" });
  const lr = await legacyProvider.generate({ system: legacySystem, prompt: lp.prompt, schema: tailorOutputSchema });
  let legacyContent: ResumeContent | null = null;
  if (lr.ok) {
    legacyContent = acceptAll(base, toProposal(lr.value, base, evidence, lp.aliases, "all"));
    row.legacy = { model: legacyProvider.model, usage: summarizeUsage([lr.usage], Date.now() - t0), metrics: await metrics(legacyContent, posting) };
  } else row.legacy = { error: lr.error };
  console.log("legacy", lr.ok ? "ok" : lr.error);

  // Intelligence 2.0: Professional generation.
  const choice = modelFor("professional", config, "generate");
  const g = await runGeneration({ base, evidence, job: posting.job, mode: "professional", choice, makeProvider, template: "jakes", renderer: createChromiumRenderer });
  let intelContent: ResumeContent | null = null;
  if (g.ok) {
    intelContent = acceptAll(base, g.proposal);
    row.intel = { model: g.model.label, usage: g.usage, pages: g.pages, strategy: g.strategy, dropped: g.proposal.dropped, metrics: await metrics(intelContent, posting) };
  } else row.intel = { error: g.error };
  console.log("intel", g.ok ? "ok" : g.error);

  if (flag("review")) {
    if (legacyContent) (row.legacy as Record<string, unknown>).review = await review(`legacy-${posting.id}`, legacyContent, posting);
    if (intelContent) (row.intel as Record<string, unknown>).review = await review(`intel-${posting.id}`, intelContent, posting);
    console.log("reviews done");
  }

  // Blind export for human comparison (random A/B assignment).
  if (legacyContent && intelContent) {
    const flip = Math.random() < 0.5;
    const [a, b] = flip ? [intelContent, legacyContent] : [legacyContent, intelContent];
    blindKey[posting.id] = { A: flip ? "intel" : "legacy", B: flip ? "legacy" : "intel" };
    const jd = `# ${posting.job.title} — ${posting.job.company}\n\n${posting.job.description}\n`;
    writeFileSync(path.join(out, "blind", `${posting.id}-job.md`), jd);
    writeFileSync(path.join(out, "blind", `${posting.id}-A.txt`), resumeText(a));
    writeFileSync(path.join(out, "blind", `${posting.id}-B.txt`), resumeText(b));
  }
  results.push(row);
  writeFileSync(path.join(out, "results.partial.json"), JSON.stringify(results, null, 2));
}

const extras: Record<string, unknown> = {};
const first = postings[0];
if (first) {
  const interp = interpretJob(first.job);
  const base = baseResume(evidence, interp.concepts, 1);
  if (flag("stability")) {
    // Same document reviewed twice (no cache in this script): how much do levels move?
    const a = await review("stab-1", base, first), b = await review("stab-2", base, first);
    extras.stability = { first: a, second: b };
    console.log("stability done");
  }
  if (flag("deep")) { extras.deepReview = await review("deep-1", base, first, "deep"); console.log("deep done"); }
  if (flag("letter")) {
    const choice = modelFor("professional", config, "letterGenerate");
    const lg = await runLetterGeneration({ evidence, job: first.job, resume: base, options: { tone: "formal", length: "standard", instructions: "" }, mode: "professional", choice, makeProvider });
    if (lg.ok) {
      const { paragraphs, dropped } = toParagraphs(lg.value.paragraphs, lg.aliases);
      const letter = letterScaffold(evidence, first.job, { tone: "formal", length: "standard", instructions: "" }, paragraphs);
      const rc = modelFor("professional", config, "letterReview");
      const lr = await runLetterReview({ letter: { id: "letter-1", version: 1, content: letter }, resume: { id: "base", content: base }, evidence, job: first.job, mode: "professional", choice: rc, makeProvider, template: "jakes", renderer: createChromiumRenderer });
      extras.letter = { generation: { usage: lg.usage, dropped, motivationQuestions: lg.value.motivationQuestions, text: paragraphs.map((p) => p.text) }, review: lr.ok ? { score: lr.result.review.score, checks: lr.result.checks, recommendations: lr.result.recommendations.map((r) => r.title), usage: lr.result.usage } : { error: lr.error } };
    } else extras.letter = { error: lg.error };
    console.log("letter done");
  }
  const ref = opt("reference");
  if (ref) {
    extras.references = [];
    for (const f of readdirSync(ref).filter((n) => n.endsWith(".json"))) {
      const content = JSON.parse(readFileSync(path.join(ref, f), "utf8")) as ResumeContent;
      (extras.references as unknown[]).push({ file: f, metrics: await metrics(content, first), review: flag("review") ? await review(`ref-${f}`, content, first) : undefined });
    }
  }
}

writeFileSync(path.join(out, "results.json"), JSON.stringify({ createdAt: new Date().toISOString(), synthetic: true, postings: results, ...extras }, null, 2));
writeFileSync(path.join(out, "blind", "key.json"), JSON.stringify(blindKey, null, 2));

// summary.md
const md: string[] = [`# Resume Intelligence 2.0 benchmark (${new Date().toISOString().slice(0, 10)})`, "", "Synthetic fixtures only. ATS and pages are deterministic (local parser + Chromium render). Hiring scores come from the same reviewer model for both systems: indicative, not an independent judgment.", "", "| Posting | System | Model | Calls | ATS | Mandatory met | Pages | Blocking claims | Bullets | Hiring |", "|---|---|---|---|---|---|---|---|---|---|"];
for (const r of results) {
  for (const sys of ["legacy", "intel"] as const) {
    const s = r[sys] as { error?: string; model?: string; usage?: { calls: number }; metrics?: Awaited<ReturnType<typeof metrics>>; review?: { hiring?: number } } | undefined;
    if (!s || s.error) { md.push(`| ${r.posting} | ${sys} | — | — | failed: ${s?.error?.slice(0, 80) ?? "not run"} | | | | | |`); continue; }
    const m = s.metrics!;
    md.push(`| ${r.posting} | ${sys} | ${s.model} | ${s.usage?.calls ?? 1} | ${m.atsScore ?? "—"} | ${m.mandatorySatisfied} | ${m.pages}/${m.pageTarget} | ${m.blockingGuardIssues.length} | ${m.bullets} | ${s.review?.hiring ?? "—"} |`);
  }
}
writeFileSync(path.join(out, "summary.md"), md.join("\n") + "\n");
await (renderer as PdfRenderer | null)?.close?.();
console.log(`\nwrote ${out}`);
