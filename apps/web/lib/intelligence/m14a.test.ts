import { describe, expect, it } from "vitest";
import { cacheKey, providerTag } from "./cache";
import { HIRING_CATEGORIES, HIRING_RUBRIC, INTEL_SCHEMA_VERSION, LETTER_CATEGORIES, LETTER_RUBRIC, PROMPT_VERSIONS, intelConfigFromEnv, modeLabel, modelFor, operationModels, type ModelChoice } from "./config";
import { toIntelUsage } from "./pipeline";
import { codexArgs, codexProvider, studioAiConfigFromEnv, type CodexRunner, type Usage } from "../studio/providers";
import { PROVIDER_LABEL, formatModelAttribution } from "../studio/provider-meta";
import type { LetterIntelResult, ResumeIntelResult } from "./pipeline";
import { diagnoseStaleness, letterIntelView, resumeIntelView } from "./service";
import { compareResumeReviews } from "./compare";
import { atsCompatibility } from "./ats-engine";
import { layoutMetrics } from "./review";
import { contentHash, type LetterContent, type ResumeContent } from "../studio/content";
import { defaultFormat, formatKey } from "../studio/format";
import { baseResume, type Evidence } from "../studio/master";
import type { JobContext } from "../studio/proposals";
import { INTEL_LETTER_CONTRACT, INTEL_REVIEW_CONTRACT, STUDIO_TASK_PROTOCOL, intelTaskContract, isTaskProtocolCompatible } from "../studio/protocol";

const MODEL: ModelChoice = { provider: "codex", model: "gpt-6.2-sol", effort: "medium", label: "gpt-6.2-sol (medium)" };

function sampleEvidence(): Evidence {
  return {
    hash: "ev-hash-1",
    header: { name: "Sam Rivera", email: "sam@example.com", phone: "+1 403 555 0100", location: "Calgary, AB", links: [] },
    experiences: [{
      id: "00000000-0000-0000-0000-000000000010",
      kind: "employment",
      title: "Software Developer Intern",
      organization: "Northwind Energy",
      role: "Software Developer Intern",
      location: "Calgary, AB",
      startDate: new Date("2025-05-01T00:00:00Z"),
      endDate: new Date("2025-08-31T00:00:00Z"),
      current: false,
      technologies: ["Python", "PostgreSQL"],
      accomplishments: [{ id: "acc-1", text: "Cut report generation time from 2 minutes to 15 seconds by rewriting Python ETL jobs", verification: "verified", metrics: [] }],
    }],
    projects: [],
    awards: [],
    certifications: [],
    summary: "",
    skills: [{ id: "python", name: "Python", category: "languages", verification: "user_confirmed", proficiency: 4, years: 2 }],
    letterPreferences: {},
    resumePreferences: { summaryMode: "auto", summaryText: "", emphasis: "balanced" },
    customSections: [],
  } as unknown as Evidence;
}

function sampleJob(): JobContext {
  return {
    id: "job-1",
    title: "Data Engineering Intern",
    company: "Acme Analytics",
    description: "Requirements: Python and PostgreSQL experience.",
    responsibilities: ["Build ETL pipelines"],
    qualifications: ["Python", "PostgreSQL"],
    postingUrl: "https://example.com/jobs/1",
    hash: "job-hash-1",
    locations: "Calgary, AB",
  };
}

