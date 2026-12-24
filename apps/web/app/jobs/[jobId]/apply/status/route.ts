/**
 * Lightweight, owner-scoped polling endpoint for live Application Studio task
 * progress (LIVE-02). Reads only compact run status and latest check/version
 * ids — zero AI calls, zero rendering, zero document prose.
 */
import { getViewer } from "@/lib/auth/session";
import { getPrisma } from "@/lib/db/client";
import { resolveDataSource } from "@/lib/repositories/source";
import { readProgress, runKind } from "@/lib/studio/run-progress";

export async function GET(req: Request, ctx: { params: Promise<{ jobId: string }> }) {
  if (resolveDataSource(process.env) !== "database") {
    return Response.json({ error: "Database mode required" }, { status: 404 });
  }
  const viewer = await getViewer();
  if (!viewer) return Response.json({ error: "Sign in required" }, { status: 401 });
  if (viewer.role !== "owner") return Response.json({ error: "Not found" }, { status: 404 });

  const { jobId: rawJobId } = await ctx.params;
  const jobId = decodeURIComponent(rawJobId);
  const db = getPrisma();
  const app = await db.application.findFirst({
    where: { jobId, userId: viewer.userId },
    select: { id: true },
  });
  if (!app) return Response.json({ error: "Not found" }, { status: 404 });

  const url = new URL(req.url);
  const rawIds = (url.searchParams.get("runIds") ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter((s) => s.length > 0 && s.length <= 120)
    .slice(0, 10);

  const [activeRuns, trackedRuns, latestCheck, latestResume, latestLetter] = await Promise.all([
    db.workflowRun.findMany({
      where: { applicationId: app.id, userId: viewer.userId, task: { not: null }, status: { in: ["queued", "running"] } },
      orderBy: { createdAt: "desc" },
      take: 20,
      select: { id: true, task: true, status: true, summary: true, createdAt: true, payload: true, result: true },
    }),
    rawIds.length
      ? db.workflowRun.findMany({
          where: { id: { in: rawIds }, applicationId: app.id, userId: viewer.userId },
          select: { id: true, task: true, status: true, summary: true, errorMessage: true, finishedAt: true, result: true, createdAt: true, payload: true },
        })
      : Promise.resolve([]),
    db.documentCheck.findFirst({
      where: { applicationId: app.id, userId: viewer.userId },
      orderBy: { createdAt: "desc" },
      select: { id: true },
    }),
    db.resumeArtifact.findFirst({
      where: { applicationId: app.id, userId: viewer.userId },
      orderBy: { createdAt: "desc" },
      select: { id: true },
    }),
    db.coverLetterArtifact.findFirst({
      where: { applicationId: app.id, userId: viewer.userId },
      orderBy: { createdAt: "desc" },
      select: { id: true },
    }),
  ]);

  const tracked = trackedRuns.map((r) => {
    const res = r.result as { checkId?: string; skipped?: string; cached?: boolean } | null;
    return {
      id: r.id,
      task: r.task,
      status: r.status,
      summary: r.summary,
      errorMessage: r.errorMessage,
      finishedAt: r.finishedAt ? r.finishedAt.toISOString() : null,
      checkId: res?.checkId ?? null,
      skipped: res?.skipped ?? null,
      cached: Boolean(res?.cached),
      kind: runKind(r.task, r.payload),
      createdAt: r.createdAt.toISOString(),
      progress: r.status === "running" ? readProgress(r.result) : null,
    };
  });

  return Response.json(
    {
      activeRuns: activeRuns.map((r) => ({
        id: r.id,
        task: r.task,
        status: r.status,
        summary: r.summary,
        createdAt: r.createdAt.toISOString(),
        kind: runKind(r.task, r.payload),
        progress: r.status === "running" ? readProgress(r.result) : null,
      })),
      tracked,
      latestCheckId: latestCheck?.id ?? null,
      latestResumeId: latestResume?.id ?? null,
      latestLetterId: latestLetter?.id ?? null,
      serverTime: new Date().toISOString(),
    },
    {
      headers: {
        "cache-control": "private, no-store",
        "x-content-type-options": "nosniff",
      },
    },
  );
}
