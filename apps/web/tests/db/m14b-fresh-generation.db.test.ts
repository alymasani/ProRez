import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { createLocalStore } from "@/lib/documents/store";
import { ensureSkillCatalog } from "@/lib/skills/catalog";
import { saveUserSkill } from "@/lib/skills/service";
import { HIRING_CATEGORIES } from "@/lib/intelligence/config";
import { loadWorkspace } from "@/lib/studio/load";
import { defaultFormat, formatKey } from "@/lib/studio/format";
import { importMasterResume, loadEvidence, parseMasterMarkdown } from "@/lib/studio/master";
import type { GenerateRequest, GenerateResult, StudioProvider } from "@/lib/studio/providers";
import { createStarterDraft, enqueueTask, loadJobContext, startWorkspace } from "@/lib/studio/service";
import { processNextStudioTask } from "@/lib/studio/worker";
import { createTestPrisma, truncateAll } from "./helpers";

const db = createTestPrisma();
const log = () => undefined;
const storeDir = mkdtempSync(join(tmpdir(), "prorez-m14b-db-"));

const MULTI_DOMAIN_MD = `# Sam Rivera

+1 403 555 0100 | [sam@example.com](mailto:sam@example.com) | Calgary, AB

Generic master summary that must never be copied into independent generation.

## Education

### Example University — Calgary, AB
*BSc Software Engineering* | Sep. 2022 – May 2027
- Expected Graduation: May 2027
- GPA 3.92/4.00; coursework in Distributed Systems and Database Internals

## Experience

### Data & Software Intern — Northwind Energy
*Python, PostgreSQL, Apache Spark, dbt* | Calgary, AB | May 2025 – Aug. 2025
- Cut daily ETL pipeline runtime from 42 minutes to 4 minutes across 12M telemetry rows using Python and PostgreSQL partitioning
- Authored 18 incremental dbt models with automated schema tests serving 4 operations teams
- Built Apache Spark batch ingestion jobs processing 80 GB/day of smart-meter readings with zero missed SLAs

## Projects

### Technical Projects

#### Avionics Flight Computer Firmware — University Rocketry Team | C, C++, FreeRTOS, CAN Bus — Sep. 2024 – Present
- Engineered FreeRTOS telemetry firmware in C/C++ sampling IMU and barometric sensors at 1 kHz with 0.2 ms jitter
- Implemented CAN Bus packet framing and CRC validation across 4 avionics boards during static fire tests
- Reduced flash memory footprint by 28% through zero-allocation ring buffers and DMA transfers

#### Campus Transit Ingestion Pipeline — Personal Project | Python, PostgreSQL — Jan. 2025 – Apr. 2025
- Designed a streaming GTFS-RT ingestion pipeline in Python and PostgreSQL processing 250k bus positions/day with 99.8% uptime
`;

const aliasOf = (prompt: string, needle: string) => {
  const m = prompt.split("\n").find((l) => /\bA\d+\b/.test(l) && l.includes(needle))?.match(/\b(A\d+)\b/);
  if (!m) throw new Error(`Alias not found for "${needle}"`);
  return m[1];
};
const entryAlias = (prompt: string, needle: string) => {
  const m = prompt.split("\n").find((l) => /\bE\d+\b/.test(l) && l.includes(needle))?.match(/\b(E\d+)\b/);
  if (!m) throw new Error(`Entry alias not found for "${needle}"`);
  return m[1];
};
const hasLine = (prompt: string, needle: string) => prompt.split("\n").some((l) => l.includes(needle));

