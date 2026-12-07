/**
 * Affirm comparison: A (stored M14B résumé) vs B (M15 + enriched legacy evidence) vs B′ (M15, master-sentence bank, no writer)
 * vs C (M15 + enriched structured evidence). Same job, candidate, template (classic) and one-page limit.
 *
 *   plan       0 model calls. Captures the exact prompts, prints budget and plan hash -> docs/m17/COMPARISON_PLAN_FINAL.md
 *   rehearse   0 model calls. Renders A (stored) and the deterministic master-bank résumés B′ and C′ -> private/affirm/rehearsal
 *   run        LIVE (ats:<arm>, <arm>:writer per arm in PROREZ_AFFIRM_ARMS, default "B,C"). Refuses unless PROREZ_AFFIRM_APPROVED
 *              equals the plan hash. Every raw response is journaled before parsing; every arm is persisted as soon as it exists;
 *              the writer's repair call is disabled. `run --resume <dir>` reuses journaled responses (identical requests only).
 *   replay <dir>  0 model calls. Rebuilds every arm whose responses are journaled in <dir>; anything else is refused, never sent.
 *
 * Databases: LOCAL prorez_affirm only (built by affirm-snapshot-copy.cjs + affirm-enrich-snapshot.ts). Production is never connected here.
 */
