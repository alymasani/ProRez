/**
 * ProRez — Astra vs Sol Model Benchmark & Usage Telemetry Harness
 *
 * Controlled 3 × 3 comparison through ProRez's active production résumé generation pipeline
 * (`direct-v2.1`, `resume-fresh-v2.1`, `structured` evidence, `expanded` eligibility,
 * `PROREZ_INTEL_CORRECTIVE_PASSES=0`, Chromium PDF renderer, `v3` blind evaluation):
 *   - gpt-6.2-sol (medium)
 *   - gpt-6.3-astra (low)
 *   - gpt-6.3-astra (medium)
 *
 * Subcommands:
 *   freeze    Read-only DB load of owner evidence + 3 real postings → benchmarks/astra-vs-sol/inputs/
 *   generate  Execute the 9 counterbalanced sequential résumé generations + PDF export
 *   evaluate  Anonymized blind evaluation (ATS v1/v3, HM v3.1, fact guard, PDF checks, within-job rank)
 *   report    Generate telemetry/runs.csv, telemetry/summary.csv, and BENCHMARK_REPORT.md
 *   all       Run freeze → generate → evaluate → report
 *
 * Isolation:
 *   - Strictly read-only on production DB during `freeze` only; disconnects immediately.
 *   - Never writes to production tables, never submits applications, never sends emails/Telegram.
 *   - Never alters global production model defaults.
 */
