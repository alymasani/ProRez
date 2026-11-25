import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { connection } from "next/server";
import { Hammer } from "lucide-react";
import { PageHeader } from "@/components/page-header";
import { EmptyState, PreviewNotice } from "@/components/states";
import { TableSkeleton } from "@/components/page-skeletons";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { BuildProjectButton } from "@/components/projects/build-project-button";
import { getMutationAvailability } from "@/lib/auth/server-actor";
import { requireOwner } from "@/lib/auth/session";
import { getPrisma } from "@/lib/db/client";
import { formatDateTime } from "@/lib/format";
import { loadBuilderDashboard } from "@/lib/projects/load";
import { BUILD_STATUS_LABELS, type BuildStatus } from "@/lib/projects/state";
import { resolveDataSource } from "@/lib/repositories/source";

export const metadata: Metadata = { title: "AI Project Builder" };

const GROUPS: { title: string; statuses: BuildStatus[] }[] = [
  { title: "Planning", statuses: ["draft", "analyzed", "proposals_ready", "proposal_selected", "blueprint_ready", "awaiting_approval"] },
  { title: "Approved", statuses: ["approved"] },
  { title: "Active implementations", statuses: ["queued", "preparing_workspace", "implementing", "testing", "repairing"] },
  { title: "Awaiting review", statuses: ["awaiting_review"] },
  { title: "Completed", statuses: ["completed"] },
  { title: "Failed or cancelled", statuses: ["failed", "cancelled"] },
];

export default function BuilderPage() {
  return (
    <div className="space-y-6">
      <PageHeader title="AI Project Builder" description="Turn a real job's requirements and your verified skill gaps into a planned, sandbox-built, tested portfolio project that you review before anything is published to your GitHub." />
      <Suspense fallback={<TableSkeleton label="Loading projects…" rows={4} />}><Content /></Suspense>
    </div>
  );
}

async function Content() {
  await connection();
  if (resolveDataSource(process.env) !== "database") return <PreviewNotice title="Database mode required">The Project Builder works with your stored jobs and skills.</PreviewNotice>;
  const { userId } = await requireOwner();
  const data = await loadBuilderDashboard(getPrisma(), userId);
  const saving = getMutationAvailability();
  return (
    <div className="space-y-6">
      <Card>
        <CardHeader>
          <CardTitle>Executor</CardTitle>
          <CardDescription>
            Planning: {data.config.planner === "local" ? "local deterministic planner (free)" : "Claude Code (AI)"} · Coding agent: {data.config.agent}{data.config.agent === "claude-code" ? ` (${data.config.agentModel}${data.config.claudeFound ? "" : ", CLI not found"})` : ""} ·
            Sandbox: Docker on this desktop · AI spend: ${data.spend.last24h.toFixed(2)} in 24 h of ${data.config.daily} · ${data.spend.month.toFixed(2)} this month of ${data.config.monthly}
          </CardDescription>
        </CardHeader>
      </Card>
      {GROUPS.map((g) => {
        const rows = data.builds.filter((b) => g.statuses.includes(b.status as BuildStatus));
        if (!rows.length) return null;
        return (
          <Card key={g.title}>
            <CardHeader><CardTitle>{g.title} ({rows.length})</CardTitle></CardHeader>
            <CardContent>
              <ul className="divide-y rounded-lg border" aria-label={g.title}>
                {rows.map((b) => (
                  <li key={b.id} className="flex flex-wrap items-center justify-between gap-2 p-3">
                    <div className="min-w-0">
                      <Link href={`/projects/builder/${b.id}`} className="font-medium text-primary underline-offset-4 hover:underline">{b.title}</Link>
                      <div className="text-xs text-muted-foreground">{b.job ? `${b.job.title} · ${b.job.company}` : "Job removed"} · updated {formatDateTime(b.updatedAt.toISOString())}</div>
                    </div>
                    <div className="flex flex-wrap items-center gap-1.5">
                      <Badge variant="secondary">{BUILD_STATUS_LABELS[b.status as BuildStatus] ?? b.status}</Badge>
                      <Badge variant="outline">{b.tier}</Badge>
                      {b.publication ? <Badge variant={b.publication.status === "published" ? "success" : "info"}>GitHub: {b.publication.status.replaceAll("_", " ")}</Badge> : null}
                    </div>
                  </li>
                ))}
              </ul>
            </CardContent>
          </Card>
        );
      })}
      {data.builds.length === 0 ? <EmptyState icon={Hammer} title="No projects yet" description="Start from one of your recommended jobs below or from any job's page." /> : null}
      <Card>
        <CardHeader>
          <CardTitle>Start from a recommended job</CardTitle>
          <CardDescription>Starting runs only the deterministic skill-gap analysis. Proposals, blueprints and builds each need your explicit action.</CardDescription>
        </CardHeader>
        <CardContent>
          {data.candidates.length === 0 ? <p className="text-sm text-muted-foreground">No recommended jobs yet. Add Master Skills evidence and refresh recommendations.</p> : (
            <ul className="divide-y rounded-lg border" aria-label="Recommended jobs">
              {data.candidates.map((c) => (
                <li key={c.jobId} className="flex flex-wrap items-center justify-between gap-2 p-3">
                  <div className="min-w-0">
                    <Link href={`/jobs/${encodeURIComponent(c.jobId)}`} className="font-medium underline-offset-4 hover:underline">{c.job.title}</Link>
                    <div className="text-xs text-muted-foreground">{c.job.company} · {c.category} · relevance {Math.round(c.score)}</div>
                  </div>
                  <BuildProjectButton jobId={c.jobId} disabledReason={saving.enabled ? null : saving.reason} />
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
