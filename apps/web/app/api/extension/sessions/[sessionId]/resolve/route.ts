/** M20: deterministic fill plan for the scanned fields (0 model calls). */
import { failure, json, readJson, withDevice } from "@/lib/autofill/http";
import { resolveSchema } from "@/lib/autofill/schemas";
import { resolveForSession, validateSession } from "@/lib/autofill/service";
import type { FieldDescriptor } from "@/lib/autofill/protocol";

export async function POST(req: Request, ctx: RouteContext<"/api/extension/sessions/[sessionId]/resolve">) {
  const { sessionId } = await ctx.params;
  return withDevice(req, async (db, device) => {
    const body = await readJson(req, resolveSchema);
    if (!body.ok) return failure(body);
    const s = await validateSession(db, device, sessionId, { url: body.value.url, seq: body.value.seq });
    if (!s.ok) return failure(s);
    return json({ ok: true, plan: await resolveForSession(db, s.value, body.value.fields as FieldDescriptor[]) });
  });
}
