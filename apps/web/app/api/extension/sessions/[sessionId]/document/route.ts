/**
 * M20: the exact approved file bound to the session (bytes + SHA-256 header). The extension verifies the hash itself
 * before attaching; attaching is an owner-triggered action and counts as disclosure to the employer's site.
 */
import { failure, readJson, withDevice } from "@/lib/autofill/http";
import { documentSchema } from "@/lib/autofill/schemas";
import { sessionDocument, validateSession } from "@/lib/autofill/service";
import { storeFromEnv } from "@/lib/documents/store";

export async function POST(req: Request, ctx: RouteContext<"/api/extension/sessions/[sessionId]/document">) {
  const { sessionId } = await ctx.params;
  return withDevice(req, async (db, device) => {
    const body = await readJson(req, documentSchema);
    if (!body.ok) return failure(body);
    const s = await validateSession(db, device, sessionId, { url: body.value.url, seq: body.value.seq });
    if (!s.ok) return failure(s);
    const d = await sessionDocument(db, storeFromEnv(), s.value, body.value.kind, body.value.format);
    if (!d.ok) return failure(d);
    return new Response(Buffer.from(d.value.bytes), { headers: {
      "content-type": "application/octet-stream", "cache-control": "no-store", "x-content-type-options": "nosniff",
      "x-prorez-sha256": d.value.doc.sha256, "x-prorez-mime": d.value.doc.mimeType, "x-prorez-filename": encodeURIComponent(d.value.doc.filename),
      "x-prorez-artifact": d.value.doc.artifactId,
    } });
  });
}
