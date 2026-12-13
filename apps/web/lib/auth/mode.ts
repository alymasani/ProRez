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
  return pathname === "/login" || pathname.startsWith("/_next/") || pathname === "/favicon.ico" || pathname === "/api/health" ||
    // M20 extension API: authenticated per request by device token + extension origin (never by cookie).
    pathname.startsWith("/api/extension/");
}

/**
 * Whether session cookies get the Secure flag. Always over HTTPS; on plain-http
 * loopback (127.0.0.1 / localhost) never: the cookie cannot leave the machine there,
 * and Safari silently drops Secure cookies on http (every navigation then lost the session).
 */
export function cookieSecure(env: Readonly<Record<string, string | undefined>>, host: string | null, protocol: string | null): boolean {
  if (protocol === "https") return true;
  const hostname = (host ?? "").replace(/:\d+$/, "").replace(/^\[|\]$/g, "").toLowerCase();
  if (["127.0.0.1", "localhost", "::1"].includes(hostname)) return false;
  return env.NODE_ENV === "production" || env.PROREZ_COOKIE_SECURE === "true";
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
