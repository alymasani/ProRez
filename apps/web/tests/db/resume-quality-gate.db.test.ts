/**
 * Résumé quality gate wiring on PostgreSQL with scripted providers (0 model calls): it runs only on the automatic review
 * of a freshly generated draft, stores its report with that review, never fails the review, never loops, and stays off
 * unless PROREZ_RESUME_QUALITY_GATE is set.
 */
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { createLocalStore } from "@/lib/documents/store";
import { scriptedProvider } from "@/lib/benchmark/cross-role";
import { freshResumeOutputSchema } from "@/lib/intelligence/fresh-generation";
import { scriptedCritique, type CritiqueCallKind } from "@/lib/intelligence/test-critique";
import { defaultFormat, formatKey } from "@/lib/studio/format";
import { importMasterResume, loadEvidence, parseMasterMarkdown } from "@/lib/studio/master";
import type { GenerateRequest, GenerateResult, StudioProvider } from "@/lib/studio/providers";
import { enqueueTask, loadJobContext, startWorkspace } from "@/lib/studio/service";
import { processNextStudioTask } from "@/lib/studio/worker";
import { createTestPrisma, truncateAll } from "./helpers";

const db = createTestPrisma();
const log = () => undefined;
const storeDir = mkdtempSync(join(tmpdir(), "prorez-quality-gate-db-"));

const MD = `# Sam Rivera

+1 403 555 0100 | [sam@example.com](mailto:sam@example.com) | Calgary, AB

## Education

### Example University — Calgary, AB
*BSc Software Engineering* | Sep. 2022 – May 2027

## Experience

### Data & Software Intern — Northwind Energy
*Python, PostgreSQL* | Calgary, AB | May 2025 – Aug. 2025
- Cut daily ETL pipeline runtime from 42 minutes to 4 minutes across 12M telemetry rows using Python and PostgreSQL partitioning
- Authored 18 incremental data models with automated schema tests serving 4 operations teams

## Projects

### Technical Projects

#### Campus Transit Ingestion Pipeline — Personal Project | Python, PostgreSQL — Jan. 2025 – Apr. 2025
- Designed a streaming GTFS-RT ingestion pipeline in Python and PostgreSQL processing 250k bus positions/day
`;

type Call = "generate" | CritiqueCallKind;
function model(calls: Call[]): StudioProvider {
  const gen = scriptedProvider().provider;
  return {
    name: "codex", model: "gpt-6.2-sol",
    async generate<T>(req: GenerateRequest<T>): Promise<GenerateResult<T>> {
      if (req.schema === (freshResumeOutputSchema as unknown)) { calls.push("generate"); return gen.generate(req); }
      const crit = scriptedCritique();
      const r = await crit.provider.generate(req);
      calls.push(crit.calls[0]);
      return r;
    },
  };
}
const drain = async (calls: Call[]) => { while (await processNextStudioTask(db, "gate-test-worker", log, { pollCancelMs: 50, provider: () => model(calls), store: createLocalStore(storeDir) })) { /* drain */ } };

let saved: Record<string, string | undefined> = {};
const setEnv = (e: Record<string, string | undefined>) => { for (const [k, v] of Object.entries(e)) { if (!(k in saved)) saved[k] = process.env[k]; if (v === undefined) delete process.env[k]; else process.env[k] = v; } };
const BASE = { PROREZ_INTEL_GENERATOR: "direct-v2.1", PROREZ_INTEL_REVIEW_ENGINE: "v3", PROREZ_INTEL_CRITIQUE: "separate", PROREZ_RESUME_QUALITY_GATE: undefined };

async function seed() {
  const user = await db.appUser.create({ data: { authSubject: randomUUID(), role: "owner" } });
  await importMasterResume(db, user.id, parseMasterMarkdown(MD));
  const job = await db.jobPosting.create({ data: {
    id: `job-${randomUUID()}`, dedupeKey: `qg|${randomUUID()}`, company: "Rivian", title: "Data Engineering Intern", jobType: "internship", firstDiscoveredAt: new Date(),
    primarySourceId: "src-company-site", postingUrl: "https://jobs.example.com/qg", description: "Build scalable ETL pipelines.\nRequired:\n- Python and PostgreSQL\n- Kubernetes operations\nPreferred: React.",
  } });
  const started = await startWorkspace(db, user.id, job.id);
  if (!started.ok) throw new Error(started.message);
  return { user, job, applicationId: started.value.applicationId };
}
async function generate(userId: string, applicationId: string, jobId: string, calls: Call[]) {
  const fmt = defaultFormat("jakes");
  const ev = await loadEvidence(db, userId);
  const ctx = await loadJobContext(db, jobId);
  const t = await enqueueTask(db, userId, { applicationId, task: "tailor_resume", provider: "codex", payload: { operation: "fresh_generate", engine: "intel", mode: "professional", pageLimit: 1, format: fmt, formatKey: formatKey(fmt), expectedJobHash: ctx!.hash, expectedEvidenceHash: ev.hash }, dedupeKey: `intel_fresh:${applicationId}:${randomUUID()}` });
  if (!t.ok) throw new Error(t.message);
  await drain(calls);
  return db.workflowRun.findUniqueOrThrow({ where: { id: t.value.id } });
}
const reviews = (applicationId: string) => db.documentCheck.findMany({ where: { applicationId, kind: "alignment", provider: { startsWith: "intel:review:" } }, orderBy: { createdAt: "asc" } });

