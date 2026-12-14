/**
 * M19 Quick Apply: activation flag and owner preferences.
 *
 * - `PROREZ_QUICK_APPLY=on` turns the feature on (default off). Off: no Quick Apply button on alerts, package
 *   callbacks answer "not enabled", the package coordinator does nothing, and the web panel is hidden. Existing
 *   alerts, Studio and tracking behave exactly as before.
 * - Owner preferences live in `master_resumes.letter_preferences.quickApply` (same JSON document as the other Studio
 *   preferences; no migration). Every field has a safe default.
 */
import { z } from "zod";

export const quickApplyEnabled = (env: Readonly<Record<string, string | undefined>> = process.env) =>
  ["on", "true", "1"].includes((env.PROREZ_QUICK_APPLY ?? "").trim().toLowerCase());

export const LETTER_MODES = ["with_letter", "resume_only"] as const;
export type LetterMode = (typeof LETTER_MODES)[number];

export const quickApplyPrefsSchema = z.object({
  /** Default package: "auto" = with a cover letter only when the posting asks for one. */
  defaultLetterMode: z.enum(["auto", "with_letter", "resume_only"]).default("auto"),
  /** Send the PDFs into the private Telegram chat automatically when the package is ready (explicit consent; off by default). */
  sendDocuments: z.boolean().default(false),
  /** Wait for the résumé (and letter) reviews before the ready notification. Off: notify as soon as the résumé exists. */
  waitForCritique: z.boolean().default(true),
  /** Packages preparing at once (each one queues its tasks on the single Studio lane). */
  maxConcurrent: z.number().int().min(1).max(10).default(3),
  /** Optional daily cap on new packages; null = none (owner-triggered packages are not capped by default). */
  dailyLimit: z.number().int().min(1).max(100).nullable().default(null),
  /** Package messages are owner-requested replies: they ignore quiet hours unless this is on. */
  respectQuietHours: z.boolean().default(false),
  /** M20E: one notifying Telegram line when the employer's site needs you (sign-in, verification, CAPTCHA). Off by
   *  default: the extension sees those pages in your own browser, so you are usually already there. */
  notifyBlockers: z.boolean().default(false),
}).catch({ defaultLetterMode: "auto", sendDocuments: false, waitForCritique: true, maxConcurrent: 3, dailyLimit: null, respectQuietHours: false, notifyBlockers: false });
export type QuickApplyPrefs = z.infer<typeof quickApplyPrefsSchema>;

export function quickApplyPrefs(letterPreferences: unknown): QuickApplyPrefs {
  const raw = letterPreferences && typeof letterPreferences === "object" ? (letterPreferences as Record<string, unknown>).quickApply : undefined;
  return quickApplyPrefsSchema.parse(raw ?? {});
}

/** The package the owner gets by default for a posting. */
export function defaultLetterMode(prefs: QuickApplyPrefs, letterRequested: boolean): LetterMode {
  if (prefs.defaultLetterMode === "auto") return letterRequested ? "with_letter" : "resume_only";
  return prefs.defaultLetterMode;
}

/** Telegram Option B (2026-12-14): one persistent panel per application, silent routine updates. Off unless "v2". */
export const telegramPanelV2 = (env: Readonly<Record<string, string | undefined>> = process.env) => env.PROREZ_TELEGRAM_PANEL === "v2";
