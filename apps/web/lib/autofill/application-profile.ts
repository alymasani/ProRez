/**
 * M21 Application Profile: centralized, explicitly owner-confirmed application identity & preferences.
 *
 * Stored inside the existing `master_resumes.letter_preferences.applicationProfile` JSON document in
 * Supabase (extends Master Profile without duplicating candidate records or requiring a new table).
 *
 * Safety invariants:
 * - Legal name components (`legalFirstName`, `middleName`, `legalLastName`) and `preferredName` are
 *   NEVER inferred by splitting a résumé header.
 * - Jurisdiction-specific work authorization / sponsorship entries are sensitive: they are surfaced
 *   as owner-confirmed reference values during review, NEVER auto-filled onto employer forms.
 */
import { z } from "zod";
import type { PrismaClient } from "../generated/prisma/client";

const optText = (max = 200) =>
  z.string().trim().max(max).transform((s) => (s.length ? s : null)).nullable().optional().default(null);

export const JURISDICTIONS = ["CA", "US", "GB", "EU"] as const;
export const WORK_ARRANGEMENTS = ["remote", "hybrid", "onsite"] as const;
export type WorkArrangement = (typeof WORK_ARRANGEMENTS)[number];

/** Time-sensitive preferences go stale: after this many days ProRez asks again instead of reusing them. */
export const PREFERENCE_RECONFIRM_DAYS = 180;
export const INTERNSHIP_RECONFIRM_DAYS = 120;

const month = z
  .string()
  .trim()
  .regex(/^(\d{4}-(0[1-9]|1[0-2]))?$/, "Use YYYY-MM.")
  .transform((s) => (s.length ? s : null))
  .nullable()
  .optional()
  .default(null);

/** True when a time-sensitive group was confirmed recently enough to reuse. */
export function isFresh(confirmedAt: string | null | undefined, days: number, now: Date): boolean {
  if (!confirmedAt) return false;
  const age = now.getTime() - new Date(confirmedAt).getTime();
  return age >= 0 && age <= days * 86_400_000;
}
export type JurisdictionCode = (typeof JURISDICTIONS)[number];

export const workAuthorizationEntrySchema = z.object({
  jurisdiction: z.enum(JURISDICTIONS),
  legallyAuthorized: z.boolean().nullable().default(null),
  /** Requires sponsorship now OR in the future (the usual form wording). */
  requiresSponsorship: z.boolean().nullable().default(null),
  /** Requires sponsorship to start work now (separate fact; optional). */
  requiresSponsorshipNow: z.boolean().nullable().optional().default(null),
  /** Owner explicitly allowed these answers to be filled automatically (also needs PROREZ_AUTOFILL_WORK_AUTH=on). */
  autofillApproved: z.boolean().optional().default(false),
  confirmedAt: z.string().nullable().default(null),
});
export type WorkAuthorizationEntry = z.infer<typeof workAuthorizationEntrySchema>;

