/**
 * Cross-role architecture validation (M17, owner decision 2026-12-09; supersedes the 3-call V2-only plan).
 * Direct V1, Direct V2.1 and M15 Lean on Affirm (backend), GDMSI (embedded) and Rivian–VW (data/AI): nine résumés, 12 calls.
 * Shared: one master snapshot (scratch DB, hash-checked against run 2), the expanded 63-unit eligibility policy with team
 * attribution, full job descriptions, GPT-6.2 Sol Medium, classic template, one page, fact guard, renderer, response journal.
 * Logic lives in lib/benchmark/cross-role.ts (tested offline with a scripted provider).
 *
 *   plan                 0 calls. Every request (exact hashes for 9 of 12; the 3 lean-writer requests depend on the ATS output and
 *                        are bounded by size), per-call caps, reserves, budget, latency, approval hash → docs/m17/CROSS_ROLE_PLAN.{md,json}.
 *   run                  LIVE. Refuses unless PROREZ_CROSS_APPROVED = approval hash. One attempt per step, no repair/retry/fallback/critique.
 *   resume  <out dir>    LIVE, same approval. Sends only steps never attempted (crash recovery); journaled steps replay for free.
 *   replay  <out dir>    0 calls. Rebuilds every arm from the journal; completed documents are left untouched.
 *   report  <out dir>    0 calls. Blind packets per posting (JOB.md, 3 résumés, review form) + sealed key, costs, inventories.
 *   rehearse             0 calls. The whole pipeline on the real inputs with the scripted provider (verbatim evidence), real
 *                        rendering, into private/affirm/cross-rehearsal/; `resume` refuses such a folder.
 *
 * Databases: LOCAL prorez_affirm only (read). Never connects to production.
 */
