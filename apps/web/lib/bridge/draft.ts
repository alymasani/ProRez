/**
 * Bridge drafts: a package's current résumé or letter before approval, in the application's current format.
 * Word is built in the request. A PDF needs Chromium, which never runs in the web server, so the background worker
 * renders it (an `export` task with `draft: true`) into ProRez's local PDF cache folder, where the web server on the same
 * computer reads it. No database file, export check or approval is ever written, and no model is called.
 */
import type { PrismaClient } from "../generated/prisma/client";
import { buildDocx } from "../studio/docx";
import { applicationFormat, formatKey, type FormatPreferences } from "../studio/format";
import { createChromiumRenderer, inlineFonts, type PdfRenderer } from "../studio/pdf";
import { readCachedPdf, writeCachedPdf, type PdfCacheDescriptor } from "../studio/pdf-cache";
import { blocksToHtml, documentTitle, exportFilename, letterBlocks, resumeBlocks } from "../studio/render";
import { loadJobContext, ownedLetter, ownedResume } from "../studio/service";

export type DocumentKind = "resume" | "cover_letter";
export interface DraftRef { applicationId: string; jobId: string; kind: DocumentKind; artifactId: string }

/** The exact version to deliver, or null when it is gone or belongs to another application or owner. */
export async function loadDraft(db: PrismaClient, userId: string, ref: DraftRef) {
  const artifact = ref.kind === "resume" ? await ownedResume(db, userId, ref.artifactId) : await ownedLetter(db, userId, ref.artifactId);
  const job = await loadJobContext(db, ref.jobId);
  if (!artifact || artifact.applicationId !== ref.applicationId || !job) return null;
  const prefs = (await db.masterResume.findUnique({ where: { userId }, select: { letterPreferences: true } }))?.letterPreferences as FormatPreferences | null;
  const format = applicationFormat(prefs, ref.applicationId);
  const content = artifact.parsed;
  const blocks = content.kind === "resume" ? resumeBlocks(content, { technologies: format.technologies, compactSingleBulletProjects: format.compactProjects }) : letterBlocks(content);
  const name = content.header.name;
  const title = documentTitle(name, ref.kind, job.company);
  // The key covers the content and format, so an edited version or another format is never served from an older file.
  const cache: PdfCacheDescriptor = { kind: ref.kind, artifactId: artifact.id, contentHash: artifact.contentHash ?? `v${artifact.version}`, template: format.template, formatKey: formatKey(format), title };
  return {
    cache,
    filename: (ext: "pdf" | "docx") => `DRAFT ${exportFilename(name, ref.kind, job.company, ext)}`,
    docx: () => buildDocx(blocks, { title, author: name, kind: ref.kind, format }),
    html: async () => blocksToHtml(blocks, { title, kind: ref.kind, format, fonts: await inlineFonts(format.template) }),
  };
}

// The general PDF cache is opt-in; for drafts the folder is the hand-over from worker to web server, so it is always on.
export const readDraftPdf = (cache: PdfCacheDescriptor) => readCachedPdf(cache, { enabled: true });

/** Worker side: renders the draft PDF unless it is there already. */
export async function renderDraftPdf(db: PrismaClient, userId: string, ref: DraftRef, renderer: () => Promise<PdfRenderer> = createChromiumRenderer): Promise<{ ok: true; cached: boolean } | { ok: false; error: string }> {
  const draft = await loadDraft(db, userId, ref);
  if (!draft) return { ok: false, error: "The version to export no longer exists." };
  if (await readDraftPdf(draft.cache)) return { ok: true, cached: true };
  const r = await renderer();
  try {
    const saved = await writeCachedPdf(draft.cache, await r.render(await draft.html()), { enabled: true });
    return saved ? { ok: true, cached: false } : { ok: false, error: "The draft PDF could not be saved to the local cache folder." };
  } finally {
    await r.close().catch(() => undefined);
  }
}
