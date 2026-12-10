/**
 * Final live Resume Studio acceptance (docs/m17/STUDIO_LIVE_ACCEPTANCE_PLAN.md). Local scratch databases only.
 *
 *   prepare   0 calls. Creates prorez_studio_acc from the prorez_affirm scratch copy (refuses if it exists), applies the
 *             agreed static-fire wording to the SCRATCH record (provenance kept), seeds the GDMSI posting and opens its
 *             application workspace with the real service function.
 *   plan      0 calls. Verifies isolation, evidence, posting, flags, model, renderer and worker exclusivity; runs the whole
 *             workflow on a disposable clone (prorez_studio_acc_dry) through the real worker task path with scripted
 *             providers (generation, critique failure, raw-response recovery, retry, apply, reassessment, comparison,
 *             approval, PDF/DOCX export); captures the exact generation and ATS requests and the HM contract; writes
 *             docs/m17/STUDIO_ACCEPTANCE_PLAN.{md,json} with the approval hash. The clone is dropped afterwards.
 *   web       Starts the web app on http://127.0.0.1:3310 against prorez_studio_acc with the acceptance environment.
 *   worker    LIVE. The only worker for prorez_studio_acc: Studio lane only, guarded Codex provider. Refuses unless
 *             PROREZ_STUDIO_ACCEPTANCE_APPROVED equals the plan's approval hash and the fingerprint is unchanged.
 *   status    0 calls. Attempts, tokens, runs, versions and reviews so far.
 *
 * Provider guard (worker): exactly 4 attempts in the order generate → ATS → HM → HM; generation and ATS must match the
 * approved exact request hashes; each HM request must use the approved system prompt and schema, be under its cap, and
 * review the newest version of the application (the second a different version from the first). Every attempt is
 * journaled before it is sent and again at receipt; the ledger survives restarts; any failure or refusal halts the run.
 */
