/**
 * Project Builder service layer (owner-scoped). Server Actions and the worker
 * call these; every function verifies the build belongs to `userId` and moves
 * state only through `transitionBuild`.
 */
import type { PrismaClient } from "../generated/prisma/client";
import { fail, type MutationResult } from "../mutations/result";
import { analyzeJobForProject, type GapReport } from "./gap";
import { blueprintHash, sandboxCompatibility, validateBlueprint, type ExistingWork } from "./ideation";
import { buildConstraintsSchema, proposalSchema, TIERS, type Blueprint, type BuildConstraints, type Proposal, type Tier } from "./schemas";
import { ACTIVE_EXECUTION, transitionBuild, type BuildStatus } from "./state";
import { notifyProject } from "./notify";
import { claudePlanner, localPlanner, type PlanningProvider } from "./providers/planner";
import { projectConfigFromEnv, type ProjectConfig } from "./config";
import { checkBudget, recordAiUsage } from "./usage";
import { PROPOSAL_PROMPT_VERSION } from "./ideation";
import { notifyWorkerLane } from "../worker/pg-wakeup";

type Db = PrismaClient;
const ok = <T>(value: T) => ({ ok: true as const, value });

export async function ownedBuild(db: Db, userId: string, buildId: string) {
  const build = await db.projectBuild.findFirst({ where: { id: buildId, userId } });
  return build;
}

export function plannerFor(config: ProjectConfig, name?: "local" | "claude-code"): PlanningProvider {
  return (name ?? config.planner) === "claude-code" ? claudePlanner({ model: config.plannerModel, budgetUsd: config.plannerBudgetUsd }) : localPlanner;
}

/** 5A entry point: one open build per job (idempotent), with a fresh or cached gap analysis. */
export async function createBuildForJob(db: Db, userId: string, jobId: string): Promise<MutationResult<{ id: string; created: boolean }>> {
  const open = await db.projectBuild.findFirst({ where: { userId, jobId, status: { notIn: ["completed", "cancelled", "failed"] } }, orderBy: { createdAt: "desc" }, select: { id: true } });
  if (open) return ok({ id: open.id, created: false });
  const analysis = await analyzeJobForProject(db, userId, jobId);
  if (!analysis.ok) return analysis;
  const job = analysis.value.report.job;
  const build = await db.projectBuild.create({
    data: { userId, jobId, title: `Project for ${job.title} at ${job.company}`.slice(0, 200), status: "analyzed", gapAnalysisId: analysis.value.id, constraints: buildConstraintsSchema.parse({}) as object },
    select: { id: true },
  });
  return ok({ id: build.id, created: true });
}

export async function reanalyze(db: Db, userId: string, buildId: string): Promise<MutationResult<{ id: string; cached: boolean }>> {
  const build = await ownedBuild(db, userId, buildId);
  if (!build?.jobId) return fail("not_found", "This project or its job no longer exists.");
  const analysis = await analyzeJobForProject(db, userId, build.jobId);
  if (!analysis.ok) return analysis;
  const moved = await transitionBuild(db, buildId, ["analyzed", "proposals_ready", "proposal_selected", "blueprint_ready"], "analyzed", { gapAnalysisId: analysis.value.id });
  return moved.ok ? ok({ id: analysis.value.id, cached: analysis.value.cached }) : moved;
}

export async function updateConstraints(db: Db, userId: string, buildId: string, input: unknown, tier: unknown): Promise<MutationResult<{ id: string }>> {
  const build = await ownedBuild(db, userId, buildId);
  if (!build) return fail("not_found", "This project no longer exists.");
  if (!["analyzed", "proposals_ready", "proposal_selected", "blueprint_ready"].includes(build.status)) return fail("invalid_transition", "Constraints can only change before the blueprint is approved.");
  const parsed = buildConstraintsSchema.safeParse(input);
  if (!parsed.success) return fail("validation", parsed.error.issues[0]?.message ?? "Invalid constraints.");
  const t = (TIERS as readonly unknown[]).includes(tier) ? (tier as Tier) : build.tier;
  await db.projectBuild.updateMany({ where: { id: buildId, userId }, data: { constraints: parsed.data as object, tier: t, version: { increment: 1 } } });
  return ok({ id: buildId });
}

