/**
 * Read-only retrospective dry run of the technical-internship alert mode (Telegram maintenance patch).
 * Lists Canadian software and computing internships discovered since the Telegram link, whether they were notified,
 * and exactly which ones enabling the mode now would send (24-hour freshness, duplicates excluded). Sends nothing.
 *   node node_modules/tsx/dist/cli.mjs --env-file=.env.supabase.local scripts/telegram-technical-dry-run.ts
 */
import { readFileSync } from "node:fs";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "../lib/generated/prisma/client";
import { ANALYSIS_VERSION, geographyTier, recommendationLabels } from "../lib/recommend/engine";
import { technicalInternship } from "../lib/telegram/technical";

async function main() {
  const u = new URL(process.env.DIRECT_URL ?? process.env.DATABASE_URL!); for (const p of ["sslrootcert", "sslmode"]) u.searchParams.delete(p);
  const ca = process.env.PROREZ_PG_CA || "D:/Side Projects/ProRez/prod-ca-2021.crt";
  const local = ["127.0.0.1", "localhost"].includes(u.hostname);
  const db = new PrismaClient({ adapter: new PrismaPg(local ? { connectionString: u.toString() } : { connectionString: u.toString(), ssl: { rejectUnauthorized: true, ca: readFileSync(ca, "utf8") } }) });
  try {
    const conn = await db.telegramConnection.findFirst({ where: { active: true }, include: { user: { select: { id: true, notificationPrefs: { select: { regions: true } } } } } });
    if (!conn) { console.log("No active Telegram connection."); return; }
    const userId = conn.user.id, prefs = conn.user.notificationPrefs;
    const regions = prefs?.regions ?? ["calgary", "alberta", "remote_canada"];
    const now = new Date();
    const jobs = await db.jobPosting.findMany({
      where: { isDemo: false, createdAt: { gte: conn.linkedAt } },
      include: {
        locations: { orderBy: { position: "asc" } },
        recommendations: { where: { userId }, select: { score: true, category: true, geoTier: true, analysisVersion: true } },
        recommendationFeedback: { where: { userId }, select: { feedback: true } },
      },
      orderBy: { createdAt: "desc" },
    });
    const sent = new Set((await db.notificationOutbox.findMany({ where: { userId, status: { not: "cancelled" } }, select: { jobId: true, payload: true } }))
      .flatMap((o) => o.jobId ? [o.jobId] : ((o.payload as { jobIds?: string[] } | null)?.jobIds ?? [])));
    const region = (t: number) => t <= 3 ? "calgary" : t <= 5 ? "alberta" : t === 6 ? "remote_canada" : "other_canada";
    const rows = [];
    for (const job of jobs) {
      const hit = technicalInternship(job);
      if (!hit) continue;
      const rec = job.recommendations[0];
      const tier = Math.min(rec?.geoTier ?? 8, geographyTier(job.locations.map((l) => ({ city: l.city, province: l.province, arrangement: l.arrangement, arrangementStated: l.arrangementStated }))));
      const why: string[] = [];
      if (tier >= 8) why.push("outside Canada / unknown location");
      else if (!regions.includes(region(tier))) why.push(`region ${region(tier)} not selected`);
      if (["expired", "dismissed"].includes(job.discoveryStatus)) why.push(job.discoveryStatus);
      if (job.recommendationFeedback.some((f) => ["dismissed", "irrelevant"].includes(f.feedback))) why.push("muted by owner");
      const fresh = now.getTime() - job.createdAt.getTime() <= 24 * 3600_000;
      rows.push({
        created: job.createdAt.toISOString().slice(0, 16), title: job.title.slice(0, 60), company: job.company, area: hit.area, region: tier < 8 ? region(tier) : "-",
        score: rec ? `${rec.score} ${recommendationLabels[rec.category as keyof typeof recommendationLabels] ?? rec.category}${rec.analysisVersion === ANALYSIS_VERSION ? "" : " (stale)"}` : "not scored",
        notified: sent.has(job.id), eligible: why.length === 0, excludedBy: why.join("; "),
        wouldSendNow: why.length === 0 && fresh && !sent.has(job.id),
      });
    }
    const missed = rows.filter((r) => r.eligible && !r.notified);
    console.log(JSON.stringify({
      since: conn.linkedAt.toISOString(), regions, technicalInternships: rows.length, eligible: rows.filter((r) => r.eligible).length,
      previouslyNotified: rows.filter((r) => r.notified).length, previouslyMissed: missed.length, wouldSendNow: rows.filter((r) => r.wouldSendNow).length,
    }, null, 1));
    for (const r of rows) console.log(`${r.wouldSendNow ? "SEND" : r.notified ? "sent" : r.eligible ? "miss" : "skip"} | ${r.created} | ${r.title} | ${r.company} | ${r.area} | ${r.region} | ${r.score}${r.excludedBy ? ` | ${r.excludedBy}` : ""}`);
  } finally { await db.$disconnect(); }
}
main().catch((e) => { console.error(String(e?.message ?? e).replace(/postgres(ql)?:\/\/[^\s"]+/g, "<url>")); process.exit(1); });
