/**
 * M16J1 single-job benchmark: planning, offline rehearsal and (guarded) live execution.
 *
 *   plan      0 model calls. Builds the exact prompts each planned call would send (a recording provider returns an error instead of calling a model),
 *             measures them with the Codex overhead model and writes docs/m16/m16j/M16J1_PLAN.md + plan.json (with the plan hash to approve).
 *   rehearse  0 model calls. Runs arms B, C and D with the master-sentence bank (no writer) and the real renderer to exercise packets and diagnostics.
 *             Output is labelled REHEARSAL and is not benchmark evidence.
 *   run       LIVE. Refuses unless PROREZ_M16J_APPROVED equals the plan hash, the job is a real posting, arm C has approved structured enrichment, arm D has
 *             enough approved GitHub-derived items, the C-versus-D invariant holds, and the provider is exactly codex / gpt-6.2-sol / medium (no router, no fallback).
 *
 *   M16J_DATABASE_URL=postgresql://prorez@127.0.0.1:5433/prorez_m16j PILOT_DATABASE_URL=postgresql://prorez@127.0.0.1:5433/prorez_pilot \
 *     node node_modules/tsx/dist/cli.mjs scripts/m16j-benchmark.ts plan|rehearse [--job file.md] [--master file.md]
 */
import "dotenv/config";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "../lib/generated/prisma/client";
import { ARM_DEFS, ARM_IDS, blindPackets, codexInputTokens, diagnoseArm, FIXED, GATES, guardedStep, leaksIn, PLANNING_CEILINGS, RUBRIC, RunLedger, recordingProvider, reviewForm, splitProjection, armEvidence, verifyArmInvariants, type ArmEvidence, type ArmId, type PlannedStep } from "../lib/benchmark/m16j";
import { attachGithub, repairMisfiled, withDates } from "../lib/benchmark/m16j0";
import { runComposition } from "../lib/composition/pipeline";
import { WRITER_PROMPT_VERSION } from "../lib/composition/writer";
import { runAtsContext, type AtsContext } from "../lib/intelligence/ats-context";
import { atsCompatibility } from "../lib/intelligence/ats-engine";
import { intelConfigFromEnv, modelFor, PROMPT_VERSIONS } from "../lib/intelligence/config";
import { runFreshGeneration } from "../lib/intelligence/fresh-generation";
import { interpretJob } from "../lib/intelligence/job";
import { defaultMakeProvider, renderAndMeasure } from "../lib/intelligence/pipeline";
import { loadProfileRows } from "../lib/profile/load";
import { projectStructured } from "../lib/profile/projection";
import { contentHash, resumeText, type ResumeContent } from "../lib/studio/content";
import { blocking, guardResume } from "../lib/studio/facts";
import { defaultFormat, toFormat } from "../lib/studio/format";
import { loadEvidence, parseMasterMarkdown, type Evidence } from "../lib/studio/master";
import { createChromiumRenderer, inlineFonts, type PdfRenderer } from "../lib/studio/pdf";
import type { JobContext } from "../lib/studio/proposals";
import { blocksToHtml, documentTitle, resumeBlocks } from "../lib/studio/render";
import { M12_HOLDOUT, M12_POSTINGS } from "../lib/studio/benchmark-fixtures";

const arg = (k: string, d = "") => (process.argv.includes(k) ? process.argv[process.argv.indexOf(k) + 1] : d);
const MODE = process.argv[2] ?? "";
const die = (m: string): never => { console.error(`REFUSED: ${m}`); process.exit(3); };
if (!["plan", "rehearse", "run"].includes(MODE)) die("usage: m16j-benchmark.ts plan|rehearse|run");
const OWNER = "00000000-0000-0000-0000-000000000001";
const NOW = new Date("2026-12-06T00:00:00Z");
const layout = defaultFormat("jakes");
const OUT = "docs/m16/m16j";

// ---------------------------------------------------------------------------
// Inputs
// ---------------------------------------------------------------------------

