import type { Metadata } from "next";
import { Suspense } from "react";
import { CareerSourceDirectory } from "@/components/boards/career-source-directory";
import { QUEUE_FILTERS, type DiscoveryQueueFilter } from "@/lib/discovery/queue-filters";
import { loadSourceDirectory } from "@/lib/discovery/source-directory";
import { BoardsManager } from "@/components/boards/boards-manager";
import { DiscoveryPanel } from "@/components/boards/discovery-panel";
import { PageHeader } from "@/components/page-header";
import { Button } from "@/components/ui/button";
import { TableSkeleton } from "@/components/page-skeletons";
import { getMutationAvailability } from "@/lib/auth/server-actor";
import { getBoardSyncRunsPage, getDiscoveryDashboard, getEmployerBoards, getEmployerBoardsPage, getSourceHealth } from "@/lib/data";
import { parsePageParam } from "@/lib/pagination";
import { SourceHealthPanel } from "@/components/boards/source-health-panel";

export const metadata: Metadata = { title: "Employer boards" };

export default function BoardsPage({ searchParams }: PageProps<"/boards">) {
  return (
    <div className="space-y-6">
      <PageHeader
        title="Employer boards"
        actions={<Button asChild variant="outline"><a href="#career-source-directory">Browse career sources</a></Button>}
        description="Career sources: Greenhouse, Lever, Ashby and SmartRecruiters boards, Workday career sites and company career pages. Enabled sources are synced automatically by the background worker; Sync now imports a source's published Canadian entry-level postings immediately."
      />
      <Suspense fallback={<TableSkeleton label="Loading employer boards…" rows={4} />}>
        <BoardsContent searchParams={searchParams} />
      </Suspense>
      <Suspense fallback={<TableSkeleton label="Loading source health…" rows={3} />}>
        <HealthContent />
      </Suspense>
      <Suspense fallback={<TableSkeleton label="Loading board discovery…" rows={3} />}>
        <DiscoveryContent searchParams={searchParams} />
      </Suspense>
    </div>
  );
}

/** Database mode only: provider health, freshness and discovery yield (Milestone 3E). */
async function HealthContent() {
  const data = await getSourceHealth();
  return data ? <SourceHealthPanel data={data} saving={getMutationAvailability()} /> : null;
}

/** Database mode only: candidates, evidence and discovery runs (Milestone 3C). */
async function DiscoveryContent({ searchParams }: { searchParams: PageProps<"/boards">["searchParams"] }) {
  const params = await searchParams;
  const requested = params.discoveryStatus;
  const filter = typeof requested === "string" && Object.hasOwn(QUEUE_FILTERS, requested)
    ? requested as DiscoveryQueueFilter : "review";
  const query = typeof params.discoveryQ === "string" ? params.discoveryQ.trim().slice(0, 160) : "";
  const page = typeof params.discoveryPage === "string" ? Number(params.discoveryPage) : 1;
  const provider = typeof params.discoveryProvider === "string" ? params.discoveryProvider : null;
  const data = await getDiscoveryDashboard({ filter, query, provider, page: Number.isSafeInteger(page) && page > 0 ? page : 1 });
  return data ? <DiscoveryPanel data={data} saving={getMutationAvailability()} /> : null;
}

/** Request-time data (boards, sync history) streams in below the static header. */
async function BoardsContent({ searchParams }: { searchParams: PageProps<"/boards">["searchParams"] }) {
  const params = await searchParams;
  // Each table pages independently (?boardsPage=, ?runsPage=), 10 rows per page, server-side.
  const [page, runs, all] = await Promise.all([
    getEmployerBoardsPage(parsePageParam(params.boardsPage)),
    getBoardSyncRunsPage(parsePageParam(params.runsPage)),
    getEmployerBoards(),
  ]);
  return (
    <>
      <BoardsManager boards={page} runs={runs} saving={getMutationAvailability()} />
      <CareerSourceDirectory sources={loadSourceDirectory(all)} />
    </>
  );
}
