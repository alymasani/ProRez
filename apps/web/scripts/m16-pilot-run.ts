/**
 * M16 live pilot runner. ISOLATED and GUARDED. Does nothing without PROREZ_PILOT_APPROVED=yes (set it only after the owner approves).
 *   sync     claim ONE index job and run it (read-only GitHub GETs, no AI)
 *   analyze  claim ONE analysis job, verify it against scripts/m16-pilot-config.ts, run it with the real Codex provider
 *   report   print and save the run record (no model call)
 * Safety: PILOT_DATABASE_URL must be local and named *pilot*; the GitHub token is the only secret read from .env.supabase.local
 * (DATABASE_URL and every other key in that file are ignored); only the `codex` provider can be built; model and effort must equal the approved
 * values; the job's budget, subsystems, provider list and commit must match the approval; every provider attempt is recorded.
 */
import "dotenv/config";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { PrismaPg } from "@prisma/adapter-pg";
import { parse } from "dotenv";
import { PrismaClient } from "../lib/generated/prisma/client";
import { createGithubClient } from "../lib/github/client";
import { loadGithubConnections } from "../lib/github/credentials";
import { processAnalysisJob } from "../lib/repo-ai/analyze";
import { claimNextAnalysisJob, createPrismaAnalysisStore } from "../lib/repo-ai/store";
import { productionProvider } from "../lib/repo-ai/worker";
import { claimNextSyncJob, createPrismaSyncStore } from "../lib/repo-index/prisma-store";
import { processJob, type GithubReader } from "../lib/repo-index/sync";
import { knownSecretValues } from "../lib/projects/qa";
import type { GenerateRequest, GenerateResult, StudioProvider } from "../lib/studio/providers";
import { studioAiConfigFromEnv } from "../lib/studio/providers";
import { APPROVED } from "./m16-pilot-config";

const die = (m: string): never => { console.error(`REFUSED: ${m}`); process.exit(3); };
const mode = process.argv[2] ?? "";
if (!["sync", "analyze", "report"].includes(mode)) die("usage: m16-pilot-run.ts sync|analyze|report");
if (mode !== "report" && process.env.PROREZ_PILOT_APPROVED !== "yes") die("PROREZ_PILOT_APPROVED=yes is not set. The owner has not approved a live run.");
const url = process.env.PILOT_DATABASE_URL ?? "";
let u: URL; try { u = new URL(url); } catch { u = new URL("postgresql://x@invalid/x"); }
if (!["127.0.0.1", "localhost"].includes(u.hostname) || !/pilot/.test(u.pathname)) die("PILOT_DATABASE_URL must be a local database whose name contains 'pilot'.");

// Only GitHub tokens are taken from the shared env file, never its database URLs or AI keys.
let tokens: Record<string, string> = {};
try { tokens = Object.fromEntries(Object.entries(parse(readFileSync(".env.supabase.local", "utf8"))).filter(([k]) => /^PROREZ_GITHUB_[A-Z0-9_]+_TOKEN$/.test(k))); } catch { /* none */ }
const env: Record<string, string | undefined> = { ...process.env, ...tokens, DATABASE_URL: url, PROREZ_STUDIO_FALLBACK: "none" };
delete env.OPENAI_API_KEY;
const db = new PrismaClient({ adapter: new PrismaPg({ connectionString: url }) });
const WORKER = "m16-pilot";
const OWNER = "00000000-0000-0000-0000-000000000001";
const stamp = new Date().toISOString().replace(/[:.]/g, "-");

