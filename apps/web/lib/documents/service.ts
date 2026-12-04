/**
 * Career documents (Milestone 4A.6): logical documents with immutable,
 * hashed versions. Every function takes the authenticated owner's user id and
 * scopes every query to it (cross-account access returns not_found).
 * A new upload never overwrites an earlier version, so the resume sent with
 * an earlier application stays retrievable.
 */
import { createHash, randomUUID } from "node:crypto";
import type { PrismaClient } from "../generated/prisma/client";
import { fail, type MutationResult } from "../mutations/result";
import type { ObjectStore } from "./store";
import { validateUpload } from "./validate";

export type DocumentKind = "resume" | "cover_letter" | "other";

export interface DocumentView {
  id: string;
  kind: DocumentKind;
  title: string;
  jobId: string | null;
  applicationId: string | null;
  updatedAt: string;
  versions: { id: string; version: number; status: string; source: string; sha256: string; sizeBytes: number; notes: string | null; mimeType: string; originalFilename: string; createdAt: string }[];
}

export async function listDocuments(prisma: PrismaClient, userId: string): Promise<DocumentView[]> {
  const rows = await prisma.careerDocument.findMany({
    where: { userId },
    orderBy: { updatedAt: "desc" },
    take: 200,
    include: { versions: { orderBy: { version: "desc" } } },
  });
  return rows.map((d) => ({
    id: d.id, kind: d.kind as DocumentKind, title: d.title, jobId: d.jobId, applicationId: d.applicationId, updatedAt: d.updatedAt.toISOString(),
    versions: d.versions.map((v) => ({ id: v.id, version: v.version, status: v.status, source: v.source, sha256: v.sha256, sizeBytes: v.sizeBytes, notes: (v.structuredContent as { notes?: string } | null)?.notes ?? null, mimeType: v.mimeType, originalFilename: v.originalFilename, createdAt: v.createdAt.toISOString() })),
  }));
}

/** Uploads a file as a new document, or as the next version of an owned document. */
export async function uploadDocument(
  prisma: PrismaClient,
  store: ObjectStore,
  input: { userId: string; documentId?: string | null; kind: DocumentKind; title: string; jobId?: string | null; applicationId?: string | null; filename: string; declaredType: string; bytes: Uint8Array; status?: "draft" | "saved"; notes?: string;
    /** Milestone 6 exports: "generated" plus export metadata (never user-supplied). */
    source?: "upload" | "generated"; structured?: Record<string, unknown> },
): Promise<MutationResult<{ documentId: string; versionId: string; version: number }>> {
  const v = validateUpload({ filename: input.filename, declaredType: input.declaredType, bytes: input.bytes });
  if (!v.ok) return fail("validation", v.reason, { fieldErrors: { file: v.reason } });
  const title = input.title.trim().slice(0, 200) || v.filename;
  const sha256 = createHash("sha256").update(input.bytes).digest("hex");

  if (!input.documentId && input.jobId && !(await prisma.jobPosting.findUnique({ where: { id: input.jobId }, select: { id: true } }))) {
    return fail("validation", "That job no longer exists.");
  }
  if (!input.documentId && input.applicationId) {
    const application = await prisma.application.findUnique({ where: { id: input.applicationId }, select: { jobId: true } });
    if (!application || (input.jobId && application.jobId !== input.jobId)) return fail("validation", "Choose an application for the selected job.");
  }

  let storageKey: string | undefined;
  try {
    return await prisma.$transaction(async (tx) => {
      let documentId = input.documentId ?? null;
      if (documentId) {
        const owned = await tx.$queryRaw<{ id: string }[]>`
          SELECT id FROM career_documents WHERE id = ${documentId}::uuid AND user_id = ${input.userId}::uuid FOR UPDATE
        `;
        if (!owned.length) return fail("not_found", "This document no longer exists.");
      } else {
        documentId = (await tx.careerDocument.create({
          data: { userId: input.userId, kind: input.kind, title, jobId: input.jobId ?? null, applicationId: input.applicationId ?? null },
          select: { id: true },
        })).id;
      }

      const last = await tx.careerDocumentVersion.findFirst({ where: { documentId }, orderBy: { version: "desc" }, select: { version: true } });
      const version = (last?.version ?? 0) + 1;
      const versionId = randomUUID();
      const key = `${input.userId}/${documentId}/v${version}-${sha256.slice(0, 12)}.${v.ext}`;
      await store.put(key, input.bytes, v.mime);
      storageKey = key;
      await tx.careerDocumentVersion.create({
        data: { id: versionId, documentId, version, status: input.status ?? "saved", sha256, sizeBytes: input.bytes.length,
          mimeType: v.mime, originalFilename: v.filename, storageKey: key, source: input.source ?? "upload",
          structuredContent: input.structured ? (input.structured as object) : input.notes?.trim() ? { notes: input.notes.trim().slice(0, 10_000) } : undefined },
      });
      await tx.careerDocument.update({ where: { id: documentId }, data: { updatedAt: new Date() } });
      return { ok: true, value: { documentId, versionId, version } };
    }, { timeout: 25_000 });
  } catch {
    if (storageKey) {
      const recorded = await prisma.careerDocumentVersion.findUnique({ where: { storageKey }, select: { id: true, documentId: true, version: true } }).catch(() => undefined);
      if (recorded) return { ok: true, value: { documentId: recorded.documentId, versionId: recorded.id, version: recorded.version } };
      if (recorded === null) await store.remove(storageKey).catch(() => undefined);
    }
    return fail("unexpected", "The version could not be recorded. Retry the upload.");
  }
}

