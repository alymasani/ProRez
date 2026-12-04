/**
 * AI provider status for the studio: which providers can run for this owner
 * (configuration + Gemini consent), Gemini consent records, and locally
 * observed usage for the current Pacific day (Gemini's quota day). Observed
 * usage is what ProRez sent and recorded; Google's actual remaining quota is
 * only visible in AI Studio.
 */
import type { PrismaClient } from "../generated/prisma/client";
import type { Evidence } from "./master";
import { GEMINI_CONSENT_VERSION, PROVIDER_NAMES, type ProviderName } from "./provider-meta";
import { fallbackChain, providerUnavailable, type StudioAiConfig } from "./providers";
import { startOfPacificDay } from "./router";

export function geminiConsent(evidence: Pick<Evidence, "letterPreferences">): { grantedAt: string; version: string } | null {
  const c = evidence.letterPreferences.aiConsent?.gemini;
  return c && c.version === GEMINI_CONSENT_VERSION ? c : null;
}

/** Why each provider cannot run for this owner now, or null. "auto" also needs Gemini consent. */
export function providerAvailability(config: StudioAiConfig, consented: boolean): Record<ProviderName, string | null> {
  const out = Object.fromEntries(PROVIDER_NAMES.map((p) => [p, providerUnavailable(p, config)])) as Record<ProviderName, string | null>;
  for (const p of ["gemini", "auto", "plan"] as const) if (!out[p] && !consented) out[p] = "Gemini needs your consent first (see “AI provider” in the studio).";
  return out;
}

export async function geminiRequestsToday(db: PrismaClient, userId: string, model: string, now = new Date()): Promise<number> {
  return db.projectAiUsage.count({ where: { userId, provider: "gemini", model, createdAt: { gte: startOfPacificDay(now) } } });
}

export interface UsageToday { provider: string; model: string | null; requests: number; inputTokens: number; outputTokens: number; costUsd: number }
export async function aiUsageToday(db: PrismaClient, userId: string, now = new Date()): Promise<UsageToday[]> {
  const rows = await db.projectAiUsage.groupBy({ by: ["provider", "model"], where: { userId, purpose: { startsWith: "studio_" }, createdAt: { gte: startOfPacificDay(now) } }, _count: { _all: true }, _sum: { inputTokens: true, outputTokens: true, costUsd: true } });
  return rows.map((r) => ({ provider: r.provider, model: r.model, requests: r._count._all, inputTokens: Number(r._sum.inputTokens ?? 0), outputTokens: Number(r._sum.outputTokens ?? 0), costUsd: Number(r._sum.costUsd ?? 0) }))
    .sort((a, b) => b.requests - a.requests);
}

export function geminiSettings(config: StudioAiConfig) {
  return {
    configured: !!config.gemini.key, model: config.gemini.model, secondaryModel: config.geminiSecondaryModel || null, tier: config.gemini.tier,
    freeOnly: config.freeOnly, fallback: fallbackChain(config), dailyCap: config.geminiDailyRequests || null, pseudonymize: config.geminiPseudonymize,
  };
}
