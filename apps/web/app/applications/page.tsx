import type { Metadata } from "next";
import { Suspense } from "react";
import { ApplicationsView } from "@/components/applications/applications-view";
import { PageHeader } from "@/components/page-header";
import { TableSkeleton } from "@/components/page-skeletons";
import { buildApplicationRows } from "@/lib/applications/rows";
import {
  getApplicationAssistQueue,
  getApplicationRuns,
  getApplicationEvents,
  getApplicationInterviews,
  getApplications,
  getCoverLetters,
  getJobsSummary,
  getProjects,
  getResumes,
} from "@/lib/data";
import { autofillEnabled } from "@/lib/autofill/service";
import { getMutationAvailability } from "@/lib/auth/server-actor";

export const metadata: Metadata = { title: "Applications" };

export default function ApplicationsPage() {
  return (
    <div className="space-y-6">
      <PageHeader
        title="Applications"
        description="Preparation status tracks generated materials; application status records what you've done with the employer. ProRez never submits applications on your behalf."
      />
      <Suspense fallback={<TableSkeleton label="Loading applications…" />}>
        <ApplicationsContent />
      </Suspense>
    </div>
  );
}

async function ApplicationsContent() {
  const [applications, jobs, resumes, coverLetters, projects, runs, events, interviews, assistQueue] = await Promise.all([
    getApplications(),
    getJobsSummary(),
    getResumes(),
    getCoverLetters(),
    getProjects(),
    getApplicationRuns(),
    getApplicationEvents(),
    getApplicationInterviews(),
    getApplicationAssistQueue(),
  ]);
  const rows = buildApplicationRows({ applications, jobs, resumes, coverLetters, projects, runs, events, interviews });
  const mutation = getMutationAvailability();

  return <ApplicationsView rows={rows} writable={mutation.enabled} assistQueue={assistQueue} autofillEnabled={autofillEnabled()} />;
}
