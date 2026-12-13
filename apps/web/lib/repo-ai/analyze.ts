/**
 * Semantic analysis orchestration (M16F). A separate lane from deterministic indexing: it consumes a COMPLETE-or-partial snapshot
 * that the M16E lane already produced, never changes it, and has its own status, budget, retries and cancellation.
 *
 * Invariants:
 *  - Opt-in per job: a job without an explicit budget or without a provider the owner has authorised for this repository never calls a model.
 *  - Consent is re-read from the database before EVERY external request (guard.ts) and again before anything is persisted.
 *  - Only `selectSources` files of one pinned commit are ever sent; each blob is verified against its git SHA.
 *  - Results are cached by content + prompt/schema version + provider/model; unchanged subsystems are never re-sent.
 *  - A successful index is not a successful analysis: the job succeeds only when every unit was analysed or reused from cache.
 *  - Every write verifies the job lease (LeaseLostError); a worker whose lease was reassigned cannot commit.
 */
import { LOCAL_ANALYSIS, mayAnalyse } from "../github/consent";
import { GithubError } from "../github/client";
import { selectSources } from "../repo-index/build";
import { backoffMs, LeaseLostError, MAX_ATTEMPTS, sanitizeError, type GithubReader, type JobRow, type RepoRow } from "../repo-index/sync";
import type { RepositoryIndex } from "../repo-index/types";
import type { GenerateResult, StudioProvider } from "../studio/providers";
import { BudgetMeter, guardedChain, parseBudget, type AnalysisBudget, type UsageSummary } from "./guard";
import { buildOverviewPayload, buildSubsystemPayload, cacheKey, DEFAULT_PAYLOAD_LIMITS, selectContext, type BuiltPayload, type PayloadLimits } from "./payload";
import { OverviewOutput, SubsystemOutput, type Rejection, type ValidProposal } from "./types";
import { validateOverview, validateSubsystemOutput, type ValidOverview, type ValidUnderstanding } from "./validate";
import type { z } from "zod";

export interface AnalysisParams { commit: string; providers: string[]; budget: AnalysisBudget; subsystems?: string[]; maxSubsystems: number }
const COMMIT = /^[0-9a-f]{40}$/;
const PROVIDER_NAME = /^(gemini|openai|codex|claude|fixture)$/;
/** Parses the job parameters. `null` means the request is refused (no explicit budget, no explicit providers, or an unpinned revision). */
export function parseAnalysisParams(raw: unknown): { ok: true; value: AnalysisParams } | { ok: false; reason: string } {
  const p = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  if (typeof p.commit !== "string" || !COMMIT.test(p.commit)) return { ok: false, reason: "analysis must name a pinned 40-hex commit" };
  const providers = Array.isArray(p.providers) ? p.providers.filter((x): x is string => typeof x === "string") : [];
  if (!providers.length || providers.some((x) => !PROVIDER_NAME.test(x) || x === LOCAL_ANALYSIS) || new Set(providers).size !== providers.length) return { ok: false, reason: "analysis must name explicit providers (no automatic selection)" };
  const budget = parseBudget(p.budget);
  if (!budget) return { ok: false, reason: "no explicit model-call and token budget" };
  const subs = Array.isArray(p.subsystems) ? p.subsystems.filter((x): x is string => typeof x === "string").slice(0, 50) : undefined;
  return { ok: true, value: { commit: p.commit, providers, budget, subsystems: subs, maxSubsystems: typeof p.maxSubsystems === "number" && p.maxSubsystems > 0 ? Math.min(40, Math.floor(p.maxSubsystems)) : 12 } };
}

export type UnitStatus = "analyzed" | "cache" | "failed" | "skipped_budget" | "skipped_consent" | "skipped_no_sources" | "skipped_incomplete";
export interface UnitReport { level: "repository" | "subsystem"; subsystem: string | null; status: UnitStatus; proposals: number; rejections: number; estimatedInputTokens: number; sources: number; note?: string }
export interface UnitResult { understanding?: ValidUnderstanding; proposals?: ValidProposal[]; overview?: ValidOverview; rejections: Rejection[]; injectionSuspected?: string[]; omitted?: string[] }
export interface CacheEntry { cacheKey: string; level: "repository" | "subsystem"; subsystem: string | null; provider: string; model: string; result: UnitResult; usage: Partial<UsageSummary>; createdAt: Date }

