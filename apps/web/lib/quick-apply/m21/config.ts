/**
 * M21 Authorized Quick Apply: activation flags and invariants.
 *
 * Both flags are strictly OFF by default. During this milestone:
 * - Production automatic submission stays disabled (`PROREZ_M21_AUTO_SUBMIT` unset).
 * - Manual submission and every existing M19/M20 safeguard remain in force.
 * - The daily tailored résumé generation target (~10/day) is a generation capacity target only;
 *   it is NEVER a blanket authorization to submit applications automatically.
 */

const isOn = (raw: string | undefined) => ["on", "true", "1"].includes((raw ?? "").trim().toLowerCase());

/** Enables M21 portal preflight, complete application snapshots, and approval-bound authorization storage. Default OFF. */
export const m21AuthorizedApplyEnabled = (env: Readonly<Record<string, string | undefined>> = process.env): boolean =>
  isOn(env.PROREZ_M21_AUTHORIZED_APPLY);

/**
 * Enables the M21 provider-specific submission execution foundation.
 * Requires BOTH `PROREZ_M21_AUTHORIZED_APPLY=on` AND `PROREZ_M21_AUTO_SUBMIT=on`.
 * Strictly OFF in production until separately security-reviewed and owner-approved.
 */
export const m21AutoSubmitEnabled = (env: Readonly<Record<string, string | undefined>> = process.env): boolean =>
  m21AuthorizedApplyEnabled(env) && isOn(env.PROREZ_M21_AUTO_SUBMIT);

/** Target daily tailored résumé generation capacity (informational; never a submission authorization). */
export const M21_DAILY_RESUME_GENERATION_TARGET = 10;

/** Default lifetime for a complete-application submission authorization before it becomes stale. */
export const M21_DEFAULT_AUTH_TTL_MINUTES = 60 * 24; // 24 hours