function makeResumeReview(opts: {
  userId: string;
  resume: ResumeContent;
  resumeId: string;
  job: JobContext;
  evidence: Evidence;
  template: string;
  hiringScore?: number;
  prompt?: string;
  rubricId?: string;
  contract?: string;
  createdAt?: string;
  forceCacheKey?: string;
}): ResumeIntelResult & { cacheKey: string; contract?: string } {
  const documentHash = contentHash(opts.resume);
  const ats = atsCompatibility({ content: opts.resume, documentHash, job: opts.job, evidence: opts.evidence, file: null });
  const fmt = defaultFormat(opts.template.split(":")[0] as "jakes" | "classic" | "modern");
  const layout = layoutMetrics(opts.resume, fmt, 1);
  const key = opts.forceCacheKey ?? cacheKey({
    userId: opts.userId,
    kind: "review",
    documentHash,
    jobHash: opts.job.hash,
    evidenceHash: opts.evidence.hash,
    template: opts.template,
    pageTarget: opts.resume.pageLimit,
    model: MODEL,
    atsContextKey: null,
  });
  const usage: ResumeIntelResult["usage"] = {
    provider: "codex",
    model: "gpt-6.2-sol",
    effort: "medium",
    mode: "professional",
    inputTokens: 100,
    cachedInputTokens: 0,
    outputTokens: 50,
    reasoningTokens: 0,
    durationMs: 50,
    calls: 1,
    retries: 0,
    costUsd: 0,
    costNote: "unit-fixture",
    cache: "miss",
  };
  return {
    createdAt: opts.createdAt ?? "2026-12-05T03:40:00.000Z",
    model: MODEL,
    versions: {
      document: opts.resumeId,
      documentHash,
      job: opts.job.hash,
      evidence: opts.evidence.hash,
      template: opts.template,
      prompt: opts.prompt ?? PROMPT_VERSIONS.hiringReview,
      pageTarget: opts.resume.pageLimit,
    },
    interpretation: { roleFamily: "data", seniority: "intern", hash: opts.job.hash },
    ats,
    hiring: {
      score: opts.hiringScore ?? 80,
      rubric: { id: opts.rubricId ?? HIRING_RUBRIC.id, version: HIRING_RUBRIC.version },
      categories: Object.fromEntries(HIRING_CATEGORIES.map((k) => [k, { label: HIRING_RUBRIC.labels[k], weight: HIRING_RUBRIC.weights[k], level: 4, score: 80, rationale: "Solid.", locators: [] }])) as unknown as ResumeIntelResult["hiring"]["categories"],
      assessment: "Strong engineering resume.",
      strengths: [{ point: "Concrete Python ETL speedup", locators: [] }],
      weaknesses: [],
      underrepresented: [],
      prioritization: [],
      writing: [],
      technical: [],
      visualBasis: "layout_metrics_measured",
      uncertainty: "Unit fixture.",
    },
    layout,
    recommendations: [],
    dropped: [],
    usage,
    cacheKey: key,
    ...(opts.contract ? { contract: opts.contract } : {}),
  };
}

function makeLetterReview(opts: {
  userId: string;
  letter: LetterContent;
  letterId: string;
  resumeId: string | null;
  resumeHash: string | null;
  job: JobContext;
  evidence: Evidence;
  template: string;
  score?: number;
  prompt?: string;
  rubricId?: string;
  contract?: string;
}): LetterIntelResult & { cacheKey: string; contract?: string } {
  const documentHash = contentHash(opts.letter);
  const key = cacheKey({
    userId: opts.userId,
    kind: "letter-review",
    documentHash,
    jobHash: opts.job.hash,
    evidenceHash: opts.evidence.hash,
    template: opts.template,
    pageTarget: 1,
    model: MODEL,
    relatedHash: opts.resumeHash,
  });
  return {
    createdAt: "2026-12-05T03:40:00.000Z",
    model: MODEL,
    versions: {
      document: opts.letterId,
      documentHash,
      resume: opts.resumeId,
      job: opts.job.hash,
      evidence: opts.evidence.hash,
      prompt: opts.prompt ?? PROMPT_VERSIONS.letterReview,
    },
    words: 120,
    pages: { count: 1, basis: "measured" },
    checks: [],
    factual: { blocking: 0, warnings: 0 },
    review: {
      score: opts.score ?? 82,
      rubric: { id: opts.rubricId ?? LETTER_RUBRIC.id, version: LETTER_RUBRIC.version },
      categories: Object.fromEntries(LETTER_CATEGORIES.map((k) => [k, { label: LETTER_RUBRIC.labels[k], weight: LETTER_RUBRIC.weights[k], level: 4, score: 80, rationale: "Clear." }])) as unknown as LetterIntelResult["review"]["categories"],
      assessment: "Focused cover letter.",
      issues: [],
      uncertainty: "Unit fixture.",
    },
    recommendations: [],
    dropped: [],
    usage: {
      provider: "codex",
      model: "gpt-6.2-sol",
      effort: "medium",
      mode: "professional",
      inputTokens: 80,
      cachedInputTokens: 0,
      outputTokens: 40,
      reasoningTokens: 0,
      durationMs: 40,
      calls: 1,
      retries: 0,
      costUsd: 0,
      costNote: "unit-fixture",
      cache: "miss",
    },
    cacheKey: key,
    ...(opts.contract ? { contract: opts.contract } : {}),
  };
}

