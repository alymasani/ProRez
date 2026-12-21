/**
 * Resolver entry point for server callers (extension sessions and M21 preflight). Chooses v1 or v2 by flag, loads
 * the owner's knowledge base for the scanned questions (one narrow query), runs the pipeline, persists new AI
 * mappings as `proposed`, and records AI usage (best-effort, like every other usage site).
 */
import type { PrismaClient } from "../../generated/prisma/client";
import { recordAiUsage } from "../../projects/usage";
import type { FieldDescriptor, FillPlan } from "../protocol";
import type { ProfileFacts } from "../facts";
import { normalizeQuestion } from "../intents";
import { resolveFields, type BankEntry, type ResolveContext } from "../resolve";
import { AI_PROMPT_VERSION, type AiIdentifier } from "./ai";
import { aiIdentifierFromEnv, resolverV2Enabled } from "./config";
import { loadKnowledge, saveMappings } from "./knowledge";
import { workAuthAutofillEnabled } from "./legal";
import { resolvePlanV2, type PipelineStats } from "./pipeline";

type Env = Readonly<Record<string, string | undefined>>;

export interface ResolveDeps {
  env?: Env;
  /** Test seam: replaces the configured AI identifier (still only used when the AI fallback flag is on). */
  ai?: { identifier: AiIdentifier; provider: string; model: string } | null;
}

export interface ResolvedPlan { plan: FillPlan; version: "v1" | "v2"; stats: PipelineStats | null }

export async function resolvePlan(db: PrismaClient, userId: string, sessionId: string, descriptors: FieldDescriptor[], facts: ProfileFacts, bank: BankEntry[], ctx: ResolveContext, deps: ResolveDeps = {}): Promise<ResolvedPlan> {
  const env = deps.env ?? process.env;
  if (!resolverV2Enabled(env)) return { plan: resolveFields(sessionId, descriptors, facts, bank, ctx), version: "v1", stats: null };
  const knowledge = await loadKnowledge(db, userId, descriptors.map((d) => normalizeQuestion(d.label, ctx.company)), { now: ctx.now, scope: ctx.scope });
  const ai = deps.ai !== undefined ? deps.ai : aiIdentifierFromEnv(env);
  const r = await resolvePlanV2(sessionId, descriptors, facts, bank, { ...ctx, workAuth: workAuthAutofillEnabled(env) }, { knowledge, ai: ai?.identifier ?? null });
  if (r.proposedMappings.length) await saveMappings(db, userId, r.proposedMappings, ctx.now).catch((e) => console.warn("[autofill] saving field mappings failed", String(e).slice(0, 200)));
  if (r.stats.aiCalls && ai) {
    const u = r.stats.aiUsage;
    await recordAiUsage(db, {
      userId, purpose: "autofill_identify", provider: u?.provider ?? ai.provider, model: u?.model ?? ai.model,
      inputTokens: u?.inputTokens ?? 0, outputTokens: u?.outputTokens ?? 0, costUsd: u?.costUsd ?? 0,
      telemetry: { promptVersion: AI_PROMPT_VERSION, pipelineVersion: "autofill-resolver-v2" },
    }).catch(() => undefined);
  }
  return { plan: r.plan, version: "v2", stats: r.stats };
}
