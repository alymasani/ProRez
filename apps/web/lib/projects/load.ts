/** Read models for the Project Builder pages (owner-scoped, no side effects, no AI calls). */
import { readFile, realpath, stat } from "node:fs/promises";
import path from "node:path";
import type { PrismaClient } from "../generated/prisma/client";
import { projectConfigFromEnv } from "./config";
import { isGapAnalysisStale, type GapReport } from "./gap";
import { aiSpend } from "./usage";
import { listFiles } from "./workspace";
import { resolveClaudeBinary } from "./providers/claude-cli";
import type { Blueprint, Proposal } from "./schemas";

export async function loadBuilderDashboard(db: PrismaClient, userId: string) {
  const [builds, candidates, spend] = await Promise.all([
    db.projectBuild.findMany({ where: { userId }, orderBy: { updatedAt: "desc" }, take: 100, include: { job: { select: { title: true, company: true } }, publication: { select: { status: true, repoUrl: true } } } }),
    db.jobRecommendation.findMany({ where: { userId, category: { in: ["best", "transferable", "growth"] }, job: { isDemo: false, discoveryStatus: { notIn: ["dismissed", "expired"] } } }, include: { job: { select: { id: true, title: true, company: true } } }, orderBy: { score: "desc" }, take: 8 }),
    aiSpend(db, userId),
  ]);
  const config = projectConfigFromEnv();
  return { builds, candidates, spend, config: { planner: config.planner, agent: config.agent, agentModel: config.agentModel, daily: config.dailyBudgetUsd, monthly: config.monthlyBudgetUsd, claudeFound: !!resolveClaudeBinary(), workspaceRoot: config.workspaceRoot } };
}

/** Reads one generated file for display: path-confined to the workspace, text only, size-capped. */
export async function readWorkspaceFile(workspace: string, rel: string): Promise<{ path: string; content: string } | null> {
  if (!rel || rel.includes("\0") || path.isAbsolute(rel)) return null;
  const root = await realpath(workspace).catch(() => null);
  if (!root) return null;
  const target = await realpath(path.resolve(root, rel)).catch(() => null);
  if (!target || !target.startsWith(`${root}${path.sep}`) || target.includes(`${path.sep}.git${path.sep}`)) return null;
  const info = await stat(target);
  if (!info.isFile() || info.size > 200_000) return { path: rel, content: "(file too large to display)" };
  const buf = await readFile(target);
  if (buf.includes(0)) return { path: rel, content: "(binary file)" };
  return { path: rel, content: buf.toString("utf8") };
}

export async function loadBuild(db: PrismaClient, userId: string, buildId: string, file?: string | null) {
  const build = await db.projectBuild.findFirst({
    where: { id: buildId, userId },
    include: {
      job: { select: { id: true, title: true, company: true } }, gapAnalysis: true, publication: true,
      proposals: { orderBy: [{ batch: "desc" }, { rank: "asc" }] },
      blueprints: { orderBy: { version: "desc" }, select: { id: true, version: true, status: true, provider: true, changeNote: true, createdAt: true, approvedAt: true } },
      currentBlueprint: true, tasks: { orderBy: { createdAt: "desc" }, take: 5 },
    },
  });
  if (!build) return null;
  const executions = await db.projectExecution.findMany({ where: { buildId }, orderBy: { createdAt: "desc" }, take: 5 });
  const exec = executions[0] ?? null;
  const [events, tests, review] = exec ? await Promise.all([
    db.projectExecutionEvent.findMany({ where: { executionId: exec.id }, orderBy: { at: "desc" }, take: 200 }),
    db.projectTestResult.findMany({ where: { executionId: exec.id }, orderBy: { createdAt: "desc" }, take: 60 }),
    db.projectQualityReview.findFirst({ where: { executionId: exec.id }, orderBy: { createdAt: "desc" } }),
  ]) : [[], [], null];
  const files = exec?.workspacePath ? await listFiles(exec.workspacePath, 300).catch(() => []) : [];
  const viewed = exec?.workspacePath && file ? await readWorkspaceFile(exec.workspacePath, file) : null;
  const stale = build.gapAnalysisId ? await isGapAnalysisStale(db, userId, build.gapAnalysisId) : false;
  return {
    build, report: (build.gapAnalysis?.result ?? null) as GapReport | null, stale,
    proposals: build.proposals.map((p) => ({ ...p, proposal: p.content as unknown as Proposal, scores: p.scores as Record<string, unknown> })),
    blueprint: (build.currentBlueprint?.content ?? null) as Blueprint | null, executions, exec, events, tests, review, files, viewed,
  };
}
