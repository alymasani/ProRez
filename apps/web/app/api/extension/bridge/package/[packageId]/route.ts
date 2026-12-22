/** Bridge: package progress (POST, like every extension route). Poll only while `running` is true. */
import { failure, json, readJson, withBridgeDevice } from "@/lib/autofill/http";
import { bridgeFailure } from "@/lib/bridge/http";
import { bridgeStatusSchema, packageIdSchema } from "@/lib/bridge/schemas";
import { bridgePackageStatus } from "@/lib/bridge/service";

export async function POST(req: Request, ctx: { params: Promise<{ packageId: string }> }) {
  const { packageId } = await ctx.params;
  return withBridgeDevice(req, async (db, device) => {
    if (!packageIdSchema.safeParse(packageId).success) return json({ ok: false, code: "no_package", message: "No such package." }, 404);
    const body = await readJson(req, bridgeStatusSchema);
    if (!body.ok) return failure(body);
    const r = await bridgePackageStatus(db, device.userId, packageId);
    return r.ok ? json({ ok: true, status: r.value }) : bridgeFailure(r);
  });
}