import { ACC_DB, acceptanceEnv, DRY_DB, dbUrl, FLAGS, PRIV, SOURCE_DB, applyEnv } from "./studio-acceptance-env";
import { spawn, execSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import path from "node:path";
import { Client } from "pg";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "../lib/generated/prisma/client";
import { LOCAL_OWNER_ID } from "../lib/auth/accounts";
import { scriptedProvider } from "../lib/benchmark/cross-role";
import { captureHm } from "../lib/benchmark/critique-compare";
import { codexInputTokens, requestHash, sha256, writeAtomic } from "../lib/benchmark/m16j";
import { createLocalStore } from "../lib/documents/store";
import { atsContextSchemaV2, findAtsContext, runAtsContext } from "../lib/intelligence/ats-context";
import { ATS_CONTEXT_RUBRIC_V2, critiqueModeFromEnv, generatorFromEnv, HIRING_RUBRIC_V3, intelConfigFromEnv, modelFor, pageFillFromEnv, PROMPT_VERSIONS_V3, QUALIFICATION_RUBRIC, reviewEngineFromEnv, TASK_CEILINGS } from "../lib/intelligence/config";
import { applyEligibility, eligibilityFromEnv } from "../lib/intelligence/eligibility";
import { directSwitches, freshResumeOutputSchema, runFreshGeneration } from "../lib/intelligence/fresh-generation";
import { resumeForReview, reviewOutputSchemaV3 } from "../lib/intelligence/prompts";
import { applyResumeRecommendationsAction } from "../lib/intelligence/service";
import { formatOf } from "../lib/intelligence/tasks";
import { scriptedCritique } from "../lib/intelligence/test-critique";
import { cliJsonSchema } from "../lib/projects/providers/planner";
import { evidenceModeFromEnv, loadProfileRows } from "../lib/profile/load";
import { applyProjection, projectStructured } from "../lib/profile/projection";
import { contentHash } from "../lib/studio/content";
import { diffResumeVersions } from "../lib/studio/diff";
import { applicationFormat, formatKey, versionFormat, type FormatPreferences } from "../lib/studio/format";
import { loadWorkspace } from "../lib/studio/load";
import { loadEvidence, type Evidence } from "../lib/studio/master";
import { createChromiumRenderer } from "../lib/studio/pdf";
import { codexProvider, resolveCodexBinary, studioAiConfigFromEnv, type GenerateRequest, type GenerateResult, type StudioProvider } from "../lib/studio/providers";
import { approveVersion, enqueueTask, followUpDedupeKey, loadJobContext, ownedResume, startWorkspace } from "../lib/studio/service";
import { processNextStudioTask, startStudioWorker } from "../lib/studio/worker";

const MODE = process.argv[2] ?? "";
const die = (m: string): never => { console.error(`REFUSED: ${m}`); process.exit(3); };
if (!["prepare", "plan", "web", "worker", "status"].includes(MODE)) die("usage: studio-acceptance.ts prepare | plan | web | worker | status");

const OWNER = LOCAL_OWNER_ID;
const POSTING = "docs/m16/m16j/private/affirm/postings/embedded.json";
const CROSS_MANIFEST = "docs/m16/m16j/private/affirm/cross/2026-12-09T08-44-32-166Z/manifest.json";
const ACC_PLAN = "docs/m17/CRITIQUE_ACCEPTANCE_PLAN.json";
const PLAN = "docs/m17/STUDIO_ACCEPTANCE_PLAN";
const LIVE = path.join(PRIV, "live");
const ID = { provider: "codex", model: "gpt-6.2-sol", effort: "medium" } as const;
/** Owner-approved conservative wording (2026-12-10), applied to the scratch copy only. */
const STATIC_FIRE = {
  accomplishment: "71f5e16f-dedd-4fb4-9e54-3b1f9d02dcde",
  contribution: "e47f4801-4a2c-468a-94dd-e6d682c62049",
  text: "Designed a static-fire data-processing and visualization pipeline for approximately one million measurement points, using scale-aware averaging and full-history access to manage large datasets.",
  implementation: "fd18a9a5-3a4d-4179-a7b1-d547799a1137",
};
type Kind = "generate" | "ats" | "hm";
interface Step { id: string; kind: Kind; cap: { input: number; output: number }; reserve: number; label: string }
const STEPS: readonly Step[] = [
  { id: "gen", kind: "generate", cap: { input: 30_000, output: 12_000 }, reserve: 7_000, label: "Direct V2.1 generation (Generate résumé)" },
  { id: "ats", kind: "ats", cap: { input: 30_000, output: 12_000 }, reserve: 10_000, label: `ATS interpretation (${PROMPT_VERSIONS_V3.atsContext}), automatic critique` },
  { id: "hm1", kind: "hm", cap: { input: 34_000, output: 10_000 }, reserve: 7_000, label: `Independent HM review (${PROMPT_VERSIONS_V3.hiringReview}) of v1, automatic critique` },
  { id: "hm2", kind: "hm", cap: { input: 34_000, output: 10_000 }, reserve: 7_000, label: `HM reassessment of the edited version (${PROMPT_VERSIONS_V3.hiringReview}), automatic` },
];
const CEILINGS = { providerAttempts: STEPS.length, inputTokens: STEPS.reduce((a, s) => a + s.cap.input, 0), outputTokens: STEPS.reduce((a, s) => a + s.cap.output, 0) };
const json = <T>(f: string): T => JSON.parse(readFileSync(f, "utf8")) as T;
const prisma = (name: string) => new PrismaClient({ adapter: new PrismaPg({ connectionString: dbUrl(name) }) });
const n = (x: number) => x.toLocaleString("en-US");
const stamp = () => new Date().toISOString().replace(/[:.]/g, "-");
const log = (event: string, data: Record<string, unknown> = {}) => console.log(JSON.stringify({ event, ...data }));

// ---------------------------------------------------------------------------------------------------------------------------
// Databases
// ---------------------------------------------------------------------------------------------------------------------------
async function admin<T>(fn: (c: Client) => Promise<T>): Promise<T> {
  const c = new Client({ connectionString: dbUrl("postgres") });
  await c.connect();
  try { return await fn(c); } finally { await c.end(); }
}
const exists = (name: string) => admin(async (c) => (await c.query("select 1 from pg_database where datname = $1", [name])).rowCount === 1);
const otherConnections = (name: string) => admin(async (c) => Number((await c.query("select count(*) n from pg_stat_activity where datname = $1 and pid <> pg_backend_pid()", [name])).rows[0].n));
async function cloneDb(from: string, to: string) {
  if (await otherConnections(from)) die(`${from} has open connections; close them before cloning`);
  await admin((c) => c.query(`create database "${to}" template "${from}"`));
}
async function dropDb(name: string) {
  if (![DRY_DB].includes(name)) die(`refusing to drop ${name}`);
  await admin((c) => c.query(`drop database if exists "${name}" with (force)`));
}

// ---------------------------------------------------------------------------------------------------------------------------
// Inputs
// ---------------------------------------------------------------------------------------------------------------------------
function posting() { return json<Record<string, any>>(POSTING); } // eslint-disable-line @typescript-eslint/no-explicit-any

/** Legacy evidence + structured projection (the benchmark snapshot "C"), before the eligibility policy. */
async function snapshot(db: PrismaClient): Promise<Evidence> {
  const saved = process.env.PROREZ_INTEL_ELIGIBILITY, ev = process.env.PROREZ_INTEL_EVIDENCE;
  process.env.PROREZ_INTEL_ELIGIBILITY = "legacy"; process.env.PROREZ_INTEL_EVIDENCE = "legacy";
  try { const B = await loadEvidence(db, OWNER); const p = projectStructured(await loadProfileRows(db, OWNER)); return p.items.length ? applyProjection(B, p) : B; }
  finally { process.env.PROREZ_INTEL_ELIGIBILITY = saved; process.env.PROREZ_INTEL_EVIDENCE = ev; }
}
/** The snapshot with the static-fire record's wording and provenance notes neutralised (to prove they are the only difference). */
function withStaticFire(C: Evidence, text: string): Evidence {
  const strip = (a: Evidence["experiences"][number]["accomplishments"][number]) =>
    ({ ...a, text, note: null, ...("structured" in a && a.structured ? { structured: { ...(a.structured as object), ownershipBasis: null } } : {}) }) as unknown as typeof a;
  return { ...C, hash: "", experiences: C.experiences.map((x) => ({ ...x, accomplishments: x.accomplishments.map((a) => (a.id === STATIC_FIRE.accomplishment ? strip(a) : a)) })) };
}

function implFingerprint() {
  const files = [
    "scripts/studio-acceptance.ts", "scripts/studio-acceptance-env.ts", "app/jobs/[jobId]/apply/actions.ts",
    "components/studio/intelligence-panel.tsx", "components/studio/intelligence-v3.tsx", "components/studio/resume-studio.tsx",
    "lib/intelligence/ats-context.ts", "lib/intelligence/ats-engine.ts", "lib/intelligence/cache.ts", "lib/intelligence/config.ts", "lib/intelligence/eligibility.ts",
    "lib/intelligence/evidence.ts", "lib/intelligence/fresh-generation.ts", "lib/intelligence/job.ts", "lib/intelligence/operations.ts", "lib/intelligence/pipeline.ts",
    "lib/intelligence/prompts.ts", "lib/intelligence/qualification.ts", "lib/intelligence/raw-journal.ts", "lib/intelligence/requirement-terms.ts", "lib/intelligence/review.ts",
    "lib/intelligence/scoring.ts", "lib/intelligence/service.ts", "lib/intelligence/tasks.ts", "lib/profile/attribution.ts", "lib/profile/projection.ts",
    "lib/studio/content.ts", "lib/studio/diff.ts", "lib/studio/facts.ts", "lib/studio/format.ts", "lib/studio/load.ts", "lib/studio/master.ts", "lib/studio/pdf.ts",
    "lib/studio/protocol.ts", "lib/studio/providers.ts", "lib/studio/render.ts", "lib/studio/service.ts", "lib/studio/worker.ts", "lib/studio/skills/resume-writer/SKILL.md",
  ].sort();
  const per = Object.fromEntries(files.map((f) => [f, createHash("sha256").update(readFileSync(f, "utf8").split("\r").join("")).digest("hex").slice(0, 16)]));
  let gitHead = "unknown"; try { gitHead = execSync("git rev-parse --short HEAD", { encoding: "utf8" }).trim(); } catch { /* not a checkout */ }
  return { fingerprint: sha256(JSON.stringify(per)).slice(0, 16), files: per, gitHead };
}

/** Run-time configuration as the worker and web app will see it (no calls). */
function configCheck() {
  const cfg = intelConfigFromEnv();
  const ops = (["generate", "atsContext", "hiringReview"] as const).map((op) => ({ op, ...modelFor("professional", cfg, op) }));
  const ai = studioAiConfigFromEnv();
  const values = {
    generator: generatorFromEnv(), reviewEngine: reviewEngineFromEnv(), critique: critiqueModeFromEnv(), eligibility: eligibilityFromEnv(), evidence: evidenceModeFromEnv(),
    correctivePasses: pageFillFromEnv().maxCorrectivePasses, defaultMode: cfg.defaultMode, fallback: ai.fallback, models: ops.map((o) => `${o.op}: ${o.provider} ${o.model} (${o.effort})`),
    prompts: PROMPT_VERSIONS_V3, rubrics: { hiring: HIRING_RUBRIC_V3.id, ats: ATS_CONTEXT_RUBRIC_V2.id, qualification: QUALIFICATION_RUBRIC.id }, taskCeilings: TASK_CEILINGS,
    openaiKey: !!process.env.OPENAI_API_KEY, geminiKey: Object.keys(process.env).some((k) => /^GEMINI_|^GOOGLE_/.test(k)), codexCli: !!resolveCodexBinary(process.env),
  };
  const problems = [
    values.generator !== "direct-v2.1" && "generator", values.reviewEngine !== "v3" && "review engine", values.critique !== "separate" && "critique mode",
    values.eligibility !== "expanded" && "eligibility", values.evidence !== "structured" && "evidence mode", values.correctivePasses !== 0 && "corrective passes",
    values.defaultMode !== "professional" && "default mode", values.fallback.length !== 0 && "fallback", values.openaiKey && "OPENAI_API_KEY present", values.geminiKey && "Gemini key present",
    ops.some((o) => o.provider !== ID.provider || o.model !== ID.model || o.effort !== ID.effort) && "model",
  ].filter(Boolean) as string[];
  return { values, problems };
}

// ---------------------------------------------------------------------------------------------------------------------------
// Provider guard
// ---------------------------------------------------------------------------------------------------------------------------
interface Attempt { n: number; step: string; kind: Kind; requestHash: string; systemHash: string; promptChars: number; est: number; artifactId: string | null; sentAt: string; ok: boolean | null; error: string | null; usage: Record<string, unknown> | null; ms: number | null }
interface Ledger { attempts: Attempt[]; refusals: { at: string; why: string }[]; halted: string | null }
/** An exact request hash and the hours in which it is the request the code builds (the ATS evidence pack ranks by recency). */
export interface Window { from: string; to: string; hash: string }
export interface Contract { gen: Window[]; ats: Window[]; hm: { systemHash: string; schemaHash: string } }
/** Approved iff the hash is the one planned for the current hour (or the adjacent hour, for a change inside an hour). */
const approvedAt = (hash: string, windows: readonly Window[], t = Date.now()) =>
  windows.some((w) => w.hash === hash && Date.parse(w.from) - 36e5 <= t && t < Date.parse(w.to) + 36e5);
const coverage = (windows: readonly Window[]) => windows.length ? `${windows[0].from} → ${windows.at(-1)!.to}` : "none";
const schemaKind = (s: unknown): Kind | null => (s === (freshResumeOutputSchema as unknown) ? "generate" : s === (atsContextSchemaV2 as unknown) ? "ats" : s === (reviewOutputSchemaV3 as unknown) ? "hm" : null);
const schemaHash = (s: unknown) => sha256(JSON.stringify(cliJsonSchema(s as never)));

function guard(o: { inner: (k: Kind) => StudioProvider; steps: readonly Step[]; ledger: Ledger; save: () => void; dir: string; contract: Contract | null; db: PrismaClient; owner: string; haltOnFailure: boolean }): StudioProvider {
  const refuse = <T>(why: string): GenerateResult<T> => {
    o.ledger.refusals.push({ at: new Date().toISOString(), why }); o.ledger.halted ??= `refused: ${why}`; o.save();
    log("provider_refused", { why });
    return { ok: false, error: `Not sent (acceptance guard): ${why}`, usage: { provider: "codex", model: ID.model, inputTokens: 0, outputTokens: 0, costUsd: 0, costNote: "not sent" } } as GenerateResult<T>;
  };
  return {
    name: "codex", model: ID.model,
    async generate<T>(req: GenerateRequest<T>): Promise<GenerateResult<T>> {
      const kind = schemaKind(req.schema);
      const k = o.ledger.attempts.length, step = o.steps[k];
      if (o.ledger.halted) return refuse(`run halted earlier (${o.ledger.halted})`);
      if (!kind) return refuse("unknown request type");
      if (!step) return refuse(`attempt ${k + 1} exceeds the approved ${o.steps.length}`);
      if (step.kind !== kind) return refuse(`attempt ${k + 1} is ${kind}; the approved order expects ${step.kind} (${step.id})`);
      const hash = requestHash(req as GenerateRequest<unknown>, ID), chars = req.system.length + req.prompt.length, est = codexInputTokens(chars);
      const usedIn = o.ledger.attempts.reduce((a, x) => a + (Number(x.usage?.inputTokens) || x.est), 0), usedOut = o.ledger.attempts.reduce((a, x) => a + (Number(x.usage?.outputTokens) || 0), 0);
      if (est > step.cap.input) return refuse(`${step.id} estimated input ${est} exceeds its cap ${step.cap.input}`);
      if (usedIn + est > CEILINGS.inputTokens) return refuse(`input ceiling ${CEILINGS.inputTokens} would be exceeded (${usedIn} used, ${est} estimated)`);
      if (CEILINGS.outputTokens - usedOut < step.cap.output) return refuse(`remaining output ${CEILINGS.outputTokens - usedOut} is below ${step.id}'s cap ${step.cap.output}`);
      let artifactId: string | null = null;
      if (kind === "hm") {
        // Document-version identity: the review task being run must be for the newest version; the second HM another version.
        const run = await o.db.workflowRun.findFirst({ where: { leaseOwner: o.owner, status: "running", task: "alignment" }, orderBy: { createdAt: "desc" }, select: { applicationId: true, payload: true } });
        artifactId = String((run?.payload as { artifactId?: string } | null)?.artifactId ?? "");
        const latest = run ? await o.db.resumeArtifact.findFirst({ where: { applicationId: run.applicationId }, orderBy: { createdAt: "desc" }, select: { id: true } }) : null;
        if (!run || !latest || latest.id !== artifactId) return refuse(`${step.id} does not review the newest version of the application`);
        const doc = await ownedResume(o.db, OWNER, artifactId);
        if (!doc || !req.prompt.includes(resumeForReview(doc.parsed).text)) return refuse(`${step.id} request does not contain the text of version ${artifactId}`);
        const prev = o.ledger.attempts.find((a) => a.kind === "hm" && a.ok);
        if (prev && prev.artifactId === artifactId) return refuse(`${step.id} would review the same version as ${prev.step}`);
      }
      if (o.contract) {
        if (kind === "generate" && !approvedAt(hash, o.contract.gen)) return refuse(`generation request hash ${hash.slice(0, 16)} is not the approved hash for this hour (approved window ${coverage(o.contract.gen)})`);
        if (kind === "ats" && !approvedAt(hash, o.contract.ats)) return refuse(`ATS request hash ${hash.slice(0, 16)} is not the approved hash for this hour (approved window ${coverage(o.contract.ats)})`);
        if (kind === "hm" && (sha256(req.system) !== o.contract.hm.systemHash || schemaHash(req.schema) !== o.contract.hm.schemaHash)) return refuse(`${step.id} system prompt or schema differs from the approved contract`);
      }
      const a: Attempt = { n: k + 1, step: step.id, kind, requestHash: hash, systemHash: sha256(req.system), promptChars: chars, est, artifactId, sentAt: new Date().toISOString(), ok: null, error: null, usage: null, ms: null };
      o.ledger.attempts.push(a); o.save();
      writeAtomic(path.join(o.dir, "sent", `${a.n}-${step.id}.json`), JSON.stringify({ ...a, system: req.system, prompt: req.prompt }, null, 1));
      log("provider_sending", { n: a.n, step: step.id, hash: hash.slice(0, 16), est });
      const t0 = Date.now();
      let r: GenerateResult<T>;
      try { r = await o.inner(kind).generate(req); } catch (e) { r = { ok: false, error: e instanceof Error ? e.message : String(e), usage: { provider: "codex", model: ID.model, inputTokens: 0, outputTokens: 0, costUsd: 0, costNote: "error" } } as GenerateResult<T>; }
      a.ms = Date.now() - t0; a.ok = r.ok; a.error = r.ok ? null : r.error;
      a.usage = { inputTokens: r.usage.inputTokens, cachedInputTokens: r.usage.cachedInputTokens ?? null, reasoningTokens: r.usage.reasoningTokens ?? null, outputTokens: r.usage.outputTokens, latencyMs: r.usage.latencyMs ?? null, model: r.usage.model, costNote: r.usage.costNote };
      writeAtomic(path.join(o.dir, "responses", `${a.n}-${step.id}.json`), JSON.stringify({ n: a.n, step: step.id, requestHash: hash, ok: r.ok, error: a.error, raw: r.raw ?? null, rawSha256: r.raw ? sha256(r.raw) : null, usage: a.usage, ms: a.ms }, null, 1));
      if (!r.ok && o.haltOnFailure) o.ledger.halted = `${step.id} failed: ${a.error?.slice(0, 200)}`;
      o.save();
      log("provider_received", { n: a.n, step: step.id, ok: r.ok, ms: a.ms, usage: a.usage });
      return r;
    },
  };
}

// ---------------------------------------------------------------------------------------------------------------------------
// Workspace actions, exactly as app/jobs/[jobId]/apply/actions.ts builds them (the live run uses the real UI actions)
// ---------------------------------------------------------------------------------------------------------------------------
async function enqueueFreshGeneration(db: PrismaClient, applicationId: string) {
  const app = await db.application.findFirstOrThrow({ where: { id: applicationId, userId: OWNER } });
  const [job, evidence] = await Promise.all([loadJobContext(db, app.jobId), loadEvidence(db, OWNER)]);
  const choice = modelFor("professional", intelConfigFromEnv(), "generate");
  const committedFormat = applicationFormat(evidence.letterPreferences as FormatPreferences, applicationId), committedFormatKey = formatKey(committedFormat);
  return enqueueTask(db, OWNER, {
    applicationId, task: "tailor_resume", provider: choice.provider,
    payload: { engine: "intel", operation: "fresh_generate", mode: "professional", pageLimit: 1, format: committedFormat, formatKey: committedFormatKey, expectedJobHash: job!.hash, expectedEvidenceHash: evidence.hash, requestedModel: choice },
    dedupeKey: `intel_fresh_generate:${applicationId}:professional:1:${committedFormatKey}:default`, label: "Independent résumé generation (acceptance)",
  });
}
async function enqueueReview(db: PrismaClient, applicationId: string, artifactId: string) {
  const choice = modelFor("professional", intelConfigFromEnv(), "hiringReview");
  const artifact = await ownedResume(db, OWNER, artifactId);
  const master = await db.masterResume.findUnique({ where: { userId: OWNER }, select: { letterPreferences: true } });
  const committedFormat = versionFormat(master?.letterPreferences as FormatPreferences | null, applicationId, artifact), committedFormatKey = formatKey(committedFormat);
  return enqueueTask(db, OWNER, { applicationId, task: "alignment", provider: choice.provider, payload: { kind: "intel_review", artifactId, mode: "professional", format: committedFormat, formatKey: committedFormatKey, requestedModel: choice }, dedupeKey: followUpDedupeKey("resume", artifactId, "professional", null, committedFormatKey), label: "Résumé review (acceptance)" });
}
const enqueueExport = (db: PrismaClient, applicationId: string, artifactId: string) =>
  enqueueTask(db, OWNER, { applicationId, task: "export", payload: { artifactKind: "resume", artifactId, useCurrentFormat: false }, dedupeKey: `export:${artifactId}:approved` });

// ---------------------------------------------------------------------------------------------------------------------------
// prepare
// ---------------------------------------------------------------------------------------------------------------------------
async function prepare() {
  if (await exists(ACC_DB)) die(`${ACC_DB} already exists; it is never overwritten (drop it by hand to start again)`);
  if (!(await exists(SOURCE_DB))) die(`${SOURCE_DB} does not exist`);
  await cloneDb(SOURCE_DB, ACC_DB);
  const c = new Client({ connectionString: dbUrl(ACC_DB) });
  await c.connect();
  try {
    await c.query("begin");
    const acc = (await c.query("select text, note from resume_accomplishments where id = $1 and user_id = $2", [STATIC_FIRE.accomplishment, OWNER])).rows[0];
    const con = (await c.query("select title, ownership, involvement, ownership_basis from contributions where id = $1 and legacy_accomplishment_id = $2", [STATIC_FIRE.contribution, STATIC_FIRE.accomplishment])).rows[0];
    if (!acc || !con) throw new Error("static-fire record or its contribution not found");
    if (con.ownership !== "owner_confirmed" || con.involvement !== "designed") throw new Error(`static-fire contribution is ${con.ownership}/${con.involvement}; expected owner_confirmed/designed: not changed`);
    // Provenance: same ids, source, verification, ownership and involvement; the original wording is kept in the note.
    const note = `${acc.note ?? ""} Reconciled wording 2026-12-10 (acceptance scratch copy only; production unchanged pending the owner). Original: "${acc.text}"`.trim();
    await c.query("update resume_accomplishments set text = $1, note = $2 where id = $3", [STATIC_FIRE.text, note, STATIC_FIRE.accomplishment]);
    const cut = (s: string, len: number) => (s.length <= len ? s : s.slice(0, s.lastIndexOf(" ", len)).trim());
    await c.query("update contributions set title = $1, ownership_basis = $2 where id = $3", [cut(STATIC_FIRE.text, con.title.length), `${con.ownership_basis ?? ""} · 2026-12-10 owner-agreed conservative wording (scratch copy)`, STATIC_FIRE.contribution]);
    // The GDMSI posting exactly as exported (read-only) for the cross-role run.
    const p = posting();
    const cols = Object.keys(p).filter((k) => k !== "locations");
    await c.query(`insert into job_postings (${cols.map((k) => `"${k}"`).join(", ")}) values (${cols.map((_, i) => `$${i + 1}`).join(", ")})`, cols.map((k) => p[k]));
    for (const [i, l] of (p.locations as { city: string; province: string | null; arrangement: string }[]).entries()) {
      await c.query("insert into job_locations (id, job_id, position, city, province, arrangement) values ($1, $2, $3, $4, $5, $6)", [randomUUID(), p.id, i, l.city, l.province, l.arrangement]);
    }
    await c.query("commit");
  } catch (e) { await c.query("rollback"); throw e; } finally { await c.end(); }
  const db = prisma(ACC_DB);
  try {
    const r = await startWorkspace(db, OWNER, posting().id, 1);
    if (!r.ok) return die(`could not open the workspace: ${r.message}`);
    log("prepared", { database: ACC_DB, job: posting().id, applicationId: r.value.applicationId, staticFire: "scratch record updated" });
  } finally { await db.$disconnect(); }
}

// ---------------------------------------------------------------------------------------------------------------------------
// plan: checks + dry run
// ---------------------------------------------------------------------------------------------------------------------------
type Check = { id: string; ok: boolean; detail: string };

async function accChecks(): Promise<{ checks: Check[]; facts: Record<string, unknown> }> {
  const checks: Check[] = [];
  const add = (id: string, ok: boolean, detail: string) => checks.push({ id, ok, detail });
  // Isolation
  let prodHost = "none";
  try { const m = /^DATABASE_URL\s*=\s*"?([^"\r\n]*)/m.exec(readFileSync(".env.supabase.local", "utf8")); if (m) prodHost = new URL(m[1]).hostname; } catch { /* absent */ }
  const u = new URL(process.env.DATABASE_URL!);
  add("isolation", u.hostname === "127.0.0.1" && u.port === "5433" && u.pathname === `/${ACC_DB}` && prodHost !== u.hostname && !Object.keys(process.env).some((k) => /^SUPABASE_/.test(k)),
    `acceptance URL is local ${u.hostname}:${u.port}${u.pathname}; production host differs; no Supabase variables in the acceptance environment`);
  const db = prisma(ACC_DB), src = prisma(SOURCE_DB);
  try {
    const job = await loadJobContext(db, posting().id);
    const accPlan = json<{ documents: { embedded_lean: { job: string } } }>(ACC_PLAN);
    add("posting", !!job && job.hash === accPlan.documents.embedded_lean.job && job.company === "gdmsi", `GDMSI "${job?.title}" job hash ${job?.hash} ${job?.hash === accPlan.documents.embedded_lean.job ? "=" : "≠"} the cross-role acceptance posting`);
    const [apps, versions, runs, checksN, usage] = await Promise.all([db.application.count(), db.resumeArtifact.count(), db.workflowRun.count(), db.documentCheck.count(), db.projectAiUsage.count()]);
    add("clean", apps === 1 && versions === 0 && runs === 0 && checksN === 0 && usage === 0, `${apps} application, ${versions} résumé versions, ${runs} runs, ${checksN} checks, ${usage} AI usage rows`);
    // Evidence: the source snapshot is the cross-role one; the acceptance copy differs only by the static-fire wording.
    const cross = json<{ snapshot: string; eligible: string }>(CROSS_MANIFEST);
    const S = await snapshot(src), A = await snapshot(db);
    const orig = S.experiences.flatMap((x) => x.accomplishments).find((a) => a.id === STATIC_FIRE.accomplishment)?.text ?? "";
    add("source snapshot", contentHash(S) === cross.snapshot, `${SOURCE_DB} snapshot ${contentHash(S).slice(0, 12)} ${contentHash(S) === cross.snapshot ? "=" : "≠"} the cross-role snapshot`);
    const onlyStaticFire = contentHash(withStaticFire(A, orig)) === contentHash(withStaticFire(S, orig));
    const newText = A.experiences.flatMap((x) => x.accomplishments).find((a) => a.id === STATIC_FIRE.accomplishment)?.text;
    const impl = A.experiences.flatMap((x) => x.accomplishments).find((a) => a.id === STATIC_FIRE.implementation)?.text === S.experiences.flatMap((x) => x.accomplishments).find((a) => a.id === STATIC_FIRE.implementation)?.text;
    add("static-fire", onlyStaticFire && newText === STATIC_FIRE.text && impl, "acceptance snapshot = source snapshot except the static-fire record (agreed wording; original wording kept in its note; ownership basis annotated); ids, source, verification, owner_confirmed/designed and the chunk-loading accomplishment unchanged");
    const pol = applyEligibility(A, "expanded");
    const live = await loadEvidence(db, OWNER);
    add("evidence policy", pol.inventory.eligible === 63, `${pol.inventory.eligible} eligible units under the expanded policy (cross-role: 63); Studio evidence hash ${live.hash}`);
    const prodRec = await src.resumeAccomplishment.findUnique({ where: { id: STATIC_FIRE.accomplishment }, select: { text: true } });
    add("source untouched", prodRec?.text === orig && orig !== STATIC_FIRE.text, `${SOURCE_DB} keeps the original static-fire wording`);
    return { checks, facts: { job: { id: job?.id, hash: job?.hash, title: job?.title }, evidenceHash: live.hash, snapshot: contentHash(A), sourceSnapshot: contentHash(S), eligible: pol.inventory.eligible, applicationId: (await db.application.findFirst({ select: { id: true } }))?.id } };
  } finally { await db.$disconnect(); await src.$disconnect(); }
}