function fakeIntelModel(state: { calls: string[]; prompts: string[]; stages?: (string | undefined)[]; failFresh?: boolean }): StudioProvider {
  return {
    name: "codex",
    model: "gpt-6.2-sol",
    async generate<T>(req: GenerateRequest<T>): Promise<GenerateResult<T>> {
      state.prompts.push(req.prompt);
      if (state.stages) {
        // The write is not awaited by the task; give it a moment to land.
        const stage = async () => ((await db.workflowRun.findFirst({ where: { status: "running" } }))?.result as { progress?: { stage?: string } } | null)?.progress?.stage;
        for (let i = 0; i < 40 && (await stage()) !== "writing"; i++) await new Promise((ok) => setTimeout(ok, 25));
        state.stages.push(await stage());
      }
      const isFresh =
        req.system.includes("construct ONE complete, job-specific résumé from scratch") ||
        (req.prompt.includes('"sectionOrder"') && (req.system.includes("You are a technical résumé editor") || req.prompt.includes("Return the complete updated résumé")));
      const isRefine =
        req.system.includes("You build one tailored résumé for one job") ||
        (!isFresh && (req.system.includes("You are a technical résumé editor") || req.prompt.includes("<current_resume>") || req.prompt.includes("<tailored_draft>")));
      const isReview = req.system.includes("You are reviewing a résumé");
      const isAts = req.system.includes("You interpret a job posting for applicant-tracking");

      let raw: unknown;
      if (isFresh) {
        state.calls.push("fresh_generate");
        if (state.failFresh) {
          raw = {
            strategy: { roleFocus: "Invalid test output", lead: ["A999"], excluded: [], spacePlan: "Invalid", risks: [] },
            summary: { include: false, text: null, sources: [], reason: "Omitted" },
            sectionOrder: ["education", "experience", "skills"],
            entries: [{ entry: "E999", reason: "Invalid alias", technologies: [], bullets: [{ text: "Invented invalid bullet text here", sources: ["A999"] }] }],
            skills: [],
            awards: [],
            gaps: [],
          };
        } else if (req.prompt.includes("Embedded Firmware") || req.prompt.includes("Embedded RTOS")) {
          const eEmb = entryAlias(req.prompt, "Avionics Flight Computer Firmware");
          const a1 = aliasOf(req.prompt, "FreeRTOS telemetry firmware");
          const a2 = aliasOf(req.prompt, "CAN Bus packet framing");
          const a3 = aliasOf(req.prompt, "Reduced flash memory footprint");
          raw = {
            strategy: { roleFocus: "Embedded RTOS & Avionics Firmware", lead: [a1, a2], excluded: [], spacePlan: "Lead with C/C++ FreeRTOS firmware project.", risks: [] },
            summary: { include: false, text: null, sources: [], reason: "Omitted to maximize engineering proof." },
            sectionOrder: ["education", "projects", "skills"],
            entries: [{
              entry: eEmb,
              reason: "Direct FreeRTOS and CAN Bus firmware ownership.",
              technologies: ["C", "C++", "FreeRTOS", "CAN Bus"],
              bullets: [
                { text: "Engineered FreeRTOS telemetry firmware in C/C++ sampling IMU and barometric sensors at 1 kHz with 0.2 ms jitter.", sources: [a1] },
                { text: "Implemented CAN Bus packet framing and CRC validation across 4 avionics boards during static fire tests.", sources: [a2] },
                { text: "Reduced flash memory footprint by 28% through zero-allocation ring buffers and DMA transfers.", sources: [a3] },
              ],
            }],
            skills: [{ group: "Embedded", items: ["C", "C++", "FreeRTOS", "CAN Bus"] }],
            awards: [],
            gaps: [],
          };
        } else {
          const eData = entryAlias(req.prompt, "Northwind Energy");
          const a1 = aliasOf(req.prompt, "Cut daily ETL pipeline runtime");
          const a2 = aliasOf(req.prompt, "Authored 18 incremental dbt models");
          const a3 = aliasOf(req.prompt, "Built Apache Spark batch ingestion");
          const entries = [{
            entry: eData,
            reason: "Direct production Python/PostgreSQL/Spark/dbt ETL experience.",
            technologies: ["Python", "PostgreSQL", "Apache Spark", "dbt"],
            bullets: [
              { text: "Cut daily ETL pipeline runtime from 42 minutes to 4 minutes across 12M telemetry rows using Python and PostgreSQL partitioning.", sources: [a1] },
              { text: "Authored 18 incremental dbt models with automated schema tests serving 4 operations teams.", sources: [a2] },
              { text: "Built Apache Spark batch ingestion jobs processing 80 GB/day of smart-meter readings with zero missed SLAs.", sources: [a3] },
            ],
          }];
          if (hasLine(req.prompt, "Campus Transit Ingestion Pipeline")) {
            const eProj = entryAlias(req.prompt, "Campus Transit Ingestion Pipeline");
            const ap = aliasOf(req.prompt, "GTFS-RT ingestion pipeline");
            entries.push({
              entry: eProj,
              reason: "Directly reinforces Python + PostgreSQL ingestion.",
              technologies: ["Python", "PostgreSQL"],
              bullets: [
                { text: "Designed a streaming GTFS-RT ingestion pipeline in Python and PostgreSQL processing 250k bus positions/day with 99.8% uptime.", sources: [ap] },
              ],
            });
          }
          raw = {
            strategy: { roleFocus: "Data Engineering & ETL Pipelines", lead: [a1, a2, a3], excluded: [], spacePlan: "Lead with Northwind Energy ETL work and GTFS-RT ingestion.", risks: [] },
            summary: { include: false, text: null, sources: [], reason: "Omitted so verified data engineering bullets lead." },
            sectionOrder: ["education", "experience", "projects", "skills"],
            entries,
            skills: [{ group: "Data Engineering", items: ["Python", "PostgreSQL", "Apache Spark", "dbt"] }],
            awards: [],
            gaps: [{ requirement: "Airflow", importance: "preferred", note: "No verified orchestration experience in master record." }],
          };
        }
      } else if (isReview) {
        state.calls.push("review");
        raw = {
          assessment: "Strong job-specific résumé aligned with core technical requirements.",
          categories: Object.fromEntries(HIRING_CATEGORIES.map((k) => [k, { level: 4, rationale: "Strong verified technical evidence.", locators: [] }])),
          strengths: [],
          weaknesses: [],
          underrepresented: [],
          recommendations: [],
          uncertainty: "Standard automated hiring-manager evaluation.",
        };
      } else if (isAts) {
        state.calls.push("ats_context");
        raw = { role: "Engineering Intern", requirements: [], unknownTechnologies: [] };
      } else if (isRefine) {
        state.calls.push("refine");
        const eData = entryAlias(req.prompt, "Northwind Energy");
        const a1 = aliasOf(req.prompt, "Cut daily ETL pipeline runtime");
        raw = {
          strategy: { roleFocus: "Refine data bullets", lead: [a1], excluded: [], spacePlan: "Tighten top bullet", risks: [] },
          summary: null,
          order: [],
          entries: [{
            entry: eData,
            reason: "Tighten lead bullet wording.",
            bullets: [{ text: "Cut daily Python/PostgreSQL ETL runtime from 42 minutes to 4 minutes across 12M telemetry rows via table partitioning.", sources: [a1] }],
          }],
          skills: null,
          gaps: [],
        };
      } else {
        throw new Error(`Unexpected prompt in test mock: ${req.system.slice(0, 120)}`);
      }
      const usage = {
        provider: "codex",
        model: "gpt-6.2-sol",
        requestedModel: "gpt-6.2-sol",
        modelVerified: false,
        effort: "medium",
        inputTokens: 500,
        outputTokens: 300,
        costUsd: 0,
        costNote: "test",
      };
      const parsed = req.schema.safeParse(raw);
      if (!parsed.success) return { ok: false, error: `Schema error: ${parsed.error.message}`, usage };
      return { ok: true, value: parsed.data, usage };
    },
  };
}

