/**
 * M12H controlled benchmark: writers, critics and the pre/post-M12 pipeline on
 * synthetic fixtures only (richBenchmarkEvidence + M12_POSTINGS). Nothing is
 * written to a database; nothing is sent anywhere except the Codex CLI.
 *
 *   npx tsx scripts/intel-benchmark-m12.mts --out docs/benchmarks/intel-m12-<date> [--budget 90]
 *        [--postings m12-embedded,m12-backend,...] [--skip letters,high,repeat,apply,judge]
 *        [--holdout] [--critics luna,sol]   (--holdout uses M12_HOLDOUT instead of M12_POSTINGS)
 *
 * Steps (each result is cached under <out>/raw, so a rerun resumes):
 *   gen      Luna and Sol (medium) through the identical post-M12 generation pipeline
 *   review   every document (pre-M12 Sol, post-M12 Luna, post-M12 Sol) reviewed by both critics
 *   judge    blinded comparison: per posting the three documents are labelled A/B/C by a
 *            seeded shuffle; both models rank them (key in blind/key.json, written last)
 *   repeat   critic repeatability: two documents reviewed a second time by each critic
 *   apply    apply the Sol critic's recommendations, re-review, version comparison
 *   letters  Luna and Sol cover letters for two postings, cross-reviewed
 *   high     Sol High review of two documents (selective)
 *
 * The pre-M12 documents come from scripts/.tmp/pre-gen.mts run in a worktree at
 * 4d2482c (raw/pre-m12/<posting>.json). Stops cleanly when the call budget is
 * spent or a provider fails three times in a row.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { z } from "zod";
import { richBenchmarkEvidence, M12_HOLDOUT, M12_POSTINGS, type BenchmarkPosting } from "../lib/studio/benchmark-fixtures";
import { baseResume } from "../lib/studio/master";
import { applyDecisions, toParagraphs } from "../lib/studio/proposals";
import { codexProvider, studioAiConfigFromEnv, type Usage } from "../lib/studio/providers";
import { guardResume } from "../lib/studio/facts";
import { contentHash, resumeText, type ResumeContent } from "../lib/studio/content";
import { createChromiumRenderer, type PdfRenderer } from "../lib/studio/pdf";
import { letterScaffold } from "../lib/studio/service";
import { interpretJob, requirementsBlock } from "../lib/intelligence/job";
import { evidencePack } from "../lib/intelligence/evidence";
import { atsCompatibility } from "../lib/intelligence/ats-engine";
import type { ModelChoice } from "../lib/intelligence/config";
import { defaultMakeProvider, renderAndMeasure, runGeneration, runLetterGeneration, runLetterReview, runResumeReview, type ResumeIntelResult } from "../lib/intelligence/pipeline";
import { layoutMetrics, unusedAccomplishments } from "../lib/intelligence/review";
import { applyRecommendations } from "../lib/intelligence/operations";
import { compareResumeReviews } from "../lib/intelligence/compare";
import { OVERALL_WEIGHTS } from "../lib/intelligence/config";

const args = process.argv.slice(2);
const opt = (n: string) => { const i = args.indexOf(`--${n}`); return i >= 0 ? args[i + 1] : undefined; };
const out = opt("out") ?? `docs/benchmarks/intel-m12-${new Date().toISOString().slice(0, 10)}`;
const BUDGET = Number(opt("budget") ?? 90);
const skip = new Set((opt("skip") ?? "").split(",").filter(Boolean));
const POOL = args.includes("--holdout") ? M12_HOLDOUT : M12_POSTINGS;
const postingIds = (opt("postings") ?? POOL.map((p) => p.id).join(",")).split(",");
const postings = POOL.filter((p) => postingIds.includes(p.id));
const CRITICS = (opt("critics") ?? "luna,sol").split(",") as ("luna" | "sol")[];
for (const d of ["raw/gen", "raw/review", "raw/judge", "raw/letters", "blind", "pdf"]) mkdirSync(path.join(out, d), { recursive: true });

const evidence = richBenchmarkEvidence();
const makeProvider = defaultMakeProvider();
const choice = (model: "luna" | "sol", effort: "medium" | "high" = "medium"): ModelChoice => {
  const id = model === "luna" ? "gpt-6-luna" : "gpt-6.2-sol";
  return { provider: "codex", model: id, effort, label: `${id} (${effort})` };
};
const WRITERS = ["luna", "sol"] as const;

// ---- budget and failure handling -------------------------------------------------------------
let calls = 0, consecutiveFailures = 0, stopped: string | null = null;
const log: { step: string; key: string; ok: boolean; ms: number; usage?: Partial<Usage>[]; error?: string }[] = [];
function canCall(n = 1) {
  if (stopped) return false;
  if (calls + n > BUDGET) { stopped = `call budget of ${BUDGET} reached`; return false; }
  return true;
}
const record = (bucket: Usage[]) => async (u: Usage) => { bucket.push(u); calls++; };
function note(step: string, key: string, ok: boolean, ms: number, usage: Usage[], error?: string) {
  log.push({ step, key, ok, ms, usage: usage.map((u) => ({ model: u.model, inputTokens: u.inputTokens, cachedInputTokens: u.cachedInputTokens, outputTokens: u.outputTokens, reasoningTokens: u.reasoningTokens, latencyMs: u.latencyMs })), error: error?.slice(0, 300) });
  consecutiveFailures = ok ? 0 : consecutiveFailures + 1;
  if (consecutiveFailures >= 3) stopped = "three consecutive provider failures";
  console.log(`[${calls}/${BUDGET}] ${step} ${key} ${ok ? "ok" : `FAIL ${error?.slice(0, 120)}`} ${Math.round(ms / 1000)}s`);
}
const cached = <T,>(file: string): T | null => (existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) as T : null);
const save = (file: string, v: unknown) => writeFileSync(file, JSON.stringify(v, null, 1));
async function pool<T>(items: T[], n: number, fn: (x: T) => Promise<void>) {
  const q = [...items];
  await Promise.all(Array.from({ length: n }, async () => { for (let x = q.shift(); x !== undefined; x = q.shift()) await fn(x); }));
}

// ---- deterministic metrics ------------------------------------------------------------------
let shared: PdfRenderer | null = null;
const renderer = async () => (shared ??= await createChromiumRenderer());
async function metrics(content: ResumeContent, p: BenchmarkPosting, pdfName?: string) {
  const r = await renderer();
  const m = await renderAndMeasure(content, "jakes", r, p.job.company);
  if (pdfName) {
    const { blocksToHtml, resumeBlocks } = await import("../lib/studio/render");
    const { inlineFonts } = await import("../lib/studio/pdf");
    writeFileSync(path.join(out, "pdf", `${pdfName}.pdf`), await r.render(blocksToHtml(resumeBlocks(content), { title: "Synthetic benchmark résumé", kind: "resume", template: "jakes", fonts: await inlineFonts("jakes") })));
  }
  const ats = atsCompatibility({ content, documentHash: contentHash(content), job: p.job, evidence, file: m.measurement });
  const lay = layoutMetrics(content, "jakes", m.pages, m.layout);
  const guard = guardResume(content, evidence);
  const bullets = content.entries.flatMap((e) => e.bullets);
  return {
    ats: ats.score, mandatory: `${ats.mandatory.filter((q) => q.status === "satisfied").length}/${ats.mandatory.length}`, genuineGaps: ats.genuineGaps.length, missingSupported: ats.missingSupported.length,
    pages: m.pages, fill: Math.round(lay.fillOfLastPage * 1000) / 1000, fillStatus: lay.fillStatus, fillBasis: lay.fillBasis, freeLines: lay.freeLines,
    clipped: lay.clippedItems ?? 0, overlapping: lay.overlappingItems ?? 0, orphanedHeadings: lay.orphanedHeadings ?? 0,
    blocking: guard.filter((g) => g.severity === "blocking").map((g) => g.message), warnings: guard.filter((g) => g.severity === "warning").length,
    entries: content.entries.length, bullets: bullets.length, avgBulletChars: Math.round(bullets.reduce((s, b) => s + b.text.length, 0) / Math.max(1, bullets.length)),
    unusedVerified: unusedAccomplishments(content, evidence).length, skills: content.skills.flatMap((g) => g.items).length,
  };
}

// ---- step: generation -----------------------------------------------------------------------
type Doc = { posting: string; id: "pre" | "luna" | "sol"; writer: string; pipeline: string; content: ResumeContent; gen?: unknown };
const docs: Doc[] = [];
const genFile = (p: string, w: string) => path.join(out, "raw/gen", `${p}-${w}.json`);
async function generate(p: BenchmarkPosting, w: "luna" | "sol") {
  const file = genFile(p.id, w);
  if (cached(file) || !canCall(2)) return;
  const base = baseResume(evidence, interpretJob(p.job).concepts, 1);
  const usage: Usage[] = []; const t0 = Date.now();
  const r = await runGeneration({ base, evidence, job: p.job, mode: "professional", choice: choice(w), makeProvider, template: "jakes", renderer: createChromiumRenderer, record: record(usage) });
  note("gen", `${p.id}/${w}`, r.ok, Date.now() - t0, usage, r.ok ? undefined : r.error);
  if (!r.ok) return;
  const content = applyDecisions(base, r.proposal, Object.fromEntries(r.proposal.changes.map((c) => [c.id, { accept: true }])), evidence);
  save(file, { posting: p.id, writer: choice(w).label, pipeline: "post-m12", promptVersion: r.promptVersion, content, pages: r.pages, correction: r.correction, strategy: r.strategy, usage: r.usage, ms: Date.now() - t0 });
}

// ---- step: review ---------------------------------------------------------------------------
const reviewFile = (d: Doc, critic: string, tag = "") => path.join(out, "raw/review", `${d.posting}-${d.id}-by-${critic}${tag}.json`);
async function review(d: Doc, critic: "luna" | "sol", effort: "medium" | "high" = "medium", tag = "", content = d.content) {
  const file = reviewFile(d, critic, tag);
  const hit = cached<{ result: ResumeIntelResult }>(file);
  if (hit) return hit.result;
  if (!canCall()) return null;
  const p = postings.find((x) => x.id === d.posting)!;
  const usage: Usage[] = []; const t0 = Date.now();
  const r = await runResumeReview({ resume: { id: `${d.posting}-${d.id}${tag}`, version: 1, content }, evidence, job: p.job, mode: effort === "high" ? "deep" : "professional", choice: choice(critic, effort), makeProvider, template: "jakes", renderer: createChromiumRenderer, record: record(usage) });
  note("review", `${d.posting}/${d.id} by ${critic}${effort === "high" ? "-high" : ""}${tag}`, r.ok, Date.now() - t0, usage, r.ok ? undefined : r.error);
  if (!r.ok) return null;
  save(file, { result: r.result });
  return r.result;
}
const summariseReview = (r: ResumeIntelResult | null) => r && ({
  hiring: r.hiring.score, ats: r.ats.score, overall: r.ats.score === null ? null : Math.round(OVERALL_WEIGHTS.ats * r.ats.score + OVERALL_WEIGHTS.hiring * r.hiring.score),
  categories: Object.fromEntries(Object.entries(r.hiring.categories).map(([k, v]) => [k, v.level])), recommendations: r.recommendations.length, dropped: r.dropped.length,
  inputTokens: r.usage.inputTokens, cachedInputTokens: r.usage.cachedInputTokens, outputTokens: r.usage.outputTokens, ms: r.usage.durationMs,
});

// ---- step: blinded judge --------------------------------------------------------------------
const DIMS = ["role_relevance", "technical_depth", "ownership_judgment", "impact_specificity", "credibility", "writing_quality", "information_density"] as const;
const judgeSchema = z.object({
  documents: z.array(z.object({
    label: z.enum(["A", "B", "C"]),
    scores: z.object(Object.fromEntries(DIMS.map((d) => [d, z.number().int().min(1).max(5)])) as Record<typeof DIMS[number], z.ZodNumber>),
    unsupported_claims: z.array(z.string().max(200)).max(8),
    strongest: z.string().max(240), weakest: z.string().max(240),
  })).min(2).max(3),
  ranking: z.array(z.enum(["A", "B", "C"])).min(2).max(3),
  margin: z.enum(["clear", "slight", "tie"]),
  rationale: z.string().max(600),
});
const JUDGE_SYSTEM = `You are a senior engineering hiring manager comparing anonymised résumé drafts written for the same candidate and the same job posting.
Judge only what is on the page against the job and the candidate's verified records. Do not guess which tool or model wrote a draft; labels are random.
Score each dimension 1-5 (3 = acceptable, 5 = would clearly advance). A claim the records do not support is a serious defect: list it and lower credibility.
Reward specific technical decisions, ownership and measured outcomes; penalise filler, padding, repetition and unused space that relevant verified evidence could have filled.
Rank all drafts best first. Use "tie" only when you would genuinely be indifferent.`;
function seededShuffle<T>(xs: T[], seed: string): T[] {
  let h = 2166136261; for (const ch of seed) h = Math.imul(h ^ ch.charCodeAt(0), 16777619);
  const a = [...xs]; for (let i = a.length - 1; i > 0; i--) { h = Math.imul(h ^ (h >>> 15), 2246822507) >>> 0; const j = h % (i + 1); [a[i], a[j]] = [a[j], a[i]]; }
  return a;
}
const plain = (c: ResumeContent) => resumeText({ ...c, header: { ...c.header, email: "", phone: "", links: [] } });
async function judge(p: BenchmarkPosting, set: Doc[], critic: "luna" | "sol") {
  const file = path.join(out, "raw/judge", `${p.id}-by-${critic}.json`);
  if (cached(file) || !canCall()) return;
  const labels = ["A", "B", "C"] as const;
  const order = seededShuffle(set, `m12h-${p.id}`);
  const interp = interpretJob(p.job);
  const pack = evidencePack(evidence, interp, [p.job.title, p.job.description].join("\n"), { pageLimit: 1 });
  const prompt = `<verified_records>\n${pack.text}\n</verified_records>\n\n<job title="${p.job.title}" company="${p.job.company}">\n${p.job.description}\n</job>\n\n<requirements>\n${requirementsBlock(interp)}\n</requirements>\n\n${order.map((d, i) => `<draft label="${labels[i]}">\n${plain(d.content)}\n</draft>`).join("\n\n")}`;
  const provider = codexProvider({ ...studioAiConfigFromEnv(), codexModel: choice(critic).model, codexEffort: "medium" });
  const t0 = Date.now();
  const r = await provider.generate({ system: JUDGE_SYSTEM, prompt, schema: judgeSchema });
  calls++;
  note("judge", `${p.id} by ${critic}`, r.ok, Date.now() - t0, [r.usage], r.ok ? undefined : r.error);
  if (!r.ok) return;
  save(file, { posting: p.id, judge: choice(critic).label, value: r.value, usage: r.usage });
}

// ---- step: letters --------------------------------------------------------------------------
async function letter(p: BenchmarkPosting, w: "luna" | "sol", resume: ResumeContent) {
  const file = path.join(out, "raw/letters", `${p.id}-${w}.json`);
  const hit = cached<{ content: import("../lib/studio/content").LetterContent }>(file);
  if (hit) return hit.content;
  if (!canCall()) return null;
  const usage: Usage[] = []; const t0 = Date.now();
  const options = { tone: "formal" as const, length: "standard" as const, instructions: "" };
  const r = await runLetterGeneration({ evidence, job: p.job, resume, options, mode: "professional", choice: choice(w), makeProvider, record: record(usage) });
  note("letter", `${p.id}/${w}`, r.ok, Date.now() - t0, usage, r.ok ? undefined : r.error);
  if (!r.ok) return null;
  const { paragraphs } = toParagraphs(r.value.paragraphs, r.aliases);
  const content = letterScaffold(evidence, p.job, options, paragraphs, new Date("2026-12-04T12:00:00Z"));
  save(file, { posting: p.id, writer: choice(w).label, content, usage: r.usage });
  return content;
}
async function letterReview(p: BenchmarkPosting, w: string, content: import("../lib/studio/content").LetterContent, resume: ResumeContent, critic: "luna" | "sol") {
  const file = path.join(out, "raw/letters", `${p.id}-${w}-by-${critic}.json`);
  const hit = cached<{ summary: unknown }>(file);
  if (hit) return hit.summary;
  if (!canCall()) return null;
  const usage: Usage[] = []; const t0 = Date.now();
  const r = await runLetterReview({ letter: { id: `${p.id}-${w}-letter`, version: 1, content }, resume: { id: `${p.id}-${w}`, content: resume }, evidence, job: p.job, mode: "professional", choice: choice(critic), makeProvider, template: "jakes", renderer: createChromiumRenderer, record: record(usage) });
  note("letter-review", `${p.id}/${w} by ${critic}`, r.ok, Date.now() - t0, usage, r.ok ? undefined : r.error);
  if (!r.ok) return null;
  const summary = { score: r.result.review.score, categories: Object.fromEntries(Object.entries(r.result.review.categories).map(([k, v]) => [k, v.level])), words: r.result.words, pages: r.result.pages, checksPassed: r.result.checks.filter((c) => c.status === "pass").length, checks: r.result.checks.length, factual: r.result.factual, recommendations: r.result.recommendations.length, usage: { input: r.result.usage.inputTokens, cached: r.result.usage.cachedInputTokens, output: r.result.usage.outputTokens, ms: r.result.usage.durationMs } };
  save(file, { summary });
  return summary;
}

// ---- run ------------------------------------------------------------------------------------
const results: Record<string, unknown> = { startedAt: new Date().toISOString(), budget: BUDGET, fixtures: `richBenchmarkEvidence (bench-m12-master-v1) + ${args.includes("--holdout") ? "M12_HOLDOUT" : "M12_POSTINGS"}`, template: "jakes", pageTarget: 1 };
await pool(postings.flatMap((p) => WRITERS.map((w) => [p, w] as const)), 2, ([p, w]) => generate(p, w));
for (const p of postings) {
  const pre = cached<{ ok: boolean; content: ResumeContent; writer: string }>(path.join(out, "raw/pre-m12", `${p.id}.json`));
  if (pre?.ok) docs.push({ posting: p.id, id: "pre", writer: pre.writer, pipeline: "pre-m12@4d2482c", content: pre.content });
  for (const w of WRITERS) { const g = cached<{ content: ResumeContent; writer: string }>(genFile(p.id, w)); if (g) docs.push({ posting: p.id, id: w, writer: g.writer, pipeline: "post-m12", content: g.content }); }
}
const base = Object.fromEntries(await Promise.all(postings.map(async (p) => [p.id, await metrics(baseResume(evidence, interpretJob(p.job).concepts, 1), p, `${p.id}-base`)] as const)));
const docMetrics: Record<string, unknown> = {};
for (const d of docs) docMetrics[`${d.posting}/${d.id}`] = { writer: d.writer, pipeline: d.pipeline, ...(await metrics(d.content, postings.find((p) => p.id === d.posting)!, `${d.posting}-${d.id}`)) };
results.base = base; results.documents = docMetrics;

const reviews: Record<string, unknown> = {};
await pool(docs.flatMap((d) => CRITICS.map((c) => [d, c] as const)), 2, async ([d, c]) => { reviews[`${d.posting}/${d.id} by ${c}`] = summariseReview(await review(d, c)); });
results.reviews = reviews;

if (!skip.has("judge")) await pool(postings.flatMap((p) => CRITICS.map((c) => [p, c] as const)), 2, async ([p, c]) => { const set = docs.filter((d) => d.posting === p.id); if (set.length >= 2) await judge(p, set, c); });

if (!skip.has("repeat")) {
  const rep: Record<string, unknown> = {};
  const targets = docs.filter((d) => d.id === "sol" && ["m12-embedded", "m12-backend"].includes(d.posting));
  await pool(targets.flatMap((d) => (["luna", "sol"] as const).map((c) => [d, c] as const)), 2, async ([d, c]) => { rep[`${d.posting}/${d.id} by ${c}`] = { first: summariseReview(await review(d, c)), second: summariseReview(await review(d, c, "medium", "-repeat")) }; });
  results.repeatability = rep;
}

if (!skip.has("apply")) {
  const ap: Record<string, unknown> = {};
  for (const d of docs.filter((x) => x.posting === "m12-embedded" && x.id !== "pre")) {
    const first = await review(d, "sol"); if (!first) continue;
    const chosen: string[] = [];
    for (const r of first.recommendations) if (r.operations.length && !r.conflictsWith.some((x) => chosen.includes(x))) chosen.push(r.id);
    const applied = applyRecommendations(d.content, first.recommendations, chosen);
    if (!applied.ok) { ap[`${d.posting}/${d.id}`] = { error: applied.errors }; continue; }
    const after = await review(d, "sol", "medium", "-applied", applied.content);
    const p = postings.find((x) => x.id === d.posting)!;
    ap[`${d.posting}/${d.id}`] = {
      applied: first.recommendations.filter((r) => chosen.includes(r.id)).map((r) => r.title), before: summariseReview(first), after: summariseReview(after),
      metricsAfter: await metrics(applied.content, p, `${d.posting}-${d.id}-applied`),
      comparison: after ? compareResumeReviews({ baseline: { versionId: "v1", version: "1", checkId: "c1", result: first as never }, current: { versionId: "v2", version: "2", state: "current", result: after as never }, weights: OVERALL_WEIGHTS, applied: [] }).scores.map((s) => ({ label: s.label, ...s.d })) : null,
    };
  }
  results.applyLoop = ap;
}

if (!skip.has("letters")) {
  const lt: Record<string, unknown> = {};
  for (const p of postings.filter((x) => ["m12-embedded", "m12-backend"].includes(x.id))) {
    for (const w of WRITERS) {
      const resume = docs.find((d) => d.posting === p.id && d.id === w)?.content; if (!resume) continue;
      const content = await letter(p, w, resume); if (!content) continue;
      for (const c of ["luna", "sol"] as const) lt[`${p.id}/${w} by ${c}`] = await letterReview(p, w, content, resume, c);
    }
  }
  results.letters = lt;
}

if (!skip.has("high")) {
  const hi: Record<string, unknown> = {};
  for (const d of docs.filter((x) => (x.posting === "m12-embedded" && x.id === "sol") || (x.posting === "m12-backend" && x.id === "luna"))) hi[`${d.posting}/${d.id} by sol-high`] = summariseReview(await review(d, "sol", "high", "-high"));
  results.solHigh = hi;
}

// Blind packet: A/B/C texts per posting; the key is written separately.
const key: Record<string, Record<string, string>> = {};
for (const p of postings) {
  const set = seededShuffle(docs.filter((d) => d.posting === p.id), `m12h-${p.id}`);
  key[p.id] = {};
  set.forEach((d, i) => { const l = "ABC"[i]; key[p.id][l] = `${d.id} (${d.writer}, ${d.pipeline})`; writeFileSync(path.join(out, "blind", `${p.id}-${l}.txt`), plain(d.content)); });
}
save(path.join(out, "blind", "key.json"), key);
results.calls = calls; results.stopped = stopped; results.finishedAt = new Date().toISOString(); results.log = log;
save(path.join(out, "results.json"), results);
await (shared as PdfRenderer | null)?.close();
console.log(`done: ${calls} calls${stopped ? `, stopped: ${stopped}` : ""}`);