export interface AnalysisOutcome {
  commit: string; indexStatus: "complete" | "partial"; status: "complete" | "partial" | "failed";
  units: UnitReport[]; fresh: CacheEntry[]; proposals: ValidProposal[]; overview: ValidOverview | null;
  usage: UsageSummary; cache: { hits: number; misses: number }; limitations: string[]; transientFailure: boolean;
}

export interface AnalysisStore {
  loadRepo(userId: string, repositoryId: string): Promise<RepoRow | null>;
  loadSnapshot(repositoryId: string, commit: string): Promise<RepositoryIndex | null>;
  /** Valid (not invalidated) entry, or null. */
  cacheGet(userId: string, repositoryId: string, key: string): Promise<CacheEntry | null>;
  extendLease(job: JobRow): Promise<boolean>;
  isCancelRequested(job: JobRow): Promise<boolean>;
  setProgress(job: JobRow, p: { phase: string; done: number; total: number }): Promise<void>;
  /** One transaction: lease verified, cache entries stored, proposals materialised idempotently, source status reconciled, job finished (or requeued). */
  commit(job: JobRow, repo: RepoRow, outcome: AnalysisOutcome, end: { job: "succeeded" | "failed"; note: string | null } | { requeueAt: Date; note: string }): Promise<void>;
  finish(job: JobRow, repo: RepoRow | null, status: "failed" | "cancelled", note: string): Promise<void>;
}

export interface AnalysisDeps {
  store: AnalysisStore;
  reader: (connection: string) => Pick<GithubReader, "getBlob"> | null;
  /** Concrete provider by name, or null when it is not configured. Never an automatic chain. */
  provider: (name: string) => StudioProvider | null;
  now: () => Date;
  log: (event: string, data?: Record<string, unknown>) => void;
  knownSecrets?: () => readonly string[];
  limits?: Partial<PayloadLimits>;
  maxAttempts?: number;
  sleep?: (ms: number) => Promise<void>;
}

/** Cached results derived from a provider are reusable only while that provider is still authorised for the repository. */
export function cacheUsable(entry: Pick<CacheEntry, "provider">, repo: Pick<RepoRow, "status" | "visibility" | "aiAuthorization">): boolean {
  return repo.status === "linked" && mayAnalyse({ visibility: repo.visibility, status: repo.status, aiAuthorization: repo.aiAuthorization, disclosure: "undecided" }, entry.provider).allowed;
}

const toConsent = (r: RepoRow) => ({ visibility: r.visibility, status: r.status, aiAuthorization: r.aiAuthorization, disclosure: r.disclosure });
const identityOf = (ps: StudioProvider[]) => ps.map((p) => `${p.name}:${p.model}${p.effort ? `:${p.effort}` : ""}`).join(">");

async function generate<T>(provider: StudioProvider, payload: BuiltPayload, schema: z.ZodType<T>, signal?: AbortSignal): Promise<GenerateResult<T>> {
  return provider.generate({ system: payload.system, prompt: payload.prompt, schema, signal });
}

