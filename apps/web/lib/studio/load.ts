/**
 * Read models for the Application Studio pages (owner-scoped, no side effects,
 * no AI calls). Only the selected versions' content is loaded; lists carry
 * metadata only.
 */
import type { CompositionDiagnostics } from "../composition/pipeline";
import { atsVersionFor, latestAtsContext } from "../intelligence/ats-context";
import { reviewEngineFromEnv } from "../intelligence/config";
import { describeFormat, resolveFormat, versionFormat, type FormatPreferences, type FormatSettings } from "./format";
import type { PrismaClient } from "../generated/prisma/client";
import { projectConfigFromEnv } from "../projects/config";
import { aiSpend } from "../projects/usage";
import { analyzeResume } from "../ats/analyze";
import { assessCandidateFit } from "../ats/fit";
import { assessWritingQuality } from "../ats/quality";
import { ALIGNMENT_SCHEMA_VERSION, localAlignment } from "./alignment";
import { ATS_SCHEMA_VERSION, type AtsCheck } from "./ats";
import { resumeContentSchema, resumeText, type LetterContent, type ResumeContent } from "./content";
import { diffResumeVersions } from "./diff";
import { buildImprovements, type ResolvedFix } from "./improvements";
import { loadEvidence } from "./master";
import { RECOMMEND_SCHEMA_VERSION, type AlignmentOutput, type PlanOutput, type Proposal } from "./proposals";
import { REVIEW_PROVIDER, type StoredRecommendations } from "./recommendations";
import { aiUsageToday, geminiConsent, geminiSettings, providerAvailability } from "./ai-status";
import { studioAiConfigFromEnv } from "./providers";
import { TEMPLATE_IDS, TEMPLATES, blocksToHtml, documentTitle, letterBlocks, resumeBlocks, type Block, type TemplateId } from "./render";
import { letterReview, loadJobContext, ownedLetter, ownedResume, resumeReview } from "./service";
import { letterIntelView, resumeIntelView } from "../intelligence/service";
import { letterSettings } from "./letter-settings";
import { letterPackageState } from "./package-readiness";
import type { GenerationIntelMeta } from "../intelligence/tasks";
import { isIntelTag } from "../intelligence/cache";
import { intelConfigFromEnv, modeLabel, QUALITY_MODES, type QualityMode } from "../intelligence/config";
import type { GenerationInputsMeta } from "../intelligence/fresh-generation";
import { contentHash } from "./content";

export interface ResumeGenerationViewMeta {
  operation: "fresh_generate";
  promptVersion?: string;
  strategy: GenerationIntelMeta["strategy"];
  pages: GenerationIntelMeta["pages"];
  correction: GenerationIntelMeta["correction"];
  retention: GenerationIntelMeta["retention"];
  gaps: { requirement: string; note: string }[];
  dropped: number;
  blockingCount: number;
  inputs?: GenerationInputsMeta;
  model: GenerationIntelMeta["model"];
  mode: QualityMode;
  atsNote?: string | null;
  /** M15: which generator produced the version, and the composition diagnostics when composed. */
  composer?: string;
  composition?: CompositionDiagnostics | null;
  createdAt: Date;
}

const VERSION_FIELDS = { id: true, version: true, source: true, baseTemplate: true, parentId: true, approvedAt: true, createdAt: true, contentHash: true, jobDescriptionHash: true } as const;

