/**
 * ProRez accounts (Milestone 4A). An authenticated subject (Supabase user id,
 * or "local" in single-user mode) maps to one `app_users` row.
 *
 * Instance ownership: ProRez is a personal app. Only the local owner, or a
 * Supabase account whose verified email is the sole PROREZ_OWNER_EMAILS entry, is an
 * `owner` and may see owner data. Any other signed-in account is a `member`
 * with no access to personal data (fails closed when the list is empty).
 */
import type { PrismaClient } from "../generated/prisma/client";

export const LOCAL_OWNER_ID = "00000000-0000-0000-0000-000000000001";

export interface Viewer {
  userId: string;
  role: "owner" | "member";
  email: string | null;
  mode: "local" | "supabase";
}

export function ownerEmails(env: Readonly<Record<string, string | undefined>>): Set<string> {
  return new Set((env.PROREZ_OWNER_EMAILS ?? "").split(",").map((e) => e.trim().toLowerCase()).filter(Boolean));
}

/** Finds or creates the account for an authenticated subject; role is recomputed from the owner list on every sign-in. */
export async function ensureAppUser(prisma: PrismaClient, input: { subject: string; email: string | null; owners: Set<string>; confirmed?: boolean; adoptLocal?: boolean }): Promise<Viewer> {
  if (input.subject === "local") return { userId: LOCAL_OWNER_ID, role: "owner", email: null, mode: "local" };
  const role = input.confirmed && input.owners.size === 1 && input.email && input.owners.has(input.email.toLowerCase()) ? "owner" : "member";
  if (role === "member") return { userId: input.subject, role, email: input.email, mode: "supabase" };
  const existing = await prisma.appUser.findUnique({
    where: { authSubject: input.subject }, select: { id: true, role: true, email: true },
  });
  if (existing?.role === "owner" && existing.email === input.email) {
    return { userId: existing.id, role: "owner", email: existing.email, mode: "supabase" };
  }
  if (process.env.PROREZ_WRITE_FREEZE === "true") {
    return { userId: input.subject, role: "member", email: input.email, mode: "supabase" };
  }
  if (input.adoptLocal && !existing) {
    // Keep the existing UUID and private Storage prefixes after cloud cutover.
    await prisma.appUser.updateMany({
      where: { id: LOCAL_OWNER_ID, authSubject: "local" },
      data: { authSubject: input.subject, email: input.email },
    });
  }
  const row = await prisma.appUser.upsert({
    where: { authSubject: input.subject },
    create: { authSubject: input.subject, email: input.email, role },
    update: { email: input.email, role },
    select: { id: true, role: true, email: true },
  });
  return { userId: row.id, role: row.role === "owner" ? "owner" : "member", email: row.email, mode: "supabase" };
}
