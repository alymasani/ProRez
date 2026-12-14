/**
 * Semantic analysis lane (M16F). Opt-in: PROREZ_REPO_AI_ENABLED=true (default off). It only ever processes jobs the owner explicitly
 * enqueued with a pinned commit, named providers and an explicit budget, for providers the owner has authorised on that repository.
 * It never schedules itself, never selects providers automatically, and runs one job at a time so résumé, discovery and application
 * work in the same process is not starved. Providers are constructed individually (never the "auto" chain) so each is consent-guarded.
 */
import type { PrismaClient } from "../generated/prisma/client";
import { createGithubClient } from "../github/client";
import { loadGithubConnections } from "../github/credentials";
import { knownSecretValues } from "../projects/qa";
import type { GithubReader } from "../repo-index/sync";
import { geminiProvider } from "../studio/gemini";
import { intelConfigFromEnv, OPERATION_POLICY, isReasoningEffort } from "../intelligence/config";
import { claudeCodeProvider, codexProvider, openAiProvider, providerUnavailable, studioAiConfigFromEnv, type ProviderName, type StudioProvider } from "../studio/providers";
import { processAnalysisJob, type AnalysisDeps } from "./analyze";
import { claimNextAnalysisJob, createPrismaAnalysisStore } from "./store";
import { createIdleBackoff, createIntervalGate, createLaneWakeup, type LaneWakeup, type WorkerLane } from "../worker/backoff";
import { markEvidenceMutated } from "../cache/evidence-cache";

export interface RepoAiLane { stop(): Promise<void> }

/** Concrete provider by name, or null when not configured. "fixture" and "auto" are never available in production. */
export function productionProvider(name: string, env: Readonly<Record<string, string | undefined>>): StudioProvider | null {
  const config = studioAiConfigFromEnv(env);
  if (name !== "gemini" && name !== "openai" && name !== "codex" && name !== "claude") return null;
  if (providerUnavailable(name as ProviderName, config, env)) return null;
  // GitHub evidence extraction: the preferred intelligence model at low effort (PROREZ_REPO_AI_MODEL / PROREZ_REPO_AI_EFFORT override).
  const effort = env.PROREZ_REPO_AI_EFFORT?.trim();
  const codex = { ...config, codexModel: env.PROREZ_REPO_AI_MODEL?.trim() || intelConfigFromEnv(env).solModel, codexEffort: isReasoningEffort(effort) ? effort : OPERATION_POLICY.githubEvidence.effort };
  return name === "gemini" ? geminiProvider(config.gemini) : name === "openai" ? openAiProvider(config) : name === "codex" ? codexProvider(codex) : claudeCodeProvider(config);
}

export function startRepositoryAnalysisWorker(
  db: PrismaClient,
  owner: string,
  log: AnalysisDeps["log"],
  env: Readonly<Record<string, string | undefined>> = process.env,
  opts: { wakeup?: LaneWakeup<WorkerLane> } = {},
): RepoAiLane | null {
  if (env.PROREZ_REPO_AI_ENABLED !== "true") return null;
  const pollMs = Math.max(5_000, Number(env.PROREZ_REPO_AI_POLL_MS) || 20_000);
  const maxMs = Math.max(pollMs, Number(env.PROREZ_REPO_AI_IDLE_MAX_MS) || 120_000);
  const abort = new AbortController();
  const wakeup = opts.wakeup ?? createLaneWakeup<WorkerLane>();
  const backoff = createIdleBackoff({ baseMs: pollMs, maxMs });
  const staleGate = createIntervalGate(60_000);
  const connections = () => loadGithubConnections(env);
  const known = () => [...knownSecretValues(env), ...connections().map((c) => c.token)];
  const reader = (name: string): Pick<GithubReader, "getBlob"> | null => { const c = connections().find((x) => x.name === name); return c ? (createGithubClient(c, (url, init) => fetch(url, init)) as unknown as GithubReader) : null; };
  const deps: AnalysisDeps = { store: createPrismaAnalysisStore(db, owner), reader, provider: (n) => productionProvider(n, env), now: () => new Date(), log, knownSecrets: known };
  const tick = async () => {
    if (abort.signal.aborted) return false;
    try {
      const job = await claimNextAnalysisJob(db, owner, new Date(), { sweepStale: staleGate.due() });
      if (!job) return false;
      log("repo_ai_start", { job: job.id, repository: job.repositoryId, attempt: job.attempts });
      log("repo_ai_result", { job: job.id, result: await processAnalysisJob(deps, job) });
      markEvidenceMutated(db, job.userId);
      return true;
    } catch (e) { log("repo_ai_error", { error: e instanceof Error ? e.message.slice(0, 200) : "error" }); return false; }
  };
  const current = (async () => {
    while (!abort.signal.aborted) {
      if (await tick()) { backoff.reset(); continue; }
      if (abort.signal.aborted) break;
      const woken = await wakeup.wait("repoAi", backoff.next(false), abort.signal);
      if (woken) backoff.reset();
    }
  })();
  return { stop: async () => { abort.abort(); await current; } };
}