async function ideationInputs(db: Db, userId: string, build: { gapAnalysisId: string | null; constraints: unknown; tier: string; id: string }) {
  const analysis = build.gapAnalysisId ? await db.projectGapAnalysis.findUnique({ where: { id: build.gapAnalysisId } }) : null;
  if (!analysis) return null;
  const [skills, experiences, legacy, previous] = await Promise.all([
    db.userSkill.findMany({ where: { userId, verification: "user_confirmed" }, select: { skillId: true } }),
    db.experience.findMany({ where: { userId, kind: { in: ["project", "hackathon", "employment", "open_source", "research"] } }, select: { title: true, technologies: true, achievements: true, description: true } }),
    db.project.findMany({ where: { isDemo: false }, select: { name: true, technologies: true, description: true } }),
    db.projectProposal.findMany({ where: { buildId: build.id, status: "rejected" }, select: { content: true } }),
  ]);
  const existing: ExistingWork[] = [
    ...experiences.map((e) => ({ title: e.title, technologies: e.technologies, text: [e.description, ...e.achievements].join(" ") })),
    ...legacy.map((p) => ({ title: p.name, technologies: p.technologies, text: p.description })),
  ];
  const rejected = new Set(previous.map((p) => (p.content as { archetypeId?: string | null }).archetypeId).filter((x): x is string => !!x));
  return { report: analysis.result as unknown as GapReport, profile: { confirmed: new Set(skills.map((s) => s.skillId)) }, existing, constraints: buildConstraintsSchema.parse(build.constraints ?? {}) as BuildConstraints, tier: build.tier as Tier, exclude: rejected };
}

/** 5B: generates and persists a proposal batch. Explicit action only (never on page load). */
export async function runIdeation(db: Db, userId: string, buildId: string, planner: PlanningProvider, config: ProjectConfig = projectConfigFromEnv()): Promise<MutationResult<{ batch: number; count: number }>> {
  const build = await ownedBuild(db, userId, buildId);
  if (!build) return fail("not_found", "This project no longer exists.");
  if (!["analyzed", "proposals_ready", "proposal_selected", "blueprint_ready"].includes(build.status)) return fail("invalid_transition", "Proposals can only be regenerated before the blueprint is approved.");
  const input = await ideationInputs(db, userId, build);
  if (!input) return fail("validation", "Run the gap analysis first.");
  if (planner.name !== "local") {
    const budget = await checkBudget(db, userId, config, config.plannerBudgetUsd);
    if (budget) return fail("validation", budget);
  }
  const result = await planner.ideate(input);
  await recordAiUsage(db, { userId, buildId, purpose: "ideation", ...result.usage });
  if (!result.ok) return fail("unexpected", result.error);
  const last = await db.projectProposal.aggregate({ where: { buildId }, _max: { batch: true } });
  const batch = (last._max.batch ?? 0) + 1;
  await db.$transaction(async (tx) => {
    for (const [i, item] of result.items.entries()) {
      await tx.projectProposal.create({ data: {
        buildId, userId, batch, rank: i + 1, title: item.proposal.title, content: item.proposal as object,
        scores: { ...item.evaluation.scores, weights: item.evaluation.weights, novelty: item.evaluation.novelty, feasibility: item.evaluation.feasibility, explanation: item.evaluation.explanation } as object,
        totalScore: item.evaluation.total, provider: result.usage.provider, model: result.usage.model, promptVersion: PROPOSAL_PROMPT_VERSION,
      } });
    }
    const moved = await transitionBuild(tx as unknown as Db, buildId, ["analyzed", "proposals_ready", "proposal_selected", "blueprint_ready"], "proposals_ready", { selectedProposalId: null, currentBlueprintId: null });
    if (!moved.ok) throw new Error(moved.message);
  });
  await notifyProject(db, { userId, buildId, title: build.title, event: "proposals_ready", discriminator: String(batch), detail: `${result.items.length} project proposals are ready to compare: ${result.items.map((x) => x.proposal.title).join("; ")}.` });
  return ok({ batch, count: result.items.length });
}

