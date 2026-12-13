/** M20: re-validate a session (package approval, revision, artifacts, page identity). Read-only. */
import { z } from "zod";
import { failure, json, readJson, withDevice } from "@/lib/autofill/http";
import { urlSchema } from "@/lib/autofill/schemas";
import { validateSession } from "@/lib/autofill/service";

export async function POST(req: Request, ctx: RouteContext<"/api/extension/sessions/[sessionId]/status">) {
  const { sessionId } = await ctx.params;
  return withDevice(req, async (db, device) => {
    const body = await readJson(req, z.object({ url: urlSchema }).strict());
    if (!body.ok) return failure(body);
    const s = await validateSession(db, device, sessionId, { url: body.value.url });
    return s.ok ? json({ ok: true, status: s.value.status, expiresAt: s.value.expiresAt.toISOString(), revision: s.value.packageRevision }) : failure(s);
  });
}