async function workerExclusive(): Promise<Check> {
  const others = await otherConnections(ACC_DB);
  const c = new Client({ connectionString: dbUrl(ACC_DB) });
  await c.connect();
  try {
    const got = (await c.query("select pg_try_advisory_lock(hashtext('prorez-studio-acceptance-worker')) ok")).rows[0].ok as boolean;
    if (got) await c.query("select pg_advisory_unlock(hashtext('prorez-studio-acceptance-worker'))");
    return { id: "single worker", ok: got && others === 0, detail: `${others} other connection(s) to ${ACC_DB}; worker lock ${got ? "free" : "HELD"}; the worker refuses to start without the lock and runs the Studio lane only` };
  } finally { await c.end(); }
}

async function dryRun(dir: string) {
  const steps: Step[] = [STEPS[0], STEPS[1], { ...STEPS[2], id: "hm1-fail" }, { ...STEPS[2], id: "hm1-retry" }, STEPS[3]];
  const ledger: Ledger = { attempts: [], refusals: [], halted: null };
  const facts: Record<string, unknown> = {};
  const checks: Check[] = [];
  const add = (id: string, ok: boolean, detail: string) => { checks.push({ id, ok, detail }); log("dry_check", { id, ok, detail }); };
  if (await exists(DRY_DB)) await dropDb(DRY_DB);
  await cloneDb(ACC_DB, DRY_DB);
  // No real provider can be built here: the Codex binary points nowhere (the follow-up planner's availability check is skipped).
  const saved = { ...process.env } as Record<string, string>;
  applyEnv(acceptanceEnv(saved as NodeJS.ProcessEnv, DRY_DB, { PROREZ_CODEX_BIN: path.resolve(dir, "no-codex-here.exe"), PROREZ_STUDIO_SKIP_PROVIDER_CHECK: "1" }));
  const db = prisma(DRY_DB);
  const owner = "studio-acceptance-dry";
  const storeDir = path.resolve(dir, "storage");
  let failHm = true;
  const captured: Record<string, { system: string; prompt: string; hash: string; chars: number }> = {};
  const inner = (k: Kind): StudioProvider => ({
    name: "codex", model: ID.model,
    async generate<T>(req: GenerateRequest<T>) {
      const key = k === "hm" ? `hm${Object.keys(captured).filter((x) => x.startsWith("hm")).length}` : k;
      captured[key] = { system: req.system, prompt: req.prompt, hash: requestHash(req as GenerateRequest<unknown>, ID), chars: req.system.length + req.prompt.length };
      if (k === "generate") return scriptedProvider().provider.generate(req);
      const fail = k === "hm" && failHm;
      return scriptedCritique({ fail: (x) => fail && x === "hm", recommend: true }).provider.generate(req);
    },
  });
  const provider = guard({ inner, steps, ledger, save: () => writeAtomic(path.join(dir, "ledger.json"), JSON.stringify(ledger, null, 1)), dir, contract: null, db, owner, haltOnFailure: false });
  const deps = { provider: () => provider, store: createLocalStore(storeDir), pollCancelMs: 100 };
  const step = async () => { const ran = await processNextStudioTask(db, owner, () => undefined, deps); const r = await db.workflowRun.findFirst({ orderBy: { updatedAt: "desc" } }); return { ran, run: r }; };
  const ws = async (resume?: string) => (await loadWorkspace(db, OWNER, posting().id, { resume: resume ?? null }))!;
  try {
    const app = await db.application.findFirstOrThrow({ where: { userId: OWNER } });
    // 1. Generation through the real task path; shown immediately; raw persisted and consumed in the version's transaction.
    const q1 = await enqueueFreshGeneration(db, app.id);
    add("enqueue generation", q1.ok, q1.ok ? `queued ${q1.value.id}` : q1.message);
    const g = await step();
    const v1 = await db.resumeArtifact.findFirst({ where: { applicationId: app.id }, orderBy: { createdAt: "asc" } });
    const genMeta = (g.run?.result as { intel?: { pages?: { basis: string; final: number } }; direct?: { sent: string[]; requestHashes: string[] } } | null);
    add("generation", g.run?.status === "succeeded" && !!v1, `${g.run?.status}: ${g.run?.status === "succeeded" ? (g.run?.result as { versionId?: string })?.versionId : g.run?.errorMessage}`);
    add("measured PDF layout", genMeta?.intel?.pages?.basis === "measured", `generation pages ${genMeta?.intel?.pages?.final} (${genMeta?.intel?.pages?.basis}) with the Chromium renderer`);
    const rawGen = await db.documentCheck.findMany({ where: { provider: { startsWith: "intel:generation-raw:" } }, select: { result: true } });
    const rg = rawGen[0]?.result as { rawSha256?: string; raw?: string; consumedBy?: string } | undefined;
    add("raw generation persisted", rawGen.length === 1 && !!rg?.raw && rg.rawSha256 === sha256(rg.raw) && rg.consumedBy === v1?.id, `${rawGen.length} raw row; sha256 ${rg?.rawSha256 === sha256(rg?.raw ?? "") ? "verified" : "MISMATCH"}; consumed by ${rg?.consumedBy === v1?.id ? "v1" : rg?.consumedBy}`);
    const w1 = await ws(v1?.id);
    add("immediate display", w1.resume?.row.id === v1?.id && w1.resume?.intel.state === "running", `workspace shows v1 at once; review ${w1.resume?.intel.state}`);
    // 2. Automatic critique: ATS succeeds, HM fails → the failure is reported, the version stays, the ATS response is saved.
    const c1 = await step();
    add("critique failure reported", c1.run?.status === "failed" && /review|Hiring|transport/i.test(c1.run?.errorMessage ?? ""), `${c1.run?.status}: ${c1.run?.errorMessage?.slice(0, 120)}`);
    const atsRaw = await db.documentCheck.count({ where: { provider: { startsWith: "intel:ats-context-raw:" } } });
    const ctxRows = await db.documentCheck.count({ where: { provider: { startsWith: "intel:ats-context:" } } });
    add("ATS raw + context saved", atsRaw === 1 && ctxRows === 1, `${atsRaw} raw ATS response, ${ctxRows} saved interpretation`);
    const w2 = await ws(v1?.id);
    add("no review after failure", w2.resume?.intel.state === "failed" && !w2.resume?.intel.review, `state ${w2.resume?.intel.state}`);
    // 3. Raw-response recovery: lose the saved interpretation (as if the process died after receipt), then Retry review.
    await db.documentCheck.deleteMany({ where: { provider: { startsWith: "intel:ats-context:" } } });
    failHm = false;
    const q2 = await enqueueReview(db, app.id, v1!.id);
    add("retry review enqueued", q2.ok, q2.ok ? `run ${q2.value.id}${q2.value.existing ? " (joined)" : ""}` : q2.message);
    const c2 = await step();
    const calls = (c2.run?.result as { calls?: { sent: string[]; replayed: string[] } } | null)?.calls;
    add("raw recovery + retry without regeneration", c2.run?.status === "succeeded" && JSON.stringify(calls?.sent) === JSON.stringify(["hiring-review"]) && !!calls?.replayed.includes("ats-context") && (await db.resumeArtifact.count()) === 1,
      `${c2.run?.status}; sent ${JSON.stringify(calls?.sent)}, replayed ${JSON.stringify(calls?.replayed)} (ATS rebuilt from the saved response, 0 calls); still 1 version`);
    const w3 = await ws(v1?.id);
    const rev1 = w3.resume?.intel;
    add("v1 review current", rev1?.state === "current" && !!rev1.checkId, `state ${rev1?.state}; qualification ${JSON.stringify((rev1 as { v3?: { qualification?: { score: number | null } } })?.v3?.qualification?.score ?? null)}`);
    // HM independence on this document: the same request with and without the real ATS interpretation (0 calls).
    const evidence = await loadEvidence(db, OWNER);
    const job = (await loadJobContext(db, posting().id))!;
    const ctx = (await findAtsContext(db, { userId: OWNER, jobHash: job.hash, evidenceHash: evidence.hash, model: modelFor("professional", intelConfigFromEnv(), "atsContext"), ats: "v2" })).exact;
    const cenv = { evidence, userId: OWNER, layout: formatOf(evidence, app.id), now: new Date(), choice: modelFor("professional", intelConfigFromEnv(), "hiringReview"), id: ID, renderer: null };
    const doc = { key: "v1", job, content: (await ownedResume(db, OWNER, v1!.id))!.parsed };
    const [withCtx, without] = [await captureHm(cenv, doc, ctx), await captureHm(cenv, doc, null)];
    add("HM independent of ATS", !!ctx && withCtx.hash === without.hash, `HM request with the real interpretation ${withCtx.hash === without.hash ? "identical to" : "DIFFERS from"} the one without`);
    // 4. Apply the review's applicable recommendations as one new version.
    const result = rev1?.review as { recommendations?: { id: string; autoApplicable: boolean }[] } | null;
    const recs = (result?.recommendations ?? []).filter((r) => r.autoApplicable).map((r) => r.id);
    let ap = await applyResumeRecommendationsAction(db, OWNER, { checkId: rev1!.checkId!, recommendationIds: recs });
    if (!ap.ok && /regress/i.test(ap.message)) ap = await applyResumeRecommendationsAction(db, OWNER, { checkId: rev1!.checkId!, recommendationIds: recs, acceptRegressions: true });
    const v2 = await db.resumeArtifact.findFirst({ where: { applicationId: app.id }, orderBy: { createdAt: "desc" } });
    add("apply", ap.ok && !!v2 && v2.id !== v1!.id && v2.parentId === v1!.id, ap.ok ? `${recs.length} recommendation(s) → new version ${v2?.version}` : ap.message);
    const w4 = await ws(v2?.id), w4old = await ws(v1?.id);
    add("no stale review as current", w4.resume?.intel.state !== "current" && !w4.resume?.intel.review && w4old.resume?.intel.state === "current", `v2 review ${w4.resume?.intel.state} (stale: ${w4.resume?.intel.stale ? "shown as stale" : "none"}); v1 review stays current for v1`);
    // 5. Automatic reassessment: HM only (the interpretation is reused), qualification recomputed for v2.
    const c3 = await step();
    const calls3 = (c3.run?.result as { calls?: { sent: string[]; replayed: string[] } } | null)?.calls;
    const w5 = await ws(v2?.id);
    add("reassessment", c3.run?.status === "succeeded" && JSON.stringify(calls3?.sent) === JSON.stringify(["hiring-review"]) && w5.resume?.intel.state === "current", `${c3.run?.status}; sent ${JSON.stringify(calls3?.sent)}; v2 review ${w5.resume?.intel.state}`);
    const reviews = await db.documentCheck.findMany({ where: { provider: { startsWith: "intel:review:" } }, select: { artifactId: true } });
    add("reviews bound to versions", reviews.length === 2 && new Set(reviews.map((r) => r.artifactId)).size === 2, `${reviews.length} reviews on ${new Set(reviews.map((r) => r.artifactId)).size} versions`);
    // 6. Version comparison.
    const d = diffResumeVersions((await ownedResume(db, OWNER, v1!.id))!.parsed, (await ownedResume(db, OWNER, v2!.id))!.parsed);
    add("version comparison", d.items.length > 0 && !!w5.resume?.intel.comparison, `${d.items.length} change(s) in ${d.changedSections.join(", ")}; panel comparison ${w5.resume?.intel.comparison ? "present" : "absent"}`);
    // 7. Approval and 8. export (no provider call).
    const blocking = w5.resume?.review.blockingIssues.map((i) => i.id) ?? [];
    let apv = await approveVersion(db, OWNER, { kind: "resume", id: v2!.id, acknowledged: [] });
    if (!apv.ok && blocking.length) apv = await approveVersion(db, OWNER, { kind: "resume", id: v2!.id, acknowledged: blocking });
    add("approve", apv.ok, apv.ok ? `v${v2!.version} approved${blocking.length ? ` (${blocking.length} scripted claim(s) acknowledged)` : ""}` : apv.message);
    const before = ledger.attempts.length;
    const q3 = await enqueueExport(db, app.id, v2!.id);
    const e = await step();
    const files = await db.careerDocumentVersion.findMany({ where: { document: { applicationId: app.id } }, select: { structuredContent: true } });
    const forV2 = files.filter((f) => (f.structuredContent as { artifactId?: string } | null)?.artifactId === v2!.id);
    const exp = (e.run?.result as { exports?: { format: string }[]; checks?: { status: string }[] } | null);
    add("export", q3.ok && e.run?.task === "export" && e.run.status === "succeeded" && forV2.length === 2 && ledger.attempts.length === before && !!exp?.checks?.every((c) => c.status !== "fail"),
      `${e.run?.status}: ${exp?.exports?.map((x) => x.format).join(" + ")} of the approved v${v2!.version}; ${forV2.length} stored files bound to it; ${ledger.attempts.length - before} provider attempts`);
    add("no real provider calls", resolveCodexBinary(process.env) === null && ledger.attempts.length === steps.length && !ledger.refusals.length,
      `${ledger.attempts.length} scripted attempts, all through the guard in the planned order; no Codex binary was reachable in the dry run`);
    facts.captured = Object.fromEntries(Object.entries(captured).map(([k, v]) => [k, { hash: v.hash, chars: v.chars, est: codexInputTokens(v.chars), systemHash: sha256(v.system) }]));
    facts.hmSystem = captured.hm0 ? sha256(captured.hm0.system) : null;
    facts.v1 = v1?.id; facts.v2 = v2?.id; facts.diff = d.items.length;
    facts.ledger = ledger.attempts.map((a) => ({ n: a.n, step: a.step, est: a.est, ok: a.ok }));
    return { checks, facts, captured };
  } finally {
    await db.$disconnect();
    applyEnv(saved);
    await dropDb(DRY_DB);
    rmSync(storeDir, { recursive: true, force: true });
  }
}

