import type { Metadata } from "next";
import { Suspense } from "react";
import { DocumentLibrary } from "@/components/documents/document-library";
import { PageHeader } from "@/components/page-header";
import { TableSkeleton } from "@/components/page-skeletons";
import { PreviewNotice } from "@/components/states";
import { getCoverLetters, getJobIndex } from "@/lib/data";
import { toDocumentItems } from "@/lib/documents";
import { resolveDataSource } from "@/lib/repositories/source";
import { StudioLibrary } from "@/components/studio/studio-library";

export const metadata: Metadata = { title: "Cover letters" };

export default function CoverLettersPage() {
  return (
    <div className="space-y-6">
      <PageHeader
        title="Cover letter library"
        description="Tailored cover letters, their tone, and the job each was written for."
      />
      {resolveDataSource(process.env) === "database" ? (
        <Suspense fallback={<TableSkeleton label="Loading cover letters…" />}>
          <StudioLibrary kind="cover_letter" />
        </Suspense>
      ) : null}
      <PreviewNotice title="Demo records — no files exist for these">
        These sample entries from earlier milestones illustrate the layout. Real cover letters are prepared in a job&apos;s application workspace.
      </PreviewNotice>
      <Suspense fallback={<TableSkeleton label="Loading cover letters…" />}>
        <Library />
      </Suspense>
    </div>
  );
}

async function Library() {
  const [letters, jobIndex] = await Promise.all([getCoverLetters(), getJobIndex()]);
  return <DocumentLibrary items={toDocumentItems(letters, jobIndex)} noun="cover letter" />;
}
