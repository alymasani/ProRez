/**
 * Worker lane for Application Studio tasks (Milestone 6): AI tailoring, cover
 * letters, alignment analysis and PDF/DOCX export. Tasks are workflow_runs rows
 * claimed with a lease (FOR UPDATE SKIP LOCKED); cancellation is cooperative
 * (cancel_requested → AbortSignal → the CLI process group is killed);
 * interrupted tasks are reclaimed after the lease expires, up to 3 attempts.
 * A task writes its output only at the end, in one transaction, so a failure
 * or cancellation never changes existing versions.
 */
import { applicationFormat, approvedFormat, describeFormat, formatKey, type FormatPreferences, type FormatSettings } from "./format";
import type { PrismaClient } from "../generated/prisma/client";
import { reportingProvider, runKind, type RunProgress, type RunStage } from "./run-progress";
import { uploadDocument } from "../documents/service";
import { storeFromEnv, type ObjectStore } from "../documents/store";
import { recordAiUsage } from "../projects/usage";
import { aiPersistenceBlocker, describeGaps } from "../db/schema-compat";
import { exportChecks, ATS_SCHEMA_VERSION } from "./ats";
import { ALIGNMENT_SCHEMA_VERSION, localAlignment } from "./alignment";
import { resumeText, SECTION_TITLES, type LetterContent, type ResumeContent } from "./content";
import { buildDocx, crossValidateDocx, docxText } from "./docx";
import { loadEvidence, type Evidence } from "./master";
import { createChromiumRenderer, crossValidatePdf, extractPdf, inlineFonts, type PdfRenderer } from "./pdf";
import { getOrRenderCachedPdf } from "./pdf-cache";
import {
  ALIGNMENT_SYSTEM, LETTER_SYSTEM, PLAN_SYSTEM, RESUME_SYSTEM, alignmentOutputSchema, alignmentPrompt, evidenceBlock, letterOutputSchema, letterPrompt, paragraphOutputSchema,
  RECOMMEND_SCHEMA_VERSION, RECOMMEND_SYSTEM, planOutputSchema, recommendOutputSchema, renderPlan, selectRelevantEvidence, tailorOutputSchema, tailorPrompt, toParagraphs, toProposal, type LetterOptions, type PlanOutput, type TailorScope,
} from "./proposals";
import { geminiRequestsToday } from "./ai-status";
import { REVIEW_PROVIDER, planFromItems, toStoredRecommendations, type PlanItem } from "./recommendations";
import { isProviderName, PROVIDER_LABEL, providerFor, studioAiConfigFromEnv, type ProviderName, type StudioProvider, type Usage } from "./providers";
import { TEMPLATES, blocksText, blocksToHtml, documentTitle, exportFilename, letterBlocks, resumeBlocks, type TemplateId } from "./render";
import { loadSkill, withSkill } from "./writing-skills";
import { renderDraftPdf } from "../bridge/draft";
import { isIntelPayload, runIntelTask } from "../intelligence/tasks";
import { createLetterVersion, hasGeminiConsent, letterScaffold, loadJobContext, ownedLetter, ownedResume, planFollowUpReview, saveLetterPreferences, scheduleFollowUpReview, setPreparation } from "./service";
import { intelConfigFromEnv } from "../intelligence/config";
import { currentBuildId, isTaskProtocolCompatible, STUDIO_TASK_PROTOCOL } from "./protocol";
import { createIdleBackoff, createIntervalGate, type LaneWakeup, type WorkerLane } from "../worker/backoff";

type Log = (event: string, fields: Record<string, unknown>) => void;
const MAX_ATTEMPTS = 3;

export interface StudioDeps {
  provider?: (name: ProviderName) => StudioProvider;
  renderer?: () => Promise<PdfRenderer>;
  store?: ObjectStore;
  leaseMs?: number;
  pollCancelMs?: number;
  /** Worker task protocol version (defaults to STUDIO_TASK_PROTOCOL; overridable in mixed-version tests). */
  protocol?: number;
  /** Safe build stamp recorded on completed runs/checks (defaults to currentBuildId()). */
  buildId?: string;
  /** Structured logger (set by the worker; used for the schema-compatibility report). */
  log?: Log;
  /** M20.1F: skip stale-lease cleanup UPDATE on ticks where the periodic sweep is not due. Default true. */
  sweepStale?: boolean;
  /** Take only this kind of task (the file loop beside a long writing task). Default: any task, oldest first. */
  only?: "export";
  /** M20.1F: shared worker wake-up bus for instant cross-lane activation. */
  wakeup?: LaneWakeup<WorkerLane>;
  /** M20.1 §G: returns true while cross-process LISTEN/NOTIFY is connected, allowing 60s slow fallback polling. */
  isEventDriven?: () => boolean;
  /** M20.1F: callback fired when a Studio task finishes (wakes Quick Apply coordinator). */
  onTaskFinished?: () => void;
}

export async function claimStudioTask(
  db: PrismaClient,
  owner: string,
  leaseMs: number,
  now = new Date(),
  opts: { protocol?: number; only?: "export" } = {},
): Promise<string | null> {
  const protocol = opts.protocol ?? STUDIO_TASK_PROTOCOL;
  const rows = await db.$queryRaw<{ id: string }[]>`
    UPDATE workflow_runs SET status = 'running', lease_owner = ${owner}, lease_expires_at = ${new Date(now.getTime() + leaseMs)}, attempts = attempts + 1, updated_at = ${now}
    WHERE id = (SELECT id FROM workflow_runs WHERE task IS NOT NULL AND attempts < ${MAX_ATTEMPTS} AND cancel_requested = false
      AND (${opts.only ?? null}::text IS NULL OR task = ${opts.only ?? null}::text)
      AND (status = 'queued' OR (status = 'running' AND lease_expires_at < ${now}))
      AND COALESCE(CASE WHEN (payload->>'minProtocol') ~ '^[0-9]+$' THEN (payload->>'minProtocol')::int END, 1) <= ${protocol}
      AND COALESCE(CASE WHEN (payload->>'maxProtocol') ~ '^[0-9]+$' THEN (payload->>'maxProtocol')::int END, 9999) >= ${protocol}
      ORDER BY created_at, id FOR UPDATE SKIP LOCKED LIMIT 1)
    RETURNING id`;
  return rows[0]?.id ?? null;
}