export async function setProposalStatus(db: Db, userId: string, buildId: string, proposalId: string, status: "selected" | "rejected" | "saved" | "proposed"): Promise<MutationResult<{ id: string }>> {
  const build = await ownedBuild(db, userId, buildId);
  if (!build) return fail("not_found", "This project no longer exists.");
  const proposal = await db.projectProposal.findFirst({ where: { id: proposalId, buildId, userId } });
  if (!proposal) return fail("not_found", "That proposal no longer exists.");
  if (status !== "selected") {
    await db.projectProposal.update({ where: { id: proposalId }, data: { status } });
    if (build.selectedProposalId === proposalId) await transitionBuild(db, buildId, ["proposal_selected", "blueprint_ready"], "proposals_ready", { selectedProposalId: null, currentBlueprintId: null });
    return ok({ id: proposalId });
  }
  return db.$transaction(async (tx) => {
    const moved = await transitionBuild(tx as unknown as Db, buildId, ["proposals_ready", "proposal_selected", "blueprint_ready"], "proposal_selected", { selectedProposalId: proposalId, currentBlueprintId: null });
    if (!moved.ok) return moved;
    await tx.projectProposal.updateMany({ where: { buildId, status: "selected", id: { not: proposalId } }, data: { status: "proposed" } });
    await tx.projectProposal.update({ where: { id: proposalId }, data: { status: "selected" } });
    return ok({ id: proposalId });
  });
}

/** Owner edits to a proposal's objectives/technologies (validated; becomes the input to the blueprint). */
export async function editProposal(db: Db, userId: string, buildId: string, proposalId: string, patch: Partial<Pick<Proposal, "title" | "pitch" | "newTechnologies" | "deliverables">>): Promise<MutationResult<{ id: string }>> {
  const p = await db.projectProposal.findFirst({ where: { id: proposalId, buildId, userId } });
  if (!p) return fail("not_found", "That proposal no longer exists.");
  const next = proposalSchema.safeParse({ ...(p.content as object), ...patch });
  if (!next.success) return fail("validation", next.error.issues[0]?.message ?? "Invalid proposal.");
  await db.projectProposal.update({ where: { id: proposalId }, data: { content: next.data as object, title: next.data.title } });
  return ok({ id: proposalId });
}

/** 5C: generates a blueprint version for the selected proposal. */
export async function runBlueprint(db: Db, userId: string, buildId: string, planner: PlanningProvider, changeRequest?: string, config: ProjectConfig = projectConfigFromEnv()): Promise<MutationResult<{ id: string; version: number }>> {
  const build = await ownedBuild(db, userId, buildId);
  if (!build?.selectedProposalId) return fail("validation", "Select a proposal first.");
  if (!["proposal_selected", "blueprint_ready"].includes(build.status)) return fail("invalid_transition", "A blueprint can only be generated for a selected proposal before approval.");
  const proposalRow = await db.projectProposal.findUniqueOrThrow({ where: { id: build.selectedProposalId } });
  const analysis = await db.projectGapAnalysis.findUniqueOrThrow({ where: { id: build.gapAnalysisId! } });
  if (planner.name !== "local") {
    const budget = await checkBudget(db, userId, config, config.plannerBudgetUsd);
    if (budget) return fail("validation", budget);
  }
  const result = await planner.blueprint({ proposal: proposalRow.content as unknown as Proposal, report: analysis.result as unknown as GapReport, tier: build.tier as Tier, changeRequest });
  await recordAiUsage(db, { userId, buildId, purpose: "blueprint", ...result.usage });
  if (!result.ok) return fail("unexpected", result.error);
  return saveBlueprintVersion(db, userId, build.id, proposalRow.id, result.blueprint, result.usage.provider, result.usage.model, changeRequest ?? "Generated");
}

async function saveBlueprintVersion(db: Db, userId: string, buildId: string, proposalId: string, blueprint: Blueprint, provider: string, model: string | null, note: string) {
  return db.$transaction(async (tx) => {
    const last = await tx.projectBlueprint.aggregate({ where: { buildId }, _max: { version: true } });
    const version = (last._max.version ?? 0) + 1;
    const row = await tx.projectBlueprint.create({ data: { buildId, proposalId, userId, version, content: blueprint as object, contentHash: blueprintHash(blueprint), provider, model, changeNote: note.slice(0, 500) }, select: { id: true } });
    const moved = await transitionBuild(tx as unknown as Db, buildId, ["proposal_selected", "blueprint_ready", "awaiting_approval", "approved"], "blueprint_ready", { currentBlueprintId: row.id });
    if (!moved.ok) throw new Error(moved.message);
    return ok({ id: row.id, version });
  });
}

