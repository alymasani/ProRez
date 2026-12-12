"use server";
/**
 * M19 Quick Apply package actions for the web app. Owner-only (requireMutationAccess); every input is validated;
 * the same services as the Telegram buttons, so both channels see one package state.
 */
import { refresh } from "next/cache";
import { z } from "zod";
import { requireMutationAccess } from "@/lib/auth/server-actor";
import { getPrisma } from "@/lib/db/client";
import { fail, type MutationResult } from "@/lib/mutations/result";
import { quickApplyEnabled } from "@/lib/quick-apply/config";
import { approvePackage, cancelPackage, requestPackage, retryPackage, setHandoffDevice } from "@/lib/quick-apply/service";

const uuid = z.string().uuid();

export async function quickApplyAction(form: FormData): Promise<MutationResult<{ id?: string }>> {
  const gate = await requireMutationAccess();
  if (!gate.ok) return fail(gate.code, gate.message);
  const userId = gate.actor.userId;
  if (!userId) return fail("forbidden", "Sign in to prepare applications.");
  if (!quickApplyEnabled()) return fail("forbidden", "Quick Apply is not enabled.");
  const db = getPrisma();
  const intent = String(form.get("intent") ?? "");
  try {
    let r: MutationResult<{ id?: string }>;
    switch (intent) {
      case "start": {
        const jobId = z.string().min(1).max(200).parse(form.get("jobId"));
        const letterMode = form.get("letterMode") === "with_letter" ? "with_letter" : "resume_only";
        const out = await requestPackage(db, userId, { jobId, letterMode, reuseDraft: form.get("reuse") === "1", source: "web" });
        r = out.kind === "blocked" ? fail("validation", out.reason) : { ok: true, value: { id: out.package.id } };
        break;
      }
      case "approve": r = await approvePackage(db, userId, uuid.parse(form.get("packageId")), z.coerce.number().int().min(1).parse(form.get("revision"))); break;
      case "cancel": r = await cancelPackage(db, userId, uuid.parse(form.get("packageId"))); break;
      case "retry": r = await retryPackage(db, userId, uuid.parse(form.get("packageId"))); break;
      case "regenerate": {
        const packageId = uuid.parse(form.get("packageId"));
        const pkg = await db.applicationPackage.findFirst({ where: { id: packageId, userId } });
        if (!pkg) return fail("not_found", "This application package is no longer available.");
        const out = await requestPackage(db, userId, { jobId: pkg.jobId, letterMode: pkg.letterMode as "with_letter" | "resume_only", reuseDraft: false, source: "web", regenerate: { packageId, revision: z.coerce.number().int().min(1).parse(form.get("revision")) } });
        r = out.kind === "blocked" ? fail("validation", out.reason) : { ok: true, value: { id: out.package.id } };
        break;
      }
      case "same_device": r = await setHandoffDevice(db, userId, uuid.parse(form.get("packageId")), "same_device"); break;
      default: return fail("validation", "Unknown action.");
    }
    if (r.ok) refresh();
    return r;
  } catch (error) {
    console.error("[quick-apply] web action failed", intent, error instanceof Error ? error.message : String(error));
    return fail("unexpected", "The request could not be completed. Nothing was changed.");
  }
}