describe("M14A LIVE-01: task protocol compatibility", () => {
  it("stamps protocol bounds and rejects incompatible workers", () => {
    const resumeContract = intelTaskContract("resume");
    expect(resumeContract.minProtocol).toBe(STUDIO_TASK_PROTOCOL);
    expect(resumeContract.maxProtocol).toBe(STUDIO_TASK_PROTOCOL);
    expect(resumeContract.reviewContract).toBe(INTEL_REVIEW_CONTRACT);
    expect(intelTaskContract("cover_letter").reviewContract).toBe(INTEL_LETTER_CONTRACT);

    // Pre-M14 worker (protocol 1) cannot claim a protocol-2 task; protocol-2 worker can.
    expect(isTaskProtocolCompatible(resumeContract, 1)).toBe(false);
    expect(isTaskProtocolCompatible(resumeContract, STUDIO_TASK_PROTOCOL)).toBe(true);
    // Legacy tasks without protocol bounds remain claimable by current workers.
    expect(isTaskProtocolCompatible({ kind: "intel_review" }, STUDIO_TASK_PROTOCOL)).toBe(true);
    // Explicit maxProtocol=1 prevents a protocol-2 worker from claiming an obsolete task.
    expect(isTaskProtocolCompatible({ minProtocol: 1, maxProtocol: 1 }, STUDIO_TASK_PROTOCOL)).toBe(false);
  });
});