interface Attempt { n: number; unit: string; ok: boolean; error: string | null; deterministic: boolean; requestedModel: string | null; servedModel: string | null; modelVerified: boolean | null; effort: string | null; inputTokens: number; cachedInputTokens: number; outputTokens: number; reasoningTokens: number; latencyMs: number; promptChars: number; remainingOutputBefore: number; remainingInputBefore: number }
const attempts: Attempt[] = [];
const HALT = "docs/m16/pilot/runs/HALT.json";
/** Output a single call must be able to use. The Codex CLI has NO max-output flag, so this pre-call floor is the only enforcement possible; one call can still overshoot. */
const MIN_CALL_OUTPUT = 4_000;
/** Errors caused by configuration, schema or authentication repeat identically on retry, so they stop the pilot until the cause is corrected. */
const DETERMINISTIC = /invalid[_ ]json[_ ]schema|invalid[_ ]request|schema|unsupported|not supported|unknown model|model.*(not found|does not exist|not available|unavailable)|could not start|ENOENT|EINVAL|log ?in|unauthori[sz]ed|\b40[0134]\b|not configured|not found \(set/i;
const unitOf = (req: { prompt: string }) => (req.prompt.startsWith("Repository ") ? "(repository overview)" : /^Subsystem: (\S+)/.exec(req.prompt)?.[1] ?? "?");

function recorder(inner: StudioProvider): StudioProvider {
  return {
    name: inner.name, model: inner.model,
    async generate<T>(req: GenerateRequest<T>): Promise<GenerateResult<T>> {
      const usedOut = attempts.reduce((n, a2) => n + a2.outputTokens, 0), usedIn = attempts.reduce((n, a2) => n + a2.inputTokens, 0);
      const base = { n: attempts.length + 1, unit: unitOf(req), remainingOutputBefore: APPROVED.maxOutputTokens - usedOut, remainingInputBefore: APPROVED.maxInputTokens - usedIn };
      const refuse = (why: string): GenerateResult<T> => ({ ok: false, error: why, usage: { provider: inner.name, model: inner.model, inputTokens: 0, outputTokens: 0, costUsd: 0, costNote: "not sent" } } as GenerateResult<T>);
      const prior = existsSync(HALT);
      if (prior || attempts.some((x) => x.deterministic)) return refuse("not authorised: pilot guard stopped after a deterministic failure; correct the cause and delete " + HALT + " before retrying");
      if (attempts.filter((x) => x.ok).length >= APPROVED.plannedCalls) return refuse("budget reached (pilot guard: 3 planned calls already succeeded)");
      if (base.remainingOutputBefore < MIN_CALL_OUTPUT) return refuse(`budget reached (pilot guard: only ${base.remainingOutputBefore} output tokens remain, a call needs about ${MIN_CALL_OUTPUT})`);
      const t0 = Date.now(); const r = await inner.generate(req); const x = r.usage as unknown as Record<string, unknown>;
      const deterministic = !r.ok && !(r as { cancelled?: boolean }).cancelled && DETERMINISTIC.test(r.error);
      attempts.push({ ...base, ok: r.ok, error: r.ok ? null : r.error.slice(0, 300), deterministic, requestedModel: (x.requestedModel as string) ?? null, servedModel: (x.servedModel as string) ?? null, modelVerified: (x.modelVerified as boolean) ?? null, effort: (x.effort as string) ?? null, inputTokens: r.usage.inputTokens, cachedInputTokens: (x.cachedInputTokens as number) ?? 0, outputTokens: r.usage.outputTokens, reasoningTokens: (x.reasoningTokens as number) ?? 0, latencyMs: (x.latencyMs as number) ?? Date.now() - t0, promptChars: req.system.length + req.prompt.length });
      if (deterministic) { mkdirSync("docs/m16/pilot/runs", { recursive: true }); writeFileSync(HALT, JSON.stringify({ at: new Date().toISOString(), unit: base.unit, error: (r as { error: string }).error.slice(0, 400) }, null, 2)); }
      return r;
    },
  };
}

async function main() {
  const now = () => new Date(); const log = (e: string, d?: Record<string, unknown>) => console.log(e, JSON.stringify(d ?? {}));
  const conns = loadGithubConnections(env);
  const reader = (name: string) => { const c = conns.find((x) => x.name === name); return c ? createGithubClient(c, (url2, init) => fetch(url2, init)) as unknown as GithubReader : null; };
  const known = () => [...knownSecretValues(env), ...conns.map((c) => c.token)];
  if (mode === "sync") {
    const job = await claimNextSyncJob(db, WORKER, now()); if (!job) return console.log(JSON.stringify({ ran: false }));
    const result = await processJob({ store: createPrismaSyncStore(db, WORKER), reader, now, log, knownSecrets: known() }, job);
    return console.log(JSON.stringify({ ran: true, result }));
  }
  if (mode === "analyze") {
    if (existsSync(HALT)) die(`${HALT} exists: a deterministic failure was recorded. Correct its cause, review the file, delete it, then retry.`);
    const cfg = studioAiConfigFromEnv(env);
    if (cfg.codexModel !== APPROVED.model || cfg.codexEffort !== APPROVED.effort) die(`model/effort must be ${APPROVED.model}/${APPROVED.effort}; configured ${cfg.codexModel}/${cfg.codexEffort}`);
    const job = await claimNextAnalysisJob(db, WORKER, now()); if (!job) return console.log(JSON.stringify({ ran: false }));
    const p = job.params as { commit?: string; providers?: string[]; subsystems?: string[]; budget?: { maxCalls: number; maxInputTokens: number; maxOutputTokens: number } };
    const bad: string[] = [];
    if (p.commit !== APPROVED.commit) bad.push("commit");
    if (JSON.stringify(p.providers) !== JSON.stringify([APPROVED.provider])) bad.push("providers");
    if (JSON.stringify([...(p.subsystems ?? [])].sort()) !== JSON.stringify([...APPROVED.subsystems].sort())) bad.push("subsystems");
    const b = p.budget; if (!b || b.maxCalls > APPROVED.maxCalls || b.maxInputTokens > APPROVED.maxInputTokens || b.maxOutputTokens > APPROVED.maxOutputTokens) bad.push("budget");
    if (bad.length) { await db.repositorySyncJob.updateMany({ where: { id: job.id }, data: { status: "failed", error: `blocked by pilot guard: ${bad.join(", ")}`, finishedAt: now(), leaseOwner: null } }); return die(`job does not match the approval: ${bad.join(", ")}`); }
    const t0 = Date.now();
    const result = await processAnalysisJob({ store: createPrismaAnalysisStore(db, WORKER), reader: (n) => reader(n), provider: (n) => { const x = n === "codex" ? productionProvider("codex", env) : null; return x ? recorder(x) : null; }, now, log, knownSecrets: known }, job);
    return console.log(JSON.stringify({ ran: true, result, wallMs: Date.now() - t0, attempts }));
  }
  // report
  const jobs = await db.repositorySyncJob.findMany({ where: { userId: OWNER }, orderBy: { createdAt: "asc" }, select: { id: true, kind: true, status: true, error: true, usage: true, params: true, attempts: true, createdAt: true, finishedAt: true } });
  const props = await db.contribution.findMany({ where: { userId: OWNER }, select: { id: true, title: true, state: true, ownership: true, subsystem: true, origin: true } });
  const analyses = await db.repositoryAnalysis.findMany({ where: { userId: OWNER }, select: { level: true, subsystem: true, provider: true, model: true, status: true, usage: true } });
  const out = { generatedAt: now().toISOString(), approved: APPROVED, jobs, analyses, contributions: props, autoApproved: props.filter((c) => c.state === "approved").length };
  mkdirSync("docs/m16/pilot/runs", { recursive: true }); const f = `docs/m16/pilot/runs/report-${stamp}.json`; writeFileSync(f, JSON.stringify(out, null, 2)); console.log(JSON.stringify(out, null, 2)); console.log(`saved ${f}`);
}
main().then(async () => { if (mode === "analyze" && attempts.length) { mkdirSync("docs/m16/pilot/runs", { recursive: true }); writeFileSync(`docs/m16/pilot/runs/attempts-${stamp}.json`, JSON.stringify(attempts, null, 2)); } await db.$disconnect(); }).catch(async (e) => { console.error(e instanceof Error ? e.message.replace(/[A-Za-z0-9_-]{24,}/g, "<redacted>") : e); await db.$disconnect(); process.exit(1); });
