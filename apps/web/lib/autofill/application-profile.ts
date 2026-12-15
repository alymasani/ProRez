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
export type JurisdictionCode = (typeof JURISDICTIONS)[number];

export const workAuthorizationEntrySchema = z.object({
  jurisdiction: z.enum(JURISDICTIONS),
  legallyAuthorized: z.boolean().nullable().default(null),
  requiresSponsorship: z.boolean().nullable().default(null),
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
      openToRelocate: z.boolean().nullable().optional().default(null),
    })
    .default({ referralSource: null, openToRelocate: null }),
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
      entry.legallyAuthorized !== null || entry.requiresSponsorship !== null
        ? entry.confirmedAt ?? now.toISOString()
        : null,
  }));
  const profile: ApplicationProfile = {
    ...parsed.data,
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
