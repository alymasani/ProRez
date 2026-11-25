"use server";

/** Project Builder mutations (Milestone 5). Owner session + same-origin only; every intent is validated. */
import { refresh } from "next/cache";
import { z } from "zod";
import { requireMutationAccess } from "@/lib/auth/server-actor";
import { getPrisma } from "@/lib/db/client";
import { fail, type MutationResult } from "@/lib/mutations/result";
import { projectConfigFromEnv } from "@/lib/projects/config";
import { localPlanner } from "@/lib/projects/providers/planner";
import { acceptProject, approvePublication, preparePublication } from "@/lib/projects/publish";
import {
  approveBlueprint, cancelBuild, createBuildForJob, editBlueprint, enqueuePlanningTask, pauseBuild, queueBuild, reanalyze,
  requestBlueprintApproval, resumeBuild, retryBuild, continueBuild, runBlueprint, runIdeation, setProposalStatus, updateConstraints,
} from "@/lib/projects/service";

const uuid = z.uuid();
const list = (v: FormDataEntryValue | null) => String(v ?? "").split(",").map((s) => s.trim()).filter(Boolean).slice(0, 15);

export async function projectBuilderAction(form: FormData): Promise<MutationResult<{ id?: string } & Record<string, unknown>>> {
  const gate = await requireMutationAccess();
  if (!gate.ok) return fail(gate.code, gate.message);
  const userId = gate.actor.userId;
  if (!userId) return fail("forbidden", "Sign in to use the Project Builder.");
  const db = getPrisma();
  const intent = String(form.get("intent") ?? "");
  const config = projectConfigFromEnv();
  if (intent === "create") {
    const jobId = z.string().min(1).max(200).safeParse(form.get("jobId"));
    if (!jobId.success) return fail("validation", "Choose a job.");
    const r = await createBuildForJob(db, userId, jobId.data);
    if (r.ok) refresh();
    return r;
  }
  const buildId = uuid.safeParse(form.get("buildId"));
  if (!buildId.success) return fail("validation", "Unknown project.");
  const id = buildId.data;
  const provider = form.get("provider") === "claude-code" ? "claude-code" : "local";
  let result: MutationResult<Record<string, unknown>>;
  try {
    switch (intent) {
      case "reanalyze": result = await reanalyze(db, userId, id); break;
      case "constraints":
        result = await updateConstraints(db, userId, id, {
          objectives: String(form.get("objectives") ?? ""), includeTechnologies: list(form.get("include")), avoidTechnologies: list(form.get("avoid")),
          novelty: form.get("novelty") ?? "prefer_new", proposalCount: Number(form.get("proposalCount") ?? 3),
        }, form.get("tier"));
        break;
      // AI planning runs on the desktop worker (it can take minutes); local planning is instant.
      case "ideate": result = provider === "claude-code" ? await enqueuePlanningTask(db, userId, id, "ideate", { provider }) : await runIdeation(db, userId, id, localPlanner, config); break;
      case "blueprint": {
        const changeRequest = String(form.get("changeRequest") ?? "").trim().slice(0, 1500) || undefined;
        result = provider === "claude-code" ? await enqueuePlanningTask(db, userId, id, "blueprint", { provider, changeRequest }) : await runBlueprint(db, userId, id, localPlanner, changeRequest, config);
        break;
      }
      case "proposal": {
        const pid = uuid.safeParse(form.get("proposalId"));
        const status = z.enum(["selected", "rejected", "saved", "proposed"]).safeParse(form.get("status"));
        if (!pid.success || !status.success) return fail("validation", "Unknown proposal action.");
        result = await setProposalStatus(db, userId, id, pid.data, status.data);
        break;
      }
      case "editBlueprint": {
        let content: unknown;
        try { content = JSON.parse(String(form.get("content") ?? "")); } catch { return fail("validation", "The blueprint is not valid JSON."); }
        result = await editBlueprint(db, userId, id, content, String(form.get("note") ?? "").slice(0, 500));
        break;
      }
      case "requestApproval": result = await requestBlueprintApproval(db, userId, id); break;
      case "approve":
        result = await approveBlueprint(db, userId, id, {
          confirmScope: form.get("confirmScope") === "on", confirmTechnologies: form.get("confirmTechnologies") === "on",
          confirmExternalServices: form.get("confirmExternalServices") === "on", confirmExecution: form.get("confirmExecution") === "on",
          allowRegistryNetwork: form.get("allowRegistryNetwork") === "on", repoOwner: String(form.get("repoOwner") ?? "").trim(),
          repoName: String(form.get("repoName") ?? "").trim(), visibility: form.get("visibility") === "public" ? "public" : "private",
        });
        break;
      case "queue": {
        const limit = Number(form.get("milestoneLimit") || 0);
        result = await queueBuild(db, userId, id, Number.isInteger(limit) && limit > 0 ? { milestoneLimit: limit } : {});
        break;
      }
      case "cancel": result = await cancelBuild(db, userId, id); break;
      case "pause": result = await pauseBuild(db, userId, id); break;
      case "resume": result = await resumeBuild(db, userId, id); break;
      case "retry": result = await retryBuild(db, userId, id); break;
      case "continue": result = await continueBuild(db, userId, id); break;
      case "review": {
        const exec = await db.projectExecution.findFirst({ where: { buildId: id, userId, status: "succeeded" }, orderBy: { finishedAt: "desc" }, select: { id: true } });
        result = exec ? await enqueuePlanningTask(db, userId, id, "review", { executionId: exec.id }) : { ok: false, code: "invalid_transition", message: "There is no completed build to review." };
        break;
      }
      case "preparePublication":
        result = await preparePublication(db, userId, id, { owner: String(form.get("owner") ?? "").trim(), repoName: String(form.get("repoName") ?? "").trim(), visibility: form.get("visibility") === "public" ? "public" : "private" });
        break;
      case "approvePublication": result = await approvePublication(db, userId, id, { typedName: String(form.get("typedName") ?? "").trim(), confirmPublic: form.get("confirmPublic") === "on" }); break;
      case "accept": result = await acceptProject(db, userId, id); break;
      default: return fail("validation", "Unknown action.");
    }
  } catch (error) {
    console.error("[projects] action failed", error);
    return fail("unexpected", "Something went wrong. Nothing was changed. Try again.");
  }
  if (result.ok) refresh();
  return result;
}
