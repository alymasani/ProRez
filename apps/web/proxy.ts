/**
 * Optimistic auth check (Milestone 4A; Next.js 16 Proxy). In supabase mode,
 * requests without a session cookie are redirected to /login, and an access
 * token about to expire is refreshed here (the only place a page request can
 * set cookies). Real authorization happens server-side (lib/auth/session.ts):
 * this file is not a security boundary on its own.
 */
import { NextResponse, type NextRequest } from "next/server";
import { authMode, cookieSecure, isPublicPath, jwtExpiry, SESSION_COOKIES } from "@/lib/auth/mode";
import { createSupabaseClient, supabaseConfigFromEnv } from "@/lib/supabase/rest";

export async function proxy(request: NextRequest) {
  if (authMode(process.env) !== "supabase") return NextResponse.next();
  const { pathname, search } = request.nextUrl;
  if (isPublicPath(pathname)) return NextResponse.next();
  const access = request.cookies.get(SESSION_COOKIES.access)?.value;
  const refresh = request.cookies.get(SESSION_COOKIES.refresh)?.value;
  const exp = access ? jwtExpiry(access) : null;
  const expiring = !access || (exp !== null && exp - Math.floor(Date.now() / 1000) < 60);
  if (expiring && refresh) {
    const config = supabaseConfigFromEnv(process.env);
    if (config) {
      try {
        const session = await createSupabaseClient(config).refresh(refresh);
        const res = NextResponse.next();
        const secure = cookieSecure(process.env, request.headers.get("host"), request.nextUrl.protocol.replace(":", ""));
        const opts = { httpOnly: true, sameSite: "lax" as const, secure, path: "/" };
        res.cookies.set(SESSION_COOKIES.access, session.accessToken, { ...opts, maxAge: Math.max(60, session.expiresAt - Math.floor(Date.now() / 1000)) });
        res.cookies.set(SESSION_COOKIES.refresh, session.refreshToken, { ...opts, maxAge: 60 * 60 * 24 * 30 });
        // Make the fresh token visible to this request's server code too.
        request.cookies.set(SESSION_COOKIES.access, session.accessToken);
        return NextResponse.next({ request, headers: res.headers });
      } catch {
        /* fall through to the redirect */
      }
    }
  }
  if (!access) {
    const login = new URL("/login", request.url);
    if (pathname !== "/") login.searchParams.set("next", `${pathname}${search}`);
    return NextResponse.redirect(login);
  }
  return NextResponse.next();
}

export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon.ico).*)"],
};