export async function loadWorkspace(db: PrismaClient, userId: string, jobId: string, select: { resume?: string | null; letter?: string | null } = {}) {
  // Supabase is ~70 ms away, so independent reads run together: everything keyed by the job first, then the
  // selected versions and their checks (two round trips instead of a dozen sequential ones).
  const owned = { application: { jobId, userId }, userId };
  const config = studioAiConfigFromEnv();
  const [job, posting, app, resumeRows, letters, runs, events, exports, spend, evidence] = await Promise.all([
    loadJobContext(db, jobId),
    db.jobPosting.findUnique({ where: { id: jobId }, select: { version: true, postingUrl: true, discoveryStatus: true } }),
    db.application.findFirst({ where: { jobId, userId } }),
    // M20.1F: omit full `content` JSON for up to 40 historical versions; counts are computed in SQL below
    // and only the selected version + its immediate parent load full content.
    db.resumeArtifact.findMany({ where: owned, orderBy: { createdAt: "desc" }, take: 40, select: VERSION_FIELDS }),
    db.coverLetterArtifact.findMany({ where: owned, orderBy: { createdAt: "desc" }, take: 40, select: { ...VERSION_FIELDS, tone: true, wordCount: true } }),
    db.workflowRun.findMany({ where: { ...owned, task: { not: null } }, orderBy: { createdAt: "desc" }, take: 25 }),
    db.applicationEvent.findMany({ where: { application: { jobId, userId } }, orderBy: { occurredAt: "desc" }, take: 50 }),
    db.careerDocumentVersion.findMany({ where: { document: { userId, application: { jobId, userId } } }, orderBy: { createdAt: "desc" }, take: 20, select: { id: true, originalFilename: true, sizeBytes: true, createdAt: true, structuredContent: true, mimeType: true } }),
    aiSpend(db, userId),
    loadEvidence(db, userId),
  ]);
  const consent = geminiConsent(evidence);
  const providers = providerAvailability(config, !!consent);
  if (!job || !posting) return null;
  if (!app) return { job, posting, app: null, providers } as const;
  const resumeId = select.resume && resumeRows.some((r) => r.id === select.resume) ? select.resume : resumeRows[0]?.id;
  const selectedParentId = resumeId ? (resumeRows.find((r) => r.id === resumeId)?.parentId ?? null) : null;
  const letterId = select.letter && letters.some((l) => l.id === select.letter) ? select.letter : letters[0]?.id;
  // Ancestors (parent chain, nearest first): their checks give the stale context after an edit and the
  // baseline for the version comparison (never a current result).
  const ancestry = (list: { id: string; parentId: string | null; version: string }[], id: string | undefined) => {
    const out: { id: string; version: string | null }[] = [];
    let cur = list.find((r) => r.id === id)?.parentId ?? null;
    while (cur && out.length < 8 && !out.some((a) => a.id === cur)) {
      const row = list.find((r) => r.id === cur);
      out.push({ id: cur, version: row?.version ?? null });
      cur = row?.parentId ?? null;
    }
    return out;
  };
  const resumeAncestors = ancestry(resumeRows, resumeId), letterAncestors = ancestry(letters, letterId);
  const resumeIds = resumeRows.map((r) => r.id);
  const [resume, parentResumeRow, resumeCounts, letter, checks, atsContext] = await Promise.all([
    resumeId ? ownedResume(db, userId, resumeId) : null,
    selectedParentId ? db.resumeArtifact.findFirst({ where: { id: selectedParentId, userId }, select: { content: true } }) : null,
    resumeIds.length
      ? db.$queryRaw<{ id: string; entries: number; bullets: number }[]>`
          SELECT r.id,
                 COALESCE(jsonb_array_length(r.content->'entries'), 0)::int AS entries,
                 COALESCE((SELECT sum(jsonb_array_length(e->'bullets')) FROM jsonb_array_elements(COALESCE(r.content->'entries', '[]'::jsonb)) e), 0)::int AS bullets
          FROM resume_artifacts r
          WHERE r.id = ANY(${resumeIds}::text[])
        `.catch(() => [])
      : Promise.resolve([]),
    letterId ? ownedLetter(db, userId, letterId) : null,
    db.documentCheck.findMany({ where: { userId, applicationId: app.id, artifactId: { in: [resumeId, letterId, ...resumeAncestors.map((a) => a.id), ...letterAncestors.map((a) => a.id)].filter((x): x is string => !!x) } } }),
    latestAtsContext(db, { userId, jobHash: job.hash, evidenceHash: evidence.hash, ats: atsVersionFor(reviewEngineFromEnv()) }).catch(() => null),
  ]);
  const countsById = new Map(resumeCounts.map((c) => [c.id, c]));
  const resumes = resumeRows.map((r) => ({ ...r, entries: countsById.get(r.id)?.entries ?? 0, bullets: countsById.get(r.id)?.bullets ?? 0 }));
  // M13D hierarchy: global default → application format → approved version snapshot.
  const prefs = evidence.letterPreferences as FormatPreferences;
  const appFormat = resolveFormat(prefs, app.id);
  const template: TemplateId = appFormat.template;
  const resumeFormat = versionFormat(prefs, app.id, resume), letterFormat = versionFormat(prefs, app.id, letter);
  const previewsFor = (blocks: Block[], title: string, kind: "resume" | "cover_letter", fmt: FormatSettings) =>
    Object.fromEntries(TEMPLATE_IDS.map((t) => [t, blocksToHtml(blocks, { title, kind, format: { ...fmt, template: t }, preview: true })])) as Record<TemplateId, string>;

  const exportCheck = (artifactId: string | undefined) => {
    const c = checks.find((x) => x.kind === "ats" && x.artifactId === artifactId && x.schemaVersion === ATS_SCHEMA_VERSION);
    const r = c?.result as unknown as {
      checks: AtsCheck[]; pages: number; pdfText?: string; pdfRecall?: number; nativeRecall?: number;
      docxRecall?: number; mammothRecall?: number; discrepancies?: string[];
    } | undefined;
    return c && r ? {
      checks: r.checks, pages: r.pages, createdAt: c.createdAt,
      pdfText: r.pdfText, pdfRecall: r.pdfRecall, nativeRecall: r.nativeRecall,
      docxRecall: r.docxRecall, mammothRecall: r.mammothRecall, discrepancies: r.discrepancies,
    } : null;
  };
  const resumeExport = exportCheck(resumeId);
  const letterExport = exportCheck(letterId);
  const jobForLetter = { title: job.title, company: job.company, text: job.description };
  const jobAnalysisInput = { description: job.description, qualifications: job.qualifications, company: job.company, urls: [job.postingUrl] };
  const resumeView = resume ? (() => {
    const atsAnalysis = analyzeResume({
      resume: { content: resume.parsed },
      job: jobAnalysisInput,
      evidence,
      file: resumeExport?.pdfText ? { text: resumeExport.pdfText, recall: resumeExport.pdfRecall, problems: resumeExport.discrepancies } : null,
    });
    const writingQuality = assessWritingQuality(resume.parsed);
    const parentMeta = resume.parentId ? resumes.find((r) => r.id === resume.parentId) ?? null : null;
    const parentRaw = resume.parentId ? parentResumeRow?.content : undefined;
    const parentParsed = parentRaw ? resumeContentSchema.safeParse(parentRaw) : null;
    const recentChanges = parentParsed?.success ? diffResumeVersions(parentParsed.data, resume.parsed) : null;

    let atsDelta: number | null = null;
    const resolvedFixes: ResolvedFix[] = [];
    const seenResolved = new Set<string>();
    const currCards = buildImprovements({ content: resume.parsed, atsAnalysis, writingQuality, evidence }).cards;
    const currCardKeys = new Set(currCards.map((c) => c.key));

    if (parentParsed?.success) {
      const parentAts = analyzeResume({ resume: { content: parentParsed.data }, job: jobAnalysisInput, evidence, file: null });
      if (atsAnalysis.index !== null && parentAts.index !== null) atsDelta = atsAnalysis.index - parentAts.index;
      const parentQuality = assessWritingQuality(parentParsed.data);
      const prevCards = buildImprovements({ content: parentParsed.data, atsAnalysis: parentAts, writingQuality: parentQuality, evidence }).cards;
      for (const pc of prevCards) {
        if (!currCardKeys.has(pc.key) && !seenResolved.has(pc.key)) {
          seenResolved.add(pc.key);
          resolvedFixes.push({ key: pc.key, title: pc.title, sectionLabel: pc.sectionLabel, via: resume.source === "ai_proposal" ? "ai" : "verified" });
        }
      }
    }

    const parentMap = new Map(resumes.map((x) => [x.id, x.parentId]));
    const lineageIds = new Set<string>();
    let cursor: string | null | undefined = resume.id;
    for (let step = 0; cursor && step < 40; step++) {
      if (lineageIds.has(cursor)) break;
      lineageIds.add(cursor);
      cursor = parentMap.get(cursor);
    }

    const appliedFixKeys: string[] = [];
    for (const run of runs) {
      if ((run.task !== "tailor_resume" && run.task !== "regenerate_section") || run.status !== "succeeded") continue;
      const res = run.result as { appliedVersionId?: string } | null;
      const pl = run.payload as { fixKey?: string; fixTitle?: string } | null;
      if (!res?.appliedVersionId || !pl?.fixKey || !lineageIds.has(res.appliedVersionId)) continue;
      if (!appliedFixKeys.includes(pl.fixKey)) appliedFixKeys.push(pl.fixKey);
      if (res.appliedVersionId === resume.id && !seenResolved.has(pl.fixKey)) {
        seenResolved.add(pl.fixKey);
        resolvedFixes.push({ key: pl.fixKey, title: pl.fixTitle || "AI recommendation applied", sectionLabel: "Applied with AI", via: "ai" });
      }
    }

    const generationCheck = checks.find((x) => x.kind === "alignment" && x.artifactId === resume.id && isIntelTag(x.provider, "generation"));
    const generationMeta: ResumeGenerationViewMeta | null = generationCheck
      ? {
          ...(generationCheck.result as unknown as Omit<ResumeGenerationViewMeta, "createdAt">),
          createdAt: generationCheck.createdAt,
        }
      : null;

    return {
      row: resume,
      content: resume.parsed as ResumeContent,
      review: resumeReview(resume.parsed, evidence),
      alignment: localAlignment(job, resumeText(resume.parsed), evidence),
      atsAnalysis,
      writingQuality,
      previews: previewsFor(resumeBlocks(resume.parsed, { technologies: resumeFormat.technologies, compactSingleBulletProjects: resumeFormat.compactProjects }), documentTitle(resume.parsed.header.name, "resume", job.company), "resume", resumeFormat),
      stale: !!resume.jobDescriptionHash && resume.jobDescriptionHash !== job.hash,
      parentVersion: parentMeta?.version ?? null,
      recentChanges,
      atsDelta,
      resolvedFixes,
      appliedFixKeys,
      generationMeta,
      intel: resumeIntelView({
        format: resumeFormat, atsContext, resume: { id: resume.id, parentId: resume.parentId, parsed: resume.parsed, version: resume.version, approvedAt: resume.approvedAt }, parentVersion: parentMeta?.version ?? null, evidence, job, userId, checks, runs, ancestors: resumeAncestors,
        exportFile: resumeExport ? { checks: resumeExport.checks, pdfText: resumeExport.pdfText, pages: resumeExport.pages } : null,
      }),
      luna: (() => {
        const c = checks.find((x) => x.kind === "alignment" && x.provider === REVIEW_PROVIDER && x.artifactId === resume.id && x.jobDescriptionHash === job.hash && x.schemaVersion === RECOMMEND_SCHEMA_VERSION);
        const run = runs.find((x) => x.task === "alignment" && (x.payload as { kind?: string; artifactId?: string } | null)?.kind === "recommendations" && (x.payload as { artifactId?: string }).artifactId === resume.id);
        return {
          result: c ? (c.result as unknown as StoredRecommendations) : null,
          status: (c ? "ready" : run?.status === "queued" || run?.status === "running" ? "running" : run?.status === "failed" ? "failed" : "none") as "ready" | "running" | "failed" | "none",
          error: !c && run?.status === "failed" ? run.errorMessage : null,
        };
      })(),
    };
  })() : null;
  const candidateFit = assessCandidateFit(evidence, { description: job.description, qualifications: job.qualifications });
  // CL4: owner-set display name, letter requirement, voice profile and confirmed motivations for this application.
  const letterCfg = letterSettings(evidence, app.id, job);
  const letterView = letter ? (() => {
    const intel = letterIntelView({ applicationId: app.id, format: letterFormat, letter: { id: letter.id, parsed: letter.parsed, version: letter.version }, resumeId: resume?.id ?? null, resumeHash: resume ? contentHash(resume.parsed) : null, evidence, job, userId, checks, runs, ancestors: letterAncestors });
    const approval = (letter.approval ?? null) as { semanticConfirmed?: string[] } | null;
    return {
      row: letter, content: letter.parsed as LetterContent, review: letterReview(letter.parsed, evidence, jobForLetter, letterCfg.guard),
      intel,
      readiness: letterPackageState({ requirement: letterCfg.requirement, letter: { approved: !!letter.approvedAt, factual: intel.factual, semanticConfirmed: approval?.semanticConfirmed?.length ?? 0, review: { state: intel.state === "current" || intel.state === "stale" || intel.state === "running" || intel.state === "failed" ? intel.state : "missing", recommendations: intel.review?.recommendations.length ?? 0 } } }),
      previews: previewsFor(letterBlocks(letter.parsed), documentTitle(letter.parsed.header.name, "cover_letter", letterCfg.display ?? job.company), "cover_letter", letterFormat),
    };
  })() : null;
  const letterPackage = letterView?.readiness ?? letterPackageState({ requirement: letterCfg.requirement, letter: null });
  const letterSettingsView = { requirement: letterCfg.requirement, displayName: letterCfg.display, company: job.company, notes: letterCfg.notes, employerNotes: letterCfg.employerNotes, profileItems: letterCfg.profile.items.length };

  const aiAlignment = checks.filter((c) => c.kind === "alignment" && c.provider !== REVIEW_PROVIDER && !isIntelTag(c.provider, "generation") && c.artifactId === resumeId && c.jobDescriptionHash === job.hash && c.schemaVersion === ALIGNMENT_SCHEMA_VERSION)
    .map((c) => ({ provider: c.provider, createdAt: c.createdAt, result: (c.result as unknown as { ai: AlignmentOutput }).ai }));
  const proposalRun = runs.find((r) => (r.task === "tailor_resume" || r.task === "regenerate_section") && r.status === "succeeded"
    && Boolean((r.result as { proposal?: unknown } | null)?.proposal)
    && !(r.result as { appliedVersionId?: string; dismissed?: boolean } | null)?.appliedVersionId && !(r.result as { dismissed?: boolean } | null)?.dismissed);
  const proposalData = proposalRun ? (proposalRun.result as unknown as { proposal: Proposal; baseVersionId: string; scope: string; plan?: PlanOutput; intel?: GenerationIntelMeta }) : null;
  // A proposal applies only to the version it was generated from; once a newer version exists it is stale.
  const proposal = proposalRun && proposalData ? { run: proposalRun, ...proposalData, stale: !!resumes[0] && resumes[0].id !== proposalData.baseVersionId } : null;
  const freshRunRow = runs.find((r) => r.task === "tailor_resume" && (r.payload as { operation?: string } | null)?.operation === "fresh_generate");
  const freshGenerateRun = freshRunRow
    ? { id: freshRunRow.id, status: freshRunRow.status, summary: freshRunRow.summary, errorMessage: freshRunRow.errorMessage, createdAt: freshRunRow.createdAt }
    : null;
  const exportFiles = exports.map((e) => ({ ...e, meta: (e.structuredContent ?? {}) as { artifactId?: string; format?: string; pages?: number; artifactVersion?: string; template?: string; formatKey?: string; formatOverride?: boolean } }));
  const lastGaps = runs.map((r) => {
    const res = r.result as { proposal?: Proposal; gaps?: { requirement: string; note: string }[] } | null;
    return res?.proposal?.gaps ?? res?.gaps;
  }).find((g) => g && g.length) ?? [];
  const project = projectConfigFromEnv();
  const intelCfg = intelConfigFromEnv();
  const intelModeLabels = Object.fromEntries(QUALITY_MODES.map((m) => [m, modeLabel(m, intelCfg, "generate")])) as Record<QualityMode, string>;

  const latestCheckId = checks.reduce<{ id: string; createdAt: Date } | null>((best, c) => (!best || c.createdAt > best.createdAt ? c : best), null)?.id ?? null;

  return {
    job, posting, app, providers, template,
    format: { application: appFormat, resume: resumeFormat, letter: letterFormat, describe: { application: describeFormat(appFormat), resume: describeFormat(resumeFormat), letter: describeFormat(letterFormat) } },
    templates: TEMPLATE_IDS.map((t) => ({ id: t, label: TEMPLATES[t].label, description: TEMPLATES[t].description })), resumes, letters, runs, events, exports: exportFiles, spend, budget: { daily: project.dailyBudgetUsd, monthly: project.monthlyBudgetUsd },
    resume: resumeView, letter: letterView, letterPackage, letterSettings: letterSettingsView, candidateFit, aiAlignment, resumeExport, letterExport, proposal, freshGenerateRun, gaps: lastGaps,
    evidence, activeRuns: runs.filter((r) => r.status === "queued" || r.status === "running"), latestCheckId,
    ai: { gemini: geminiSettings(config), consent, usageToday: await aiUsageToday(db, userId), intelModeLabels, defaultMode: intelCfg.defaultMode },
  } as const;
}

export type Workspace = Exclude<NonNullable<Awaited<ReturnType<typeof loadWorkspace>>>, { app: null }>;

export async function loadMasterPage(db: PrismaClient, userId: string) {
  const evidence = await loadEvidence(db, userId);
  const tailored = await db.resumeArtifact.findMany({ where: { userId }, orderBy: { createdAt: "desc" }, take: 20, select: { id: true, version: true, approvedAt: true, createdAt: true, job: { select: { id: true, title: true, company: true } } } });
  return { evidence, tailored };
}

export async function loadStudioLibrary(db: PrismaClient, userId: string, kind: "resume" | "cover_letter") {
  const select = { id: true, version: true, approvedAt: true, createdAt: true, source: true, job: { select: { id: true, title: true, company: true } }, submittedBy: { select: { id: true } } } as const;
  return kind === "resume"
    ? db.resumeArtifact.findMany({ where: { userId }, orderBy: { createdAt: "desc" }, take: 100, select })
    : db.coverLetterArtifact.findMany({ where: { userId }, orderBy: { createdAt: "desc" }, take: 100, select });
}