import "dotenv/config";
import { createHash, randomBytes } from "node:crypto";
import { execSync } from "node:child_process";
import { copyFileSync, existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "../lib/generated/prisma/client";
import { ARM_NAMES, availableUnits, captureAts, captureDirect, captureLeanWriter, crossSteps, leanWriterBound, runCross, scriptedProvider, stableContentHash, writeCrossPackets, type ArmRecord, type CrossArm, type CrossEnv, type CrossStep } from "../lib/benchmark/cross-role";
import { evidenceSourceText, FIXED, guardedStep, RunLedger, sha256, writeAtomic, type AttemptRecord } from "../lib/benchmark/m16j";
import { POLICY_V3 } from "../lib/composition/scoring";
import { writerContractSpec } from "../lib/composition/writer";
import { intelConfigFromEnv, modelFor, pageFillFromEnv, type ModelChoice } from "../lib/intelligence/config";
import { applyEligibility } from "../lib/intelligence/eligibility";
import { defaultMakeProvider } from "../lib/intelligence/pipeline";
import { loadProfileRows } from "../lib/profile/load";
import { applyProjection, projectStructured } from "../lib/profile/projection";
import { contentHash, resumeText, type ResumeContent } from "../lib/studio/content";
import { defaultFormat, toFormat } from "../lib/studio/format";
import { loadEvidence, type Evidence } from "../lib/studio/master";
import { createChromiumRenderer, inlineFonts, type PdfRenderer } from "../lib/studio/pdf";
import type { JobContext } from "../lib/studio/proposals";
import type { GenerateRequest, GenerateResult, StudioProvider } from "../lib/studio/providers";
import { blocksToHtml, documentTitle, resumeBlocks } from "../lib/studio/render";
import { jobHash } from "../lib/studio/service";

const [MODE, OUT] = process.argv.slice(2);
const die = (m: string): never => { console.error(`REFUSED: ${m}`); process.exit(3); };
if (!["plan", "run", "rehearse", "resume", "replay", "report"].includes(MODE ?? "")) die("usage: cross-role.ts plan|run|rehearse | resume|replay|report <out dir>");
if (["resume", "replay", "report"].includes(MODE!) && (!OUT || !existsSync(path.join(OUT, "manifest.json")))) die(`${MODE} needs a cross-role run directory`);
const URL = process.env.AFFIRM_DATABASE_URL ?? "postgresql://prorez@127.0.0.1:5433/prorez_affirm";
if (!/@(127\.0\.0\.1|localhost):\d+\/prorez_affirm$/.test(URL)) die("AFFIRM_DATABASE_URL must be the local prorez_affirm scratch database.");
const OWNER = "00000000-0000-0000-0000-000000000001";
const PRIV = "docs/m16/m16j/private/affirm";
const RUN2 = `${PRIV}/runs/2026-12-07T06-03-52-725Z`;
const NOW = new Date("2026-12-09T00:00:00Z");
const POSTINGS = { affirm: `${PRIV}/postings/affirm.json`, embedded: `${PRIV}/postings/embedded.json`, mldata: `${PRIV}/postings/mldata.json` } as const;
type Posting = keyof typeof POSTINGS;
const ID = { provider: FIXED.provider, model: FIXED.model, effort: FIXED.effort };
const layout = defaultFormat("classic");
const FILL = { ...pageFillFromEnv({}), maxCorrectivePasses: 0 };
/**
 * Per-call caps (refused before sending when the estimate exceeds the input cap; output cannot be capped by the Codex CLI, so it
 * is reserved before the call and verified after) and output reserves. Measured on the 41-unit record: Direct 3,789 out
 * (1,034 reasoning, 58 s); M15 ATS 18,492 in / 4,591 out (88 s); M15 lean writer 17,160 in / 3,997 out (79 s). Reserves scale
 * for 63 units (ATS relates more evidence; the writer still sees ≤40 retrieved units).
 */
const CALL = {
  generate: { cap: { input: 30_000, output: 10_000 }, reserve: 7_000, latency: [60, 90] },
  ats_context: { cap: { input: 35_000, output: 12_000 }, reserve: 7_000, latency: [90, 140] },
  writer: { cap: { input: 30_000, output: 10_000 }, reserve: 6_000, latency: [80, 120] },
} as const;
/** Estimator calibration: measured / estimated input on the last four Codex calls (19,495/21,849; 18,492/21,010; 17,160/19,184; 17,330/19,120). */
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
  const c = modelFor("professional", intelConfigFromEnv(), "generate");
  return { ...c, provider: "codex", model: FIXED.model, effort: FIXED.effort, label: `${FIXED.model} (${FIXED.effort})` };
}
async function inputs() {
  process.env.PROREZ_INTEL_EVIDENCE = "legacy";
  const db = new PrismaClient({ adapter: new PrismaPg({ connectionString: URL }) });
  let C: Evidence;
  try { const B = await loadEvidence(db, OWNER); const p = projectStructured(await loadProfileRows(db, OWNER)); C = p.items.length ? applyProjection(B, p) : B; } finally { await db.$disconnect(); }
  const checks: string[] = [];
  if (contentHash(C) !== json<{ compatibility: { evidence: { C: string } } }>(path.join(RUN2, "manifest.json")).compatibility.evidence.C) checks.push("master snapshot differs from run 2");
  const policy = applyEligibility(C, "expanded");
  if (policy.inventory.eligible !== 63) checks.push(`expected 63 eligible units, got ${policy.inventory.eligible}`);
  const jobs = Object.fromEntries((Object.entries(POSTINGS) as [Posting, string][]).map(([k, f]) => [k, loadJob(f)])) as Record<Posting, JobContext>;
  const env: CrossEnv = { evidence: policy.evidence, userId: OWNER, layout, now: NOW, choice: choice(), id: ID, fill: FILL };
  return { C, env, inventory: policy.inventory, jobs, checks };
}
type Inputs = Awaited<ReturnType<typeof inputs>>;

function implFingerprint() {
  const files = [
    "lib/benchmark/cross-role.ts", "lib/benchmark/m16j.ts", "scripts/cross-role.ts",
    "lib/intelligence/fresh-generation.ts", "lib/intelligence/evidence.ts", "lib/intelligence/eligibility.ts", "lib/intelligence/ats-context.ts", "lib/intelligence/prompts.ts",
    "lib/studio/facts.ts", "lib/studio/skills/resume-writer/SKILL.md",
    ...readdirSync("lib/composition").filter((f) => f.endsWith(".ts") && !f.endsWith(".test.ts")).map((f) => `lib/composition/${f}`),
  ].sort();
  const per = Object.fromEntries(files.map((f) => [f, createHash("sha256").update(readFileSync(f, "utf8").split("\r").join("")).digest("hex").slice(0, 16)]));
  let gitHead = "unknown"; try { gitHead = execSync("git rev-parse --short HEAD", { encoding: "utf8" }).trim(); } catch { /* not a checkout */ }
  return { fingerprint: sha256(JSON.stringify(per)).slice(0, 16), files: per, gitHead };
}

