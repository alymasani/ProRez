import type { Metadata } from "next";
import Link from "next/link";
import { connection } from "next/server";
import { Fragment, Suspense } from "react";
import { LinkedInImport } from "@/components/jobs/linkedin-import";
import { PageHeader } from "@/components/page-header";
import { FormSkeleton } from "@/components/page-skeletons";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { requireOwner } from "@/lib/auth/session";
import { getPrisma } from "@/lib/db/client";
import { linkedinSearchLinks } from "@/lib/jobs/linkedin/search-urls";
import { linkedinCoverage, linkedinDiscoveryEnabled } from "@/lib/jobs/linkedin/service";
import { resolveDataSource } from "@/lib/repositories/source";

export const metadata: Metadata = { title: "LinkedIn discovery" };

export default function LinkedInDiscoveryPage() {
  return (
    <div className="space-y-6">
      <PageHeader title="LinkedIn discovery" description="Bring in jobs from your own LinkedIn job alerts. They join the same job list, recommendations and Quick Apply flow as employer-board jobs, without duplicates." />
      <p className="text-sm text-muted-foreground">
        ProRez never signs in to, calls or scrapes LinkedIn. You turn on alerts in LinkedIn and paste the alert emails or links here. <Link className="underline" href="/jobs?source=linkedin_only">Jobs only found on LinkedIn</Link>
      </p>
      <Suspense fallback={<FormSkeleton label="Loading…" />}>
        <Content />
      </Suspense>
    </div>
  );
}

const REASON_LABELS: Record<string, string> = {
  FOUND: "Already found",
  EMPLOYER_NOT_MONITORED: "Employer not monitored",
  CAREER_SITE_NOT_MONITORED: "Career site not monitored",
  ATS_ADAPTER_UNSUPPORTED: "ATS not supported",
  PAGINATION_INCOMPLETE: "Listing incomplete",
  SOURCE_FILTER_EXCLUDED: "Filtered by role type",
  LOCATION_FILTER_EXCLUDED: "Filtered by location",
  INGESTION_FAILED: "Ingestion failed",
  INCORRECT_DEDUPLICATION: "Merged into another job",
  RECOMMENDATION_FILTERED: "No profile matches",
  DISCOVERY_DELAY: "Not synced yet",
  INCORRECT_CLOSED_STATUS: "Marked closed",
  SOURCE_UNAVAILABLE: "Career site unavailable",
  POSTING_NOT_AVAILABLE_ON_ATS: "Not listed on the ATS",
  UNKNOWN: "Unknown",
};

async function Content() {
  await connection();
  if (resolveDataSource(process.env) !== "database") return <p className="text-sm">LinkedIn discovery needs ProRez running against its database.</p>;
  await requireOwner();
  const prisma = getPrisma();
  const enabled = linkedinDiscoveryEnabled();
  const [coverage, profiles] = await Promise.all([
    linkedinCoverage(prisma),
    prisma.searchProfile.findMany({ where: { enabled: true, archivedAt: null, isDemo: false }, select: { name: true, criteria: { select: { titleKeywords: true, jobTypes: true, provinces: true, arrangements: true } } }, take: 10 }),
  ]);
  const links = linkedinSearchLinks(profiles.map((p) => ({ name: p.name, titleKeywords: p.criteria?.titleKeywords ?? [], jobTypes: p.criteria?.jobTypes ?? [], provinces: p.criteria?.provinces ?? [], arrangements: p.criteria?.arrangements ?? [] })));
  return (
    <div className="grid gap-6 lg:grid-cols-[1fr_22rem]">
      <Card>
        <CardHeader><CardTitle>Import</CardTitle><CardDescription>Preview first; importing links each LinkedIn job to the job ProRez already tracks, or adds it as a new job.</CardDescription></CardHeader>
        <CardContent><LinkedInImport enabled={enabled} /></CardContent>
      </Card>
      <div className="space-y-6">
        <Card>
          <CardHeader><CardTitle>Coverage</CardTitle><CardDescription>Source status: {coverage.sourceStatus ?? "not installed"} · last import {coverage.lastImportAt ? new Date(coverage.lastImportAt).toLocaleString("en-CA") : "never"}</CardDescription></CardHeader>
          <CardContent>
            <dl className="grid grid-cols-2 gap-2 text-sm">
              <dt className="text-muted-foreground">Only on LinkedIn</dt><dd className="text-right font-mono">{coverage.linkedinOnly}</dd>
              <dt className="text-muted-foreground">…matching a profile</dt><dd className="text-right font-mono">{coverage.relevantLinkedinOnly}</dd>
              <dt className="text-muted-foreground">LinkedIn and boards</dt><dd className="text-right font-mono">{coverage.both}</dd>
              <dt className="text-muted-foreground">Boards only</dt><dd className="text-right font-mono">{coverage.otherOnly}</dd>
            </dl>
          </CardContent>
        </Card>
        <Card>
          <CardHeader><CardTitle>Why boards missed them</CardTitle><CardDescription>For LinkedIn jobs whose employer link points to an ATS: what employer discovery did with that posting before the import.</CardDescription></CardHeader>
          <CardContent>
            {Object.keys(coverage.missReasons).length ? (
              <dl className="grid grid-cols-[1fr_auto] gap-2 text-sm">
                {Object.entries(coverage.missReasons).sort((a, b) => b[1] - a[1]).map(([reason, n]) => (
                  <Fragment key={reason}><dt className="text-muted-foreground">{REASON_LABELS[reason] ?? reason}</dt><dd className="text-right font-mono">{n}</dd></Fragment>
                ))}
              </dl>
            ) : <p className="text-sm text-muted-foreground">No imported job with an employer link yet.</p>}
          </CardContent>
        </Card>
        <Card>
          <CardHeader><CardTitle>Alerts to set up</CardTitle><CardDescription>Built from your enabled search profiles. Open each one in LinkedIn and turn on its job alert.</CardDescription></CardHeader>
          <CardContent>
            {links.length ? <ul className="space-y-1 text-sm">{links.map((l) => <li key={l.url}><a className="underline" href={l.url} target="_blank" rel="noreferrer noopener">{l.label}</a> <span className="text-xs text-muted-foreground">({l.profile})</span></li>)}</ul> : <p className="text-sm text-muted-foreground">No enabled search profiles.</p>}
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