import { createHash } from "node:crypto";
import { execSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { PrismaPg } from "@prisma/adapter-pg";
import { z } from "zod";
import { PrismaClient } from "../lib/generated/prisma/client";
import { runAtsContext, ATS_CONTEXT_SYSTEM_V2, type AtsContext } from "../lib/intelligence/ats-context";
import { atsCompatibility } from "../lib/intelligence/ats-engine";
import {
  intelConfigFromEnv,
  modelFor,
  pageFillFromEnv,
  PROMPT_VERSIONS_V3,
  QUALIFICATION_RUBRIC,
  type ModelChoice,
  type ReasoningEffort,
} from "../lib/intelligence/config";
import { applyEligibility, type EligibilityInventory } from "../lib/intelligence/eligibility";
import { directSwitches, FRESH_GENERATE_SYSTEM_V2, FRESH_PROMPT_VERSION_V2, runFreshGeneration } from "../lib/intelligence/fresh-generation";
import { measurePages, runResumeReviewV3, type ResumeIntelResultV3 } from "../lib/intelligence/pipeline";
import { atsReportV3 } from "../lib/intelligence/ats-context";
import { bulletValue, COMPOSITION_V2_VERSION, redundant, valueContext, type CompositionV2Report } from "../lib/intelligence/composition-v2";
import { STRUCTURE_PROMPT_VERSION } from "../lib/intelligence/config";
import { interpretJob } from "../lib/intelligence/job";
import { layoutMetrics } from "../lib/intelligence/review";
import { REVIEW_SYSTEM_V3 } from "../lib/intelligence/prompts";
import { contentHash, resumeText, SECTION_TITLES, type ResumeContent } from "../lib/studio/content";
import { blocking, guardResume, type GuardIssue } from "../lib/studio/facts";
import { defaultFormat, toFormat, type FormatSettings } from "../lib/studio/format";
import { loadEvidence, type Evidence } from "../lib/studio/master";
import { createChromiumRenderer, crossValidatePdf, extractPdf, inlineFonts, type PdfRenderer } from "../lib/studio/pdf";
import { measurePdfLayout } from "../lib/studio/pdf-layout";
import type { JobContext } from "../lib/studio/proposals";
import {
  codexProvider,
  parseCodexRolloutTelemetry,
  studioAiConfigFromEnv,
  type CodexRateLimitsSnapshot,
  type StudioProvider,
} from "../lib/studio/providers";
import { blocksText, blocksToHtml, documentTitle, resumeBlocks } from "../lib/studio/render";
import { loadJobContext } from "../lib/studio/service";
import { loadSkill } from "../lib/studio/writing-skills";
import { jsonlUsageSink, withUsageTelemetry, type AiUsageEvent } from "../lib/telemetry/ai-usage";

const BENCHMARK_ID = "astra-vs-sol-2026-12-12";
const OWNER_ID = "00000000-0000-0000-0000-000000000001";
const REPO_ROOT = path.resolve(process.cwd(), "../..");
// PROREZ_BENCH_DIR: the folder holding the private frozen inputs (e.g. the ProRez-astra-bench worktree's copy).
const OUT_ROOT = process.env.PROREZ_BENCH_DIR ? path.resolve(process.env.PROREZ_BENCH_DIR) : path.join(REPO_ROOT, "benchmarks", "astra-vs-sol");

const SELECTED_JOBS = [
  {
    slug: "backend" as const,
    label: "Backend / Software Engineering",
    id: "job-cdcfa74f-684f-43d3-8fdb-2609d8c5f1c9",
    rationale: "Exact Affirm Software Engineer I, Backend posting previously used for ProRez résumé evaluation.",
  },
  {
    slug: "ml-data" as const,
    label: "ML / Data Engineering",
    id: "job-7b749c76-f04a-4e0b-bd01-5cc01568e5b1",
    rationale: "Real Rivian–VW Data Engineering Intern (AI & Analytics) posting requiring Python, SQL, data pipelines, and ML/analytics skills aligned with the owner's record.",
  },
  {
    slug: "embedded" as const,
    label: "Embedded Systems / Firmware",
    id: "job-29c9d070-90d4-482b-8c43-f7fa0f4f4c18",
    rationale: "Real GDMSI Junior–Intermediate Embedded Software Developer posting emphasizing C/C++, embedded firmware, RTOS/telemetry, and hardware-near systems aligned with the owner's avionics/embedded record.",
  },
] as const;

type JobSlug = (typeof SELECTED_JOBS)[number]["slug"];

interface ModelConfigSpec {
  key: "sol-medium" | "astra-low" | "astra-medium";
  label: string;
  model: string;
  effort: ReasoningEffort;
  fileStem: string;
}

const MODELS: Record<ModelConfigSpec["key"], ModelConfigSpec> = {
  "sol-medium": { key: "sol-medium", label: "GPT-6.2 Sol (medium)", model: "gpt-6.2-sol", effort: "medium", fileStem: "gpt-6.2-sol-medium" },
  "astra-low": { key: "astra-low", label: "GPT-6.3 Astra (low)", model: "gpt-6.3-astra", effort: "low", fileStem: "gpt-6.3-astra-low" },
  "astra-medium": { key: "astra-medium", label: "GPT-6.3 Astra (medium)", model: "gpt-6.3-astra", effort: "medium", fileStem: "gpt-6.3-astra-medium" },
};

/** Exact counterbalanced 3 × 3 execution order specified in Phase 5. */
const EXECUTION_ORDER: readonly { seq: number; job: JobSlug; modelKey: ModelConfigSpec["key"] }[] = [
  { seq: 1, job: "backend", modelKey: "sol-medium" },
  { seq: 2, job: "backend", modelKey: "astra-low" },
  { seq: 3, job: "backend", modelKey: "astra-medium" },
  { seq: 4, job: "ml-data", modelKey: "astra-low" },
  { seq: 5, job: "ml-data", modelKey: "astra-medium" },
  { seq: 6, job: "ml-data", modelKey: "sol-medium" },
  { seq: 7, job: "embedded", modelKey: "astra-medium" },
  { seq: 8, job: "embedded", modelKey: "sol-medium" },
  { seq: 9, job: "embedded", modelKey: "astra-low" },
];

/** Deterministic blinded IDs per job (model-order shuffled per job so evaluator cannot infer order). */
const ANON_MAPPING: Record<JobSlug, Record<ModelConfigSpec["key"], string>> = {
  backend: { "astra-medium": "DOC-B1", "sol-medium": "DOC-B2", "astra-low": "DOC-B3" },
  "ml-data": { "sol-medium": "DOC-M1", "astra-low": "DOC-M2", "astra-medium": "DOC-M3" },
  embedded: { "astra-low": "DOC-E1", "astra-medium": "DOC-E2", "sol-medium": "DOC-E3" },
};

const EVALUATOR_SPEC = { model: "gpt-6.2-sol", effort: "medium" as ReasoningEffort };

const sha256 = (s: string | Uint8Array) => createHash("sha256").update(s).digest("hex");
const writeJson = (p: string, v: unknown) => { mkdirSync(path.dirname(p), { recursive: true }); writeFileSync(p, JSON.stringify(v, null, 2), "utf8"); };
const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/;
const readJson = <T>(p: string): T => JSON.parse(readFileSync(p, "utf8")) as T;
const readSnapshot = (p: string): FrozenSnapshot =>
  JSON.parse(readFileSync(p, "utf8"), (k, v) =>
    typeof v === "string" && (k === "startDate" || k === "endDate" || k === "createdAt" || k === "updatedAt") && ISO_DATE_RE.test(v)
      ? new Date(v)
      : v,
  ) as FrozenSnapshot;

interface FrozenSnapshot {
  benchmarkId: string;
  frozenAt: string;
  gitCommit: string;
  gitBranch: string;
  codexCliVersion: string;
  ownerId: string;
  productionFlags: Record<string, string | undefined>;
  pipelineVersion: string;
  promptVersions: {
    writer: string;
    atsContext: string;
    hiringReview: string;
    qualificationRubric: string;
  };
  format: FormatSettings;
  pageTarget: 1;
  fillConfig: ReturnType<typeof pageFillFromEnv>;
  eligibilityPolicy: "expanded";
  eligibilityInventory: EligibilityInventory;
  rawEvidenceHash: string;
  eligibleEvidenceHash: string;
  promptHashes: {
    writerSystem: string;
    writerSkill: string;
    atsContextSystem: string;
    hiringReviewSystem: string;
  };
  jobs: Record<JobSlug, { slug: JobSlug; label: string; id: string; company: string; title: string; hash: string; rationale: string }>;
  eligibleEvidence: Evidence;
}

interface GenerationRecord {
  seq: number;
  runId: string;
  jobSlug: JobSlug;
  jobId: string;
  company: string;
  title: string;
  modelKey: ModelConfigSpec["key"];
  requestedModel: string;
  reportedModel: string | null;
  modelVerified: boolean;
  reasoningEffort: ReasoningEffort;
  ok: boolean;
  error: string | null;
  errorCategory: string | null;
  startedAt: string;
  completedAt: string;
  wallClockMs: number;
  providerDurationMs: number | null;
  inputTokens: number | null;
  cachedInputTokens: number | null;
  uncachedInputTokens: number | null;
  cacheWriteInputTokens: number | null;
  outputTokens: number | null;
  reasoningOutputTokens: number | null;
  totalReportedTokens: number | null;
  usageSource: string;
  sessionId: string | null;
  calls: number;
  retries: number;
  rateLimitsBefore: CodexRateLimitsSnapshot | null;
  rateLimitsAfter: CodexRateLimitsSnapshot | null;
  pages: number | null;
  fill: number | null;
  fillStatus: string | null;
  blockingGuardCount: number;
  warningGuardCount: number;
  blockingGuardMessages: string[];
  pdfPath: string | null;
  pdfValid: boolean;
  pdfPageCount: number | null;
  pdfCrossValidationIssues: string[];
  contentHash: string | null;
  promptVersion: string;
}

interface EvaluationRecord {
  anonId: string;
  jobSlug: JobSlug;
  modelKey: ModelConfigSpec["key"];
  deterministicAtsScore: number;
  qualificationMatchScore: number | null;
  qualificationStatus: string;
  fileCompatibilityScore: number | null;
  hiringManagerScore: number | null;
  hiringManagerVerdict: string | null;
  overallV2Score: number | null;
  categoryScores: Record<string, { level: number; score: number; note: string }>;
  factGuardBlocking: number;
  factGuardWarnings: number;
  factGuardIssues: { severity: string; kind: string; message: string }[];
  pdfPages: number;
  pdfFill: number | null;
  pdfValid: boolean;
  formattingIssues: string[];
  evalDurationMs: number;
  evalUsage: {
    inputTokens: number;
    cachedInputTokens: number | null;
    outputTokens: number;
    reasoningTokens: number | null;
    totalTokens: number | null;
  };
  strengths: string[];
  weaknesses: string[];
  summary: string;
}

interface WithinJobComparison {
  jobSlug: JobSlug;
  ranking: { rank: number; anonId: string; rationale: string }[];
  comparisonSummary: string;
  durationMs: number;
}

const comparisonSchema = z.object({
  ranking: z.array(z.object({
    rank: z.number().int().min(1).max(3),
    anonId: z.string().min(2).max(20),
    rationale: z.string().min(20).max(600),
  })).length(3),
  comparisonSummary: z.string().min(30).max(1200),
});

function latestKnownRateLimits(): CodexRateLimitsSnapshot | null {
  const codexHome = process.env.CODEX_HOME || path.join(process.env.USERPROFILE || process.env.HOME || "", ".codex");
  const sessionsRoot = path.join(codexHome, "sessions");
  if (!existsSync(sessionsRoot)) return null;
  const files: string[] = [];
  const walk = (d: string) => {
    for (const name of readdirSync(d)) {
      const full = path.join(d, name);
      if (name.endsWith(".jsonl")) files.push(full);
      else if (!name.includes(".")) {
        try { walk(full); } catch { /* ignore */ }
      }
    }
  };
  try { walk(sessionsRoot); } catch { return null; }
  files.sort().reverse();
  for (const f of files.slice(0, 10)) {
    const rt = parseCodexRolloutTelemetry(readFileSync(f, "utf8"));
    if (rt.rateLimits) return rt.rateLimits;
  }
  return null;
}

function makeBenchProvider(
  spec: { model: string; effort: ReasoningEffort },
  telemetryCtx: Parameters<typeof withUsageTelemetry>[2],
  callsPath: string,
  onEvent?: (ev: AiUsageEvent) => void,
): StudioProvider {
  const cfg = {
    ...studioAiConfigFromEnv(),
    codexModel: spec.model,
    codexEffort: spec.effort,
    codexCaptureSessionTelemetry: true,
    codexTimeoutMs: 420_000,
  };
  const base = codexProvider(cfg);
  const sink = async (ev: AiUsageEvent) => {
    await jsonlUsageSink(callsPath)(ev);
    onEvent?.(ev);
  };
  return withUsageTelemetry(base, sink, telemetryCtx);
}

async function renderResumePdf(content: ResumeContent, format: FormatSettings, renderer: PdfRenderer, company: string): Promise<Uint8Array> {
  const blocks = resumeBlocks(content, { technologies: format.technologies, compactSingleBulletProjects: format.compactProjects });
  const title = documentTitle(content.header.name, "resume", company);
  const fonts = await inlineFonts(format.template);
  const html = blocksToHtml(blocks, { title, kind: "resume", format, fonts });
  return renderer.render(html);
}

// ---------------------------------------------------------------------------
// Phase 3 & 4: Freeze Inputs (Strictly Read-Only DB Access)
// ---------------------------------------------------------------------------
async function freeze(): Promise<FrozenSnapshot> {
  console.log("=== Phase 3 & 4: Freezing benchmark inputs (read-only DB) ===");
  process.env.PROREZ_INTEL_EVIDENCE = "structured";
  const connectionString = process.env.DIRECT_URL || process.env.DATABASE_URL;
  if (!connectionString) throw new Error("Missing DIRECT_URL or DATABASE_URL (load .env.supabase.local).");

  const db = new PrismaClient({ adapter: new PrismaPg({ connectionString }) });
  let rawEvidence: Evidence;
  const loadedJobs = {} as Record<JobSlug, JobContext>;
  try {
    rawEvidence = await loadEvidence(db, OWNER_ID);
    for (const j of SELECTED_JOBS) {
      const ctx = await loadJobContext(db, j.id);
      if (!ctx) throw new Error(`Selected job ${j.id} (${j.slug}) not found in database.`);
      loadedJobs[j.slug] = ctx;
    }
  } finally {
    await db.$disconnect();
  }

  const eligible = applyEligibility(rawEvidence, "expanded");
  const baseTemplate = rawEvidence.letterPreferences.template === "classic" || rawEvidence.letterPreferences.template === "jakes" || rawEvidence.letterPreferences.template === "modern"
    ? rawEvidence.letterPreferences.template
    : "classic";
  const format: FormatSettings = {
    ...defaultFormat(baseTemplate),
    compactProjects: process.env.PROREZ_COMPACT_PROJECTS === "true",
  };
  const fillConfig = { ...pageFillFromEnv(process.env), maxCorrectivePasses: 0 };
  const writerSkill = await loadSkill("resume-writer");

  let gitCommit = "unknown", gitBranch = "unknown", codexCliVersion = "unknown";
  try { gitCommit = execSync("git rev-parse HEAD", { encoding: "utf8" }).trim(); } catch { /* ignore */ }
  try { gitBranch = execSync("git rev-parse --abbrev-ref HEAD", { encoding: "utf8" }).trim(); } catch { /* ignore */ }
  try {
    const bin = studioAiConfigFromEnv().codexBin;
    if (bin) codexCliVersion = execSync(`"${bin}" --version`, { encoding: "utf8" }).trim().split("\n").pop()?.trim() ?? "unknown";
  } catch { /* ignore */ }

  const snapshot: FrozenSnapshot = {
    benchmarkId: BENCHMARK_ID,
    frozenAt: new Date().toISOString(),
    gitCommit,
    gitBranch,
    codexCliVersion,
    ownerId: OWNER_ID,
    productionFlags: {
      PROREZ_INTEL_GENERATOR: process.env.PROREZ_INTEL_GENERATOR,
      PROREZ_INTEL_REVIEW_ENGINE: process.env.PROREZ_INTEL_REVIEW_ENGINE,
      PROREZ_INTEL_CRITIQUE: process.env.PROREZ_INTEL_CRITIQUE,
      PROREZ_INTEL_EVIDENCE: process.env.PROREZ_INTEL_EVIDENCE,
      PROREZ_INTEL_ELIGIBILITY: process.env.PROREZ_INTEL_ELIGIBILITY,
      PROREZ_INTEL_CORRECTIVE_PASSES: process.env.PROREZ_INTEL_CORRECTIVE_PASSES,
      PROREZ_INTEL_DEFAULT_MODE: process.env.PROREZ_INTEL_DEFAULT_MODE,
      PROREZ_INTEL_SOL_MODEL: process.env.PROREZ_INTEL_SOL_MODEL,
      PROREZ_STUDIO_FALLBACK: process.env.PROREZ_STUDIO_FALLBACK,
      PROREZ_COMPACT_PROJECTS: process.env.PROREZ_COMPACT_PROJECTS,
    },
    pipelineVersion: "direct-v2.1",
    promptVersions: {
      writer: FRESH_PROMPT_VERSION_V2,
      atsContext: PROMPT_VERSIONS_V3.atsContext,
      hiringReview: PROMPT_VERSIONS_V3.hiringReview,
      qualificationRubric: QUALIFICATION_RUBRIC.id,
    },
    format,
    pageTarget: 1,
    fillConfig,
    eligibilityPolicy: "expanded",
    eligibilityInventory: eligible.inventory,
    rawEvidenceHash: contentHash(rawEvidence),
    eligibleEvidenceHash: contentHash(eligible.evidence),
    promptHashes: {
      writerSystem: sha256(FRESH_GENERATE_SYSTEM_V2).slice(0, 16),
      writerSkill: sha256(writerSkill ?? "").slice(0, 16),
      atsContextSystem: sha256(ATS_CONTEXT_SYSTEM_V2).slice(0, 16),
      hiringReviewSystem: sha256(REVIEW_SYSTEM_V3).slice(0, 16),
    },
    jobs: Object.fromEntries(SELECTED_JOBS.map((j) => [j.slug, {
      slug: j.slug,
      label: j.label,
      id: loadedJobs[j.slug].id,
      company: loadedJobs[j.slug].company,
      title: loadedJobs[j.slug].title,
      hash: loadedJobs[j.slug].hash,
      rationale: j.rationale,
    }])) as FrozenSnapshot["jobs"],
    eligibleEvidence: eligible.evidence,
  };

  writeJson(path.join(OUT_ROOT, "inputs", "snapshot.json"), snapshot);
  for (const j of SELECTED_JOBS) {
    writeJson(path.join(OUT_ROOT, "inputs", `${j.slug}-job.json`), loadedJobs[j.slug]);
  }
  console.log(`Frozen snapshot written: ${eligible.inventory.eligible} eligible units, 3 jobs, hash=${snapshot.eligibleEvidenceHash.slice(0, 16)}`);
  return snapshot;
}

// ---------------------------------------------------------------------------
// Phase 5: Execute Nine Sequential Résumé Generations
// ---------------------------------------------------------------------------
async function generate(): Promise<GenerationRecord[]> {
  console.log("=== Phase 5: Executing 9 sequential résumé generations ===");
  const snapshot = readSnapshot(path.join(OUT_ROOT, "inputs", "snapshot.json"));
  const callsPath = path.join(OUT_ROOT, "telemetry", "calls.jsonl");
  const jobs = Object.fromEntries(SELECTED_JOBS.map((j) => [j.slug, readJson<JobContext>(path.join(OUT_ROOT, "inputs", `${j.slug}-job.json`))])) as Record<JobSlug, JobContext>;

  const renderer = await createChromiumRenderer();
  const sharedRendererFactory = async (): Promise<PdfRenderer> => ({
    render: (h) => renderer.render(h),
    measure: renderer.measure ? (h) => renderer.measure!(h) : undefined,
    close: async () => undefined,
  });

  const records: GenerationRecord[] = [];
  let lastLimits = latestKnownRateLimits();

  try {
    for (const step of EXECUTION_ORDER) {
      const modelSpec = MODELS[step.modelKey];
      const job = jobs[step.job];
      const runId = `gen-${String(step.seq).padStart(2, "0")}-${step.job}-${step.modelKey}`;
      const outDir = path.join(OUT_ROOT, "results", step.job);
      const recordPath = path.join(outDir, `${modelSpec.fileStem}.record.json`);

      const contentPath = path.join(outDir, `${modelSpec.fileStem}.content.json`);
      const pdfExistingPath = path.join(outDir, `${modelSpec.fileStem}.pdf`);
      if (existsSync(recordPath)) {
        const prev = readJson<GenerationRecord>(recordPath);
        if (prev.ok && prev.pdfPath && existsSync(prev.pdfPath)) {
          console.log(`[${step.seq}/9] SKIP (already complete): ${runId}`);
          records.push(prev);
          if (prev.rateLimitsAfter) lastLimits = prev.rateLimitsAfter;
          continue;
        }
      } else if (existsSync(contentPath) && existsSync(pdfExistingPath) && existsSync(callsPath)) {
        const prevCall = readFileSync(callsPath, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l) as AiUsageEvent).find((e) => e.runId === runId && e.completionStatus === "succeeded");
        if (prevCall) {
          console.log(`[${step.seq}/9] RECOVER from saved PDF/content/telemetry (0 calls): ${runId}`);
          const content = readJson<ResumeContent>(contentPath);
          const pdfBytes = readFileSync(pdfExistingPath);
          const pdfInfo = await extractPdf(pdfBytes);
          const blocks = resumeBlocks(content, { technologies: snapshot.format.technologies, compactSingleBulletProjects: snapshot.format.compactProjects });
          const cross = await crossValidatePdf(pdfBytes, blocksText(blocks));
          const headings = content.sectionOrder.filter((s) => blocks.some((b) => b.t === "heading" && b.text === SECTION_TITLES[s])).map((s) => SECTION_TITLES[s]);
          const pdfLayout = await measurePdfLayout(pdfBytes, { template: snapshot.format, kind: "resume", headings }).catch(() => null);
          const guard = guardResume(content, snapshot.eligibleEvidence);
          const blockIssues = blocking(guard);
          const warnIssues = guard.filter((g) => g.severity === "warning");
          const crossIssues: string[] = [];
          if (cross.discrepancies.length) crossIssues.push(...cross.discrepancies);
          if (cross.blankPages > 0) crossIssues.push(`Blank pages detected: ${cross.blankPages}`);
          if (cross.unpdfRecall < 0.9) crossIssues.push(`Low PDF text recall: ${(cross.unpdfRecall * 100).toFixed(1)}%`);
          if (pdfInfo.pages !== 1) crossIssues.push(`Expected 1 page, rendered ${pdfInfo.pages}`);
          if (pdfInfo.text.trim().length < 200) crossIssues.push(`Extracted PDF text too short (${pdfInfo.text.trim().length} chars)`);
          const rec: GenerationRecord = {
            seq: step.seq, runId, jobSlug: step.job, jobId: job.id, company: job.company, title: job.title,
            modelKey: step.modelKey, requestedModel: modelSpec.model, reportedModel: prevCall.reportedModel,
            modelVerified: prevCall.modelVerified, reasoningEffort: modelSpec.effort,
            ok: true, error: null, errorCategory: null,
            startedAt: prevCall.startedAt, completedAt: prevCall.completedAt,
            wallClockMs: prevCall.wallClockDurationMs, providerDurationMs: prevCall.providerDurationMs,
            inputTokens: prevCall.inputTokens, cachedInputTokens: prevCall.cachedInputTokens,
            uncachedInputTokens: prevCall.uncachedInputTokens, cacheWriteInputTokens: prevCall.cacheWriteInputTokens,
            outputTokens: prevCall.outputTokens, reasoningOutputTokens: prevCall.reasoningOutputTokens,
            totalReportedTokens: prevCall.totalReportedTokens, usageSource: prevCall.usageSource,
            sessionId: prevCall.sessionId, calls: prevCall.modelCalls, retries: prevCall.retryCount,
            rateLimitsBefore: prevCall.subscriptionLimits?.before ?? null, rateLimitsAfter: prevCall.subscriptionLimits?.after ?? null,
            pages: pdfInfo.pages, fill: pdfLayout?.lastPageUtilization ?? null, fillStatus: pdfInfo.pages > 1 ? "overflow" : "within_target",
            blockingGuardCount: blockIssues.length, warningGuardCount: warnIssues.length,
            blockingGuardMessages: blockIssues.map((b) => `${b.kind}: ${b.message.slice(0, 180)}`),
            pdfPath: pdfExistingPath, pdfValid: crossIssues.length === 0, pdfPageCount: pdfInfo.pages,
            pdfCrossValidationIssues: crossIssues, contentHash: contentHash(content), promptVersion: snapshot.promptVersions.writer,
          };
          writeJson(recordPath, rec);
          records.push(rec);
          if (rec.rateLimitsAfter) lastLimits = rec.rateLimitsAfter;
          continue;
        }
      }

      console.log(`[${step.seq}/9] RUN ${runId} (${modelSpec.model} / ${modelSpec.effort}) on ${job.company} — ${job.title}`);
      const choice: ModelChoice = modelFor("professional", intelConfigFromEnv(), "generate", { model: modelSpec.model, effort: modelSpec.effort });
      const limitsBefore = lastLimits;
      let lastEvent: AiUsageEvent | null = null;
      const provider = makeBenchProvider(
        { model: modelSpec.model, effort: modelSpec.effort },
        {
          runId,
          benchmarkId: BENCHMARK_ID,
          operationType: "resume_generation",
          jobId: job.id,
          pipelineVersion: snapshot.pipelineVersion,
          promptVersion: snapshot.promptVersions.writer,
          rateLimitsBefore: limitsBefore,
        },
        callsPath,
        (ev) => { lastEvent = ev; },
      );

      const t0 = Date.now();
      const startedAt = new Date(t0).toISOString();
      const res = await runFreshGeneration({
        evidence: snapshot.eligibleEvidence,
        job,
        mode: "professional",
        choice,
        makeProvider: () => provider,
        template: snapshot.format,
        pageLimit: 1,
        renderer: sharedRendererFactory,
        fill: snapshot.fillConfig,
        atsContext: null,
        direct: directSwitches("v2", { atsGuidance: true }),
      });
      const t1 = Date.now();
      const completedAt = new Date(t1).toISOString();
      const ev = lastEvent as AiUsageEvent | null;
      const limitsAfter = ev?.subscriptionLimits?.after ?? null;
      if (limitsAfter) lastLimits = limitsAfter;

      if (!res.ok) {
        const errCat = ev?.errorCategory ?? "provider_error";
        const rec: GenerationRecord = {
          seq: step.seq, runId, jobSlug: step.job, jobId: job.id, company: job.company, title: job.title,
          modelKey: step.modelKey, requestedModel: modelSpec.model, reportedModel: ev?.reportedModel ?? null,
          modelVerified: Boolean(ev?.modelVerified), reasoningEffort: modelSpec.effort,
          ok: false, error: res.error, errorCategory: errCat,
          startedAt, completedAt, wallClockMs: t1 - t0, providerDurationMs: ev?.providerDurationMs ?? null,
          inputTokens: ev?.inputTokens ?? null, cachedInputTokens: ev?.cachedInputTokens ?? null,
          uncachedInputTokens: ev?.uncachedInputTokens ?? null, cacheWriteInputTokens: ev?.cacheWriteInputTokens ?? null,
          outputTokens: ev?.outputTokens ?? null, reasoningOutputTokens: ev?.reasoningOutputTokens ?? null,
          totalReportedTokens: ev?.totalReportedTokens ?? null, usageSource: ev?.usageSource ?? "provider_reported",
          sessionId: ev?.sessionId ?? null, calls: ev?.modelCalls ?? 1, retries: ev?.retryCount ?? 0,
          rateLimitsBefore: limitsBefore, rateLimitsAfter: limitsAfter,
          pages: null, fill: null, fillStatus: null,
          blockingGuardCount: 0, warningGuardCount: 0, blockingGuardMessages: [],
          pdfPath: null, pdfValid: false, pdfPageCount: null, pdfCrossValidationIssues: [],
          contentHash: null, promptVersion: snapshot.promptVersions.writer,
        };
        writeJson(recordPath, rec);
        records.push(rec);
        console.error(`[${step.seq}/9] FAILED (${errCat}): ${res.error}`);
        if (errCat === "auth" || errCat === "rate_limit") {
          throw new Error(`Stopping benchmark due to ${errCat} error on ${runId}: ${res.error}`);
        }
        continue;
      }

      // Render & verify PDF through production renderer
      const pdfBytes = await renderResumePdf(res.content, snapshot.format, renderer, job.company);
      mkdirSync(outDir, { recursive: true });
      const pdfPath = path.join(outDir, `${modelSpec.fileStem}.pdf`);
      writeFileSync(pdfPath, pdfBytes);
      writeJson(path.join(outDir, `${modelSpec.fileStem}.content.json`), res.content);
      // Composition outcome and reserve bullets (kept so recomposition and later fitting can reuse them; 2026-12-12).
      writeJson(path.join(outDir, `${modelSpec.fileStem}.composition.json`), { compositionVersion: res.compositionVersion ?? null, promptVersion: res.promptVersion, structure: res.structure ?? null, reserves: res.reserves ?? [] });
      writeFileSync(path.join(outDir, `${modelSpec.fileStem}.md`), resumeText(res.content), "utf8");

      const pdfInfo = await extractPdf(pdfBytes);
      const blocks = resumeBlocks(res.content, { technologies: snapshot.format.technologies, compactSingleBulletProjects: snapshot.format.compactProjects });
      const cross = await crossValidatePdf(pdfBytes, blocksText(blocks));
      const headings = res.content.sectionOrder.filter((s) => blocks.some((b) => b.t === "heading" && b.text === SECTION_TITLES[s])).map((s) => SECTION_TITLES[s]);
      const pdfLayout = await measurePdfLayout(pdfBytes, { template: snapshot.format, kind: "resume", headings }).catch(() => null);
      const guard = guardResume(res.content, snapshot.eligibleEvidence);
      const blockIssues = blocking(guard);
      const warnIssues = guard.filter((g) => g.severity === "warning");

      const crossIssues: string[] = [];
      if (cross.discrepancies.length) crossIssues.push(...cross.discrepancies);
          if (cross.blankPages > 0) crossIssues.push(`Blank pages detected: ${cross.blankPages}`);
          if (cross.unpdfRecall < 0.9) crossIssues.push(`Low PDF text recall: ${(cross.unpdfRecall * 100).toFixed(1)}%`);
      if (pdfInfo.pages !== 1) crossIssues.push(`Expected 1 page, rendered ${pdfInfo.pages}`);
      if (pdfInfo.text.trim().length < 200) crossIssues.push(`Extracted PDF text too short (${pdfInfo.text.trim().length} chars)`);

      const rec: GenerationRecord = {
        seq: step.seq, runId, jobSlug: step.job, jobId: job.id, company: job.company, title: job.title,
        modelKey: step.modelKey, requestedModel: modelSpec.model, reportedModel: ev?.reportedModel ?? res.usage.servedModel ?? null,
        modelVerified: Boolean(ev?.modelVerified ?? res.usage.modelVerified), reasoningEffort: modelSpec.effort,
        ok: true, error: null, errorCategory: null,
        startedAt, completedAt, wallClockMs: t1 - t0, providerDurationMs: ev?.providerDurationMs ?? res.usage.providerDurationMs ?? null,
        inputTokens: ev?.inputTokens ?? res.usage.inputTokens,
        cachedInputTokens: ev?.cachedInputTokens ?? res.usage.cachedInputTokens ?? null,
        uncachedInputTokens: ev?.uncachedInputTokens ?? res.usage.uncachedInputTokens ?? null,
        cacheWriteInputTokens: ev?.cacheWriteInputTokens ?? res.usage.cacheWriteInputTokens ?? null,
        outputTokens: ev?.outputTokens ?? res.usage.outputTokens,
        reasoningOutputTokens: ev?.reasoningOutputTokens ?? res.usage.reasoningTokens ?? null,
        totalReportedTokens: ev?.totalReportedTokens ?? res.usage.totalTokens ?? null,
        usageSource: ev?.usageSource ?? "provider_reported",
        sessionId: ev?.sessionId ?? res.usage.sessionId ?? null,
        calls: res.usage.calls, retries: res.usage.retries,
        rateLimitsBefore: limitsBefore, rateLimitsAfter: limitsAfter,
        pages: res.pages.final,
        fill: pdfLayout?.lastPageUtilization ?? res.pages.fill,
        fillStatus: res.pages.fillStatus,
        blockingGuardCount: blockIssues.length,
        warningGuardCount: warnIssues.length,
        blockingGuardMessages: blockIssues.map((b) => `${b.kind}: ${b.message.slice(0, 180)}`),
        pdfPath,
        pdfValid: crossIssues.length === 0,
        pdfPageCount: pdfInfo.pages,
        pdfCrossValidationIssues: crossIssues,
        contentHash: contentHash(res.content),
        promptVersion: res.promptVersion,
      };
      writeJson(recordPath, rec);
      records.push(rec);

      const fivePct = limitsAfter?.fiveHour?.usedPercent ?? "n/a";
      const weekPct = limitsAfter?.weekly?.usedPercent ?? "n/a";
      console.log(`[${step.seq}/9] OK ${runId}: ${Math.round((t1 - t0) / 1000)}s | in=${rec.inputTokens} (cached=${rec.cachedInputTokens}, uncached=${rec.uncachedInputTokens}) out=${rec.outputTokens} (reason=${rec.reasoningOutputTokens}) | pages=${rec.pdfPageCount} fill=${rec.fill} guardBlocks=${rec.blockingGuardCount} | limits 5h=${fivePct}% wk=${weekPct}%`);
    }
  } finally {
    await renderer.close().catch(() => undefined);
  }

  // Export anonymized PDFs & separate MODEL_MAPPING.json
  const mapping: Record<string, { jobSlug: JobSlug; jobId: string; company: string; title: string; modelKey: ModelConfigSpec["key"]; model: string; effort: ReasoningEffort; resultsPdf: string; anonymizedPdf: string }> = {};
  for (const rec of records) {
    if (!rec.ok || !rec.pdfPath) continue;
    const anonId = ANON_MAPPING[rec.jobSlug][rec.modelKey];
    const anonDir = path.join(OUT_ROOT, "anonymized", rec.jobSlug);
    mkdirSync(anonDir, { recursive: true });
    const anonPdf = path.join(anonDir, `${anonId}.pdf`);
    copyFileSync(rec.pdfPath, anonPdf);
    mapping[anonId] = {
      jobSlug: rec.jobSlug, jobId: rec.jobId, company: rec.company, title: rec.title,
      modelKey: rec.modelKey, model: rec.requestedModel, effort: rec.reasoningEffort,
      resultsPdf: path.relative(OUT_ROOT, rec.pdfPath).replace(/\\/g, "/"),
      anonymizedPdf: path.relative(OUT_ROOT, anonPdf).replace(/\\/g, "/"),
    };
  }
  writeJson(path.join(OUT_ROOT, "MODEL_MAPPING.json"), mapping);
  return records;
}