/**
 * Writes the step a task is on into its own row while it runs (shown in the studio). Guarded by status and lease, so a late
 * write can never replace a finished run's result; a failed write is ignored because progress is only for display.
 */
async function progressReporter(db: PrismaClient, run: RunRow, owner: string): Promise<(stage: RunStage) => void> {
  const p = (run.payload ?? {}) as { operation?: unknown; kind?: unknown };
  // Median of the owner's last runs of the same kind.
  const typical = run.userId ? await db.$queryRaw<{ ms: number | null }[]>`
    SELECT percentile_cont(0.5) WITHIN GROUP (ORDER BY ms) AS ms FROM (
      SELECT (result->'usage'->>'durationMs')::float AS ms FROM workflow_runs
      WHERE user_id = ${run.userId}::uuid AND task = ${run.task} AND status = 'succeeded' AND result->'usage'->>'durationMs' ~ '^[0-9]+(\\.[0-9]+)?$'
        AND COALESCE(payload->>'operation', '') = ${String(p.operation ?? "")} AND COALESCE(payload->>'kind', '') = ${String(p.kind ?? "")}
      ORDER BY created_at DESC LIMIT 8) recent`.then((r) => (r[0]?.ms ? Math.round(r[0].ms) : null)).catch(() => null) : null;
  const startedAt = new Date().toISOString();
  let last: RunStage | null = null, queue: Promise<unknown> = Promise.resolve();
  return (stage) => {
    if (stage === last) return;
    last = stage;
    const progress: RunProgress = { stage, startedAt, typicalMs: typical };
    queue = queue.then(() => db.workflowRun.updateMany({ where: { id: run.id, leaseOwner: owner, status: "running" }, data: { result: { progress } as object } })).catch(() => undefined);
  };
}

type Outcome = { ok: true; result: Record<string, unknown>; summary: string } | { ok: false; error: string; cancelled?: boolean };

export async function processNextStudioTask(db: PrismaClient, owner: string, log: Log, deps: StudioDeps = {}): Promise<boolean> {
  const now = new Date();
  const protocol = deps.protocol ?? STUDIO_TASK_PROTOCOL;
  const buildId = deps.buildId ?? currentBuildId();
  // Interrupted too many times, or cancelled while its worker was gone: finish them (gated in long-running loops, M20.1F).
  if (deps.sweepStale !== false) {
    await db.workflowRun.updateMany({ where: { task: { not: null }, status: "running", leaseExpiresAt: { lt: now }, OR: [{ attempts: { gte: MAX_ATTEMPTS } }, { cancelRequested: true }] },
      data: { status: "failed", finishedAt: now, errorMessage: "Stopped: interrupted repeatedly or cancelled while the worker was offline.", leaseOwner: null, leaseExpiresAt: null } });
  }
  const leaseMs = deps.leaseMs ?? 15 * 60_000;
  const id = await claimStudioTask(db, owner, leaseMs, now, { protocol, only: deps.only });
  if (!id) return false;
  const run = await db.workflowRun.findUniqueOrThrow({ where: { id } });
  log("studio_task_started", { runId: id, task: run.task, attempt: run.attempts, workerProtocol: protocol, workerBuild: buildId });
  const controller = new AbortController();
  // Lease loss (this worker stalled past its lease, e.g. a sleeping laptop, and another worker reclaimed the task):
  // stop at once so the same task never runs, or calls a provider, in two places. The reclaiming worker owns it now.
  let leaseLost = false, done = false;
  const watch = setInterval(() => {
    void db.workflowRun.findUnique({ where: { id }, select: { cancelRequested: true } }).then((r) => { if (r?.cancelRequested) controller.abort(); }).catch(() => undefined);
    void db.workflowRun.updateMany({ where: { id, leaseOwner: owner }, data: { leaseExpiresAt: new Date(Date.now() + leaseMs) } }).then((r) => {
      if (r.count === 0 && !leaseLost && !done) { leaseLost = true; controller.abort(); log("studio_lease_lost", { runId: id, task: run.task, owner }); }
    }).catch(() => undefined);
  }, deps.pollCancelMs ?? 2000);
  let outcome: Outcome;
  try {
    outcome = await runTask(db, run, controller.signal, { log, ...deps, protocol, buildId }, owner);
  } catch (e) {
    outcome = { ok: false, error: e instanceof Error ? e.message.slice(0, 500) : String(e) };
  } finally {
    done = true;
    clearInterval(watch);
  }
  const cancelled = !outcome.ok && (outcome.cancelled || controller.signal.aborted);
  const finished = new Date();
  const workerMeta = { workerOwner: owner, workerProtocol: protocol, workerBuild: buildId, completedAt: finished.toISOString() };
  await db.$transaction(async (tx) => {
    const mine = await tx.workflowRun.updateMany({ where: { id, leaseOwner: owner }, data: outcome.ok
      ? { status: "succeeded", finishedAt: finished, result: { ...outcome.result, ...workerMeta } as object, summary: outcome.summary.slice(0, 500), errorMessage: null, leaseOwner: null, leaseExpiresAt: null }
      : { status: cancelled ? "cancelled" : "failed", finishedAt: finished, result: { ...workerMeta, cancelled } as object, errorMessage: cancelled ? "Cancelled." : outcome.error.slice(0, 1000), leaseOwner: null, leaseExpiresAt: null } });
    // Not ours any more (lease lost): the worker that reclaimed the task records its outcome; touch nothing else.
    if (mine.count === 0) return;
    if (run.task === "tailor_resume" || run.task === "cover_letter") {
      const app = await tx.application.findUnique({ where: { id: run.applicationId }, select: { preparationStatus: true } });
      const open = await tx.workflowRun.count({ where: { applicationId: run.applicationId, task: { in: ["tailor_resume", "cover_letter"] }, status: { in: ["queued", "running"] } } });
      if (app && !open) await setPreparation(tx, run.applicationId, app.preparationStatus, outcome.ok ? "ready_for_review" : cancelled ? "ready_for_review" : "failed");
    }
  });
  log("studio_task_finished", { runId: id, task: run.task, ok: outcome.ok, cancelled, leaseLost, workerProtocol: protocol, workerBuild: buildId });
  deps.onTaskFinished?.();
  return true;
}

