/**
 * Automatic deterministic PDF preparation for approved application packages (M20/M21).
 *
 * - Generates missing PDF artifacts from the exact bound approved document version and pinned
 *   formatting snapshot (0 AI calls; never regenerates résumé or cover letter content).
 * - Reuses existing valid `career_document_versions` PDFs whose stored bytes pass SHA-256 verification.
 * - Explicitly distinguishes `contentHash` (document JSON hash) from `pdfSha256` (rendered PDF bytes hash).
 * - Invalidates any active M21 authorization if a bound PDF artifact hash materially changes.
 */
import { createHash } from "node:crypto";
import type { PrismaClient } from "../generated/prisma/client";
import type { ObjectStore } from "../documents/store";
import { readVersion, uploadDocument } from "../documents/service";
import { applicationFormat, approvedFormat, formatKey, type FormatPreferences, type FormatSettings } from "../studio/format";
import { SECTION_TITLES, type LetterContent, type ResumeContent } from "../studio/content";
import { loadJobContext, ownedLetter, ownedResume } from "../studio/service";
import { blocksText, blocksToHtml, documentTitle, exportFilename, letterBlocks, resumeBlocks } from "../studio/render";
import { createChromiumRenderer, crossValidatePdf, extractPdf, inlineFonts, type PdfRenderer } from "../studio/pdf";
import { exportChecks } from "../studio/ats";
import { getOrRenderCachedPdf } from "../studio/pdf-cache";
import { invalidateM21Authorization, readM21State } from "./m21/snapshot";

const sha256 = (b: Uint8Array) => createHash("sha256").update(b).digest("hex");

export interface PreparedPdfArtifact {
  kind: "resume" | "cover_letter";
  artifactId: string;
  artifactVersion: string;
  /** Hash of the structured document content (distinct from rendered PDF bytes). */
  contentHash: string;
  /** SHA-256 hash of the persisted PDF bytes. */
  pdfSha256: string;
  versionId: string;
  sizeBytes: number;
  filename: string;
  pages: number | null;
  reused: boolean;
}

export type PreparePdfResult =
  | { ok: true; artifact: PreparedPdfArtifact }
  | { ok: false; code: string; error: string };

