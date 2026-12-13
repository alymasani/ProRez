/** M20: the owner stops assistance (or the extension detects navigation away). Never a submission. */
import { failure, json, readJson, withDevice } from "@/lib/autofill/http";
import { closeSchema } from "@/lib/autofill/schemas";
import { closeSession, validateSession } from "@/lib/autofill/service";

export async function POST(req: Request, ctx: RouteContext<"/api/extension/sessions/[sessionId]/close">) {
  const { sessionId } = await ctx.params;
  return withDevice(req, async (db, device) => {
    const body = await readJson(req, closeSchema);
    if (!body.ok) return failure(body);
    const s = await validateSession(db, device, sessionId, { seq: body.value.seq });
    if (!s.ok) return failure(s);
    await closeSession(db, s.value, body.value.reason ?? "stopped by owner");
    return json({ ok: true });
  });
}