interface RunRow { id: string; applicationId: string; userId: string | null; task: string | null; provider: string | null; payload: unknown }

async function runTask(db: PrismaClient, run: RunRow, signal: AbortSignal, deps: StudioDeps, owner: string): Promise<Outcome> {
  const progress = runKind(run.task, run.payload) ? await progressReporter(db, run, owner) : null;
  progress?.("reading");
  if (!run.userId) return { ok: false, error: "Task has no owner." };
  const userId = run.userId;
  const app = await db.application.findFirst({ where: { id: run.applicationId, userId } });
  if (!app) return { ok: false, error: "The application workspace no longer exists." };
  const job = await loadJobContext(db, app.jobId);
  if (!job) return { ok: false, error: "The job no longer exists." };
  const payload = (run.payload ?? {}) as Record<string, unknown>;
  const protocol = deps.protocol ?? STUDIO_TASK_PROTOCOL;
  if (!isTaskProtocolCompatible(payload, protocol)) {
    return { ok: false, error: `Worker protocol v${protocol} is incompatible with this task. Restart the background worker on the latest build.` };
  }
  if (run.provider && run.provider !== "local" && !isProviderName(run.provider)) {
    return { ok: false, error: `Unsupported AI provider "${run.provider}". Restart the worker to load updated provider support.` };
  }
  // Refuse before any model call when a table this task must write is missing columns (cached; see lib/db/schema-compat).
  if (run.task !== "export") {
    const blocker = await aiPersistenceBlocker(db, { onReport: (r) => { if (!r.ok || r.optional.length || r.unavailable) deps.log?.("schema_compat", { ok: r.ok, essential: describeGaps(r.essential), optional: describeGaps(r.optional), note: r.unavailable ?? null }); } });
    if (blocker) return { ok: false, error: blocker };
  }
  const providerName: ProviderName = isProviderName(run.provider) ? run.provider : "codex";
  if ((providerName === "gemini" || providerName === "auto" || providerName === "plan") && run.task !== "export" && !(await hasGeminiConsent(db, userId))) {
    return { ok: false, error: "Gemini consent was withdrawn after this task was queued; nothing was sent. Choose GPT-6 Luna or turn Gemini back on." };
  }
  const baseProvider = () => (deps.provider ?? ((n) => providerFor(n, studioAiConfigFromEnv(), { geminiRequestsToday: (model) => geminiRequestsToday(db, userId, model) })))(providerName);
  const provider = () => (progress ? reportingProvider(baseProvider(), progress) : baseProvider());
  // A routed call records each attempt (so per-model daily counts are right); a direct call records itself.
  const record = async (usage: Usage) => {
    for (const u of usage.attempts?.length ? usage.attempts : [usage]) {
      await recordAiUsage(db, { userId, purpose: `studio_${run.task}`, provider: u.provider, model: u.model, inputTokens: u.inputTokens, outputTokens: u.outputTokens, costUsd: u.costUsd });
    }
  };

  let evidencePromise: Promise<Evidence> | null = null;
  const getEvidence = () => (evidencePromise ??= loadEvidence(db, userId, { policy: "authoritative_boundary" }));
  const pseudonyms = studioAiConfigFromEnv().geminiPseudonymize ? pseudonymsFor(await getEvidence()) : [];

  // Resume Intelligence 2.0 (payload-tagged variants of the existing task types).
  if (run.task && isIntelPayload(run.task, payload)) {
    const evidence = await getEvidence();
    return runIntelTask(run.task, { progress: progress ?? undefined, db, userId, applicationId: app.id, job, evidence, payload, signal, pseudonyms, record, legacyProvider: deps.provider ? (n) => deps.provider!(n) : undefined, renderer: deps.renderer, workerOwner: owner, workerProtocol: protocol, workerBuild: deps.buildId ?? currentBuildId() });
  }

  if (run.task === "tailor_resume" || run.task === "regenerate_section") {
    const base = await ownedResume(db, userId, String(payload.baseVersionId ?? ""));
    if (!base || base.applicationId !== app.id) return { ok: false, error: "The résumé version to tailor no longer exists." };
    const evidence = await getEvidence();
    const scope = (run.task === "tailor_resume" ? "all" : String(payload.scope ?? "summary")) as TailorScope;
    const instruction = typeof payload.instruction === "string" ? payload.instruction.slice(0, 1500) : "";
    const system = withSkill(RESUME_SYSTEM, "resume-writer", await loadSkill("resume-writer"));
    // "plan": GPT-6 Luna decides what to change (no final text), then the Gemini router writes exactly
    // that, with the same evidence aliases. Otherwise one provider plans and writes in one call.
    let planned: PlanOutput | null = null;
    let planUsage: Usage | null = null;
    let prompt: string, aliases: ReturnType<typeof tailorPrompt>["aliases"];
    const planItems = Array.isArray(payload.planItems) ? (payload.planItems as PlanItem[]).slice(0, 10) : null;
    if (providerName === "plan" && planItems?.length) {
      // The fix came from GPT-6 Luna's review of this version: hand it straight to the writer.
      const block = evidenceBlock(selectRelevantEvidence(evidence, job, base.parsed));
      planned = planFromItems(planItems, block.aliases);
      if (!planned.edits.length) return { ok: false, error: "The recommended fix refers to an entry that is no longer in this résumé." };
      ({ prompt, aliases } = tailorPrompt({ evidence, job, current: base.parsed, scope, instruction, aliases: block.aliases, evidenceText: block.text, plan: renderPlan(planned) }));
    } else if (providerName === "plan") {
      const block = evidenceBlock(selectRelevantEvidence(evidence, job, base.parsed));
      const planPromptText = tailorPrompt({ evidence, job, current: base.parsed, scope, instruction, aliases: block.aliases, evidenceText: block.text, mode: "plan" }).prompt;
      const planner = (deps.provider ?? ((n) => providerFor(n, studioAiConfigFromEnv())))("codex");
      const p = await generateWithRetry(planner, { system: withSkill(PLAN_SYSTEM, "resume-writer", await loadSkill("resume-writer")), prompt: planPromptText, schema: planOutputSchema, signal }, record);
      if (!p.ok) return { ok: false, error: `GPT-6 Luna could not plan the changes: ${p.error}`, cancelled: p.cancelled };
      planned = p.value;
      planUsage = p.usage;
      if (!planned.edits.length) {
        const empty = toProposal({ summary: null, order: [], entries: [], skills: null, gaps: planned.gaps }, base.parsed, evidence, block.aliases, scope);
        return { ok: true, summary: "GPT-6 Luna found nothing worth changing for this request.", result: { proposal: empty, plan: planned, baseVersionId: base.id, scope, instruction, repairs: 0, jobDescriptionHash: job.hash, usage: p.usage } };
      }
      ({ prompt, aliases } = tailorPrompt({ evidence, job, current: base.parsed, scope, instruction, aliases: block.aliases, evidenceText: block.text, plan: renderPlan(planned) }));
    } else {
      ({ prompt, aliases } = tailorPrompt({ evidence, job, current: base.parsed, scope, instruction }));
    }
    const r = await generateWithRetry(provider(), { system, prompt, schema: tailorOutputSchema, signal, pseudonyms }, record);
    if (!r.ok) return planned ? { ...r, error: `GPT-6 Luna planned ${planned.edits.length} change(s), but writing them failed: ${r.error}` } : r;
    if (planned) {
      // The planner's gaps are the authoritative list; keep any extra ones the writer reported.
      const seen = new Set(planned.gaps.map((g) => g.requirement.toLowerCase()));
      r.value = { ...r.value, gaps: [...planned.gaps, ...r.value.gaps.filter((g) => !seen.has(g.requirement.toLowerCase()))].slice(0, 25) };
    }
    const totalUsage: Usage = planUsage
      ? { ...r.usage, inputTokens: r.usage.inputTokens + planUsage.inputTokens, outputTokens: r.usage.outputTokens + planUsage.outputTokens, costUsd: r.usage.costUsd + planUsage.costUsd }
      : { ...r.usage };
    let proposal = toProposal(r.value, base.parsed, evidence, aliases, scope);

    // Bounded targeted repair (up to PROREZ_STUDIO_MAX_REPAIRS, default 2, hard max 2)
    // for entry changes that triggered blocking fact-guard issues.
    const rawLimit = Number(process.env.PROREZ_STUDIO_MAX_REPAIRS ?? 2);
    const maxRepairs = Number.isFinite(rawLimit) ? Math.min(2, Math.max(0, Math.floor(rawLimit))) : 2;
    let repairs = 0;
    for (let round = 0; round < maxRepairs; round++) {
      const failing = proposal.changes.filter((c) => c.experienceId && c.issues.some((i) => i.severity === "blocking"));
      if (!failing.length) break;
      const fixIds = new Set(failing.map((c) => c.experienceId!));
      const subset: Evidence = { ...evidence, experiences: evidence.experiences.filter((x) => fixIds.has(x.id)) };
      const subBlock = evidenceBlock(subset);
      const fixSummary = failing.map((c) => `${subBlock.aliases.toAlias.get(c.experienceId!) ?? "?"} (${c.title}):\n${c.issues.filter((i) => i.severity === "blocking").map((i) => `- ${i.message}`).join("\n")}`).join("\n\n");
      const repairPrompt = `<evidence>\n${subBlock.text}\n</evidence>\n\nFix only these failing entries by rewriting their bullets to use ONLY facts, numbers and skills present in <evidence>. Set "summary": null, "order": [], "skills": null, "gaps": [].\n\nIssues to fix:\n${fixSummary}\n\nRespond only with JSON matching the schema.`;
      const rep = await generateWithRetry(provider(), { system, prompt: repairPrompt, schema: tailorOutputSchema, signal, pseudonyms }, record);
      if (!rep.ok) break;
      repairs++;
      totalUsage.inputTokens += rep.usage.inputTokens;
      totalUsage.outputTokens += rep.usage.outputTokens;
      totalUsage.costUsd += rep.usage.costUsd;
      const fixed = toProposal(rep.value, base.parsed, evidence, subBlock.aliases, scope);
      const byId = new Map(fixed.changes.filter((c) => c.experienceId).map((c) => [c.experienceId!, c]));
      proposal = { ...proposal, changes: proposal.changes.map((c) => (c.experienceId && byId.has(c.experienceId) ? byId.get(c.experienceId)! : c)) };
    }

    const flagged = proposal.changes.filter((c) => c.issues.some((i) => i.severity === "blocking")).length;
    return {
      ok: true,
      summary: (proposal.changes.length === 0
        ? "No changes were proposed."
        : `Proposal ready: ${proposal.changes.length} change(s) to review${flagged ? ` (${flagged} with fact-guard flags)` : ""}${repairs ? `, ${repairs} repair round(s)` : ""}.`) + (planned ? ` Planned by GPT-6 Luna;${via(r.usage).replace(/^ \(via/, " written by").replace(/\)$/, "")}.` : via(r.usage)),
      result: { proposal, ...(planned ? { plan: planForDisplay(planned, aliases, evidence) } : {}), baseVersionId: base.id, scope, instruction, repairs, jobDescriptionHash: job.hash, usage: totalUsage },
    };
  }

  if (run.task === "cover_letter" || run.task === "regenerate_paragraph") {
    const evidence = await getEvidence();
    if (run.task === "cover_letter") {
      const options = payload.options as LetterOptions;
      const resume = payload.resumeVersionId ? await ownedResume(db, userId, String(payload.resumeVersionId)) : null;
      const { prompt, aliases } = letterPrompt({ evidence, job, resume: resume?.parsed ?? null, options });
      const r = await generateWithRetry(provider(), { system: withSkill(LETTER_SYSTEM, "cover-letter-writer", await loadSkill("cover-letter-writer")), prompt, schema: letterOutputSchema, signal, pseudonyms }, record);
      if (!r.ok) return r;
      const { paragraphs, dropped } = toParagraphs(r.value.paragraphs, aliases);
      const content = letterScaffold(evidence, job, options, paragraphs);
      const plan = await planFollowUpReview(db, userId, { kind: "cover_letter", mode: intelConfigFromEnv().defaultMode, trigger: "letter_generation", resumeVersionId: resume?.id ?? null });
      const { v, review } = await db.$transaction(async (tx) => {
        await saveLetterPreferences(tx, userId, options);
        const v = await createLetterVersion(tx, { userId, applicationId: app.id, jobId: job.id, content, source: "ai", parentId: (payload.parentId as string | undefined) ?? null, jobDescriptionHash: job.hash });
        return { v, review: v.unchanged ? null : await scheduleFollowUpReview(tx, { userId, applicationId: app.id, artifactId: v.id, plan }) };
      });
      return { ok: true, summary: `Cover letter version created${dropped ? ` (${dropped} paragraph(s) cited unknown evidence; review them)` : ""}.${via(r.usage)}${review?.scheduled ? " Its review is queued." : ""}`, result: { versionId: v.id, usage: r.usage, review } };
    }
    const current = await ownedLetter(db, userId, String(payload.letterVersionId ?? ""));
    const index = Number(payload.index);
    if (!current || current.applicationId !== app.id || !Number.isInteger(index) || !current.parsed.paragraphs[index]) return { ok: false, error: "The paragraph to regenerate no longer exists." };
    const options: LetterOptions = { tone: current.parsed.tone, length: current.parsed.length, instructions: String(payload.instructions ?? "") };
    const { prompt, aliases } = letterPrompt({ evidence, job, resume: null, options, current: current.parsed, paragraphIndex: index });
    const r = await generateWithRetry(provider(), { system: withSkill(LETTER_SYSTEM, "cover-letter-writer", await loadSkill("cover-letter-writer")), prompt, schema: paragraphOutputSchema, signal, pseudonyms }, record);
    if (!r.ok) return r;
    const [paragraph] = toParagraphs([r.value], aliases).paragraphs;
    const content: LetterContent = { ...current.parsed, paragraphs: current.parsed.paragraphs.map((p, i) => (i === index ? paragraph : p)) };
    const latestResume = await db.resumeArtifact.findFirst({ where: { userId, applicationId: app.id }, orderBy: { createdAt: "desc" }, select: { id: true } });
    const plan = await planFollowUpReview(db, userId, { kind: "cover_letter", mode: intelConfigFromEnv().defaultMode, trigger: "paragraph_revision", resumeVersionId: latestResume?.id ?? null });
    const { v, review } = await db.$transaction(async (tx) => {
      const v = await createLetterVersion(tx, { userId, applicationId: app.id, jobId: job.id, content, source: "ai_paragraph", parentId: current.id, jobDescriptionHash: job.hash });
      return { v, review: v.unchanged ? null : await scheduleFollowUpReview(tx, { userId, applicationId: app.id, artifactId: v.id, plan }) };
    });
    return { ok: true, summary: `Paragraph ${index + 1} regenerated.${via(r.usage)}${review?.scheduled ? " Its review is queued." : ""}`, result: { versionId: v.id, usage: r.usage, review } };
  }

  if (run.task === "alignment" && payload.kind !== "recommendations") {
    const resume = await ownedResume(db, userId, String(payload.artifactId ?? ""));
    if (!resume || resume.applicationId !== app.id) return { ok: false, error: "The résumé version no longer exists." };
    const key = { artifactId: resume.id, kind: "alignment", provider: providerName, jobDescriptionHash: job.hash, schemaVersion: ALIGNMENT_SCHEMA_VERSION };
    const cached = await db.documentCheck.findFirst({ where: { ...key, userId } });
    if (cached) return { ok: true, summary: "Alignment analysis (cached).", result: { checkId: cached.id, cached: true } };
    const evidence = await getEvidence();
    const r = await generateWithRetry(provider(), { system: ALIGNMENT_SYSTEM, prompt: alignmentPrompt({ evidence, job, documentText: resumeText({ ...resume.parsed, header: { ...resume.parsed.header, name: "", email: "", phone: "", location: "", links: [] } }) }), schema: alignmentOutputSchema, signal, pseudonyms }, record);
    if (!r.ok) return r;
    const row = await db.documentCheck.upsert({ where: { artifactId_kind_provider_jobDescriptionHash_schemaVersion: key }, create: { ...key, userId, applicationId: app.id, artifactKind: "resume", result: { ai: r.value, usage: r.usage } as object }, update: {} });
    return { ok: true, summary: `Alignment analysis complete.${via(r.usage)}`, result: { checkId: row.id, usage: r.usage } };
  }

  if (run.task === "alignment" && payload.kind === "recommendations") {
    const resume = await ownedResume(db, userId, String(payload.artifactId ?? ""));
    if (!resume || resume.applicationId !== app.id) return { ok: false, error: "The résumé version no longer exists." };
    const key = { artifactId: resume.id, kind: "alignment", provider: REVIEW_PROVIDER, jobDescriptionHash: job.hash, schemaVersion: RECOMMEND_SCHEMA_VERSION };
    const cached = await db.documentCheck.findFirst({ where: { ...key, userId } });
    if (cached) return { ok: true, summary: "Recommended fixes (cached).", result: { checkId: cached.id, cached: true } };
    const evidence = await getEvidence();
    const block = evidenceBlock(selectRelevantEvidence(evidence, job, resume.parsed));
    const findings = Array.isArray(payload.findings) ? payload.findings.map(String).slice(0, 15) : [];
    const { prompt } = tailorPrompt({ evidence, job, current: resume.parsed, scope: "all", aliases: block.aliases, evidenceText: block.text, mode: "recommend", findings });
    // Always GPT-6 Luna: the owner chose Luna as the reviewer.
    const luna = (deps.provider ?? ((n) => providerFor(n, studioAiConfigFromEnv())))("codex");
    const r = await generateWithRetry(luna, { system: RECOMMEND_SYSTEM, prompt, schema: recommendOutputSchema, signal }, record);
    if (!r.ok) return { ok: false, error: `GPT-6 Luna could not review this version: ${r.error}`, cancelled: r.cancelled };
    const stored = toStoredRecommendations(r.value, resume.parsed, block.aliases, evidence);
    const row = await db.documentCheck.upsert({ where: { artifactId_kind_provider_jobDescriptionHash_schemaVersion: key }, create: { ...key, userId, applicationId: app.id, artifactKind: "resume", result: { ...stored, usage: r.usage } as object }, update: {} });
    return { ok: true, summary: `GPT-6 Luna recommended ${stored.recommendations.length} fix(es).`, result: { checkId: row.id, usage: r.usage } };
  }

  if (run.task === "export" && payload.draft === true) {
    // A Bridge draft PDF: rendered to the local cache only; nothing is stored or approved.
    const r = await renderDraftPdf(db, userId, { applicationId: app.id, jobId: app.jobId, kind: payload.artifactKind === "cover_letter" ? "cover_letter" : "resume", artifactId: String(payload.artifactId ?? "") }, deps.renderer);
    return r.ok ? { ok: true, summary: "Draft PDF ready.", result: { draft: true, cached: r.cached } } : r;
  }
  if (run.task === "export") return exportTask(db, userId, app.id, job, payload, signal, deps);
  return { ok: false, error: `Unsupported task ${run.task}.` };
}

