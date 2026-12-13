/** M20: exchange a one-time pairing code (shown to the signed-in owner in ProRez) for a device token. */
import { getPrisma } from "@/lib/db/client";
import { extensionApiUnavailable, failure, json, readJson } from "@/lib/autofill/http";
import { pairSchema } from "@/lib/autofill/schemas";
import { pairDevice } from "@/lib/autofill/service";

// Simple brute-force brake (per process): at most 10 failed codes per minute.
let window = { start: 0, failures: 0 };

export async function POST(req: Request) {
  const off = extensionApiUnavailable();
  if (off) return off;
  const now = Date.now();
  if (now - window.start > 60_000) window = { start: now, failures: 0 };
  if (window.failures >= 10) return json({ ok: false, code: "rate_limited", message: "Too many attempts. Wait a minute and create a new code." }, 429);
  const body = await readJson(req, pairSchema);
  if (!body.ok) return failure(body);
  const r = await pairDevice(getPrisma(), { code: body.value.code, label: body.value.label, origin: req.headers.get("origin") });
  if (!r.ok) { window.failures++; return failure(r); }
  return json({ ok: true, token: r.value.token, deviceId: r.value.deviceId, expiresAt: r.value.expiresAt.toISOString() });
}
