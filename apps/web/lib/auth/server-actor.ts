/** Server-only bridge between the pure mutation guard and the incoming request. */
import { headers } from "next/headers";
import { resolveDataSource } from "../repositories/source";
import { authMode } from "./mode";
import { checkMutationAccess, checkSessionMutation, mutationsConfigured, type MutationAccess } from "./mutation-guard";
import { getViewer } from "./session";

/**
 * Must be the first call in every Server Action that writes data.
 * local mode: loopback-only single user (unchanged). supabase mode: a valid
 * owner session AND a same-origin request (CSRF defence in depth).
 */
export async function requireMutationAccess(): Promise<MutationAccess> {
  // Cutover write freeze (docs/SUPABASE_SETUP.md): no writes while data is being copied.
  if (process.env.PROREZ_WRITE_FREEZE === "true") return { ok: false, code: "read_only", message: "ProRez is read-only while its database is being migrated. Try again shortly." };
  const h = await headers();
  const dataSource = resolveDataSource(process.env);
  if (authMode(process.env) === "supabase") {
    return checkSessionMutation({ dataSource, viewer: await getViewer(), host: h.get("x-forwarded-host") ?? h.get("host"), origin: h.get("origin") });
  }
  const access = checkMutationAccess({
    dataSource,
    localMutations: process.env.PROREZ_LOCAL_MUTATIONS,
    host: h.get("host"),
    origin: h.get("origin"),
  });
  if (access.ok && !await getViewer()) {
    return { ok: false, code: "forbidden", message: "Sign in to make changes." };
  }
  return access;
}

/** For pages: whether to offer save controls (no request data needed). */
export function getMutationAvailability(): { enabled: boolean; reason: string | null } {
  if (process.env.PROREZ_WRITE_FREEZE === "true") return { enabled: false, reason: "ProRez is read-only during migration." };
  if (authMode(process.env) === "supabase") {
    return resolveDataSource(process.env) === "database" ? { enabled: true, reason: null } : { enabled: false, reason: "Demo fixtures are read-only." };
  }
  const { enabled, reason } = mutationsConfigured({
    dataSource: resolveDataSource(process.env),
    localMutations: process.env.PROREZ_LOCAL_MUTATIONS,
  });
  return { enabled, reason };
}
