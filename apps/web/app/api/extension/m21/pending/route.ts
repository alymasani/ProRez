/** M21: paired extension polls for authorized executions ready on enabled providers (POST-only so Chrome sends extension Origin; 0 DB queries when auto-submit is OFF). */
import { json, withDevice } from "@/lib/autofill/http";
import { listAuthorizedExecutionsForDevice } from "@/lib/quick-apply/m21/dispatch";

export async function POST(req: Request) {
  return withDevice(req, async (db, device) => {
    const out = await listAuthorizedExecutionsForDevice(db, device.userId);
    return json({ ok: true, enabled: out.enabled, jobs: out.jobs });
  });
}
