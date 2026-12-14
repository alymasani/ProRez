/**
 * PDFs for Telegram delivery. Rendered from the immutable version with the same renderer and format as the Studio
 * export (approved versions: their approval snapshot; drafts: the application's current format, file name marked
 * "draft"). Deterministic and model-free: a delivery retry re-renders the same bytes, it never regenerates content.
 *
 * Ownership is re-checked right before rendering: the document must belong to the package owner and still be the
 * version the package binds (a superseded version is never sent).
 */
import type { PrismaClient } from "../generated/prisma/client";
import { applicationFormat, approvedFormat, formatKey, type FormatPreferences, type FormatSettings } from "../studio/format";
import type { LetterContent, ResumeContent } from "../studio/content";
import { ownedLetter, ownedResume, loadJobContext } from "../studio/service";
import { blocksToHtml, documentTitle, exportFilename, letterBlocks, resumeBlocks } from "../studio/render";
import type { PdfRenderer } from "../studio/pdf";
import { getOrRenderCachedPdf } from "../studio/pdf-cache";

export interface PackageDocumentRef { packageId: string; artifactKind: "resume" | "cover_letter"; artifactId: string }
export type RenderedDocument = { ok: true; filename: string; bytes: Uint8Array } | { ok: false; reason: string };

export function parseDocumentRef(payload: unknown): PackageDocumentRef | null {
  const p = payload as Record<string, unknown> | null;
  if (!p || typeof p.packageId !== "string" || typeof p.artifactId !== "string" || (p.artifactKind !== "resume" && p.artifactKind !== "cover_letter")) return null;
  return { packageId: p.packageId, artifactKind: p.artifactKind, artifactId: p.artifactId };
}

export async function renderPackageDocument(db: PrismaClient, userId: string, ref: PackageDocumentRef, renderer?: () => Promise<PdfRenderer>): Promise<RenderedDocument> {
  const pkg = await db.applicationPackage.findFirst({ where: { id: ref.packageId, userId } });
  if (!pkg || ["cancelled", "superseded"].includes(pkg.status)) return { ok: false, reason: "package no longer active" };
  const bound = ref.artifactKind === "resume" ? pkg.resumeId : pkg.coverLetterId;
  if (bound !== ref.artifactId) return { ok: false, reason: "document superseded" };
  const artifact = ref.artifactKind === "resume" ? await ownedResume(db, userId, ref.artifactId) : await ownedLetter(db, userId, ref.artifactId);
  if (!artifact || artifact.applicationId !== pkg.applicationId) return { ok: false, reason: "document not found for this owner" };
  const job = await loadJobContext(db, pkg.jobId);
  if (!job) return { ok: false, reason: "job removed" };
  const prefs = (await db.masterResume.findUnique({ where: { userId }, select: { letterPreferences: true } }))?.letterPreferences as FormatPreferences | null;
  const appFormat = applicationFormat(prefs, pkg.applicationId);
  const fmt: FormatSettings = artifact.approvedAt ? approvedFormat(artifact.approval, appFormat) : appFormat;
  const content = artifact.parsed as ResumeContent | LetterContent;
  const blocks = content.kind === "resume" ? resumeBlocks(content, { technologies: fmt.technologies, compactSingleBulletProjects: fmt.compactProjects }) : letterBlocks(content);
  const title = documentTitle(content.header.name, ref.artifactKind, job.company);
  const { bytes } = await getOrRenderCachedPdf(
    {
      kind: ref.artifactKind,
      artifactId: artifact.id,
      contentHash: artifact.contentHash ?? `v${artifact.version}`,
      template: fmt.template,
      formatKey: formatKey(fmt),
      title,
    },
    async () => {
      const { createChromiumRenderer, inlineFonts } = await import("../studio/pdf");
      const r = await (renderer ?? createChromiumRenderer)();
      try {
        return await r.render(blocksToHtml(blocks, { title, kind: ref.artifactKind, format: fmt, fonts: await inlineFonts(fmt.template) }));
      } finally {
        await r.close().catch(() => undefined);
      }
    },
  );
  const base = exportFilename(content.header.name, ref.artifactKind, job.company, "pdf");
  return { ok: true, bytes, filename: artifact.approvedAt ? base : base.replace(/\.pdf$/i, `-v${artifact.version}-draft.pdf`) };
}