/** Owner edit: a new draft version (approved versions are immutable). */
export async function editBlueprint(db: Db, userId: string, buildId: string, content: unknown, note: string): Promise<MutationResult<{ id: string; version: number }>> {
  const build = await ownedBuild(db, userId, buildId);
  if (!build?.currentBlueprintId || !build.selectedProposalId) return fail("validation", "There is no blueprint to edit.");
  if (!["blueprint_ready", "awaiting_approval", "approved"].includes(build.status)) return fail("invalid_transition", "The blueprint can no longer be edited.");
  const proposal = await db.projectProposal.findUniqueOrThrow({ where: { id: build.selectedProposalId } });
  const v = validateBlueprint(content, (proposal.content as unknown as Proposal).targetRequirementIds);
  if (!v.ok) return fail("validation", v.errors.slice(0, 3).join(" "));
  return saveBlueprintVersion(db, userId, buildId, proposal.id, v.blueprint!, "owner-edit", null, note || "Edited by owner");
}

export async function requestBlueprintApproval(db: Db, userId: string, buildId: string): Promise<MutationResult<{ id: string }>> {
  const build = await ownedBuild(db, userId, buildId);
  if (!build?.currentBlueprintId) return fail("validation", "Generate a blueprint first.");
  const moved = await transitionBuild(db, buildId, "blueprint_ready", "awaiting_approval");
  if (!moved.ok) return moved;
  await notifyProject(db, { userId, buildId, title: build.title, event: "blueprint_awaiting_approval", discriminator: build.currentBlueprintId, detail: "The engineering blueprint is ready for your approval." });
  return ok({ id: buildId });
}

export interface BlueprintApprovalInput {
  confirmScope: boolean; confirmTechnologies: boolean; confirmExternalServices: boolean; confirmExecution: boolean;
  repoOwner: string; repoName: string; visibility: "private" | "public"; allowRegistryNetwork: boolean;
}

/** 5C approval: records the approved scope and makes the version immutable (DB trigger). */
export async function approveBlueprint(db: Db, userId: string, buildId: string, input: BlueprintApprovalInput): Promise<MutationResult<{ id: string }>> {
  const build = await ownedBuild(db, userId, buildId);
  if (!build?.currentBlueprintId) return fail("validation", "There is no blueprint to approve.");
  if (!input.confirmScope || !input.confirmTechnologies || !input.confirmExternalServices || !input.confirmExecution) return fail("validation", "Confirm the scope, technologies, external services and execution permissions.");
  if (!/^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/.test(input.repoOwner) || !/^[A-Za-z0-9._-]{1,100}$/.test(input.repoName)) return fail("validation", "Enter a valid GitHub owner and repository name.");
  const bp = await db.projectBlueprint.findUniqueOrThrow({ where: { id: build.currentBlueprintId } });
  const content = bp.content as unknown as Blueprint;
  if (content.networkPermission === "registry" && !input.allowRegistryNetwork) return fail("validation", "This blueprint installs dependencies from a package registry; allow registry network access for the install step or change the blueprint.");
  const incompatible = sandboxCompatibility(content);
  if (incompatible.length) return fail("validation", `${incompatible.join(" ")} Edit the blueprint or regenerate it with a change request.`);
  return db.$transaction(async (tx) => {
    const moved = await transitionBuild(tx as unknown as Db, buildId, "awaiting_approval", "approved");
    if (!moved.ok) return moved;
    await tx.projectBlueprint.updateMany({ where: { buildId, status: "approved", id: { not: bp.id } }, data: { status: "superseded" } });
    await tx.projectBlueprint.update({ where: { id: bp.id }, data: {
      status: "approved", approvedAt: new Date(),
      approval: { approvedBy: userId, contentHash: bp.contentHash, technologies: content.stack.map((s) => s.technology), externalServices: content.externalServices,
        network: content.networkPermission === "registry" ? "registry-install-only" : "none", repository: { owner: input.repoOwner, name: input.repoName, visibility: input.visibility },
        execution: { agent: projectConfigFromEnv().agent, sandbox: "docker", milestones: content.milestones.map((m) => m.key) } },
    } });
    return ok({ id: bp.id });
  });
}

