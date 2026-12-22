/** Bridge: deterministic fit check against the owner's profile (0 AI calls; nothing is saved). */
import { failure, json, readJson, withBridgeDevice } from "@/lib/autofill/http";
import { bridgeFailure } from "@/lib/bridge/http";
import { bridgeFitSchema } from "@/lib/bridge/schemas";
import { bridgeFit } from "@/lib/bridge/service";

export async function POST(req: Request) {
  return withBridgeDevice(req, async (db, device) => {
    const body = await readJson(req, bridgeFitSchema);
    if (!body.ok) return failure(body);
    const r = await bridgeFit(db, device.userId, body.value);
    return r.ok ? json({ ok: true, fit: r.value }) : bridgeFailure(r);
  });
}
