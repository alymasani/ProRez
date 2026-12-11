"use server";

/**
 * Application Studio mutations (Milestone 6). Owner session + same-origin
 * only (requireMutationAccess); every intent is validated; AI work is only
 * queued here (the worker runs it). Nothing here submits an application.
 */
import { applicationFormat, defaultFormat, formatKey, versionFormat, type FormatPreferences, type TemplateId } from "@/lib/studio/format";
import { refresh } from "next/cache";
import { z } from "zod";
import { requireMutationAccess } from "@/lib/auth/server-actor";
import { getPrisma } from "@/lib/db/client";
import { changeSubmissionStatus } from "@/lib/applications/service";
import { fail, type MutationResult } from "@/lib/mutations/result";
import { SUBMISSION_STATUSES } from "@/lib/types";
import { contentHash, letterTones, letterLengths } from "@/lib/studio/content";
import { LETTER_REQUIREMENTS } from "@/lib/studio/letter-settings";
import { decisionsFromForm, letterFromForm, resumeFromForm } from "@/lib/studio/forms";
import { fitResumeToPages } from "@/lib/studio/fit";
import { loadEvidence } from "@/lib/studio/master";
import type { Proposal } from "@/lib/studio/proposals";
import { isProviderName, type ProviderName } from "@/lib/studio/providers";
import { DEFAULT_TEMPLATE, isTemplate } from "@/lib/studio/render";
import { intelConfigFromEnv, isQualityMode, modeLabel, modelFor, type QualityMode } from "@/lib/intelligence/config";
import { applyLetterRecommendationsAction, applyResumeRecommendationsAction, revertResumeRecommendationAction } from "@/lib/intelligence/service";
import {
  applyProposal, applySafeMasterSkillFix, approveVersion, cancelTask, createStarterDraft, dismissProposal, enqueueTask, followUpDedupeKey, loadJobContext, markSubmitted, ownedApplication, ownedLetter, ownedResume, restoreVersion,
  saveApplicationFormat, saveGeminiConsent, saveLetterEdit, saveLetterSettings, saveResumeEdit, saveTemplatePreference, startWorkspace, supplementDescription, updateApplicationLinks,
} from "@/lib/studio/service";

const id = z.string().min(1).max(200);
const planItemSchema = z.object({
  target: z.string().regex(/^(?:all|order|summary|skills|entry:[0-9a-f-]{36})$/),
  action: z.enum(["rewrite", "include", "exclude"]),
  directive: z.string().min(1).max(600),
  evidenceIds: z.array(z.string().max(80)).max(12),
});
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const provider = (v: FormDataEntryValue | null): ProviderName => (isProviderName(v) ? v : "codex");

const s = (form: FormData, name: string) => String(form.get(name) ?? "");
const modeOf = (form: FormData): QualityMode => { const m = form.get("mode"); return isQualityMode(m) ? m : intelConfigFromEnv().defaultMode; };
/** The configured model choice for a quality mode and operation (honors PROREZ_INTEL_* env overrides, LIVE-08). */
const intelChoice = (mode: QualityMode, op: Parameters<typeof modelFor>[2]) => modelFor(mode, intelConfigFromEnv(), op);
const recIds = (form: FormData) => form.getAll("rec").map(String).filter((x) => /^l?rec-[0-9a-f]{14}$/.test(x)).slice(0, 12);

export async function studioAction(form: FormData): Promise<MutationResult<{ id?: string } & Record<string, unknown>>> {
  const gate = await requireMutationAccess();
  if (!gate.ok) return fail(gate.code, gate.message);
  const userId = gate.actor.userId;
  if (!userId) return fail("forbidden", "Sign in to prepare applications.");
  const db = getPrisma();
  const intent = s(form, "intent");
  let result: MutationResult<{ id?: string } & Record<string, unknown>>;
  try {
    result = await dispatch(intent, form, userId, db);
  } catch (error) {
    console.error("[studio] mutation failed", intent, error);
    return fail("unexpected", "The request could not be completed. Nothing was changed.");
  }
  if (result.ok) refresh();
  return result;
}

