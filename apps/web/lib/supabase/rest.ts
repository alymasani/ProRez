/**
 * Minimal Supabase REST client (Milestone 4A): Auth (GoTrue) and Storage,
 * called from SERVER code only. No SDK dependency; `fetch` is injectable so
 * every call is mockable in tests.
 *
 *   Auth:    POST {url}/auth/v1/token?grant_type=password|refresh_token
 *            GET  {url}/auth/v1/user            (validates an access token)
 *            POST {url}/auth/v1/logout
 *   Storage: POST/GET/DELETE {url}/storage/v1/object/{bucket}/{key}  (secret key; private bucket)
 *
 * The secret key is never sent to browsers; the publishable key is only used
 * here, server-side, as Supabase's `apikey` header.
 */
export interface SupabaseConfig {
  url: string;
  publishableKey: string;
  secretKey: string | null;
}

export interface SupabaseSession {
  accessToken: string;
  refreshToken: string;
  /** Epoch seconds. */
  expiresAt: number;
  user: SupabaseUser;
}

export interface SupabaseUser {
  id: string;
  email: string | null;
  confirmed?: boolean;
}

export class SupabaseError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
    this.name = "SupabaseError";
  }
}

type Fetch = typeof fetch;
const TIMEOUT_MS = 10_000;

export function supabaseConfigFromEnv(env: Readonly<Record<string, string | undefined>>): SupabaseConfig | null {
  const url = env.SUPABASE_URL ?? env.NEXT_PUBLIC_SUPABASE_URL;
  const publishableKey = env.SUPABASE_PUBLISHABLE_KEY ?? env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
  if (!url || !publishableKey) return null;
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error("SUPABASE_URL is not a valid URL.");
  }
  // https in general; plain http only for a loopback mock server against a test database.
  const loopback = ["127.0.0.1", "localhost", "::1"].includes(parsed.hostname);
  if (parsed.protocol !== "https:" && !(loopback && /_(test|e2e)$/.test(new URL(env.DATABASE_URL ?? "postgresql://x/x").pathname))) {
    throw new Error("SUPABASE_URL must use https.");
  }
  return { url: parsed.origin, publishableKey, secretKey: env.SUPABASE_SECRET_KEY ?? env.SUPABASE_SERVICE_ROLE_KEY ?? null };
}

async function call(fetchImpl: Fetch, input: string, init: RequestInit): Promise<Response> {
  try {
    return await fetchImpl(input, { ...init, redirect: "error", signal: AbortSignal.timeout(TIMEOUT_MS) });
  } catch (error) {
    throw new SupabaseError(0, `Supabase is unreachable${error instanceof Error ? ` (${error.message})` : ""}.`);
  }
}

async function jsonOrError(res: Response): Promise<unknown> {
  const text = await res.text();
  let data: unknown = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = null;
  }
  if (!res.ok) {
    const d = (data ?? {}) as { error_description?: string; msg?: string; message?: string; error?: string };
    throw new SupabaseError(res.status, d.error_description ?? d.msg ?? d.message ?? d.error ?? `HTTP ${res.status}`);
  }
  return data;
}

function toSession(data: unknown): SupabaseSession {
  const d = data as { access_token?: string; refresh_token?: string; expires_at?: number; expires_in?: number; user?: { id?: string; email?: string } };
  if (!d?.access_token || !d.refresh_token || !d.user?.id) throw new SupabaseError(502, "Unexpected Supabase Auth response.");
  return {
    accessToken: d.access_token,
    refreshToken: d.refresh_token,
    expiresAt: d.expires_at ?? Math.floor(Date.now() / 1000) + (d.expires_in ?? 3600),
    user: { id: d.user.id, email: d.user.email ?? null },
  };
}

