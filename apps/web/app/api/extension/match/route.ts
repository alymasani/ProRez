/** M20: approved packages of the paired owner whose job is exactly the posting open in the tab. */
import { failure, json, readJson, withDevice } from "@/lib/autofill/http";
import { matchSchema } from "@/lib/autofill/schemas";
import { matchPackages } from "@/lib/autofill/service";

export async function POST(req: Request) {
  return withDevice(req, async (db, device) => {
    const body = await readJson(req, matchSchema);
    if (!body.ok) return failure(body);
    return json({ ok: true, ...(await matchPackages(db, device.userId, body.value.url)) });
  });
}
