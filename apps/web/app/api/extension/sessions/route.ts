/** M20: start an application-bound autofill session for an approved package on its own posting page. */
import { failure, json, readJson, withDevice } from "@/lib/autofill/http";
import { createSessionSchema } from "@/lib/autofill/schemas";
import { createSession } from "@/lib/autofill/service";
import { storeFromEnv } from "@/lib/documents/store";
import { ensurePackageBoundPdfs } from "@/lib/quick-apply/pdf-prep";

export async function POST(req: Request) {
  return withDevice(req, async (db, device) => {
    const body = await readJson(req, createSessionSchema);
    if (!body.ok) return failure(body);
    const store = storeFromEnv();
    // Auto-prepare missing bound PDFs from exact approved versions (0 AI calls; reuses existing valid PDFs).
    await ensurePackageBoundPdfs(db, store, { userId: device.userId, packageId: body.value.packageId }).catch(() => undefined);
    const r = await createSession(db, store, device, body.value);
    return r.ok ? json({ ok: true, session: r.value }) : failure(r);
  });
}
