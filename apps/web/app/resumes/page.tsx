import type { Metadata } from "next";
import { Suspense } from "react";
import { DocumentLibrary } from "@/components/documents/document-library";
import { PageHeader } from "@/components/page-header";
import { TableSkeleton } from "@/components/page-skeletons";
import { PreviewNotice } from "@/components/states";
import { getJobIndex, getResumes } from "@/lib/data";
import { toDocumentItems } from "@/lib/documents";
import { resolveDataSource } from "@/lib/repositories/source";
import { StudioLibrary } from "@/components/studio/studio-library";

export const metadata: Metadata = { title: "Resumes" };

export default function ResumesPage() {
  return (
    <div className="space-y-6">
      <PageHeader
        title="Resume library"
        description="Every tailored resume version and the job it was created for."
      />
      {resolveDataSource(process.env) === "database" ? (
        <Suspense fallback={<TableSkeleton label="Loading resumes…" />}>
          <StudioLibrary kind="resume" />
        </Suspense>
      ) : null}
      <PreviewNotice title="Demo records — no files exist for these">
        These sample entries from earlier milestones illustrate the layout. Real resumes are prepared in a job&apos;s application workspace.
      </PreviewNotice>
      <Suspense fallback={<TableSkeleton label="Loading resumes…" />}>
        <Library />
      </Suspense>
    </div>
  );
}

async function Library() {
  const [resumes, jobIndex] = await Promise.all([getResumes(), getJobIndex()]);
  return <DocumentLibrary items={toDocumentItems(resumes, jobIndex)} noun="resume" />;
}