export const applicationProfileSchema = z.object({
  legalFirstName: optText(100),
  middleName: optText(100),
  legalLastName: optText(100),
  preferredName: optText(100),
  email: optText(200),
  phone: optText(60),
  city: optText(100),
  provinceOrState: optText(100),
  country: optText(100),
  linkedinUrl: optText(300),
  githubUrl: optText(300),
  portfolioUrl: optText(300),
  currentEmployer: optText(160),
  currentTitle: optText(160),
  commonPreferences: z
    .object({
      referralSource: optText(160),
      /** Willingness to relocate (a preference). */
      openToRelocate: z.boolean().nullable().optional().default(null),
      /** Ability to relocate (a fact; never derived from willingness). */
      ableToRelocate: z.boolean().nullable().optional().default(null),
      /** Places the owner would relocate to or work in (free text, e.g. "Calgary", "Toronto", "Remote in Canada"). */
      preferredLocations: z.array(z.string().trim().min(1).max(80)).max(12).optional().default([]),
      /** Work arrangements the owner accepts. */
      workArrangements: z.array(z.enum(WORK_ARRANGEMENTS)).max(3).optional().default([]),
      confirmedAt: z.string().nullable().optional().default(null),
    })
    .default({ referralSource: null, openToRelocate: null, ableToRelocate: null, preferredLocations: [], workArrangements: [], confirmedAt: null }),
  /** Time-sensitive internship availability (reconfirm after INTERNSHIP_RECONFIRM_DAYS). */
  internship: z
    .object({
      availableFrom: month,
      availableUntil: month,
      preferredDurationMonths: z.number().int().min(1).max(24).nullable().optional().default(null),
      acceptableDurationsMonths: z.array(z.number().int().min(1).max(24)).max(6).optional().default([]),
      confirmedAt: z.string().nullable().optional().default(null),
    })
    .default({ availableFrom: null, availableUntil: null, preferredDurationMonths: null, acceptableDurationsMonths: [], confirmedAt: null }),
  /** Expected graduation (overrides the master education end date for "expected graduation" questions). */
  education: z
    .object({
      expectedGraduation: month,
      confirmedAt: z.string().nullable().optional().default(null),
    })
    .default({ expectedGraduation: null, confirmedAt: null }),
  workAuthorizationByJurisdiction: z.array(workAuthorizationEntrySchema).max(8).default([]),
  updatedAt: z.string().nullable().optional().default(null),
});

export type ApplicationProfile = z.infer<typeof applicationProfileSchema>;

export function emptyApplicationProfile(): ApplicationProfile {
  return applicationProfileSchema.parse({});
}

export function readApplicationProfile(letterPreferences: unknown): ApplicationProfile {
  const raw =
    letterPreferences && typeof letterPreferences === "object"
      ? (letterPreferences as Record<string, unknown>).applicationProfile
      : undefined;
  const parsed = applicationProfileSchema.safeParse(raw ?? {});
  return parsed.success ? parsed.data : emptyApplicationProfile();
}

/** Saves the owner's Application Profile into `master_resumes.letter_preferences.applicationProfile` (narrow projection). */
export async function saveApplicationProfile(
  db: PrismaClient,
  userId: string,
  input: unknown,
  now = new Date(),
): Promise<{ ok: true; profile: ApplicationProfile } | { ok: false; message: string }> {
  const parsed = applicationProfileSchema.safeParse(input);
  if (!parsed.success) {
    return { ok: false, message: parsed.error.issues[0]?.message ?? "Invalid application profile values." };
  }
  const normalizedAuth = parsed.data.workAuthorizationByJurisdiction.map((entry) => ({
    ...entry,
    confirmedAt:
      entry.legallyAuthorized !== null || entry.requiresSponsorship !== null || entry.requiresSponsorshipNow !== null
        ? entry.confirmedAt ?? now.toISOString()
        : null,
    // Autofill approval is meaningless without a confirmed answer.
    autofillApproved: entry.autofillApproved && (entry.legallyAuthorized !== null || entry.requiresSponsorship !== null || entry.requiresSponsorshipNow !== null),
  }));
  // Stamp each time-sensitive group when it holds a value (kept when unchanged, so staleness is real).
  const stamp = <T extends { confirmedAt?: string | null }>(g: T, hasValue: boolean): T => ({ ...g, confirmedAt: hasValue ? g.confirmedAt ?? now.toISOString() : null });
  const cp = parsed.data.commonPreferences;
  const ip = parsed.data.internship;
  const ep = parsed.data.education;
  const profile: ApplicationProfile = {
    ...parsed.data,
    commonPreferences: stamp(cp, cp.openToRelocate !== null || cp.ableToRelocate !== null || cp.preferredLocations.length > 0 || cp.workArrangements.length > 0),
    internship: stamp(ip, !!(ip.availableFrom || ip.availableUntil || ip.preferredDurationMonths || ip.acceptableDurationsMonths.length)),
    education: stamp(ep, !!ep.expectedGraduation),
    workAuthorizationByJurisdiction: normalizedAuth,
    updatedAt: now.toISOString(),
  };

  // Row-locked transaction matches `updatePreferences` in `lib/studio/service.ts` so concurrent
  // Application Profile and Voice Profile saves serialize cleanly and never overwrite each other.
  // Does not invalidate Studio evidence cache (Application Profile is independent of résumé evidence).
  await db.$transaction(async (tx) => {
    await tx.masterResume.createMany({ data: [{ userId, letterPreferences: {} }], skipDuplicates: true });
    await tx.$queryRaw`SELECT user_id FROM master_resumes WHERE user_id = ${userId} FOR UPDATE`;
    const existing = await tx.masterResume.findUnique({
      where: { userId },
      select: { letterPreferences: true },
    });
    const basePrefs =
      existing?.letterPreferences && typeof existing.letterPreferences === "object"
        ? (existing.letterPreferences as Record<string, unknown>)
        : {};
    const nextPrefs = { ...basePrefs, applicationProfile: profile };
    await tx.masterResume.update({
      where: { userId },
      data: { letterPreferences: nextPrefs as object },
    });
  });
  return { ok: true, profile };
}