// ---------------------------------------------------------------------------
// Phase 6: Blind Evaluation (Fixed Evaluator: gpt-6.2-sol medium)
// ---------------------------------------------------------------------------
async function evaluate(): Promise<{ evaluations: EvaluationRecord[]; comparisons: WithinJobComparison[] }> {
  console.log("=== Phase 6: Blind Evaluation (fixed evaluator: gpt-6.2-sol medium) ===");
  const snapshot = readSnapshot(path.join(OUT_ROOT, "inputs", "snapshot.json"));
  const callsPath = path.join(OUT_ROOT, "telemetry", "calls.jsonl");
  const evalDir = path.join(OUT_ROOT, "evaluations");
  mkdirSync(evalDir, { recursive: true });

  const evalChoice: ModelChoice = modelFor("professional", intelConfigFromEnv(), "hiringReview", EVALUATOR_SPEC);
  const renderer = await createChromiumRenderer();
  const sharedRendererFactory = async (): Promise<PdfRenderer> => ({
    render: (h) => renderer.render(h),
    measure: renderer.measure ? (h) => renderer.measure!(h) : undefined,
    close: async () => undefined,
  });

  let lastLimits = latestKnownRateLimits();
  const evaluations: EvaluationRecord[] = [];
  const comparisons: WithinJobComparison[] = [];

  try {
    for (const j of SELECTED_JOBS) {
      const job = readJson<JobContext>(path.join(OUT_ROOT, "inputs", `${j.slug}-job.json`));

      // 1. One shared contextual ATS interpretation per job (held constant across all 3 documents)
      const atsCachePath = path.join(evalDir, `${j.slug}-ats-context.json`);
      let atsContext: AtsContext;
      if (existsSync(atsCachePath)) {
        atsContext = readJson<AtsContext>(atsCachePath);
        console.log(`[ATS] Reusing frozen ats-context-v2.1 for ${j.slug}`);
      } else {
        console.log(`[ATS] Running ats-context-v2.1 for ${j.slug} (${EVALUATOR_SPEC.model} ${EVALUATOR_SPEC.effort})`);
        const limitsBefore = lastLimits;
        let ev: AiUsageEvent | null = null;
        const p = makeBenchProvider(
          EVALUATOR_SPEC,
          { runId: `eval-ats-${j.slug}`, benchmarkId: BENCHMARK_ID, operationType: "job_requirement_extraction", jobId: job.id, pipelineVersion: "v3", promptVersion: PROMPT_VERSIONS_V3.atsContext, rateLimitsBefore: limitsBefore },
          callsPath,
          (e) => { ev = e; },
        );
        const r = await runAtsContext({ provider: p, choice: evalChoice, userId: OWNER_ID, evidence: snapshot.eligibleEvidence, job, ats: "v2" });
        const evDone = ev as AiUsageEvent | null;
        if (evDone?.subscriptionLimits?.after) lastLimits = evDone.subscriptionLimits.after;
        if (!r.ok) throw new Error(`ATS context failed for ${j.slug}: ${r.error}`);
        atsContext = r.context;
        writeJson(atsCachePath, atsContext);
      }

      // 2. Evaluate each of the 3 anonymized documents in anonymized ID order (DOC-X1, DOC-X2, DOC-X3)
      const anonOrder = (Object.entries(ANON_MAPPING[j.slug]) as [ModelConfigSpec["key"], string][]).sort((a, b) => a[1].localeCompare(b[1]));
      const blindTexts: { anonId: string; text: string }[] = [];

      for (const [modelKey, anonId] of anonOrder) {
        const modelSpec = MODELS[modelKey];
        const contentPath = path.join(OUT_ROOT, "results", j.slug, `${modelSpec.fileStem}.content.json`);
        const recPath = path.join(OUT_ROOT, "results", j.slug, `${modelSpec.fileStem}.record.json`);
        if (!existsSync(contentPath) || !existsSync(recPath)) continue;

        const content = readJson<ResumeContent>(contentPath);
        const genRec = readJson<GenerationRecord>(recPath);
        blindTexts.push({ anonId, text: resumeText({ ...content, header: { ...content.header, email: "", phone: "", links: [] } }) });

        const evalPath = path.join(evalDir, `${anonId}.eval.json`);
        if (existsSync(evalPath)) {
          console.log(`[HM] SKIP (already complete): ${anonId}`);
          evaluations.push(readJson<EvaluationRecord>(evalPath));
          continue;
        }

        console.log(`[HM] Blind evaluating ${anonId} (${j.slug})`);
        const detAts = atsCompatibility({ content, documentHash: contentHash(content), job, evidence: snapshot.eligibleEvidence, file: null });
        const guard = guardResume(content, snapshot.eligibleEvidence);
        const limitsBefore = lastLimits;
        let ev: AiUsageEvent | null = null;
        const p = makeBenchProvider(
          EVALUATOR_SPEC,
          { runId: `eval-hm-${anonId}`, benchmarkId: BENCHMARK_ID, operationType: "hiring_manager_critique", jobId: job.id, documentVersionId: anonId, pipelineVersion: "v3", promptVersion: PROMPT_VERSIONS_V3.hiringReview, rateLimitsBefore: limitsBefore },
          callsPath,
          (e) => { ev = e; },
        );

        const t0 = Date.now();
        let rev = await runResumeReviewV3({
          resume: { id: anonId, version: 1, content },
          evidence: snapshot.eligibleEvidence,
          job,
          mode: "professional",
          choice: evalChoice,
          makeProvider: () => p,
          template: snapshot.format,
          renderer: sharedRendererFactory,
          atsContext,
          critique: "separate",
          userId: OWNER_ID,
        });
        if (!rev.ok && /expected structure/i.test(rev.error)) {
          console.log(`[HM] Retrying ${anonId} after schema validation error: ${rev.error.slice(0, 120)}`);
          rev = await runResumeReviewV3({
            resume: { id: anonId, version: 1, content },
            evidence: snapshot.eligibleEvidence,
            job,
            mode: "professional",
            choice: evalChoice,
            makeProvider: () => p,
            template: snapshot.format,
            renderer: sharedRendererFactory,
            atsContext,
            critique: "separate",
            userId: OWNER_ID,
          });
        }
        const t1 = Date.now();
        const evDone = ev as AiUsageEvent | null;
        if (evDone?.subscriptionLimits?.after) lastLimits = evDone.subscriptionLimits.after;
        if (!rev.ok) throw new Error(`Blind HM review failed for ${anonId}: ${rev.error}`);

        const r3: ResumeIntelResultV3 = rev.result;
        const qualScore = r3.qualification.score;
        const hmScore = r3.hiring.score;
        const overallV2 = qualScore !== null ? Math.round(0.4 * qualScore + 0.6 * hmScore) : null;
        const categoryScores: EvaluationRecord["categoryScores"] = {};
        for (const [cid, c] of Object.entries(r3.hiring.categories)) {
          categoryScores[cid] = { level: c.level, score: c.score, note: c.rationale };
        }

        const fileChecks = (r3.fileCompatibility as { checks?: { status: string; label: string; detail: string }[] }).checks ?? [];
        const evalRec: EvaluationRecord = {
          anonId,
          jobSlug: j.slug,
          modelKey,
          deterministicAtsScore: detAts.score ?? 0,
          qualificationMatchScore: qualScore,
          qualificationStatus: r3.qualification.status,
          fileCompatibilityScore: r3.fileCompatibility.score,
          hiringManagerScore: hmScore,
          hiringManagerVerdict: r3.hiring.verdict?.status ?? null,
          overallV2Score: overallV2,
          categoryScores,
          factGuardBlocking: blocking(guard).length,
          factGuardWarnings: guard.filter((g) => g.severity === "warning").length,
          factGuardIssues: guard.map((g: GuardIssue) => ({ severity: g.severity, kind: g.kind, message: g.message })),
          pdfPages: genRec.pdfPageCount ?? r3.layout.pages,
          pdfFill: genRec.fill,
          pdfValid: genRec.pdfValid,
          formattingIssues: [...genRec.pdfCrossValidationIssues, ...fileChecks.filter((c) => c.status === "fail").map((c) => `${c.label}: ${c.detail}`)],
          evalDurationMs: t1 - t0,
          evalUsage: {
            inputTokens: r3.usage.inputTokens,
            cachedInputTokens: r3.usage.cachedInputTokens,
            outputTokens: r3.usage.outputTokens,
            reasoningTokens: r3.usage.reasoningTokens,
            totalTokens: r3.usage.totalTokens ?? null,
          },
          strengths: r3.hiring.strengths.map((s) => s.point),
          weaknesses: r3.hiring.weaknesses.map((w) => `[${w.severity}] ${w.point}`),
          summary: r3.hiring.assessment,
        };
        writeJson(evalPath, evalRec);
        evaluations.push(evalRec);
        console.log(`[HM] ${anonId}: detATS=${evalRec.deterministicAtsScore} qualV3=${evalRec.qualificationMatchScore} HM=${evalRec.hiringManagerScore} overall=${evalRec.overallV2Score} verdict=${evalRec.hiringManagerVerdict} guardBlocks=${evalRec.factGuardBlocking}`);
      }

      // 3. Anonymized within-job 3-way ranking
      const cmpPath = path.join(evalDir, `${j.slug}-comparison.json`);
      if (existsSync(cmpPath)) {
        console.log(`[RANK] SKIP (already complete): ${j.slug}`);
        comparisons.push(readJson<WithinJobComparison>(cmpPath));
      } else if (blindTexts.length === 3) {
        console.log(`[RANK] Running anonymized 3-way ranking for ${j.slug}`);
        const limitsBefore = lastLimits;
        let ev: AiUsageEvent | null = null;
        const p = makeBenchProvider(
          EVALUATOR_SPEC,
          { runId: `eval-rank-${j.slug}`, benchmarkId: BENCHMARK_ID, operationType: "benchmark_evaluation", jobId: job.id, pipelineVersion: "v3", promptVersion: "blind-rank-v1", rateLimitsBefore: limitsBefore },
          callsPath,
          (e) => { ev = e; },
        );
        const t0 = Date.now();
        const cmpPrompt = [
          `Target role: ${job.title} at ${job.company}`,
          `<job_description>\n${job.description}\n</job_description>`,
          `You are comparing three anonymized 1-page résumés (${blindTexts.map((b) => b.anonId).join(", ")}) generated for the SAME candidate and SAME role.`,
          `Rank them 1 (best) to 3 (weakest) based on: hiring manager competitiveness, professional experience prioritization, achievement strength, technical specificity, naturalness of writing, job relevance, evidence grounding, and lack of repetition.`,
          `Do not guess which model wrote them. Judge strictly on document quality for this role.`,
          ...blindTexts.map((b) => `\n=== ${b.anonId} ===\n${b.text}`),
        ].join("\n\n");
        const r = await p.generate({
          system: "You are an objective senior engineering hiring manager conducting a blind comparative ranking of three candidate résumé drafts for one target role. Return strictly valid JSON matching the schema.",
          prompt: cmpPrompt,
          schema: comparisonSchema,
        });
        const t1 = Date.now();
        const evDone = ev as AiUsageEvent | null;
        if (evDone?.subscriptionLimits?.after) lastLimits = evDone.subscriptionLimits.after;
        if (!r.ok) throw new Error(`Blind ranking failed for ${j.slug}: ${r.error}`);
        const cmp: WithinJobComparison = { jobSlug: j.slug, ranking: r.value.ranking, comparisonSummary: r.value.comparisonSummary, durationMs: t1 - t0 };
        writeJson(cmpPath, cmp);
        comparisons.push(cmp);
        console.log(`[RANK] ${j.slug}: ${cmp.ranking.sort((a, b) => a.rank - b.rank).map((x) => `#${x.rank}=${x.anonId}`).join(" > ")}`);
      }
    }
  } finally {
    await renderer.close().catch(() => undefined);
  }

  return { evaluations, comparisons };
}

// ---------------------------------------------------------------------------
// Phase 8: Reporting (CSVs, Manifest, BENCHMARK_REPORT.md)
// ---------------------------------------------------------------------------
function csvEscape(v: unknown): string {
  if (v === null || v === undefined) return "";
  const s = String(v);
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

function pctDelta(val: number | null, base: number | null): string {
  if (val === null || base === null || base === 0) return "n/a";
  const d = ((val - base) / base) * 100;
  return `${d >= 0 ? "+" : ""}${d.toFixed(1)}%`;
}

function avg(nums: (number | null)[]): number | null {
  const valid = nums.filter((x): x is number => typeof x === "number" && Number.isFinite(x));
  return valid.length ? valid.reduce((a, b) => a + b, 0) / valid.length : null;
}

function fmtNum(n: number | null, digits = 0): string {
  if (n === null || !Number.isFinite(n)) return "unavailable";
  return digits > 0 ? n.toFixed(digits) : Math.round(n).toLocaleString("en-US");
}

function report() {
  console.log("=== Phase 8: Generating CSVs, manifest, and BENCHMARK_REPORT.md ===");
  const snapshot = readJson<FrozenSnapshot>(path.join(OUT_ROOT, "inputs", "snapshot.json"));
  const evalDir = path.join(OUT_ROOT, "evaluations");

  const genRecords: GenerationRecord[] = [];
  for (const step of EXECUTION_ORDER) {
    const p = path.join(OUT_ROOT, "results", step.job, `${MODELS[step.modelKey].fileStem}.record.json`);
    if (existsSync(p)) genRecords.push(readJson<GenerationRecord>(p));
  }

  const evalByAnon = new Map<string, EvaluationRecord>();
  for (const j of SELECTED_JOBS) {
    for (const anonId of Object.values(ANON_MAPPING[j.slug])) {
      const p = path.join(evalDir, `${anonId}.eval.json`);
      if (existsSync(p)) evalByAnon.set(anonId, readJson<EvaluationRecord>(p));
    }
  }

  const comparisons = new Map<JobSlug, WithinJobComparison>();
  for (const j of SELECTED_JOBS) {
    const p = path.join(evalDir, `${j.slug}-comparison.json`);
    if (existsSync(p)) comparisons.set(j.slug, readJson<WithinJobComparison>(p));
  }

  // Build joined rows for runs.csv
  const runRows = genRecords.map((g) => {
    const anonId = ANON_MAPPING[g.jobSlug][g.modelKey];
    const ev = evalByAnon.get(anonId) ?? null;
    const rank = comparisons.get(g.jobSlug)?.ranking.find((r) => r.anonId === anonId)?.rank ?? null;
    const fiveBefore = g.rateLimitsBefore?.fiveHour?.usedPercent ?? null;
    const fiveAfter = g.rateLimitsAfter?.fiveHour?.usedPercent ?? null;
    const weekBefore = g.rateLimitsBefore?.weekly?.usedPercent ?? null;
    const weekAfter = g.rateLimitsAfter?.weekly?.usedPercent ?? null;
    const fiveDelta = fiveBefore !== null && fiveAfter !== null ? fiveAfter - fiveBefore : null;
    const weekDelta = weekBefore !== null && weekAfter !== null ? weekAfter - weekBefore : null;
    return {
      seq: g.seq,
      runId: g.runId,
      jobSlug: g.jobSlug,
      company: g.company,
      title: g.title,
      modelKey: g.modelKey,
      requestedModel: g.requestedModel,
      reportedModel: g.reportedModel,
      reasoningEffort: g.reasoningEffort,
      anonId,
      ok: g.ok,
      detAtsScore: ev?.deterministicAtsScore ?? null,
      qualV3Score: ev?.qualificationMatchScore ?? null,
      hmScore: ev?.hiringManagerScore ?? null,
      overallV2Score: ev?.overallV2Score ?? null,
      hmVerdict: ev?.hiringManagerVerdict ?? null,
      blindRank: rank,
      factGuardBlocking: ev?.factGuardBlocking ?? g.blockingGuardCount,
      factGuardWarnings: ev?.factGuardWarnings ?? g.warningGuardCount,
      writingQualityScore: ev?.categoryScores.writing_quality?.score ?? null,
      inputTokens: g.inputTokens,
      cachedInputTokens: g.cachedInputTokens,
      uncachedInputTokens: g.uncachedInputTokens,
      cacheWriteInputTokens: g.cacheWriteInputTokens,
      outputTokens: g.outputTokens,
      reasoningOutputTokens: g.reasoningOutputTokens,
      totalReportedTokens: g.totalReportedTokens,
      calls: g.calls,
      retries: g.retries,
      genDurationMs: g.wallClockMs,
      evalDurationMs: ev?.evalDurationMs ?? null,
      endToEndDurationMs: ev ? g.wallClockMs + ev.evalDurationMs : g.wallClockMs,
      fiveHourBeforePct: fiveBefore,
      fiveHourAfterPct: fiveAfter,
      fiveHourDeltaPct: fiveDelta,
      weeklyBeforePct: weekBefore,
      weeklyAfterPct: weekAfter,
      weeklyDeltaPct: weekDelta,
      pdfPages: g.pdfPageCount,
      pdfFill: g.fill,
      pdfValid: g.pdfValid,
      pdfRelPath: g.pdfPath ? path.relative(OUT_ROOT, g.pdfPath).replace(/\\/g, "/") : null,
      sessionId: g.sessionId,
    };
  });

  // Write telemetry/runs.csv
  const runHeaders = Object.keys(runRows[0] ?? {});
  const runsCsv = [runHeaders.join(","), ...runRows.map((r) => runHeaders.map((h) => csvEscape((r as Record<string, unknown>)[h])).join(","))].join("\n");
  writeFileSync(path.join(OUT_ROOT, "telemetry", "runs.csv"), runsCsv, "utf8");

  // Aggregate per model configuration
  const modelKeys: ModelConfigSpec["key"][] = ["sol-medium", "astra-low", "astra-medium"];
  const agg = modelKeys.map((mk) => {
    const rows = runRows.filter((r) => r.modelKey === mk);
    const okRows = rows.filter((r) => r.ok);
    return {
      modelKey: mk,
      label: MODELS[mk].label,
      model: MODELS[mk].model,
      effort: MODELS[mk].effort,
      runsTotal: rows.length,
      runsSucceeded: okRows.length,
      avgDetAts: avg(okRows.map((r) => r.detAtsScore)),
      avgQualV3: avg(okRows.map((r) => r.qualV3Score)),
      avgHmScore: avg(okRows.map((r) => r.hmScore)),
      avgOverallV2: avg(okRows.map((r) => r.overallV2Score)),
      avgWritingQuality: avg(okRows.map((r) => r.writingQualityScore)),
      avgBlindRank: avg(okRows.map((r) => r.blindRank)),
      totalFactGuardBlocking: okRows.reduce((s, r) => s + r.factGuardBlocking, 0),
      avgInputTokens: avg(okRows.map((r) => r.inputTokens)),
      avgCachedInputTokens: avg(okRows.map((r) => r.cachedInputTokens)),
      avgUncachedInputTokens: avg(okRows.map((r) => r.uncachedInputTokens)),
      avgOutputTokens: avg(okRows.map((r) => r.outputTokens)),
      avgReasoningTokens: avg(okRows.map((r) => r.reasoningOutputTokens)),
      avgTotalTokens: avg(okRows.map((r) => r.totalReportedTokens)),
      avgGenDurationMs: avg(okRows.map((r) => r.genDurationMs)),
      avgEvalDurationMs: avg(okRows.map((r) => r.evalDurationMs)),
      avgEndToEndMs: avg(okRows.map((r) => r.endToEndDurationMs)),
      totalFiveHourDeltaPct: okRows.every((r) => r.fiveHourDeltaPct !== null) ? okRows.reduce((s, r) => s + (r.fiveHourDeltaPct ?? 0), 0) : null,
      totalWeeklyDeltaPct: okRows.every((r) => r.weeklyDeltaPct !== null) ? okRows.reduce((s, r) => s + (r.weeklyDeltaPct ?? 0), 0) : null,
      avgPdfFill: avg(okRows.map((r) => r.pdfFill)),
      allPdfsValid: okRows.length > 0 && okRows.every((r) => r.pdfValid && r.pdfPages === 1),
    };
  });

  const baseline = agg.find((a) => a.modelKey === "sol-medium")!;
  const summaryRows = agg.map((a) => ({
    ...a,
    hmDeltaVsSolPct: pctDelta(a.avgHmScore, baseline.avgHmScore),
    overallDeltaVsSolPct: pctDelta(a.avgOverallV2, baseline.avgOverallV2),
    totalTokensDeltaVsSolPct: pctDelta(a.avgTotalTokens, baseline.avgTotalTokens),
    uncachedInputDeltaVsSolPct: pctDelta(a.avgUncachedInputTokens, baseline.avgUncachedInputTokens),
    outputTokensDeltaVsSolPct: pctDelta(a.avgOutputTokens, baseline.avgOutputTokens),
    genDurationDeltaVsSolPct: pctDelta(a.avgGenDurationMs, baseline.avgGenDurationMs),
  }));

  const sumHeaders = Object.keys(summaryRows[0] ?? {});
  const summaryCsv = [sumHeaders.join(","), ...summaryRows.map((r) => sumHeaders.map((h) => csvEscape((r as Record<string, unknown>)[h])).join(","))].join("\n");
  writeFileSync(path.join(OUT_ROOT, "telemetry", "summary.csv"), summaryCsv, "utf8");

  // Evaluator usage totals (strictly separated from writer consumption)
  const callsPath = path.join(OUT_ROOT, "telemetry", "calls.jsonl");
  const allCalls: AiUsageEvent[] = existsSync(callsPath)
    ? readFileSync(callsPath, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l) as AiUsageEvent)
    : [];
  const evalCalls = allCalls.filter((c) => c.operationType !== "resume_generation");
  const writerCalls = allCalls.filter((c) => c.operationType === "resume_generation");

  // Determine winners across the 5 Phase 8 dimensions
  const bestQuality = [...agg].sort((a, b) => (b.avgHmScore ?? -1) - (a.avgHmScore ?? -1) || (a.avgBlindRank ?? 99) - (b.avgBlindRank ?? 99))[0];
  const bestSpeed = [...agg].sort((a, b) => (a.avgGenDurationMs ?? Infinity) - (b.avgGenDurationMs ?? Infinity))[0];
  const bestTokenEff = [...agg].sort((a, b) => (a.avgTotalTokens ?? Infinity) - (b.avgTotalTokens ?? Infinity))[0];
  const subMeasurable = agg.every((a) => a.totalFiveHourDeltaPct !== null || a.totalWeeklyDeltaPct !== null);
  const bestSubEff = subMeasurable
    ? [...agg].sort((a, b) => ((a.totalFiveHourDeltaPct ?? 999) + (a.totalWeeklyDeltaPct ?? 999)) - ((b.totalFiveHourDeltaPct ?? 999) + (b.totalWeeklyDeltaPct ?? 999)))[0]
    : null;
  // Quality-efficiency balance: highest HM score per 10k uncached+output tokens & low latency without blocking guard issues
  const balanceScore = (a: (typeof agg)[number]) => {
    if (a.avgHmScore === null || a.avgTotalTokens === null || a.avgGenDurationMs === null) return -1;
    const guardPenalty = a.totalFactGuardBlocking * 5;
    return (a.avgHmScore - guardPenalty) / (Math.log10(Math.max(1000, a.avgTotalTokens)) * Math.sqrt(Math.max(1, a.avgGenDurationMs / 1000)));
  };
  const bestBalance = [...agg].sort((a, b) => balanceScore(b) - balanceScore(a))[0];

  // Write manifest.json
  writeJson(path.join(OUT_ROOT, "manifest.json"), {
    benchmarkId: snapshot.benchmarkId,
    generatedAt: new Date().toISOString(),
    gitCommit: snapshot.gitCommit,
    gitBranch: snapshot.gitBranch,
    codexCliVersion: snapshot.codexCliVersion,
    pipelineVersion: snapshot.pipelineVersion,
    promptVersions: snapshot.promptVersions,
    productionFlags: snapshot.productionFlags,
    inputHashes: {
      rawEvidence: snapshot.rawEvidenceHash,
      eligibleEvidence: snapshot.eligibleEvidenceHash,
      prompts: snapshot.promptHashes,
      jobs: Object.fromEntries(SELECTED_JOBS.map((j) => [j.slug, snapshot.jobs[j.slug].hash])),
    },
    executionOrder: EXECUTION_ORDER,
    evaluatorConfig: EVALUATOR_SPEC,
    counts: { writerCalls: writerCalls.length, evaluatorCalls: evalCalls.length, totalCalls: allCalls.length },
  });

  // Write BENCHMARK_REPORT.md
  const md: string[] = [
    `# ProRez — Astra vs Sol Model Benchmark Report`,
    ``,
    `- **Benchmark ID:** \`${snapshot.benchmarkId}\``,
    `- **Git Commit / Branch:** \`${snapshot.gitCommit.slice(0, 12)}\` (\`${snapshot.gitBranch}\`)`,
    `- **Codex CLI Version:** \`${snapshot.codexCliVersion}\``,
    `- **Active Production Pipeline:** \`${snapshot.pipelineVersion}\` (\`${snapshot.promptVersions.writer}\`, structured evidence, expanded eligibility: ${snapshot.eligibilityInventory.eligible} eligible units, \`PROREZ_INTEL_CORRECTIVE_PASSES=0\`, template \`${snapshot.format.template}\`, compact projects \`${snapshot.format.compactProjects}\`)`,
    `- **Production Default Unchanged:** \`gpt-6.2-sol\` (\`medium\`)`,
    `- **Blind Evaluator (Constant):** \`${EVALUATOR_SPEC.model}\` (\`${EVALUATOR_SPEC.effort}\`), rubrics \`${snapshot.promptVersions.atsContext}\`, \`${snapshot.promptVersions.qualificationRubric}\`, \`${snapshot.promptVersions.hiringReview}\``,
    ``,
    `## 1. Benchmark Jobs`,
    ``,
    `| Slug | Employer | Position | Job ID | Posting Hash | Rationale |`,
    `|---|---|---|---|---|---|`,
    ...SELECTED_JOBS.map((j) => {
      const info = snapshot.jobs[j.slug];
      return `| \`${j.slug}\` | ${info.company} | ${info.title} | \`${info.id}\` | \`${info.hash.slice(0, 12)}\` | ${info.rationale} |`;
    }),
    ``,
    `## 2. Aggregated Results per Model Configuration (Writer Stage Only)`,
    ``,
    `| Configuration | Success | Avg Det ATS | Avg Qual v3 (prov.) | Avg Blind HM | HM Δ vs Sol | Avg Overall v2 | Avg Blind Rank (1=best) | Fact Guard Blocks | Avg Input Tok | Avg Cached Tok | Avg Uncached Tok | Avg Output Tok | Avg Reasoning Tok | Avg Total Tok | Tokens Δ vs Sol | Avg Gen Time (s) | Speed Δ vs Sol | 5h Allowance Δ | Weekly Allowance Δ |`,
    `|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|`,
    ...summaryRows.map((s) => `| **${s.label}** | ${s.runsSucceeded}/${s.runsTotal} | ${fmtNum(s.avgDetAts, 1)} | ${fmtNum(s.avgQualV3, 1)} | ${fmtNum(s.avgHmScore, 1)} | ${s.hmDeltaVsSolPct} | ${fmtNum(s.avgOverallV2, 1)} | ${fmtNum(s.avgBlindRank, 2)} | ${s.totalFactGuardBlocking} | ${fmtNum(s.avgInputTokens)} | ${fmtNum(s.avgCachedInputTokens)} | ${fmtNum(s.avgUncachedInputTokens)} | ${fmtNum(s.avgOutputTokens)} | ${fmtNum(s.avgReasoningTokens)} | ${fmtNum(s.avgTotalTokens)} | ${s.totalTokensDeltaVsSolPct} | ${fmtNum(s.avgGenDurationMs !== null ? s.avgGenDurationMs / 1000 : null, 1)} | ${s.genDurationDeltaVsSolPct} | ${s.totalFiveHourDeltaPct !== null ? `${s.totalFiveHourDeltaPct >= 0 ? "+" : ""}${s.totalFiveHourDeltaPct}%` : "unavailable"} | ${s.totalWeeklyDeltaPct !== null ? `${s.totalWeeklyDeltaPct >= 0 ? "+" : ""}${s.totalWeeklyDeltaPct}%` : "unavailable"} |`),
    ``,
    `## 3. Individual Results (All 9 Runs, Counterbalanced Execution Order)`,
    ``,
    `| Seq | Job | Configuration | Reported Model | Anon ID | Det ATS | Qual v3 | Blind HM | Overall v2 | Verdict | Rank | Guard Blocks | Writing Q | Input | Cached | Uncached | Output | Reasoning | Total Tok | Gen (s) | Eval (s) | E2E (s) | 5h Δ | Wk Δ | Pages / Fill | PDF |`,
    `|---:|---|---|---|---|---:|---:|---:|---:|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---|---|`,
    ...runRows.map((r) => `| ${r.seq} | \`${r.jobSlug}\` | ${MODELS[r.modelKey].label} | \`${r.reportedModel ?? "n/a"}\` | \`${r.anonId}\` | ${fmtNum(r.detAtsScore)} | ${fmtNum(r.qualV3Score)} | ${fmtNum(r.hmScore)} | ${fmtNum(r.overallV2Score)} | ${r.hmVerdict ?? "n/a"} | ${r.blindRank ?? "n/a"} | ${r.factGuardBlocking} | ${fmtNum(r.writingQualityScore)} | ${fmtNum(r.inputTokens)} | ${fmtNum(r.cachedInputTokens)} | ${fmtNum(r.uncachedInputTokens)} | ${fmtNum(r.outputTokens)} | ${fmtNum(r.reasoningOutputTokens)} | ${fmtNum(r.totalReportedTokens)} | ${fmtNum(r.genDurationMs / 1000, 1)} | ${fmtNum(r.evalDurationMs !== null ? r.evalDurationMs / 1000 : null, 1)} | ${fmtNum(r.endToEndDurationMs / 1000, 1)} | ${r.fiveHourDeltaPct !== null ? `${r.fiveHourDeltaPct >= 0 ? "+" : ""}${r.fiveHourDeltaPct}%` : "n/a"} | ${r.weeklyDeltaPct !== null ? `${r.weeklyDeltaPct >= 0 ? "+" : ""}${r.weeklyDeltaPct}%` : "n/a"} | ${r.pdfPages ?? "n/a"}p / ${r.pdfFill !== null ? `${Math.round(r.pdfFill * 100)}%` : "n/a"} | ${r.pdfValid ? "valid" : "INVALID"} (\`${r.pdfRelPath ?? "none"}\`) |`),
    ``,
    `## 4. Per-Job Blind Within-Job Rankings`,
    ``,
  ];

  for (const j of SELECTED_JOBS) {
    const cmp = comparisons.get(j.slug);
    md.push(`### ${j.label} — ${snapshot.jobs[j.slug].company} (${snapshot.jobs[j.slug].title})`);
    if (!cmp) {
      md.push(`_Comparison unavailable._\n`);
      continue;
    }
    md.push(``);
    md.push(cmp.comparisonSummary);
    md.push(``);
    for (const item of [...cmp.ranking].sort((a, b) => a.rank - b.rank)) {
      const mk = (Object.entries(ANON_MAPPING[j.slug]).find(([, id]) => id === item.anonId)?.[0] ?? "unknown") as ModelConfigSpec["key"];
      const ev = evalByAnon.get(item.anonId);
      md.push(`- **#${item.rank} — \`${item.anonId}\` (${MODELS[mk]?.label ?? mk})** [HM ${ev?.hiringManagerScore ?? "n/a"}, Qual v3 ${ev?.qualificationMatchScore ?? "n/a"}, Guard blocks ${ev?.factGuardBlocking ?? "n/a"}]: ${item.rationale}`);
    }
    md.push(``);
  }

  md.push(
    `## 5. Best Configuration by Dimension`,
    ``,
    `1. **Overall quality:** **${bestQuality.label}** (avg Blind HM ${fmtNum(bestQuality.avgHmScore, 1)}, avg blind rank ${fmtNum(bestQuality.avgBlindRank, 2)}, total fact-guard blocks ${bestQuality.totalFactGuardBlocking}).`,
    `2. **Generation speed:** **${bestSpeed.label}** (avg generation ${fmtNum(bestSpeed.avgGenDurationMs !== null ? bestSpeed.avgGenDurationMs / 1000 : null, 1)}s, ${pctDelta(bestSpeed.avgGenDurationMs, baseline.avgGenDurationMs)} vs Sol Medium).`,
    `3. **Token efficiency:** **${bestTokenEff.label}** (avg total tokens ${fmtNum(bestTokenEff.avgTotalTokens)}, ${pctDelta(bestTokenEff.avgTotalTokens, baseline.avgTotalTokens)} vs Sol Medium).`,
    `4. **Subscription efficiency:** ${bestSubEff ? `**${bestSubEff.label}** (observed 5h Δ ${bestSubEff.totalFiveHourDeltaPct ?? "n/a"}%, weekly Δ ${bestSubEff.totalWeeklyDeltaPct ?? "n/a"}% from Codex session rollout telemetry; note integer-percent granularity).` : `Unavailable / inconclusive (allowance percentages did not expose sufficient granularity).`}`,
    `5. **Best quality–efficiency balance:** **${bestBalance.label}** (avg Blind HM ${fmtNum(bestBalance.avgHmScore, 1)}, avg generation ${fmtNum(bestBalance.avgGenDurationMs !== null ? bestBalance.avgGenDurationMs / 1000 : null, 1)}s, avg total tokens ${fmtNum(bestBalance.avgTotalTokens)}).`,
    ``,
    `## 6. Evaluator Telemetry (Separated from Writer Stage)`,
    ``,
    `- **Evaluator calls:** ${evalCalls.length} (${evalCalls.filter((c) => c.operationType === "job_requirement_extraction").length} ATS context, ${evalCalls.filter((c) => c.operationType === "hiring_manager_critique").length} HM reviews, ${evalCalls.filter((c) => c.operationType === "benchmark_evaluation").length} within-job rankings).`,
    `- **Evaluator total input tokens:** ${evalCalls.reduce((s, c) => s + (c.inputTokens ?? 0), 0).toLocaleString("en-US")} (cached: ${evalCalls.reduce((s, c) => s + (c.cachedInputTokens ?? 0), 0).toLocaleString("en-US")}).`,
    `- **Evaluator total output tokens:** ${evalCalls.reduce((s, c) => s + (c.outputTokens ?? 0), 0).toLocaleString("en-US")} (reasoning: ${evalCalls.reduce((s, c) => s + (c.reasoningOutputTokens ?? 0), 0).toLocaleString("en-US")}).`,
    ``,
    `## 7. Methodology Disclosures & Limitations`,
    ``,
    `- **Small sample size ($n = 3$ jobs):** Results are comparative diagnostic signals, not statistically significant proof of superiority or verified employer hiring probabilities.`,
    `- **Evaluator bias:** All nine résumés were evaluated blindly by \`${EVALUATOR_SPEC.model}\` (\`${EVALUATOR_SPEC.effort}\`). Using Sol as the fixed evaluator ensures consistency across arms, but self-preference bias toward Sol-style phrasing cannot be ruled out without human owner blind review of the anonymized PDFs under \`anonymized/\`.`,
    `- **Provider-level prompt caching:** Prompt caching was intentionally left enabled and observed directly (\`cachedInputTokens\` / \`uncachedInputTokens\`). Counterbalanced ordering reduces systematic order bias, but warm cache hits still affect latency and uncached input counts across sequential runs.`,
    `- **Subscription allowance granularity:** Codex CLI local session rollout telemetry reports 5-hour (\`window_minutes: 300\`) and weekly (\`window_minutes: 10080\`) \`used_percent\` as whole integers. Small per-call increments (<1%) can round to 0% on individual calls and jump by 1% on a later call; no synthetic token-to-allowance conversion formula was invented.`,
    `- **Token accounting verified:** Verified against Codex CLI \`0.177.4\` rollout telemetry (\`last_usage_includes_reasoning: true\`). \`input_tokens\` includes \`cached_input_tokens\`, \`output_tokens\` includes \`reasoning_output_tokens\`, and \`total_tokens = input_tokens + output_tokens\` with zero double-counting.`,
    ``,
  );

  writeFileSync(path.join(OUT_ROOT, "BENCHMARK_REPORT.md"), md.join("\n"), "utf8");
  console.log(`Report written to ${path.join(OUT_ROOT, "BENCHMARK_REPORT.md")}`);
}

// ---------------------------------------------------------------------------
// Composition v2.1 live validation (owner-approved 2026-12-13: at most 3 Astra Medium writer calls)
// ---------------------------------------------------------------------------
const LIVE_JOBS: readonly JobSlug[] = ["backend", "ml-data", "embedded"];
const LIVE_TEMPLATE = "jakes" as const;

async function compositionLive(): Promise<void> {
  if (process.env.PROREZ_COMPOSITION_LIVE_APPROVED !== "3") throw new Error("Refused: set PROREZ_COMPOSITION_LIVE_APPROVED=3 (owner approval for at most 3 writer calls).");
  const liveRoot = path.join(OUT_ROOT, "composition-v2.1");
  const callsPath = path.join(liveRoot, "telemetry", "calls.jsonl");
  const snapshot = readSnapshot(path.join(OUT_ROOT, "inputs", "snapshot.json"));
  const format: FormatSettings = { ...snapshot.format, template: LIVE_TEMPLATE };
  const evidence = snapshot.eligibleEvidence;
  const renderer = await createChromiumRenderer();
  const rf = async (): Promise<PdfRenderer> => ({ render: (h) => renderer.render(h), measure: renderer.measure ? (h) => renderer.measure!(h) : undefined, close: async () => undefined });
  const spec = MODELS["astra-medium"];
  let callsMade = 0;
  const rows: Record<string, unknown>[] = [];
  try {
    for (const slug of LIVE_JOBS) {
      const job = readJson<JobContext>(path.join(OUT_ROOT, "inputs", `${slug}-job.json`));
      const ats = readJson<AtsContext>(path.join(OUT_ROOT, "evaluations", `${slug}-ats-context.json`));
      const interp = interpretJob(job);
      const vctx = valueContext([job.title, job.description, ...job.responsibilities, ...job.qualifications].join("\n"), evidence.experiences.flatMap((x) => x.technologies), interp.concepts);
      const outDir = path.join(liveRoot, slug);
      mkdirSync(outDir, { recursive: true });
      const recordPath = path.join(outDir, "live.record.json");
      const runId = `comp21-${slug}-astra-medium`;

      // --- New generation (one writer call; a repair call is refused so the approved cap of 3 holds) ---
      let rec = existsSync(recordPath) ? readJson<Record<string, unknown>>(recordPath) : null;
      if (!rec || rec.ok !== true) {
        if (callsMade >= 3) throw new Error("Call cap reached");
        let lastEvent: AiUsageEvent | null = null;
        const limitsBefore = latestKnownRateLimits();
        const inner = makeBenchProvider({ model: spec.model, effort: spec.effort }, {
          runId, benchmarkId: "composition-v2.1-2026-12-13", operationType: "resume_generation", jobId: job.id,
          pipelineVersion: snapshot.pipelineVersion, promptVersion: `${FRESH_PROMPT_VERSION_V2}+${STRUCTURE_PROMPT_VERSION}`, rateLimitsBefore: limitsBefore,
        }, callsPath, (ev) => { lastEvent = ev; });
        let calls = 0;
        const provider: StudioProvider = {
          ...inner,
          generate: async (req) => {
            if (calls >= 1) return { ok: false, error: "repair call refused: live validation is capped at one writer call per job", usage: { provider: "codex", model: spec.model, inputTokens: 0, outputTokens: 0 } as never };
            calls++; callsMade++;
            return inner.generate(req);
          },
        };
        const choice: ModelChoice = modelFor("professional", intelConfigFromEnv(), "generate", { model: spec.model, effort: spec.effort });
        console.log(`[live ${callsMade + 1}/3] ${slug}: ${choice.model} / ${choice.effort}, composition structure-v2 (${COMPOSITION_V2_VERSION}), prompt +${STRUCTURE_PROMPT_VERSION}, template ${LIVE_TEMPLATE}`);
        const t0 = Date.now();
        const res = await runFreshGeneration({
          evidence, job, mode: "professional", choice, makeProvider: () => provider, template: format, pageLimit: 1, renderer: rf,
          fill: snapshot.fillConfig, atsContext: null, direct: directSwitches("v2", { atsGuidance: true }),
          composition: "structure-v2", structurePrompt: true,
        });
        const wallMs = Date.now() - t0;
        const ev = lastEvent as AiUsageEvent | null;
        rec = {
          ok: res.ok, error: res.ok ? null : res.error, runId, job: slug, requestedModel: spec.model, requestedEffort: spec.effort,
          choice: { model: choice.model, effort: choice.effort }, reportedModel: ev?.reportedModel ?? null, modelVerified: ev?.modelVerified ?? false,
          wallMs, providerDurationMs: ev?.providerDurationMs ?? null, writerCalls: calls,
          inputTokens: ev?.inputTokens ?? null, cachedInputTokens: ev?.cachedInputTokens ?? null, outputTokens: ev?.outputTokens ?? null,
          reasoningOutputTokens: ev?.reasoningOutputTokens ?? null, totalReportedTokens: ev?.totalReportedTokens ?? null,
          rateLimitsBefore: limitsBefore, rateLimitsAfter: ev?.subscriptionLimits?.after ?? null,
          promptVersion: res.ok ? res.promptVersion : null, compositionVersion: res.ok ? res.compositionVersion ?? null : null,
        };
        if (res.ok) {
          writeJson(path.join(outDir, "live.content.json"), res.content);
          writeJson(path.join(outDir, "live.composition.json"), { structure: res.structure ?? null, reserves: res.reserves ?? [] });
          writeFileSync(path.join(outDir, "live.pdf"), await renderResumePdf(res.content, format, renderer, job.company));
        }
        writeJson(recordPath, rec);
        if (!res.ok) { console.log(`  failed: ${res.error}`); continue; }
      } else console.log(`[live] ${slug}: already complete (0 calls)`);

      // --- Baselines (0 calls): the original Astra Medium output, kept as-is and re-rendered in the live template ---
      const baseContent = readJson<ResumeContent>(path.join(OUT_ROOT, "results", slug, `${spec.fileStem}.content.json`));
      const origPdf = path.join(OUT_ROOT, "results", slug, `${spec.fileStem}.pdf`);
      if (existsSync(origPdf) && !existsSync(path.join(outDir, "baseline.original-classic.pdf"))) copyFileSync(origPdf, path.join(outDir, "baseline.original-classic.pdf"));
      writeFileSync(path.join(outDir, `baseline.${LIVE_TEMPLATE}.pdf`), await renderResumePdf(baseContent, format, renderer, job.company));

      // --- Deterministic evaluation of both (0 calls) ---
      const liveContent = readJson<ResumeContent>(path.join(outDir, "live.content.json"));
      const comp = readJson<{ structure: CompositionV2Report | null; reserves: unknown[] }>(path.join(outDir, "live.composition.json"));
      const assess = async (c: ResumeContent) => {
        const m = await measurePages(c, format, rf, job.company);
        const lay = layoutMetrics(c, format, m.basis === "measured" ? m.pages : null, m.layout, { ...snapshot.fillConfig } as never);
        const rep = atsReportV3({ content: c, documentHash: contentHash(c), job, evidence, file: m.rendered?.measurement ?? null }, ats);
        const reqs = "contextual" in rep ? rep.contextual.requirements : [];
        const bullets = c.entries.flatMap((e) => e.bullets);
        const vals = bullets.map((b) => bulletValue(b.text, vctx));
        let pairs = 0;
        for (let a = 0; a < bullets.length; a++) for (let b = a + 1; b < bullets.length; b++) if (redundant(bullets[a], bullets[b])) pairs++;
        const guard = guardResume(c, evidence);
        const words = bullets.map((b) => b.text.split(/\s+/).length);
        return {
          pages: m.pages, fill: Math.round(lay.targetFill * 1000) / 1000, qualification: rep.qualification.score,
          requirementsShown: reqs.filter((r) => "assessment" in r && (r.assessment === "demonstrated" || r.assessment === "partial")).length, requirements: reqs.length,
          guardBlocking: blocking(guard).length, guardWarnings: guard.filter((g) => g.severity === "warning").length,
          experience: c.entries.filter((e) => e.section === "experience").map((e) => e.bullets.length),
          projects: c.entries.filter((e) => e.section === "projects").map((e) => e.bullets.length),
          bullets: bullets.length, metricBullets: vals.filter((v) => v.metric).length, mechanismBullets: vals.filter((v) => v.mechanism).length,
          value: Math.round(vals.reduce((s2, v) => s2 + v.value, 0) * 10) / 10, meanValue: Math.round((vals.reduce((s2, v) => s2 + v.value, 0) / Math.max(1, vals.length)) * 100) / 100,
          meanWords: Math.round((words.reduce((a, b) => a + b, 0) / Math.max(1, words.length)) * 10) / 10, maxWords: Math.max(0, ...words),
          redundantPairs: pairs, sources: new Set(bullets.flatMap((b) => b.sourceIds)).size,
        };
      };
      const row = { job: slug, record: rec, baseline: await assess(baseContent), live: await assess(liveContent),
        profile: comp.structure?.profile ?? null, preferred: comp.structure?.preferred ?? null, soft: comp.structure?.soft ?? [], actions: comp.structure?.actions ?? [], reserves: comp.reserves.length };
      rows.push(row);
      console.log(`  ${slug}: baseline qual ${row.baseline.qualification} fill ${row.baseline.fill} | live qual ${row.live.qualification} fill ${row.live.fill} exp ${JSON.stringify(row.live.experience)} proj ${JSON.stringify(row.live.projects)} profile ${row.profile?.id}`);

      // --- Blind packet: two unlabelled texts per job; the mapping is written to a separate file ---
      const blindDir = path.join(liveRoot, "blind");
      mkdirSync(blindDir, { recursive: true });
      const mapPath = path.join(blindDir, "mapping.json");
      const mapping = existsSync(mapPath) ? readJson<Record<string, { X: string; Y: string }>>(mapPath) : {};
      if (!mapping[slug]) {
        const liveIsX = createHash("sha256").update(`${slug}:${Date.now()}:${Math.random()}`).digest()[0] % 2 === 0;
        mapping[slug] = liveIsX ? { X: "live", Y: "baseline" } : { X: "baseline", Y: "live" };
        writeJson(mapPath, mapping);
        writeFileSync(path.join(blindDir, `${slug}-X.txt`), resumeText(liveIsX ? liveContent : baseContent), "utf8");
        writeFileSync(path.join(blindDir, `${slug}-Y.txt`), resumeText(liveIsX ? baseContent : liveContent), "utf8");
      }
    }
  } finally {
    await renderer.close();
  }
  writeJson(path.join(liveRoot, "summary.json"), { callsMadeThisInvocation: callsMade, template: LIVE_TEMPLATE, rows });
  console.log(`writer calls made in this invocation: ${callsMade}`);
}

async function main() {
  const cmd = process.argv[2] ?? "all";
  if (cmd === "composition-live") { await compositionLive(); return; }
  if (cmd === "freeze") { await freeze(); return; }
  if (cmd === "generate") { await generate(); return; }
  if (cmd === "evaluate") { await evaluate(); return; }
  if (cmd === "report") { report(); return; }
  if (cmd === "all") {
    await freeze();
    await generate();
    await evaluate();
    report();
    return;
  }
  throw new Error(`Unknown subcommand "${cmd}". Use: freeze | generate | evaluate | report | all`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
