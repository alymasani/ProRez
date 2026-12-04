/**
 * Server-side session handling (Milestone 4A). The data-access layer and every
 * Server Action call into here; `proxy.ts` only does an optimistic redirect.
 *
 * supabase mode: the access token (httpOnly cookie) is validated against
 * Supabase Auth on the server (cached for 60 s by token hash), then mapped to
 * a ProRez account. local mode: the implicit local owner.
 */
import { createHash } from "node:crypto";
import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import { getPrisma } from "../db/client";
import { createSupabaseClient, supabaseConfigFromEnv, type SupabaseSession } from "../supabase/rest";
import { ensureAppUser, LOCAL_OWNER_ID, ownerEmails, type Viewer } from "./accounts";
import { authMode, cookieSecure, SESSION_COOKIES } from "./mode";

const CACHE_MS = 60_000;
const cache = new Map<string, { viewer: Viewer; until: number }>();

export function supabase() {
  const config = supabaseConfigFromEnv(process.env);
  if (!config) throw new Error("PROREZ_AUTH_MODE=supabase needs SUPABASE_URL and SUPABASE_PUBLISHABLE_KEY.");
  return createSupabaseClient(config);
}

export async function getViewer(): Promise<Viewer | null> {
  if (authMode(process.env) === "local") {
    const database = process.env.DATABASE_URL;
    if (database && !["localhost", "127.0.0.1", "[::1]"].includes(new URL(database).hostname)) {
      throw new Error("A remote database requires PROREZ_AUTH_MODE=supabase.");
    }
    const host = (await headers()).get("host");
    try {
      if (!host || !["localhost", "127.0.0.1", "[::1]"].includes(new URL(`http://${host}`).hostname)) return null;
    } catch { return null; }
    return { userId: LOCAL_OWNER_ID, role: "owner", email: null, mode: "local" };
  }
  const token = (await cookies()).get(SESSION_COOKIES.access)?.value;
  if (!token) return null;
  const key = createHash("sha256").update(token).digest("hex");
  const hit = cache.get(key);
  if (hit && hit.until > Date.now()) return hit.viewer;
  let user;
  try {
    user = await supabase().getUser(token);
  } catch {
    cache.delete(key);
    return null;
  }
  const viewer = await ensureAppUser(getPrisma(), { subject: user.id, email: user.email, owners: ownerEmails(process.env), confirmed: user.confirmed, adoptLocal: process.env.PROREZ_ADOPT_LOCAL_OWNER === "true" });
  if (cache.size > 500) cache.clear();
  cache.set(key, { viewer, until: Date.now() + CACHE_MS });
  return viewer;
}

/** For pages and data reads: the instance owner, or a redirect to sign in. */
export async function requireOwner(): Promise<Viewer> {
  const viewer = await getViewer();
  if (!viewer) redirect("/login");
  if (viewer.role !== "owner") redirect("/login?error=not_authorized");
  return viewer;
}

const secure = async () => {
  const h = await headers();
  return cookieSecure(process.env, h.get("x-forwarded-host") ?? h.get("host"), h.get("x-forwarded-proto") ?? "http");
};

export async function writeSessionCookies(session: SupabaseSession): Promise<void> {
  const c = await cookies();
  const opts = { httpOnly: true, sameSite: "lax" as const, secure: await secure(), path: "/" };
  c.set(SESSION_COOKIES.access, session.accessToken, { ...opts, maxAge: Math.max(60, session.expiresAt - Math.floor(Date.now() / 1000)) });
  c.set(SESSION_COOKIES.refresh, session.refreshToken, { ...opts, maxAge: 60 * 60 * 24 * 30 });
}

export async function clearSessionCookies(): Promise<void> {
  const c = await cookies();
  for (const name of Object.values(SESSION_COOKIES)) c.delete(name);
}

/** Test hook. */
export function clearSessionCache() {
  cache.clear();
}