export async function ensureBoundDocumentPdf(
  db: PrismaClient,
  store: ObjectStore,
  input: {
    userId: string;
    applicationId: string;
    jobId: string;
    kind: "resume" | "cover_letter";
    artifactId: string;
  },
  deps: { renderer?: () => Promise<PdfRenderer> } = {},
): Promise<PreparePdfResult> {
  const artifact =
    input.kind === "resume"
      ? await ownedResume(db, input.userId, input.artifactId)
      : await ownedLetter(db, input.userId, input.artifactId);
  if (!artifact || artifact.applicationId !== input.applicationId) {
    return { ok: false, code: "not_found", error: "Bound document version not found for this owner." };
  }
  if (!artifact.approvedAt) {
    return { ok: false, code: "not_approved", error: "Only approved document versions can be auto-prepared as bound PDFs." };
  }
  const job = await loadJobContext(db, input.jobId);
  if (!job) return { ok: false, code: "job_missing", error: "Job posting no longer exists." };

  const prefs = (
    await db.masterResume.findUnique({ where: { userId: input.userId }, select: { letterPreferences: true } })
  )?.letterPreferences as FormatPreferences | null;
  const appFormat = applicationFormat(prefs, input.applicationId);
  const fmt: FormatSettings = approvedFormat(artifact.approval, appFormat);
  const key = formatKey(fmt);
  const contentHash = artifact.contentHash ?? `v${artifact.version}`;

  // 1. Reuse existing valid PDF artifact for this exact version & format snapshot.
  const existingRows = await db.careerDocumentVersion.findMany({
    where: {
      document: { userId: input.userId, kind: input.kind },
      structuredContent: { path: ["artifactId"], equals: artifact.id },
    },
    orderBy: { createdAt: "desc" },
    select: { id: true, sha256: true, sizeBytes: true, originalFilename: true, structuredContent: true },
  });
  for (const row of existingRows) {
    const sc = row.structuredContent as { format?: string; formatKey?: string; formatOverride?: boolean; pages?: number | null } | null;
    if (sc?.format !== "pdf" || sc?.formatOverride === true) continue;
    if (sc?.formatKey && sc.formatKey !== key) continue;
    const file = await readVersion(db, store, { userId: input.userId, versionId: row.id }).catch(() => null);
    if (file && sha256(file.bytes) === row.sha256 && file.bytes.length === row.sizeBytes) {
      return {
        ok: true,
        artifact: {
          kind: input.kind,
          artifactId: artifact.id,
          artifactVersion: artifact.version,
          contentHash,
          pdfSha256: row.sha256,
          versionId: row.id,
          sizeBytes: row.sizeBytes,
          filename: row.originalFilename,
          pages: sc?.pages ?? null,
          reused: true,
        },
      };
    }
  }

  // 2. Render missing PDF deterministically from the exact bound version & approved format snapshot.
  const content = artifact.parsed as ResumeContent | LetterContent;
  const blocks =
    content.kind === "resume"
      ? resumeBlocks(content, { technologies: fmt.technologies, compactSingleBulletProjects: fmt.compactProjects })
      : letterBlocks(content);
  const name = content.header.name;
  const title = documentTitle(name, input.kind, job.company);
  const pageLimit = content.kind === "resume" ? content.pageLimit : 1;

  const rendered = await getOrRenderCachedPdf(
    { kind: input.kind, artifactId: artifact.id, contentHash, template: fmt.template, formatKey: key, title },
    async () => {
      const fonts = await inlineFonts(fmt.template);
      const r = await (deps.renderer ?? createChromiumRenderer)();
      try {
        return await r.render(blocksToHtml(blocks, { title, kind: input.kind, format: fmt, fonts }));
      } finally {
        await r.close().catch(() => undefined);
      }
    },
  );
  const pdf = rendered.bytes;
  const info = await extractPdf(pdf);
  const expectedText = blocksText(blocks);
  const pdfCross = await crossValidatePdf(pdf, expectedText);
  const headings =
    content.kind === "resume"
      ? content.sectionOrder.filter((s) => blocks.some((b) => b.t === "heading" && b.text === SECTION_TITLES[s])).map((s) => SECTION_TITLES[s])
      : [];
  const checks = exportChecks({
    kind: input.kind,
    expected: expectedText,
    headings,
    email: content.header.email,
    phone: content.header.phone,
    pageLimit,
    pdf: info,
    docx: expectedText,
    pdfCross,
    docxCross: { valid: true, xmlRecall: 1, mammothRecall: 1, xmlText: expectedText, mammothText: expectedText, discrepancies: [] },
  }).filter((c) => !c.id.startsWith("docx"));
  const failed = checks.filter((c) => c.status === "fail");
  if (failed.length) {
    return {
      ok: false,
      code: "export_checks_failed",
      error: `PDF verification failed: ${failed.map((c) => `${c.label} (${c.detail})`).join("; ")}`,
    };
  }

  // 3. Persist verified PDF bytes in authoritative CareerDocumentVersion + ObjectStore.
  const docTitle = `${input.kind === "resume" ? "Résumé" : "Cover letter"} — ${job.company}`;
  const filename = exportFilename(name, input.kind, job.company, "pdf");
  const existingDoc = await db.careerDocument.findFirst({
    where: { userId: input.userId, applicationId: input.applicationId, kind: input.kind },
    select: { id: true },
  });
  const uploaded = await uploadDocument(db, store, {
    userId: input.userId,
    documentId: existingDoc?.id ?? null,
    kind: input.kind,
    title: docTitle,
    jobId: job.id,
    applicationId: input.applicationId,
    filename,
    declaredType: "application/pdf",
    bytes: pdf,
    status: "saved",
    source: "generated",
    structured: {
      artifactId: artifact.id,
      artifactVersion: artifact.version,
      contentHash,
      template: fmt.template,
      formatKey: key,
      formatSettings: fmt,
      formatOverride: false,
      format: "pdf",
      pages: info.pages,
      jobDescriptionHash: job.hash,
      autoPrepared: true,
      checks: checks.map((c) => ({ id: c.id, status: c.status })),
    },
  });
  if (!uploaded.ok) {
    return { ok: false, code: "store_failed", error: `Persisting prepared PDF failed: ${uploaded.message}` };
  }

  // 4. Read back and verify persisted bytes match SHA-256.
  const expectedSha = sha256(pdf);
  const verified = await readVersion(db, store, { userId: input.userId, versionId: uploaded.value.versionId }).catch(() => null);
  if (!verified || sha256(verified.bytes) !== expectedSha) {
    return { ok: false, code: "hash_verification_failed", error: "Persisted PDF bytes failed SHA-256 read-back verification." };
  }

  return {
    ok: true,
    artifact: {
      kind: input.kind,
      artifactId: artifact.id,
      artifactVersion: artifact.version,
      contentHash,
      pdfSha256: expectedSha,
      versionId: uploaded.value.versionId,
      sizeBytes: pdf.length,
      filename,
      pages: info.pages,
      reused: false,
    },
  };
}

