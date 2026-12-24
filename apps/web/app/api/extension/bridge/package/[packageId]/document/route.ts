/** Bridge: the approved résumé or cover letter as PDF or Word, with its SHA-256. `draft: true` returns the current version before approval instead. */
import { failure, json, readJson, withBridgeDevice } from "@/lib/autofill/http";
import { bridgeFailure } from "@/lib/bridge/http";
import { bridgeDocumentSchema, packageIdSchema } from "@/lib/bridge/schemas";
import { bridgeDocument, bridgeDraft } from "@/lib/bridge/service";
import { storeFromEnv } from "@/lib/documents/store";

export async function POST(req: Request, ctx: { params: Promise<{ packageId: string }> }) {
  const { packageId } = await ctx.params;
  return withBridgeDevice(req, async (db, device) => {
    if (!packageIdSchema.safeParse(packageId).success) return json({ ok: false, code: "no_package", message: "No such package." }, 404);
    const body = await readJson(req, bridgeDocumentSchema);
    if (!body.ok) return failure(body);
    const { kind, format, draft, runId } = body.value;
    const r = draft ? await bridgeDraft(db, device.userId, packageId, kind, format, runId) : await bridgeDocument(db, storeFromEnv(), device.userId, packageId, kind, format, runId);
    if (!r.ok) return bridgeFailure(r);
    return new Response(Buffer.from(r.value.bytes), { headers: {
      "content-type": "application/octet-stream", "cache-control": "no-store", "x-content-type-options": "nosniff",
      "x-prorez-sha256": r.value.sha256, "x-prorez-mime": r.value.mimeType, "x-prorez-filename": encodeURIComponent(r.value.filename),
      "x-prorez-artifact": r.value.artifactId,
    } });
  });
}
