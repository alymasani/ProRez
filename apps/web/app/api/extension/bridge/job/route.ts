/** Bridge: add a LinkedIn posting as a ProRez job, or return the job it already is (plus any live package). */
import { failure, json, readJson, withBridgeDevice } from "@/lib/autofill/http";
import { bridgeFailure } from "@/lib/bridge/http";
import { bridgeJobSchema } from "@/lib/bridge/schemas";
import { bridgeJob } from "@/lib/bridge/service";

export async function POST(req: Request) {
  return withBridgeDevice(req, async (db, device) => {
    const body = await readJson(req, bridgeJobSchema);
    if (!body.ok) return failure(body);
    const r = await bridgeJob(db, device.userId, body.value);
    return r.ok ? json({ ok: true, ...r.value }) : bridgeFailure(r);
  });
}