import "dotenv/config";
import { createHash } from "node:crypto";
import { execSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "../lib/generated/prisma/client";
import { codexInputTokens, evidenceSourceText, FIXED, guardedStep, journaledStep, ResponseJournal, RunLedger, recordingProvider, sha256, writeArmArtifacts, writeAtomic, writeBlindPackets, type PlannedStep } from "../lib/benchmark/m16j";
import { runComposition } from "../lib/composition/pipeline";
import { WRITER_PROMPT_VERSION, WRITER_SYSTEM } from "../lib/composition/writer";
import { evidenceUnits, retrieve } from "../lib/composition/evidence";
import { buildMatrix } from "../lib/composition/requirements";
import { ATS_CONTEXT_SYSTEM, postingText, runAtsContext } from "../lib/intelligence/ats-context";
import { atsCompatibility } from "../lib/intelligence/ats-engine";
import { intelConfigFromEnv, modelFor, PROMPT_VERSIONS } from "../lib/intelligence/config";
import { interpretJob } from "../lib/intelligence/job";
import { defaultMakeProvider, renderAndMeasure } from "../lib/intelligence/pipeline";
import { loadProfileRows } from "../lib/profile/load";
import { applyProjection, projectStructured } from "../lib/profile/projection";
import { contentHash, resumeText, type ResumeContent } from "../lib/studio/content";
import { blocking, guardResume } from "../lib/studio/facts";
import { defaultFormat, toFormat } from "../lib/studio/format";
import { loadEvidence, type Evidence } from "../lib/studio/master";
import { createChromiumRenderer, inlineFonts, type PdfRenderer } from "../lib/studio/pdf";
import type { JobContext } from "../lib/studio/proposals";
import { jobHash } from "../lib/studio/service";
import { blocksToHtml, documentTitle, resumeBlocks } from "../lib/studio/render";
import { skillMentions } from "../lib/recommend/engine";
import { inspectLayout } from "../lib/studio/layout-tools";

const MODE = process.argv[2] ?? "";
const die = (m: string): never => { console.error(`REFUSED: ${m}`); process.exit(3); };
if (!["plan", "rehearse", "run", "replay"].includes(MODE)) die("usage: affirm-compare.ts plan|rehearse|run [--resume <dir>]|replay <dir>");
const URL = process.env.AFFIRM_DATABASE_URL ?? "postgresql://prorez@127.0.0.1:5433/prorez_affirm";
if (!/@(127\.0\.0\.1|localhost):\d+\/prorez_affirm$/.test(URL)) die("AFFIRM_DATABASE_URL must be the local prorez_affirm scratch database.");
const OWNER = "00000000-0000-0000-0000-000000000001";
const NOW = new Date("2026-12-06T00:00:00Z");
const layout = defaultFormat("classic");
const PRIV = "docs/m16/m16j/private/affirm";
/** Arms with live calls in this plan (bound into the plan hash). "C" alone = the minimum path to one M15 résumé on enriched structured evidence. */
const ARMS = [...new Set((process.env.PROREZ_AFFIRM_ARMS ?? "B,C").split(",").map((a) => a.trim()))].filter((a): a is "B" | "C" => a === "B" || a === "C");
if (!ARMS.length) die("PROREZ_AFFIRM_ARMS must name B, C or both.");
const CEILINGS = ARMS.length === 1 ? { providerAttempts: 2, inputTokens: 45_000, outputTokens: 24_000 } : { providerAttempts: 4, inputTokens: 80_000, outputTokens: 45_000 };
const SPEC = { ...FIXED, template: "classic" as const };

// ---------------------------------------------------------------------------------------------------------------------------------------------
// Inputs
// ---------------------------------------------------------------------------------------------------------------------------------------------
function loadJob(): JobContext {
  const j = JSON.parse(readFileSync(`${PRIV}/job.json`, "utf8"));
  const description = j.description ?? j.summary ?? "";
  const hash = jobHash({ title: j.title, company: j.company, description, responsibilities: j.responsibilities, qualifications: j.qualifications });
  return { id: j.id, title: j.title, company: j.company, description, responsibilities: j.responsibilities, qualifications: j.qualifications, postingUrl: j.posting_url ?? null, hash,
    locations: (j.locations ?? []).map((l: { city?: string; province?: string; arrangement?: string }) => [l.city, l.province, l.arrangement].filter(Boolean).join(" ")).join("; ") };
}

interface Inputs { job: JobContext; B: Evidence; C: Evidence; A: ResumeContent; structuredItems: number; checks: string[] }
async function inputs(): Promise<Inputs> {
  process.env.PROREZ_INTEL_EVIDENCE = "legacy";
  const db = new PrismaClient({ adapter: new PrismaPg({ connectionString: URL }) });
  try {
    const job = loadJob();
    const B = await loadEvidence(db, OWNER);
    const proj = projectStructured(await loadProfileRows(db, OWNER));
    const C = proj.items.length ? applyProjection(B, proj) : B;
    const checks: string[] = [];
    if (job.hash !== "8093343acd2205ec64c40ee521aec1d7") checks.push(`job hash ${job.hash} differs from the original run's 8093343a…`);
    if (!proj.items.length) checks.push("no structured items: C equals B");
    if (proj.items.some((i) => !i.legacyAccomplishmentId || i.suppress)) checks.push("projection contains synthetic or suppressed items (design violation)");
    const texts = (e: Evidence) => JSON.stringify(e.experiences.map((x) => [x.id, x.accomplishments.map((a) => [a.id, a.text, a.verification])]));
    if (texts(B) !== texts(C)) checks.push("B and C differ in text or verification (they must differ only by structured detail)");
    if (contentHash(B) === contentHash(C)) checks.push("B and C hashes are equal");
    return { job, B, C, A: JSON.parse(readFileSync(`${PRIV}/arm-A-content.json`, "utf8")), structuredItems: proj.items.length, checks };
  } finally { await db.$disconnect(); }
}

// ---------------------------------------------------------------------------------------------------------------------------------------------
// Plan
// ---------------------------------------------------------------------------------------------------------------------------------------------
const ALL_STEPS: readonly PlannedStep[] = [
  { id: "ats:B", arm: "B", kind: "ats_context", attempts: 1, note: "contextual ATS interpretation of the enriched legacy evidence; also used by B′ (identical evidence hash)" },
  { id: "B:writer", arm: "B", kind: "writer", attempts: 1, note: "M15 batched candidate-bank writer on enriched legacy evidence" },
  { id: "ats:C", arm: "C", kind: "ats_context", attempts: 1, note: "interpretation bound to arm C's evidence hash (different from B's)" },
  { id: "C:writer", arm: "C", kind: "writer", attempts: 1, note: "M15 batched candidate-bank writer on enriched structured evidence" },
];
const PLAN: readonly PlannedStep[] = ALL_STEPS.filter((p) => ARMS.includes(p.arm as "B" | "C"));
function choices() { const cfg = intelConfigFromEnv(); return { ats: modelFor("professional", cfg, "atsContext"), writer: modelFor("professional", cfg, "generate") }; }
/** Pins the exact implementation under test: every M15 source file, the benchmark harness and the rehearsal/run script (writer prompts are covered by WRITER_PROMPT_VERSION). */
function implFingerprint(): { fingerprint: string; files: Record<string, string>; gitHead: string } {
  const files = [...readdirSync("lib/composition").filter((f) => f.endsWith(".ts") && !f.endsWith(".test.ts")).map((f) => `lib/composition/${f}`), "lib/benchmark/m16j.ts", "scripts/affirm-compare.ts"].sort();
  const per = Object.fromEntries(files.map((f) => [f, createHash("sha256").update(readFileSync(f, "utf8").split("\r").join("")).digest("hex").slice(0, 16)]));
  let gitHead = "unknown"; try { gitHead = execSync("git rev-parse --short HEAD", { encoding: "utf8" }).trim(); } catch { /* not a git checkout */ }
  return { fingerprint: createHash("sha256").update(JSON.stringify(per)).digest("hex").slice(0, 16), files: per, gitHead };
}
function planHash(i: Inputs): string {
  return createHash("sha256").update(JSON.stringify({ fixed: SPEC, ceilings: CEILINGS, steps: PLAN.map((p) => p.id), job: i.job.hash, evidence: { B: contentHash(i.B), C: contentHash(i.C) }, versions: { writer: WRITER_PROMPT_VERSION, prompts: PROMPT_VERSIONS }, impl: implFingerprint().fingerprint })).digest("hex").slice(0, 16);
}
type Cap = { chars: number; calls: number; retrieved?: number; requirements?: number };
async function capture(i: Inputs): Promise<Record<string, Cap>> {
  const { ats, writer } = choices(); const out: Record<string, Cap> = {};
  const rec = (id: string) => recordingProvider((r) => { const c = out[id] ?? { chars: 0, calls: 0 }; c.chars += r.system.length + r.prompt.length; c.calls++; out[id] = c; });
  const requirements = interpretJob(i.job).requirements.length;
  for (const [arm, ev] of ([["B", i.B], ["C", i.C]] as const).filter(([a]) => ARMS.includes(a))) {
    await runAtsContext({ provider: rec(`ats:${arm}`), choice: ats, userId: OWNER, evidence: ev, job: i.job }); out[`ats:${arm}`].requirements = requirements;
    await runComposition({ evidence: ev, job: i.job, layout, pageLimit: 1, atsContext: null, bankSource: "ai", provider: rec(`${arm}:writer`), providerMeta: { provider: FIXED.provider, model: FIXED.model, effort: FIXED.effort }, renderer: null, bankStore: null, now: NOW });
    const m = buildMatrix({ interp: interpretJob(i.job), context: null, evidence: ev, now: NOW, postingText: postingText(i.job) });
    out[`${arm}:writer`].retrieved = retrieve({ units: evidenceUnits(ev), matrix: m, context: null, pageLimit: 1 }).retrieved.length;
  }
  void writer; return out;
}
function outputEstimate(id: string, c: Cap): { typical: number; max: number } {
  if (id.startsWith("ats:")) { const n = Math.max(6, c.requirements ?? 10); return { typical: Math.round(n * 300 + 300), max: Math.round(n * 450 + 400) }; }
  const u = c.retrieved ?? 30; return { typical: Math.round(Math.min(60, u * 1.3) * 270), max: 60 * 270 };
}
const fmt = (n: number) => n.toLocaleString("en-US");

async function plan() {
  const i = await inputs(); const cap = await capture(i);
  const rows = PLAN.map((p) => { const c = cap[p.id]; const o = outputEstimate(p.id, c); return { ...p, chars: c.chars, input: codexInputTokens(c.chars), outTyp: o.typical, outMax: o.max, retrieved: c.retrieved }; });
  const sum = (f: (r: (typeof rows)[number]) => number) => rows.reduce((s, r) => s + f(r), 0);
  const tot = { attempts: rows.length, input: sum((r) => r.input), outTyp: sum((r) => r.outTyp), outMax: sum((r) => r.outMax) };
  const hash = planHash(i);
  const repair = rows.filter((r) => r.kind === "writer").map((r) => ({ id: r.id.replace("writer", "repair"), input: r.input + 1_500, out: 2_500 }));
  const L = [
    "# Affirm comparison: FINAL PLAN (nothing has run; no model call without your approval of the hash)", "",
    `**Plan hash:** \`${hash}\``, "",
    `Job: ${i.job.title} at ${i.job.company} (hash \`${i.job.hash.slice(0, 8)}…\`, identical to the original run: ${i.checks.some((c) => c.startsWith("job hash")) ? "NO" : "yes"}). Template classic, one page, Codex \`gpt-6.2-sol\` Medium for every call including the ATS interpretation. No router, fallback, escalation, repair or API billing. Evidence: local scratch copy of the production record plus the owner's enrichment (\`prorez_affirm\`); production untouched.`, "",
    `Implementation fingerprint (pinned, covers every M15 source file, the harness and this script): \`${implFingerprint().fingerprint}\` on git HEAD \`${implFingerprint().gitHead}\` plus uncommitted fixes; writer prompt version \`${WRITER_PROMPT_VERSION}\` unchanged.`, "",
    i.checks.length ? `**CHECKS FAILED:** ${i.checks.join("; ")}` : "Design checks: pass (B and C have identical text and verification; C adds structured detail only; no synthetic or suppressed items).", "",
    "## Arms", "", "| Arm | What | New calls |", "|---|---|---|",
    "| A | Existing M14B résumé `res-cd9eb175…` (reused as stored: content, run timings, token counts, review) | 0 |",
    "| B | M15 `runComposition`, enriched legacy evidence, AI bank | `ats:B`, `B:writer` |",
    "| B′ | M15, master-sentence bank (no writer), enriched legacy evidence, uses B's interpretation | 0 |",
    "| C | M15 `runComposition`, enriched structured evidence, AI bank | `ats:C`, `C:writer` |", "",
    `## Calls (${rows.length}; arms ${ARMS.join(", ")}; writer repair disabled in code, not only by the ledger)`, "", "| # | Step | Prompt chars | Input tokens | Output typical | Output max | Notes |", "|---|---|---|---|---|---|---|",
    ...rows.map((r, n) => `| ${n + 1} | \`${r.id}\` | ${fmt(r.chars)} | ${fmt(r.input)} | ${fmt(r.outTyp)} | ${fmt(r.outMax)} | ${r.note}${r.retrieved ? ` (${r.retrieved} retrieved units)` : ""} |`), "",
    `Input tokens = ${fmt(codexInputTokens(0))} fixed Codex overhead + chars / 2.95 (measured in the M16 pilot). Output is a schema-based HYPOTHESIS (only extraction calls were measured).`, "",
    "## Token budget", "", "| Quantity | Typical | Maximum | Run ceiling |", "|---|---|---|---|",
    `| Provider attempts | ${tot.attempts} | ${tot.attempts} | ${CEILINGS.providerAttempts} |`,
    `| Input tokens | ${fmt(tot.input)} | ${fmt(tot.input)} | ${fmt(CEILINGS.inputTokens)} |`,
    `| Output incl. reasoning | ${fmt(tot.outTyp)} | ${fmt(tot.outMax)} | ${fmt(CEILINGS.outputTokens)} |`, "",
    `The ledger checks, before every call, that this call and every unsent planned step still fit (attempts, input, typical output), refuses any step outside the plan, and never retries. Deferred, each needing your separate approval after you see the rendered résumés: ${repair.map((r) => `\`${r.id}\` (~${fmt(r.input)} in / ${fmt(r.out)} out, only if M15 validation fails)`).join("; ")}; AI critique calls for B and C (about 19.9k in / 5.2k out each, as measured on A's review).`, "",
    `Expected wall time: about ${rows.length * 2} to ${rows.length * 3} minutes for ${rows.length} calls (run 1 measured ~96 s per interpretation, ~180 s per writer), plus about 1 minute of local rendering. Cost: zero dollars (ChatGPT plan). Every raw response is journaled under <run>/responses before parsing; arms are persisted under <run>/arms as soon as they exist.`, "",
    "## Run", "", "```", "export PROREZ_CODEX_BIN=<native codex.exe> PROREZ_STUDIO_CODEX_MODEL=gpt-6.2-sol PROREZ_STUDIO_CODEX_EFFORT=medium PROREZ_STUDIO_FALLBACK=none", `export PROREZ_AFFIRM_ARMS=${ARMS.join(",")} PROREZ_AFFIRM_APPROVED=${hash}`, "node node_modules/tsx/dist/cli.mjs scripts/affirm-compare.ts run", "```", "",
  ];
  mkdirSync("docs/m17", { recursive: true });
  // Never overwrite the plan run 1 was approved under (COMPARISON_PLAN_FINAL.md / affirm-plan.json).
  const base = `docs/m17/AFFIRM_PLAN_${ARMS.join("")}`;
  writeFileSync(`${base}.md`, L.join("\n")); writeFileSync(`${base}.json`, JSON.stringify({ hash, arms: ARMS, rows, tot, CEILINGS, checks: i.checks }, null, 1));
  console.log(L.join("\n"));
}

