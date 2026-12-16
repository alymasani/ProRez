/** M21: paired extension atomically claims single-use ownership of an authorized execution. */
import { z } from "zod";
import { failure, json, readJson, withDevice } from "@/lib/autofill/http";
import { claimAuthorizedExecutionForExtension } from "@/lib/quick-apply/m21/dispatch";

const claimSchema = z.strictObject({
  packageId: z.string().uuid(),
  authorizationId: z.string().min(8).max(120),
  nonce: z.string().min(8).max(120),
});

export async function POST(req: Request) {
  return withDevice(req, async (db, device) => {
    const body = await readJson(req, claimSchema);
    if (!body.ok) return failure(body);
    const res = await claimAuthorizedExecutionForExtension(db, {
      userId: device.userId,
      deviceId: device.id,
      ...body.value,
    });
    return res.ok
      ? json({ ok: true, execution: res.execution })
      : json({ ok: false, code: res.code, error: res.message }, 409);
  });
}