/** The plan as stored for the owner: entry aliases (E3) replaced by the entry's title. */
function planForDisplay(plan: PlanOutput, aliases: ReturnType<typeof tailorPrompt>["aliases"], evidence: Evidence): PlanOutput {
  const title = (a: string) => {
    const x = evidence.experiences.find((e) => e.id === aliases.toId.get(a));
    return x ? `${x.role || x.title}${x.organization ? ` — ${x.organization}` : ""}` : a;
  };
  return { ...plan, order: plan.order.map(title), edits: plan.edits.map((e) => ({ ...e, target: /^E\d+$/.test(e.target) ? title(e.target) : e.target })) };
}

/** " (via Gemini gemini-3.8-flash)" or " (via GPT-6 Luna …; fallback because …)" for run summaries. */
function via(usage: Usage): string {
  const r = usage.routing;
  if (!r) return "";
  return ` (via ${PROVIDER_LABEL[r.selected] ?? r.selected} ${r.model}${r.fallbackReason ? `; fallback because ${r.fallbackReason}` : ""})`.slice(0, 260);
}

/** Employer, school and project names, plus the owner's name, replaced with placeholders in third-party requests. */
export function pseudonymsFor(e: Evidence): [string, string][] {
  const names = new Set<string>();
  for (const x of e.experiences) {
    if (x.organization?.trim()) names.add(x.organization.trim());
    if (x.kind !== "employment" && x.kind !== "education" && x.kind !== "certification" && x.title.trim().length >= 3) names.add(x.title.trim());
  }
  if (e.header.name.trim()) names.add(e.header.name.trim());
  const letters = (i: number) => { let s = ""; let k = i + 1; while (k > 0) { s = String.fromCharCode(65 + ((k - 1) % 26)) + s; k = Math.floor((k - 1) / 26); } return s; };
  return [...names].map((n, i) => [n, `ORG_${letters(i)}`] as [string, string]);
}

