/**
 * Quick Apply preflight: cheap deterministic checks before any model call.
 *
 * Hard blocks (nothing is queued): unknown / demo / dismissed / expired job, no description to tailor to, no master
 * evidence, provider unavailable (consent, availability, budget), concurrency or the optional daily cap.
 * Concerns (shown, never blocking): eligibility wording found in the posting (work authorization, citizenship or
 * clearance, enrolment / return-to-study, term length, location / relocation), stored recommendation gates, a thin
 * description. A low recommendation or assessment score is never a block: stretch roles are the owner's call.
 */
import type { Prisma, PrismaClient } from "../generated/prisma/client";
import { loadEvidence } from "../studio/master";
import { aiPreflight, loadJobContext } from "../studio/service";
import { intelConfigFromEnv, modelFor } from "../intelligence/config";
import type { ProviderName } from "../studio/providers";
import { quickApplyPrefs, type QuickApplyPrefs } from "./config";

type Db = PrismaClient | Prisma.TransactionClient;

export interface Concern { id: string; label: string; quote: string }

const RULES: { id: string; label: string; re: RegExp }[] = [
  { id: "work_authorization", label: "Work authorization", re: /\b(?:legally (?:eligible|entitled|authori[sz]ed) to work|eligib(?:le|ility) to work|work (?:permit|authori[sz]ation)|right to work|visa sponsorship|sponsorship (?:is )?(?:not )?(?:available|provided))\b[^.\n]{0,120}/i },
  { id: "citizenship", label: "Citizenship, permanent residence or security clearance", re: /\b(?:canadian citizen(?:ship)?|permanent resident|citizenship is required|security clearance|reliability status|controlled goods|itar)\b[^.\n]{0,120}/i },
  { id: "enrolment", label: "Enrolment / return to study", re: /\b(?:currently enrolled|returning to (?:school|studies|full-time studies)|must be (?:a )?(?:full-time )?student|enrolled in (?:a|an) (?:co-?op|post-secondary)|graduat(?:e|ing|ion) (?:date|in|between|by)|recent graduate)\b[^.\n]{0,120}/i },
  { id: "term_length", label: "Required term length", re: /\b(?:\d{1,2}|four|eight|twelve|sixteen)[ -](?:month|week)s?\b[^.\n]{0,80}(?:term|internship|co-?op|work term|placement)?/i },
  { id: "location", label: "Location or relocation", re: /\b(?:must (?:be (?:located|based)|reside|relocate)|relocation (?:is )?(?:required|not provided|assistance)|on-?site (?:\d|five|four|three) days|in-office requirement)\b[^.\n]{0,120}/i },
];

const LETTER_REQUESTED = /\b(?:cover letter|letter of (?:intent|interest|motivation))\b[^.\n]{0,40}(?:required|must|please|include|attach|submit|along with)|\b(?:required|must|please|include|attach|submit)\b[^.\n]{0,40}\bcover letter\b/i;

/** Eligibility wording quoted from the posting (pure). */
export function eligibilityConcerns(text: string): Concern[] {
  const out: Concern[] = [];
  for (const r of RULES) {
    const m = r.re.exec(text);
    if (m) out.push({ id: r.id, label: r.label, quote: m[0].replace(/\s+/g, " ").trim().slice(0, 160) });
  }
  return out;
}

/** The posting explicitly asks for a cover letter (pure). */
export const letterRequested = (text: string) => LETTER_REQUESTED.test(text);

export type Preflight =
  | { ok: true; jobId: string; concerns: Concern[]; letterRequested: boolean; prefs: QuickApplyPrefs; provider: ProviderName; existingDraft: { resumeId: string; version: string } | null }
  | { ok: false; reason: string };

export async function quickApplyPreflight(db: PrismaClient, userId: string, jobId: string, now = new Date()): Promise<Preflight> {
  const posting = await db.jobPosting.findUnique({ where: { id: jobId }, select: { id: true, isDemo: true, discoveryStatus: true, application: { select: { id: true, userId: true } } } });
  if (!posting || posting.isDemo) return { ok: false, reason: "This job is no longer in ProRez." };
  if (posting.application?.userId && posting.application.userId !== userId) return { ok: false, reason: "This job is no longer in ProRez." };
  if (posting.discoveryStatus === "expired") return { ok: false, reason: "This posting has expired (no longer on the employer's board). Nothing was generated." };
  if (posting.discoveryStatus === "dismissed") return { ok: false, reason: "You dismissed this job. Restore it in ProRez before preparing an application." };
  const job = await loadJobContext(db, jobId);
  if (!job) return { ok: false, reason: "This job is no longer in ProRez." };
  const completeness = job.completeness.status;
  if (completeness === "missing") return { ok: false, reason: "This posting has no description to tailor to. Open it in ProRez and paste the description first." };
  const evidence = await loadEvidence(db, userId);
  if (!evidence.experiences.length) return { ok: false, reason: "Your master résumé has no experience yet. Add it in ProRez first." };
  const prefs = quickApplyPrefs(evidence.letterPreferences);
  const provider = modelFor(intelConfigFromEnv().defaultMode, intelConfigFromEnv(), "generate").provider as ProviderName;
  const blocked = await aiPreflight(db, userId, provider);
  if (blocked) return { ok: false, reason: blocked };
  const appId = posting.application?.id ?? null;
  const preparing = await db.applicationPackage.count({ where: { userId, status: "preparing", ...(appId ? { applicationId: { not: appId } } : {}) } });
  if (preparing >= prefs.maxConcurrent) return { ok: false, reason: `${preparing} packages are already being prepared (your limit is ${prefs.maxConcurrent}). Try again when one is ready.` };
  if (prefs.dailyLimit) {
    const since = new Date(now.getTime() - 24 * 3600_000);
    const today = await db.applicationPackage.count({ where: { userId, createdAt: { gte: since } } });
    if (today >= prefs.dailyLimit) return { ok: false, reason: `You set a limit of ${prefs.dailyLimit} new packages per 24 hours. It resets as older ones age out.` };
  }
  const text = [job.description ?? "", ...job.qualifications, ...job.responsibilities].join("\n");
  const concerns = eligibilityConcerns(text);
  const rec = await db.jobRecommendation.findUnique({ where: { userId_jobId: { userId, jobId } }, select: { gates: true } });
  const gates = Array.isArray(rec?.gates) ? (rec.gates as unknown[]).filter((g): g is string => typeof g === "string") : [];
  for (const g of gates.slice(0, 3)) if (!concerns.some((c) => g.toLowerCase().includes(c.quote.toLowerCase().slice(0, 30)))) concerns.push({ id: "recommendation_gate", label: "Recommendation check", quote: g.slice(0, 160) });
  if (completeness === "incomplete") concerns.push({ id: "thin_description", label: "Short posting", quote: "The stored description is short; the résumé can only target what it says." });
  const draft = appId ? await db.resumeArtifact.findFirst({ where: { applicationId: appId, userId }, orderBy: { createdAt: "desc" }, select: { id: true, version: true } }) : null;
  return { ok: true, jobId, concerns, letterRequested: letterRequested(text), prefs, provider, existingDraft: draft ? { resumeId: draft.id, version: draft.version } : null };
}

export type { Db as PreflightDb };