// ---------------------------------------------------------------------------------------------------------------------------------------------
// Rendering and measurement
// ---------------------------------------------------------------------------------------------------------------------------------------------
async function renderPdf(content: ResumeContent, renderer: PdfRenderer): Promise<Uint8Array> {
  const blocks = resumeBlocks(content, { technologies: toFormat(layout).technologies });
  return renderer.render(blocksToHtml(blocks, { title: documentTitle(content.header.name, "resume", "Affirm"), kind: "resume", format: toFormat(layout), fonts: await inlineFonts(toFormat(layout).template) }));
}
const MARKERS: [string, RegExp][] = [
  ["ATCO workflow metrics (2–3 GB / 15 s)", /600 MB/], ["ATCO Power Apps in 3 weeks", /3 weeks|three weeks/i], ["ATCO recursive file-transfer", /file-transfer/i], ["ATCO lifecycle reconstruction", /lifecycle|version histor/i],
  ["SOAR Kalman filter", /Kalman/i], ["SOAR apogee predictor", /apogee/i], ["SOAR static-fire pipeline", /static-fire|million/i], ["SOAR on-demand chunked retrieval", /chunk/i], ["SOAR simulation pipeline", /simulation pipeline/i],
  ["SOAR Flask load-cell backend", /Flask/i], ["SOAR visualization (Three.js)", /Three\.js/i], ["Fridge backend tests", /unit and integration tests|test plan/i], ["Fridge scanning/recipes", /OpenCV|GPT-4/i], ["WeSave backend", /WeSave|Salt Edge|Prophet/i],
];
interface Metrics { pages: number | null; fill: number | null; sections: { heading: string; share: number }[]; bullets: number; expBullets: number; expAvgChars: number; techPerExpBullet: number; blockingVsEnriched: number; markers: string[]; text: number }
async function measure(content: ResumeContent, ev: Evidence, renderer: PdfRenderer, job: JobContext): Promise<Metrics> {
  const rr = await renderAndMeasure(content, layout, renderer, job.company).catch(() => null);
  const exp = content.entries.filter((e) => e.section === "experience").flatMap((e) => e.bullets.map((b) => b.text));
  const text = resumeText(content);
  const tech = exp.map((t) => new Set(skillMentions(t).map((m: { skillId: string }) => m.skillId)).size);
  return {
    pages: rr?.pages ?? null, fill: rr?.layout?.lastPageUtilization ?? null, sections: rr ? inspectLayout(content, layout, { dom: rr.dom, pdf: rr.layout, pages: rr.pages }).sections.map((s) => ({ heading: s.heading, share: s.share })) : [],
    bullets: content.entries.reduce((s, e) => s + e.bullets.length, 0), expBullets: exp.length, expAvgChars: exp.length ? Math.round(exp.reduce((s, t) => s + t.length, 0) / exp.length) : 0,
    techPerExpBullet: exp.length ? Math.round((tech.reduce((a, b) => a + b, 0) / exp.length) * 100) / 100 : 0, blockingVsEnriched: blocking(guardResume(content, ev)).length,
    markers: MARKERS.filter(([, re]) => re.test(text)).map(([n]) => n), text: text.length,
  };
}