describe("M14A LIVE-03 / LIVE-05 / LIVE-06: staleness diagnosis, compatible row selection, and distinct states", () => {
  const userId = "user-1";
  const evidence = sampleEvidence();
  const job = sampleJob();
  const resume = baseResume(evidence, ["python"], 1);
  const letter: LetterContent = {
    kind: "cover_letter",
    header: evidence.header,
    date: "December 5, 2026",
    recipient: { company: "Acme Analytics", lines: [] },
    greeting: "Dear Hiring Team,",
    paragraphs: [{ id: "p-1", text: "I am applying for the Data Engineering Intern role at Acme Analytics.", origin: "manual", sourceIds: [] }],
    closing: "Sincerely,",
    signature: "Sam Rivera",
    tone: "formal",
    length: "standard",
  };

  it("diagnoses legacy pre-M12 worker reviews as incompatible_engine instead of misblaming template (live incident repro)", () => {
    const legacy = makeResumeReview({
      userId, resume, resumeId: "res-1", job, evidence,
      template: "classic", prompt: "hiring-review-v1", rubricId: "hiring-review-v1",
      forceCacheKey: "legacy-pre-m12-key",
    });
    const diag = diagnoseStaleness(legacy, {
      kind: "resume",
      documentHash: contentHash(resume),
      job: job.hash,
      evidence: evidence.hash,
      template: "jakes",
      pageTarget: 1,
    });
    expect(diag.code).toBe("incompatible_engine");
    expect(diag.reason).toMatch(/older review engine|rubric/i);
    expect(diag.detail).toContain("hiring-review-v1");
    expect(diag.detail).toContain(PROMPT_VERSIONS.hiringReview);
  });

  it("diagnoses genuine format, job, evidence, and pageTarget mismatches accurately", () => {
    const base = makeResumeReview({ userId, resume, resumeId: "res-1", job, evidence, template: "jakes", contract: INTEL_REVIEW_CONTRACT });
    expect(diagnoseStaleness(base, { kind: "resume", documentHash: contentHash(resume), job: job.hash, evidence: evidence.hash, template: "modern", pageTarget: 1 }).code).toBe("format_changed");
    expect(diagnoseStaleness(base, { kind: "resume", documentHash: contentHash(resume), job: "job-hash-2", evidence: evidence.hash, template: "jakes", pageTarget: 1 }).code).toBe("job_changed");
    expect(diagnoseStaleness(base, { kind: "resume", documentHash: contentHash(resume), job: job.hash, evidence: "ev-hash-2", template: "jakes", pageTarget: 1 }).code).toBe("evidence_changed");
    expect(diagnoseStaleness(base, { kind: "resume", documentHash: contentHash(resume), job: job.hash, evidence: evidence.hash, template: "jakes", pageTarget: 2 }).code).toBe("page_target_changed");
  });

  it("LIVE-05: selects the newest compatible check row even when a newer incompatible or corrupt row exists", () => {
    const valid = makeResumeReview({
      userId, resume, resumeId: "res-1", job, evidence, template: "jakes", hiringScore: 84, contract: INTEL_REVIEW_CONTRACT,
      createdAt: "2026-12-05T03:00:00.000Z",
    });
    const newerLegacy = makeResumeReview({
      userId, resume, resumeId: "res-1", job, evidence, template: "classic", prompt: "hiring-review-v1", rubricId: "hiring-review-v1",
      forceCacheKey: "legacy-key", createdAt: "2026-12-05T03:40:00.000Z",
    });
    const newerDifferentFormat = makeResumeReview({
      userId, resume, resumeId: "res-1", job, evidence, template: "modern", hiringScore: 70, contract: INTEL_REVIEW_CONTRACT,
      createdAt: "2026-12-05T03:45:00.000Z",
    });

    const view = resumeIntelView({
      resume: { id: "res-1", parentId: null, parsed: resume, version: "1" },
      parentVersion: null,
      evidence,
      job,
      userId,
      format: defaultFormat("jakes"),
      checks: [
        { id: "chk-valid", artifactId: "res-1", provider: providerTag("review", valid.cacheKey), schemaVersion: INTEL_SCHEMA_VERSION, createdAt: new Date("2026-12-05T03:00:00Z"), result: valid },
        { id: "chk-legacy", artifactId: "res-1", provider: providerTag("review", "legacy-key"), schemaVersion: INTEL_SCHEMA_VERSION, createdAt: new Date("2026-12-05T03:40:00Z"), result: newerLegacy },
        { id: "chk-modern", artifactId: "res-1", provider: providerTag("review", newerDifferentFormat.cacheKey), schemaVersion: INTEL_SCHEMA_VERSION, createdAt: new Date("2026-12-05T03:45:00Z"), result: newerDifferentFormat },
        { id: "chk-corrupt", artifactId: "res-1", provider: providerTag("review", "corrupt"), schemaVersion: INTEL_SCHEMA_VERSION, createdAt: new Date("2026-12-05T03:50:00Z"), result: { broken: true } },
      ],
      runs: [],
      exportFile: null,
    });

    expect(view.state).toBe("current");
    expect(view.checkId).toBe("chk-valid");
    expect(view.review?.hiring.score).toBe(84);
    expect(view.overall.score).not.toBeNull();
    expect(view.runIssue).toBeNull();
  });

  it("LIVE-05 (letter): selects the newest compatible cover letter check row over a newer incompatible row", () => {
    const resumeHash = contentHash(resume);
    const valid = makeLetterReview({ userId, letter, letterId: "cl-1", resumeId: "res-1", resumeHash, job, evidence, template: formatKey(defaultFormat("jakes")), score: 86, contract: INTEL_LETTER_CONTRACT });
    const newerWrongResume = makeLetterReview({ userId, letter, letterId: "cl-1", resumeId: "res-old", resumeHash: "other", job, evidence, template: formatKey(defaultFormat("jakes")), score: 50, contract: INTEL_LETTER_CONTRACT });

    const view = letterIntelView({
      format: defaultFormat("jakes"),
      letter: { id: "cl-1", parsed: letter, version: "1" },
      resumeId: "res-1",
      resumeHash,
      evidence,
      job,
      userId,
      checks: [
        { id: "lchk-valid", artifactId: "cl-1", provider: providerTag("letter-review", valid.cacheKey), schemaVersion: INTEL_SCHEMA_VERSION, createdAt: new Date("2026-12-05T03:00:00Z"), result: valid },
        { id: "lchk-old-res", artifactId: "cl-1", provider: providerTag("letter-review", newerWrongResume.cacheKey), schemaVersion: INTEL_SCHEMA_VERSION, createdAt: new Date("2026-12-05T03:30:00Z"), result: newerWrongResume },
      ],
      runs: [],
    });

    expect(view.state).toBe("current");
    expect(view.checkId).toBe("lchk-valid");
    expect(view.review?.review.score).toBe(86);
  });

  it("LIVE-06: exposes distinct queued, running, cancelled, skipped, failed, and missing-result states without fabricating scores", () => {
    const baseInput = {
      resume: { id: "res-1", parentId: null, parsed: resume, version: "1" },
      parentVersion: null,
      evidence,
      job,
      userId,
      format: defaultFormat("jakes"),
      checks: [],
      exportFile: null,
    };

    const queued = resumeIntelView({
      ...baseInput,
      runs: [{ id: "run-q", task: "alignment", status: "queued", payload: { kind: "intel_review", artifactId: "res-1" }, errorMessage: null, createdAt: new Date("2026-12-05T03:00:00Z") }],
    });
    expect(queued.state).toBe("running");
    expect(queued.run?.status).toBe("queued");
    expect(queued.overall.score).toBeNull();

    const running = resumeIntelView({
      ...baseInput,
      runs: [{ id: "run-r", task: "alignment", status: "running", payload: { kind: "intel_review", artifactId: "res-1" }, errorMessage: null, createdAt: new Date("2026-12-05T03:00:00Z") }],
    });
    expect(running.state).toBe("running");
    expect(running.run?.status).toBe("running");

    const cancelled = resumeIntelView({
      ...baseInput,
      runs: [{ id: "run-c", task: "alignment", status: "cancelled", payload: { kind: "intel_review", artifactId: "res-1" }, errorMessage: "Cancelled before it started.", createdAt: new Date("2026-12-05T03:00:00Z") }],
    });
    expect(cancelled.state).toBe("missing");
    expect(cancelled.run?.status).toBe("cancelled");
    expect(cancelled.overall.score).toBeNull();

    const skipped = resumeIntelView({
      ...baseInput,
      runs: [{ id: "run-s", task: "alignment", status: "succeeded", payload: { kind: "intel_review", artifactId: "res-1", auto: true }, result: { skipped: "superseded", supersededBy: "res-2" }, errorMessage: null, createdAt: new Date("2026-12-05T03:00:00Z") }],
    });
    expect(skipped.state).toBe("missing");
    expect(skipped.run?.status).toBe("skipped");
    expect(skipped.run?.skippedReason).toBe("superseded");
    expect(skipped.runIssue).toBeNull();

    const missingResult = resumeIntelView({
      ...baseInput,
      runs: [{ id: "run-m", task: "alignment", status: "succeeded", payload: { kind: "intel_review", artifactId: "res-1" }, result: { checkId: "missing-id" }, errorMessage: null, createdAt: new Date("2026-12-05T03:00:00Z") }],
    });
    expect(missingResult.state).toBe("missing");
    expect(missingResult.run?.status).toBe("succeeded");
    expect(missingResult.runIssue?.code).toBe("missing_result");
    expect(missingResult.overall.score).toBeNull();
  });
});

