/**
 * Cover Letter Studio CL1 baseline: the EXISTING letter writer (letter-generate-v1 + cover-letter-writer skill, evidencePack
 * pre-filter) on the three benchmark postings, each with its accepted Direct V2.1 résumé from the cross-role run.
 *
 *   plan    0 calls. Builds the exact writer request per posting, hashes it, writes docs/cl/LETTER_BASELINE_PLAN.{md,json}.
 *   run     LIVE, only with PROREZ_LETTER_APPROVED=<approval hash>. One attempt per posting; no retry, repair or fallback.
 *   replay  0 calls. Re-runs the deterministic post-processing from the saved raw responses of a run directory.
 *
 * Inputs (read only): the LOCAL prorez_affirm scratch database (expanded-eligibility snapshot used by the cross-role résumés)
 * and the saved cross-role résumé content. Never connects to production. No reference judgement is ever sent to a model.
 */
import "dotenv/config";
import { createHash } from "node:crypto";
import { execSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "../lib/generated/prisma/client";
import { cappedStep } from "../lib/benchmark/cross-role";
import { codexInputTokens, FIXED, guardedStep, journaledStep, requestHash, ResponseJournal, RunLedger, sha256, writeAtomic } from "../lib/benchmark/m16j";
import { intelConfigFromEnv, modelFor, PROMPT_VERSIONS, type ModelChoice } from "../lib/intelligence/config";
import { applyEligibility } from "../lib/intelligence/eligibility";
import { letterChecks } from "../lib/intelligence/letter";
import { defaultMakeProvider, renderAndMeasure, runLetterGeneration } from "../lib/intelligence/pipeline";
import { loadProfileRows } from "../lib/profile/load";
import { applyProjection, projectStructured } from "../lib/profile/projection";
import { contentHash, LETTER_WORD_TARGETS, wordCount, type LetterContent, type ResumeContent } from "../lib/studio/content";
import { guardLetter } from "../lib/studio/facts";
import { defaultFormat, toFormat } from "../lib/studio/format";
import { loadEvidence, type Evidence } from "../lib/studio/master";
import { createChromiumRenderer, inlineFonts } from "../lib/studio/pdf";
import { toParagraphs, type JobContext, type LetterOptions } from "../lib/studio/proposals";
import type { GenerateRequest, GenerateResult, StudioProvider } from "../lib/studio/providers";
import { blocksToHtml, documentTitle, letterBlocks } from "../lib/studio/render";
import { jobHash, letterScaffold } from "../lib/studio/service";

const URL = process.env.AFFIRM_DATABASE_URL ?? "postgresql://prorez@127.0.0.1:5433/prorez_affirm";
if (!/@(127\.0\.0\.1|localhost):\d+\/prorez_affirm$/.test(URL)) die("AFFIRM_DATABASE_URL must be the local prorez_affirm scratch database.");
const OWNER = "00000000-0000-0000-0000-000000000001";
const PRIV = "docs/m16/m16j/private/affirm";
const CROSS = `${PRIV}/cross/2026-12-09T08-44-32-166Z`;
const OUT = `${PRIV}/letters`;
const ID = { provider: FIXED.provider, model: FIXED.model, effort: FIXED.effort };
/** The UI defaults (letter-panel.tsx): formal, standard; no owner instructions, so the baseline measures the writer alone. */
const OPTIONS = { tone: "formal", length: "standard", instructions: "" } satisfies LetterOptions;
/** Fixed letter date so the scaffold (and therefore the saved artifact) is reproducible. Not part of the model request. */
const TODAY = new Date("2026-12-10T12:00:00Z");
const DOCS = {
  affirm: { posting: `${PRIV}/postings/affirm.json`, resume: `${CROSS}/affirm/v2/content.json` },
  embedded: { posting: `${PRIV}/postings/embedded.json`, resume: `${CROSS}/embedded/v2/content.json` },
  mldata: { posting: `${PRIV}/postings/mldata.json`, resume: `${CROSS}/mldata/v2/content.json` },
} as const;
type Key = keyof typeof DOCS;
const STEP = (k: Key) => `cl_base_${k}`;
/** Per-call caps. Output: a 250–350-word letter plus paragraph sources and motivation questions, with reasoning headroom. */
const CAP = { input: 30_000, output: 10_000 } as const;
const RESERVE_OUT = 6_000;
/** Measured / estimated on recent Codex calls (critique-compare.ts). */
const CALIBRATION = 0.89;
const json = <T>(f: string): T => JSON.parse(readFileSync(f, "utf8")) as T;
const n = (x: number) => x.toLocaleString("en-US");
function die(msg: string): never { console.error(`letter-baseline: ${msg}`); process.exit(1); }

function loadJob(file: string): JobContext {
  const j = json<Record<string, any>>(file); // eslint-disable-line @typescript-eslint/no-explicit-any
  const description = j.description ?? j.summary ?? "";
  const hash = jobHash({ title: j.title, company: j.company, description, responsibilities: j.responsibilities, qualifications: j.qualifications });
  return { id: j.id, title: j.title, company: j.company, description, responsibilities: j.responsibilities, qualifications: j.qualifications, postingUrl: j.posting_url ?? null, hash,
    locations: (j.locations ?? []).map((l: { city?: string; province?: string; arrangement?: string }) => [l.city, l.province, l.arrangement].filter(Boolean).join(" ")).join("; ") };
}
function choice(): ModelChoice {
  const c = modelFor("professional", intelConfigFromEnv(), "letterGenerate");
  return { ...c, provider: "codex", model: FIXED.model, effort: FIXED.effort, label: `${FIXED.model} (${FIXED.effort})` };
}

async function inputs() {
  process.env.PROREZ_INTEL_EVIDENCE = "legacy";
  process.env.PROREZ_INTEL_ELIGIBILITY = "legacy"; // the policy is applied explicitly below, once
  const db = new PrismaClient({ adapter: new PrismaPg({ connectionString: URL }) });
  let C: Evidence;
  try { const B = await loadEvidence(db, OWNER); const p = projectStructured(await loadProfileRows(db, OWNER)); C = p.items.length ? applyProjection(B, p) : B; } finally { await db.$disconnect(); }
  const checks: string[] = [];
  const cross = json<{ snapshot: string; eligible: string }>(path.join(CROSS, "manifest.json"));
  if (contentHash(C) !== cross.snapshot) checks.push("master snapshot differs from the cross-role run");
  const policy = applyEligibility(C, "expanded");
  if (contentHash(policy.evidence) !== cross.eligible) checks.push("eligible evidence differs from the cross-role run");
  const docs = Object.fromEntries((Object.keys(DOCS) as Key[]).map((k) => [k, { job: loadJob(DOCS[k].posting), resume: json<ResumeContent>(DOCS[k].resume) }])) as Record<Key, { job: JobContext; resume: ResumeContent }>;
  return { C, evidence: policy.evidence, docs, checks };
}
type Inputs = Awaited<ReturnType<typeof inputs>>;

/** 0 calls: run the real writer path with a provider that captures the request and sends nothing. */
async function capture(i: Inputs, k: Key) {
  let req: GenerateRequest<unknown> | null = null;
  const sink: StudioProvider = { name: "codex", model: FIXED.model, async generate<T>(r: GenerateRequest<T>): Promise<GenerateResult<T>> {
    req = r as GenerateRequest<unknown>;
    return { ok: false, error: "captured (not sent)", usage: { provider: "codex", model: FIXED.model, inputTokens: 0, outputTokens: 0, costUsd: 0, costNote: "not sent" } };
  } };
  await runLetterGeneration({ evidence: i.evidence, job: i.docs[k].job, resume: i.docs[k].resume, options: OPTIONS, mode: "professional", choice: choice(), makeProvider: () => sink });
  if (!req) die(`no request captured for ${k}`);
  const r = req as GenerateRequest<unknown>;
  const chars = r.system.length + r.prompt.length;
  const units = (r.prompt.match(/^\s*(?:A\d+:|<unit id=")/gm) ?? []).length;
  return { id: STEP(k), doc: k, hash: requestHash(r, ID), chars, est: codexInputTokens(chars), cap: CAP, reserve: RESERVE_OUT, unitsInRequest: units, system: r.system, prompt: r.prompt };
}

function implFingerprint() {
  const files = [
    "scripts/letter-baseline.ts", "lib/benchmark/m16j.ts", "lib/benchmark/cross-role.ts", "lib/intelligence/raw-journal.ts",
    "lib/intelligence/pipeline.ts", "lib/intelligence/prompts.ts", "lib/intelligence/config.ts", "lib/intelligence/evidence.ts", "lib/intelligence/job.ts", "lib/intelligence/eligibility.ts",
    "lib/intelligence/letter.ts", "lib/studio/facts.ts", "lib/studio/proposals.ts", "lib/studio/service.ts", "lib/studio/content.ts", "lib/studio/render.ts", "lib/studio/format.ts",
    "lib/studio/skills/cover-letter-writer/SKILL.md",
  ].sort();
  const per = Object.fromEntries(files.map((f) => [f, createHash("sha256").update(readFileSync(f, "utf8").split("\r").join("")).digest("hex").slice(0, 16)]));
  let gitHead = "unknown"; try { gitHead = execSync("git rev-parse --short HEAD", { encoding: "utf8" }).trim(); } catch { /* not a checkout */ }
  return { fingerprint: sha256(JSON.stringify(per)).slice(0, 16), files: per, gitHead };
}
type Planned = Awaited<ReturnType<typeof capture>>;
const ceilings = (reqs: Planned[]) => ({ providerAttempts: reqs.length, inputTokens: reqs.length * CAP.input, outputTokens: reqs.length * CAP.output });
function approvalHash(i: Inputs, reqs: Planned[]) {
  return sha256(JSON.stringify({
    stage: "cl-baseline", steps: reqs.map((r) => [r.id, r.hash, r.cap, r.reserve]), ceilings: ceilings(reqs), model: ID, options: OPTIONS, prompt: PROMPT_VERSIONS.letterGenerate,
    snapshot: contentHash(i.C), eligible: contentHash(i.evidence), docs: reqs.map((r) => [r.doc, contentHash(i.docs[r.doc].resume), i.docs[r.doc].job.hash]),
  })).slice(0, 16);
}

async function plan() {
  const i = await inputs();
  const reqs: Planned[] = [];
  for (const k of Object.keys(DOCS) as Key[]) reqs.push(await capture(i, k));
  const hash = approvalHash(i, reqs), impl = implFingerprint(), ceil = ceilings(reqs);
  const estIn = reqs.reduce((a, r) => a + r.est, 0);
  const over = reqs.filter((r) => r.est > r.cap.input).map((r) => r.id);
  const eligibleUnits = i.evidence.experiences.reduce((a, e) => a + e.accomplishments.length, 0);
  const J = {
    stage: "cl-baseline", approvalHash: hash, implementation: impl, model: ID, options: OPTIONS, prompt: PROMPT_VERSIONS.letterGenerate,
    steps: reqs.map(({ system: _s, prompt: _p, ...r }) => r), ceilings: ceil,
    expected: { inputEstimate: estIn, inputCalibrated: Math.round(estIn * CALIBRATION), outputReserved: reqs.length * RESERVE_OUT },
    latencySeconds: [reqs.length * 45, reqs.length * 90], checks: i.checks, overCap: over,
    evidence: { snapshot: contentHash(i.C), eligible: contentHash(i.evidence), eligibleAccomplishments: eligibleUnits },
    documents: Object.fromEntries(reqs.map((r) => [r.doc, { company: i.docs[r.doc].job.company, title: i.docs[r.doc].job.title, job: i.docs[r.doc].job.hash, resume: contentHash(i.docs[r.doc].resume), resumeFile: DOCS[r.doc].resume }])),
  };
  writeAtomic("docs/cl/LETTER_BASELINE_PLAN.json", JSON.stringify(J, null, 1));
  // The exact requests, for audit (private: they contain career evidence).
  for (const r of reqs) writeAtomic(path.join(OUT, "plan", `${r.id}.request.txt`), `${r.system}\n\n=== PROMPT ===\n\n${r.prompt}`);
  const rows = reqs.map((r) => `| ${r.id} | ${i.docs[r.doc].job.company} — ${i.docs[r.doc].job.title} | \`${r.hash}\` | ${n(r.est)} | ${r.unitsInRequest} | ${n(r.cap.input)} / ${n(r.cap.output)} |`).join("\n");
  writeAtomic("docs/cl/LETTER_BASELINE_PLAN.md", `# Cover Letter Studio — baseline plan (existing writer)

Approval hash **\`${hash}\`** · implementation fingerprint \`${impl.fingerprint}\` (git ${impl.gitHead} + working tree) · ${ID.model}, ${ID.effort} effort.

Writer: \`${PROMPT_VERSIONS.letterGenerate}\` + \`cover-letter-writer\` skill, unchanged. Options: tone ${OPTIONS.tone}, length ${OPTIONS.length} (${LETTER_WORD_TARGETS[OPTIONS.length].join("–")} words), no instructions (the UI defaults).
Evidence: the cross-role expanded-eligibility snapshot (\`${contentHash(i.evidence)}\`, ${eligibleUnits} eligible accomplishments). The existing writer receives only its \`evidencePack\` selection; "units in request" counts what it actually saw.
Résumés: the accepted Direct V2.1 documents from the cross-role run, unchanged and not regenerated.

| Call | Posting | Request hash | Est. input | Units in request | Cap in / out |
|---|---|---|---:|---:|---:|
${rows}

- Ceilings: ${ceil.providerAttempts} attempts, ${n(ceil.inputTokens)} input, ${n(ceil.outputTokens)} output (reasoning included). Expected ≈ ${n(Math.round(estIn * CALIBRATION))} input after calibration, ${n(reqs.length * RESERVE_OUT)} output reserved.
- One attempt per call; no retry, repair, fallback or review call. Any refusal or failure stops that posting only; nothing is re-sent.
- Pre-send checks: the run recomputes every request and refuses to send one whose hash differs from this plan; the approval hash must match.
- Saved per posting (git-ignored \`${OUT}/<run>/\`): exact request, raw response (sha256), letter content, rendered PDF, fact-guard and letter checks, word count, measured pages, motivation questions, token usage, latency.
- Input checks: ${i.checks.length ? i.checks.join("; ") : "snapshot and eligible evidence match the cross-role run"}.${over.length ? `\n- **Over cap:** ${over.join(", ")}` : ""}

Command (only after approval), from \`apps/web\`:
\`PROREZ_STUDIO_FALLBACK=none PROREZ_LETTER_APPROVED=${hash} node node_modules/tsx/dist/cli.mjs scripts/letter-baseline.ts run\`
`);
  console.log(JSON.stringify({ approvalHash: hash, implementation: impl.fingerprint, steps: J.steps, ceilings: ceil, expected: J.expected, checks: i.checks, overCap: over }, null, 1));
}

/** Deterministic post-processing of one raw writer response (shared by run and replay). */
async function finish(i: Inputs, k: Key, value: { paragraphs: { text: string; sources: string[] }[]; motivationQuestions: string[] }, aliases: Parameters<typeof toParagraphs>[1], dir: string, renderer: Awaited<ReturnType<typeof createChromiumRenderer>>) {
  const { job, resume } = i.docs[k];
  const { paragraphs, dropped } = toParagraphs(value.paragraphs, aliases);
  const content: LetterContent = letterScaffold(i.evidence, job, OPTIONS, paragraphs, TODAY);
  const jt = { title: job.title, company: job.company, text: job.description };
  const guard = guardLetter(content, i.evidence, jt);
  const checks = letterChecks(content, resume, i.evidence, jt, LETTER_WORD_TARGETS[OPTIONS.length]);
  const template = defaultFormat("classic");
  const m = await renderAndMeasure(content, template, renderer, job.company);
  const fmt = toFormat(template);
  const pdf = await renderer.render(blocksToHtml(letterBlocks(content), { title: documentTitle(content.header.name, "cover_letter", job.company), kind: "cover_letter", format: fmt, fonts: await inlineFonts(fmt.template) }));
  const d = path.join(dir, k);
  writeAtomic(path.join(d, "content.json"), JSON.stringify(content, null, 1));
  writeFileSync(path.join(d, "letter.pdf"), pdf);
  const words = wordCount(content.paragraphs.map((p) => p.text).join(" "));
  const summary = { doc: k, contentHash: contentHash(content), words, pages: m.pages, droppedParagraphs: dropped, motivationQuestions: value.motivationQuestions,
    sources: content.paragraphs.map((p) => p.sourceIds), guard, checks };
  writeAtomic(path.join(d, "summary.json"), JSON.stringify(summary, null, 1));
  return summary;
}

async function execute(live: boolean) {
  if (live) {
    if (!process.env.PROREZ_LETTER_APPROVED) die("PROREZ_LETTER_APPROVED is not set.");
    if (process.env.OPENAI_API_KEY) die("OPENAI_API_KEY is set: paid API billing must not be reachable.");
    if ((process.env.PROREZ_STUDIO_FALLBACK ?? "") !== "none") die("PROREZ_STUDIO_FALLBACK must be 'none'.");
  }
  const dirArg = process.argv[3];
  const i = await inputs();
  if (i.checks.length) die(`checks failed: ${i.checks.join("; ")}`);
  const reqs: Planned[] = [];
  for (const k of Object.keys(DOCS) as Key[]) reqs.push(await capture(i, k));
  const hash = approvalHash(i, reqs);
  if (live && process.env.PROREZ_LETTER_APPROVED !== hash) die(`approval does not match the current plan (${hash}).`);
  if (reqs.some((r) => r.est > r.cap.input)) die("a request is over its per-call input cap");
  const dir = live ? path.join(OUT, new Date().toISOString().replace(/[:.]/g, "-")) : (dirArg ?? die("replay needs a run directory"));
  if (!live && json<{ approvalHash: string }>(path.join(dir, "manifest.json")).approvalHash !== hash) die("this run directory belongs to a different plan.");
  if (live) writeAtomic(path.join(dir, "manifest.json"), JSON.stringify({ stage: "cl-baseline", approvalHash: hash, implementation: implFingerprint(), model: ID, steps: reqs.map(({ system: _s, prompt: _p, ...r }) => r), ceilings: ceilings(reqs), startedAt: new Date().toISOString() }, null, 1));
  const journal = new ResponseJournal(path.join(dir, "responses"));
  const ledger = new RunLedger({ plan: reqs.map((r) => ({ id: r.id, arm: "shared" as const, kind: "ats_context" as const, attempts: 1 as const, note: "letter", reserve: { input: r.est, output: r.reserve } })), ceilings: ceilings(reqs) });
  const refusals: string[] = [];
  const sentDir = path.join(dir, "sent");
  for (const s of existsSync(sentDir) ? readdirSync(sentDir).map((f) => f.replace(/\.json$/, "")) : []) ledger.note(s); // never a second attempt
  const renderer = await createChromiumRenderer();
  const results: Record<string, unknown> = {};
  try {
    for (const r of reqs) {
      const marked = (inner: StudioProvider): StudioProvider => ({ name: inner.name, model: inner.model, async generate<T>(req: GenerateRequest<T>): Promise<GenerateResult<T>> {
        const h = requestHash(req as GenerateRequest<unknown>, ID);
        if (h !== r.hash) { const why = `exact request ${h.slice(0, 12)} differs from the approved ${r.hash.slice(0, 12)}; not sent`; refusals.push(why); return { ok: false, error: why, usage: { provider: inner.name, model: inner.model, inputTokens: 0, outputTokens: 0, costUsd: 0, costNote: "not sent" } }; }
        writeAtomic(path.join(sentDir, `${r.id}.json`), JSON.stringify({ step: r.id, at: new Date().toISOString() }));
        return inner.generate(req);
      } });
      const inner = live ? cappedStep(marked(guardedStep(defaultMakeProvider()(choice()), ledger, r.id)), r.id, r.cap.input, refusals) : null;
      const provider = journaledStep(inner, journal, r.id, ID);
      const t0 = Date.now();
      const g = await runLetterGeneration({ evidence: i.evidence, job: i.docs[r.doc].job, resume: i.docs[r.doc].resume, options: OPTIONS, mode: "professional", choice: choice(), makeProvider: () => provider });
      const latencyMs = Date.now() - t0;
      if (!g.ok) { results[r.doc] = { ok: false, error: g.error, latencyMs }; continue; }
      results[r.doc] = { ok: true, latencyMs, usage: g.usage, ...(await finish(i, r.doc, g.value, g.aliases, dir, renderer)) };
    }
  } finally { await renderer.close(); }
  writeAtomic(path.join(dir, `results-${live ? "run" : "replay"}.json`), JSON.stringify({ approvalHash: hash, attempts: ledger.attempts, refusals, results }, null, 1));
  console.log(JSON.stringify({ dir, sent: ledger.sent, input: ledger.inputSpent, output: ledger.outputSpent, refusals, results: Object.fromEntries(Object.entries(results).map(([k, v]) => [k, { ok: (v as { ok: boolean }).ok }])) }, null, 1));
}

const cmd = process.argv[2];
(cmd === "plan" ? plan() : cmd === "run" ? execute(true) : cmd === "replay" ? execute(false) : die("usage: plan | run | replay <dir>"))
  .then(() => process.exit(0)).catch((e) => { console.error(e); process.exit(1); });