/** Runs fn with the clock fixed at t (Date.now and new Date() without arguments); the code under test reads the date that way. */
async function atClock<T>(t: number, fn: () => Promise<T>): Promise<T> {
  const Real = Date;
  class Fixed extends Real { constructor(...a: unknown[]) { if (a.length) super(...(a as [string])); else super(t); } static now() { return t; } }
  globalThis.Date = Fixed as DateConstructor;
  try { return await fn(); } finally { globalThis.Date = Real; }
}
const record = (onReq: (req: GenerateRequest<unknown>) => void): StudioProvider => ({
  name: "codex", model: ID.model,
  async generate<T>(req: GenerateRequest<T>) { onReq(req as GenerateRequest<unknown>); return { ok: false, error: "planning capture: not sent", usage: { provider: "codex", model: ID.model, inputTokens: 0, outputTokens: 0, costUsd: 0, costNote: "not sent" } } as GenerateResult<T>; },
});
/**
 * 0 calls. The exact generation and ATS requests the Studio code builds for every hour of the next `hours`, on the acceptance
 * database (same functions and inputs as the worker task: runFreshGeneration with the Direct V2.1 switches, runAtsContext v2).
 */
async function sweep(hours: number, start = Math.floor(Date.now() / 36e5) * 36e5) {
  const db = prisma(ACC_DB);
  try {
    const evidence = await loadEvidence(db, OWNER);
    const app = await db.application.findFirstOrThrow({ where: { userId: OWNER } });
    const job = (await loadJobContext(db, app.jobId))!;
    const fmt = applicationFormat(evidence.letterPreferences as FormatPreferences, app.id);
    const cfg = intelConfigFromEnv(), genChoice = modelFor("professional", cfg, "generate"), atsChoice = modelFor("professional", cfg, "atsContext");
    const out: { gen: Window[]; ats: Window[]; sample: { gen: { chars: number; system: string }; ats: { chars: number; system: string } } | null } = { gen: [], ats: [], sample: null };
    const push = (list: Window[], t: number, hash: string) => {
      const last = list.at(-1), from = new Date(t).toISOString(), to = new Date(t + 36e5).toISOString();
      if (last && last.hash === hash && last.to === from) last.to = to; else list.push({ from, to, hash });
    };
    for (let h = 0; h < hours; h++) {
      const t = start + h * 36e5;
      let g: GenerateRequest<unknown> | null = null, a: GenerateRequest<unknown> | null = null;
      await atClock(t, async () => {
        await runFreshGeneration({ evidence, job, mode: "professional", choice: genChoice, makeProvider: () => record((r) => { g = r; }), template: fmt, pageLimit: 1, instruction: "", renderer: null, atsContext: null, direct: directSwitches("v2") });
        await runAtsContext({ provider: record((r) => { a = r; }), choice: atsChoice, userId: OWNER, evidence, job, reuse: null, pseudonyms: [], ats: "v2" });
      });
      if (!g || !a) die("planning capture produced no request");
      push(out.gen, t, requestHash(g!, ID)); push(out.ats, t, requestHash(a!, ID));
      out.sample ??= { gen: { chars: g!.system.length + g!.prompt.length, system: g!.system }, ats: { chars: a!.system.length + a!.prompt.length, system: a!.system } };
    }
    return out;
  } finally { await db.$disconnect(); }
}

