/** Bridge: start the résumé + cover letter package for a job (the Quick Apply pipeline; an existing live package is returned). */
import { failure, json, readJson, withBridgeDevice } from "@/lib/autofill/http";
import { bridgeFailure } from "@/lib/bridge/http";
import { bridgePackageSchema } from "@/lib/bridge/schemas";
import { bridgeStartPackage } from "@/lib/bridge/service";

export async function POST(req: Request) {
  return withBridgeDevice(req, async (db, device) => {
    const body = await readJson(req, bridgePackageSchema);
    if (!body.ok) return failure(body);
    const r = await bridgeStartPackage(db, device.userId, body.value);
    return r.ok ? json({ ok: true, ...r.value }) : bridgeFailure(r);
  });
}