/** 5D: queues an execution of the approved blueprint (one active execution per build). */
export async function queueBuild(db: Db, userId: string, buildId: string, options: { agent?: string; milestoneLimit?: number } = {}): Promise<MutationResult<{ executionId: string }>> {
  const build = await ownedBuild(db, userId, buildId);
  if (!build?.currentBlueprintId) return fail("validation", "There is no approved blueprint.");
  const bp = await db.projectBlueprint.findUniqueOrThrow({ where: { id: build.currentBlueprintId } });
  if (bp.status !== "approved") return fail("invalid_transition", "Approve the blueprint before building.");
  const config = projectConfigFromEnv();
  try {
    const res = await db.$transaction(async (tx) => {
      const moved = await transitionBuild(tx as unknown as Db, buildId, "approved", "queued");
      if (!moved.ok) return moved;
      const exec = await tx.projectExecution.create({ data: { buildId, blueprintId: bp.id, userId, agentProvider: options.agent ?? config.agent, agentModel: config.agentModel, usage: options.milestoneLimit ? { milestoneLimit: options.milestoneLimit } : {} }, select: { id: true } });
      return ok({ executionId: exec.id });
    });
    if (res.ok) notifyWorkerLane(db, "projects");
    return res;
  } catch (e) {
    if ((e as { code?: string }).code === "P2002") return fail("duplicate", "This project is already queued or running.");
    throw e;
  }
}

async function activeExecution(db: Db, userId: string, buildId: string) {
  return db.projectExecution.findFirst({ where: { buildId, userId, status: { in: ACTIVE_EXECUTION } }, orderBy: { createdAt: "desc" } });
}

/** Cancel: queued → cancelled at once; running → cancelling (the runner kills the agent/container). */
export async function cancelBuild(db: Db, userId: string, buildId: string): Promise<MutationResult<{ id: string }>> {
  const build = await ownedBuild(db, userId, buildId);
  if (!build) return fail("not_found", "This project no longer exists.");
  const exec = await activeExecution(db, userId, buildId);
  if (exec) {
    if (exec.status === "queued" || exec.status === "paused") {
      await db.projectExecution.updateMany({ where: { id: exec.id, status: exec.status }, data: { status: "cancelled", finishedAt: new Date(), cancelRequestedAt: new Date() } });
    } else {
      await db.projectExecution.updateMany({ where: { id: exec.id, status: { in: ["running", "cancelling"] } }, data: { status: "cancelling", cancelRequestedAt: new Date() } });
      return ok({ id: exec.id }); // the runner finishes the cancellation and moves the build
    }
  }
  const moved = await transitionBuild(db, buildId, build.status as BuildStatus, "cancelled");
  return moved.ok ? ok({ id: buildId }) : moved;
}

export async function pauseBuild(db: Db, userId: string, buildId: string): Promise<MutationResult<{ id: string }>> {
  const exec = await activeExecution(db, userId, buildId);
  if (!exec || !["queued", "running"].includes(exec.status)) return fail("invalid_transition", "Only a queued or running build can be paused.");
  if (exec.status === "queued") await db.projectExecution.updateMany({ where: { id: exec.id, status: "queued" }, data: { status: "paused" } });
  else await db.projectExecution.updateMany({ where: { id: exec.id }, data: { pauseRequested: true } });
  return ok({ id: exec.id });
}

export async function resumeBuild(db: Db, userId: string, buildId: string): Promise<MutationResult<{ id: string }>> {
  const exec = await activeExecution(db, userId, buildId);
  if (!exec || exec.status !== "paused") return fail("invalid_transition", "This build is not paused.");
  await db.projectExecution.updateMany({ where: { id: exec.id, status: "paused" }, data: { status: "queued", pauseRequested: false, leaseOwner: null, leaseExpiresAt: null } });
  notifyWorkerLane(db, "projects");
  return ok({ id: exec.id });
}

