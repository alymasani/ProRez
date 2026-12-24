/** Bridge: the résumé and cover letter versions of a package's application (read only). */
import { failure, json, readJson, withBridgeDevice } from "@/lib/autofill/http";
import { bridgeFailure } from "@/lib/bridge/http";
import { bridgeVersionsSchema, packageIdSchema } from "@/lib/bridge/schemas";
import { bridgeVersions } from "@/lib/bridge/service";

export async function POST(req: Request, ctx: { params: Promise<{ packageId: string }> }) {
  const { packageId } = await ctx.params;
  return withBridgeDevice(req, async (db, device) => {
    if (!packageIdSchema.safeParse(packageId).success) return json({ ok: false, code: "no_package", message: "No such package." }, 404);
    const body = await readJson(req, bridgeVersionsSchema);
    if (!body.ok) return failure(body);
    const r = await bridgeVersions(db, device.userId, packageId);
    return r.ok ? json({ ok: true, ...r.value }) : bridgeFailure(r);
  });
}
