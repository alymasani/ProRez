"use server";

import { refresh } from "next/cache";
import { z } from "zod";
import { requireMutationAccess } from "@/lib/auth/server-actor";
import { getPrisma } from "@/lib/db/client";
import { deleteDocument, saveDraft, uploadDocument } from "@/lib/documents/service";
import { storeFromEnv } from "@/lib/documents/store";
import { MAX_DOCUMENT_BYTES } from "@/lib/documents/validate";
import { fail, type MutationResult } from "@/lib/mutations/result";

async function owner(): Promise<{ userId: string } | MutationResult<never>> {
  const access = await requireMutationAccess();
  if (!access.ok) return fail(access.code, access.message);
  return { userId: access.actor.userId ?? "00000000-0000-0000-0000-000000000001" };
}

const meta = z.object({
  kind: z.enum(["resume", "cover_letter", "other"]),
  title: z.string().max(200),
  documentId: z.uuid().nullable(),
  jobId: z.string().max(200).nullable(),
  applicationId: z.string().max(200).nullable(),
  notes: z.string().max(10_000),
  status: z.enum(["draft", "saved"]),
});

export async function uploadDocumentAction(form: FormData): Promise<MutationResult<{ documentId: string; version: number }>> {
  const who = await owner();
  if ("ok" in who) return who;
  const file = form.get("file");
  if (!(file instanceof File)) return fail("validation", "Choose a file to upload.");
  if (file.size > MAX_DOCUMENT_BYTES) return fail("validation", "Files must be 10 MB or smaller.");
  const parsed = meta.safeParse({
    kind: form.get("kind"), title: String(form.get("title") ?? ""), documentId: form.get("documentId") || null,
    jobId: form.get("jobId") || null, applicationId: form.get("applicationId") || null, status: form.get("status") || "saved", notes: String(form.get("notes") ?? ""),
  });
  if (!parsed.success) return fail("validation", "Invalid upload details.");
  try {
    const r = await uploadDocument(getPrisma(), storeFromEnv(), { userId: who.userId, ...parsed.data, filename: file.name, declaredType: file.type, bytes: new Uint8Array(await file.arrayBuffer()) });
    if (r.ok) refresh();
    return r.ok ? { ok: true, value: { documentId: r.value.documentId, version: r.value.version } } : r;
  } catch (error) {
    console.error("[documents] upload failed", error);
    return fail("unexpected", "The upload failed. Nothing was saved.");
  }
}

export async function deleteDocumentAction(documentId: unknown): Promise<MutationResult<{ id: string }>> {
  const who = await owner();
  if ("ok" in who) return who;
  const id = z.uuid().safeParse(documentId);
  if (!id.success) return fail("validation", "Invalid request.");
  const r = await deleteDocument(getPrisma(), storeFromEnv(), { userId: who.userId, documentId: id.data });
  if (r.ok) refresh();
  return r;
}

export async function saveDraftAction(versionId: unknown): Promise<MutationResult<{ id: string }>> {
  const who = await owner();
  if ("ok" in who) return who;
  const id = z.uuid().safeParse(versionId);
  if (!id.success) return fail("validation", "Invalid request.");
  const r = await saveDraft(getPrisma(), { userId: who.userId, versionId: id.data });
  if (r.ok) refresh();
  return r;
}