/** Retry a failed/cancelled build from its last verified milestone, reusing the workspace. */
export async function retryBuild(db: Db, userId: string, buildId: string): Promise<MutationResult<{ executionId: string }>> {
  const build = await ownedBuild(db, userId, buildId);
  if (!build || !["failed", "cancelled"].includes(build.status)) return fail("invalid_transition", "Only failed or cancelled builds can be retried.");
  const last = await db.projectExecution.findFirst({ where: { buildId, userId }, orderBy: { createdAt: "desc" } });
  if (!last) return fail("validation", "This project has never been built; approve and queue it instead.");
  try {
    return await db.$transaction(async (tx) => {
      const moved = await transitionBuild(tx as unknown as Db, buildId, ["failed", "cancelled"], "queued");
      if (!moved.ok) return moved;
      const exec = await tx.projectExecution.create({ data: {
        buildId, blueprintId: last.blueprintId, userId, agentProvider: last.agentProvider, agentModel: last.agentModel,
        workspacePath: last.workspacePath, milestoneIndex: last.milestoneIndex, verifiedCommit: last.verifiedCommit, usage: { retryOf: last.id, ...(last.usage as object) },
      }, select: { id: true } });
      return ok({ executionId: exec.id });
    });
  } catch (e) {
    if ((e as { code?: string }).code === "P2002") return fail("duplicate", "This project is already queued or running.");
    throw e;
  }
}

/**
 * Continue a bounded build (run with a milestone limit) from its last verified
 * milestone, reusing the workspace: completed milestones are never regenerated.
 * Any unapproved publication review is discarded because it is bound to the
 * older commit; an approved or in-flight publication blocks continuation.
 */
export async function continueBuild(db: Db, userId: string, buildId: string): Promise<MutationResult<{ executionId: string; from: number }>> {
  const build = await ownedBuild(db, userId, buildId);
  if (!build?.currentBlueprintId || build.status !== "awaiting_review") return fail("invalid_transition", "Only a built project awaiting review can be continued.");
  const last = await db.projectExecution.findFirst({ where: { buildId, userId, status: "succeeded" }, orderBy: { finishedAt: "desc" } });
  if (!last?.workspacePath || !last.verifiedCommit) return fail("validation", "There is no verified build to continue.");
  const bp = await db.projectBlueprint.findUniqueOrThrow({ where: { id: last.blueprintId } });
  const total = (bp.content as unknown as Blueprint).milestones.length;
  if (last.milestoneIndex >= total) return fail("invalid_transition", "Every milestone is already built.");
  const pub = await db.projectPublication.findUnique({ where: { buildId } });
  if (pub && ["approved", "publishing", "published"].includes(pub.status)) return fail("invalid_transition", "A publication is approved or in progress; it must finish before continuing.");
  try {
    return await db.$transaction(async (tx) => {
      if (pub) await tx.projectPublication.delete({ where: { id: pub.id } });
      const moved = await transitionBuild(tx as unknown as Db, buildId, "awaiting_review", "queued");
      if (!moved.ok) return moved;
      const exec = await tx.projectExecution.create({ data: {
        buildId, blueprintId: last.blueprintId, userId, agentProvider: last.agentProvider, agentModel: last.agentModel,
        workspacePath: last.workspacePath, milestoneIndex: last.milestoneIndex, verifiedCommit: last.verifiedCommit, usage: { continuedFrom: last.id },
      }, select: { id: true } });
      return ok({ executionId: exec.id, from: last.milestoneIndex });
    });
  } catch (e) {
    if ((e as { code?: string }).code === "P2002") return fail("duplicate", "This project is already queued or running.");
    throw e;
  }
}

/** Queues AI planning work for the desktop worker (claude-code planner), deduplicated per kind. */
export async function enqueuePlanningTask(db: Db, userId: string, buildId: string, kind: "ideate" | "blueprint" | "review", payload: object = {}): Promise<MutationResult<{ id: string }>> {
  const build = await ownedBuild(db, userId, buildId);
  if (!build) return fail("not_found", "This project no longer exists.");
  const rows = await db.$queryRaw<{ id: string }[]>`
    INSERT INTO project_tasks (id, build_id, user_id, kind, payload) VALUES (gen_random_uuid(), ${buildId}::uuid, ${userId}::uuid, ${kind}, ${JSON.stringify(payload)}::jsonb)
    ON CONFLICT (build_id, kind) WHERE status IN ('queued', 'running') DO NOTHING RETURNING id`;
  if (!rows.length) return fail("duplicate", "This planning step is already queued.");
  notifyWorkerLane(db, "projects");
  return ok({ id: rows[0].id });
}