describe("M17 closure: readiness and layout basis through the real view", () => {
  const userId = "user-1";
  const evidence = sampleEvidence();
  const job = sampleJob();
  const resume = baseResume(evidence, ["python"], 1);
  const tpl = formatKey(defaultFormat("jakes"));
  const reviewRow = (r: ReturnType<typeof makeResumeReview>, id = "chk-1") => ({ id, artifactId: "res-1", provider: providerTag("review", r.cacheKey), schemaVersion: INTEL_SCHEMA_VERSION, createdAt: new Date(r.createdAt), result: r });
  const exportFile = { checks: [{ id: "pdf", label: "PDF text", status: "pass" as const, detail: "" }], pdfText: "x", pages: 1 };

  it("approval and export are recorded but never turn a current review into 'ready to submit' without a reviewer verdict", () => {
    const review = makeResumeReview({ userId, resume, resumeId: "res-1", job, evidence, template: tpl, contract: INTEL_REVIEW_CONTRACT });
    const base = { parentVersion: null, evidence, job, userId, format: defaultFormat("jakes"), checks: [reviewRow(review)], runs: [] };
    const draft = resumeIntelView({ ...base, resume: { id: "res-1", parentId: null, parsed: resume, version: "1" }, exportFile: null });
    const exported = resumeIntelView({ ...base, resume: { id: "res-1", parentId: null, parsed: resume, version: "1", approvedAt: new Date("2026-12-10T07:02:00Z") }, exportFile });
    expect(draft.state).toBe("current");
    expect(draft.readiness.submission).toMatchObject({ approved: false, exported: false, reviewer: null });
    expect(exported.readiness.submission).toMatchObject({ approved: true, exported: true, reviewer: null, status: "checks_only" });
    expect(exported.readiness.submission?.label).not.toMatch(/ready to submit/i);
  });

  it("a stale review leaves the version unassessed even after approval and export", () => {
    const old = makeResumeReview({ userId, resume, resumeId: "res-1", job, evidence, template: tpl, contract: INTEL_REVIEW_CONTRACT, forceCacheKey: "old-key" });
    old.versions.prompt = "hiring-review-v0";
    const view = resumeIntelView({
      resume: { id: "res-1", parentId: null, parsed: resume, version: "1", approvedAt: new Date() }, parentVersion: null, evidence, job, userId,
      format: defaultFormat("jakes"), checks: [reviewRow(old)], runs: [], exportFile,
    });
    expect(view.state).toBe("stale");
    expect(view.readiness.submission).toMatchObject({ status: "stale", approved: true, exported: true });
  });

  it("the version comparison labels the v3 first score as the provisional qualification match, not ATS Compatibility", () => {
    const a = makeResumeReview({ userId, resume, resumeId: "res-1", job, evidence, template: tpl });
    const b = makeResumeReview({ userId, resume, resumeId: "res-2", job, evidence, template: tpl, hiringScore: 82 });
    const input = { baseline: { versionId: "res-1", version: "1", checkId: "c1", result: a }, current: { versionId: "res-2", version: "2", state: "current" as const, result: b }, weights: { ats: 0.4, hiring: 0.6 }, applied: [] };
    const v3 = compareResumeReviews({ ...input, engine: "v3" });
    expect(v3.scores.map((x) => x.label)).toEqual(["Qualification match (provisional)", "Hiring Manager Review", "Overall Resume Score (provisional)"]);
    expect(v3.noiseNote).not.toMatch(/ATS Compatibility/);
    expect(v3.noiseNote).toMatch(/provisional/);
    expect(compareResumeReviews(input).scores[0].label).toBe("ATS Compatibility");
  });

  it("keeps a previous rendered-PDF measurement of the identical document while a reassessment runs", () => {
    const measured = makeResumeReview({ userId, resume, resumeId: "res-1", job, evidence, template: tpl, contract: INTEL_REVIEW_CONTRACT, forceCacheKey: "superseded-key" });
    measured.versions.prompt = "hiring-review-v0"; // incompatible now (e.g. rubric bump), but the same document and format
    measured.layout = { ...measured.layout, pagesBasis: "measured", fillBasis: "measured", fillOfLastPage: 0.94 };
    const running = [{ id: "run-r", task: "alignment", status: "running", payload: { kind: "intel_review", artifactId: "res-1" }, errorMessage: null, createdAt: new Date("2026-12-10T07:00:00Z") }];
    const base = { resume: { id: "res-1", parentId: null, parsed: resume, version: "1" }, parentVersion: null, evidence, job, userId, format: defaultFormat("jakes"), runs: running, exportFile: null };
    const view = resumeIntelView({ ...base, checks: [reviewRow(measured)] });
    expect(view.state).toBe("running");
    expect(view.pages).toMatchObject({ basis: "measured", fillBasis: "measured", fill: 0.94 });
    expect(view.readiness.submission?.status).toBe("assessing");
    // A different document (an edit) is not covered by the old measurement: it stays an estimate until measured.
    const edited = { ...resume, entries: resume.entries.map((e, i) => (i === 0 ? { ...e, bullets: [...e.bullets, { ...e.bullets[0], id: "b-new", text: "Added a new accomplishment after the review." }] } : e)) };
    expect(contentHash(edited)).not.toBe(contentHash(resume));
    const other = resumeIntelView({ ...base, resume: { ...base.resume, parsed: edited }, checks: [reviewRow(measured)] });
    expect(other.pages.fillBasis).toBe("estimated");
  });
});

