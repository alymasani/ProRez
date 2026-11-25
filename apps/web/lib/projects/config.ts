/** Project Builder settings (env), with conservative defaults. */
import { homedir } from "node:os";
import path from "node:path";

const num = (v: string | undefined, d: number, min: number, max: number) => {
  const n = Number(v);
  return Number.isFinite(n) && v !== undefined && v !== "" ? Math.min(max, Math.max(min, n)) : d;
};

export interface ProjectConfig {
  planner: "local" | "claude-code";
  agent: "claude-code" | "fixture";
  plannerModel: string;
  agentModel: string;
  workspaceRoot: string;
  maxRepairs: number;
  agentTimeoutMs: number;
  agentBudgetUsd: number;
  plannerBudgetUsd: number;
  dailyBudgetUsd: number;
  monthlyBudgetUsd: number;
  stepTimeoutMs: number;
  installTimeoutMs: number;
  memory: string;
  cpus: string;
  pids: number;
  maxWorkspaceMb: number;
  leaseMs: number;
  heartbeatMs: number;
  maxConcurrent: number;
}

export function projectConfigFromEnv(env: Readonly<Record<string, string | undefined>> = process.env): ProjectConfig {
  return {
    planner: env.PROREZ_PLANNER_PROVIDER === "claude-code" ? "claude-code" : "local",
    agent: env.PROREZ_AGENT_PROVIDER === "fixture" ? "fixture" : "claude-code",
    plannerModel: env.PROREZ_PLANNER_MODEL || "sonnet",
    agentModel: env.PROREZ_AGENT_MODEL || "sonnet",
    workspaceRoot: path.resolve(/*turbopackIgnore: true*/ env.PROREZ_WORKSPACE_ROOT || path.join(homedir(), "ProRezWorkspaces")),
    maxRepairs: num(env.PROREZ_PROJECT_MAX_REPAIRS, 2, 0, 5),
    agentTimeoutMs: num(env.PROREZ_AGENT_TIMEOUT_SECONDS, 900, 30, 3600) * 1000,
    agentBudgetUsd: num(env.PROREZ_AGENT_CALL_BUDGET_USD, 2, 0.01, 20),
    plannerBudgetUsd: num(env.PROREZ_PLANNER_CALL_BUDGET_USD, 0.5, 0.01, 5),
    dailyBudgetUsd: num(env.PROREZ_AI_DAILY_BUDGET_USD, 5, 0, 500),
    monthlyBudgetUsd: num(env.PROREZ_AI_MONTHLY_BUDGET_USD, 40, 0, 5000),
    stepTimeoutMs: num(env.PROREZ_SANDBOX_STEP_SECONDS, 300, 10, 3600) * 1000,
    installTimeoutMs: num(env.PROREZ_SANDBOX_INSTALL_SECONDS, 600, 30, 3600) * 1000,
    memory: env.PROREZ_SANDBOX_MEMORY || "2g",
    cpus: env.PROREZ_SANDBOX_CPUS || "2",
    pids: num(env.PROREZ_SANDBOX_PIDS, 512, 64, 8192),
    maxWorkspaceMb: num(env.PROREZ_WORKSPACE_MAX_MB, 1024, 50, 20_000),
    leaseMs: num(env.PROREZ_PROJECT_LEASE_SECONDS, 600, 60, 7200) * 1000,
    heartbeatMs: num(env.PROREZ_PROJECT_HEARTBEAT_SECONDS, 30, 5, 600) * 1000,
    // Concurrency safety is demonstrated for one execution; more requires an explicit setting.
    maxConcurrent: num(env.PROREZ_PROJECT_MAX_CONCURRENT, 1, 1, 4),
  };
}
