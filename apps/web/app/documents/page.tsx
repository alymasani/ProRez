import { Suspense } from "react";
import { PageHeader } from "@/components/page-header";
import { DocumentsManager } from "@/components/documents/documents-manager";
import { getMutationAvailability } from "@/lib/auth/server-actor";
import { loadDocuments } from "@/lib/documents/load";

export default function DocumentsPage() {
  return (
    <div className="space-y-6">
      <PageHeader title="Career documents" description="Store resumes and cover letters with private, downloadable version history." />
      <Suspense fallback={<p>Loading documents…</p>}><Content /></Suspense>
    </div>
  );
}

async function Content() {
  const { documents, available, associations } = await loadDocuments();
  const saving = getMutationAvailability();
  if (!available) return <p>Connect a database to store career documents.</p>;
  return <DocumentsManager documents={documents} associations={associations} saving={saving.enabled} />;
}
