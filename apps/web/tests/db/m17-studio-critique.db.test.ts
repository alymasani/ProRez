/**
 * M17 S1–S9 on PostgreSQL with scripted providers (0 model calls): Direct V2.1 generation → raw persistence → render →
 * automatic critique (engine v3) → recommendation application → refreshed review → comparison → approval → export,
 * plus critique failure after generation, retry without regeneration, exact cache reuse, stale reviews and invalidation.
 */
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { createLocalStore } from "@/lib/documents/store";
import { scriptedProvider } from "@/lib/benchmark/cross-role";
import { freshResumeOutputSchema } from "@/lib/intelligence/fresh-generation";
import { applyResumeRecommendationsAction } from "@/lib/intelligence/service";
import { scriptedCritique, type CritiqueCallKind } from "@/lib/intelligence/test-critique";
import { defaultFormat, formatKey } from "@/lib/studio/format";
import { loadWorkspace } from "@/lib/studio/load";
import { importMasterResume, loadEvidence, parseMasterMarkdown } from "@/lib/studio/master";
import type { GenerateRequest, GenerateResult, StudioProvider } from "@/lib/studio/providers";
import { approveVersion, enqueueTask, loadJobContext, startWorkspace } from "@/lib/studio/service";
import { processNextStudioTask } from "@/lib/studio/worker";
import { createTestPrisma, truncateAll } from "./helpers";

const db = createTestPrisma();
const log = () => undefined;
const storeDir = mkdtempSync(join(tmpdir(), "prorez-m17-db-"));

const MD = `# Sam Rivera

+1 403 555 0100 | [sam@example.com](mailto:sam@example.com) | Calgary, AB

## Education

### Example University — Calgary, AB
*BSc Software Engineering* | Sep. 2022 – May 2027
- GPA 3.92/4.00

## Experience

### Data & Software Intern — Northwind Energy
*Python, PostgreSQL* | Calgary, AB | May 2025 – Aug. 2025
- Cut daily ETL pipeline runtime from 42 minutes to 4 minutes across 12M telemetry rows using Python and PostgreSQL partitioning
- Authored 18 incremental data models with automated schema tests serving 4 operations teams
- Built batch ingestion jobs processing 80 GB/day of smart-meter readings with zero missed SLAs

## Projects

### Technical Projects

#### Campus Transit Ingestion Pipeline — Personal Project | Python, PostgreSQL — Jan. 2025 – Apr. 2025
- Designed a streaming GTFS-RT ingestion pipeline in Python and PostgreSQL processing 250k bus positions/day with 99.8% uptime
- Wrote an alerting service that flags stale feeds within 30 seconds
`;

type Call = "generate" | CritiqueCallKind;
interface State { calls: Call[]; fail?: (k: Call) => boolean; recommend?: boolean }
function model(state: State): StudioProvider {
  const gen = scriptedProvider().provider;
  return {
    name: "codex", model: "gpt-6.2-sol",
    async generate<T>(req: GenerateRequest<T>): Promise<GenerateResult<T>> {
      if (req.schema === (freshResumeOutputSchema as unknown)) {
        state.calls.push("generate");
        if (state.fail?.("generate")) return { ok: false, error: "scripted generation failure", usage: { provider: "codex", model: "gpt-6.2-sol", inputTokens: 1, outputTokens: 0, costUsd: 0, costNote: "scripted" } };
        return gen.generate(req);
      }
      const crit = scriptedCritique({ fail: state.fail, recommend: state.recommend });
      const r = await crit.provider.generate(req);
      state.calls.push(crit.calls[0]);
      return r;
    },
  };
}
/** Generation (incl. at most one page-fill corrective pass) strictly before any critique call; then the critique calls. */
const afterGeneration = (calls: Call[]) => { const last = calls.lastIndexOf("generate"); expect(calls.slice(0, last + 1).every((c) => c === "generate")).toBe(true); expect(last + 1).toBeLessThanOrEqual(2); return calls.slice(last + 1); };
const drain = async (state: State) => { while (await processNextStudioTask(db, "m17-test-worker", log, { pollCancelMs: 50, provider: () => model(state), store: createLocalStore(storeDir) })) { /* drain */ } };

const ENV = { PROREZ_INTEL_GENERATOR: "direct-v2.1", PROREZ_INTEL_REVIEW_ENGINE: "v3", PROREZ_INTEL_CRITIQUE: "separate" } as const;
let saved: Record<string, string | undefined> = {};
const setEnv = (e: Record<string, string>) => { for (const [k, v] of Object.entries(e)) { if (!(k in saved)) saved[k] = process.env[k]; process.env[k] = v; } };