function jobFromFile(file: string): JobContext {
  const text = readFileSync(file, "utf8"); const [first, ...rest] = text.split(/\r?\n/);
  return { id: `job-${path.basename(file)}`, title: first.replace(/^#\s*/, "").trim().slice(0, 120), company: "(owner supplied)", description: rest.join("\n").trim(), responsibilities: [], qualifications: [], postingUrl: null, hash: createHash("sha256").update(text).digest("hex").slice(0, 24), locations: "" };
}
const local = (u: string, re: RegExp) => re.test(u);

interface Inputs { arms: ArmEvidence; job: JobContext; real: boolean; source: string; userId: string; provisional: string[]; githubItems: number; structuredItems: number }

async function planInputs(): Promise<Inputs> {
  const SCRATCH = process.env.M16J_DATABASE_URL ?? "", PILOT = process.env.PILOT_DATABASE_URL ?? "";
  if (!local(SCRATCH, /@(127\.0\.0\.1|localhost):\d+\/[^/]*m16j/) || !local(PILOT, /@(127\.0\.0\.1|localhost):\d+\/[^/]*pilot/)) die("scratch and pilot databases must be local (…/prorez_m16j, …/prorez_pilot).");
  process.env.PROREZ_INTEL_EVIDENCE = "legacy";
  const scratch = new PrismaClient({ adapter: new PrismaPg({ connectionString: SCRATCH }) });
  const pilot = new PrismaClient({ adapter: new PrismaPg({ connectionString: PILOT }) });
  class Rollback extends Error { constructor(readonly payload: Awaited<ReturnType<typeof loadProfileRows>>) { super("rollback"); } }
  try {
    const parsed = parseMasterMarkdown(readFileSync(arg("--master", "C:/Users/amrm2/Downloads/master_resume.md"), "utf8"));
    const legacy0 = withDates(repairMisfiled(await loadEvidence(scratch, OWNER), parsed).evidence);
    const projExp = await pilot.experience.findFirst({ where: { userId: OWNER, title: "ProRez" } });
    let rows: Awaited<ReturnType<typeof loadProfileRows>> | null = null;
    const before = await pilot.contribution.count({ where: { userId: OWNER, origin: "ai_extracted", state: "needs_review" } });
    try {
      await pilot.$transaction(async (tx) => {
        await tx.contribution.updateMany({ where: { userId: OWNER, origin: "ai_extracted" }, data: { state: "approved", ownership: "owner_confirmed", involvement: "implemented", disclosure: "public" } });
        await tx.evidenceClaim.updateMany({ where: { userId: OWNER }, data: { verification: "approved", verifiedBy: "owner" } });
        throw new Rollback(await loadProfileRows(tx as unknown as PrismaClient, OWNER));
      });
    } catch (e) { if (e instanceof Rollback) rows = e.payload; else throw e; }
    if (!rows || (await pilot.contribution.count({ where: { userId: OWNER, origin: "ai_extracted", state: "needs_review" } })) !== before) throw new Error("pilot proposals changed state: investigate");
    const projection = projectStructured(rows);
    // The ProRez entry exists (empty) in EVERY arm; only arm D gives it GitHub-derived accomplishments.
    const withGh = attachGithub(legacy0, projection, projExp ? { title: projExp.title, organization: projExp.organization, description: projExp.description, technologies: projExp.technologies } : null);
    const entry = withGh.evidence.experiences.find((x) => x.id === withGh.experienceId)!;
    const legacy: Evidence = legacy0.experiences.some((x) => x.id === entry.id) ? legacy0 : { ...legacy0, experiences: [...legacy0.experiences, { ...entry, accomplishments: [] }] };
    const github = { items: projection.items.map((i) => ({ ...i, experienceId: entry.id })), semanticHash: projection.semanticHash };
    const arms = armEvidence({ legacy, structured: null, github });
    const jobFile = arg("--job");
    const proxy = [...M12_POSTINGS, ...M12_HOLDOUT].find((p) => p.id === "m12-h-fullstack")!;
    return {
      arms, job: jobFile ? jobFromFile(jobFile) : proxy.job, real: !!jobFile, source: "scratch database imported from the owner's master résumé file (SOAR classified structurally by the fixed importer) + pilot proposals treated as approved in memory only", userId: OWNER,
      provisional: [
        ...(jobFile ? [] : ["JOB IS A SYNTHETIC PROXY (m12-h-fullstack): no real posting was available. Prompt sizes scale with the real posting; re-run `plan --job <file>` once one is supplied."]),
        "Arm C evidence equals arm B in this plan (no approved structured enrichment exists). Arm C is sized like arm B.",
        "Contextual-ATS relationships are unknown before the first call, so writer prompts are sized with the deterministic matrix.",
      ],
      githubItems: projection.items.filter((i) => !i.legacyAccomplishmentId).length, structuredItems: 0,
    };
  } finally { await scratch.$disconnect(); await pilot.$disconnect(); }
}

async function runInputs(): Promise<Inputs> {
  const url = process.env.M16J_DATABASE_URL ?? "";
  if (!local(url, /@(127\.0\.0\.1|localhost):\d+\/[^/]*m16j/)) die("M16J_DATABASE_URL must be the local frozen benchmark snapshot (…/prorez_m16j*).");
  const jobFile = arg("--job"); if (!jobFile) die("a real posting is required: --job <file.md>.");
  const db = new PrismaClient({ adapter: new PrismaPg({ connectionString: url }) });
  try {
    process.env.PROREZ_INTEL_EVIDENCE = "legacy";
    const legacy = await loadEvidence(db, OWNER);
    const rows = await loadProfileRows(db, OWNER);
    const lanes = splitProjection(projectStructured(rows));
    const arms = armEvidence({ legacy, structured: lanes.structured, github: lanes.github });
    return { arms, job: jobFromFile(jobFile), real: true, source: "frozen local snapshot", userId: OWNER, provisional: [], githubItems: lanes.github.items.length, structuredItems: lanes.structured.items.length };
  } finally { await db.$disconnect(); }
}

// ---------------------------------------------------------------------------
// The pre-registered call plan
// ---------------------------------------------------------------------------

const PLAN: readonly PlannedStep[] = [
  { id: "ats:legacy", arm: "shared", kind: "ats_context", attempts: 1, note: "contextual ATS interpretation of the legacy evidence; shared by arms A and B (identical input)" },
  { id: "ats:C", arm: "C", kind: "ats_context", attempts: 1, note: "interpretation bound to arm C's evidence hash" },
  { id: "ats:D", arm: "D", kind: "ats_context", attempts: 1, note: "interpretation bound to arm D's evidence hash" },
  { id: "A:generate", arm: "A", kind: "generate", attempts: 1, note: "M14B independent complete-document generation" },
  { id: "B:writer", arm: "B", kind: "writer", attempts: 1, note: "M15 batched candidate-bank writer" },
  { id: "C:writer", arm: "C", kind: "writer", attempts: 1, note: "M15 batched candidate-bank writer" },
  { id: "D:writer", arm: "D", kind: "writer", attempts: 1, note: "M15 batched candidate-bank writer" },
];

/** Hash the owner approves. Any change to evidence, job, configuration, plan or ceilings changes it. */
function planHash(i: Inputs): string {
  return createHash("sha256").update(JSON.stringify({ fixed: FIXED, ceilings: PLANNING_CEILINGS, steps: PLAN.map((p) => p.id), job: i.job.hash, evidence: { A: contentHash(i.arms.A), C: contentHash(i.arms.C), D: contentHash(i.arms.D) }, versions: { ...PROMPT_VERSIONS, writer: WRITER_PROMPT_VERSION }, now: NOW.toISOString() })).digest("hex").slice(0, 16);
}

function choices() {
  const cfg = intelConfigFromEnv();
  return { ats: modelFor("professional", cfg, "atsContext"), writer: modelFor("professional", cfg, "generate") };
}

// ---------------------------------------------------------------------------
// plan
// ---------------------------------------------------------------------------

interface Captured { chars: number; calls: number }
async function capture(i: Inputs): Promise<Record<string, Captured & { retrieved?: number; requirements?: number }>> {
  const { ats, writer } = choices();
  const out: Record<string, Captured & { retrieved?: number; requirements?: number }> = {};
  const rec = (id: string) => recordingProvider((r) => { const c = out[id] ?? { chars: 0, calls: 0 }; c.chars += r.system.length + r.prompt.length; c.calls++; out[id] = c; });
  const requirements = interpretJob(i.job).requirements.length;
  for (const [id, ev] of [["ats:legacy", i.arms.A], ["ats:C", i.arms.C], ["ats:D", i.arms.D]] as const) {
    await runAtsContext({ provider: rec(id), choice: ats, userId: i.userId, evidence: ev, job: i.job });
    out[id].requirements = requirements;
  }
  await runFreshGeneration({ evidence: i.arms.A, job: i.job, mode: "professional", choice: writer, makeProvider: () => rec("A:generate"), template: layout, pageLimit: 1, renderer: null, atsContext: null });
  for (const [arm, ev] of [["B", i.arms.B], ["C", i.arms.C], ["D", i.arms.D]] as const) {
    const r = await runComposition({ evidence: ev, job: i.job, layout, pageLimit: 1, atsContext: null, bankSource: "ai", provider: rec(`${arm}:writer`), providerMeta: { provider: FIXED.provider, model: FIXED.model, effort: FIXED.effort }, renderer: null, now: NOW });
    void r;
    const { evidenceUnits } = await import("../lib/composition/evidence");
    const { retrieve } = await import("../lib/composition/evidence");
    const { buildMatrix } = await import("../lib/composition/requirements");
    const { postingText } = await import("../lib/intelligence/ats-context");
    const m = buildMatrix({ interp: interpretJob(i.job), context: null, evidence: ev, now: NOW, postingText: postingText(i.job) });
    out[`${arm}:writer`].retrieved = retrieve({ units: evidenceUnits(ev), matrix: m, context: null, pageLimit: 1 }).retrieved.length;
  }
  return out;
}

/** Output-token model from the output schemas (HYPOTHESIS; the pilot measured only extraction output, 1.8k to 5.2k per call). */
function outputEstimate(id: string, c: { retrieved?: number; requirements?: number }): { typical: number; max: number } {
  if (id.startsWith("ats:")) { const n = Math.max(6, c.requirements ?? 10); return { typical: Math.round(n * 300 + 300), max: Math.round(n * 450 + 400) }; }
  if (id === "A:generate") return { typical: 3_500, max: 6_000 };
  const u = c.retrieved ?? 30; // writer: ~1.3 candidates per unit at ~270 tokens (text + five anchored ratings), capped by the schema at 60 candidates
  return { typical: Math.round(Math.min(60, u * 1.3) * 270), max: 60 * 270 };
}

async function plan() {
  const i = await planInputs();
  const inv = verifyArmInvariants(i.arms);
  const cap = await capture(i);
  const rows = PLAN.map((p) => { const c = cap[p.id]; const input = codexInputTokens(c.chars); const o = outputEstimate(p.id, c); return { ...p, chars: c.chars, input, outTyp: o.typical, outMax: o.max, retrieved: c.retrieved }; });
  const sum = (f: (r: (typeof rows)[number]) => number) => rows.reduce((s, r) => s + f(r), 0);
  const primary = { attempts: rows.length, input: sum((r) => r.input), outTyp: sum((r) => r.outTyp), outMax: sum((r) => r.outMax) };
  // Conditional (deferred) calls: one repair per M15 arm (re-sends the writer prompt plus the rejected list) and one M14B corrective call.
  const cond = [
    { id: "A:corrective", input: rows.find((r) => r.id === "A:generate")!.input + 6_000, out: 3_500 },
    { id: "B:repair", input: rows.find((r) => r.id === "B:writer")!.input + 1_500, out: 2_500 },
    { id: "C:repair", input: rows.find((r) => r.id === "C:writer")!.input + 1_500, out: 2_500 },
    { id: "D:repair", input: rows.find((r) => r.id === "D:writer")!.input + 1_500, out: 2_500 },
  ];
  const worst3 = [...cond].sort((a, b) => b.input - a.input).slice(0, 3);
  const hash = planHash(i);
  const L: string[] = [];
  const P = (...s: string[]) => L.push(...(s.length ? s : [""]));
  P("# M16J1: single-job benchmark plan (PROPOSAL, nothing has run, no live call without approval)", "");
  P(`Plan hash (the value PROREZ_M16J_APPROVED must equal for a live run): \`${hash}\`. Generated by \`scripts/m16j-benchmark.ts plan\` with 0 model calls (a recording provider captured the exact prompts and returned an error).`, "");
  P("## Status of the plan", "", ...i.provisional.map((x) => `- **PROVISIONAL:** ${x}`), `- Evidence source: ${i.source}.`, `- Experimental-design check (\`verifyArmInvariants\`): ${inv.length ? `**VIOLATIONS: ${inv.join("; ")}**` : "passes (A=B; D = C + GitHub-derived accomplishments only; same entries, header, skills, awards; hashes differ per arm)"}.`, `- Approved structured enrichment of legacy bullets: ${i.structuredItems}. Approved GitHub-derived items (hypothetical until you approve): ${i.githubItems}.`, "");
  P("## Arms and constants", "", "| Arm | Composer | Evidence |", "|---|---|---|", ...ARM_IDS.map((a) => `| ${a} | ${ARM_DEFS[a].composer === "m14b" ? "M14B `runFreshGeneration`" : "M15 `runComposition` (bankSource ai)"} | ${ARM_DEFS[a].summary} |`), "", `Constant for every arm: candidate record (frozen snapshot), job description, provider \`${FIXED.provider}\` model \`${FIXED.model}\` effort \`${FIXED.effort}\` (also for the ATS interpretation), template \`${FIXED.template}\`, page limit ${FIXED.pageLimit}, \`now\`=${NOW.toISOString()}, fill target 85–97%. Provider is exactly one (no router, no fallback, no effort escalation, no API billing); the ledger refuses any other provider or model before sending.`, "");
  P("## Exact planned call sequence (primary, 7 attempts)", "", "| # | Step | Arm | Prompt chars | Input tokens (measured model) | Output typical | Output max | Why this call exists |", "|---|---|---|---|---|---|---|---|");
  rows.forEach((r, n) => P(`| ${n + 1} | \`${r.id}\` | ${r.arm} | ${r.chars.toLocaleString("en-US")} | ${r.input.toLocaleString("en-US")} | ${r.outTyp.toLocaleString("en-US")} | ${r.outMax.toLocaleString("en-US")} | ${r.note}${r.retrieved ? ` (${r.retrieved} retrieved units)` : ""} |`));
  P("", `Input tokens = ${codexInputTokens(0).toLocaleString("en-US")} fixed Codex overhead + chars / 2.95 (measured in the pilot, fit within 0.5%; \`docs/m16/TOKEN_ESTIMATE.md\`). Output is a schema-based HYPOTHESIS (the pilot measured only extraction calls); reasoning at Medium was about 2% of output in the pilot and is included in the output figures.`, "");
  P("## Why seven and not more", "", "- **Three interpretations, not four:** A and B have byte-identical evidence, so one contextual-ATS call serves both. C and D have different evidence hashes (that is the point of the experiment), so each needs its own; sharing one across C and D would let D's new accomplishments be judged without evidence mapping and contaminate the C-versus-D comparison.", "- **No cache reuse across evidence configurations:** no bank store (`bankStore: null`), a fresh layout-measurement cache per arm, contexts held in memory keyed by evidence hash. The M15 bank key includes the evidence hash, matrix key and retrieved unit ids, so it could not collide anyway; the run does not give it the chance.", "- **Reuse that is scientifically valid:** the A/B interpretation, and the rendered-PDF pipeline (deterministic, no model).", "- **Repair and corrective calls are not sent automatically.** The pipelines would each make up to one more call when validation fails (M14B: one repair or corrective pass; M15: one bounded repair). The ledger gives every step exactly one attempt; a second call is refused and recorded as `deferred`. M15 arms then proceed with the bank they already have; arm A (M14B) skips a layout corrective pass but **returns no résumé if its validation repair was needed** (the baseline then shows as failed, which is itself a finding). The deterministic validation shows whether the call was needed. You then decide, per named step, whether to spend one of the reserved attempts.", "");
  P("## Budget against the planning ceilings", "", "| Quantity | Primary plan (typical) | Primary plan (maximum) | Primary + 3 worst-case conditional calls | Ceiling |", "|---|---|---|---|---|");
  const condIn = worst3.reduce((s, c) => s + c.input, 0), condOut = worst3.reduce((s, c) => s + c.out, 0);
  P(`| Provider attempts | ${primary.attempts} | ${primary.attempts} | ${primary.attempts + 3} | ${PLANNING_CEILINGS.providerAttempts} |`);
  P(`| Aggregate input tokens | ${primary.input.toLocaleString("en-US")} | ${primary.input.toLocaleString("en-US")} (input is bounded by the prompts) | ${(primary.input + condIn).toLocaleString("en-US")} | ${PLANNING_CEILINGS.inputTokens.toLocaleString("en-US")} |`);
  P(`| Aggregate output incl. reasoning | ${primary.outTyp.toLocaleString("en-US")} | ${primary.outMax.toLocaleString("en-US")} | ${(primary.outTyp + condOut).toLocaleString("en-US")} typical / ${(primary.outMax + condOut).toLocaleString("en-US")} max | ${PLANNING_CEILINGS.outputTokens.toLocaleString("en-US")} |`, "");
  P(`Minimum necessary budget: **7 attempts, about ${primary.input.toLocaleString("en-US")} input and ${primary.outTyp.toLocaleString("en-US")} output tokens (typical; ${primary.outMax.toLocaleString("en-US")} if every writer returns the schema maximum)**. The ceilings are not targets. ${primary.outMax > PLANNING_CEILINGS.outputTokens ? `**The all-maximum output case exceeds the ${PLANNING_CEILINGS.outputTokens.toLocaleString("en-US")}-token ceiling**; it is unlikely (the writer would have to emit 60 candidates three times) but the ledger refuses the next call once the ceiling is reached, and the Codex CLI has no max-output flag, so a single call can still overshoot by its own size.` : "The all-maximum case stays inside the output ceiling."}`, "");
  P("### Reserved conditional attempts (none sent without your approval)", "", "| Step | Input tokens (est.) | Output (est.) |", "|---|---|---|", ...cond.map((c) => `| \`${c.id}\` | ${c.input.toLocaleString("en-US")} | ${c.out.toLocaleString("en-US")} |`), "", "Four conditional calls are conceivable against three spare attempts; at most three could be approved.", "");
  P("## Evaluation (human, blind) and gates", "", "Packets contain only the rendered résumé (text and PDF), shuffled by a seed recorded only in the key file. No arm label, composer, evidence lane, score, diagnostic or model name appears (checked by `leaksIn`). The review form lists mandatory gates first; a failed gate disqualifies a résumé whatever its ratings.", "", "| Criterion | Weight |", "|---|---|", ...RUBRIC.map((r) => `| ${r.label} | ${Math.round(r.weight * 100)}% |`), "", "Mandatory gates (pass/fail): " + GATES.map((g) => g.label).join("; ") + ".", "", "**Deterministic ATS scores** (`atsCompatibility`, rubric ats-compat-v1) are written to `ats.json`, separate from the human form and never combined with it. Diagnostics (`diagnostics.json`, shown only after review): experiences and projects selected; accomplishments retained and discarded with reasons; technical details and metrics preserved or lost (`preservesFact`); skills selected; evidence provenance per bullet (legacy / structured / GitHub-derived); composition decisions (status, search, candidates, rejected, bank source); page utilisation; token usage per arm from the ledger. No composer or prompt is modified before the baseline is recorded.", "");
  P("## Decisions and approvals needed before any live call", "");
  P("1. **A real posting** (owner action O1 in `M16J0_REPORT.md`). Everything above is sized on a synthetic proxy. Re-run `plan --job <file>`; the plan hash changes with the job.");
  P("2. **Owner approvals the arms depend on** (nothing is auto-approved): verification queue and the SOAR entry (O2), structured enrichment for arm C (O3), the GitHub proposals that are factually appropriate and your role on each (O4, at least one; fewer than six is fine), the ProRez entry (O5), catalogue skills (O6).");
  P(`3. **Output ceiling.** Set to ${PLANNING_CEILINGS.outputTokens.toLocaleString("en-US")} for this run (a ceiling, not a target). Before EVERY call the ledger checks that this call plus every planned step not yet sent still fits (attempts, input estimate, typical output), so an early call cannot starve a later arm; the Codex CLI has no max-output flag, so a single call can still overshoot by its own size.`);
  P("4. **Conditional attempts.** Primary 7 + at most 3 reserved. Default policy: none are sent; you approve a named step after seeing the deterministic validation of the primary results.");
  P("5. **Wall time.** Pilot calls took 37–104 s each; expect roughly 10–15 minutes for seven calls plus about 2 minutes of local rendering. Run when you can leave the Codex CLI signed in.", "");
  P("## Run procedure (after approval)", "", "```", "export PROREZ_CODEX_BIN=<native codex.exe> PROREZ_STUDIO_CODEX_MODEL=gpt-6.2-sol PROREZ_STUDIO_CODEX_EFFORT=medium PROREZ_STUDIO_FALLBACK=none", "export M16J_DATABASE_URL=<frozen local snapshot> PROREZ_M16J_APPROVED=<plan hash>", "node node_modules/tsx/dist/cli.mjs scripts/m16j-benchmark.ts run --job <real posting .md>", "```", "", "Refusals before any call: wrong or missing approval hash; synthetic job; no approved structured enrichment (arm C would equal B); no approved GitHub-derived item (arm D would equal C; any number from 1 up is accepted); a broken C-versus-D invariant; a non-local database; a provider other than codex / gpt-6.2-sol / medium; `OPENAI_API_KEY` present. Per-attempt records (tokens, cached input, reasoning, latency, served model) are written after every call; a deterministic failure (schema, auth, model) stops the run.", "");
  mkdirSync(OUT, { recursive: true });
  writeFileSync(`${OUT}/M16J1_PLAN.md`, L.join("\n") + "\n");
  writeFileSync(`${OUT}/plan.json`, JSON.stringify({ hash, provisional: i.provisional, rows, cond, primary, invariants: inv, githubItems: i.githubItems }, null, 1));
  console.log(L.join("\n").slice(0, 6000));
}

// ---------------------------------------------------------------------------
// rehearse (0 calls)
// ---------------------------------------------------------------------------

async function renderPdf(content: ResumeContent, renderer: PdfRenderer): Promise<Uint8Array> {
  const blocks = resumeBlocks(content, { technologies: toFormat(layout).technologies });
  const fonts = await inlineFonts(toFormat(layout).template);
  return renderer.render(blocksToHtml(blocks, { title: documentTitle(content.header.name, "resume", "Company"), kind: "resume", format: toFormat(layout), fonts }));
}

async function rehearse() {
  const i = await planInputs();
  const shared = await createChromiumRenderer();
  const renderer = async (): Promise<PdfRenderer> => ({ render: (h) => shared.render(h), measure: (h) => shared.measure!(h), close: async () => undefined });
  const dir = `${OUT}/private/rehearsal`; mkdirSync(`${dir}/packets`, { recursive: true }); mkdirSync(`${dir}/key`, { recursive: true });
  const got: { arm: ArmId; content: ResumeContent; diag: ReturnType<typeof diagnoseArm>; ats: number | null }[] = [];
  try {
    for (const arm of ["B", "C", "D"] as const) {
      const ev = i.arms[arm];
      const r = await runComposition({ evidence: ev, job: i.job, layout, pageLimit: 1, atsContext: null, bankSource: "master", renderer, now: NOW });
      if (!r.ok) { console.log(arm, "FAILED", r.error); continue; }
      const d = diagnoseArm({ arm, evidence: ev, content: r.content, pages: r.pages.final, fill: r.pages.fill, composition: { status: r.diagnostics.status.primary, chosen: r.diagnostics.search.chosen, candidates: r.bank.candidates.length, rejected: r.bank.rejected.length, bankCached: r.diagnostics.bank.cached, bankSource: r.diagnostics.bank.source, omitted: r.diagnostics.omitted } });
      const ats = atsCompatibility({ content: r.content, documentHash: contentHash(r.content), job: i.job, evidence: ev, file: r.rendered?.measurement ?? null });
      got.push({ arm, content: r.content, diag: d, ats: ats.score });
    }
    const { packets, key } = blindPackets(got.map((g) => ({ arm: g.arm, content: g.content })), "rehearsal");
    for (const p of packets) {
      const arm = key[p.code]; const g = got.find((x) => x.arm === arm)!;
      const leaks = leaksIn(p.text); if (leaks.length) throw new Error(`packet ${p.code} leaks: ${leaks.join(", ")}`);
      const file = `packet-${p.code.replace(/\D+/g, "")}`;
      writeFileSync(`${dir}/packets/${file}.md`, p.text);
      writeFileSync(`${dir}/packets/${file}.pdf`, await renderPdf(g.content, shared));
    }
    writeFileSync(`${dir}/packets/REVIEW_FORM.md`, reviewForm(packets.map((p) => p.code)));
    writeFileSync(`${dir}/key/blind-key.json`, JSON.stringify({ NOTE: "Do not open until all review forms are complete.", key }, null, 1));
    writeFileSync(`${dir}/diagnostics.json`, JSON.stringify(got.map((g) => g.diag), null, 1));
    writeFileSync(`${dir}/ats.json`, JSON.stringify(got.map((g) => ({ arm: g.arm, atsCompatibilityV1: g.ats })), null, 1));
    writeFileSync(`${dir}/README.md`, `# REHEARSAL (not benchmark evidence)\n\nArms B, C, D run with the **master-sentence bank** (0 model calls, no writer) on a ${i.real ? "real" : "SYNTHETIC PROXY"} posting and a reconstructed record, to exercise packets, key separation, diagnostics and rendering. Arm A needs a model and was not run. C equals B (no approved structured enrichment). Do not read quality conclusions from these files.\n\n| arm | pages | fill | bullets | ATS v1 | provenance (legacy / structured / github) |\n|---|---|---|---|---|---|\n${got.map((g) => `| ${g.arm} | ${g.diag.pages} | ${g.diag.fill} | ${g.diag.provenance.byBullet.length} | ${g.ats} | ${g.diag.provenance.legacy} / ${g.diag.provenance.structuredEnriched} / ${g.diag.provenance.githubDerived} |`).join("\n")}\n`);
    writeFileSync(`${OUT}/REHEARSAL.md`, readFileSync(`${dir}/README.md`, "utf8").replace("# REHEARSAL (not benchmark evidence)", "# REHEARSAL (not benchmark evidence; packets and PDFs are in private/, git-ignored because they contain contact details)"));
    console.log(readFileSync(`${dir}/README.md`, "utf8"));
    const blk = got.map((g) => `${g.arm}: blocking=${blocking(guardResume(g.content, i.arms[g.arm])).length} text=${resumeText(g.content).length}c`).join("; "); console.log(blk);
  } finally { await shared.close(); }
}

// ---------------------------------------------------------------------------
// run (LIVE, guarded)
// ---------------------------------------------------------------------------

const DETERMINISTIC = /invalid[_ ]json[_ ]schema|invalid[_ ]request|unsupported|unknown model|model.*(not found|does not exist|not available)|could not start|ENOENT|EINVAL|log ?in|unauthori[sz]ed|\b40[0134]\b/i;

async function run() {
  if (!process.env.PROREZ_M16J_APPROVED) die("PROREZ_M16J_APPROVED is not set. The owner has not approved a live run.");
  if (process.env.OPENAI_API_KEY) die("OPENAI_API_KEY is set: paid API billing must not be reachable. Unset it.");
  if ((process.env.PROREZ_STUDIO_FALLBACK ?? "") !== "none") die("PROREZ_STUDIO_FALLBACK must be 'none'.");
  const i = await runInputs();
  if (process.env.PROREZ_M16J_APPROVED !== planHash(i)) die(`approval hash does not match the current plan (${planHash(i)}): evidence, job, configuration or ceilings changed since approval.`);
  if (!i.structuredItems) die("no approved structured enrichment: arm C would be identical to arm B.");
  if (i.githubItems < 1) die("no approved GitHub-derived item: arm D would be identical to arm C. Approve as many as are factually appropriate (one is enough to run; fewer than five is a smaller effect to detect, not an error).");
  const inv = verifyArmInvariants(i.arms); if (inv.length) die(`experimental design violated: ${inv.join("; ")}`);
  const { ats, writer } = choices();
  if (ats.provider !== "codex" || ats.model !== FIXED.model || ats.effort !== FIXED.effort || writer.provider !== "codex" || writer.model !== FIXED.model || writer.effort !== FIXED.effort) die(`model configuration is not ${FIXED.provider}/${FIXED.model}/${FIXED.effort} (ats ${ats.label}, writer ${writer.label}).`);
  const stamp = new Date().toISOString().replace(/[:.]/g, "-"); const dir = `${OUT}/private/runs/${stamp}`; mkdirSync(`${dir}/packets`, { recursive: true }); mkdirSync(`${dir}/key`, { recursive: true });
  const cap = await capture(i);
  const runPlan: readonly PlannedStep[] = PLAN.map((p) => ({ ...p, reserve: { input: codexInputTokens(cap[p.id].chars), output: outputEstimate(p.id, cap[p.id]).typical } }));
  const ledger = new RunLedger({ plan: runPlan, approvedExtra: JSON.parse(process.env.PROREZ_M16J_EXTRA ?? "{}") });
  const make = defaultMakeProvider();
  const step = (id: string, choice: typeof ats) => guardedStep(make(choice), ledger, id);
  const save = () => writeFileSync(`${dir}/attempts.json`, JSON.stringify({ planHash: planHash(i), job: { title: i.job.title, hash: i.job.hash }, attempts: ledger.attempts }, null, 1));
  const halted = () => ledger.attempts.some((a) => !a.refused && !a.ok && DETERMINISTIC.test(a.error ?? ""));
  const shared = await createChromiumRenderer();
  const renderer = async (): Promise<PdfRenderer> => ({ render: (h) => shared.render(h), measure: (h) => shared.measure!(h), close: async () => undefined });
  const ctx: Record<string, AtsContext | null> = {};
  const results: Partial<Record<ArmId, { content: ResumeContent; pages: number | null; fill: number | null; composition?: Parameters<typeof diagnoseArm>[0]["composition"] }>> = {};
  try {
    for (const [id, ev] of [["ats:legacy", i.arms.A], ["ats:C", i.arms.C], ["ats:D", i.arms.D]] as const) {
      if (halted()) break;
      const r = await runAtsContext({ provider: step(id, ats), choice: ats, userId: i.userId, evidence: ev, job: i.job, now: NOW });
      ctx[id] = r.ok ? r.context : null; save();
    }
    const cOf = { A: ctx["ats:legacy"], B: ctx["ats:legacy"], C: ctx["ats:C"], D: ctx["ats:D"] } as const;
    if (!halted() && cOf.A) {
      const a = await runFreshGeneration({ evidence: i.arms.A, job: i.job, mode: "professional", choice: writer, makeProvider: () => step("A:generate", writer), template: layout, pageLimit: 1, renderer, atsContext: cOf.A });
      if (a.ok) results.A = { content: a.content, pages: null, fill: null }; save();
    }
    for (const arm of ["B", "C", "D"] as const) {
      if (halted() || !cOf[arm]) continue;
      const r = await runComposition({ evidence: i.arms[arm], job: i.job, layout, pageLimit: 1, atsContext: cOf[arm], bankSource: "ai", provider: step(`${arm}:writer`, writer), providerMeta: { provider: FIXED.provider, model: FIXED.model, effort: FIXED.effort }, renderer, bankStore: null, now: NOW });
      if (r.ok) results[arm] = { content: r.content, pages: r.pages.final, fill: r.pages.fill, composition: { status: r.diagnostics.status.primary, chosen: r.diagnostics.search.chosen, candidates: r.bank.candidates.length, rejected: r.bank.rejected.length, bankCached: r.diagnostics.bank.cached, bankSource: r.diagnostics.bank.source, omitted: r.diagnostics.omitted } };
      save();
    }
    const present = ARM_IDS.filter((a) => results[a]);
    const { packets, key } = blindPackets(present.map((a) => ({ arm: a, content: results[a]!.content })), stamp);
    const ats1: Record<string, number | null> = {}; const diags = [];
    for (const a of present) {
      const rr = await renderAndMeasure(results[a]!.content, layout, shared, i.job.company).catch(() => null);
      const att = ledger.attempts.filter((x) => x.step.startsWith(`${a}:`) || (a === "A" || a === "B" ? x.step === "ats:legacy" : x.step === `ats:${a}`));
      diags.push({ ...diagnoseArm({ arm: a, evidence: i.arms[a], content: results[a]!.content, pages: rr?.pages ?? results[a]!.pages, fill: rr?.layout?.lastPageUtilization ?? results[a]!.fill, composition: results[a]!.composition ?? null, attempts: att }), deterministicGates: { blockingFactIssues: blocking(guardResume(results[a]!.content, i.arms[a])).length, pages: rr?.pages ?? null, renderChecksFailed: rr?.measurement.checks.filter((c) => c.status === "fail").map((c) => c.label) ?? null } });
      ats1[a] = atsCompatibility({ content: results[a]!.content, documentHash: contentHash(results[a]!.content), job: i.job, evidence: i.arms[a], file: rr?.measurement ?? null }).score;
    }
    for (const p of packets) {
      const leaks = leaksIn(p.text); if (leaks.length) throw new Error(`packet ${p.code} leaks: ${leaks.join(", ")}`);
      const f = `packet-${p.code.replace(/\D+/g, "")}`; writeFileSync(`${dir}/packets/${f}.md`, p.text); writeFileSync(`${dir}/packets/${f}.pdf`, await renderPdf(results[key[p.code]]!.content, shared));
    }
    writeFileSync(`${dir}/packets/REVIEW_FORM.md`, reviewForm(packets.map((p) => p.code)));
    writeFileSync(`${dir}/key/blind-key.json`, JSON.stringify({ NOTE: "Do not open until all review forms are complete.", key }, null, 1));
    writeFileSync(`${dir}/diagnostics.json`, JSON.stringify(diags, null, 1)); writeFileSync(`${dir}/ats.json`, JSON.stringify(ats1, null, 1)); save();
    console.log(JSON.stringify({ dir, sent: ledger.sent, refused: ledger.attempts.filter((a) => a.refused).map((a) => `${a.step}: ${a.error}`), input: ledger.inputSpent, output: ledger.outputSpent }, null, 1));
  } finally { await shared.close(); save(); }
}

(MODE === "plan" ? plan() : MODE === "rehearse" ? rehearse() : run()).catch((e) => { console.error(e instanceof Error ? e.stack : e); process.exit(1); });
