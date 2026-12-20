"use server";

/** Employer-board registry mutations. Same access rules as profiles. */
import { refresh } from "next/cache";
import { z } from "zod";
import { requireMutationAccess } from "@/lib/auth/server-actor";
import { parseBoardInput } from "@/lib/boards/schema";
import { createBoard, deleteBoard, setBoardEnabled, updateBoard } from "@/lib/boards/service";
import { resolveTransport } from "@/lib/ats/http";
import { syncBoard, type SyncSummary } from "@/lib/ats/sync";
import { extractionLimitsFromEnv } from "@/lib/careers/limits";
import { trafficPoliciesFromEnv } from "@/lib/ats/source-policy";
import { resumeSource } from "@/lib/ats/source-governor";
import { getPrisma } from "@/lib/db/client";
import { fail, type MutationResult } from "@/lib/mutations/result";
import type { EmployerBoard } from "@/lib/types";
import { approveDirectorySource, markCandidateDuplicate, registerCandidate, rejectCandidate, requeueCandidate } from "@/lib/discovery/register";
import { approveManifestCandidate } from "@/lib/discovery/manifest-admission";
import { requestDiscoveryRun } from "@/lib/discovery/run";
import { importCareerUrl, previewCareerUrl, type ImportPreview } from "@/lib/careers/importer";

const idSchema = z.uuid();

async function run<T>(action: () => Promise<MutationResult<T>>): Promise<MutationResult<T>> {
  const access = await requireMutationAccess();
  if (!access.ok) return fail(access.code, access.message);
  try {
    const result = await action();
    if (result.ok) refresh();
    return result;
  } catch (error) {
    console.error("[boards] mutation failed", error);
    return fail("unexpected", "Something went wrong while saving. Nothing was changed — please try again.");
  }
}

export async function createBoardAction(input: unknown): Promise<MutationResult<EmployerBoard>> {
  return run(async () => {
    const parsed = parseBoardInput(input);
    if (!parsed.ok) {
      return fail("validation", "Please fix the highlighted fields.", {
        fieldErrors: parsed.fieldErrors,
        formErrors: parsed.formErrors,
      });
    }
    return createBoard(getPrisma(), parsed.board);
  });
}

export async function updateBoardAction(id: unknown, input: unknown): Promise<MutationResult<EmployerBoard>> {
  return run(async () => {
    const parsed = idSchema.safeParse(id);
    if (!parsed.success) return fail("validation", "Unknown board.");
    return updateBoard(getPrisma(), parsed.data, input);
  });
}

export async function setBoardEnabledAction(id: unknown, enabled: unknown): Promise<MutationResult<EmployerBoard>> {
  return run(async () => {
    const bid = idSchema.safeParse(id);
    const flag = z.boolean().safeParse(enabled);
    if (!bid.success || !flag.success) return fail("validation", "Invalid request.");
    return setBoardEnabled(getPrisma(), bid.data, flag.data);
  });
}

export async function deleteBoardAction(id: unknown): Promise<MutationResult<{ id: string }>> {
  return run(async () => {
    const bid = idSchema.safeParse(id);
    if (!bid.success) return fail("validation", "Invalid request.");
    return deleteBoard(getPrisma(), bid.data);
  });
}

/**
 * Manually synchronizes one registered board: fetches its published postings
 * from the provider's official public API and ingests them. Same local-only
 * access rules as every other write. The request target is derived from the
 * stored provider + validated board token only (lib/ats/http.ts allow-list).
 */
export async function syncBoardAction(id: unknown): Promise<MutationResult<SyncSummary>> {
  return run(async () => {
    const bid = idSchema.safeParse(id);
    if (!bid.success) return fail("validation", "Invalid request.");
    return syncBoard(getPrisma(), bid.data, { transport: resolveTransport(), limits: extractionLimitsFromEnv(process.env), trafficPolicies: trafficPoliciesFromEnv(process.env) });
  });
}

/**
 * Source traffic policy: gives a MANUAL_ONLY source one limited
 * probe now (RECOVERING). Only while PROREZ_SOURCE_GOVERNOR governs its provider.
 */
export async function resumeSourceAction(id: unknown): Promise<MutationResult<{ id: string }>> {
  return run(async () => {
    const bid = idSchema.safeParse(id);
    if (!bid.success) return fail("validation", "Invalid request.");
    const board = await getPrisma().employerBoard.findUnique({ where: { id: bid.data }, select: { provider: true } });
    if (!board || !trafficPoliciesFromEnv(process.env)[board.provider as keyof ReturnType<typeof trafficPoliciesFromEnv>]) return fail("validation", "This board has no traffic policy.");
    const r = await resumeSource(getPrisma(), bid.data, new Date());
    return r.ok ? { ok: true, value: { id: bid.data } } : fail("invalid_transition", r.message);
  });
}