async function plan() {
  if (!(await exists(ACC_DB))) die(`${ACC_DB} does not exist: run prepare first`);
  const dir = path.join(PRIV, "preflight", stamp());
  mkdirSync(dir, { recursive: true });
  const cfg = configCheck();
  const acc = await accChecks();
  const renderer = await createChromiumRenderer();
  let rendered = 0;
  try { rendered = (await renderer.render("<html><body><p>Acceptance renderer check</p></body></html>")).byteLength; } finally { await renderer.close(); }
  const dry = await dryRun(dir);
  const WINDOW_HOURS = 7 * 24;
  const sw = await sweep(WINDOW_HOURS);
  const excl = await workerExclusive();
  const after = await accChecks(); // the acceptance database is still untouched after the dry run
  const checks: Check[] = [
    { id: "configuration", ok: !cfg.problems.length, detail: cfg.problems.length ? cfg.problems.join(", ") : `${cfg.values.generator}, review ${cfg.values.reviewEngine}, ${cfg.values.critique}, eligibility ${cfg.values.eligibility}, evidence ${cfg.values.evidence}, corrective passes 0, fallback none, ${ID.model} (${ID.effort}) for generation, ATS and HM; Codex CLI ${cfg.values.codexCli ? "found" : "MISSING"}` },
    { id: "codex cli", ok: cfg.values.codexCli, detail: cfg.values.codexCli ? "Codex CLI present (not invoked)" : "Codex CLI not found" },
    { id: "renderer", ok: rendered > 1000, detail: `Chromium rendered a ${n(rendered)}-byte PDF` },
    ...acc.checks, excl, ...dry.checks.map((c) => ({ ...c, id: `dry: ${c.id}` })),
    { id: "acceptance db untouched by preflight", ok: after.checks.find((c) => c.id === "clean")?.ok === true, detail: after.checks.find((c) => c.id === "clean")?.detail ?? "" },
  ];
  const cap = dry.captured;
  const hmSystem = cap.hm0?.system;
  const contract: Contract = { gen: sw.gen, ats: sw.ats, hm: { systemHash: sha256(hmSystem ?? ""), schemaHash: schemaHash(reviewOutputSchemaV3) } };
  // The sweep must reproduce what the real worker path sent in the dry run (same code, same inputs, this hour).
  checks.push({ id: "exact requests = worker path", ok: approvedAt(cap.generate.hash, sw.gen) && approvedAt(cap.ats.hash, sw.ats),
    detail: `the dry run's generation and ATS requests ${approvedAt(cap.generate.hash, sw.gen) && approvedAt(cap.ats.hash, sw.ats) ? "equal" : "DIFFER from"} the planned exact hashes for this hour` });
  checks.push({ id: "date dependence", ok: true, detail: `over the next ${WINDOW_HOURS} h: generation ${sw.gen.length} exact request(s); ATS ${sw.ats.length} exact request(s) (its evidence pack ranks by recency); the guard accepts only the hash planned for the hour of sending` });
  const hmEst = [cap.hm0, cap.hm1, cap.hm2].filter(Boolean).map((x) => codexInputTokens(x.chars));
  const impl = implFingerprint();
  const approval = sha256(JSON.stringify({
    steps: STEPS.map((s) => [s.id, s.kind, s.cap]), ceilings: CEILINGS, model: ID, flags: FLAGS, contract, impl: impl.fingerprint,
    evidence: acc.facts.evidenceHash, snapshot: acc.facts.snapshot, job: (acc.facts.job as { hash: string }).hash, db: ACC_DB, staticFire: sha256(STATIC_FIRE.text),
    engines: { prompts: PROMPT_VERSIONS_V3, hiring: HIRING_RUBRIC_V3.id, ats: ATS_CONTEXT_RUBRIC_V2.id, qualification: QUALIFICATION_RUBRIC.id },
  })).slice(0, 16);
  const ok = checks.every((c) => c.ok);
  const est = { gen: codexInputTokens(sw.sample!.gen.chars), ats: codexInputTokens(sw.sample!.ats.chars) };
  const J = {
    prepared: new Date().toISOString(), ok, approvalHash: approval, implementation: impl, model: ID, flags: FLAGS, database: ACC_DB, applicationId: acc.facts.applicationId, job: acc.facts.job,
    evidence: { studioHash: acc.facts.evidenceHash, snapshot: acc.facts.snapshot, sourceSnapshot: acc.facts.sourceSnapshot, eligible: acc.facts.eligible, staticFire: STATIC_FIRE },
    steps: STEPS, ceilings: CEILINGS, contract,
    requests: {
      gen: { windows: contract.gen, chars: sw.sample!.gen.chars, est: est.gen, systemHash: sha256(sw.sample!.gen.system) },
      ats: { windows: contract.ats, chars: sw.sample!.ats.chars, est: est.ats, systemHash: sha256(sw.sample!.ats.system) },
      hm: { exact: false, systemHash: contract.hm.systemHash, schemaHash: contract.hm.schemaHash, rubric: HIRING_RUBRIC_V3.id, rubricHash: sha256(JSON.stringify(HIRING_RUBRIC_V3)).slice(0, 16), prompt: PROMPT_VERSIONS_V3.hiringReview, dryRunEstimates: hmEst },
    },
    checks, dryRun: dry.facts, preflightDir: dir,
  };
  writeAtomic(`${PLAN}.json`, JSON.stringify(J, null, 1));
  const L = [
    "# Final live Resume Studio acceptance: preflight and execution plan (0 calls; NOT approved)", "",
    `Approval hash **\`${approval}\`** · implementation \`${impl.fingerprint}\` (git ${impl.gitHead} plus uncommitted changes) · ${ID.provider} ${ID.model} (${ID.effort}) · database \`${ACC_DB}\` (local scratch).`, "",
    ok ? "**Preflight: all checks pass.**" : `**PREFLIGHT FAILED:** ${checks.filter((c) => !c.ok).map((c) => c.id).join(", ")}`, "",
    "| Check | Result | Detail |", "|---|---|---|", ...checks.map((c) => `| ${c.id} | ${c.ok ? "pass" : "**FAIL**"} | ${c.detail.replace(/\|/g, "/")} |`), "",
    "## Requests (4 provider attempts at most, one each, in this order)", "",
    "| # | Step | Request | Est. input | Cap in / out |", "|---|---|---|---|---|",
    `| 1 | ${STEPS[0].label} | exact, ${contract.gen.length} hash(es) over the window (below) | ${n(est.gen)} | ${n(STEPS[0].cap.input)} / ${n(STEPS[0].cap.output)} |`,
    `| 2 | ${STEPS[1].label} | exact, ${contract.ats.length} hash(es) over the window (below) | ${n(est.ats)} | ${n(STEPS[1].cap.input)} / ${n(STEPS[1].cap.output)} |`,
    `| 3 | ${STEPS[2].label} | contract (depends on v1) | ≈${n(hmEst[0] ?? 0)} on the dry-run document | ${n(STEPS[2].cap.input)} / ${n(STEPS[2].cap.output)} |`,
    `| 4 | ${STEPS[3].label} | contract (depends on the edited version) | as call 3 ± the edit | ${n(STEPS[3].cap.input)} / ${n(STEPS[3].cap.output)} |`, "",
    "**Exact request hashes by hour (UTC).** The ATS evidence pack orders evidence partly by recency, so its exact request changes as time passes; the plan computes the request the code builds for every hour of the approval window (0 calls) and the guard refuses any generation or ATS request that is not the one planned for the hour in which it is sent (or the adjacent hour). The run must start inside the window; otherwise the plan is re-run.", "",
    "| Request | From | To | Exact hash |", "|---|---|---|---|",
    ...contract.gen.map((w) => `| generation | ${w.from} | ${w.to} | \`${w.hash}\` |`),
    ...contract.ats.map((w) => `| ATS interpretation | ${w.from} | ${w.to} | \`${w.hash}\` |`), "",
    `**HM contract (calls 3 and 4; no exact hash exists before the document does):** system prompt sha256 \`${contract.hm.systemHash}\` (${PROMPT_VERSIONS_V3.hiringReview}); output schema sha256 \`${contract.hm.schemaHash}\`; rubric ${HIRING_RUBRIC_V3.id} (sha256 \`${J.requests.hm.rubricHash}\`).`,
    "Input construction (reviewPromptV3, fixed by the implementation fingerprint): the full posting, the submitted version's text, the factual and measured-layout checks of that version (Chromium PDF), and the eligible evidence pack of the Studio evidence snapshot " + `\`${acc.facts.evidenceHash}\`` + ". No ATS statuses, scores, keywords or readiness (verified in the dry run: identical request with and without a real interpretation).",
    "Run-time rules: the request must use the contract's system prompt and schema, stay under its cap, contain the text of the newest version of the application, and call 4 must review a different version than call 3. Every request is journaled with its full text and exact hash before it is sent.", "",
    `**Budget.** ${CEILINGS.providerAttempts} attempts, no retry, repair, corrective pass or fallback. Ceilings ${n(CEILINGS.inputTokens)} input and ${n(CEILINGS.outputTokens)} output including reasoning (sum of the per-call caps). Expected about ${n(Math.round((est.gen + est.ats + 2 * (hmEst[0] ?? 25_000)) * 0.89))} input after calibration (×0.89) and 20–28k output. The Codex CLI has no output limit flag: before each call the guard refuses unless the remaining output budget covers that call's cap. Time: about 6–9 minutes of model time.`, "",
    "## Execution (only after approval; from apps/web, three terminals)", "",
    "1. `node node_modules/tsx/dist/cli.mjs scripts/studio-acceptance.ts web` — the app on http://127.0.0.1:3310 against the scratch database.",
    `2. \`PROREZ_STUDIO_ACCEPTANCE_APPROVED=${approval} node node_modules/tsx/dist/cli.mjs scripts/studio-acceptance.ts worker\` — the only worker (Studio lane, guarded provider).`,
    `3. In the browser, workspace for "${(acc.facts.job as { title: string }).title}": Generate résumé (Professional, 1 page) → v1 shown → automatic critique → select the recommendations that are meaningful and supported (no forced project replacement) → Apply as a new version → automatic reassessment → compare v1 ↔ v2 → Approve → Export PDF and DOCX.`,
    "4. `node node_modules/tsx/dist/cli.mjs scripts/studio-acceptance.ts status` at any point (0 calls).", "",
    "Stop rules: any refusal, failed call, cap breach, out-of-order request, stale review shown as current or export of another version ends the run; nothing is retried. Production records and flags are not touched.",
  ];
  writeAtomic(`${PLAN}.md`, L.join("\n"));
  console.log(L.join("\n"));
  if (!ok) process.exitCode = 2;
}