async function rehearse() {
  const i = await inputs(); if (i.checks.length) console.log("CHECKS:", i.checks);
  const shared = await createChromiumRenderer(); const dir = `${PRIV}/rehearsal`; mkdirSync(dir, { recursive: true });
  const renderer = async (): Promise<PdfRenderer> => ({ render: (h) => shared.render(h), measure: (h) => shared.measure!(h), close: async () => undefined });
  const res: Record<string, { content: ResumeContent; m: Metrics }> = {};
  try {
    res["A"] = { content: i.A, m: await measure(i.A, i.B, shared, i.job) };
    for (const [arm, ev] of [["B′", i.B], ["C′", i.C]] as const) {
      const r = await runComposition({ evidence: ev, job: i.job, layout, pageLimit: 1, atsContext: null, bankSource: "master", renderer, now: NOW });
      if (!r.ok) { console.log(arm, "FAILED", r.error); continue; }
      res[arm] = { content: r.content, m: await measure(r.content, ev, shared, i.job) };
    }
    for (const [arm, v] of Object.entries(res)) { const f = arm.replace("′", "p"); writeFileSync(`${dir}/${f}.md`, resumeText(v.content)); writeFileSync(`${dir}/${f}.pdf`, await renderPdf(v.content, shared)); writeFileSync(`${dir}/${f}.json`, JSON.stringify(v.content, null, 1)); }
    writeFileSync(`${dir}/metrics.json`, JSON.stringify(Object.fromEntries(Object.entries(res).map(([k, v]) => [k, v.m])), null, 1));
    for (const [k, v] of Object.entries(res)) console.log(k, JSON.stringify({ ...v.m, markers: v.m.markers.length + "/" + MARKERS.length }));
  } finally { await shared.close(); }
}