export interface PackagePdfPrepSummary {
  ok: boolean;
  resume: PreparedPdfArtifact | null;
  coverLetter: PreparedPdfArtifact | null;
  authorizationInvalidated: boolean;
  errors: string[];
}

/**
 * Ensures bound PDFs exist for an approved application package without regenerating document content.
 * Invalidates active M21 authorization if a bound PDF's SHA-256 materially differs from the snapshot.
 */
export async function ensurePackageBoundPdfs(
  db: PrismaClient,
  store: ObjectStore,
  input: { userId: string; packageId: string },
  deps: { renderer?: () => Promise<PdfRenderer> } = {},
): Promise<PackagePdfPrepSummary> {
  const pkg = await db.applicationPackage.findFirst({
    where: { id: input.packageId, userId: input.userId },
    select: {
      id: true,
      userId: true,
      applicationId: true,
      jobId: true,
      status: true,
      approvedResumeId: true,
      approvedCoverLetterId: true,
      handoff: true,
    },
  });
  if (!pkg || pkg.status !== "approved" || !pkg.approvedResumeId) {
    return {
      ok: false,
      resume: null,
      coverLetter: null,
      authorizationInvalidated: false,
      errors: ["Package is not approved or has no bound résumé."],
    };
  }

  const errors: string[] = [];
  const resOut = await ensureBoundDocumentPdf(
    db,
    store,
    { userId: pkg.userId, applicationId: pkg.applicationId, jobId: pkg.jobId, kind: "resume", artifactId: pkg.approvedResumeId },
    deps,
  );
  if (!resOut.ok) errors.push(`Résumé PDF: ${resOut.error}`);

  let clOut: PreparePdfResult | null = null;
  if (pkg.approvedCoverLetterId) {
    clOut = await ensureBoundDocumentPdf(
      db,
      store,
      { userId: pkg.userId, applicationId: pkg.applicationId, jobId: pkg.jobId, kind: "cover_letter", artifactId: pkg.approvedCoverLetterId },
      deps,
    );
    if (!clOut.ok) errors.push(`Cover letter PDF: ${clOut.error}`);
  }

  // If an active M21 authorization exists and a bound PDF hash materially differs, invalidate authorization.
  let authorizationInvalidated = false;
  const m21 = readM21State(pkg);
  if (m21?.authorization?.status === "authorized" && m21.snapshot) {
    const snap = m21.snapshot.documents;
    const resumeChanged = resOut.ok && snap.resumeFileSha256 !== null && snap.resumeFileSha256 !== resOut.artifact.pdfSha256;
    const clChanged = clOut?.ok && snap.coverLetterFileSha256 !== null && snap.coverLetterFileSha256 !== clOut.artifact.pdfSha256;
    if (resumeChanged || clChanged) {
      await invalidateM21Authorization(db, pkg.userId, pkg.id, "Bound PDF artifact hash changed after authorization.");
      authorizationInvalidated = true;
    }
  }

  return {
    ok: errors.length === 0,
    resume: resOut.ok ? resOut.artifact : null,
    coverLetter: clOut?.ok ? clOut.artifact : null,
    authorizationInvalidated,
    errors,
  };
}
