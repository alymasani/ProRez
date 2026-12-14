/** M20E: the bound tab shows a sign-in / registration / verification / challenge page, the form, or was left. State only. */
import { failure, json, readJson, withDevice } from "@/lib/autofill/http";
import { accessSchema } from "@/lib/autofill/schemas";
import { reportAccess, validateSession } from "@/lib/autofill/service";

export async function POST(req: Request, ctx: RouteContext<"/api/extension/sessions/[sessionId]/access">) {
  const { sessionId } = await ctx.params;
  return withDevice(req, async (db, device) => {
    const body = await readJson(req, accessSchema);
    if (!body.ok) return failure(body);
    // No URL binding check here (the owner may be on a sign-in page); reportAccess decides what each URL may claim.
    const s = await validateSession(db, device, sessionId, { seq: body.value.seq });
    if (!s.ok) return failure(s);
    const r = await reportAccess(db, s.value, body.value);
    return r.ok ? json(r.value) : failure(r);
  });
}