async function dispatch(intent: string, form: FormData, userId: string, db: ReturnType<typeof getPrisma>): Promise<MutationResult<{ id?: string } & Record<string, unknown>>> {
  switch (intent) {
    case "start": {
      const jobId = id.safeParse(form.get("jobId"));
      if (!jobId.success) return fail("validation", "Choose a job.");
      const r = await startWorkspace(db, userId, jobId.data, s(form, "pageLimit") === "2" ? 2 : 1);
      return r.ok ? { ok: true, value: { id: r.value.applicationId } } : r;
    }
    case "supplement": {
      const p = z.object({ jobId: id, description: z.string().max(60_000), expectedVersion: z.coerce.number().int().min(1) }).safeParse(Object.fromEntries(form));
      return p.success ? supplementDescription(db, userId, p.data) : fail("validation", "Invalid description.");
    }
    case "tailor":
    case "regenerate_section": {
      const applicationId = id.parse(form.get("applicationId"));
      const baseVersionId = id.parse(form.get("baseVersionId"));
      const scope = intent === "tailor" ? "all" : z.string().regex(/^(?:summary|skills|entry:[0-9a-f-]{36})$/).parse(form.get("scope"));
      const instruction = s(form, "instruction").trim().slice(0, 1500);
      const fixKey = s(form, "fixKey").trim().slice(0, 120);
      const fixTitle = s(form, "fixTitle").trim().slice(0, 200);
      // A fix from GPT-6 Luna's review, handed to the writer as a ready-made plan (ids, not aliases).
      const planItems = (() => {
        const raw = s(form, "planItem");
        if (!raw) return null;
        try {
          const parsed = planItemSchema.safeParse(JSON.parse(raw));
          return parsed.success ? [parsed.data] : null;
        } catch { return null; }
      })();
      return enqueueTask(db, userId, {
        applicationId,
        task: intent === "tailor" ? "tailor_resume" : "regenerate_section",
        provider: provider(form.get("provider")),
        payload: { baseVersionId, scope, ...(instruction ? { instruction } : {}), ...(fixKey ? { fixKey } : {}), ...(fixTitle ? { fixTitle } : {}), ...(planItems ? { planItems } : {}) },
        dedupeKey: `${intent}:${baseVersionId}:${scope}${fixKey ? `:${fixKey}` : ""}`,
      });
    }
    case "apply_proposal": {
      const runId = id.parse(form.get("runId"));
      const run = await db.workflowRun.findFirst({ where: { id: runId, userId } });
      const proposal = (run?.result as { proposal?: Proposal } | null)?.proposal;
      if (!proposal) return fail("not_found", "This proposal is no longer available.");
      return applyProposal(db, userId, { runId, decisions: decisionsFromForm(proposal, form) });
    }
    case "dismiss_proposal": return dismissProposal(db, userId, id.parse(form.get("runId")));
    case "save_resume": {
      const parent = await ownedResume(db, userId, id.parse(form.get("parentId")));
      if (!parent) return fail("not_found", "This résumé version no longer exists.");
      return saveResumeEdit(db, userId, { parentId: parent.id, content: resumeFromForm(parent.parsed, form, await loadEvidence(db, userId)) });
    }
    case "apply_safe_fix": {
      const parent = await ownedResume(db, userId, id.parse(form.get("parentId")));
      if (!parent) return fail("not_found", "This résumé version no longer exists.");
      const skills = form.getAll("skill").map(String).map((x) => x.trim()).filter(Boolean).slice(0, 20);
      if (!skills.length) return fail("validation", "Choose at least one verified skill fix.");
      const evidence = await loadEvidence(db, userId);
      const fix = applySafeMasterSkillFix(parent.parsed, skills, evidence);
      if (!fix.ok) return fail("validation", fix.message);
      return saveResumeEdit(db, userId, { parentId: parent.id, content: fix.content });
    }
    case "recommend": {
      const applicationId = id.parse(form.get("applicationId")), artifactId = id.parse(form.get("artifactId"));
      const findings = form.getAll("finding").map(String).map((f) => f.slice(0, 300)).slice(0, 15);
      // An "alignment"-task variant (the task list is a DB constraint): GPT-6 Luna reviews this version.
      return enqueueTask(db, userId, { applicationId, task: "alignment", provider: "codex", payload: { kind: "recommendations", artifactId, findings }, dedupeKey: `recommend:${artifactId}`, label: "GPT-6 Luna's recommended fixes" });
    }
    case "create_starter_draft": {
      const applicationId = id.parse(form.get("applicationId"));
      const pageLimit = s(form, "pageLimit") === "2" ? 2 : 1;
      return createStarterDraft(db, userId, applicationId, pageLimit);
    }
    // --- Resume Intelligence 2.0 -------------------------------------------------------------
    case "intel_fresh_generate": {
      const applicationId = id.parse(form.get("applicationId"));
      const app = await ownedApplication(db, userId, applicationId);
      if (!app) return fail("not_found", "This application workspace no longer exists.");
      const [job, evidence] = await Promise.all([loadJobContext(db, app.jobId), loadEvidence(db, userId)]);
      if (!job) return fail("not_found", "This job no longer exists.");
      if (!evidence.experiences.length) return fail("validation", "Add your experience to the master résumé first.");
      const mode = modeOf(form);
      const cfg = intelConfigFromEnv();
      const choice = intelChoice(mode, "generate");
      const pageLimit: 1 | 2 = s(form, "pageLimit") === "2" ? 2 : 1;
      const instruction = s(form, "instruction").trim().slice(0, 1500);
      const committedFormat = applicationFormat(evidence.letterPreferences as FormatPreferences, applicationId);
      const committedFormatKey = formatKey(committedFormat);
      const expectedFormatKey = s(form, "expectedFormatKey").trim();
      if (expectedFormatKey && expectedFormatKey !== committedFormatKey) {
        return fail("version_conflict", "The template or density changed before generation was queued. Wait a moment for the format to finish saving and try again.");
      }
      const instrTag = instruction ? contentHash({ instruction }).slice(0, 8) : "default";
      return enqueueTask(db, userId, {
        applicationId,
        task: "tailor_resume",
        provider: choice.provider,
        payload: {
          engine: "intel",
          operation: "fresh_generate",
          mode,
          pageLimit,
          format: committedFormat,
          formatKey: committedFormatKey,
          expectedJobHash: job.hash,
          expectedEvidenceHash: evidence.hash,
          requestedModel: choice,
          ...(instruction ? { instruction } : {}),
        },
        dedupeKey: `intel_fresh_generate:${applicationId}:${mode}:${pageLimit}:${committedFormatKey}:${instrTag}`,
        label: `Independent résumé generation (${modeLabel(mode, cfg, "generate")})`,
      });
    }
    case "intel_generate": {
      const applicationId = id.parse(form.get("applicationId")), baseVersionId = id.parse(form.get("baseVersionId"));
      const mode = modeOf(form);
      const cfg = intelConfigFromEnv();
      const choice = intelChoice(mode, "generate");
      const instruction = s(form, "instruction").trim().slice(0, 1500);
      return enqueueTask(db, userId, {
        applicationId, task: "tailor_resume", provider: choice.provider,
        payload: { engine: "intel", mode, baseVersionId, scope: "all", requestedModel: choice, ...(instruction ? { instruction } : {}) },
        dedupeKey: `intel_generate:${baseVersionId}:${mode}`,
        label: `Professional résumé generation (${modeLabel(mode, cfg, "generate")})`,
      });
    }
    case "intel_review": {
      const applicationId = id.parse(form.get("applicationId")), artifactId = id.parse(form.get("artifactId"));
      const mode = modeOf(form);
      const cfg = intelConfigFromEnv();
      const choice = intelChoice(mode, "hiringReview");
      const artifact = await ownedResume(db, userId, artifactId);
      if (!artifact || artifact.applicationId !== applicationId) return fail("not_found", "This résumé version no longer exists.");
      const master = await db.masterResume.findUnique({ where: { userId }, select: { letterPreferences: true } });
      const committedFormat = versionFormat(master?.letterPreferences as FormatPreferences | null, applicationId, artifact);
      const committedFormatKey = formatKey(committedFormat);
      const expectedFormatKey = s(form, "expectedFormatKey").trim();
      if (!artifact.approvedAt && expectedFormatKey && expectedFormatKey !== committedFormatKey) {
        return fail("version_conflict", "The template or density changed before this review was queued. Wait a moment for the format to finish saving and try again.");
      }
      return enqueueTask(db, userId, {
        applicationId,
        task: "alignment",
        provider: choice.provider,
        payload: { kind: "intel_review", artifactId, mode, format: committedFormat, formatKey: committedFormatKey, requestedModel: choice },
        dedupeKey: followUpDedupeKey("resume", artifactId, mode, null, committedFormatKey),
        label: `Résumé review (${modeLabel(mode, cfg, "hiringReview")})`,
      });
    }
    case "intel_apply": {
      const ids = recIds(form);
      if (!ids.length) return fail("validation", "Choose at least one recommendation.");
      return applyResumeRecommendationsAction(db, userId, { checkId: id.parse(form.get("checkId")), recommendationIds: ids, acceptRegressions: form.get("acceptRegressions") === "1" });
    }
    case "intel_revert": {
      const recommendationId = s(form, "rec");
      if (!/^rec-[0-9a-f]{14}$/.test(recommendationId)) return fail("validation", "Choose a change to revert.");
      return revertResumeRecommendationAction(db, userId, { versionId: id.parse(form.get("versionId")), recommendationId });
    }
    case "intel_letter": {
      const p = z.object({ applicationId: id, tone: z.enum(letterTones), length: z.enum(letterLengths), instructions: z.string().max(1000), resumeVersionId: z.string().max(200) }).safeParse(Object.fromEntries(form));
      if (!p.success) return fail("validation", "Choose a tone and length.");
      const mode = modeOf(form);
      const cfg = intelConfigFromEnv();
      const choice = intelChoice(mode, "letterGenerate");
      return enqueueTask(db, userId, {
        applicationId: p.data.applicationId, task: "cover_letter", provider: choice.provider,
        payload: { engine: "intel", mode, requestedModel: choice, options: { tone: p.data.tone, length: p.data.length, instructions: p.data.instructions }, resumeVersionId: p.data.resumeVersionId || null },
        dedupeKey: "cover_letter",
        label: `Cover letter (${modeLabel(mode, cfg, "letterGenerate")})`,
      });
    }
    case "intel_letter_review": {
      const applicationId = id.parse(form.get("applicationId")), artifactId = id.parse(form.get("artifactId"));
      const resumeVersionId = s(form, "resumeVersionId").slice(0, 200) || null;
      const mode = modeOf(form);
      const cfg = intelConfigFromEnv();
      const choice = intelChoice(mode, "letterReview");
      const artifact = await ownedLetter(db, userId, artifactId);
      if (!artifact || artifact.applicationId !== applicationId) return fail("not_found", "This cover letter version no longer exists.");
      const master = await db.masterResume.findUnique({ where: { userId }, select: { letterPreferences: true } });
      const committedFormat = versionFormat(master?.letterPreferences as FormatPreferences | null, applicationId, artifact);
      const committedFormatKey = formatKey(committedFormat);
      const expectedFormatKey = s(form, "expectedFormatKey").trim();
      if (!artifact.approvedAt && expectedFormatKey && expectedFormatKey !== committedFormatKey) {
        return fail("version_conflict", "The template or density changed before this review was queued. Wait a moment for the format to finish saving and try again.");
      }
      return enqueueTask(db, userId, {
        applicationId,
        task: "alignment",
        provider: choice.provider,
        payload: { kind: "intel_letter_review", artifactId, resumeVersionId, mode, format: committedFormat, formatKey: committedFormatKey, requestedModel: choice },
        dedupeKey: followUpDedupeKey("cover_letter", artifactId, mode, resumeVersionId, committedFormatKey),
        label: `Cover letter review (${modeLabel(mode, cfg, "letterReview")})`,
      });
    }
    case "intel_letter_apply": {
      const ids = recIds(form);
      if (!ids.length) return fail("validation", "Choose at least one recommendation.");
      return applyLetterRecommendationsAction(db, userId, { checkId: id.parse(form.get("checkId")), recommendationIds: ids });
    }
    case "ai_consent": {
      await saveGeminiConsent(db, userId, s(form, "grant") === "1");
      return { ok: true, value: {} };
    }
    case "fit_page": {
      const parent = await ownedResume(db, userId, id.parse(form.get("parentId")));
      if (!parent) return fail("not_found", "This résumé version no longer exists.");
      const template = isTemplate(form.get("template")) ? s(form, "template") as TemplateId : DEFAULT_TEMPLATE;
      const fit = fitResumeToPages(parent.parsed, { ...defaultFormat(template), density: form.get("density") === "compact" ? "compact" : "standard" });
      if (!fit.removedBullets && !fit.removedEntries.length) {
        return fail("validation", "Nothing can be trimmed automatically (locked content or each entry is at its minimum). Remove an entry, shorten bullets, or switch to Compact Technical.");
      }
      const r = await saveResumeEdit(db, userId, { parentId: parent.id, content: fit.content });
      return r.ok ? { ok: true, value: { ...r.value, removedBullets: fit.removedBullets, removedEntries: fit.removedEntries.length, fits: fit.fits } } : r;
    }
    case "save_letter": {
      const parent = await ownedLetter(db, userId, id.parse(form.get("parentId")));
      if (!parent) return fail("not_found", "This cover letter version no longer exists.");
      return saveLetterEdit(db, userId, { parentId: parent.id, content: letterFromForm(parent.parsed, form, await loadEvidence(db, userId)) });
    }
    case "restore": return restoreVersion(db, userId, { kind: s(form, "kind") === "cover_letter" ? "cover_letter" : "resume", id: id.parse(form.get("versionId")) });
    case "approve": return approveVersion(db, userId, { kind: s(form, "kind") === "cover_letter" ? "cover_letter" : "resume", id: id.parse(form.get("versionId")), acknowledged: form.getAll("ack").map(String).slice(0, 200) });
    case "letter": {
      // The Quality select routes to the Intelligence pipeline; "standard" keeps the legacy writer.
      if (isQualityMode(s(form, "mode"))) return dispatch("intel_letter", form, userId, db);
      const p = z.object({ applicationId: id, tone: z.enum(letterTones), length: z.enum(letterLengths), instructions: z.string().max(1000), resumeVersionId: z.string().max(200) }).safeParse(Object.fromEntries(form));
      if (!p.success) return fail("validation", "Choose a tone and length.");
      return enqueueTask(db, userId, { applicationId: p.data.applicationId, task: "cover_letter", provider: provider(form.get("provider")),
        payload: { options: { tone: p.data.tone, length: p.data.length, instructions: p.data.instructions }, resumeVersionId: p.data.resumeVersionId || null }, dedupeKey: "cover_letter" });
    }
    case "regenerate_paragraph": {
      const p = z.object({ applicationId: id, letterVersionId: id, index: z.coerce.number().int().min(0).max(7), instructions: z.string().max(1000).default("") }).safeParse(Object.fromEntries(form));
      if (!p.success) return fail("validation", "Invalid paragraph.");
      return enqueueTask(db, userId, { applicationId: p.data.applicationId, task: "regenerate_paragraph", provider: provider(form.get("provider")), payload: p.data, dedupeKey: `paragraph:${p.data.letterVersionId}:${p.data.index}` });
    }
    case "alignment": {
      const applicationId = id.parse(form.get("applicationId")), artifactId = id.parse(form.get("artifactId"));
      const prov = provider(form.get("provider"));
      return enqueueTask(db, userId, { applicationId, task: "alignment", provider: prov, payload: { artifactId }, dedupeKey: `alignment:${artifactId}:${prov}` });
    }
    case "export": {
      const applicationId = id.parse(form.get("applicationId")), artifactId = id.parse(form.get("artifactId"));
      const kind = s(form, "kind") === "cover_letter" ? "cover_letter" : "resume";
      // Approved formatting snapshot by default; "useCurrentFormat" is the owner's explicit choice to export with the application's current format.
      const useCurrentFormat = form.get("useCurrentFormat") === "1";
      return enqueueTask(db, userId, { applicationId, task: "export", payload: { artifactKind: kind, artifactId, useCurrentFormat }, dedupeKey: `export:${artifactId}:${useCurrentFormat ? "current" : "approved"}` });
    }
    case "cancel": return cancelTask(db, userId, id.parse(form.get("runId")));
    case "submit": {
      const p = z.object({ applicationId: id, resumeId: id, coverLetterId: z.string().max(200), submittedOn: date, today: date, applicationUrl: z.string().max(2000), requisitionId: z.string().max(120), note: z.string().max(2000) }).safeParse(Object.fromEntries(form));
      if (!p.success) return fail("validation", "Check the submission details.");
      return markSubmitted(db, userId, { ...p.data, coverLetterId: p.data.coverLetterId || null, applicationUrl: p.data.applicationUrl || null, requisitionId: p.data.requisitionId || null, note: p.data.note || null });
    }
    case "links": {
      const applicationId = id.parse(form.get("applicationId"));
      if (!(await ownedApplication(db, userId, applicationId))) return fail("not_found", "This application workspace no longer exists.");
      return updateApplicationLinks(db, userId, { applicationId, applicationUrl: s(form, "applicationUrl"), requisitionId: s(form, "requisitionId") });
    }
    case "status": {
      const p = z.object({ applicationId: id, expectedStatus: z.enum(SUBMISSION_STATUSES), to: z.enum(SUBMISSION_STATUSES), submittedOn: z.string().max(10), note: z.string().max(2000), today: date }).safeParse(Object.fromEntries(form));
      if (!p.success) return fail("validation", "Invalid status update.");
      if (!(await ownedApplication(db, userId, p.data.applicationId))) return fail("not_found", "This application workspace no longer exists.");
      const r = await changeSubmissionStatus(db, { ...p.data, submittedOn: p.data.submittedOn || null, note: p.data.note || null });
      return r.ok ? { ok: true, value: { id: r.value.id } } : r;
    }
    case "letter_settings": {
      const p = z.object({
        applicationId: id, requirement: z.enum(LETTER_REQUIREMENTS).optional(), displayName: z.string().max(200).optional(),
        notes: z.string().max(2000).optional(), employerNotes: z.string().max(3000).optional(),
        question: z.string().max(600).optional(), answer: z.string().max(2000).optional(), saveFor: z.enum(["application", "reusable", "company", "role"]).optional(),
      }).safeParse(Object.fromEntries(form));
      if (!p.success) return fail("validation", "Invalid letter settings.");
      const d = p.data;
      return saveLetterSettings(db, userId, {
        applicationId: d.applicationId, requirement: d.requirement, notes: d.notes, employerNotes: d.employerNotes,
        displayName: d.displayName === undefined ? undefined : d.displayName.trim() || null,
        answer: d.question && d.answer?.trim() ? { question: d.question, answer: d.answer, scope: d.saveFor ?? "application" } : undefined,
      });
    }
    default: return fail("validation", "Unknown action.");
  }
}