async function seed() {
  const user = await db.appUser.create({ data: { authSubject: randomUUID(), role: "owner" } });
  await importMasterResume(db, user.id, parseMasterMarkdown(MD));
  const job = await db.jobPosting.create({ data: {
    id: `job-${randomUUID()}`, dedupeKey: `m17|${randomUUID()}`, company: "Rivian", title: "Data Engineering Intern", jobType: "internship", firstDiscoveredAt: new Date(),
    primarySourceId: "src-company-site", postingUrl: "https://jobs.example.com/m17", description: "Build scalable ETL pipelines.\nRequired:\n- Python and PostgreSQL\nPreferred: React.",
  } });
  const started = await startWorkspace(db, user.id, job.id);
  if (!started.ok) throw new Error(started.message);
  return { user, job, applicationId: started.value.applicationId };
}
async function generate(userId: string, applicationId: string, jobId: string, state: State) {
  const fmt = defaultFormat("jakes");
  const ev = await loadEvidence(db, userId);
  const ctx = await loadJobContext(db, jobId);
  const t = await enqueueTask(db, userId, { applicationId, task: "tailor_resume", provider: "codex", payload: { operation: "fresh_generate", engine: "intel", mode: "professional", pageLimit: 1, format: fmt, formatKey: formatKey(fmt), expectedJobHash: ctx!.hash, expectedEvidenceHash: ev.hash }, dedupeKey: `intel_fresh:${applicationId}:${randomUUID()}` });
  if (!t.ok) throw new Error(t.message);
  await drain(state);
  return db.workflowRun.findUniqueOrThrow({ where: { id: t.value.id } });
}
async function review(userId: string, applicationId: string, artifactId: string, state: State) {
  // Exactly what the "Retry review" / "Run review" action enqueues: the review only.
  const t = await enqueueTask(db, userId, { applicationId, task: "alignment", provider: "codex", payload: { kind: "intel_review", artifactId, mode: "professional" }, dedupeKey: `intel_review:${artifactId}:${randomUUID()}` });
  if (!t.ok) throw new Error(t.message);
  await drain(state);
  return db.workflowRun.findUniqueOrThrow({ where: { id: t.value.id } });
}

beforeEach(async () => { saved = {}; setEnv(ENV); await truncateAll(db); });
afterEach(() => { for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; } });
afterAll(async () => { await db.$disconnect(); rmSync(storeDir, { recursive: true, force: true }); });

