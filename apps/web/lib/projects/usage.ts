/** AI usage ledger and budget gate (Milestone 5 cost controls; extended for provider-level telemetry). */
import type { PrismaClient } from "../generated/prisma/client";
import type { AiUsageEvent } from "../telemetry/ai-usage";
import type { ProjectConfig } from "./config";

export interface RecordAiUsageInput {
  userId: string;
  buildId?: string | null;
  purpose: string;
  provider: string;
  model?: string | null;
  inputTokens?: number;
  outputTokens?: number;
  costUsd?: number;
  /** Optional structured provider telemetry (persisted when extended columns exist). */
  telemetry?: Partial<AiUsageEvent> | null;
}

export async function recordAiUsage(db: PrismaClient, row: RecordAiUsageInput) {
  if (row.provider === "local" || row.provider === "fixture") return;
  const base = {
    userId: row.userId,
    buildId: row.buildId ?? null,
    purpose: row.purpose,
    provider: row.provider,
    model: row.model ?? null,
    inputTokens: Math.round(row.inputTokens ?? 0),
    outputTokens: Math.round(row.outputTokens ?? 0),
    costUsd: Number((row.costUsd ?? 0).toFixed(4)),
  };
  await db.projectAiUsage.create({ data: base });
}

export async function aiSpend(db: PrismaClient, userId: string, now = new Date()) {
  const day = new Date(now.getTime() - 86_400_000);
  const month = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
  const [d, m] = await Promise.all([
    db.projectAiUsage.aggregate({ where: { userId, createdAt: { gte: day } }, _sum: { costUsd: true, inputTokens: true, outputTokens: true } }),
    db.projectAiUsage.aggregate({ where: { userId, createdAt: { gte: month } }, _sum: { costUsd: true } }),
  ]);
  return {
    last24h: Number(d._sum.costUsd ?? 0),
    month: Number(m._sum.costUsd ?? 0),
    tokens24h: Number(d._sum.inputTokens ?? 0) + Number(d._sum.outputTokens ?? 0),
  };
}

/** Refuses a call whose worst-case cost or daily token budget would be exceeded. */
export async function checkBudget(db: PrismaClient, userId: string, config: ProjectConfig, worstCaseUsd: number): Promise<string | null> {
  const s = await aiSpend(db, userId);
  const tokenBudget = Number(process.env.PROREZ_AI_DAILY_TOKEN_BUDGET ?? 0);
  if (Number.isFinite(tokenBudget) && tokenBudget > 0 && s.tokens24h >= tokenBudget) {
    return `AI token budget: ${s.tokens24h.toLocaleString()} tokens used in the last 24 h (limit ${tokenBudget.toLocaleString()}, PROREZ_AI_DAILY_TOKEN_BUDGET).`;
  }
  if (s.last24h + worstCaseUsd > config.dailyBudgetUsd) return `AI budget: $${s.last24h.toFixed(2)} used in the last 24 h; this call could exceed the $${config.dailyBudgetUsd} daily limit (PROREZ_AI_DAILY_BUDGET_USD).`;
  if (s.month + worstCaseUsd > config.monthlyBudgetUsd) return `AI budget: $${s.month.toFixed(2)} used this month; this call could exceed the $${config.monthlyBudgetUsd} monthly limit (PROREZ_AI_MONTHLY_BUDGET_USD).`;
  return null;
}