interface PlannedRequest { id: string; posting: Posting; arm: CrossArm; kind: CrossStep["kind"]; hash: string | null; floorHash?: string; chars: number; est: number; exact: boolean; units: number; cap: { input: number; output: number }; reserve: number }
async function planRequests(i: Inputs): Promise<PlannedRequest[]> {
  const out: PlannedRequest[] = [];
  for (const s of crossSteps(Object.keys(POSTINGS))) {
    const job = i.jobs[s.posting as Posting], c = CALL[s.kind];
    const base = { id: s.id, posting: s.posting as Posting, arm: s.arm, kind: s.kind, cap: c.cap, reserve: c.reserve };
    if (s.kind === "generate") { const r = await captureDirect(i.env, job, s.arm as "v1" | "v2"); out.push({ ...base, hash: r.hash, chars: r.chars, est: r.est, exact: true, units: r.units }); }
    else if (s.kind === "ats_context") { const r = await captureAts(i.env, job); out.push({ ...base, hash: r.hash, chars: r.chars, est: r.est, exact: true, units: r.units }); }
    else { const floor = await captureLeanWriter(i.env, job, null); const b = leanWriterBound(floor); out.push({ ...base, hash: null, floorHash: floor.hash, chars: b.chars, est: b.est, exact: false, units: floor.units }); }
  }
  return out;
}
const ceilingsOf = (reqs: PlannedRequest[]) => ({ providerAttempts: reqs.length, inputTokens: reqs.reduce((a, r) => a + r.cap.input, 0), outputTokens: reqs.reduce((a, r) => a + r.cap.output, 0) });
function approvalHash(i: Inputs, reqs: PlannedRequest[]) {
  return sha256(JSON.stringify({
    steps: reqs.map((r) => [r.id, r.hash ?? `bound:${r.floorHash}:${r.chars}`, r.cap, r.reserve]), ceilings: ceilingsOf(reqs), model: ID, policy: "expanded", lean: { contract: writerContractSpec("lean").version, policy: POLICY_V3.version, repair: false },
    direct: { fill: FILL }, impl: implFingerprint().fingerprint, snapshot: contentHash(i.C), eligible: contentHash(i.env.evidence), jobs: (Object.keys(POSTINGS) as Posting[]).map((k) => i.jobs[k].hash),
  })).slice(0, 16);
}