async function seed() {
  await ensureSkillCatalog(db);
  const user = await db.appUser.create({ data: { authSubject: randomUUID(), role: "owner" } });
  for (const name of ["Python", "PostgreSQL", "Apache Spark", "dbt", "C", "C++", "FreeRTOS", "CAN Bus"]) {
    const id = `sk-${name.toLowerCase().replace(/[^a-z0-9]+/g, "-")}-${randomUUID().slice(0, 6)}`;
    const sk = await db.skill.findFirst({ where: { name } }) ?? await db.skill.create({ data: { id, name, category: "language" } });
    const r = await saveUserSkill(db, user.id, { skillId: sk.id, selfProficiency: "4", evidenceProficiency: "", years: "", firstUsed: "", lastUsed: "", verification: "user_confirmed", interest: 2, learningGoal: false, notes: "", version: 0 });
    if (!r.ok) throw new Error(r.message);
  }
  await importMasterResume(db, user.id, parseMasterMarkdown(MULTI_DOMAIN_MD));
  // Populate structured start/end dates on the imported education record so formatDates() emits "Sep. 2022 – May 2027 (expected)".
  await db.experience.updateMany({
    where: { userId: user.id, kind: "education" },
    data: { startDate: new Date("2022-09-01T00:00:00Z"), endDate: new Date("2027-05-31T00:00:00Z") },
  });
  const dataJob = await db.jobPosting.create({
    data: {
      id: `job-data-${randomUUID()}`, dedupeKey: `data|${randomUUID()}`, company: "Rivian", title: "Data Engineering Intern", jobType: "internship",
      firstDiscoveredAt: new Date(), primarySourceId: "src-company-site", postingUrl: "https://jobs.example.com/rivian/data",
      description: "Build scalable ETL pipelines.\nRequired:\n- Python and PostgreSQL\n- Apache Spark and dbt\nPreferred: Airflow.",
    },
  });
  const embJob = await db.jobPosting.create({
    data: {
      id: `job-emb-${randomUUID()}`, dedupeKey: `emb|${randomUUID()}`, company: "AeroDynamics", title: "Embedded Firmware Intern", jobType: "internship",
      firstDiscoveredAt: new Date(), primarySourceId: "src-company-site", postingUrl: "https://jobs.example.com/aero/emb",
      description: "Develop real-time flight firmware.\nRequired:\n- C and C++\n- FreeRTOS and CAN Bus telemetry.",
    },
  });
  return { user, dataJob, embJob };
}

