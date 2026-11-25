/**
 * Project Builder lifecycle (Milestone 5). Every status change goes through
 * `transitionBuild`, a compare-and-swap on (id, status), so concurrent web and
 * worker updates cannot skip or reverse states.
 */
import type { Prisma, PrismaClient } from "../generated/prisma/client";
import { fail, type MutationResult } from "../mutations/result";

export const BUILD_STATUSES = [
  "draft", "analyzed", "proposals_ready", "proposal_selected", "blueprint_ready", "awaiting_approval", "approved",
  "queued", "preparing_workspace", "implementing", "testing", "repairing", "awaiting_review", "completed", "failed", "cancelled",
] as const;
export type BuildStatus = (typeof BUILD_STATUSES)[number];

const ACTIVE: BuildStatus[] = ["queued", "preparing_workspace", "implementing", "testing", "repairing"];
export const isActiveBuild = (s: string) => (ACTIVE as string[]).includes(s);

const T: Record<BuildStatus, readonly BuildStatus[]> = {
  draft: ["analyzed", "cancelled"],
  // Re-analysis and regeneration may move back to earlier planning states.
  analyzed: ["analyzed", "proposals_ready", "cancelled"],
  proposals_ready: ["analyzed", "proposals_ready", "proposal_selected", "cancelled"],
  proposal_selected: ["analyzed", "proposals_ready", "proposal_selected", "blueprint_ready", "cancelled"],
  blueprint_ready: ["analyzed", "proposals_ready", "proposal_selected", "blueprint_ready", "awaiting_approval", "cancelled"],
  awaiting_approval: ["blueprint_ready", "approved", "cancelled"],
  approved: ["blueprint_ready", "queued", "cancelled"],
  queued: ["preparing_workspace", "cancelled", "failed"],
  // → testing: a resumed build whose milestones are all verified goes straight to the final gate.
  preparing_workspace: ["implementing", "testing", "queued", "failed", "cancelled"],
  implementing: ["testing", "queued", "failed", "cancelled"],
  testing: ["implementing", "repairing", "awaiting_review", "queued", "failed", "cancelled"],
  repairing: ["testing", "queued", "failed", "cancelled"],
  awaiting_review: ["completed", "queued", "failed", "cancelled"],
  completed: [],
  failed: ["queued", "blueprint_ready", "cancelled"],
  cancelled: ["queued", "blueprint_ready"],
};

export function canTransitionBuild(from: string, to: BuildStatus): boolean {
  return (BUILD_STATUSES as readonly string[]).includes(from) && T[from as BuildStatus].includes(to);
}

type Db = PrismaClient | Prisma.TransactionClient;

/** Compare-and-swap transition. `from` may be a list of acceptable current states. */
export async function transitionBuild(
  db: Db, buildId: string, from: BuildStatus | readonly BuildStatus[], to: BuildStatus,
  data: Prisma.ProjectBuildUncheckedUpdateManyInput = {},
): Promise<MutationResult<{ id: string; from: BuildStatus }>> {
  const froms = (Array.isArray(from) ? from : [from]) as BuildStatus[];
  const current = await db.projectBuild.findUnique({ where: { id: buildId }, select: { status: true } });
  if (!current) return fail("not_found", "This project no longer exists.");
  const status = current.status as BuildStatus;
  if (!froms.includes(status) || !canTransitionBuild(status, to)) {
    return fail("invalid_transition", `A project that is ${status.replaceAll("_", " ")} cannot move to ${to.replaceAll("_", " ")}.`);
  }
  const updated = await db.projectBuild.updateMany({ where: { id: buildId, status }, data: { ...data, status: to, version: { increment: 1 } } });
  if (updated.count !== 1) return fail("version_conflict", "This project changed in another session. Reload and try again.");
  return { ok: true, value: { id: buildId, from: status } };
}

export const EXECUTION_STATUSES = ["queued", "running", "paused", "cancelling", "succeeded", "failed", "cancelled"] as const;
export type ExecutionStatus = (typeof EXECUTION_STATUSES)[number];
export const ACTIVE_EXECUTION: ExecutionStatus[] = ["queued", "running", "paused", "cancelling"];

export const BUILD_STATUS_LABELS: Record<BuildStatus, string> = {
  draft: "Draft", analyzed: "Gap analysis ready", proposals_ready: "Proposals ready", proposal_selected: "Proposal selected",
  blueprint_ready: "Blueprint ready", awaiting_approval: "Awaiting approval", approved: "Approved", queued: "Queued",
  preparing_workspace: "Preparing workspace", implementing: "Implementing", testing: "Testing", repairing: "Repairing",
  awaiting_review: "Awaiting review", completed: "Completed", failed: "Failed", cancelled: "Cancelled",
};
