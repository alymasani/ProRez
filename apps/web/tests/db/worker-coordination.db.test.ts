/**
 * Production worker coordination (M17 rollout), PostgreSQL + scripted providers (0 model calls):
 * exclusive task ownership, duplicate workers, lease expiry and recovery, restart after interruption, lease loss
 * (a stalled worker never keeps running a reclaimed task), and the single Studio lane per database.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import pg from "pg";
import { importMasterResume, parseMasterMarkdown } from "@/lib/studio/master";
import type { GenerateRequest, GenerateResult, StudioProvider } from "@/lib/studio/providers";
import { enqueueTask, startWorkspace } from "@/lib/studio/service";
import { startSingletonLane, transactionPooled } from "@/lib/studio/singleton";
import { claimStudioTask, processNextStudioTask } from "@/lib/studio/worker";
import { createTestPrisma, truncateAll } from "./helpers";
import { requireTestDatabaseUrl } from "./test-database";

const db = createTestPrisma();
afterAll(async () => { await db.$disconnect(); });
beforeEach(async () => { await truncateAll(db); });
const log = () => undefined;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Scripted provider that counts calls; optionally waits (abortable) or waits until aborted. */
function counting(opts: { delayMs?: number; untilAborted?: boolean } = {}) {
  const state = { calls: 0, aborted: 0 };
  const provider: StudioProvider = {
    name: "fixture", model: "fake",
    async generate<T>(req: GenerateRequest<T>): Promise<GenerateResult<T>> {
      state.calls++;
      const usage = { provider: "fixture", model: "fake", inputTokens: 0, outputTokens: 0, costUsd: 0, costNote: "" };
      const wait = opts.untilAborted ? 60_000 : opts.delayMs ?? 0;
      if (wait) await new Promise<void>((resolve) => { const t = setTimeout(resolve, wait); req.signal?.addEventListener("abort", () => { clearTimeout(t); resolve(); }); });
      if (req.signal?.aborted) { state.aborted++; return { ok: false, error: "Cancelled.", usage, cancelled: true }; }
      const parsed = req.schema.safeParse({ summary: { text: "Engineer who rewrites Python ETL jobs.", sources: [] }, order: [], entries: [], skills: [], gaps: [] });
      return parsed.success ? { ok: true, value: parsed.data, usage } : { ok: false, error: "schema", usage };
    },
  };
  return { provider, state };
}

async function seedTask() {
  const user = await db.appUser.create({ data: { authSubject: randomUUID(), role: "owner", email: `${randomUUID()}@t.test` } });
  await importMasterResume(db, user.id, parseMasterMarkdown(`# Sam Rivera\n\n## Experience\n\n### Software Developer Intern — Northwind Energy\n*Python* | Calgary, AB | May 2025 – Aug. 2025\n\n- Cut report generation time from 2 minutes to 15 seconds by rewriting Python ETL jobs\n`));
  const job = await db.jobPosting.create({ data: { id: `job-${randomUUID()}`, dedupeKey: `t|${randomUUID()}`, company: "Acme", title: "Data Intern", jobType: "internship", firstDiscoveredAt: new Date(), primarySourceId: "src-company-site", postingUrl: "https://jobs.example.com/acme/1", description: "Python required." } });
  const ws = await startWorkspace(db, user.id, job.id, 1, { seedStarterDraft: true });
  if (!ws.ok) throw new Error("workspace");
  const v1 = await db.resumeArtifact.findFirstOrThrow({ where: { applicationId: ws.value.applicationId } });
  const t = await enqueueTask(db, user.id, { applicationId: ws.value.applicationId, task: "tailor_resume", payload: { baseVersionId: v1.id }, dedupeKey: `tailor:${v1.id}` });
  if (!t.ok) throw new Error("enqueue");
  return { userId: user.id, applicationId: ws.value.applicationId, runId: t.value.id };
}

describe("task ownership", () => {
  it("one queued task is claimed by exactly one of many concurrent workers", async () => {
    const { runId } = await seedTask();
    const claims = await Promise.all(Array.from({ length: 8 }, (_, i) => claimStudioTask(db, `w${i}`, 60_000)));
    expect(claims.filter(Boolean)).toEqual([runId]);
    const run = await db.workflowRun.findUniqueOrThrow({ where: { id: runId } });
    expect(run).toMatchObject({ status: "running", attempts: 1 });
  });

  it("two worker loops on one task make exactly one provider call and record one outcome", async () => {
    const { runId } = await seedTask();
    const { provider, state } = counting({ delayMs: 300 });
    const loop = async (owner: string) => { while (await processNextStudioTask(db, owner, log, { provider: () => provider, pollCancelMs: 50 })) { /* drain */ } };
    await Promise.all([loop("worker-a"), loop("worker-b")]);
    expect(state.calls).toBe(1);
    const run = await db.workflowRun.findUniqueOrThrow({ where: { id: runId } });
    expect(run.status).toBe("succeeded");
    expect(run.attempts).toBe(1);
    expect(["worker-a", "worker-b"]).toContain((run.result as { workerOwner?: string }).workerOwner);
  });
});

