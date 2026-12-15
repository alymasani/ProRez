/**
 * CL2/CL4: per-owner letter settings that shape generation, the fact guard, review freshness and readiness.
 * All stored in master_resumes.letter_preferences (JSON; no schema change), next to the existing applicationFormats:
 *
 *   voiceProfile                       Personal Voice Profile (voice-profile.ts)
 *   employerDisplayNames[company]      How the employer's name appears in documents (canonical job.company untouched)
 *   employerNotes[company]             Sourced facts the owner saved about an employer (text with source URLs and dates)
 *   applicationLetters[applicationId]  { requirement: required | optional | omitted, notes: string }
 */
import { createHash } from "node:crypto";
import { displayEmployerName } from "../jobs/employer-display";
import { z } from "zod";
import type { LetterGuardOptions } from "./facts";
import type { Evidence } from "./master";
import { confirmedMotivations, readVoiceProfile, voiceBlock, voiceHash, type VoiceProfile, type VoiceTarget } from "./voice-profile";

export const LETTER_REQUIREMENTS = ["required", "optional", "omitted"] as const;
export type LetterRequirement = (typeof LETTER_REQUIREMENTS)[number];
export const applicationLetterSchema = z.strictObject({ requirement: z.enum(LETTER_REQUIREMENTS).default("optional"), notes: z.string().max(2000).default("") });
export type ApplicationLetter = z.infer<typeof applicationLetterSchema>;

type Prefs = Evidence["letterPreferences"] & Record<string, unknown>;
const rec = (x: unknown): Record<string, unknown> => (x && typeof x === "object" && !Array.isArray(x) ? (x as Record<string, unknown>) : {});
const key = (company: string) => company.trim().toLowerCase();

export function employerDisplayName(prefs: unknown, company: string): string | null {
  const m = rec(rec(prefs).employerDisplayNames);
  const v = m[key(company)];
  return typeof v === "string" && v.trim() ? v.trim().slice(0, 200) : null;
}
export function employerNotes(prefs: unknown, company: string): string {
  const v = rec(rec(prefs).employerNotes)[key(company)];
  return typeof v === "string" ? v.slice(0, 3000) : "";
}
export function applicationLetter(prefs: unknown, applicationId: string | null): ApplicationLetter {
  const raw = applicationId ? rec(rec(prefs).applicationLetters)[applicationId] : undefined;
  const p = applicationLetterSchema.safeParse(raw ?? {});
  return p.success ? p.data : applicationLetterSchema.parse({});
}

export interface LetterSettings {
  profile: VoiceProfile; target: VoiceTarget; display: string | null; notes: string; employerNotes: string; requirement: LetterRequirement;
  /** The prompt block (confirmed, applicable items only). */
  voice: string;
  guard: LetterGuardOptions;
  /** Binds a letter review to the profile, notes and employer facts it saw. */
  profileHash: string;
}

export function letterSettings(evidence: Pick<Evidence, "letterPreferences">, applicationId: string | null, job: { company: string }): LetterSettings {
  const prefs = evidence.letterPreferences as Prefs;
  const profile = readVoiceProfile(prefs);
  const target: VoiceTarget = { applicationId, company: job.company };
  const app = applicationLetter(prefs, applicationId);
  const normalized = displayEmployerName(job.company);
  const display = employerDisplayName(prefs, job.company) ?? (normalized && normalized !== job.company.trim() ? normalized : null);
  const notes = employerNotes(prefs, job.company);
  const guard: LetterGuardOptions = { motivations: confirmedMotivations(profile, target, app.notes), employerFacts: notes, companyNames: display ? [display] : [] };
  const profileHash = createHash("sha256").update(JSON.stringify([voiceHash(profile, target, app.notes), notes, display])).digest("hex").slice(0, 16);
  return { profile, target, display, notes: app.notes, employerNotes: notes, requirement: app.requirement, voice: voiceBlock(profile, target, app.notes), guard, profileHash };
}

/** Pure preference patches (the caller persists them under the owner's preferences lock). */
export const withDisplayName = (prefs: Record<string, unknown>, company: string, name: string | null) => {
  const m = { ...rec(prefs.employerDisplayNames) };
  if (name && name.trim() && name.trim() !== company) m[key(company)] = name.trim().slice(0, 200); else delete m[key(company)];
  return { ...prefs, employerDisplayNames: m };
};
export const withApplicationLetter = (prefs: Record<string, unknown>, applicationId: string, patch: Partial<ApplicationLetter>) => {
  const m = { ...rec(prefs.applicationLetters) };
  m[applicationId] = applicationLetterSchema.parse({ ...applicationLetter(prefs, applicationId), ...patch });
  return { ...prefs, applicationLetters: m };
};
export const withEmployerNotes = (prefs: Record<string, unknown>, company: string, text: string) => {
  const m = { ...rec(prefs.employerNotes) };
  if (text.trim()) m[key(company)] = text.trim().slice(0, 3000); else delete m[key(company)];
  return { ...prefs, employerNotes: m };
};
