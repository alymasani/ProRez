/**
 * Lean writer experiment (M17, owner-approved scope): ONE writer call with the lean output contract on the saved Affirm
 * run-2 arm C inputs, compared with the run-2 full-contract writer (replayed from its journal, 0 calls).
 *
 *   plan    <run2 dir>            0 calls. Proves the evidence prompt is byte-identical to run 2, prints budget + plan hash.
 *   run     <run2 dir>            LIVE: exactly one call (step lean:writer). Refuses unless PROREZ_LEAN_APPROVED = plan hash.
 *   replay  <run2 dir> <lean dir> 0 calls. Rebuilds every document from the two journals.
 *   compare <run2 dir> <lean dir> 0 calls. A, original C, offline v3/v4, full reference, lean: PDFs, text and metrics.
 *   plan-merge <run2 dir>         0 calls. The request the NEXT experiment (lean-merge contract, corrected matching) would send:
 *           size, hash, budget. Writes docs/m17/AFFIRM_PLAN_LEAN_MERGE.{md,json}. There is no run mode for it yet.
 *   rematch <run2 dir> <lean dir> <label>  0 calls. Both journaled writer outputs (full run 2, lean) recomposed under TODAY's
 *           requirement matching and POLICY_V3, on run 2's 40 units pinned in run 2's order (so U1..U40 stay valid). The
 *           prompt's relations differ from the journaled request, so this is a stale replay (hashes recorded). Writes
 *           <lean dir>/rematch/<label>/; never overwrites the lean run.
 *
 * Fixed: same ATS interpretation (run-2 ats-context.json, no ATS call), same evidence (hash-checked), same retrieved units in
 * run 2's order, same writing instructions; only the output contract differs. Repair off, no retry, no fallback, no critique.
 * Databases: LOCAL prorez_affirm only (read). Never connects to production.
 */
