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
import { storeFromEnv } from "@/lib/documents/store";
import { quickApplyEnabled } from "@/lib/quick-apply/config";
import { m21AuthorizedApplyEnabled } from "@/lib/quick-apply/m21/config";
import { authorizeApplicationSnapshot, invalidateM21Authorization } from "@/lib/quick-apply/m21/snapshot";
import { ensurePackageBoundPdfs } from "@/lib/quick-apply/pdf-prep";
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
      case "approve": {
        const packageId = uuid.parse(form.get("packageId"));
        r = await approvePackage(db, userId, packageId, z.coerce.number().int().min(1).parse(form.get("revision")));
        if (r.ok) {
          // Best-effort automatic PDF preparation for the exact approved document versions (0 AI calls).
          await ensurePackageBoundPdfs(db, storeFromEnv(), { userId, packageId }).catch(() => undefined);
        }
        break;
      }
      case "prepare_pdfs": {
        const packageId = uuid.parse(form.get("packageId"));
        const prep = await ensurePackageBoundPdfs(db, storeFromEnv(), { userId, packageId });
        r = prep.ok ? { ok: true, value: { id: packageId } } : fail("validation", prep.errors.join("; ") || "PDF preparation failed.");
        break;
      }
      case "m21_approve": {
        if (!m21AuthorizedApplyEnabled()) return fail("forbidden", "M21 Authorized Quick Apply is currently disabled.");
        const packageId = uuid.parse(form.get("packageId"));
        const snapshotVersion = z.coerce.number().int().min(1).parse(form.get("snapshotVersion"));
        const expectedIntegrityHash = z.string().min(16).max(128).parse(form.get("integrityHash"));
        const auth = await authorizeApplicationSnapshot(db, userId, packageId, {
          snapshotVersion,
          integrityHash: expectedIntegrityHash,
          explicitCompleteApplicationApproval: true,
          channel: "web",
        });
        r = auth.ok ? { ok: true, value: { id: packageId } } : fail("validation", auth.message);
        break;
      }
      case "m21_needs_improvement": {
        const packageId = uuid.parse(form.get("packageId"));
        await invalidateM21Authorization(db, userId, packageId, "Owner selected 'Needs improvement' during complete-application review.");
        r = { ok: true, value: { id: packageId } };
        break;
      }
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