// ---------------------------------------------------------------------------
// Discovery (Milestone 3C). Same local-only access rules. Discovery runs only
// in the worker process; these actions record requests and review decisions.
// ---------------------------------------------------------------------------

/** Asks the worker to run discovery as soon as it next checks (within its poll interval). */
export async function requestDiscoveryRunAction(): Promise<MutationResult<{ requested: true }>> {
  return run(async () => {
    await requestDiscoveryRun(getPrisma());
    return { ok: true, value: { requested: true } };
  });
}

/** Approves and schedules the source. Sync reports the provider result independently. */
export async function approveCandidateAction(id: unknown, employerName: unknown): Promise<MutationResult<{ boardId: string; created: boolean }>> {
  return run(async () => {
    const cid = idSchema.safeParse(id);
    const name = z.string().max(120).nullable().safeParse(employerName ?? null);
    if (!cid.success || !name.success) return fail("validation", "Invalid request.");
    return registerCandidate(getPrisma(), { candidateId: cid.data, employerName: name.data, mode: "manual_approval" });
  });
}

export async function approveDirectorySourceAction(id: unknown): Promise<MutationResult<{ boardId: string; created: boolean }>> {
  return run(async () => {
    const sourceId = z.string().regex(/^prorez-src-[a-f0-9]{16}$/).safeParse(id);
    if (!sourceId.success) return fail("validation", "Invalid directory source.");
    return approveDirectorySource(getPrisma(), sourceId.data);
  });
}

export async function approveManifestCandidateAction(id: unknown, form: FormData): Promise<MutationResult<{ boardId: string; created: boolean }>> {
  return run(async () => {
    const cid = idSchema.safeParse(id);
    if (!cid.success || !(form instanceof FormData)) return fail("validation", "Invalid review submission.");
    return approveManifestCandidate(getPrisma(), cid.data, form, resolveTransport());
  });
}

export async function markCandidateDuplicateAction(id: unknown, boardId: unknown): Promise<MutationResult<{ id: string; boardId: string }>> {
  return run(async () => {
    const c = idSchema.safeParse(id);
    const b = idSchema.safeParse(boardId);
    if (!c.success || !b.success) return fail("validation", "Unknown candidate or board.");
    return markCandidateDuplicate(getPrisma(), c.data, b.data);
  });
}

export async function rejectCandidateAction(id: unknown, reason: unknown): Promise<MutationResult<{ id: string }>> {
  return run(async () => {
    const cid = idSchema.safeParse(id);
    const why = z.string().max(300).safeParse(typeof reason === "string" ? reason.trim() : "");
    if (!cid.success || !why.success) return fail("validation", "Invalid request.");
    return rejectCandidate(getPrisma(), cid.data, why.data || "Rejected by you.");
  });
}

/** Queues a candidate for verification again (performed by the worker's next discovery run). */
export async function revalidateCandidateAction(id: unknown): Promise<MutationResult<{ id: string }>> {
  return run(async () => {
    const cid = idSchema.safeParse(id);
    if (!cid.success) return fail("validation", "Invalid request.");
    const result = await requeueCandidate(getPrisma(), cid.data);
    if (result.ok) await requestDiscoveryRun(getPrisma());
    return result;
  });
}

// ---------------------------------------------------------------------------
// Universal career-URL import (Milestone 3D). Same local-only access rules.
// The preview fetches the public page server-side (SSRF-safe fetcher, robots
// honoured, no browser rendering in the web server) and changes nothing.
// ---------------------------------------------------------------------------

const urlInput = z.string().trim().min(4).max(2048);

export async function previewCareerUrlAction(url: unknown): Promise<MutationResult<ImportPreview>> {
  const access = await requireMutationAccess();
  if (!access.ok) return fail(access.code, access.message);
  const parsed = urlInput.safeParse(url);
  if (!parsed.success) return fail("validation", "Enter a careers page URL.", { fieldErrors: { url: "Enter a URL." } });
  try {
    return await previewCareerUrl(getPrisma(), parsed.data, { transport: resolveTransport(), signal: AbortSignal.timeout(60_000) });
  } catch (error) {
    console.error("[boards] career URL preview failed", error);
    return fail("unexpected", "The page could not be checked. Nothing was changed — please try again.");
  }
}

/** Registers the source after re-checking it on the server (the client's preview is not trusted). */
export async function importCareerUrlAction(url: unknown, employerName: unknown): Promise<MutationResult<{ boardId: string; preview: ImportPreview }>> {
  return run(async () => {
    const parsed = urlInput.safeParse(url);
    const name = z.string().max(120).nullable().safeParse(typeof employerName === "string" ? employerName : null);
    if (!parsed.success || !name.success) return fail("validation", "Invalid request.");
    return importCareerUrl(getPrisma(), { url: parsed.data, employerName: name.data }, { transport: resolveTransport(), signal: AbortSignal.timeout(90_000) });
  });
}