async function drain(state: { calls: string[]; prompts: string[]; failFresh?: boolean }) {
  const prev = process.env.PROREZ_INTEL_CONTEXTUAL_ATS;
  process.env.PROREZ_INTEL_CONTEXTUAL_ATS = "0";
  try {
    while (await processNextStudioTask(db, "m14b-test-worker", log, {
      pollCancelMs: 50,
      provider: () => fakeIntelModel(state),
      store: createLocalStore(storeDir),
    })) { /* drain */ }
  } finally {
    if (prev === undefined) delete process.env.PROREZ_INTEL_CONTEXTUAL_ATS;
    else process.env.PROREZ_INTEL_CONTEXTUAL_ATS = prev;
  }
}

beforeEach(() => truncateAll(db));
afterAll(async () => {
  await db.$disconnect();
  rmSync(storeDir, { recursive: true, force: true });
});

describe("M14B independent job-specific resume generation (PostgreSQL)", () => {
  it("B1/B2/B3/B10: startWorkspace creates an ungenerated workspace (0 resumes); fresh_generate creates V1 directly from master evidence with provenance and auto-review", async () => {
    const { user, dataJob } = await seed();
    const started = await startWorkspace(db, user.id, dataJob.id);
    expect(started.ok).toBe(true);
    if (!started.ok) return;

    // Workspace starts cleanly with 0 resumes!
    expect(await db.resumeArtifact.count({ where: { applicationId: started.value.applicationId } })).toBe(0);
    const wsBefore = await loadWorkspace(db, user.id, dataJob.id);
    expect(wsBefore && wsBefore.app && wsBefore.resume).toBeNull();
    expect(wsBefore && wsBefore.app && wsBefore.resumes).toHaveLength(0);

    const fmt = defaultFormat("jakes");
    const ev = await loadEvidence(db, user.id);
    const jobCtx = await loadJobContext(db, dataJob.id);
    const enq = await enqueueTask(db, user.id, {
      applicationId: started.value.applicationId,
      task: "tailor_resume",
      provider: "codex",
      payload: {
        operation: "fresh_generate",
        engine: "intel",
        mode: "professional",
        pageLimit: 1,
        format: fmt,
        formatKey: formatKey(fmt),
        expectedJobHash: jobCtx!.hash,
        expectedEvidenceHash: ev.hash,
      },
      dedupeKey: `intel_fresh:${started.value.applicationId}:professional`,
    });
    expect(enq.ok).toBe(true);

    const state = { calls: [] as string[], prompts: [] as string[], stages: [] as (string | undefined)[] };
    await drain(state);

    // Worker ran fresh_generate AND the automatically scheduled follow-up review!
    expect(state.calls).toContain("fresh_generate");
    expect(state.calls).toContain("review");
    // The worker records its step while it runs, and the finished run holds only its result.
    expect(new Set(state.stages)).toEqual(new Set(["writing"]));
    const finished = await db.workflowRun.findMany({ where: { applicationId: started.value.applicationId } });
    expect(finished.every((x) => x.status === "succeeded" && !(x.result as { progress?: unknown }).progress)).toBe(true);
    expect(state.prompts[0]).not.toContain("in current résumé");
    expect(state.prompts[0]).not.toContain("Generic master summary");

    const wsAfter = await loadWorkspace(db, user.id, dataJob.id);
    expect(wsAfter && wsAfter.app && wsAfter.resume).toBeTruthy();
    if (!wsAfter || !wsAfter.app || !wsAfter.resume) return;

    // V1 persisted directly as an independent generation (NOT a proposal waiting to be applied!)
    expect(wsAfter.resumes).toHaveLength(1);
    expect(wsAfter.resume.row.version).toBe("1");
    expect(wsAfter.resume.row.baseTemplate).toBe("intel-fresh-v1");
    expect(wsAfter.resume.row.parentId).toBeNull();
    expect(wsAfter.proposal).toBeNull();
    // Explicit summary omission respected & redundant graduation bullet removed
    expect(wsAfter.resume.content.summary.text).toBe("");
    const eduEntry = wsAfter.resume.content.entries.find((e) => e.section === "education")!;
    expect(eduEntry.bullets.some((b) => /Expected Graduation/i.test(b.text))).toBe(false);
    // Provenance metadata attached and automatic review is current
    expect(wsAfter.resume.generationMeta?.operation).toBe("fresh_generate");
    expect(wsAfter.resume.generationMeta?.inputs?.jobHash).toBe(jobCtx!.hash);
    expect(wsAfter.resume.intel.state).toBe("current");
    expect(wsAfter.resume.intel.overall.score).not.toBeNull();
  }, 60_000);

  it("B1/B11: fresh_generate on an existing workspace creates an independent V2 without inheriting V1, while Operation 2 refinement remains separate", async () => {
    const { user, dataJob } = await seed();
    const started = await startWorkspace(db, user.id, dataJob.id);
    if (!started.ok) throw new Error(started.message);

    // Explicitly create a manual starter draft V1
    const manual = await createStarterDraft(db, user.id, started.value.applicationId, 1);
    expect(manual.ok).toBe(true);
    if (!manual.ok) return;

    const fmt = defaultFormat("jakes");
    const ev = await loadEvidence(db, user.id);
    const jobCtx = await loadJobContext(db, dataJob.id);

    // Operation 1: Generate fresh résumé independently -> V2 (parentId null, does NOT inherit V1's master summary!)
    await enqueueTask(db, user.id, {
      applicationId: started.value.applicationId,
      task: "tailor_resume",
      provider: "codex",
      payload: {
        operation: "fresh_generate",
        engine: "intel",
        mode: "professional",
        pageLimit: 1,
        format: fmt,
        formatKey: formatKey(fmt),
        expectedJobHash: jobCtx!.hash,
        expectedEvidenceHash: ev.hash,
      },
      dedupeKey: `intel_fresh:${started.value.applicationId}:v2`,
    });
    const state = { calls: [] as string[], prompts: [] as string[] };
    await drain(state);

    const wsV2 = await loadWorkspace(db, user.id, dataJob.id);
    if (!wsV2 || !wsV2.app || !wsV2.resume) throw new Error("expected V2");
    expect(wsV2.resumes).toHaveLength(2);
    expect(wsV2.resume.row.version).toBe("2");
    expect(wsV2.resume.row.parentId).toBeNull();
    expect(wsV2.resume.content.summary.text).toBe(""); // did NOT inherit V1's master summary!

    // Operation 2: Refine current V2 -> produces reviewable proposal without creating V3 yet
    await enqueueTask(db, user.id, {
      applicationId: started.value.applicationId,
      task: "tailor_resume",
      provider: "codex",
      payload: { engine: "intel", mode: "professional", baseVersionId: wsV2.resume.row.id },
      dedupeKey: `intel_refine:${wsV2.resume.row.id}`,
    });
    await drain(state);
    const wsProposed = await loadWorkspace(db, user.id, dataJob.id);
    expect(wsProposed && wsProposed.app && wsProposed.proposal).toBeTruthy();
    expect(wsProposed && wsProposed.app && wsProposed.resumes).toHaveLength(2);
  }, 60_000);

  it("B9/B10: rejects input drift while queued and fails cleanly on invalid AI output without ever falling back to baseResume", async () => {
    const { user, dataJob } = await seed();
    const started = await startWorkspace(db, user.id, dataJob.id);
    if (!started.ok) throw new Error(started.message);
    const fmt = defaultFormat("jakes");
    const ev = await loadEvidence(db, user.id);

    // 1. Input drift check: job description changes before worker runs
    const driftTask = await enqueueTask(db, user.id, {
      applicationId: started.value.applicationId,
      task: "tailor_resume",
      provider: "codex",
      payload: {
        operation: "fresh_generate",
        engine: "intel",
        mode: "professional",
        pageLimit: 1,
        format: fmt,
        formatKey: formatKey(fmt),
        expectedJobHash: "stale-hash-before-edit",
        expectedEvidenceHash: ev.hash,
      },
      dedupeKey: `drift:${started.value.applicationId}`,
    });
    expect(driftTask.ok).toBe(true);
    const state = { calls: [] as string[], prompts: [] as string[] };
    await drain(state);
    const driftRun = await db.workflowRun.findUniqueOrThrow({ where: { id: driftTask.ok ? driftTask.value.id : "" } });
    expect(driftRun.status).toBe("failed");
    expect(driftRun.errorMessage).toMatch(/job description changed/i);
    expect(state.calls).toHaveLength(0); // didn't even waste a model call!
    expect(await db.resumeArtifact.count({ where: { applicationId: started.value.applicationId } })).toBe(0);

    // 2. Invalid model output fails cleanly with 0 versions created (NEVER falls back to baseResume!)
    const jobCtx = await loadJobContext(db, dataJob.id);
    const badTask = await enqueueTask(db, user.id, {
      applicationId: started.value.applicationId,
      task: "tailor_resume",
      provider: "codex",
      payload: {
        operation: "fresh_generate",
        engine: "intel",
        mode: "professional",
        pageLimit: 1,
        format: fmt,
        formatKey: formatKey(fmt),
        expectedJobHash: jobCtx!.hash,
        expectedEvidenceHash: ev.hash,
      },
      dedupeKey: `invalid:${started.value.applicationId}`,
    });
    expect(badTask.ok).toBe(true);
    await drain({ calls: [], prompts: [], failFresh: true });
    const badRun = await db.workflowRun.findUniqueOrThrow({ where: { id: badTask.ok ? badTask.value.id : "" } });
    expect(badRun.status).toBe("failed");
    expect(await db.resumeArtifact.count({ where: { applicationId: started.value.applicationId } })).toBe(0);
  }, 60_000);

  it("B5/B7: generates meaningfully distinct V1 résumés for Data Engineering vs Embedded Firmware jobs from identical master evidence", async () => {
    const { user, dataJob, embJob } = await seed();
    const fmt = defaultFormat("jakes");
    const ev = await loadEvidence(db, user.id);

    for (const job of [dataJob, embJob]) {
      const ws = await startWorkspace(db, user.id, job.id);
      if (!ws.ok) throw new Error(ws.message);
      const ctx = await loadJobContext(db, job.id);
      await enqueueTask(db, user.id, {
        applicationId: ws.value.applicationId,
        task: "tailor_resume",
        provider: "codex",
        payload: {
          operation: "fresh_generate",
          engine: "intel",
          mode: "professional",
          pageLimit: 1,
          format: fmt,
          formatKey: formatKey(fmt),
          expectedJobHash: ctx!.hash,
          expectedEvidenceHash: ev.hash,
        },
        dedupeKey: `fresh:${job.id}`,
      });
    }
    await drain({ calls: [], prompts: [] });
    const runs = await db.workflowRun.findMany({ where: { userId: user.id, task: "tailor_resume" } });
    for (const r of runs) expect(r.status, r.errorMessage ?? r.summary).toBe("succeeded");

    const wsData = await loadWorkspace(db, user.id, dataJob.id);
    const wsEmb = await loadWorkspace(db, user.id, embJob.id);
    if (!wsData || !wsData.app || !wsData.resume || !wsEmb || !wsEmb.app || !wsEmb.resume) throw new Error("expected both V1s");

    const dataNonEdu = wsData.resume.content.entries.filter((e) => e.section !== "education").map((e) => e.title);
    const embNonEdu = wsEmb.resume.content.entries.filter((e) => e.section !== "education").map((e) => e.title);
    expect(dataNonEdu).toContain("Data & Software Intern");
    expect(dataNonEdu).not.toContain("Avionics Flight Computer Firmware");
    expect(embNonEdu).toContain("Avionics Flight Computer Firmware");
    expect(embNonEdu).not.toContain("Data & Software Intern");
    expect(wsData.resume.content.sectionOrder).not.toEqual(wsEmb.resume.content.sectionOrder);
  }, 60_000);
});

