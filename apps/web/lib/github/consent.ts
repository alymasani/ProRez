/**
 * Three independent authorisations per repository (M16D):
 *   1. access      – a configured read-only token connection can see it (credentials.ts).
 *   2. analysis    – may its CONTENT be sent to a given external AI provider? Per provider, explicit, default none.
 *   3. disclosure  – may contributions from it appear in résumés? undecided|allowed|denied.
 * Public repositories still default to deterministic-only until the owner opts in per provider; private/internal
 * repositories can never go to any external provider (Gemini included) without a recorded grant.
 */
export interface RepoConsent { visibility: string; status: string; aiAuthorization: unknown; disclosure: string }
export const LOCAL_ANALYSIS = "local" as const;

type Grant = { grantedAt: string; scope?: string };
const grants = (a: unknown): Record<string, Grant> => (a && typeof a === "object" && !Array.isArray(a) ? (a as Record<string, Grant>) : {});

export function mayAnalyse(repo: RepoConsent, provider: string): { allowed: boolean; reason: string } {
  if (repo.status === "excluded" || repo.status === "disconnected" || repo.status === "paused") return { allowed: false, reason: `repository is ${repo.status}` };
  if (provider === LOCAL_ANALYSIS) return { allowed: true, reason: "local deterministic analysis" };
  const g = grants(repo.aiAuthorization)[provider];
  if (!g || typeof g.grantedAt !== "string") return { allowed: false, reason: `no explicit authorisation for provider "${provider}" on this ${repo.visibility} repository` };
  return { allowed: true, reason: `owner authorised "${provider}" on ${g.grantedAt}` };
}

export function grantAnalysis(current: unknown, provider: string, now: Date, scope = "repository"): Record<string, Grant> {
  if (provider === LOCAL_ANALYSIS) return grants(current);
  return { ...grants(current), [provider]: { grantedAt: now.toISOString(), scope } };
}
export function revokeAnalysis(current: unknown, provider: string): Record<string, Grant> {
  const rest = { ...grants(current) };
  delete rest[provider];
  return rest;
}

/** Résumé disclosure is a separate decision: analysis consent never implies it, nor the reverse. */
export const mayDisclose = (repo: Pick<RepoConsent, "disclosure" | "status">) => repo.disclosure === "allowed" && repo.status !== "excluded" && repo.status !== "disconnected";
