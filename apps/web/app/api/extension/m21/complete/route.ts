/** M21: paired extension reports verified execution outcome and updates authoritative Supabase history. */
import { z } from "zod";
import { failure, json, readJson, withDevice } from "@/lib/autofill/http";
import { completeExtensionExecution } from "@/lib/quick-apply/m21/dispatch";

const completeSchema = z.strictObject({
  packageId: z.string().uuid(),
  attemptId: z.string().min(6).max(120),
  authorizationId: z.string().min(8).max(120),
  provider: z.enum(["greenhouse", "lever", "ashby"]),
  outcome: z.enum(["submitted", "not_submitted", "outcome_unknown", "human_intervention_required"]),
  reason: z.string().min(1).max(400),
  receiptRef: z.string().max(120).nullable().optional(),
});

export async function POST(req: Request) {
  return withDevice(req, async (db, device) => {
    const body = await readJson(req, completeSchema);
    if (!body.ok) return failure(body);
    const res = await completeExtensionExecution(db, {
      userId: device.userId,
      deviceId: device.id,
      ...body.value,
    });
    return res.ok
      ? json({ ok: true, record: res.record })
      : json({ ok: false, code: res.code, error: res.message }, 409);
  });
}