/** Owned version bytes for download, or null (not found or not owned). */
export async function readVersion(prisma: PrismaClient, store: ObjectStore, input: { userId: string; versionId: string }) {
  const v = await prisma.careerDocumentVersion.findFirst({ where: { id: input.versionId, document: { userId: input.userId } }, select: { storageKey: true, mimeType: true, originalFilename: true, sha256: true } });
  if (!v) return null;
  const bytes = await store.get(v.storageKey);
  // Integrity: the stored object must still match its recorded hash.
  if (createHash("sha256").update(bytes).digest("hex") !== v.sha256) throw new Error("Stored document failed its integrity check.");
  return { bytes, mimeType: v.mimeType, filename: v.originalFilename };
}

/** Promotes a draft version to saved (saved versions are immutable). */
export async function saveDraft(prisma: PrismaClient, input: { userId: string; versionId: string }): Promise<MutationResult<{ id: string }>> {
  const r = await prisma.careerDocumentVersion.updateMany({ where: { id: input.versionId, status: "draft", document: { userId: input.userId } }, data: { status: "saved" } });
  return r.count === 1 ? { ok: true, value: { id: input.versionId } } : fail("not_found", "No draft version to save.");
}

/** Deletes a document: its stored objects first, then the metadata (versions cascade). */
export async function deleteDocument(prisma: PrismaClient, store: ObjectStore, input: { userId: string; documentId: string }): Promise<MutationResult<{ id: string }>> {
  try {
    return await prisma.$transaction(async (tx) => {
      const owned = await tx.$queryRaw<{ id: string }[]>`
        SELECT id FROM career_documents WHERE id = ${input.documentId}::uuid AND user_id = ${input.userId}::uuid FOR UPDATE
      `;
      if (!owned.length) return fail("not_found", "This document no longer exists.");
      const versions = await tx.careerDocumentVersion.findMany({ where: { documentId: input.documentId }, select: { storageKey: true } });
      for (const version of versions) await store.remove(version.storageKey);
      await tx.careerDocument.delete({ where: { id: input.documentId } });
      return { ok: true, value: { id: input.documentId } };
    }, { timeout: 60_000 });
  } catch {
    return fail("unexpected", "The document could not be removed completely. Retry the deletion.");
  }
}