export type AnalysisJob = JobRow & { params: unknown };
export async function processAnalysisJob(deps: AnalysisDeps, job: AnalysisJob): Promise<"succeeded" | "failed" | "cancelled" | "requeued" | "lease_lost"> {
  const { store, log } = deps;
  const max = deps.maxAttempts ?? MAX_ATTEMPTS;
  let repo: RepoRow | null = null;
  try {
    repo = await store.loadRepo(job.userId, job.repositoryId);
    if (!repo) { await store.finish(job, null, "failed", "repository not found for this user"); return "failed"; }
    if (repo.userRole !== "owner") { await store.finish(job, repo, "failed", "user is not authorised for repository analysis"); return "failed"; }
    if (repo.status !== "linked") { await store.finish(job, repo, "cancelled", `repository is ${repo.status}`); return "cancelled"; }
    const parsed = parseAnalysisParams(job.params);
    if (!parsed.ok) { await store.finish(job, repo, "failed", `blocked: ${parsed.reason}`); return "failed"; }
    const params = parsed.value;

    const reader = deps.reader(repo.connection);
    if (!reader) { await store.finish(job, repo, "failed", "no credential configured for this connection"); return "failed"; }
    const providers = params.providers.map((n) => deps.provider(n)).filter((p): p is StudioProvider => !!p);
    if (!providers.length) { await store.finish(job, repo, "failed", "blocked: none of the requested providers is configured"); return "failed"; }
    const consented = providers.filter((p) => mayAnalyse(toConsent(repo!), p.name).allowed);
    if (!consented.length) { await store.finish(job, repo, "failed", `blocked: the owner has not authorised ${providers.map((p) => p.name).join(", ")} for this ${repo.visibility} repository`); return "failed"; }
    if (await store.isCancelRequested(job)) { await store.finish(job, repo, "cancelled", "cancel requested"); return "cancelled"; }

    const index = await store.loadSnapshot(repo.id, params.commit);
    if (!index) { await store.finish(job, repo, "failed", "no indexed snapshot for that commit; run repository sync first"); return "failed"; }

    const meter = new BudgetMeter(params.budget);
    const known = () => deps.knownSecrets?.() ?? [];
    const chain = guardedChain(consented, {
      meter, knownSecrets: known,
      // Fresh read per request: revocation or exclusion during the run stops the very next call.
      consent: async (name) => { const fresh = await store.loadRepo(job.userId, job.repositoryId); if (!fresh || fresh.userRole !== "owner" || fresh.status !== "linked") return { allowed: false, reason: "repository is no longer linked" }; return mayAnalyse(toConsent(fresh), name); },
    }, { sleep: deps.sleep });
    if (!chain) { await store.finish(job, repo, "failed", "blocked: no usable provider"); return "failed"; }
    const identity = identityOf(consented);
    const limits: PayloadLimits = { ...DEFAULT_PAYLOAD_LIMITS, ...deps.limits };
    const fetchText = (sha: string) => reader.getBlob(repo!.owner, repo!.name, sha);

    const units: UnitReport[] = []; const fresh: CacheEntry[] = []; let hits = 0; let misses = 0; let transient = false;
    let overview: ValidOverview | null = null; let cachedOverview = false; let consecutiveFailures = 0; let halted: { kind: "budget" | "consent"; msg: string } | null = null;
    const cacheProposals: ValidProposal[] = [];
    const limitations: string[] = [];
    if (index.status === "partial") limitations.push("The deterministic snapshot is partial; subsystems may be missing files.");

    const subs = index.subsystems.filter((s) => (!params.subsystems || params.subsystems.includes(s.name))).sort((a, b) => b.files - a.files || a.name.localeCompare(b.name)).slice(0, params.maxSubsystems);
    const total = subs.length + 1; let done = 0;

    const step = async (): Promise<void> => {
      if (!(await store.extendLease(job))) throw new LeaseLostError();
      if (await store.isCancelRequested(job)) throw new CancelledByOwner();
      await store.setProgress(job, { phase: "semantic", done, total });
    };
    const readCache = async (key: string) => { const c = await store.cacheGet(job.userId, job.repositoryId, key); const cur = await store.loadRepo(job.userId, job.repositoryId); return c && cur && cacheUsable(c, cur) ? c : null; };

    // Level 1: repository overview.
    {
      await step();
      const sourceKey = index.files.filter((f) => f.category === "docs" && f.status === "analyzed" && /(^|\/)(readme|architecture|design|overview)[^/]*$/i.test(f.path)).slice(0, 3).map((f) => ({ path: f.path, blobSha: f.blobSha }));
      const key = cacheKey({ level: "repository", unit: "(repository)", unitKey: index.subsystems.map((s) => `${s.name}:${s.analysisKey}`).sort().join("|"), provider: identity, model: "", sources: sourceKey, config: { limits } });
      const cached = await readCache(key);
      if (cached?.result.overview) { hits++; overview = cached.result.overview; cachedOverview = true; units.push({ level: "repository", subsystem: null, status: "cache", proposals: 0, rejections: 0, estimatedInputTokens: 0, sources: sourceKey.length }); }
      else {
        misses++;
        const payload = await buildOverviewPayload(index, fetchText, known(), { ...limits, maxFiles: 3, maxBytes: 12_000, maxLinesPerFile: 160 });
        const r = await generate(chain, payload, OverviewOutput);
        if (!r.ok) { const refused = isRefusal(r.error); units.push({ level: "repository", subsystem: null, status: refused ? "skipped_consent" : "failed", proposals: 0, rejections: 0, estimatedInputTokens: payload.estimatedInputTokens, sources: payload.sources.size, note: r.error.slice(0, 200) }); transient ||= !refused && !r.cancelled; if (refused) halted = { kind: /budget/.test(r.error) ? "budget" : "consent", msg: r.error }; consecutiveFailures++; }
        else {
          const v = validateOverview(r.value, payload.sources, index.subsystems.map((s) => s.name)); overview = v.overview; consecutiveFailures = 0;
          fresh.push({ cacheKey: key, level: "repository", subsystem: null, provider: r.usage.routing?.selected ?? chain.name, model: r.usage.routing?.model ?? chain.model, result: { overview: v.overview, rejections: v.rejections, omitted: payload.omitted }, usage: { calls: 1, inputTokens: r.usage.inputTokens, outputTokens: r.usage.outputTokens }, createdAt: deps.now() });
          units.push({ level: "repository", subsystem: null, status: "analyzed", proposals: 0, rejections: v.rejections.length, estimatedInputTokens: payload.estimatedInputTokens, sources: payload.sources.size, ...(payload.omitted.length ? { note: `${payload.omitted.length} file(s) omitted` } : {}) });
        }
      }
      done++;
    }

    // Levels 2 and 3: per-subsystem understanding and accomplishment proposals. Unchanged subsystems are served from cache.
    for (const s of subs) {
      if (halted) { units.push({ level: "subsystem", subsystem: s.name, status: halted.kind === "budget" ? "skipped_budget" : "skipped_consent", proposals: 0, rejections: 0, estimatedInputTokens: 0, sources: 0, note: halted.msg.slice(0, 160) }); continue; }
      await step();
      const picks = selectSources(index, s.name, { maxFiles: limits.maxFiles, maxBytes: limits.maxBytes });
      if (!picks.some((p) => p.category === "source" || p.category === "firmware" || p.category === "test" || p.category === "infrastructure" || p.category === "ci")) {
        units.push({ level: "subsystem", subsystem: s.name, status: "skipped_no_sources", proposals: 0, rejections: 0, estimatedInputTokens: 0, sources: picks.length, note: "no implementation files to analyse" }); done++; continue;
      }
      const key = cacheKey({ level: "subsystem", unit: s.name, unitKey: s.analysisKey, provider: identity, model: "", sources: [...picks, ...selectContext(index, s.name)], config: { limits } });
      const cached = await readCache(key);
      if (cached?.result.proposals) { hits++; cacheProposals.push(...cached.result.proposals); units.push({ level: "subsystem", subsystem: s.name, status: "cache", proposals: cached.result.proposals.length, rejections: 0, estimatedInputTokens: 0, sources: picks.length }); done++; continue; }
      misses++;
      if (consecutiveFailures >= 2) { units.push({ level: "subsystem", subsystem: s.name, status: "failed", proposals: 0, rejections: 0, estimatedInputTokens: 0, sources: picks.length, note: "stopped after repeated provider failures" }); transient = true; continue; }
      const payload = await buildSubsystemPayload(index, s.name, fetchText, known(), limits);
      if (!payload.sources.size) { units.push({ level: "subsystem", subsystem: s.name, status: "failed", proposals: 0, rejections: 0, estimatedInputTokens: 0, sources: 0, note: `no readable pinned sources (${payload.omitted.slice(0, 2).join("; ")})` }); done++; continue; }
      const r = await generate(chain, payload, SubsystemOutput);
      if (!r.ok) {
        const budget = /budget reached/.test(r.error); const refused = isRefusal(r.error);
        units.push({ level: "subsystem", subsystem: s.name, status: budget ? "skipped_budget" : refused ? "skipped_consent" : "failed", proposals: 0, rejections: 0, estimatedInputTokens: payload.estimatedInputTokens, sources: payload.sources.size, note: r.error.slice(0, 200) });
        if (budget || refused) halted = { kind: budget ? "budget" : "consent", msg: r.error }; else { transient ||= !r.cancelled; consecutiveFailures++; }
        done++; continue;
      }
      consecutiveFailures = 0;
      const v = validateSubsystemOutput(r.value, payload.sources, s.name);
      fresh.push({ cacheKey: key, level: "subsystem", subsystem: s.name, provider: r.usage.routing?.selected ?? chain.name, model: r.usage.routing?.model ?? chain.model, result: { understanding: v.understanding, proposals: v.proposals, rejections: v.rejections, injectionSuspected: v.injectionSuspected, omitted: payload.omitted }, usage: { calls: 1, inputTokens: r.usage.inputTokens, outputTokens: r.usage.outputTokens }, createdAt: deps.now() });
      units.push({ level: "subsystem", subsystem: s.name, status: "analyzed", proposals: v.proposals.length, rejections: v.rejections.length, estimatedInputTokens: payload.estimatedInputTokens, sources: payload.sources.size, ...(payload.omitted.length ? { note: `${payload.omitted.length} file(s) omitted` } : {}) });
      done++;
    }
    const skipped = subs.length > params.maxSubsystems;
    if (index.subsystems.length > subs.length && !params.subsystems) limitations.push(`${index.subsystems.length - subs.length} smaller subsystem(s) were not analysed (limit ${params.maxSubsystems}).`);
    if (skipped) limitations.push("Subsystem limit reached.");

    const incomplete = units.some((u) => u.status === "failed" || u.status === "skipped_budget" || u.status === "skipped_consent");
    const anyOk = units.some((u) => u.status === "analyzed" || u.status === "cache");
    const outcome: AnalysisOutcome = {
      commit: index.commitSha, indexStatus: index.status, units, fresh, proposals: [], overview, usage: meter.u, cache: { hits, misses },
      limitations, status: !anyOk ? "failed" : incomplete || index.status === "partial" ? "partial" : "complete", transientFailure: transient,
    };

    // Re-check authority at commit time: nothing derived from a revoked provider is persisted.
    const cur = await store.loadRepo(job.userId, job.repositoryId);
    if (!cur || cur.status !== "linked" || cur.userRole !== "owner") { await store.finish(job, cur, "cancelled", "repository was excluded or disconnected during analysis"); return "cancelled"; }
    outcome.fresh = fresh.filter((e) => mayAnalyse(toConsent(cur), e.provider).allowed);
    if (outcome.fresh.length < fresh.length) { limitations.push("Results from a provider whose authorisation was revoked during the run were discarded."); outcome.status = outcome.status === "complete" ? "partial" : outcome.status; }
    outcome.proposals = [...cacheProposals, ...outcome.fresh.flatMap((e) => e.result.proposals ?? [])];
    if (!cachedOverview && overview && !outcome.fresh.some((e) => e.level === "repository")) outcome.overview = null;

    if (outcome.status !== "complete" && outcome.transientFailure && job.attempts < max) {
      await store.commit(job, cur, outcome, { requeueAt: new Date(deps.now().getTime() + backoffMs(job.attempts, null)), note: "retrying after provider failure; completed units are cached" });
      log("repo_ai_requeued", { job: job.id, units: units.length }); return "requeued";
    }
    const ok = outcome.status === "complete";
    await store.commit(job, cur, outcome, { job: ok ? "succeeded" : "failed", note: ok ? null : `partial: ${units.filter((u) => u.status !== "analyzed" && u.status !== "cache").map((u) => `${u.subsystem ?? "overview"} ${u.status}`).slice(0, 6).join(", ") || limitations[0] || "see report"}` });
    log("repo_ai_done", { job: job.id, status: outcome.status, calls: meter.u.calls, hits, misses });
    return ok ? "succeeded" : "failed";
  } catch (e) {
    if (e instanceof LeaseLostError) { log("repo_ai_lease_lost", { job: job.id }); return "lease_lost"; }
    if (e instanceof CancelledByOwner) { await store.finish(job, repo, "cancelled", "cancel requested"); return "cancelled"; }
    const msg = sanitizeError(e, deps.knownSecrets?.() ?? []);
    if (e instanceof GithubError && (e.health === "auth_failed" || e.health === "access_revoked" || e.health === "not_found")) { await store.finish(job, repo, "failed", msg).catch(() => undefined); return "failed"; }
    await store.finish(job, repo, "failed", msg).catch(() => undefined);
    log("repo_ai_failed", { job: job.id, error: msg });
    return "failed";
  }
}
class CancelledByOwner extends Error { constructor() { super("cancelled"); } }
const isRefusal = (e: string) => /^not authori[sz]ed|budget reached|payload still contains/.test(e);
