/** Worker processing of queued Project Builder tasks (AI planning and publication). */
import type { PrismaClient } from "../generated/prisma/client";
import type { ProjectConfig } from "./config";
import { ghCli, type GitHub } from "./github";
import { runPublication } from "./publish";
import { runIndependentReview } from "./review";
import { plannerFor, runBlueprint, runIdeation } from "./service";
import type { PlanningProvider } from "./providers/planner";

const MAX_ATTEMPTS = 3;

export async function claimTask(db: PrismaClient, owner: string, leaseMs: number, now = new Date()) {
  const rows = await db.$queryRaw<{ id: string }[]>`
    UPDATE project_tasks SET status = 'running', lease_owner = ${owner}, lease_expires_at = ${new Date(now.getTime() + leaseMs)}, heartbeat_at = ${now}, attempts = attempts + 1, updated_at = ${now}
    WHERE id = (SELECT id FROM project_tasks WHERE kind <> 'execute' AND attempts < ${MAX_ATTEMPTS}
      AND (status = 'queued' OR (status = 'running' AND lease_expires_at < ${now}))
      ORDER BY created_at, id FOR UPDATE SKIP LOCKED LIMIT 1)
    RETURNING id`;
  return rows[0]?.id ?? null;
}

export async function processNextTask(db: PrismaClient, owner: string, config: ProjectConfig, log: (e: string, f: Record<string, unknown>) => void, deps: { github?: GitHub; planner?: PlanningProvider; sweepStale?: boolean } = {}): Promise<boolean> {
  // Tasks that exhausted their attempts are failed rather than retried forever (gated on idle loops, M20.1F).
  if (deps.sweepStale !== false) {
    await db.projectTask.updateMany({ where: { status: { in: ["queued", "running"] }, attempts: { gte: MAX_ATTEMPTS }, leaseExpiresAt: { lt: new Date() } }, data: { status: "failed", error: "Gave up after repeated interruptions." } });
  }
  const id = await claimTask(db, owner, config.leaseMs);
  if (!id) return false;
  const task = await db.projectTask.findUniqueOrThrow({ where: { id } });
  const payload = task.payload as { provider?: "local" | "claude-code"; changeRequest?: string; publicationId?: string; executionId?: string };
  log("project_task_started", { taskId: id, kind: task.kind });
  let result: { ok: boolean; message?: string; value?: unknown };
  try {
    if (task.kind === "ideate") result = await runIdeation(db, task.userId, task.buildId, deps.planner ?? plannerFor(config, payload.provider), config);
    else if (task.kind === "blueprint") result = await runBlueprint(db, task.userId, task.buildId, deps.planner ?? plannerFor(config, payload.provider), payload.changeRequest, config);
    else if (task.kind === "publish" && payload.publicationId) result = await runPublication(db, payload.publicationId, deps.github ?? ghCli());
    else if (task.kind === "review" && payload.executionId) result = await runIndependentReview(db, payload.executionId, config);
    else result = { ok: false, message: `Unsupported task kind ${task.kind}.` };
  } catch (e) {
    result = { ok: false, message: e instanceof Error ? e.message : String(e) };
  }
  await db.projectTask.updateMany({ where: { id, leaseOwner: owner }, data: {
    status: result.ok ? "done" : "failed", error: result.ok ? null : (result.message ?? "Failed").slice(0, 1000),
    result: result.ok ? (result.value as object) ?? {} : undefined, leaseOwner: null, leaseExpiresAt: null,
  } });
  log("project_task_finished", { taskId: id, kind: task.kind, ok: result.ok });
  return true;
}
