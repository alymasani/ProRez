/**
 * M20 extension API plumbing. Every route: database mode only, POST only, the extension's own Origin, a device bearer
 * token, a bounded JSON body validated by zod. Cookies are ignored (the extension sends none; the ProRez web session
 * never authorizes these routes). No CORS headers are emitted, so web pages cannot read responses.
 */
import type { z } from "zod";
import type { ExtensionDevice, PrismaClient } from "../generated/prisma/client";
import { getPrisma } from "../db/client";
import { resolveDataSource } from "../repositories/source";
import { authenticateDevice, autofillEnabled, bridgeApiEnabled, type DeviceScope, type Fail } from "./service";

const MAX_BODY = 512 * 1024;

export function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", "cache-control": "no-store", "x-content-type-options": "nosniff" } });
}
export const failure = (f: Fail) => json({ ok: false, code: f.code, message: f.message }, f.status);

export async function readJson<S extends z.ZodType>(req: Request, schema: S): Promise<{ ok: true; value: z.infer<S> } | Fail> {
  if (!(req.headers.get("content-type") ?? "").startsWith("application/json")) return { ok: false, status: 415, code: "bad_content_type", message: "JSON required." };
  // Refuse declared oversize bodies before reading them (the pairing route is unauthenticated).
  if (Number(req.headers.get("content-length") ?? 0) > MAX_BODY) return { ok: false, status: 413, code: "too_large", message: "Request too large." };
  const text = await req.text();
  if (text.length > MAX_BODY) return { ok: false, status: 413, code: "too_large", message: "Request too large." };
  let raw: unknown;
  try { raw = JSON.parse(text); } catch { return { ok: false, status: 400, code: "bad_json", message: "Invalid JSON." }; }
  const r = schema.safeParse(raw);
  if (!r.success) return { ok: false, status: 400, code: "invalid", message: r.error.issues.slice(0, 3).map((i) => `${i.path.join(".")}: ${i.message}`).join("; ") };
  return { ok: true, value: r.data };
}

/** The extension API answers only when ProRez runs on its database AND an extension is allow-listed (default: off). */
export function extensionApiUnavailable(): Response | null {
  if (!autofillEnabled()) return json({ ok: false, code: "disabled", message: "ProRez Autofill is turned off on this server." }, 404);
  if (resolveDataSource(process.env) !== "database") return json({ ok: false, code: "unavailable", message: "ProRez is not running against its database." }, 503);
  return null;
}

/** Bridge routes answer only when PROREZ_BRIDGE_API=on and a Bridge extension is allow-listed; no database query before that. */
export function bridgeApiUnavailable(): Response | null {
  if (!bridgeApiEnabled()) return json({ ok: false, code: "disabled", message: "The ProRez Bridge API is turned off on this server." }, 404);
  if (resolveDataSource(process.env) !== "database") return json({ ok: false, code: "unavailable", message: "ProRez is not running against its database." }, 503);
  return null;
}

/** Pairing serves both extensions: it is available when either autofill or Bridge is on. */
export function pairingUnavailable(): Response | null {
  return autofillEnabled() ? extensionApiUnavailable() : bridgeApiUnavailable();
}

/** Runs an authenticated extension request. Autofill/M21 routes use the default scope; Bridge routes use `withBridgeDevice`. */
export async function withDevice(req: Request, run: (db: PrismaClient, device: ExtensionDevice) => Promise<Response>, scope: DeviceScope = "autofill"): Promise<Response> {
  const off = scope === "bridge" ? bridgeApiUnavailable() : extensionApiUnavailable();
  if (off) return off;
  const db = getPrisma();
  const auth = await authenticateDevice(db, { authorization: req.headers.get("authorization"), origin: req.headers.get("origin") }, new Date(), scope);
  if (!auth.ok) return failure(auth);
  try {
    return await run(db, auth.value);
  } catch (e) {
    console.error("[extension-api]", e instanceof Error ? e.message : e);
    return json({ ok: false, code: "unexpected", message: "ProRez could not complete this request." }, 500);
  }
}

/** A Bridge request: only a device paired from a `PROREZ_BRIDGE_EXTENSION_IDS` extension is accepted. */
export const withBridgeDevice = (req: Request, run: (db: PrismaClient, device: ExtensionDevice) => Promise<Response>) => withDevice(req, run, "bridge");
