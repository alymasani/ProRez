/** M20: fill / attachment outcome counts (statuses only, never field values). Preparation events, not submission. */
import { failure, json, readJson, withDevice } from "@/lib/autofill/http";
import { reportSchema } from "@/lib/autofill/schemas";
import { recordReport, validateSession } from "@/lib/autofill/service";

export async function POST(req: Request, ctx: RouteContext<"/api/extension/sessions/[sessionId]/report">) {
  const { sessionId } = await ctx.params;
  return withDevice(req, async (db, device) => {
    const body = await readJson(req, reportSchema);
    if (!body.ok) return failure(body);
    const s = await validateSession(db, device, sessionId, { url: body.value.url, seq: body.value.seq });
    if (!s.ok) return failure(s);
    await recordReport(db, s.value, body.value);
    return json({ ok: true });
  });
}
