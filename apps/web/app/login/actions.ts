"use server";

import { redirect } from "next/navigation";
import { z } from "zod";
import { authMode } from "@/lib/auth/mode";
import { clearSessionCache, clearSessionCookies, supabase, writeSessionCookies } from "@/lib/auth/session";
import { cookies } from "next/headers";
import { SESSION_COOKIES } from "@/lib/auth/mode";
import { SupabaseError } from "@/lib/supabase/rest";

const credentials = z.object({ email: z.email().max(320), password: z.string().min(6).max(200) });

/** Only relative, same-site paths are accepted as a post-login destination. */
function safeNext(next: unknown): string {
  if (typeof next !== "string" || !next.startsWith("/") || /[\\\u0000-\u001f\u007f]/.test(next)) return "/";
  const base = new URL("https://prorez.invalid");
  const target = new URL(next, base);
  return target.origin === base.origin ? `${target.pathname}${target.search}${target.hash}` : "/";
}

export async function signInAction(_prev: { error: string | null }, form: FormData): Promise<{ error: string | null }> {
  if (authMode(process.env) !== "supabase") return { error: "Sign-in is only used when PROREZ_AUTH_MODE=supabase." };
  const parsed = credentials.safeParse({ email: form.get("email"), password: form.get("password") });
  if (!parsed.success) return { error: "Enter a valid email address and password." };
  try {
    const session = await supabase().signInWithPassword(parsed.data.email, parsed.data.password);
    await writeSessionCookies(session);
  } catch (error) {
    if (error instanceof SupabaseError && (error.status === 400 || error.status === 401)) return { error: "Incorrect email or password." };
    return { error: "Sign-in is unavailable right now. Please try again." };
  }
  redirect(safeNext(form.get("next")));
}

export async function signOutAction(): Promise<void> {
  if (authMode(process.env) === "supabase") {
    const token = (await cookies()).get(SESSION_COOKIES.access)?.value;
    if (token) await supabase().signOut(token).catch(() => undefined);
  }
  clearSessionCache();
  await clearSessionCookies();
  redirect("/login");
}
