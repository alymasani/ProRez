/**
 * M17 S10: critique validation (plan §4). Logic: lib/benchmark/critique-compare.ts (tested offline).
 *
 *   plan [stage2]        0 calls. Stage 1 (default) or Stage 2 requests: exact hashes (the separate HM request depends on the
 *                        ATS output: floor hash + size bound), per-call caps, estimates, approval hash → docs/m17/CRITIQUE_STAGE{1,2}_PLAN.{md,json}.
 *   run                  LIVE, Stage 1 only. Refuses unless PROREZ_CRITIQUE_APPROVED = the current approval hash,
 *                        PROREZ_STUDIO_FALLBACK=none and no OPENAI_API_KEY. One attempt per step; no retry, repair or fallback.
 *   replay <out dir>     0 calls. Rebuilds both arms from the journal; anything not journaled is refused, never sent.
 *   ledger <out dir>     0 calls. Mechanical comparison + a draft findings ledger for the owner to confirm.
 *   plan stage1b         0 calls. The corrected two-call separate validation (exact hashes for both calls) → docs/m17/CRITIQUE_STAGE1B_PLAN.{md,json}.
 *   run stage1b          LIVE, same refusals as `run`, under the Stage 1b approval hash.
 *   plan acceptance      → docs/m17/CRITIQUE_ACCEPTANCE_PLAN.{json,md} (cross-role acceptance, separate critique; 0 calls)
 *   run acceptance       → the 4 approved acceptance calls (only with PROREZ_CRITIQUE_APPROVED = the plan's hash)
 *   replay-qualification <run dir>
 *                        → <dir>/replay-qualification.json: the saved separate-critique responses (Stage 1 or 1b) through
 *                          the qualification-v2 scorer (0 calls; saved artifacts are never overwritten)
 *   replay-corrections <Stage 1 dir>
 *                        0 calls. Re-runs the saved Stage 1 responses through today's validation, scoring and unification
 *                        → <dir>/replay-corrections.json (summarized in docs/m17/CRITIQUE_CORRECTIONS_RESULTS.md).
 *
 * Inputs: the cross-role documents (unchanged, same content hash) and the 63-unit expanded-eligibility snapshot from the LOCAL
 * prorez_affirm scratch database (read only). Never connects to production. Reference diagnoses are never sent to a model.
 */