async function generateWithRetry<T>(provider: StudioProvider, req: Parameters<StudioProvider["generate"]>[0] & { schema: import("zod").ZodType<T> }, record: (u: Usage) => Promise<void>) {
  let last: Awaited<ReturnType<StudioProvider["generate"]>> | null = null;
  // The router retries and falls back itself, under one attempt cap; never wrap it in a second loop.
  for (let attempt = 0; attempt < (provider.internalRetries ? 1 : 2); attempt++) {
    const r = await provider.generate<T>(req);
    await record(r.usage).catch(() => undefined);
    if (r.ok) return r as { ok: true; value: T; usage: Usage };
    last = r;
    // One bounded retry for transient provider errors only (rate limits, 5xx); never after cancellation.
    if (r.cancelled || req.signal?.aborted || !/HTTP (?:429|5\d\d)|overloaded|ECONNRESET|did not answer in time/i.test(r.error)) break;
    await new Promise((resolve) => setTimeout(resolve, 2000));
  }
  const f = last as { ok: false; error: string; cancelled?: boolean };
  return { ok: false as const, error: f.error, cancelled: f.cancelled };
}

// ---------------------------------------------------------------------------
// Export (PDF + DOCX) with extraction and layout checks
// ---------------------------------------------------------------------------

async function exportTask(db: PrismaClient, userId: string, applicationId: string, job: { id: string; company: string; hash: string }, payload: Record<string, unknown>, signal: AbortSignal, deps: StudioDeps): Promise<Outcome> {
  const kind = payload.artifactKind === "cover_letter" ? "cover_letter" : "resume";
  const artifact = kind === "resume" ? await ownedResume(db, userId, String(payload.artifactId ?? "")) : await ownedLetter(db, userId, String(payload.artifactId ?? ""));
  if (!artifact || artifact.applicationId !== applicationId) return { ok: false, error: "The version to export no longer exists." };
  if (!artifact.approvedAt) return { ok: false, error: "Approve this version before exporting it." };
  // M13D: approved versions export with their formatting snapshot. Another format (e.g. the
  // application's current one) is used only when the owner explicitly asks for it.
  const prefs = (await db.masterResume.findUnique({ where: { userId }, select: { letterPreferences: true } }))?.letterPreferences as FormatPreferences | null;
  const appFormat = applicationFormat(prefs, applicationId);
  const snapshot = approvedFormat(artifact.approval, appFormat);
  const fmt: FormatSettings = payload.useCurrentFormat === true ? appFormat : snapshot;
  const overridden = formatKey(fmt) !== formatKey(snapshot);
  const template: TemplateId = fmt.template;
  const key = formatKey(fmt);
  // One PDF + DOCX per version and format (exports from before format keys are not reused).
  const existing = (await db.careerDocumentVersion.findMany({ where: { document: { userId }, structuredContent: { path: ["artifactId"], equals: artifact.id } }, select: { id: true, structuredContent: true } }))
    .filter((e) => (e.structuredContent as { formatKey?: string }).formatKey === key);
  if (existing.length >= 2) return { ok: true, summary: "Already exported.", result: { exports: existing.map((e) => ({ versionId: e.id, format: (e.structuredContent as { format: string }).format })), cached: true } };

  const content = artifact.parsed as ResumeContent | LetterContent;
  const blocks = content.kind === "resume" ? resumeBlocks(content, { technologies: fmt.technologies, compactSingleBulletProjects: fmt.compactProjects }) : letterBlocks(content);
  const name = content.header.name;
  const title = documentTitle(name, kind, job.company);
  const pageLimit = content.kind === "resume" ? content.pageLimit : 1;
  if (signal.aborted) return { ok: false, error: "Cancelled.", cancelled: true };
  // Reuse cached deterministic PDF bytes (when PROREZ_PDF_CACHE_ENABLED=true) keyed by exact version/hash/template/format.
  const rendered = await getOrRenderCachedPdf(
    { kind, artifactId: artifact.id, contentHash: artifact.contentHash ?? `v${artifact.version}`, template, formatKey: key, title },
    async () => {
      const fonts = await inlineFonts(template);
      const renderer = await (deps.renderer ?? createChromiumRenderer)();
      try {
        // No silent fallback: the format is exactly the recorded one (the former automatic compact retry is gone).
        return await renderer.render(blocksToHtml(blocks, { title, kind, format: fmt, fonts }));
      } finally {
        await renderer.close().catch(() => undefined);
      }
    },
  );
  const pdf = rendered.bytes;
  if (signal.aborted) return { ok: false, error: "Cancelled.", cancelled: true };
  const info = await extractPdf(pdf);
  const docx = buildDocx(blocks, { title, author: name, kind, format: fmt });
  const expectedText = blocksText(blocks);
  const [pdfCross, docxCross] = await Promise.all([crossValidatePdf(pdf, expectedText), crossValidateDocx(docx, expectedText)]);
  const headings = content.kind === "resume" ? content.sectionOrder.filter((s) => blocks.some((b) => b.t === "heading" && b.text === SECTION_TITLES[s])).map((s) => SECTION_TITLES[s]) : [];
  const checks = exportChecks({ kind, expected: expectedText, headings, email: content.header.email, phone: content.header.phone, pageLimit, pdf: info, docx: docxText(docx), pdfCross, docxCross });
  const failed = checks.filter((c) => c.status === "fail");
  if (failed.length) return { ok: false, error: `Export checks failed: ${failed.map((c) => `${c.label} (${c.detail})`).join("; ")}${failed.some((c) => c.id === "pages") ? (fmt.density === "compact" ? " Even compact density does not fit; remove an entry or bullets, or choose a 2-page limit." : " Choose Compact density in the template settings (formatting only, then re-approve or export with the current format), remove an entry or bullets, or choose a 2-page limit.") : ""}` };
  if (signal.aborted) return { ok: false, error: "Cancelled.", cancelled: true };

  const store = deps.store ?? storeFromEnv();
  const docTitle = `${kind === "resume" ? "Résumé" : "Cover letter"} — ${job.company}`;
  let document = await db.careerDocument.findFirst({ where: { userId, applicationId, kind }, select: { id: true } });
  const exports: { format: string; versionId: string; filename: string }[] = [];
  for (const [format, bytes, mime] of [["pdf", pdf, "application/pdf"], ["docx", docx, "application/vnd.openxmlformats-officedocument.wordprocessingml.document"]] as const) {
    const filename = exportFilename(name, kind, job.company, format);
    const r = await uploadDocument(db, store, { userId, documentId: document?.id ?? null, kind, title: docTitle, jobId: job.id, applicationId, filename, declaredType: mime, bytes, status: "saved", source: "generated",
      structured: { artifactId: artifact.id, artifactVersion: artifact.version, template, formatKey: key, formatSettings: fmt, formatOverride: overridden, format, pages: format === "pdf" ? info.pages : null, jobDescriptionHash: job.hash, checks: checks.map((c) => ({ id: c.id, status: c.status })) } });
    if (!r.ok) return { ok: false, error: `Storing the ${format.toUpperCase()} failed: ${r.message}` };
    document = { id: r.value.documentId };
    exports.push({ format, versionId: r.value.versionId, filename });
  }
  const checkPayload = {
    checks, pages: info.pages, pdfText: info.text, pdfRecall: pdfCross.unpdfRecall, nativeRecall: pdfCross.nativeRecall,
    docxRecall: docxCross.xmlRecall, mammothRecall: docxCross.mammothRecall,
    discrepancies: [...pdfCross.discrepancies, ...docxCross.discrepancies], hyperlinks: pdfCross.hyperlinks,
  };
  await db.documentCheck.upsert({
    where: { artifactId_kind_provider_jobDescriptionHash_schemaVersion: { artifactId: artifact.id, kind: "ats", provider: "export", jobDescriptionHash: job.hash, schemaVersion: ATS_SCHEMA_VERSION } },
    create: { userId, applicationId, artifactKind: kind, artifactId: artifact.id, kind: "ats", provider: "export", jobDescriptionHash: job.hash, schemaVersion: ATS_SCHEMA_VERSION, result: checkPayload as object },
    update: { result: checkPayload as object },
  });
  return { ok: true, summary: `Exported ${TEMPLATES[template].label}${describeFormat(fmt) ? ` (${describeFormat(fmt)})` : ""} PDF (${info.pages} page${info.pages === 1 ? "" : "s"}) and DOCX${overridden ? " with the current format instead of the approved one" : " with the approved format"}.`, result: { exports, checks, format: fmt, formatKey: key, overridden } };
}