describe("M14A LIVE-08: honest model attribution, Codex routing, env overrides, cache, and fallback", () => {
  it("never maps codex provider to hardcoded GPT-6 Luna and formats configured vs recorded attribution cleanly", () => {
    expect(PROVIDER_LABEL.codex).toBe("Codex CLI");
    expect(PROVIDER_LABEL.codex).not.toMatch(/luna/i);

    const configured = formatModelAttribution({ provider: "codex", model: "gpt-6.2-sol", effort: "medium" }, "configured");
    expect(configured).toBe("gpt-6.2-sol (medium) · via Codex CLI");
    expect(configured).not.toMatch(/fallback/i);

    const recordedRequested = formatModelAttribution({ provider: "codex", model: "gpt-6.2-sol", effort: "high", modelVerified: false }, "recorded");
    expect(recordedRequested).toBe("gpt-6.2-sol (high) · via Codex CLI · requested");
    expect(recordedRequested).not.toMatch(/fallback/i);

    const recordedVerified = formatModelAttribution({ provider: "gemini", model: "gemini-3.8-flash", modelVerified: true }, "recorded");
    expect(recordedVerified).toBe("gemini-3.8-flash · via Gemini · verified");

    const cached = formatModelAttribution({ provider: "codex", model: "gpt-6.2-sol", effort: "medium", cached: true }, "recorded");
    expect(cached).toContain("cached · no model call");

    const withFallback = formatModelAttribution({
      provider: "codex", model: "gpt-6-luna", effort: "medium", modelVerified: false,
      fallback: { from: "gemini (gemini-3.8-flash)", to: "codex (gpt-6-luna)", reason: "429 quota" },
    }, "recorded");
    expect(withFallback).toContain("fallback from gemini (gemini-3.8-flash) to codex (gpt-6-luna): 429 quota");
  });

  it("honors env overrides per operation across Quick, Professional, and Deep modes", () => {
    const cfg = intelConfigFromEnv({
      PROREZ_INTEL_SOL_MODEL: "gpt-6.2-sol",
      PROREZ_INTEL_WRITER_MODEL: "custom-writer-1",
      PROREZ_INTEL_CRITIC_MODEL: "custom-critic-2",
      PROREZ_INTEL_ATS_MODEL: "custom-ats-3",
      PROREZ_INTEL_QUICK_PROVIDER: "codex",
      PROREZ_INTEL_QUICK_CODEX_MODEL: "gpt-6-luna-fast",
    });
    const pro = operationModels("professional", cfg);
    expect(pro.generate).toMatchObject({ provider: "codex", model: "custom-writer-1", effort: "medium" });
    expect(pro.hiringReview).toMatchObject({ provider: "codex", model: "custom-critic-2", effort: "medium" });
    expect(pro.atsContext).toMatchObject({ provider: "codex", model: "custom-ats-3", effort: "low" }); // OPERATION_POLICY.atsContext
    expect(pro.letterGenerate).toMatchObject({ provider: "codex", model: "custom-writer-1", effort: "medium" });
    expect(pro.letterReview).toMatchObject({ provider: "codex", model: "custom-critic-2", effort: "medium" });

    const deep = operationModels("deep", cfg);
    expect(deep.hiringReview).toMatchObject({ provider: "codex", model: "custom-critic-2", effort: "high" });
    expect(modeLabel("deep", cfg, "hiringReview")).toBe("Deep (custom-critic-2 (high))");

    const quick = operationModels("quick", cfg);
    expect(quick.hiringReview).toMatchObject({ provider: "codex", model: "gpt-6-luna-fast", effort: "low" });
    expect(modeLabel("quick", cfg, "hiringReview")).toBe("Quick (gpt-6-luna-fast (low))");

    // Default Quick uses Gemini router (free tier)
    const defaultQuick = modelFor("quick", intelConfigFromEnv({}), "hiringReview");
    expect(defaultQuick.provider).toBe("auto");
    expect(defaultQuick.effort).toBeNull();
  });

  it("passes exact configured model and reasoning effort to Codex CLI and distinguishes requested vs served model", async () => {
    const cfg = studioAiConfigFromEnv({ PROREZ_CODEX_BIN: process.execPath });
    const proArgs = codexArgs({ codexModel: "gpt-6.2-sol", codexEffort: "medium" }, "/w", "/s.json", "/o.json");
    expect(proArgs).toEqual(expect.arrayContaining(["-m", "gpt-6.2-sol", "-c", `model_reasoning_effort="medium"`]));
    const deepArgs = codexArgs({ codexModel: "gpt-6.2-sol", codexEffort: "high" }, "/w", "/s.json", "/o.json");
    expect(deepArgs).toEqual(expect.arrayContaining(["-m", "gpt-6.2-sol", "-c", `model_reasoning_effort="high"`]));

    const { z } = await import("zod");
    const schema = z.object({ ok: z.boolean() });
    // Unverified (Codex CLI did not emit a model field)
    const unverifiedRun: CodexRunner = async () => ({ ok: true, output: JSON.stringify({ ok: true }), error: null, inputTokens: 10, outputTokens: 5, servedModel: null, aborted: false });
    const r1 = await codexProvider({ ...cfg, codexModel: "gpt-6.2-sol", codexEffort: "medium" }, { run: unverifiedRun }).generate({ system: "s", prompt: "p", schema });
    expect(r1.ok).toBe(true);
    expect(r1.usage).toMatchObject({ provider: "codex", model: "gpt-6.2-sol", requestedModel: "gpt-6.2-sol", servedModel: null, modelVerified: false, effort: "medium" });

    // Verified (Codex CLI emitted servedModel)
    const verifiedRun: CodexRunner = async () => ({ ok: true, output: JSON.stringify({ ok: true }), error: null, inputTokens: 10, outputTokens: 5, servedModel: "gpt-6.2-sol-2026-11", aborted: false });
    const r2 = await codexProvider({ ...cfg, codexModel: "gpt-6.2-sol", codexEffort: "high" }, { run: verifiedRun }).generate({ system: "s", prompt: "p", schema });
    expect(r2.ok).toBe(true);
    expect(r2.usage).toMatchObject({ provider: "codex", model: "gpt-6.2-sol-2026-11", requestedModel: "gpt-6.2-sol", servedModel: "gpt-6.2-sol-2026-11", modelVerified: true, effort: "high" });
  });

  it("toIntelUsage records fallback ONLY when fallback actually occurred", () => {
    const choice: ModelChoice = { provider: "auto", model: "gemini", effort: null, label: "Gemini router (free tier)" };
    const noFallbackUsage: Usage = {
      provider: "gemini", model: "gemini-3.8-flash", requestedModel: "gemini-3.8-flash", servedModel: "gemini-3.8-flash", modelVerified: true,
      inputTokens: 100, outputTokens: 40, costUsd: 0, costNote: "free",
      attempts: [{ provider: "gemini", model: "gemini-3.8-flash", modelVerified: true, inputTokens: 100, outputTokens: 40, costUsd: 0, costNote: "free", ok: true }],
      routing: { selected: "gemini", model: "gemini-3.8-flash", reason: "primary" },
    };
    const u1 = toIntelUsage([noFallbackUsage], choice, "quick", Date.now());
    expect(u1.fallback).toBeUndefined();
    expect(u1.modelVerified).toBe(true);

    const fallbackUsage: Usage = {
      provider: "codex", model: "gpt-6-luna", requestedModel: "gpt-6-luna", modelVerified: false, effort: "medium",
      inputTokens: 100, outputTokens: 40, costUsd: 0, costNote: "plan",
      attempts: [
        { provider: "gemini", model: "gemini-3.8-flash", inputTokens: 0, outputTokens: 0, costUsd: 0, costNote: "", ok: false, failure: "quota" },
        { provider: "codex", model: "gpt-6-luna", effort: "medium", modelVerified: false, inputTokens: 100, outputTokens: 40, costUsd: 0, costNote: "plan", ok: true },
      ],
      routing: { selected: "codex", model: "gpt-6-luna", reason: "fallback", fallbackReason: "Gemini daily quota exhausted" },
    };
    const u2 = toIntelUsage([fallbackUsage], choice, "quick", Date.now());
    expect(u2.fallback).toMatchObject({ from: "gemini (gemini-3.8-flash)", to: "codex (gpt-6-luna)", reason: "Gemini daily quota exhausted" });
    expect(u2.modelVerified).toBe(false);
  });
});