beforeEach(async () => { saved = {}; setEnv(BASE); await truncateAll(db); });
afterEach(() => { for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; } });
afterAll(async () => { await db.$disconnect(); rmSync(storeDir, { recursive: true, force: true }); });

describe("résumé quality gate wiring", () => {
  it("is off by default: the automatic review stores no gate report and makes no extra call", async () => {
    const { user, job, applicationId } = await seed();
    const calls: Call[] = [];
    expect((await generate(user.id, applicationId, job.id, calls)).status).toBe("succeeded");
    const rows = await reviews(applicationId);
    expect(rows).toHaveLength(1);
    expect((rows[0].result as { qualityGate?: unknown }).qualityGate).toBeUndefined();
    expect(calls.filter((c) => c === "hm")).toHaveLength(1);
  });

  it("report mode: the first automatic review stores the gate report, with no extra call and no new version", async () => {
    setEnv({ PROREZ_RESUME_QUALITY_GATE: "report" });
    const { user, job, applicationId } = await seed();
    const calls: Call[] = [];
    expect((await generate(user.id, applicationId, job.id, calls)).status).toBe("succeeded");
    const rows = await reviews(applicationId);
    expect(rows).toHaveLength(1);
    const gate = (rows[0].result as { qualityGate?: { mode: string; modelCalls: number; kept: string; final: { status: string } } }).qualityGate;
    expect(gate).toMatchObject({ mode: "report", modelCalls: 0, kept: "original" });
    expect(["target_achieved", "minimum_achieved", "improvement_required", "evidence_limited", "mandatory_unconfirmed", "mandatory_missing"]).toContain(gate!.final.status);
    expect(calls.filter((c) => c === "hm")).toHaveLength(1);
    expect(await db.resumeArtifact.count({ where: { applicationId } })).toBe(1);
  });

  it("optimize mode never fails the review, makes at most two extra calls, and a manual re-review never runs the gate", async () => {
    setEnv({ PROREZ_RESUME_QUALITY_GATE: "optimize" });
    const { user, job, applicationId } = await seed();
    const calls: Call[] = [];
    const run = await generate(user.id, applicationId, job.id, calls);
    expect(run.status).toBe("succeeded");
    const reviewRun = await db.workflowRun.findFirstOrThrow({ where: { applicationId, task: "alignment" }, orderBy: { createdAt: "asc" } });
    expect(reviewRun.status, reviewRun.errorMessage ?? "").toBe("succeeded");
    expect(calls.filter((c) => c === "hm").length).toBeLessThanOrEqual(3); // 1 review + at most 2 gate passes
    const first = (await reviews(applicationId))[0];
    const gate = (first.result as { qualityGate?: { mode: string; passes: unknown[] } }).qualityGate;
    expect(gate?.mode).toBe("optimize");
    expect(gate!.passes.length).toBeLessThanOrEqual(2);

    // A manual review of the newest version: no gate (only the first automatic review after generation is gated).
    const newest = await db.resumeArtifact.findFirstOrThrow({ where: { applicationId }, orderBy: { createdAt: "desc" } });
    const before = calls.length;
    const t = await enqueueTask(db, user.id, { applicationId, task: "alignment", provider: "codex", payload: { kind: "intel_review", artifactId: newest.id, mode: "professional" }, dedupeKey: `intel_review:${newest.id}:${randomUUID()}` });
    if (!t.ok) throw new Error(t.message);
    await drain(calls);
    expect(calls.length - before).toBeLessThanOrEqual(1);
    const versions = await db.resumeArtifact.count({ where: { applicationId } });
    expect(versions).toBeLessThanOrEqual(2); // original + at most one optimized draft, never a chain
  });
});