// ---------------------------------------------------------------------------------------------------------------------------------------------
// Live run / resume / offline replay
// ---------------------------------------------------------------------------------------------------------------------------------------------
const DETERMINISTIC = /invalid[_ ]json[_ ]schema|invalid[_ ]request|unsupported|unknown model|model.*(not found|does not exist|not available)|could not start|ENOENT|EINVAL|log ?in|unauthori[sz]ed|\b40[0134]\b/i;
const argAfter = (flag: string) => { const k = process.argv.indexOf(flag); return k > 0 ? process.argv[k + 1] ?? null : null; };
/** Inputs a reused artifact must match: anything else makes it a different experiment. */
function compatibility(i: Inputs) {
  return { job: i.job.hash, evidence: { B: contentHash(i.B), C: contentHash(i.C) }, model: { provider: FIXED.provider, model: FIXED.model, effort: FIXED.effort }, writerPromptVersion: WRITER_PROMPT_VERSION, writerSystem: sha256(WRITER_SYSTEM).slice(0, 16), atsPromptVersion: PROMPT_VERSIONS.atsContext, atsSystem: sha256(ATS_CONTEXT_SYSTEM).slice(0, 16) };
}

async function run(offline: boolean) {
  const resume = offline ? process.argv[3] ?? null : argAfter("--resume");
  if (offline && !resume) die("usage: affirm-compare.ts replay <run dir>");
  if (!offline) {
    if (!process.env.PROREZ_AFFIRM_APPROVED) die("PROREZ_AFFIRM_APPROVED is not set. The owner has not approved a live run.");
    if (process.env.OPENAI_API_KEY) die("OPENAI_API_KEY is set: paid API billing must not be reachable. Unset it.");
    if ((process.env.PROREZ_STUDIO_FALLBACK ?? "") !== "none") die("PROREZ_STUDIO_FALLBACK must be 'none'.");
  }
  const i = await inputs();
  if (!offline && process.env.PROREZ_AFFIRM_APPROVED !== planHash(i)) die(`approval hash does not match the current plan (${planHash(i)}): evidence, job, configuration or ceilings changed since approval.`);
  if (i.checks.length) die(`design checks failed: ${i.checks.join("; ")}`);
  const { ats, writer } = choices();
  if (!offline && (ats.provider !== "codex" || ats.model !== FIXED.model || ats.effort !== FIXED.effort || writer.provider !== "codex" || writer.model !== FIXED.model || writer.effort !== FIXED.effort)) die(`model configuration is not ${FIXED.provider}/${FIXED.model}/${FIXED.effort} (ats ${ats.label}, writer ${writer.label}).`);
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const dir = resume ?? `${PRIV}/runs/${stamp}`;
  const compat = compatibility(i);
  if (resume) {
    if (!existsSync(`${dir}/manifest.json`)) die(`${dir} has no manifest.json: not a run directory.`);
    const m = JSON.parse(readFileSync(`${dir}/manifest.json`, "utf8"));
    const was = m.compatibility ?? { job: m.job?.hash, evidence: m.evidence };
    if (was.job !== compat.job || JSON.stringify(was.evidence) !== JSON.stringify(compat.evidence)) die(`${dir} was produced for different inputs (job or evidence hash differs): its artifacts cannot be reused.`);
  } else {
    writeAtomic(`${dir}/manifest.json`, JSON.stringify({ planHash: planHash(i), implementation: implFingerprint(), compatibility: compat, writerPromptVersion: WRITER_PROMPT_VERSION, promptVersions: PROMPT_VERSIONS, job: { title: i.job.title, hash: i.job.hash }, evidence: compat.evidence, model: FIXED, template: "classic", arms: ARMS, ceilings: CEILINGS, steps: PLAN.map((p) => p.id), repair: "disabled", approvedAt: new Date().toISOString() }, null, 1));
  }
  const session = `${MODE}-${stamp}`;
  writeAtomic(`${dir}/sessions/${session}.json`, JSON.stringify({ mode: MODE, resume: !!resume, planHash: planHash(i), implementation: implFingerprint(), compatibility: compat, arms: ARMS, startedAt: new Date().toISOString() }, null, 1));
  const journal = new ResponseJournal(`${dir}/responses`);
  const cap = await capture(i);
  const runPlan: readonly PlannedStep[] = PLAN.map((p) => ({ ...p, reserve: { input: codexInputTokens(cap[p.id].chars), output: outputEstimate(p.id, cap[p.id]).typical } }));
  const ledger = new RunLedger({ plan: runPlan, ceilings: CEILINGS });
  const make = defaultMakeProvider(); const replays: { step: string; receivedAt: string; rawSha256: string | null }[] = [];
  const id = { provider: FIXED.provider, model: FIXED.model, effort: FIXED.effort };
  const step = (sid: string, choice: typeof ats) => journaledStep(offline ? null : guardedStep(make(choice), ledger, sid), journal, sid, id, (e) => replays.push({ step: sid, receivedAt: e.receivedAt, rawSha256: e.rawSha256 }));
  const attemptsFile = resume ? `${dir}/sessions/${session}-attempts.json` : `${dir}/attempts.json`;
  const save = () => writeAtomic(attemptsFile, JSON.stringify({ planHash: planHash(i), job: { title: i.job.title, hash: i.job.hash }, attempts: ledger.attempts, replays }, null, 1));
  const halted = () => ledger.attempts.some((a) => !a.refused && !a.ok && DETERMINISTIC.test(a.error ?? ""));
  const shared = await createChromiumRenderer(); const renderer = async (): Promise<PdfRenderer> => ({ render: (h) => shared.render(h), measure: (h) => shared.measure!(h), close: async () => undefined });
  const got: Record<string, { content: ResumeContent; ev: Evidence; ms: number | null }> = { A: { content: i.A, ev: i.B, ms: null } };
  const runTokens: string[] = [planHash(i), implFingerprint().fingerprint, compat.evidence.B, compat.evidence.C];
  const fp = (arm: string, extra: Record<string, unknown>) => ({ arm, planHash: planHash(i), implementation: implFingerprint().fingerprint, compatibility: compat, session, ...extra });
  const bankStoreFor = (arm: string) => ({ get: async () => null, put: async (k: string, b: unknown) => { writeAtomic(`${dir}/arms/${arm}/bank-${sha256(k).slice(0, 12)}.json`, JSON.stringify({ key: k, bank: b }, null, 1)); runTokens.push(k); } });
  const selection = (w: Extract<Awaited<ReturnType<typeof runComposition>>, { ok: true }>) => {
    const chosen = new Set(w.diagnostics.selected.candidateIds);
    const c = (x: (typeof w.bank.candidates)[number]) => ({ id: x.id, origin: x.provenance.origin, variant: x.variant, sources: x.sourceEvidenceIds, text: x.text });
    const generated = w.bank.candidates.filter((x) => x.provenance.origin === "ai");
    return {
      counts: { bankCandidates: w.bank.candidates.length, aiGenerated: generated.length, master: w.bank.candidates.length - generated.length, rejected: w.bank.rejected.length, selected: chosen.size, aiSelected: generated.filter((x) => chosen.has(x.id)).length, aiDiscarded: generated.filter((x) => !chosen.has(x.id)).length },
      selected: w.bank.candidates.filter((x) => chosen.has(x.id)).map(c), notSelected: w.bank.candidates.filter((x) => !chosen.has(x.id)).map(c), rejected: w.bank.rejected, omittedEvidence: w.diagnostics.omitted, repair: w.diagnostics.bank.repair ?? null,
    };
  };
  const persistComposition = async (arm: string, ev: Evidence, w: Awaited<ReturnType<typeof runComposition>>, extra: Record<string, unknown>) => {
    if (!w.ok) { writeArmArtifacts(dir, arm, { fingerprint: fp(arm, extra), files: { "error.json": { stage: "composition", error: w.error, usages: w.usages } } }); console.log(arm, "composition failed:", w.error); return; }
    writeArmArtifacts(dir, arm, { fingerprint: fp(arm, { ...extra, bankKey: w.bank.key, matrixKey: w.matrix.key, contentHash: contentHash(w.content) }), files: { "content.json": w.content, "diagnostics.json": w.diagnostics, "guard.json": { guard: w.guard, blocking: w.blockingIssues, checks: w.checks }, "resume.md": resumeText(w.content), "selection.json": selection(w) } });
    try { writeAtomic(`${dir}/arms/${arm.replace("′", "p")}/resume.pdf`, await renderPdf(w.content, shared)); } catch (e) { console.log(arm, "PDF render failed (content kept):", e instanceof Error ? e.message : e); }
    got[arm] = { content: w.content, ev, ms: null };
  };
  try {
    for (const arm of ARMS) {
      const ev = i[arm];
      if (halted()) { writeArmArtifacts(dir, arm, { fingerprint: fp(arm, {}), files: { "error.json": { stage: "skipped", error: "an earlier deterministic provider failure halted the run" } } }); continue; }
      try {
        const timings: Record<string, number> = {}; let t0 = Date.now();
        const a = await runAtsContext({ provider: step(`ats:${arm}`, ats), choice: ats, userId: OWNER, evidence: ev, job: i.job, now: NOW }); save(); timings.atsMs = Date.now() - t0;
        if (!a.ok) { writeArmArtifacts(dir, arm, { fingerprint: fp(arm, {}), files: { "error.json": { stage: "ats", error: a.error } } }); console.log(arm, "interpretation failed:", a.error); continue; }
        runTokens.push(a.context.key);
        writeArmArtifacts(dir, arm, { fingerprint: fp(arm, { contextKey: a.context.key }), files: { "ats-context.json": a.context } });
        if (halted()) continue;
        t0 = Date.now();
        const w = await runComposition({ evidence: ev, job: i.job, layout, pageLimit: 1, atsContext: a.context, bankSource: "ai", repair: false, provider: step(`${arm}:writer`, writer), providerMeta: { provider: FIXED.provider, model: FIXED.model, effort: FIXED.effort }, renderer, bankStore: bankStoreFor(arm), now: NOW });
        save(); timings.compositionMs = Date.now() - t0; t0 = Date.now();
        await persistComposition(arm, ev, w, { contextKey: a.context.key }); timings.persistAndRenderMs = Date.now() - t0;
        writeAtomic(`${dir}/arms/${arm}/timings.json`, JSON.stringify({ ...timings, compositionStages: w.ok ? w.diagnostics.timings : null, calls: ledger.attempts.filter((x) => x.step.endsWith(arm) || x.step.startsWith(`${arm}:`)).map((x) => ({ step: x.step, ok: x.ok, refused: x.refused, latencyMs: x.latencyMs, inputTokens: x.inputTokens, cachedInputTokens: x.cachedInputTokens, outputTokens: x.outputTokens, reasoningTokens: x.reasoningTokens })) }, null, 1));
        if (arm === "B") { const p = await runComposition({ evidence: ev, job: i.job, layout, pageLimit: 1, atsContext: a.context, bankSource: "master", renderer, now: NOW }); await persistComposition("B′", ev, p, { contextKey: a.context.key }); }
      } catch (e) {
        writeArmArtifacts(dir, arm, { fingerprint: fp(arm, {}), files: { "error.json": { stage: "exception", error: e instanceof Error ? e.stack ?? e.message : String(e) } } }); console.log(arm, "arm failed:", e instanceof Error ? e.message : e);
      } finally { save(); }
    }
    const metrics: Record<string, unknown> = {};
    for (const a of Object.keys(got)) {
      try { const m = await measure(got[a].content, got[a].ev, shared, i.job); metrics[a] = { ...m, ats: atsCompatibility({ content: got[a].content, documentHash: contentHash(got[a].content), job: i.job, evidence: got[a].ev, file: null }).score }; }
      catch (e) { metrics[a] = { error: e instanceof Error ? e.message : String(e) }; }
    }
    writeAtomic(`${dir}/metrics-${session}.json`, JSON.stringify({ metrics, usage: { sent: ledger.sent, input: ledger.inputSpent, output: ledger.outputSpent }, attempts: ledger.attempts, replays }, null, 1));
    const packets = await writeBlindPackets({ dir: `${dir}/blind-${session}`, arms: Object.entries(got).map(([arm, g]) => ({ arm, content: g.content, sourceText: evidenceSourceText(i.C) })), seed: stamp, runTokens, renderPdf: (c) => renderPdf(c, shared) });
    console.log(JSON.stringify({ dir, arms: Object.keys(got), packets: packets.written, withheld: packets.withheld, sent: ledger.sent, replayed: replays.map((r) => r.step), refused: ledger.attempts.filter((x) => x.refused).map((x) => `${x.step}: ${x.error}`), input: ledger.inputSpent, output: ledger.outputSpent }, null, 1));
  } finally { await shared.close(); save(); }
}

(MODE === "plan" ? plan() : MODE === "rehearse" ? rehearse() : run(MODE === "replay")).catch((e) => { console.error(e instanceof Error ? e.stack : e); process.exit(1); });