describe("lease expiry, restart and interruption", () => {
  it("an expired lease (crashed worker) is reclaimed once; the crashed worker can no longer write the outcome", async () => {
    const { runId } = await seedTask();
    expect(await claimStudioTask(db, "crashed", 1)).toBe(runId); // lease expires immediately; the worker "died"
    await sleep(20);
    const { provider, state } = counting();
    expect(await processNextStudioTask(db, "restarted", log, { provider: () => provider, pollCancelMs: 50 })).toBe(true);
    const run = await db.workflowRun.findUniqueOrThrow({ where: { id: runId } });
    expect(run).toMatchObject({ status: "succeeded", attempts: 2, leaseOwner: null });
    expect(state.calls).toBe(1);
    const late = await db.workflowRun.updateMany({ where: { id: runId, leaseOwner: "crashed" }, data: { status: "failed" } });
    expect(late.count).toBe(0);
  });

  it("a task interrupted three times is stopped, never retried a fourth time", async () => {
    const { runId } = await seedTask();
    await db.workflowRun.update({ where: { id: runId }, data: { status: "running", attempts: 3, leaseOwner: "gone", leaseExpiresAt: new Date(Date.now() - 1000) } });
    const { provider, state } = counting();
    expect(await processNextStudioTask(db, "next", log, { provider: () => provider })).toBe(false);
    const run = await db.workflowRun.findUniqueOrThrow({ where: { id: runId } });
    expect(run.status).toBe("failed");
    expect(run.errorMessage).toContain("interrupted repeatedly");
    expect(state.calls).toBe(0);
  });

  it("a stalled worker whose task was reclaimed aborts its provider call and writes nothing", async () => {
    const { runId, applicationId } = await seedTask();
    const before = await db.application.findUniqueOrThrow({ where: { id: applicationId }, select: { preparationStatus: true } });
    const { provider, state } = counting({ untilAborted: true });
    const events: string[] = [];
    const running = processNextStudioTask(db, "stalled", (e) => { events.push(e); }, { provider: () => provider, pollCancelMs: 50 });
    for (let i = 0; i < 100 && state.calls === 0; i++) await sleep(20);
    expect(state.calls).toBe(1);
    // Another worker reclaimed it after the lease expired (simulated: ownership moved).
    await db.workflowRun.update({ where: { id: runId }, data: { leaseOwner: "reclaimer", leaseExpiresAt: new Date(Date.now() + 60_000), attempts: 2 } });
    await running;
    expect(state.aborted).toBe(1);
    expect(events).toContain("studio_lease_lost");
    const run = await db.workflowRun.findUniqueOrThrow({ where: { id: runId } });
    expect(run).toMatchObject({ status: "running", leaseOwner: "reclaimer" }); // untouched: the reclaimer owns the outcome
    expect((await db.application.findUniqueOrThrow({ where: { id: applicationId }, select: { preparationStatus: true } })).preparationStatus).toBe(before.preparationStatus);
  });
});

describe("one Studio lane per database", () => {
  const url = requireTestDatabaseUrl();
  it("recognises the transaction pooler, where session advisory locks do not exclude (verified on production)", () => {
    expect(transactionPooled("postgresql://u:p@aws-1-us-east-1.pooler.supabase.com:6543/postgres")).toBe(true);
    expect(transactionPooled("postgresql://u:p@aws-1-us-east-1.pooler.supabase.com:5432/postgres")).toBe(false);
    expect(transactionPooled("postgresql://prorez@127.0.0.1:5433/prorez_test")).toBe(false);
  });
  it("a duplicate worker stays on standby, takes over when the holder stops, and on connection loss", async () => {
    const lockName = `test-lane-${randomUUID()}`;
    const started: string[] = [];
    const events: string[] = [];
    const lane = (id: string) => startSingletonLane({ url, lockName, retryMs: 100, checkMs: 50, log: (e) => events.push(`${id}:${e}`), start: () => { started.push(id); return { stop: async () => { started.push(`${id}-stopped`); } }; } });
    const a = lane("a");
    await sleep(300);
    const b = lane("b");
    await sleep(400);
    expect(started).toEqual(["a"]);
    expect(a.holding()).toBe(true);
    expect(b.holding()).toBe(false);
    expect(events).toContain("b:studio_lane_standby");

    await a.stop(); // clean shutdown: releases the lock
    for (let i = 0; i < 50 && !b.holding(); i++) await sleep(50);
    expect(b.holding()).toBe(true);
    expect(started).toEqual(["a", "a-stopped", "b"]);

    // The holder's connection dies (crash, network): its lane stops; a standby takes over.
    const c = lane("c");
    await sleep(300);
    expect(c.holding()).toBe(false);
    const admin = new pg.Client({ connectionString: url });
    await admin.connect();
    await admin.query("select pg_terminate_backend(pid) from pg_locks where locktype = 'advisory' and objid = (hashtext($1)::bigint & 4294967295) and granted", [lockName]);
    await admin.end();
    for (let i = 0; i < 60 && !c.holding(); i++) await sleep(50);
    expect(started).toContain("b-stopped");
    expect(c.holding()).toBe(true);
    expect(b.holding()).toBe(false);
    await b.stop(); await c.stop();
  });
});