// ---------------------------------------------------------------------------------------------------------------------------
// web / worker / status
// ---------------------------------------------------------------------------------------------------------------------------
function web() {
  const env = acceptanceEnv(process.env, ACC_DB);
  spawn(process.execPath, ["node_modules/next/dist/bin/next", "dev", "-H", "127.0.0.1", "-p", "3310"], { env: env as NodeJS.ProcessEnv, stdio: "inherit" });
}

async function worker() {
  const P = json<{ approvalHash: string; ok: boolean; contract: Contract; implementation: { fingerprint: string }; evidence: { studioHash: string } }>(`${PLAN}.json`);
  if (!P.ok) die("the preflight did not pass");
  if (process.env.PROREZ_STUDIO_ACCEPTANCE_APPROVED !== P.approvalHash) die(`PROREZ_STUDIO_ACCEPTANCE_APPROVED must equal the plan's approval hash ${P.approvalHash}`);
  if (implFingerprint().fingerprint !== P.implementation.fingerprint) die("the implementation changed since the plan; run plan again");
  const cfg = configCheck();
  if (cfg.problems.length || !cfg.values.codexCli) die(`configuration: ${cfg.problems.join(", ") || "Codex CLI missing"}`);
  const db = prisma(ACC_DB);
  if ((await loadEvidence(db, OWNER)).hash !== P.evidence.studioHash) die("the scratch evidence changed since the plan");
  const lock = new Client({ connectionString: dbUrl(ACC_DB) });
  await lock.connect();
  if (!(await lock.query("select pg_try_advisory_lock(hashtext('prorez-studio-acceptance-worker')) ok")).rows[0].ok) die("another acceptance worker holds the lock");
  mkdirSync(LIVE, { recursive: true });
  const file = path.join(LIVE, "ledger.json");
  const ledger: Ledger = existsSync(file) ? json<Ledger>(file) : { attempts: [], refusals: [], halted: null };
  const owner = "studio-acceptance-live";
  const real = codexProvider({ ...studioAiConfigFromEnv(), codexModel: ID.model, codexEffort: ID.effort });
  const guarded = guard({ inner: () => real, steps: STEPS, ledger, save: () => writeAtomic(file, JSON.stringify(ledger, null, 1)), dir: LIVE, contract: P.contract, db, owner, haltOnFailure: true });
  const refuseOther = (name: string): StudioProvider => ({ name: "codex", model: ID.model, async generate<T>() { ledger.refusals.push({ at: new Date().toISOString(), why: `provider ${name}` }); return { ok: false, error: `Not sent: only codex is approved (asked for ${name}).`, usage: { provider: "codex", model: ID.model, inputTokens: 0, outputTokens: 0, costUsd: 0, costNote: "not sent" } } as GenerateResult<T>; } });
  log("acceptance_worker_ready", { owner, approval: P.approvalHash, attemptsSoFar: ledger.attempts.length, halted: ledger.halted });
  const w = startStudioWorker(db, owner, (e, d) => log(e, d as Record<string, unknown>), { provider: (name) => (name === "codex" ? guarded : refuseOther(name)), store: createLocalStore(process.env.PROREZ_STORAGE_DIR!) });
  const stop = () => void w.stop().finally(() => lock.end().finally(() => db.$disconnect().finally(() => process.exit(0))));
  process.on("SIGINT", stop); process.on("SIGTERM", stop);
}