/** Deterministic alignment for display (no task needed; cheap). */
export function localAlignmentFor(evidence: Evidence, job: Parameters<typeof localAlignment>[0], resume: ResumeContent) {
  return localAlignment(job, resumeText(resume), evidence);
}

export function startStudioWorker(db: PrismaClient, owner: string, log: Log, deps: StudioDeps = {}) {
  const controller = new AbortController();
  const baseMs = Math.max(1_000, Number(process.env.PROREZ_STUDIO_POLL_SECONDS ?? 3) * 1000);
  const fallbackMaxMs = Math.max(baseMs, Number(process.env.PROREZ_STUDIO_IDLE_MAX_SECONDS ?? 20) * 1000);
  const eventDrivenMaxMs = Math.max(fallbackMaxMs, Number(process.env.PROREZ_EVENT_DRIVEN_IDLE_MAX_SECONDS ?? 60) * 1000);
  const backoff = createIdleBackoff({ baseMs, maxMs: eventDrivenMaxMs });
  const staleGate = createIntervalGate(60_000);
  const wakeup = deps.wakeup;
  const sleep = (ms: number) =>
    wakeup
      ? wakeup.wait("studio", ms, controller.signal)
      : new Promise<boolean>((resolve) => {
          const onAbort = () => { clearTimeout(t); resolve(false); };
          const t = setTimeout(() => { controller.signal.removeEventListener("abort", onAbort); resolve(false); }, ms);
          t.unref?.();
          controller.signal.addEventListener("abort", onAbort, { once: true });
        });
  let busy = false;
  const current = (async () => {
    await sleep(500);
    while (!controller.signal.aborted) {
      let worked = false;
      busy = true;
      try {
        while (!controller.signal.aborted && (await processNextStudioTask(db, owner, log, { ...deps, sweepStale: staleGate.due() }))) {
          worked = true;
        }
      } catch (e) {
        log("studio_worker_error", { error: e instanceof Error ? e.message : String(e) });
      } finally {
        busy = false;
      }
      if (controller.signal.aborted) break;
      const cap = deps.isEventDriven?.() ? eventDrivenMaxMs : fallbackMaxMs;
      const woken = await sleep(Math.min(cap, backoff.next(worked)));
      if (woken) backoff.reset();
    }
  })();
  // PDF/Word files need no model, so they do not wait behind a review or letter that takes minutes. This loop asks for
  // them only while the main loop is busy; when it is idle the main loop takes them itself, so nothing extra is polled.
  const files = (async () => {
    while (!controller.signal.aborted) {
      await new Promise<void>((resolve) => {
        const finish = () => { clearTimeout(t); controller.signal.removeEventListener("abort", finish); resolve(); };
        const t = setTimeout(finish, baseMs);
        t.unref?.();
        controller.signal.addEventListener("abort", finish, { once: true });
      });
      try {
        while (busy && !controller.signal.aborted && (await processNextStudioTask(db, owner, log, { ...deps, only: "export", sweepStale: false })));
      } catch (e) {
        log("studio_worker_error", { lane: "files", error: e instanceof Error ? e.message : String(e) });
      }
    }
  })();
  const protocol = deps.protocol ?? STUDIO_TASK_PROTOCOL;
  const buildId = deps.buildId ?? currentBuildId();
  log("studio_worker_started", { owner, intervalSeconds: baseMs / 1000, idleMaxSeconds: fallbackMaxMs / 1000, eventDrivenIdleMaxSeconds: eventDrivenMaxMs / 1000, protocol, buildId, pid: process.pid });
  return { stop: async () => { controller.abort(); await Promise.all([current, files].map((loop) => loop.catch(() => undefined))); } };
}
