/** Auth mode (Milestone 4A): "local" (default, single user, loopback writes) or "supabase" (accounts, sessions). */
export type AuthMode = "local" | "supabase";

export function authMode(env: Readonly<Record<string, string | undefined>>): AuthMode {
  const v = (env.PROREZ_AUTH_MODE ?? "local").trim().toLowerCase();
  if (v !== "local" && v !== "supabase") throw new Error(`Invalid PROREZ_AUTH_MODE "${env.PROREZ_AUTH_MODE}": use local or supabase.`);
  return v;
}

export const SESSION_COOKIES = { access: "prorez_at", refresh: "prorez_rt", expires: "prorez_exp" } as const;

/** Paths reachable without a session in supabase mode. */
export function isPublicPath(pathname: string): boolean {
  return pathname === "/login" || pathname.startsWith("/_next/") || pathname === "/favicon.ico" || pathname === "/api/health";
}

/** Decodes a JWT's `exp` without verifying (proxy refresh timing only; validation happens server-side). */
export function jwtExpiry(token: string): number | null {
  const part = token.split(".")[1];
  if (!part) return null;
  try {
    const json = JSON.parse(Buffer.from(part.replace(/-/g, "+").replace(/_/g, "/"), "base64").toString("utf8")) as { exp?: unknown };
    return typeof json.exp === "number" ? json.exp : null;
  } catch {
    return null;
  }
}