/** Canadian provinces/territories and US states canonical 2-letter code -> full name map. */
export const CA_PROVINCES: Record<string, string> = {
  AB: "Alberta",
  BC: "British Columbia",
  MB: "Manitoba",
  NB: "New Brunswick",
  NL: "Newfoundland and Labrador",
  NS: "Nova Scotia",
  NT: "Northwest Territories",
  NU: "Nunavut",
  ON: "Ontario",
  PE: "Prince Edward Island",
  QC: "Quebec",
  SK: "Saskatchewan",
  YT: "Yukon",
};

export const US_STATES: Record<string, string> = {
  AL: "Alabama", AK: "Alaska", AZ: "Arizona", AR: "Arkansas", CA: "California", CO: "Colorado",
  CT: "Connecticut", DE: "Delaware", DC: "District of Columbia", FL: "Florida", GA: "Georgia",
  HI: "Hawaii", ID: "Idaho", IL: "Illinois", IN: "Indiana", IA: "Iowa", KS: "Kansas",
  KY: "Kentucky", LA: "Louisiana", ME: "Maine", MD: "Maryland", MA: "Massachusetts", MI: "Michigan",
  MN: "Minnesota", MS: "Mississippi", MO: "Missouri", MT: "Montana", NE: "Nebraska", NV: "Nevada",
  NH: "New Hampshire", NJ: "New Jersey", NM: "New Mexico", NY: "New York", NC: "North Carolina",
  ND: "North Dakota", OH: "Ohio", OK: "Oklahoma", OR: "Oregon", PA: "Pennsylvania", RI: "Rhode Island",
  SC: "South Carolina", SD: "South Dakota", TN: "Tennessee", TX: "Texas", UT: "Utah", VT: "Vermont",
  VA: "Virginia", WA: "Washington", WV: "West Virginia", WI: "Wisconsin", WY: "Wyoming",
};

const ALL_REGIONS: Record<string, string> = { ...CA_PROVINCES, ...US_STATES };
const NAME_TO_CODE = new Map<string, string>(
  Object.entries(ALL_REGIONS).map(([code, name]) => [name.toLowerCase(), code]),
);

/**
 * Returns canonical equivalent representations for a Canadian province or US state (e.g. "AB" -> ["ab", "alberta", "alberta ab"]).
 * Returns an empty array if the input is not a recognized CA/US region.
 */
export function regionAliases(raw: string): string[] {
  const trimmed = raw.trim();
  if (!trimmed) return [];
  const upper = trimmed.toUpperCase();
  const lower = trimmed.toLowerCase();
  const code = ALL_REGIONS[upper] ? upper : NAME_TO_CODE.get(lower) ?? null;
  if (!code) return [];
  const full = ALL_REGIONS[code].toLowerCase();
  return [...new Set([code.toLowerCase(), full, `${full} ${code.toLowerCase()}`, `${code.toLowerCase()} ${full}`])];
}