import "dotenv/config";
import { createHash } from "node:crypto";
import { execSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "../lib/generated/prisma/client";
import { ACCEPTANCE_STEPS, alignRequirements, armSummary, runSeparate, captureHm, compareStage1, critiqueCeilings, CRITIQUE_CALL, planCritique, REFERENCE_EXPECTATIONS, replayProvider, runStage1, runStage1b, STAGE1_STEPS, STAGE1B_STEPS, STAGE2_STEPS, type ArmOutcome, type CritiqueDoc, type CritiqueEnv, type PlannedCritique, type Req } from "../lib/benchmark/critique-compare";
import { cappedStep } from "../lib/benchmark/cross-role";
import { FIXED, guardedStep, journaledStep, ResponseJournal, RunLedger, sha256, writeAtomic } from "../lib/benchmark/m16j";
import { ATS_CONTEXT_RUBRIC_V2, HIRING_RUBRIC_V3, intelConfigFromEnv, QUALIFICATION_RUBRIC, modelFor, PROMPT_VERSIONS_V3, type ModelChoice } from "../lib/intelligence/config";
import { runAtsContext } from "../lib/intelligence/ats-context";
import { applyEligibility } from "../lib/intelligence/eligibility";
import { defaultMakeProvider } from "../lib/intelligence/pipeline";
import { loadProfileRows } from "../lib/profile/load";
import { applyProjection, projectStructured } from "../lib/profile/projection";
import { contentHash, type ResumeContent } from "../lib/studio/content";
import { defaultFormat } from "../lib/studio/format";
import { loadEvidence, type Evidence } from "../lib/studio/master";
import { createChromiumRenderer, type PdfRenderer } from "../lib/studio/pdf";
import type { JobContext } from "../lib/studio/proposals";
import type { GenerateRequest, GenerateResult, StudioProvider } from "../lib/studio/providers";
import { jobHash } from "../lib/studio/service";
import { overallScoreV2 } from "../lib/intelligence/scoring";
import { applyRecommendations } from "../lib/intelligence/operations";
import { guardResume } from "../lib/studio/facts";

const [MODE, ARG] = process.argv.slice(2);
const die = (m: string): never => { console.error(`REFUSED: ${m}`); process.exit(3); };
if (!["plan", "run", "replay", "ledger", "replay-corrections", "replay-qualification"].includes(MODE ?? "")) die("usage: critique-compare.ts plan [stage2|stage1b|acceptance] | run [stage1b|acceptance] | replay <out dir> | ledger <out dir> | replay-corrections <Stage 1 dir> | replay-qualification <run dir>");
if (["replay", "ledger", "replay-corrections", "replay-qualification"].includes(MODE!) && (!ARG || !existsSync(path.join(ARG, "manifest.json")))) die(`${MODE} needs a critique run directory`);
type Stage = 1 | 2 | "1b" | "acc";
const STEPS: Record<string, readonly import("../lib/benchmark/critique-compare").CritiqueStep[]> = { "1": STAGE1_STEPS, "2": STAGE2_STEPS, "1b": STAGE1B_STEPS, acc: ACCEPTANCE_STEPS };
const URL = process.env.AFFIRM_DATABASE_URL ?? "postgresql://prorez@127.0.0.1:5433/prorez_affirm";
if (!/@(127\.0\.0\.1|localhost):\d+\/prorez_affirm$/.test(URL)) die("AFFIRM_DATABASE_URL must be the local prorez_affirm scratch database.");
const OWNER = "00000000-0000-0000-0000-000000000001";
const PRIV = "docs/m16/m16j/private/affirm";
const CROSS = `${PRIV}/cross/2026-12-09T08-44-32-166Z`;
const NOW = new Date("2026-12-09T00:00:00Z");
const ID = { provider: FIXED.provider, model: FIXED.model, effort: FIXED.effort };
const DOCS = {
  affirm_v2: { posting: `${PRIV}/postings/affirm.json`, content: `${CROSS}/affirm/v2/content.json` },
  embedded_lean: { posting: `${PRIV}/postings/embedded.json`, content: `${CROSS}/embedded/lean/content.json` },
  mldata_lean: { posting: `${PRIV}/postings/mldata.json`, content: `${CROSS}/mldata/lean/content.json` },
} as const;
/** Calibration of the Codex input estimator (measured / estimated on the last four calls; see cross-role.ts). */
const CALIBRATION = 0.89;
const json = <T>(f: string): T => JSON.parse(readFileSync(f, "utf8")) as T;
const n = (x: number) => x.toLocaleString("en-US");

function loadJob(file: string): JobContext {
  const j = json<Record<string, any>>(file); // eslint-disable-line @typescript-eslint/no-explicit-any
  const description = j.description ?? j.summary ?? "";
  const hash = jobHash({ title: j.title, company: j.company, description, responsibilities: j.responsibilities, qualifications: j.qualifications });
  return { id: j.id, title: j.title, company: j.company, description, responsibilities: j.responsibilities, qualifications: j.qualifications, postingUrl: j.posting_url ?? null, hash,
    locations: (j.locations ?? []).map((l: { city?: string; province?: string; arrangement?: string }) => [l.city, l.province, l.arrangement].filter(Boolean).join(" ")).join("; ") };
}
function choice(): ModelChoice {
  const c = modelFor("professional", intelConfigFromEnv(), "hiringReview");
  return { ...c, provider: "codex", model: FIXED.model, effort: FIXED.effort, label: `${FIXED.model} (${FIXED.effort})` };
}
async function inputs(renderer: CritiqueEnv["renderer"]) {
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
  if (policy.inventory.eligible !== 63) checks.push(`expected 63 eligible units, got ${policy.inventory.eligible}`);
  const docs = Object.fromEntries(Object.entries(DOCS).map(([k, f]) => [k, { key: k, job: loadJob(f.posting), content: json<ResumeContent>(f.content) } satisfies CritiqueDoc])) as Record<keyof typeof DOCS, CritiqueDoc>;
  const env: CritiqueEnv = { evidence: policy.evidence, userId: OWNER, layout: defaultFormat("classic"), now: NOW, choice: choice(), id: ID, renderer };
  return { C, env, docs, checks };
}
type Inputs = Awaited<ReturnType<typeof inputs>>;

/** Every file that shapes a critique request or its validation. */
function implFingerprint() {
  const files = [
    "lib/benchmark/critique-compare.ts", "lib/benchmark/cross-role.ts", "lib/benchmark/m16j.ts", "scripts/critique-compare.ts",
    "lib/intelligence/ats-context.ts", "lib/intelligence/ats-engine.ts", "lib/intelligence/config.ts", "lib/intelligence/eligibility.ts", "lib/intelligence/evidence.ts",
    "lib/intelligence/job.ts", "lib/intelligence/pipeline.ts", "lib/intelligence/prompts.ts", "lib/intelligence/qualification.ts", "lib/intelligence/raw-journal.ts", "lib/intelligence/requirement-terms.ts",
    "lib/intelligence/review.ts", "lib/intelligence/scoring.ts", "lib/studio/facts.ts", "lib/profile/attribution.ts", "lib/studio/render.ts", "lib/studio/format.ts",
  ].sort();
  const per = Object.fromEntries(files.map((f) => [f, createHash("sha256").update(readFileSync(f, "utf8").split("\r").join("")).digest("hex").slice(0, 16)]));
  let gitHead = "unknown"; try { gitHead = execSync("git rev-parse --short HEAD", { encoding: "utf8" }).trim(); } catch { /* not a checkout */ }
  return { fingerprint: sha256(JSON.stringify(per)).slice(0, 16), files: per, gitHead };
}
function approvalHash(i: Inputs, stage: Stage, reqs: PlannedCritique[]) {
  const used = [...new Set(reqs.map((r) => r.doc))] as (keyof typeof DOCS)[];
  return sha256(JSON.stringify({
    stage, steps: reqs.map((r) => [r.id, r.hash ?? `bound:${r.floorHash}:${r.chars}`, r.cap, r.reserve]), ceilings: critiqueCeilings(reqs), model: ID, policy: "expanded",
    engine: { review: PROMPT_VERSIONS_V3.hiringReview, hiringRubric: HIRING_RUBRIC_V3.id, ats: PROMPT_VERSIONS_V3.atsContext, atsRubric: ATS_CONTEXT_RUBRIC_V2.id, ...(stage === "acc" ? { qualification: QUALIFICATION_RUBRIC.id } : {}), critique: PROMPT_VERSIONS_V3.critique }, impl: implFingerprint().fingerprint,
    snapshot: contentHash(i.C), eligible: contentHash(i.env.evidence), docs: used.map((k) => [k, contentHash(i.docs[k].content), i.docs[k].job.hash]),
  })).slice(0, 16);
}

async function plan(stage: Stage) {
  const renderer = await createChromiumRenderer();
  try {
    const i = await inputs(shared(renderer));
    const reqs = await planCritique(i.env, i.docs, STEPS[String(stage)]);
    const hash = approvalHash(i, stage, reqs), impl = implFingerprint(), ceil = critiqueCeilings(reqs);
    const estIn = reqs.reduce((a, r) => a + r.est, 0), reserveOut = reqs.reduce((a, r) => a + r.reserve, 0);
    const lat = reqs.reduce((a, r) => [a[0] + CRITIQUE_CALL[r.kind].latency[0], a[1] + CRITIQUE_CALL[r.kind].latency[1]], [0, 0]);
    const over = reqs.filter((r) => r.est > r.cap.input).map((r) => r.id);
    // Stage 1b: the HM request must not depend on call 1. Check it with a REAL context (the saved Stage 1 ATS output, replayed, 0 calls).
    let independence: { checked: boolean; same: boolean | null; source: string | null } = { checked: false, same: null, source: null };
    if (stage === "1b" || stage === "acc") {
      // Acceptance: no context exists yet for these postings; the saved Affirm Stage 1b context stands in. The HM request
      // must ignore any context, so identical hashes show independence (a context-dependent request would differ).
      const src = stage === "1b" ? "s1_ats" : "s1b_ats";
      const root = `${PRIV}/critique`;
      const dirs = existsSync(root) ? readdirSync(root).sort() : [];
      for (const d of dirs.reverse()) {
        const raw = new ResponseJournal(path.join(root, d, "responses")).entries().find((e) => e.step === src && e.ok && e.raw)?.raw;
        if (!raw) continue;
        const ctx = await runAtsContext({ provider: replayProvider({ [src]: raw }, () => src, []), choice: i.env.choice, userId: i.env.userId, evidence: i.env.evidence, job: i.docs.affirm_v2.job, now: NOW, ats: "v2" });
        if (!ctx.ok) break;
        const hms = reqs.filter((r) => r.kind === "hm_review");
        const same = await Promise.all(hms.map(async (hm) => (await captureHm(i.env, i.docs[hm.doc as keyof typeof DOCS], ctx.context)).hash === hm.hash));
        independence = { checked: true, same: same.every(Boolean), source: `${d} ${src} (replayed)` };
        break;
      }
      if (independence.checked && !independence.same) over.push("HM request depends on the ATS context");
    }
    const name = stage === "1b" || stage === "acc"
      ? { ats_context: `Corrected ATS interpretation (${PROMPT_VERSIONS_V3.atsContext})`, hm_review: `Independent HM review (${PROMPT_VERSIONS_V3.hiringReview}; no ATS statuses)`, combined: "—" } as const
      : { ats_context: "Separate: ATS context v2", hm_review: "Separate: HM review v3 (with call 1's statuses)", combined: "Combined critique (ATS block included)" } as const;
    const J = { stage, approvalHash: hash, implementation: impl, model: ID, policy: "expanded", steps: reqs, ceilings: ceil,
      expected: { inputEstimate: estIn, inputCalibrated: Math.round(estIn * CALIBRATION), outputReserved: reserveOut }, latencySeconds: lat, checks: i.checks, overCap: over, ...(stage === "1b" || stage === "acc" ? { hmIndependence: independence } : {}),
      documents: Object.fromEntries([...new Set(reqs.map((r) => r.doc))].map((k) => [k, { content: contentHash(i.docs[k as keyof typeof DOCS].content), job: i.docs[k as keyof typeof DOCS].job.hash, company: i.docs[k as keyof typeof DOCS].job.company, title: i.docs[k as keyof typeof DOCS].job.title }])) };
    const base = stage === "acc" ? "docs/m17/CRITIQUE_ACCEPTANCE_PLAN" : `docs/m17/CRITIQUE_STAGE${String(stage).toUpperCase()}_PLAN`;
    writeAtomic(`${base}.json`, JSON.stringify(J, null, 1));
    const L = [
      stage === "acc" ? "# Critique cross-role acceptance (separate critique, qualification-v2): execution plan (prepared; 0 calls; NOT approved)" : `# Critique validation, Stage ${stage}: execution plan (prepared; 0 calls; NOT approved)`, "",
      `Approval hash **\`${hash}\`** · implementation \`${impl.fingerprint}\` (git ${impl.gitHead} plus uncommitted changes) · ${ID.provider} ${ID.model} (${ID.effort}).`, "",
      i.checks.length ? `**CHECKS FAILED:** ${i.checks.join("; ")}` : "Checks: pass (master snapshot and eligible evidence identical to the cross-role run; 63 eligible units).", "",
      "| Step | Request | Hash | Prompt chars | Est. input | Cap in / out | Output reserve |", "|---|---|---|---|---|---|---|",
      ...reqs.map((r) => `| ${r.id} | ${name[r.kind]} · ${r.doc} | ${r.hash ? `\`${r.hash}\`` : `run-time; floor \`${r.floorHash}\` + bound`} | ${n(r.chars)} | ${n(r.est)} | ${n(r.cap.input)} / ${n(r.cap.output)} | ${n(r.reserve)} |`), "",
      `**Budget.** ${ceil.providerAttempts} calls, 1 attempt each, no retry/repair/fallback. Ceilings (sum of per-call caps): ${n(ceil.inputTokens)} input, ${n(ceil.outputTokens)} output incl. reasoning. Estimated input ${n(estIn)}; calibrated ×${CALIBRATION} ≈ ${n(Math.round(estIn * CALIBRATION))}. Output reserved ${n(reserveOut)}.`,
      `**Latency.** Sequential, about ${Math.round(lat[0] / 60)}–${Math.round(lat[1] / 60)} min.`,
      stage === 1 ? "**s1_hm** contains call 1's requirement statuses, so its exact hash exists only after call 1. The plan fixes its system text, rubric, document, evidence and a size bound (floor + 14 findings + 24 requirement lines); the run recomputes the exact request and refuses it above the bound or the cap." : "",
      over.length ? `**Over cap: ${over.join(", ")}.**` : "Every request is under its per-call input cap.", "",
      stage === "1b" || stage === "acc" ? `**HM independence (0 calls):** ${independence.checked ? `request hash with a real ATS context (${independence.source}) ${independence.same ? "is identical to" : "DIFFERS from"} the planned hash.` : "not checked (no saved Stage 1 ATS output)."}` : "",
      stage === "acc" ? "Both HM requests carry no ATS output (no statuses, scores or keywords): exact now; the run refuses any HM request whose recomputed hash differs. Each ATS context is used afterwards, by code only." : "",
      stage === "1b" ? "**s1b_hm** no longer contains call 1's output (no requirement statuses, scores or keywords), so its exact hash is fixed now; the run refuses it if the recomputed request differs. Call 1's context is used afterwards, by code only." : "",
      stage === 1 ? "Run (from `apps/web`, only after approval): `PROREZ_STUDIO_FALLBACK=none PROREZ_CRITIQUE_APPROVED=<hash> node node_modules/tsx/dist/cli.mjs scripts/critique-compare.ts run`"
        : stage === "1b" ? "Run (from `apps/web`, only after approval): `PROREZ_STUDIO_FALLBACK=none PROREZ_CRITIQUE_APPROVED=<hash> node node_modules/tsx/dist/cli.mjs scripts/critique-compare.ts run stage1b`"
        : stage === "acc" ? "Run (from `apps/web`, only after approval): `PROREZ_STUDIO_FALLBACK=none PROREZ_CRITIQUE_APPROVED=<hash> node node_modules/tsx/dist/cli.mjs scripts/critique-compare.ts run acceptance`"
        : "Stage 2 runs only if Stage 1 passes, under its own approval.", "",
    ];
    writeAtomic(`${base}.md`, L.filter((x, k) => x !== "" || L[k - 1] !== "").join("\n"));
    console.log(L.join("\n"));
  } finally { await renderer.close(); }
}

/**
 * One Chromium for the whole run. measurePages closes the renderer it is given after each use, so hand out a handle whose
 * close is a no-op (before 2026-12-09 every render after the first failed and fell back to the layout estimate).
 */
const shared = (r: PdfRenderer) => () => Promise.resolve<PdfRenderer>({ render: (h) => r.render(h), ...(r.measure ? { measure: (h: string) => r.measure!(h) } : {}), close: async () => undefined });

function markedStep(inner: StudioProvider, dir: string, step: string): StudioProvider {
  return { name: inner.name, model: inner.model, async generate<T>(req: GenerateRequest<T>): Promise<GenerateResult<T>> {
    writeAtomic(path.join(dir, "sent", `${step}.json`), JSON.stringify({ step, at: new Date().toISOString() }));
    return inner.generate(req);
  } };
}
const save = (dir: string, a: ArmOutcome) => writeAtomic(path.join(dir, `${a.arm}.json`), JSON.stringify(a, null, 1));

async function execute(mode: "run" | "replay", stage: 1 | "1b" | "acc") {
  const live = mode === "run";
  if (live) {
    if (!process.env.PROREZ_CRITIQUE_APPROVED) die("PROREZ_CRITIQUE_APPROVED is not set.");
    if (process.env.OPENAI_API_KEY) die("OPENAI_API_KEY is set: paid API billing must not be reachable.");
    if ((process.env.PROREZ_STUDIO_FALLBACK ?? "") !== "none") die("PROREZ_STUDIO_FALLBACK must be 'none'.");
  }
  const renderer = await createChromiumRenderer();
  try {
    const i = await inputs(shared(renderer));
    if (i.checks.length) die(`checks failed: ${i.checks.join("; ")}`);
    const reqs = await planCritique(i.env, i.docs, STEPS[String(stage)]);
    const hash = approvalHash(i, stage, reqs);
    if (live && process.env.PROREZ_CRITIQUE_APPROVED !== hash) die(`approval does not match the current plan (${hash}).`);
    if (reqs.some((r) => r.est > r.cap.input)) die("a request is over its per-call input cap");
    const dir = live ? `${PRIV}/critique/${new Date().toISOString().replace(/[:.]/g, "-")}` : ARG!;
    if (!live && json<{ approvalHash: string }>(path.join(dir, "manifest.json")).approvalHash !== hash) die("this run directory belongs to a different plan.");
    if (live) writeAtomic(`${dir}/manifest.json`, JSON.stringify({ stage, approvalHash: hash, implementation: implFingerprint(), model: ID, steps: reqs, ceilings: critiqueCeilings(reqs), startedAt: new Date().toISOString() }, null, 1));
    const journal = new ResponseJournal(path.join(dir, "responses"));
    const ledger = new RunLedger({ plan: reqs.map((r) => ({ id: r.id, arm: "shared" as const, kind: "ats_context" as const, attempts: 1 as const, note: r.kind, reserve: { input: r.est, output: r.reserve } })), ceilings: critiqueCeilings(reqs) });
    const refusals: string[] = [];
    const sent = existsSync(path.join(dir, "sent")) ? readdirSync(path.join(dir, "sent")).map((f) => f.replace(/\.json$/, "")) : [];
    for (const s of sent) ledger.note(s); // never a second attempt
    const providerFor = (step: string) => {
      const r = reqs.find((x) => x.id === step)!;
      const inner = live ? markedStep(guardedStep(defaultMakeProvider()(i.env.choice), ledger, step), dir, step) : null;
      return journaledStep(inner ? cappedStep(inner, step, r.cap.input, refusals) : null, journal, step, ID);
    };
    let out: { separate: ArmOutcome; combined: ArmOutcome | null };
    if (stage === "acc") {
      const exactly = (id: string) => (exact: { hash: string }) => { const r = reqs.find((x) => x.id === id)!; return exact.hash !== r.hash ? `exact request ${exact.hash.slice(0, 12)} differs from the approved ${r.hash!.slice(0, 12)}; not sent` : null; };
      const res: Record<string, ArmOutcome> = {};
      for (const [doc, key] of [["embedded_lean", "embedded"], ["mldata_lean", "mldata"]] as const) {
        res[doc] = await runSeparate(i.env, i.docs[doc], providerFor, { ats: `acc_${key}_ats`, hm: `acc_${key}_hm` }, { beforeHm: exactly(`acc_${key}_hm`) });
        writeAtomic(path.join(dir, `separate-${doc}.json`), JSON.stringify(res[doc], null, 1));
      }
      writeAtomic(path.join(dir, `attempts-${mode}-${Date.now()}.json`), JSON.stringify({ approvalHash: hash, attempts: ledger.attempts, refusals }, null, 1));
      console.log(JSON.stringify({ dir, sent: ledger.sent, input: ledger.inputSpent, output: ledger.outputSpent, refusals, results: Object.fromEntries(Object.entries(res).map(([k, a]) => [k, { ok: a.ok, error: a.error }])) }, null, 1));
      return;
    }
    if (stage === "1b") {
      const hm = reqs.find((r) => r.id === "s1b_hm")!;
      out = { separate: await runStage1b(i.env, i.docs.affirm_v2, providerFor, { beforeHm: (exact) => (exact.hash !== hm.hash ? `exact request ${exact.hash.slice(0, 12)} differs from the approved ${hm.hash!.slice(0, 12)}; not sent` : null) }), combined: null };
    } else {
      const hm = reqs.find((r) => r.id === "s1_hm")!;
      out = await runStage1(i.env, i.docs.affirm_v2, providerFor, { beforeHm: (exact) => (exact.chars > hm.chars ? `exact request (${n(exact.chars)} chars) exceeds the approved bound (${n(hm.chars)}); not sent` : null) });
    }
    save(dir, out.separate); if (out.combined) save(dir, out.combined);
    writeAtomic(path.join(dir, `attempts-${mode}-${Date.now()}.json`), JSON.stringify({ approvalHash: hash, attempts: ledger.attempts, refusals }, null, 1));
    console.log(JSON.stringify({ dir, sent: ledger.sent, input: ledger.inputSpent, output: ledger.outputSpent, refusals, separate: { ok: out.separate.ok, error: out.separate.error }, combined: out.combined ? { ok: out.combined.ok, error: out.combined.error } : null }, null, 1));
  } finally { await renderer.close(); }
}

/** 0 calls: mechanical comparison and the draft findings ledger (every finding and recommendation of both arms, unjudged). */
async function ledgerReport() {
  const s = json<ArmOutcome>(path.join(ARG!, "separate.json")), c = json<ArmOutcome>(path.join(ARG!, "combined.json"));
  const cmp = compareStage1(s, c);
  const items = (a: ArmOutcome) => [
    ...(a.result?.hiring.weaknesses ?? []).map((w) => ({ arm: a.arm, type: "weakness", severity: w.severity, text: w.point })),
    ...(a.result?.recommendations ?? []).map((r) => ({ arm: a.arm, type: "recommendation", severity: r.priority, text: r.title, class: r.class ?? null, evidenceStatus: r.evidenceStatus ?? null, applicable: r.autoApplicable })),
    ...(a.result?.gaps ?? []).map((g) => ({ arm: a.arm, type: "gap", severity: g.importance, text: g.text, status: g.status })),
  ].map((x) => ({ ...x, judgement: null as null | "valid" | "false_positive" | "duplicate", ownerSeverity: null as null | string }));
  writeAtomic(path.join(ARG!, "ledger.json"), JSON.stringify({ NOTE: "Draft: the owner marks each item valid, false_positive or duplicate and confirms severity.", reference: REFERENCE_EXPECTATIONS.affirm_v2, comparison: cmp, items: [...items(s), ...items(c)] }, null, 1));
  console.log(JSON.stringify(cmp, null, 1));
}

/**
 * 0 calls: the saved Stage 1 responses through today's validation, scoring, blocking rules and unification. Inputs must be
 * the same as Stage 1's (snapshot and eligible evidence checks); the saved reviews were written WITH ATS statuses, so this
 * measures the deterministic corrections only.
 */
async function replayCorrections() {
  const renderer = await createChromiumRenderer();
  try {
    const i = await inputs(shared(renderer));
    if (i.checks.length) die(`checks failed: ${i.checks.join("; ")}`);
    const journal = new ResponseJournal(path.join(ARG!, "responses"));
    const saved: Record<string, string> = {};
    for (const e of journal.entries()) if (e.raw && e.ok) saved[e.step] = e.raw;
    const notes: string[] = [];
    const out = await runStage1(i.env, i.docs.affirm_v2, (step) => replayProvider(saved, () => step, notes));
    const old = { separate: json<ArmOutcome>(path.join(ARG!, "separate.json")), combined: json<ArmOutcome>(path.join(ARG!, "combined.json")) };
    const reqs = (a: ArmOutcome) => ((a.result?.ats as unknown as { contextual?: { requirements?: Req[] } })?.contextual?.requirements ?? []);
    const R = {
      NOTE: "0 calls. Saved Stage 1 responses re-run through the corrected code. Reviews were written with ATS statuses (anchored): only deterministic corrections are measured.",
      notes: [...new Set(notes)],
      separate: { before: armSummary(old.separate), after: armSummary(out.separate) },
      combined: { before: armSummary(old.combined), after: armSummary(out.combined) },
      alignment: { before: alignRequirements(reqs(old.separate), reqs(old.combined)), after: alignRequirements(reqs(out.separate), reqs(out.combined)) },
    };
    writeAtomic(path.join(ARG!, "replay-corrections.json"), JSON.stringify(R, null, 1));
    console.log(JSON.stringify(R, null, 1));
  } finally { await renderer.close(); }
}

/**
 * 0 calls: the saved separate-critique responses of a Stage 1 or 1b run through today's qualification-v2 scorer, document
 * coverage, recommendation classification and fact guard. Writes <dir>/replay-qualification.json; never touches the saved
 * outcome files. Stage 1's HM review was written with ATS statuses: its recommendations are reported, not re-judged.
 */
async function replayQualification() {
  const renderer = await createChromiumRenderer();
  try {
    const i = await inputs(shared(renderer));
    if (i.checks.length) die(`checks failed: ${i.checks.join("; ")}`);
    const m = json<{ stage?: Stage }>(path.join(ARG!, "manifest.json"));
    const stage = m.stage ?? 1;
    const saved: Record<string, string> = {};
    for (const e of new ResponseJournal(path.join(ARG!, "responses")).entries()) if (e.raw && e.ok) saved[e.step] = e.raw;
    const runs: { doc: keyof typeof DOCS; steps: { ats: string; hm: string }; before: string; out: string }[] = stage === "acc"
      ? (["embedded", "mldata"] as const).map((k) => ({ doc: `${k}_lean` as keyof typeof DOCS, steps: { ats: `acc_${k}_ats`, hm: `acc_${k}_hm` }, before: `separate-${k}_lean.json`, out: `replay-qualification-${k}_lean.json` }))
      : [{ doc: "affirm_v2", steps: stage === "1b" ? { ats: "s1b_ats", hm: "s1b_hm" } : { ats: "s1_ats", hm: "s1_hm" }, before: "separate.json", out: "replay-qualification.json" }];
    for (const run of runs) {
      const notes: string[] = [];
      const d = i.docs[run.doc];
      const after = await runSeparate(i.env, d, (step) => replayProvider(saved, () => step, notes), run.steps);
      const res = after.result ?? die(`replay failed: ${after.error}`);
      const before = json<ArmOutcome>(path.join(ARG!, run.before));
      type Q = Req & { credit?: number; units?: { label: string; level: string | null; credit: number; constraint: boolean; shown: string[]; recordOnly: string[]; lost: string[]; note: string | null }[]; parts?: { shown: string[]; missing: string[] }; coverage?: { facets: string[]; shown: string[]; inRecordOnly: string[]; lostInRewrite: string[]; separateContexts: boolean } | null; explanation?: string };
      const reqsOf = (a: ArmOutcome) => (((a.result?.ats as unknown as { contextual?: { requirements?: Q[] } })?.contextual?.requirements) ?? []);
      const oldById = new Map(reqsOf(before).map((q) => [q.id, q]));
      const qual = res.qualification as unknown as Record<string, unknown>;
      // Safe application (0 calls): every applicable recommendation alone, and each replacement pair together, through
      // the same apply + fact-guard path the Studio action uses.
      const recs = res.recommendations ?? [];
      const baseIssues = new Set(guardResume(d.content, i.env.evidence).map((x) => x.id));
      const trial = (ids: string[]) => {
        const a = applyRecommendations(d.content, recs, ids, { strict: true });
        const added = a.ok ? guardResume(a.content, i.env.evidence).filter((x) => x.severity === "blocking" && !baseIssues.has(x.id)) : [];
        return { ids, titles: ids.map((id) => recs.find((r) => r.id === id)?.title), ok: a.ok, errors: a.errors, newBlocking: added.map((x) => `${x.location}: ${x.message}`) };
      };
      const application = [
        ...recs.filter((r) => r.autoApplicable).map((r) => trial([r.id])),
        ...recs.filter((r) => r.autoApplicable && r.dependsOn?.length).map((r) => trial([r.id, ...r.dependsOn])),
        ...(recs.filter((r) => r.autoApplicable).length > 1 ? [trial(recs.filter((r) => r.autoApplicable && !recs.some((o) => o.autoApplicable && o.conflictsWith.includes(r.id) && recs.indexOf(o) < recs.indexOf(r))).map((r) => r.id))] : []),
      ];
      const R = {
        NOTE: `0 calls. Saved responses (${run.steps.ats}, ${run.steps.hm}) through the ${QUALIFICATION_RUBRIC.id} scorer. Saved outcome files untouched.`,
        notes: [...new Set(notes)],
        rubric: QUALIFICATION_RUBRIC,
        before: { qualification: (before.result?.qualification as unknown as { score: number | null })?.score ?? null, risks: (before.result as unknown as { risks?: { label: string }[] })?.risks?.map((x) => x.label) ?? [] },
        after: { qualification: qual, overall: overallScoreV2(res.qualification, { score: res.hiring.score, state: "current" }, res.blocking), hiring: res.hiring.score, verdict: res.hiring.verdict, blocking: res.blocking, factual: res.factual, layout: { basis: res.layout.fillBasis, pages: res.layout.pages, fill: res.layout.fillOfLastPage } },
        requirements: reqsOf(after).map((q) => ({ id: q.id, text: q.text, category: q.category, status: q.status, assessment: q.assessment, credit: q.credit ?? null, parts: q.parts ?? null, units: q.units ?? [], coverage: q.coverage ?? null, explanation: q.explanation ?? null,
          old: oldById.has(q.id!) ? { status: oldById.get(q.id!)!.status, assessment: oldById.get(q.id!)!.assessment ?? null, credit: oldById.get(q.id!)!.credit ?? null } : null })),
        summary: armSummary(after),
        recommendations: recs.map((r) => ({ id: r.id, title: r.title, class: r.class ?? null, evidenceStatus: r.evidenceStatus ?? null, applicable: r.autoApplicable, guardIssues: r.guardIssues, tradeoffs: r.tradeoffs, conflictsWith: r.conflictsWith.map((c) => recs.find((x) => x.id === c)?.title ?? c), dependsOn: (r.dependsOn ?? []).map((c) => recs.find((x) => x.id === c)?.title ?? c), operations: r.operations })),
        application,
      };
      writeAtomic(path.join(ARG!, run.out), JSON.stringify(R, null, 1));
      console.log(JSON.stringify({ doc: run.doc, before: R.before.qualification, score: qual.score, unknownShare: qual.unknownShare, overall: R.after.overall.score, verdict: res.hiring.verdict?.status ?? null, blocking: R.summary.blocking, lostInRewrite: R.summary.lostInRewrite,
        recommendations: R.recommendations.map((r) => [r.title, r.class, r.applicable, r.conflictsWith.length, r.dependsOn]), application: application.map((a) => [a.titles.length, a.ok, a.newBlocking.length, a.errors.join(" ").slice(0, 120)]) }, null, 1));
    }
  } finally { await renderer.close(); }
}

const STAGE_ARG: Stage = ARG === "stage2" ? 2 : ARG === "stage1b" ? "1b" : ARG === "acceptance" ? "acc" : 1;
(MODE === "plan" ? plan(STAGE_ARG) : MODE === "ledger" ? ledgerReport() : MODE === "replay-corrections" ? replayCorrections() : MODE === "replay-qualification" ? replayQualification()
  : MODE === "run" ? (STAGE_ARG === 2 ? die("Stage 2 is not authorized.") : execute("run", STAGE_ARG as 1 | "1b" | "acc"))
  : execute("replay", (json<{ stage?: Stage }>(path.join(ARG!, "manifest.json")).stage ?? 1) as 1 | "1b" | "acc")).catch((e) => { console.error(e instanceof Error ? e.stack : e); process.exit(1); });
