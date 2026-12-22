/** Bridge: the owner's recent application packages and submission states (read only). */
import { failure, json, readJson, withBridgeDevice } from "@/lib/autofill/http";
import { bridgeHistorySchema } from "@/lib/bridge/schemas";
import { bridgeHistory } from "@/lib/bridge/service";

export async function POST(req: Request) {
  return withBridgeDevice(req, async (db, device) => {
    const body = await readJson(req, bridgeHistorySchema);
    if (!body.ok) return failure(body);
    const r = await bridgeHistory(db, device.userId, body.value.limit);
    return json({ ok: true, ...r.value });
  });
}