export function createSupabaseClient(config: SupabaseConfig, fetchImpl: Fetch = fetch) {
  const base = { apikey: config.publishableKey, "content-type": "application/json" };
  const storageHeaders = () => {
    if (!config.secretKey) throw new SupabaseError(500, "SUPABASE_SECRET_KEY is required for private document storage.");
    return { apikey: config.secretKey, ...(config.secretKey.startsWith("sb_secret_") ? {} : { authorization: `Bearer ${config.secretKey}` }) };
  };
  const objectUrl = (bucket: string, key: string) => `${config.url}/storage/v1/object/${encodeURIComponent(bucket)}/${key.split("/").map(encodeURIComponent).join("/")}`;
  return {
    async signInWithPassword(email: string, password: string): Promise<SupabaseSession> {
      const res = await call(fetchImpl, `${config.url}/auth/v1/token?grant_type=password`, { method: "POST", headers: base, body: JSON.stringify({ email, password }) });
      return toSession(await jsonOrError(res));
    },
    async refresh(refreshToken: string): Promise<SupabaseSession> {
      const res = await call(fetchImpl, `${config.url}/auth/v1/token?grant_type=refresh_token`, { method: "POST", headers: base, body: JSON.stringify({ refresh_token: refreshToken }) });
      return toSession(await jsonOrError(res));
    },
    async getUser(accessToken: string): Promise<SupabaseUser> {
      const res = await call(fetchImpl, `${config.url}/auth/v1/user`, { method: "GET", headers: { apikey: config.publishableKey, authorization: `Bearer ${accessToken}` } });
      const d = (await jsonOrError(res)) as { id?: string; email?: string; email_confirmed_at?: string };
      if (!d?.id) throw new SupabaseError(401, "Invalid session.");
      return { id: d.id, email: d.email ?? null, confirmed: Boolean(d.email_confirmed_at) };
    },
    async signOut(accessToken: string): Promise<void> {
      const res = await call(fetchImpl, `${config.url}/auth/v1/logout`, { method: "POST", headers: { apikey: config.publishableKey, authorization: `Bearer ${accessToken}` } });
      if (!res.ok && res.status !== 401) await jsonOrError(res);
    },
    async checkPrivateBucket(bucket: string): Promise<void> {
      const res = await call(fetchImpl, `${config.url}/storage/v1/bucket/${encodeURIComponent(bucket)}`, { method: "GET", headers: storageHeaders() });
      const row = await jsonOrError(res) as { public?: unknown } | null;
      if (row?.public !== false) throw new SupabaseError(403, "Career documents require a private Storage bucket.");
    },
    async putObject(bucket: string, key: string, body: Uint8Array, contentType: string): Promise<void> {
      const res = await call(fetchImpl, objectUrl(bucket, key), {
        method: "POST",
        headers: { ...storageHeaders(), "content-type": contentType, "x-upsert": "false", "cache-control": "private, max-age=0" },
        body: Buffer.from(body),
      });
      try {
        await jsonOrError(res);
      } catch (error) {
        if (error instanceof SupabaseError && (error.status === 409 || /already exists/i.test(error.message))) {
          throw Object.assign(new Error("The document version already exists."), { code: "EEXIST" });
        }
        throw error;
      }
    },
    async getObject(bucket: string, key: string): Promise<Uint8Array> {
      const res = await call(fetchImpl, objectUrl(bucket, key), { method: "GET", headers: storageHeaders() });
      if (!res.ok) await jsonOrError(res);
      return new Uint8Array(await res.arrayBuffer());
    },
    async removeObject(bucket: string, key: string): Promise<void> {
      const res = await call(fetchImpl, `${config.url}/storage/v1/object/${encodeURIComponent(bucket)}`, { method: "DELETE", headers: { ...storageHeaders(), "content-type": "application/json" }, body: JSON.stringify({ prefixes: [key] }) });
      await jsonOrError(res);
    },
    async listObjects(bucket: string, prefix: string, limit = 1000, offset = 0): Promise<{ name: string }[]> {
      const res = await call(fetchImpl, `${config.url}/storage/v1/object/list/${encodeURIComponent(bucket)}`, { method: "POST", headers: { ...storageHeaders(), "content-type": "application/json" }, body: JSON.stringify({ prefix, limit, offset }) });
      return ((await jsonOrError(res)) as { name: string }[]) ?? [];
    },
  };
}
export type SupabaseClient = ReturnType<typeof createSupabaseClient>;
