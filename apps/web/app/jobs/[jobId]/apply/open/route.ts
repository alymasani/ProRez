/**
 * M19 "Open employer application" from the web app: records the observed action (never a submission), then
 * redirects to the stored, verified https application URL. POST only, owner session + same-origin check
 * (requireMutationAccess), so a third-party page cannot write history entries.
 */
import { requireMutationAccess } from "@/lib/auth/server-actor";
import { getPrisma } from "@/lib/db/client";
import { recordEmployerOpened } from "@/lib/quick-apply/service";

export async function POST(req: Request) {
  const gate = await requireMutationAccess();
  if (!gate.ok || !gate.actor.userId) return new Response("Not allowed", { status: 403 });
  const form = await req.formData();
  const packageId = String(form.get("packageId") ?? "");
  if (!/^[0-9a-f-]{36}$/.test(packageId)) return new Response("Not found", { status: 404 });
  const r = await recordEmployerOpened(getPrisma(), gate.actor.userId, packageId, "web");
  if (!r.ok || !r.value.url) return new Response("No verified application link is stored for this job.", { status: 404 });
  return Response.redirect(r.value.url, 303);
}