async function plan() {
  const i = await inputs();
  const reqs = await planRequests(i);
  const hash = approvalHash(i, reqs), impl = implFingerprint(), ceil = ceilingsOf(reqs);
  const over = reqs.filter((r) => r.est > r.cap.input);
  const estIn = reqs.reduce((a, r) => a + r.est, 0), reserveOut = reqs.reduce((a, r) => a + r.reserve, 0);
  const lat = (k: CrossStep["kind"]) => CALL[k].latency;
  const perPosting = [2 * lat("generate")[0] + lat("ats_context")[0] + lat("writer")[0], 2 * lat("generate")[1] + lat("ats_context")[1] + lat("writer")[1]];
  const units = availableUnits(i.env.evidence).length;
  const J = {
    approvalHash: hash, implementation: impl, model: ID, policy: "expanded", supersedes: "4b4cdf6220aa94b7 (3-call V2-only plan; not executed)",
    inventory: { available: units, byClass: i.inventory.byClass, excluded: i.inventory.excluded.map((e) => ({ entry: e.entry, text: e.text.slice(0, 100), reason: e.reason })) },
    postings: Object.fromEntries((Object.keys(POSTINGS) as Posting[]).map((k) => [k, { id: i.jobs[k].id, company: i.jobs[k].company, title: i.jobs[k].title, hash: i.jobs[k].hash, descriptionChars: i.jobs[k].description.length }])),
    steps: reqs, ceilings: ceil, expected: { inputEstimate: estIn, inputCalibrated: Math.round(estIn * CALIBRATION), outputReserved: reserveOut }, latencySeconds: { perPosting, total: [perPosting[0] * 3, perPosting[1] * 3] },
    checks: i.checks, overCap: over.map((r) => r.id),
  };
  writeAtomic("docs/m17/CROSS_ROLE_PLAN.json", JSON.stringify(J, null, 1));
  const kindName = { generate: "Direct generation", ats_context: "M15 ATS interpretation", writer: "M15 lean writer" } as const;
  const L = [
    "# Cross-role architecture validation: execution plan (prepared; 0 calls)", "",
    `Approval hash **\`${hash}\`** · implementation \`${impl.fingerprint}\` (git ${impl.gitHead} plus uncommitted changes) · ${ID.provider} ${ID.model} (${ID.effort}).`,
    "Supersedes plan `4b4cdf6220aa94b7` (3-call V2-only), which was not executed.", "",
    i.checks.length ? `**CHECKS FAILED:** ${i.checks.join("; ")}` : "Checks: pass (master snapshot = run 2; 63 eligible units).", "",
    "| Step | Request | Hash | Prompt chars | Est. input | Cap in / out | Output reserve |", "|---|---|---|---|---|---|---|",
    ...reqs.map((r) => `| ${r.id} | ${kindName[r.kind]}${r.kind === "writer" ? ` (≤40 retrieved of ${units}; bound)` : r.kind === "generate" ? ` (${r.units} units)` : ""} | ${r.hash ? `\`${r.hash.slice(0, 16)}\`` : `run-time (floor \`${r.floorHash!.slice(0, 12)}\`)`} | ${n(r.chars)} | ${n(r.est)} | ${n(r.cap.input)} / ${n(r.cap.output)} | ${n(r.reserve)} |`), "",
    `**Budget.** ${ceil.providerAttempts} calls, 1 attempt each. Ceilings (sum of per-call caps): ${n(ceil.inputTokens)} input, ${n(ceil.outputTokens)} output incl. reasoning. Estimated input ${n(estIn)} (writer steps at their upper bound); calibrated ×${CALIBRATION} ≈ ${n(Math.round(estIn * CALIBRATION))}. Output reserved ${n(reserveOut)}.`,
    `**Latency.** Sequential. Per posting ${perPosting[0]}–${perPosting[1]} s (Direct ${lat("generate").join("–")} s ×2, ATS ${lat("ats_context").join("–")} s, writer ${lat("writer").join("–")} s); whole run ≈ ${Math.round(perPosting[0] * 3 / 60)}–${Math.round(perPosting[1] * 3 / 60)} min plus rendering.`,
    "**Writer requests** depend on each ATS interpretation, so their hashes are fixed at run time (journaled); the plan fixes their system text, contract, evidence and size bound (floor + 30 requirement lines + relation tags), and the per-call cap refuses anything larger.",
    over.length ? `**Over cap: ${over.map((r) => r.id).join(", ")}.**` : "Every request is under its per-call input cap.", "",
    "Run (from `apps/web`, after approval): `PROREZ_STUDIO_FALLBACK=none PROREZ_CROSS_APPROVED=<hash> node node_modules/tsx/dist/cli.mjs scripts/cross-role.ts run`", "",
  ];
  writeAtomic("docs/m17/CROSS_ROLE_PLAN.md", L.join("\n"));
  console.log(L.join("\n"));
}

async function renderPdf(content: ResumeContent, renderer: PdfRenderer, company: string): Promise<Uint8Array> {
  const f = toFormat(layout);
  return renderer.render(blocksToHtml(resumeBlocks(content, { technologies: f.technologies }), { title: documentTitle(content.header.name, "resume", company), kind: "resume", format: f, fonts: await inlineFonts(f.template) }));
}

/** Marks a step as attempted on disk BEFORE anything is sent, so a crash mid-call can never lead to a second attempt. */
function markedStep(inner: StudioProvider, dir: string, step: string): StudioProvider {
  return { name: inner.name, model: inner.model, async generate<T>(req: GenerateRequest<T>): Promise<GenerateResult<T>> {
    writeAtomic(path.join(dir, "sent", `${step.replace(/[^\w-]+/g, "_")}.json`), JSON.stringify({ step, at: new Date().toISOString() }));
    return inner.generate(req);
  } };
}

async function execute(mode: "run" | "resume" | "replay" | "rehearse") {
  const live = mode === "run" || mode === "resume";
  if (live) {
    if (!process.env.PROREZ_CROSS_APPROVED) die("PROREZ_CROSS_APPROVED is not set.");
    if (process.env.OPENAI_API_KEY) die("OPENAI_API_KEY is set: paid API billing must not be reachable.");
    if ((process.env.PROREZ_STUDIO_FALLBACK ?? "") !== "none") die("PROREZ_STUDIO_FALLBACK must be 'none'.");
  }
  const i = await inputs();
  if (i.checks.length) die(`checks failed: ${i.checks.join("; ")}`);
  const reqs = await planRequests(i);
  const over = reqs.filter((r) => r.est > r.cap.input);
  if (over.length) die(`over the per-call input cap: ${over.map((r) => r.id).join(", ")}`);
  const hash = approvalHash(i, reqs);
  if (live && process.env.PROREZ_CROSS_APPROVED !== hash) die(`approval does not match the current plan (${hash}).`);
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const fresh = mode === "run" || mode === "rehearse";
  const dir = mode === "run" ? `${PRIV}/cross/${stamp}` : mode === "rehearse" ? `${PRIV}/cross-rehearsal/${stamp}` : OUT!;
  if (!fresh) {
    const m = json<{ approvalHash: string; rehearsal?: boolean }>(path.join(dir, "manifest.json"));
    if (m.approvalHash !== hash) die("this run directory belongs to a different plan.");
    if (m.rehearsal && mode === "resume") die("this is a rehearsal folder (scripted responses): a live resume would mix them with model output.");
  }
  if (fresh) writeAtomic(`${dir}/manifest.json`, JSON.stringify({ rehearsal: mode === "rehearse", approvalHash: hash, implementation: implFingerprint(), model: ID, steps: reqs, ceilings: ceilingsOf(reqs), policy: "expanded", inventory: i.inventory, snapshot: contentHash(i.C), eligible: contentHash(i.env.evidence), postings: Object.fromEntries((Object.keys(POSTINGS) as Posting[]).map((k) => [k, { id: i.jobs[k].id, company: i.jobs[k].company, title: i.jobs[k].title, hash: i.jobs[k].hash }])), startedAt: new Date().toISOString() }, null, 1));
  const session = `${mode}-${new Date().toISOString().replace(/[:.]/g, "-")}`;
  const ledger = new RunLedger({ plan: reqs.map((r) => ({ id: r.id, arm: "shared" as const, kind: r.kind, attempts: 1 as const, note: `${r.arm} ${r.posting}`, reserve: { input: r.est, output: r.reserve } })), ceilings: ceilingsOf(reqs) });
  // Every step attempted in an earlier session (sent marker or ledger record) counts as used: never a second attempt.
  const prior: AttemptRecord[] = existsSync(dir) ? readdirSync(dir).filter((f) => /^attempts-.*\.json$/.test(f)).flatMap((f) => json<{ attempts: AttemptRecord[] }>(path.join(dir, f)).attempts) : [];
  const marked = existsSync(path.join(dir, "sent")) ? readdirSync(path.join(dir, "sent")).map((f) => json<{ step: string }>(path.join(dir, "sent", f)).step) : [];
  for (const a of prior.filter((x) => !x.refused)) { ledger.attempts.push(a); ledger.note(a.step); }
  for (const s of marked.filter((s) => !prior.some((a) => a.step === s && !a.refused))) ledger.note(s);
  const shared = await createChromiumRenderer();
  try {
    const r = await runCross({
      env: i.env, postings: i.jobs, dir, session, caps: Object.fromEntries(reqs.map((q) => [q.id, q.cap.input])),
      live: live ? (s: CrossStep) => markedStep(guardedStep(defaultMakeProvider()(i.env.choice), ledger, s.id), dir, s.id) : mode === "rehearse" ? () => scriptedProvider().provider : null,
      renderer: shared, renderPdf: (c, company) => renderPdf(c, shared, company),
    });
    writeAtomic(`${dir}/attempts-${session}.json`, JSON.stringify({ approvalHash: hash, attempts: ledger.attempts.slice(prior.filter((x) => !x.refused).length), replays: r.replays, refusals: r.refusals }, null, 1));
    const overOut = ledger.attempts.filter((a) => { const q = reqs.find((x) => x.id === a.step); return q && (a.outputTokens > q.cap.output || a.inputTokens > q.cap.input); }).map((a) => a.step);
    console.log(JSON.stringify({ dir, sent: ledger.sent, input: ledger.inputSpent, output: ledger.outputSpent, overPerCallCap: overOut, refusals: r.refusals, arms: r.records.map((x) => ({ arm: `${x.posting}:${x.arm}`, ok: x.ok, error: x.error, pages: x.pages, blocking: x.blocking.length, document: x.document })) }, null, 1));
  } finally { await shared.close(); }
}

/** 0 calls: blind packets per posting, then (sealed) key, costs, latency, selection inventories and historical references. */
async function report() {
  const i = await inputs();
  const out = path.join(OUT!, "report");
  const man = json<{ approvalHash: string; snapshot: string; eligible: string }>(path.join(OUT!, "manifest.json"));
  const runTokens = [man.approvalHash, man.snapshot.slice(0, 12), man.eligible.slice(0, 12), ...Object.values(i.jobs).map((j) => j.hash.slice(0, 12))];
  const source = evidenceSourceText(i.env.evidence);
  const shared = await createChromiumRenderer();
  const sealed: Record<string, unknown>[] = [];
  try {
    for (const posting of Object.keys(POSTINGS) as Posting[]) {
      const job = i.jobs[posting];
      const docs = (["v1", "v2", "lean"] as const).filter((arm) => existsSync(path.join(OUT!, posting, arm, "content.json"))).map((arm) => ({ arm, content: json<ResumeContent>(path.join(OUT!, posting, arm, "content.json")) }));
      const missing = (["v1", "v2", "lean"] as const).filter((a) => !docs.some((d) => d.arm === a));
      const p = await writeCrossPackets({ out, posting, job, docs, seed: randomBytes(16).toString("hex"), sourceText: source, runTokens, renderPdf: (c) => renderPdf(c, shared, job.company) });
      for (const arm of ["v1", "v2", "lean"] as const) {
        const st = existsSync(path.join(OUT!, posting, arm, "status.json")) ? json<ArmRecord>(path.join(OUT!, posting, arm, "status.json")) : null;
        sealed.push({ posting, arm: ARM_NAMES[arm], ok: st?.ok ?? false, error: st?.error ?? null, seconds: st ? Math.round(st.ms / 100) / 10 : null, usage: st?.usage ?? [], pages: st?.pages ?? null, blocking: st?.blocking ?? [],
          selection: st?.selection ? { available: st.selection.available.length, retrieved: st.selection.retrieved.length, filtered: st.selection.filtered, selected: st.selection.selected } : null,
          document: docs.find((d) => d.arm === arm) ? stableContentHash(docs.find((d) => d.arm === arm)!.content).slice(0, 12) : null });
      }
      console.log(`${posting}: packets ${p.written.join(", ")}${Object.keys(p.withheld).length ? `; WITHHELD ${JSON.stringify(p.withheld)}` : ""}${missing.length ? `; missing ${missing.join(", ")}` : ""}`);
    }
    // Historical Affirm documents (earlier 41-unit evidence): references only, never in a packet.
    const hist: [string, string][] = [["affirm-X-m15-lean-41-units", `${RUN2}/lean/2026-12-07T06-45-38-338Z/rematch/matching-skills/lean`], ["affirm-Z-direct-v1-41-units", `${RUN2}/direct/2026-12-07T18-54-36-107Z/arms/C`]];
    for (const [name, d] of hist) if (existsSync(path.join(d, "content.json"))) { writeAtomic(path.join(out, "sealed", "historical", `${name}.md`), resumeText(json<ResumeContent>(path.join(d, "content.json")))); if (existsSync(path.join(d, "resume.pdf"))) copyFileSync(path.join(d, "resume.pdf"), path.join(out, "sealed", "historical", `${name}.pdf`)); }
  } finally { await shared.close(); }
  writeAtomic(path.join(out, "sealed", "costs-and-inventories.json"), JSON.stringify({ NOTE: "Open only after both reviewers have ranked every posting.", inventory: i.inventory, arms: sealed }, null, 1));
  writeAtomic(path.join(out, "README.md"), "# Cross-role blind review\n\nGive each reviewer `blind/` only. Each posting folder holds the job description, three résumés under random codes and a review form. Rank every posting before anyone opens `sealed/` (keys, architecture identities, tokens, latency, selection inventories, historical Affirm references).\n");
  console.log(`report: ${out}`);
}

(MODE === "plan" ? plan() : MODE === "report" ? report() : execute(MODE as "run" | "resume" | "replay" | "rehearse")).catch((e) => { console.error(e instanceof Error ? e.stack : e); process.exit(1); });