async function status() {
  const db = prisma(ACC_DB);
  try {
    const file = path.join(LIVE, "ledger.json");
    const ledger: Ledger | null = existsSync(file) ? json<Ledger>(file) : null;
    const runs = await db.workflowRun.findMany({ orderBy: { createdAt: "asc" }, select: { task: true, status: true, leaseOwner: true, errorMessage: true, createdAt: true, payload: true } });
    const versions = await db.resumeArtifact.findMany({ orderBy: { createdAt: "asc" }, select: { id: true, version: true, parentId: true, approvedAt: true } });
    const reviews = await db.documentCheck.findMany({ where: { provider: { startsWith: "intel:review:" } }, select: { artifactId: true, createdAt: true } });
    console.log(JSON.stringify({ attempts: ledger?.attempts.map((a) => ({ n: a.n, step: a.step, ok: a.ok, ms: a.ms, usage: a.usage })) ?? [], refusals: ledger?.refusals ?? [], halted: ledger?.halted ?? null,
      runs: runs.map((r) => ({ task: r.task, kind: (r.payload as { kind?: string; operation?: string } | null)?.kind ?? (r.payload as { operation?: string } | null)?.operation ?? null, status: r.status, worker: r.leaseOwner, error: r.errorMessage })),
      versions: versions.map((v) => ({ id: v.id, version: v.version, parent: v.parentId, approved: !!v.approvedAt })), reviews: reviews.map((r) => r.artifactId) }, null, 1));
  } finally { await db.$disconnect(); }
}

const main = { prepare, plan, web: async () => web(), worker, status }[MODE as "prepare"];
main().catch((e: unknown) => { console.error(e instanceof Error ? e.stack : String(e)); process.exit(1); });