describe("M15G composed fresh generation behind PROREZ_INTEL_COMPOSER (PostgreSQL)", () => {
  async function enqueueFresh(userId: string, applicationId: string, jobId: string, instruction?: string) {
    const fmt = defaultFormat("jakes");
    const ev = await loadEvidence(db, userId);
    const jobCtx = await loadJobContext(db, jobId);
    return enqueueTask(db, userId, {
      applicationId, task: "tailor_resume", provider: "codex",
      payload: { operation: "fresh_generate", engine: "intel", mode: "professional", pageLimit: 1, format: fmt, formatKey: formatKey(fmt), expectedJobHash: jobCtx!.hash, expectedEvidenceHash: ev.hash, ...(instruction ? { instruction } : {}) },
      dedupeKey: `intel_fresh:${applicationId}:professional:${instruction ?? ""}:${randomUUID()}`,
    });
  }
  async function withComposer<T>(mode: string, f: () => Promise<T>) {
    const prev = process.env.PROREZ_INTEL_COMPOSER;
    process.env.PROREZ_INTEL_COMPOSER = mode;
    try { return await f(); } finally { if (prev === undefined) delete process.env.PROREZ_INTEL_COMPOSER; else process.env.PROREZ_INTEL_COMPOSER = prev; }
  }

  it("m15-master composes V1 with no writer call, persists composer + diagnostics, and keeps the fact guard clean", async () => {
    const { user, dataJob } = await seed();
    const started = await startWorkspace(db, user.id, dataJob.id);
    if (!started.ok) throw new Error("start failed");
    expect((await enqueueFresh(user.id, started.value.applicationId, dataJob.id)).ok).toBe(true);
    const state = { calls: [] as string[], prompts: [] as string[] };
    await withComposer("m15-master", () => drain(state));
    expect(state.calls).not.toContain("fresh_generate");
    const ws = await loadWorkspace(db, user.id, dataJob.id);
    if (!ws || !ws.app || !ws.resume) throw new Error("no resume");
    expect(ws.resume.row.baseTemplate).toBe("intel-compose-m15");
    expect(ws.resume.row.parentId).toBeNull();
    expect(ws.resume.generationMeta?.composer).toBe("m15-master");
    expect(ws.resume.generationMeta?.composition?.status.primary).toBeTruthy();
    const text = ws.resume.content.entries.flatMap((e) => e.bullets.map((b) => b.text)).join("\n");
    expect(text).toContain("dbt");
    expect(text).not.toContain("Generic master summary");
    expect(ws.resume.content.entries.some((e) => e.section !== "education" && e.bullets.length > 0)).toBe(true);
  }, 120_000);

  it("an owner instruction keeps the M14B writer path even when the composer flag is on", async () => {
    const { user, dataJob } = await seed();
    const started = await startWorkspace(db, user.id, dataJob.id);
    if (!started.ok) throw new Error("start failed");
    expect((await enqueueFresh(user.id, started.value.applicationId, dataJob.id, "Emphasize Spark")).ok).toBe(true);
    const state = { calls: [] as string[], prompts: [] as string[] };
    await withComposer("m15-master", () => drain(state));
    expect(state.calls).toContain("fresh_generate");
    const ws = await loadWorkspace(db, user.id, dataJob.id);
    if (!ws || !ws.app || !ws.resume) throw new Error("no resume");
    expect(ws.resume.row.baseTemplate).toBe("intel-fresh-v1");
  }, 120_000);
});