/**
 * Saves the document template choice. Called from the template picker without
 * a page refresh: the picker already shows every template's preview.
 */
export async function setTemplateAction(template: string, opts: { applicationId?: string; density?: string; makeDefault?: boolean } = {}): Promise<MutationResult<{ template: string; density: "standard" | "compact"; formatKey: string }>> {
  const gate = await requireMutationAccess();
  if (!gate.ok) return fail(gate.code, gate.message);
  if (!gate.actor.userId) return fail("forbidden", "Sign in to change the template.");
  if (!isTemplate(template)) return fail("validation", "Unknown template.");
  const db = getPrisma();
  const fmt = { ...defaultFormat(template), density: opts.density === "compact" ? "compact" : "standard" } as const;
  // Without an application (legacy callers) or with makeDefault: the global default for new applications.
  if (!opts.applicationId || opts.makeDefault) await saveTemplatePreference(db, gate.actor.userId, template);
  if (opts.applicationId) {
    if (!(await ownedApplication(db, gate.actor.userId, opts.applicationId))) return fail("not_found", "This application workspace no longer exists.");
    await saveApplicationFormat(db, gate.actor.userId, opts.applicationId, fmt);
  }
  return { ok: true, value: { template, density: fmt.density, formatKey: formatKey(fmt) } };
}
