/** M20: start an application-bound autofill session for an approved package on its own posting page. */
import { failure, json, readJson, withDevice } from "@/lib/autofill/http";
import { createSessionSchema } from "@/lib/autofill/schemas";
import { createSession } from "@/lib/autofill/service";
import { storeFromEnv } from "@/lib/documents/store";

export async function POST(req: Request) {
  return withDevice(req, async (db, device) => {
    const body = await readJson(req, createSessionSchema);
    if (!body.ok) return failure(body);
    const r = await createSession(db, storeFromEnv(), device, body.value);
    return r.ok ? json({ ok: true, session: r.value }) : failure(r);
  });
}