describe("M17 Studio: Direct V2.1 + automatic critique (engine v3)", () => {
  it("T5: generate (no ATS call first) → raw persisted → auto critique → apply → HM-only reassessment → compare → approve → export", async () => {
    const { user, job, applicationId } = await seed();
    const state: State = { calls: [], recommend: true };
    const gen = await generate(user.id, applicationId, job.id, state);
    expect(gen.status, gen.errorMessage ?? "").toBe("succeeded");
    expect(afterGeneration(state.calls)).toEqual(["ats", "hm"]); // S1: no interpretation before generation; then the automatic critique

    let ws = (await loadWorkspace(db, user.id, job.id))!;
    const v1 = ws.resume!;
    expect(v1.row.baseTemplate).toBe("intel-direct-v2.1");
    expect(v1.intel.state, JSON.stringify(v1.intel.stale?.reason) + JSON.stringify(v1.intel.stale?.detail)).toBe("current");
    expect(v1.intel.v3).toBeTruthy();
    expect(v1.intel.v3!.qualification.status).toBe("assessed");
    expect(v1.intel.overall.weights).toMatchObject({ ats: 0.4, hiring: 0.6 });
    // S2: the raw generation response is persisted and consumed by the version it produced.
    const raw = await db.documentCheck.findMany({ where: { userId: user.id, provider: { startsWith: "intel:generation-raw:" } } });
    expect(raw.length).toBeGreaterThanOrEqual(1); // one row per generation request (initial + page-fill pass)
    expect(raw.length).toBe(state.calls.filter((c) => c === "generate").length);
    for (const r of raw) expect((r.result as { consumedBy?: string; ok: boolean })).toMatchObject({ consumedBy: v1.row.id, ok: true });

    // Apply the one recommendation → new immutable version + one automatic HM-only review (ATS interpretation cached).
    const rec = v1.intel.review!.recommendations[0];
    expect(rec).toMatchObject({ class: "prioritization", autoApplicable: true });
    // Safeguard: a predicted regression (removing a measured result) is refused unless the owner accepts it explicitly.
    const refused = await applyResumeRecommendationsAction(db, user.id, { checkId: v1.intel.checkId!, recommendationIds: [rec.id] });
    expect(refused.ok).toBe(false);
    expect(await db.resumeArtifact.count({ where: { applicationId } })).toBe(1);
    const applied = await applyResumeRecommendationsAction(db, user.id, { checkId: v1.intel.checkId!, recommendationIds: [rec.id], acceptRegressions: true });
    expect(applied.ok, applied.ok ? "" : applied.message).toBe(true);
    state.calls = [];
    await drain(state);
    expect(state.calls).toEqual(["hm"]);

    ws = (await loadWorkspace(db, user.id, job.id))!;
    const v2 = ws.resume!;
    expect(v2.row.id).not.toBe(v1.row.id);
    expect(v2.row.version).toBe("2");
    expect(v2.intel.state).toBe("current");
    expect(v2.intel.comparison?.baseline.versionId).toBe(v1.row.id);
    // v1 is unchanged (immutable) and keeps its own review.
    expect((await db.resumeArtifact.findUniqueOrThrow({ where: { id: v1.row.id } })).content).toEqual(v1.row.content);

    // Exact cache: re-running the review of an unchanged version makes no call.
    state.calls = [];
    const again = await review(user.id, applicationId, v2.row.id, state);
    expect(again.status).toBe("succeeded");
    expect(state.calls).toEqual([]);

    const ok = await approveVersion(db, user.id, { kind: "resume", id: v2.row.id, acknowledged: [] });
    expect(ok.ok, ok.ok ? "" : ok.message).toBe(true);
    const ex = await enqueueTask(db, user.id, { applicationId, task: "export", payload: { artifactKind: "resume", artifactId: v2.row.id }, dedupeKey: `export:${v2.row.id}` });
    if (!ex.ok) throw new Error(ex.message);
    await drain(state);
    const exRun = await db.workflowRun.findUniqueOrThrow({ where: { id: ex.value.id } });
    expect(exRun.status, exRun.errorMessage ?? "").toBe("succeeded");
    expect(state.calls).toEqual([]); // export never calls a model
  }, 120_000);

  it("T3: critique failure after generation keeps the version; retry re-runs only the review (no generation, cached ATS)", async () => {
    const { user, job, applicationId } = await seed();
    const state: State = { calls: [], fail: (k) => k === "hm" };
    const gen = await generate(user.id, applicationId, job.id, state);
    expect(gen.status).toBe("succeeded");
    expect(afterGeneration(state.calls)).toEqual(["ats", "hm"]);
    let ws = (await loadWorkspace(db, user.id, job.id))!;
    expect(ws.resumes).toHaveLength(1); // shown immediately, independent of the critique
    expect(ws.resume!.intel.state).toBe("failed");

    state.calls = []; state.fail = undefined;
    const retry = await review(user.id, applicationId, ws.resume!.row.id, state);
    expect(retry.status, retry.errorMessage ?? "").toBe("succeeded");
    expect(state.calls).toEqual(["hm"]); // no generation, no second interpretation
    ws = (await loadWorkspace(db, user.id, job.id))!;
    expect(ws.resumes).toHaveLength(1);
    expect(ws.resume!.intel.state).toBe("current");
  }, 120_000);

  it("a failed generation creates no version and never falls back; nothing is critiqued", async () => {
    const { user, job, applicationId } = await seed();
    const state: State = { calls: [], fail: (k) => k === "generate" };
    const gen = await generate(user.id, applicationId, job.id, state);
    expect(gen.status).toBe("failed");
    expect(state.calls).toEqual(["generate"]);
    expect(await db.resumeArtifact.count({ where: { applicationId } })).toBe(0);
  }, 60_000);

  it("stale handling: an edited version never shows the parent's review as current; evidence changes invalidate the cache", async () => {
    const { user, job, applicationId } = await seed();
    const state: State = { calls: [], recommend: true };
    await generate(user.id, applicationId, job.id, state);
    let ws = (await loadWorkspace(db, user.id, job.id))!;
    const v1 = ws.resume!;
    // A manual edit (no automatic review): the new version is not current, the old review appears only as stale.
    const { saveResumeEdit } = await import("@/lib/studio/service");
    const content = structuredClone(v1.content);
    const target = content.entries.find((e) => e.bullets.length >= 2)!;
    target.bullets = target.bullets.slice(0, 1);
    const edit = await saveResumeEdit(db, user.id, { parentId: v1.row.id, content });
    expect(edit.ok).toBe(true);
    ws = (await loadWorkspace(db, user.id, job.id))!;
    expect(ws.resume!.row.id).not.toBe(v1.row.id);
    expect(ws.resume!.intel.state).not.toBe("current");
    expect(ws.resume!.intel.review).toBeNull();

    // Evidence change: the cached review of v1 is no longer current for v1 either; a new review re-interprets (new evidence hash).
    const exp = await db.experience.findFirstOrThrow({ where: { userId: user.id, kind: { not: "education" } }, include: { accomplishments: true } });
    await db.resumeAccomplishment.update({ where: { id: exp.accomplishments[0].id }, data: { text: `${exp.accomplishments[0].text} (updated)` } });
    state.calls = [];
    const r = await review(user.id, applicationId, v1.row.id, state);
    expect(r.status).toBe("succeeded");
    expect(state.calls).toEqual(["ats", "hm"]);
  }, 120_000);

  it("combined critique (flag): one call carries both assessments; the reassessment reuses the produced interpretation", async () => {
    setEnv({ PROREZ_INTEL_CRITIQUE: "combined" });
    const { user, job, applicationId } = await seed();
    const state: State = { calls: [] };
    await generate(user.id, applicationId, job.id, state);
    expect(afterGeneration(state.calls)).toEqual(["combined"]);
    const ws = (await loadWorkspace(db, user.id, job.id))!;
    expect(ws.resume!.intel.state).toBe("current");
    expect(ws.resume!.intel.v3).toMatchObject({ critique: "combined" });
    expect(ws.resume!.intel.v3!.qualification.status).toBe("assessed");
    // The same version again: exact cache (no call).
    state.calls = [];
    await review(user.id, applicationId, ws.resume!.row.id, state);
    expect(state.calls).toEqual([]);
  }, 120_000);
});
