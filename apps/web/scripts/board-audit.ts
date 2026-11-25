/**
 * Read-only audit of employer boards and the "Needs attention" discovery
 * queue (docs/BOARD_RELIABILITY_AUDIT.md). Makes no network requests and
 * writes nothing: the session is set read-only before any query.
 *
 *   npm run board-audit            # summary
 *   npm run board-audit -- --rows  # also every item with its category
 *   npm run board-audit -- --json  # machine-readable
 */
import "dotenv/config";
import { createPrismaClient } from "../lib/db/client";
import { auditQueue, PRIMARY_LABELS, type PrimaryCategory } from "../lib/boards/audit";
import { QUEUE_FILTERS } from "../lib/discovery/queue-filters";
import { isManifestCandidate } from "../lib/discovery/manifest-policy";
import { loadDiscoveryDashboard } from "../lib/discovery/dashboard";

async function main() {
  const args = new Set(process.argv.slice(2));
  // Every pooled connection starts read-only (libpq startup option), so this script cannot write.
  const url = new URL(process.env.DATABASE_URL ?? "");
  url.searchParams.set("options", "-c default_transaction_read_only=on");
  const prisma = createPrismaClient(url.toString());
  try {
    const [boards, open, dashboard] = await Promise.all([
      prisma.employerBoard.findMany({ select: { id: true, provider: true, boardToken: true, region: true, boardUrl: true, employerName: true } }),
      prisma.discoveryCandidate.findMany({
        where: { status: { in: [...QUEUE_FILTERS.review.statuses] } },
        select: { id: true, provider: true, boardToken: true, region: true, boardUrl: true, companyName: true, status: true, statusReason: true,
          source: true, attempts: true, ownershipVerifiedAt: true, boardVerifiedAt: true, lastDiscoveredAt: true, sourceConfig: true },
      }),
      // Directory ("link only"/approvable manifest) entries exactly as the Boards page counts them.
      loadDiscoveryDashboard(prisma, process.env, { filter: "links", query: "", page: 1 }),
    ]);
    const allDirectory = await loadDiscoveryDashboard(prisma, process.env, { filter: "review", query: "", page: 1 });
    const directoryIds = new Set<string>();
    const directory: { id: string; employer: string; approvable: boolean }[] = [];
    // Page through the review filter's directory entries (links follow candidates).
    for (let page = 1; page <= allDirectory.queue.pages; page++) {
      const d = page === 1 ? allDirectory : await loadDiscoveryDashboard(prisma, process.env, { filter: "review", query: "", page });
      for (const l of d.links) if (!directoryIds.has(l.id)) { directoryIds.add(l.id); directory.push({ id: l.id, employer: l.employer, approvable: l.approvable }); }
    }
    const result = auditQueue(boards, open.map((c) => ({ ...c, manifest: isManifestCandidate(c.sourceConfig) })), directory);
    if (args.has("--json")) {
      console.log(JSON.stringify({ ...result, rows: args.has("--rows") ? result.rows : undefined, uiTotal: allDirectory.queue.total, linkOnlyOnPage: dashboard.queue.linkCount }, null, 2));
      return;
    }
    console.log("Needs Attention audit (read-only)\n");
    console.log(`Total items shown under Needs attention: ${result.total} (UI reports ${allDirectory.queue.total})`);
    console.log(`  Discovery candidates: ${result.candidates}  ·  Career-directory entries: ${result.directory}`);
    console.log(`  Unique employers: ${result.uniqueEmployers}  ·  Unique source identities: ${result.uniqueSourceIdentities}`);
    console.log(`  By status: ${Object.entries(result.byStatus).map(([k, v]) => `${k} ${v}`).join(", ")}`);
    console.log(`  By provider: ${Object.entries(result.byProvider).map(([k, v]) => `${k} ${v}`).join(", ")}\n`);
    console.log("Primary category (each item counted once; sums to the total):");
    for (const [k, v] of Object.entries(result.primary)) if (v) console.log(`  ${String(v).padStart(4)}  ${PRIMARY_LABELS[k as PrimaryCategory]}`);
    console.log("\nOverlap flags (pairs; secondary, may overlap the categories above):");
    for (const [k, v] of Object.entries(result.overlapFlags)) console.log(`  ${String(v).padStart(4)}  ${k}`);
    for (const g of result.groups) console.log(`        ${g.kind}: ${g.members.join("  <>  ")}`);
    console.log(`\nRegistered boards: ${result.boards.total}; duplicate/overlap pairs among them: ${result.boards.duplicates.length}`);
    for (const d of result.boards.duplicates) console.log(`  ${d.kind}: ${d.a}  <>  ${d.b}`);
    if (args.has("--rows")) for (const r of result.rows) console.log(`${r.category}\t${r.label}`);
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
