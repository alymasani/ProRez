"use server";

/** Master résumé mutations (Milestone 6A). Owner session + same-origin only. */
import { refresh } from "next/cache";
import { z } from "zod";
import { requireMutationAccess } from "@/lib/auth/server-actor";
import { getPrisma } from "@/lib/db/client";
import { fail, type MutationResult } from "@/lib/mutations/result";
import { addAccomplishment, importMasterResume, parseMasterMarkdown, saveMasterHeader, updateAccomplishment } from "@/lib/studio/master";
import { saveResumePreferences } from "@/lib/studio/service";
import { validateUpload } from "@/lib/documents/validate";

const s = (f: FormData, n: string) => String(f.get(n) ?? "");

export async function masterAction(form: FormData): Promise<MutationResult<Record<string, unknown>>> {
  const gate = await requireMutationAccess();
  if (!gate.ok) return fail(gate.code, gate.message);
  const userId = gate.actor.userId;
  if (!userId) return fail("forbidden", "Sign in to edit your master résumé.");
  const db = getPrisma();
  try {
    let r: MutationResult<Record<string, unknown>>;
    switch (s(form, "intent")) {
      case "header":
        await saveMasterHeader(db, userId, { fullName: s(form, "fullName"), email: s(form, "email"), phone: s(form, "phone"), location: s(form, "location"), links: s(form, "links"), summary: s(form, "summary") });
        r = { ok: true, value: {} };
        break;
      case "import": {
        const file = form.get("file");
        if (!(file instanceof File) || file.size === 0) return fail("validation", "Choose a Markdown or text file.");
        const bytes = new Uint8Array(await file.arrayBuffer());
        const v = validateUpload({ filename: file.name, declaredType: file.type, bytes });
        if (!v.ok || (v.ext !== "md" && v.ext !== "txt")) return fail("validation", v.ok ? "Import supports Markdown (.md) or text (.txt) master résumés." : v.reason);
        const parsed = parseMasterMarkdown(new TextDecoder().decode(bytes));
        if (!parsed.entries.length) return fail("validation", "No entries were found. Use '## Experience' / '### Title — Organization' headings and '- ' bullets.");
        const summary = await importMasterResume(db, userId, parsed);
        r = { ok: true, value: { ...summary } };
        break;
      }
      case "update": {
        const p = z.object({ id: z.uuid(), text: z.string().max(1000), verification: z.string().max(40).default("unverified"), note: z.string().max(1000).default("") }).safeParse(Object.fromEntries(form));
        if (!p.success) return fail("validation", "Invalid accomplishment.");
        const u = await updateAccomplishment(db, userId, { ...p.data, archived: form.has("archived") });
        r = u.ok ? { ok: true, value: {} } : fail("not_found", u.message);
        break;
      }
      case "add": {
        const p = z.object({ experienceId: z.uuid(), text: z.string().max(1000), verification: z.string().max(40) }).safeParse(Object.fromEntries(form));
        if (!p.success) return fail("validation", "Invalid accomplishment.");
        const u = await addAccomplishment(db, userId, p.data);
        r = u.ok ? { ok: true, value: {} } : fail("validation", u.message);
        break;
      }
      case "preferences": {
        const p = z.object({
          terminology: z.string().max(300).default(""),
          detailLevel: z.enum(["concise", "balanced", "detailed"]).default("balanced"),
          bulletLength: z.enum(["short", "standard"]).default("standard"),
        }).safeParse(Object.fromEntries(form));
        if (!p.success) return fail("validation", "Invalid tailoring preferences.");
        await saveResumePreferences(db, userId, p.data);
        r = { ok: true, value: {} };
        break;
      }
      default: return fail("validation", "Unknown action.");
    }
    if (r.ok) refresh();
    return r;
  } catch (error) {
    console.error("[master-resume] mutation failed", error);
    return fail("unexpected", "The master résumé could not be updated. Nothing was changed.");
  }
}