import "dotenv/config";
import { createHash } from "node:crypto";
import { execSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "../lib/generated/prisma/client";
import { codexInputTokens, FIXED, guardedStep, journaledStep, recordingProvider, requestHash, ResponseJournal, RunLedger, sha256, staleReplayStep, writeAtomic, type PlannedStep } from "../lib/benchmark/m16j";
import { evidenceUnits, retrieve } from "../lib/composition/evidence";
import { runComposition, type CompositionResult } from "../lib/composition/pipeline";
import { POLICY_V3, type ScoringPolicy } from "../lib/composition/scoring";
import type { CandidateBank } from "../lib/composition/types";
import { WRITER_LEAN_SYSTEM, WRITER_SYSTEM, writerContractSpec, type WriterContract } from "../lib/composition/writer";
import type { AtsContext } from "../lib/intelligence/ats-context";
import { atsCompatibility } from "../lib/intelligence/ats-engine";
import { intelConfigFromEnv, modelFor } from "../lib/intelligence/config";
import { defaultMakeProvider, renderAndMeasure } from "../lib/intelligence/pipeline";
import { loadProfileRows } from "../lib/profile/load";
import { applyProjection, projectStructured } from "../lib/profile/projection";
import { skillMentions } from "../lib/recommend/engine";
import { contentHash, resumeText, type ResumeContent } from "../lib/studio/content";
import { blocking, guardResume } from "../lib/studio/facts";
import { defaultFormat, toFormat } from "../lib/studio/format";
import { inspectLayout } from "../lib/studio/layout-tools";
import { loadEvidence, type Evidence } from "../lib/studio/master";
import { createChromiumRenderer, inlineFonts, type PdfRenderer } from "../lib/studio/pdf";
import type { JobContext } from "../lib/studio/proposals";
import { blocksToHtml, documentTitle, resumeBlocks } from "../lib/studio/render";
import { jobHash } from "../lib/studio/service";

const [MODE, RUN2, LEAN, LABEL] = process.argv.slice(2);
const die = (m: string): never => { console.error(`REFUSED: ${m}`); process.exit(3); };
if (!["plan", "plan-merge", "run", "replay", "compare", "rematch"].includes(MODE ?? "") || !RUN2 || !existsSync(path.join(RUN2, "arms", "C", "ats-context.json"))) die("usage: affirm-lean.ts plan|run <run2 dir> | replay|compare <run2 dir> <lean dir>");
if (MODE === "rematch" && !/^[\w.-]+$/.test(LABEL ?? "")) die("rematch needs a label ([\\w.-]+)");
if ((MODE === "replay" || MODE === "compare" || MODE === "rematch") && (!LEAN || !existsSync(path.join(LEAN, "manifest.json")))) die(`${MODE} needs a lean run directory with manifest.json`);
const URL = process.env.AFFIRM_DATABASE_URL ?? "postgresql://prorez@127.0.0.1:5433/prorez_affirm";
if (!/@(127\.0\.0\.1|localhost):\d+\/prorez_affirm$/.test(URL)) die("AFFIRM_DATABASE_URL must be the local prorez_affirm scratch database.");
const OWNER = "00000000-0000-0000-0000-000000000001";
const NOW = new Date("2026-12-06T00:00:00Z");
const PRIV = "docs/m16/m16j/private/affirm";
const layout = defaultFormat("classic");
const ID = { provider: FIXED.provider, model: FIXED.model, effort: FIXED.effort };
/** Owner-approved budget for this experiment (2026-12-07). */
const CEILINGS = { providerAttempts: 1, inputTokens: 20_000, outputTokens: 6_000 } as const;
/** Reserve for the one call: projected lean visible output (~2.3k, report §6) + run-2 reasoning (~0.3k), rounded up. */
const OUTPUT_RESERVE = 3_000;
const STEP = "lean:writer";
/** "v3.0" = POLICY_V3 (score-m15-v3). The first live run also rendered a "v3.1" tech-line discount, since removed: its documents were identical. */
const POLICIES: Record<string, ScoringPolicy> = { "v3.0": POLICY_V3 };
const json = <T>(f: string): T => JSON.parse(readFileSync(f, "utf8")) as T;

// ------------------------------------------------------------------------------------------------------------------------------
// Inputs (all hash-checked against run 2)
// ------------------------------------------------------------------------------------------------------------------------------
function loadJob(): JobContext {
  const j = json<Record<string, any>>(`${PRIV}/job.json`); // eslint-disable-line @typescript-eslint/no-explicit-any
  const description = j.description ?? j.summary ?? "";
  const hash = jobHash({ title: j.title, company: j.company, description, responsibilities: j.responsibilities, qualifications: j.qualifications });
  return { id: j.id, title: j.title, company: j.company, description, responsibilities: j.responsibilities, qualifications: j.qualifications, postingUrl: j.posting_url ?? null, hash,
    locations: (j.locations ?? []).map((l: { city?: string; province?: string; arrangement?: string }) => [l.city, l.province, l.arrangement].filter(Boolean).join(" ")).join("; ") };
}
interface Inputs { job: JobContext; C: Evidence; ctx: AtsContext; order: string[]; run2WriterHash: string; checks: string[] }
async function inputs(): Promise<Inputs> {
  process.env.PROREZ_INTEL_EVIDENCE = "legacy";
  const db = new PrismaClient({ adapter: new PrismaPg({ connectionString: URL }) });
  let C: Evidence;
  try { const B = await loadEvidence(db, OWNER); const p = projectStructured(await loadProfileRows(db, OWNER)); C = p.items.length ? applyProjection(B, p) : B; } finally { await db.$disconnect(); }
  const job = loadJob();
  const man = json<{ compatibility: { job: string; evidence: { C: string } } }>(path.join(RUN2, "manifest.json"));
  const ctx = json<AtsContext>(path.join(RUN2, "arms", "C", "ats-context.json"));
  const diag = json<{ retrieval: { trace: { id: string; decision: string; utility: number }[] } }>(path.join(RUN2, "arms", "C", "diagnostics.json"));
  // Run 2's retrieved order (utility desc, id asc) from its persisted trace; today's heuristics order the same set differently.
  const order = diag.retrieval.trace.filter((t) => t.decision === "selected").sort((a, b) => b.utility - a.utility || a.id.localeCompare(b.id)).map((t) => t.id);
  const w = new ResponseJournal(path.join(RUN2, "responses")).entries().find((e) => e.step === "C:writer" && e.raw);
  const checks: string[] = [];
  if (job.hash !== man.compatibility.job) checks.push(`job hash ${job.hash} differs from run 2`);
  if (contentHash(C) !== man.compatibility.evidence.C) checks.push("evidence C differs from run 2");
  if (!w) checks.push("run 2 has no journaled writer response");
  return { job, C, ctx, order, run2WriterHash: w?.requestHash ?? "", checks };
}

/** Captures the writer request each contract would send (0 calls). */
async function captureRequest(i: Inputs, contract: WriterContract) {
  let got: { system: string; prompt: string } | null = null;
  await runComposition({ evidence: i.C, job: i.job, layout, pageLimit: 1, atsContext: i.ctx, bankSource: "ai", repair: false, writerContract: contract, retrievedOrder: i.order,
    provider: recordingProvider((r) => { got = r; }), providerMeta: ID, renderer: null, bankStore: null, now: NOW });
  if (!got) die(`no ${contract} writer request was produced`);
  const r = got! as { system: string; prompt: string };
  const spec = writerContractSpec(contract);
  return { ...r, chars: r.system.length + r.prompt.length, hash: requestHash({ system: r.system, prompt: r.prompt, schema: spec.schema }, ID), promptSha: sha256(r.prompt).slice(0, 16) };
}

function implFingerprint() {
  const files = [...readdirSync("lib/composition").filter((f) => f.endsWith(".ts") && !f.endsWith(".test.ts")).map((f) => `lib/composition/${f}`), "lib/benchmark/m16j.ts", "scripts/affirm-lean.ts"].sort();
  const per = Object.fromEntries(files.map((f) => [f, createHash("sha256").update(readFileSync(f, "utf8").split("\r").join("")).digest("hex").slice(0, 16)]));
  let gitHead = "unknown"; try { gitHead = execSync("git rev-parse --short HEAD", { encoding: "utf8" }).trim(); } catch { /* not a checkout */ }
  return { fingerprint: sha256(JSON.stringify(per)).slice(0, 16), files: per, gitHead };
}
function planHash(i: Inputs, lean: { hash: string }) {
  return sha256(JSON.stringify({ ceilings: CEILINGS, reserve: OUTPUT_RESERVE, step: STEP, model: ID, job: i.job.hash, evidence: contentHash(i.C), context: i.ctx.key, order: i.order, request: lean.hash, contract: writerContractSpec("lean").version, policies: Object.values(POLICIES).map((p) => p.version), impl: implFingerprint().fingerprint })).slice(0, 16);
}

async function plan() {
  const i = await inputs();
  const full = await captureRequest(i, "full"), lean = await captureRequest(i, "lean");
  if (full.hash !== i.run2WriterHash) i.checks.push(`full-contract request ${full.hash.slice(0, 12)} does not reproduce run 2 (${i.run2WriterHash.slice(0, 12)})`);
  if (full.prompt !== lean.prompt) i.checks.push("lean and full prompts differ (evidence input must be identical)");
  const est = codexInputTokens(lean.chars);
  if (est > CEILINGS.inputTokens) i.checks.push(`estimated input ${est} exceeds ${CEILINGS.inputTokens}`);
  const hash = planHash(i, lean);
  const L = [
    "# Lean writer experiment: plan (0 model calls so far)", "",
    `**Plan hash:** \`${hash}\` · implementation \`${implFingerprint().fingerprint}\` on HEAD \`${implFingerprint().gitHead}\` plus uncommitted changes`, "",
    i.checks.length ? `**CHECKS FAILED:** ${i.checks.join("; ")}` : "Checks: pass.", "",
    "| Item | Value |", "|---|---|",
    `| Job | ${i.job.title} at ${i.job.company} (\`${i.job.hash.slice(0, 8)}\`, same as run 2) |`,
    `| Evidence | arm C, \`${contentHash(i.C).slice(0, 12)}\` (same as run 2) |`,
    `| Interpretation | run-2 \`ats-context.json\` (\`${i.ctx.key.slice(0, 12)}\`), reused, no ATS call |`,
    `| Retrieved units | ${i.order.length}, in run 2's order |`,
    `| Evidence prompt | byte-identical to run 2 (sha \`${lean.promptSha}\`); full-contract request reproduces run 2's journal hash \`${full.hash.slice(0, 12)}\`: ${full.hash === i.run2WriterHash ? "yes" : "NO"} |`,
    `| System text | ${WRITER_SYSTEM.length} → ${WRITER_LEAN_SYSTEM.length} chars; only the rating-format line changes, plus one output-key line |`,
    `| Output contract | \`${writerContractSpec("lean").version}\`: {c:[{s,v,a,t,r:[5 ints]}]}, no reasons |`,
    `| Model | ${FIXED.provider} ${FIXED.model} ${FIXED.effort}; 1 attempt; repair, retries, fallback, critique off |`,
    `| Input tokens (est.) | ${est.toLocaleString("en-US")} (run 2 measured 17,330 for ${full.chars.toLocaleString("en-US")} chars); ceiling ${CEILINGS.inputTokens.toLocaleString("en-US")} |`,
    `| Output tokens incl. reasoning | reserve ${OUTPUT_RESERVE.toLocaleString("en-US")}; ceiling ${CEILINGS.outputTokens.toLocaleString("en-US")} (Codex CLI cannot cap output: enforced before the call by reservation, verified after) |`,
    `| Scoring | lean and full reference both under ${Object.values(POLICIES).map((p) => p.version).join(" and ")} |`, "",
  ];
  writeAtomic("docs/m17/AFFIRM_PLAN_LEAN.md", L.join("\n"));
  writeAtomic("docs/m17/AFFIRM_PLAN_LEAN.json", JSON.stringify({ hash, checks: i.checks, estimatedInput: est, chars: { full: full.chars, lean: lean.chars }, requests: { full: full.hash, lean: lean.hash, run2: i.run2WriterHash }, ceilings: CEILINGS, reserve: OUTPUT_RESERVE, impl: implFingerprint() }, null, 1));
  console.log(L.join("\n"));
}

/** Next experiment, prepared only (no run mode exists): one lean-merge call on the same inputs under today's matching. */
async function planMerge() {
  const i = await inputs();
  const lean = await captureRequest(i, "lean"), merge = await captureRequest(i, "lean-merge");
  if (merge.prompt !== lean.prompt) i.checks.push("lean and lean-merge prompts differ (evidence input must be identical)");
  const est = codexInputTokens(merge.chars);
  if (est > CEILINGS.inputTokens) i.checks.push(`estimated input ${est} exceeds ${CEILINGS.inputTokens}`);
  const impl = implFingerprint();
  // The lean run produced 3,997 output tokens (above its 3,000 reserve); consolidation should not lengthen output.
  const MERGE_RESERVE = 4_500;
  const hash = sha256(JSON.stringify({ step: "lean-merge:writer", request: merge.hash, ceilings: CEILINGS, reserve: MERGE_RESERVE, impl: impl.fingerprint, evidence: contentHash(i.C), job: i.job.hash, context: i.ctx.key })).slice(0, 16);
  const L = [
    "# Lean-merge writer experiment: plan (prepared; NOT run)", "",
    `**Plan hash:** \`${hash}\` · implementation \`${impl.fingerprint}\` on HEAD \`${impl.gitHead}\` plus uncommitted changes`, "",
    i.checks.length ? `**CHECKS FAILED:** ${i.checks.join("; ")}` : "Checks: pass.", "",
    "| Item | Value |", "|---|---|",
    `| Job / evidence / interpretation | same as the lean run (\`${i.job.hash.slice(0, 8)}\`, \`${contentHash(i.C).slice(0, 12)}\`, run-2 context \`${i.ctx.key.slice(0, 12)}\`; no ATS call) |`,
    `| Retrieved units | ${i.order.length}, run 2's set and order (corrected retrieval selects the same set) |`,
    `| Evidence prompt | identical to today's lean prompt (sha \`${merge.promptSha}\`); differs from the lean run's journaled prompt only in corrected \`relates=\` annotations |`,
    `| System text | lean ${WRITER_LEAN_SYSTEM.length} → lean-merge ${merge.system.length} chars; one bank rule replaced (consolidate complementary mechanisms of one accomplishment, cite every unit) |`,
    `| Output contract | \`${writerContractSpec("lean-merge").version}\` (lean schema, numeric ratings) |`,
    `| Model | ${FIXED.provider} ${FIXED.model} ${FIXED.effort}; 1 attempt; repair, retries, fallback, critique off |`,
    `| Input tokens (est.) | ${est.toLocaleString("en-US")}; ceiling ${CEILINGS.inputTokens.toLocaleString("en-US")} (lean run measured 17,160) |`,
    `| Output tokens incl. reasoning | reserve ${MERGE_RESERVE.toLocaleString("en-US")}; ceiling ${CEILINGS.outputTokens.toLocaleString("en-US")} (lean run measured 3,997) |`,
    `| Scoring | ${POLICY_V3.version}, corrected matching, skills revision on |`,
    `| Request hash | \`${merge.hash.slice(0, 16)}\` |`, "",
  ];
  writeAtomic("docs/m17/AFFIRM_PLAN_LEAN_MERGE.md", L.join("\n"));
  writeAtomic("docs/m17/AFFIRM_PLAN_LEAN_MERGE.json", JSON.stringify({ hash, checks: i.checks, estimatedInput: est, chars: merge.chars, request: merge.hash, ceilings: CEILINGS, reserve: MERGE_RESERVE, impl }, null, 1));
  console.log(L.join("\n"));
}

// ------------------------------------------------------------------------------------------------------------------------------
// Run / replay
// ------------------------------------------------------------------------------------------------------------------------------
async function renderPdf(content: ResumeContent, renderer: PdfRenderer): Promise<Uint8Array> {
  const f = toFormat(layout);
  return renderer.render(blocksToHtml(resumeBlocks(content, { technologies: f.technologies }), { title: documentTitle(content.header.name, "resume", "Affirm"), kind: "resume", format: f, fonts: await inlineFonts(f.template) }));
}

async function build(offline: boolean) {
  if (!offline) {
    if (!process.env.PROREZ_LEAN_APPROVED) die("PROREZ_LEAN_APPROVED is not set.");
    if (process.env.OPENAI_API_KEY) die("OPENAI_API_KEY is set: paid API billing must not be reachable.");
    if ((process.env.PROREZ_STUDIO_FALLBACK ?? "") !== "none") die("PROREZ_STUDIO_FALLBACK must be 'none'.");
  }
  const i = await inputs();
  if (i.checks.length) die(`checks failed: ${i.checks.join("; ")}`);
  const lean = await captureRequest(i, "lean"), full = await captureRequest(i, "full");
  if (full.hash !== i.run2WriterHash) die("the full-contract request no longer reproduces run 2");
  const hash = planHash(i, lean);
  if (!offline && process.env.PROREZ_LEAN_APPROVED !== hash) die(`approval does not match the current plan (${hash}).`);
  const writer = modelFor("professional", intelConfigFromEnv(), "generate");
  if (!offline && (writer.provider !== "codex" || writer.model !== FIXED.model || writer.effort !== FIXED.effort)) die(`writer is ${writer.label}, not ${FIXED.provider}/${FIXED.model}/${FIXED.effort}.`);

  const dir = offline ? LEAN! : `${RUN2}/lean/${new Date().toISOString().replace(/[:.]/g, "-")}`;
  if (!offline) writeAtomic(`${dir}/manifest.json`, JSON.stringify({ planHash: hash, implementation: implFingerprint(), run2: RUN2, model: ID, ceilings: CEILINGS, reserve: OUTPUT_RESERVE, step: STEP, contract: writerContractSpec("lean").version, requests: { lean: lean.hash, full: full.hash }, evidence: contentHash(i.C), job: i.job.hash, context: i.ctx.key, repair: "disabled", startedAt: new Date().toISOString() }, null, 1));
  const session = `${MODE}-${new Date().toISOString().replace(/[:.]/g, "-")}`;
  writeAtomic(`${dir}/sessions/${session}.json`, JSON.stringify({ mode: MODE, planHash: hash, implementation: implFingerprint() }, null, 1));
  const ledger = new RunLedger({ plan: [{ id: STEP, arm: "C", kind: "writer", attempts: 1, note: "lean writer", reserve: { input: codexInputTokens(lean.chars), output: OUTPUT_RESERVE } } satisfies PlannedStep], ceilings: CEILINGS });
  const leanJournal = new ResponseJournal(`${dir}/responses`), run2Journal = new ResponseJournal(path.join(RUN2, "responses"));
  const replays: string[] = [];
  const leanProvider = journaledStep(offline ? null : guardedStep(defaultMakeProvider()(writer), ledger, STEP), leanJournal, STEP, ID, (e) => replays.push(`${STEP}@${e.receivedAt}`));
  const fullProvider = journaledStep(null, run2Journal, "C:writer", ID, (e) => replays.push(`C:writer@${e.receivedAt}`));
  const shared = await createChromiumRenderer(); const renderer = async (): Promise<PdfRenderer> => ({ render: (h) => shared.render(h), measure: (h) => shared.measure!(h), close: async () => undefined });
  const banks = new Map<string, CandidateBank>();
  const store = (arm: string) => ({ get: async (k: string) => banks.get(k) ?? null, put: async (k: string, b: CandidateBank) => { banks.set(k, b); writeAtomic(`${dir}/arms/${arm}/bank.json`, JSON.stringify({ key: k, bank: b }, null, 1)); } });
  const out: Record<string, unknown> = {};
  try {
    for (const [arm, contract, provider] of [["lean", "lean", leanProvider], ["full-ref", "full", fullProvider]] as const) {
      for (const [pv, policy] of Object.entries(POLICIES)) {
        const name = `${arm}@${pv}`;
        const t0 = Date.now();
        const w = await runComposition({ evidence: i.C, job: i.job, layout, pageLimit: 1, atsContext: i.ctx, bankSource: "ai", repair: false, writerContract: contract, retrievedOrder: i.order, policy, provider, providerMeta: ID, renderer, bankStore: store(arm), now: NOW });
        const ms = Date.now() - t0;
        writeAtomic(`${dir}/attempts.json`, JSON.stringify({ planHash: hash, attempts: ledger.attempts, replays }, null, 1));
        if (!w.ok) { writeAtomic(`${dir}/arms/${name}/error.json`, JSON.stringify({ error: w.error, usages: w.usages }, null, 1)); console.log(name, "FAILED:", w.error); out[name] = { error: w.error }; if (arm === "lean") break; continue; }
        await persist(`${dir}/arms/${name}`, w, shared, { ms, policy: policy.version, contract: writerContractSpec(contract).version });
        out[name] = { status: w.diagnostics.status.primary, fill: w.pages.fill, pages: w.pages.final, blocking: w.blockingIssues.length, candidates: w.bank.candidates.length, selected: w.diagnostics.selected.candidateIds.length };
      }
    }
  } finally { await shared.close(); }
  const call = ledger.attempts[0] ?? null;
  writeAtomic(`${dir}/usage-${session}.json`, JSON.stringify({ sent: ledger.sent, input: ledger.inputSpent, output: ledger.outputSpent, call, withinCeilings: call ? call.inputTokens <= CEILINGS.inputTokens && call.outputTokens <= CEILINGS.outputTokens : null, replays }, null, 1));
  console.log(JSON.stringify({ dir, sent: ledger.sent, call: call && { ok: call.ok, error: call.error, in: call.inputTokens, out: call.outputTokens, reasoning: call.reasoningTokens, ms: call.latencyMs }, replays, out }, null, 1));
}

async function persist(d: string, w: CompositionResult, renderer: PdfRenderer, extra: Record<string, unknown>) {
  const chosen = new Set(w.diagnostics.selected.candidateIds);
  const ai = w.bank.candidates.filter((c) => c.provenance.origin === "ai");
  const c = (x: CandidateBank["candidates"][number]) => ({ id: x.id, origin: x.provenance.origin, variant: x.variant, sources: x.sourceEvidenceIds, basis: x.intrinsicQuality.basis, ratings: x.intrinsicQuality.ratings, text: x.text });
  writeAtomic(`${d}/content.json`, JSON.stringify(w.content, null, 1));
  writeAtomic(`${d}/diagnostics.json`, JSON.stringify(w.diagnostics, null, 1));
  writeAtomic(`${d}/guard.json`, JSON.stringify({ guard: w.guard, blocking: w.blockingIssues, checks: w.checks }, null, 1));
  writeAtomic(`${d}/resume.md`, resumeText(w.content));
  writeAtomic(`${d}/selection.json`, JSON.stringify({ ...extra, counts: { bank: w.bank.candidates.length, ai: ai.length, aiRatedByModel: ai.filter((x) => x.intrinsicQuality.basis === "ai_capped").length, rejected: w.bank.rejected.length, selected: chosen.size, aiSelected: ai.filter((x) => chosen.has(x.id)).length }, timings: w.diagnostics.timings, usages: w.usages, selected: w.bank.candidates.filter((x) => chosen.has(x.id)).map(c), notSelected: w.bank.candidates.filter((x) => !chosen.has(x.id)).map(c), rejected: w.bank.rejected }, null, 1));
  writeAtomic(`${d}/resume.pdf`, await renderPdf(w.content, renderer));
}

// ------------------------------------------------------------------------------------------------------------------------------
// Compare (0 calls)
// ------------------------------------------------------------------------------------------------------------------------------
const MARKERS: [string, RegExp][] = [
  ["ATCO memory 2–3 GB → 600 MB", /600 MB/], ["ATCO runtime ~2 min → 15 s", /15 s(?:ec)?/i], ["ATCO lifecycle reconstruction", /lifecycle|version histor/i], ["ATCO Power Apps in 3 weeks", /3 weeks|three weeks/i],
  ["SOAR UKF", /Kalman|UKF/i], ["SOAR apogee", /apogee/i], ["SOAR static-fire / million-point", /static-fire|million/i], ["SOAR adaptive averaging", /averag|adaptive/i], ["SOAR chunk / metadata retrieval", /chunk|metadata/i],
  ["SOAR Flask load-cell backend", /Flask/i], ["SOAR Three.js", /Three\.js/i], ["Fridge tests", /unit and integration tests|test plan/i], ["WeSave backend", /WeSave|Salt Edge|Prophet/i],
];
interface DocMetrics { pages: number | null; fill: number | null; sections: Record<string, number>; entries: { title: string; section: string; bullets: number }[]; bullets: number; expBullets: number; projBullets: number; avgWords: number; techPerBullet: number; numbersPerBullet: number; skillRows: number; skillItems: number; skillsOnTechLines: string[]; blocking: number; ats: number | null; markers: string[] }
async function metrics(content: ResumeContent, ev: Evidence, job: JobContext, renderer: PdfRenderer): Promise<DocMetrics> {
  const rr = await renderAndMeasure(content, layout, renderer, job.company).catch(() => null);
  const bullets = content.entries.filter((e) => e.section !== "education").flatMap((e) => e.bullets.map((b) => b.text));
  const text = resumeText(content);
  const techLines = content.entries.map((e) => e.technologies ?? "").join(", ").toLowerCase();
  const items = content.skills.flatMap((g) => g.items);
  const sections = rr ? Object.fromEntries(inspectLayout(content, layout, { dom: rr.dom, pdf: rr.layout, pages: rr.pages }).sections.map((s) => [s.heading, Math.round(s.share * 1000) / 1000])) : {};
  return {
    pages: rr?.pages ?? null, fill: rr?.layout ? Math.round(rr.layout.lastPageUtilization * 1000) / 1000 : null, sections,
    entries: content.entries.filter((e) => e.section !== "education").map((e) => ({ title: `${e.title}${e.organization ? ` / ${e.organization}` : ""}`, section: e.section, bullets: e.bullets.length })),
    bullets: bullets.length, expBullets: content.entries.filter((e) => e.section === "experience").reduce((s, e) => s + e.bullets.length, 0), projBullets: content.entries.filter((e) => e.section === "projects").reduce((s, e) => s + e.bullets.length, 0),
    avgWords: bullets.length ? Math.round((bullets.reduce((s, t) => s + t.split(/\s+/).length, 0) / bullets.length) * 10) / 10 : 0,
    techPerBullet: bullets.length ? Math.round((bullets.reduce((s, t) => s + new Set(skillMentions(t).map((m: { skillId: string }) => m.skillId)).size, 0) / bullets.length) * 100) / 100 : 0,
    numbersPerBullet: bullets.length ? Math.round((bullets.reduce((s, t) => s + (t.match(/\d[\d,.]*/g)?.length ?? 0), 0) / bullets.length) * 100) / 100 : 0,
    skillRows: content.skills.length, skillItems: items.length, skillsOnTechLines: items.filter((n) => techLines.includes(n.toLowerCase())),
    blocking: blocking(guardResume(content, ev)).length, ats: atsCompatibility({ content, documentHash: contentHash(content), job, evidence: ev, file: null }).score,
    markers: MARKERS.filter(([, re]) => re.test(text)).map(([n]) => n),
  };
}
const words = (s: string) => new Set(s.toLowerCase().match(/[a-z0-9.+#-]{3,}/g) ?? []);
const sim = (a: string, b: string) => { const A = words(a), B = words(b); let n = 0; for (const x of A) if (B.has(x)) n++; return A.size + B.size ? n / (A.size + B.size - n) : 0; };

async function compare() {
  const i = await inputs();
  const out = path.join(LEAN!, "comparison");
  const docs: [string, string, string | null][] = [
    ["A (M14B stored)", `${PRIV}/arm-A-content.json`, `${PRIV}/rehearsal/A.pdf`],
    ["C original (run 2, v2)", `${RUN2}/arms/C/content.json`, `${RUN2}/arms/C/resume.pdf`],
    ["offline v3", `${RUN2}/lab/v3-professional/content.json`, `${RUN2}/lab/v3-professional/resume.pdf`],
    ["offline v4", `${RUN2}/lab/v4-skills/content.json`, `${RUN2}/lab/v4-skills/resume.pdf`],
    ...Object.keys(POLICIES).flatMap((pv) => [[`full-ref@${pv}`, `${LEAN}/arms/full-ref@${pv}/content.json`, `${LEAN}/arms/full-ref@${pv}/resume.pdf`], [`lean@${pv}`, `${LEAN}/arms/lean@${pv}/content.json`, `${LEAN}/arms/lean@${pv}/resume.pdf`]] as [string, string, string][]),
  ];
  const shared = await createChromiumRenderer();
  const res: Record<string, DocMetrics> = {};
  try {
    for (const [name, file, pdf] of docs) {
      if (!existsSync(file)) { console.log("missing", name); continue; }
      res[name] = await metrics(json<ResumeContent>(file), i.C, i.job, shared);
      const slug = name.replace(/[^\w.@-]+/g, "_");
      if (pdf && existsSync(pdf)) copyFileSync(pdf, path.join(mkdirP(out), `${slug}.pdf`));
      writeAtomic(path.join(out, `${slug}.md`), resumeText(json<ResumeContent>(file)));
    }
  } finally { await shared.close(); }

  // Writer-level comparison: lean call vs run-2 full call (same prompt).
  type Sel = { counts: Record<string, number>; timings: Record<string, number>; selected: { sources: string[]; text: string }[] };
  const leanSel = json<Sel>(`${LEAN}/arms/lean@v3.0/selection.json`), fullSel = json<Sel>(`${LEAN}/arms/full-ref@v3.0/selection.json`);
  const leanRaw = new ResponseJournal(`${LEAN}/responses`).entries().find((e) => e.step === STEP && e.raw);
  const fullRaw = new ResponseJournal(path.join(RUN2, "responses")).entries().find((e) => e.step === "C:writer" && e.raw);
  const leanOut = leanRaw ? JSON.parse(leanRaw.raw!) as { c: { s: string[]; v: string; t: string; r?: number[] }[] } : { c: [] };
  const fullOut = fullRaw ? JSON.parse(fullRaw.raw!) as { candidates: { sources: string[]; variant: string; text: string; ratings: Record<string, { rating: number; why: string }> }[] } : { candidates: [] };
  const dims = ["technicalDepth", "impact", "ownership", "specificity", "professionalContext"];
  const mean = (xs: number[]) => xs.length ? Math.round((xs.reduce((a, b) => a + b, 0) / xs.length) * 100) / 100 : null;
  const unitsOf = (cs: { s: string[] }[]) => new Set(cs.flatMap((c) => c.s));
  const lu = unitsOf(leanOut.c), fu = unitsOf(fullOut.candidates.map((c) => ({ s: c.sources })));
  // Same unit + same variant: wording similarity and raw rating agreement (sampling variation vs contract effect).
  const pairs = leanOut.c.flatMap((l) => { const v = ({ s: "standard", c: "compact", d: "detailed" } as Record<string, string>)[l.v]; const f = fullOut.candidates.find((x) => x.variant === v && x.sources.join() === l.s.join()); return f ? [{ unit: l.s.join("+"), variant: v, sim: sim(l.t, f.text), lean: l.r ?? null, full: dims.map((d) => f.ratings[d]?.rating ?? null) }] : []; });
  const writer = {
    usage: { lean: leanRaw?.usage ?? null, full: fullRaw?.usage ?? null },
    rawChars: { lean: leanRaw?.raw?.length ?? null, full: fullRaw?.raw?.length ?? null },
    candidates: { lean: leanOut.c.length, full: fullOut.candidates.length },
    variants: { lean: count(leanOut.c.map((c) => c.v)), full: count(fullOut.candidates.map((c) => c.variant)) },
    merges: { lean: leanOut.c.filter((c) => c.s.length > 1).length, full: fullOut.candidates.filter((c) => c.sources.length > 1).length },
    unitsCovered: { lean: lu.size, full: fu.size, both: [...lu].filter((u) => fu.has(u)).length },
    ratingArrays: { valid: leanOut.c.filter((c) => Array.isArray(c.r) && c.r.length === 5).length, total: leanOut.c.length },
    meanRawRatings: { lean: Object.fromEntries(dims.map((d, k) => [d, mean(leanOut.c.filter((c) => c.r?.length === 5).map((c) => c.r![k]))])), full: Object.fromEntries(dims.map((d) => [d, mean(fullOut.candidates.map((c) => c.ratings[d]?.rating).filter((x): x is number => typeof x === "number"))])) },
    sameUnitVariant: { pairs: pairs.length, meanTextSimilarity: mean(pairs.map((p) => p.sim)), meanAbsRatingDiff: mean(pairs.flatMap((p) => p.lean && p.full ? p.lean.map((x, k) => Math.abs(x - ((p.full[k] ?? x) as number))) : [])) },
    composition: { lean: leanSel.counts, full: fullSel.counts, timings: { lean: leanSel.timings, full: fullSel.timings } },
    selectedText: { lean: leanSel.selected.map((x) => x.text), full: fullSel.selected.map((x) => x.text) },
    selectedBySource: alignSelected(leanSel.selected, fullSel.selected),
  };
  writeAtomic(path.join(out, "comparison.json"), JSON.stringify({ documents: res, writer }, null, 1));
  console.log(JSON.stringify({ documents: Object.fromEntries(Object.entries(res).map(([k, v]) => [k, { pages: v.pages, fill: v.fill, bullets: v.bullets, exp: v.expBullets, proj: v.projBullets, avgWords: v.avgWords, tech: v.techPerBullet, nums: v.numbersPerBullet, skills: `${v.skillRows}/${v.skillItems}`, rep: v.skillsOnTechLines.length, blocking: v.blocking, ats: v.ats, markers: v.markers.length }])), writer: { ...writer, selectedText: undefined, selectedBySource: undefined, pairs: undefined } }, null, 1));
}
// ------------------------------------------------------------------------------------------------------------------------------
// Rematch (0 calls): same writer outputs, today's matching
// ------------------------------------------------------------------------------------------------------------------------------
async function rematch() {
  const i = await inputs();
  if (i.checks.length) die(`checks failed: ${i.checks.join("; ")}`);
  const dir = path.join(LEAN!, "rematch", LABEL!);
  const replays: { step: string; journaled: string; current: string; identical: boolean }[] = [];
  const onReplay = (step: string) => (e: { requestHash: string }, current: string) => replays.push({ step, journaled: e.requestHash.slice(0, 12), current: current.slice(0, 12), identical: e.requestHash === current });
  const providers = { lean: staleReplayStep(new ResponseJournal(`${LEAN}/responses`), STEP, ID, onReplay(STEP)), "full-ref": staleReplayStep(new ResponseJournal(path.join(RUN2, "responses")), "C:writer", ID, onReplay("C:writer")) };
  const shared = await createChromiumRenderer(); const renderer = async (): Promise<PdfRenderer> => ({ render: (h) => shared.render(h), measure: (h) => shared.measure!(h), close: async () => undefined });
  type Diag = { objective: { F: number; C: number; A: number; B: number; perRequirement: { id: string; covered: number; by: string | null; discoverable: boolean; status: string }[] }; retrieval: { trace: { id: string; decision: string; requirements: string[]; utility: number; text: string }[] }; layout: { outcome: { utilization: number } }; selected: { candidateIds: string[] } };
  const out: Record<string, unknown> = {};
  try {
    for (const arm of ["full-ref", "lean"] as const) {
      const contract: WriterContract = arm === "lean" ? "lean" : "full";
      const w = await runComposition({ evidence: i.C, job: i.job, layout, pageLimit: 1, atsContext: i.ctx, bankSource: "ai", repair: false, writerContract: contract, retrievedOrder: i.order, pinRetrieved: true, skillsRevision: !/no-skills/.test(LABEL!), policy: POLICY_V3, provider: providers[arm], providerMeta: ID, renderer, bankStore: null, now: NOW });
      if (!w.ok) { console.log(arm, "FAILED:", w.error); out[arm] = { error: w.error }; continue; }
      const d = `${dir}/${arm}`;
      await persist(d, w, shared, { policy: POLICY_V3.version, contract: writerContractSpec(contract).version, pinned: true });
      const before = json<Diag>(`${LEAN}/arms/${arm}@v3.0/diagnostics.json`), after = w.diagnostics as unknown as Diag;
      // Corrected retrieval (not pinned): which units today's matching would send to the writer instead.
      const fresh = retrieve({ units: evidenceUnits(i.C), matrix: w.matrix, context: i.ctx, pageLimit: 1 }).retrieved.map((r) => r.unit.id);
      const pinnedSet = new Set(i.order);
      const unitReqs = (dg: Diag) => Object.fromEntries(dg.retrieval.trace.filter((t) => pinnedSet.has(t.id)).map((t) => [t.id, t.requirements]));
      const ub = unitReqs(before), ua = unitReqs(after);
      const perReq = (dg: Diag) => Object.fromEntries(dg.objective.perRequirement.map((r) => [r.id, `${r.status}${r.discoverable ? "" : " (not discoverable)"} ${Math.round(r.covered * 100) / 100}`]));
      const rb = perReq(before), ra = perReq(after);
      const metricsBefore = await metrics(json<ResumeContent>(`${LEAN}/arms/${arm}@v3.0/content.json`), i.C, i.job, shared), metricsAfter = await metrics(w.content, i.C, i.job, shared);
      const textOf = new Map(after.retrieval.trace.map((t) => [t.id, t.text]));
      out[arm] = {
        objective: { before: pick(before.objective, ["F", "C", "A", "B"]), after: pick(after.objective, ["F", "C", "A", "B"]) },
        requirementStatus: Object.keys({ ...rb, ...ra }).filter((k) => rb[k] !== ra[k]).map((k) => ({ id: k, before: rb[k] ?? null, after: ra[k] ?? null })),
        unitMatchChanges: Object.keys(ub).filter((k) => JSON.stringify(ub[k]) !== JSON.stringify(ua[k])).map((k) => ({ id: k, text: (textOf.get(k) ?? "").slice(0, 90), before: ub[k], after: ua[k] ?? [] })),
        retrieval: { pinned: i.order.length, freshSameSet: fresh.length === pinnedSet.size && fresh.every((x) => pinnedSet.has(x)), wouldAdd: fresh.filter((x) => !pinnedSet.has(x)).map((x) => `${x}: ${(textOf.get(x) ?? "").slice(0, 80)}`), wouldDrop: i.order.filter((x) => !fresh.includes(x)).map((x) => `${x}: ${(textOf.get(x) ?? "").slice(0, 80)}`) },
        selected: { before: before.selected.candidateIds.length, after: after.selected.candidateIds.length },
        documents: { before: metricsBefore, after: metricsAfter },
        guard: { blocking: w.blockingIssues.length, issues: w.guard.length },
        skills: w.diagnostics.skills ?? null,
      };
    }
  } finally { await shared.close(); }
  writeAtomic(`${dir}/rematch.json`, JSON.stringify({ label: LABEL, policy: POLICY_V3.version, implementation: implFingerprint(), calls: 0, replays, out }, null, 1));
  console.log(JSON.stringify({ dir, replays }, null, 1));
}
const pick = <T extends object>(o: T, ks: (keyof T)[]) => Object.fromEntries(ks.map((k) => [k, typeof o[k] === "number" ? Math.round((o[k] as number) * 1000) / 1000 : o[k]]));
const count = (xs: string[]) => xs.reduce<Record<string, number>>((m, x) => ({ ...m, [x]: (m[x] ?? 0) + 1 }), {});
const mkdirP = (d: string) => { mkdirSync(d, { recursive: true }); return d; };
function alignSelected(lean: { sources: string[]; text: string }[], full: { sources: string[]; text: string }[]) {
  const keys = new Set([...lean, ...full].map((x) => x.sources.join("+")));
  return [...keys].map((k) => ({ sources: k, lean: lean.filter((x) => x.sources.join("+") === k).map((x) => x.text), full: full.filter((x) => x.sources.join("+") === k).map((x) => x.text) }));
}

(MODE === "plan" ? plan() : MODE === "plan-merge" ? planMerge() : MODE === "run" ? build(false) : MODE === "replay" ? build(true) : MODE === "rematch" ? rematch() : compare()).catch((e) => { console.error(e instanceof Error ? e.stack : e); process.exit(1); });
