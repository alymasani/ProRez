import { Suspense } from "react";
import { PageHeader } from "@/components/page-header";
import { DocumentsManager } from "@/components/documents/documents-manager";
import { TableSkeleton } from "@/components/page-skeletons";
import { PreviewNotice } from "@/components/states";
import { getMutationAvailability } from "@/lib/auth/server-actor";
import { loadDocuments } from "@/lib/documents/load";

export default function DocumentsPage() {
  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="Vault"
        title="Career documents"
        description="Store resumes and cover letters with private, downloadable version history."
      />
      <Suspense fallback={<TableSkeleton label="Loading documents…" rows={4} />}>
        <Content />
      </Suspense>
    </div>
  );
}

async function Content() {
  const { documents, available, associations } = await loadDocuments();
  const saving = getMutationAvailability();
  if (!available) {
    return (
      <PreviewNotice title="Database required for career documents">
        Connect a database to store career documents.
      </PreviewNotice>
    );
  }
  return <DocumentsManager documents={documents} associations={associations} saving={saving.enabled} />;
}
