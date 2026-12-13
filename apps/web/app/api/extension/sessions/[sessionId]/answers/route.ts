/** M20: the owner answers a question in the side panel and saves it to the Answer Bank (confirmed by that act). */
import { failure, json, readJson, withDevice } from "@/lib/autofill/http";
import { saveAnswerSchema } from "@/lib/autofill/schemas";
import { validateSession } from "@/lib/autofill/service";
import { saveAnswer } from "@/lib/autofill/answer-bank";

export async function POST(req: Request, ctx: RouteContext<"/api/extension/sessions/[sessionId]/answers">) {
  const { sessionId } = await ctx.params;
  return withDevice(req, async (db, device) => {
    const body = await readJson(req, saveAnswerSchema);
    if (!body.ok) return failure(body);
    const s = await validateSession(db, device, sessionId, { url: body.value.url, seq: body.value.seq });
    if (!s.ok) return failure(s);
    const job = await db.jobPosting.findUnique({ where: { id: s.value.jobId }, select: { company: true } });
    try {
      const e = await saveAnswer(db, device.userId, { question: body.value.question, answer: body.value.answer, scope: body.value.scope, company: job?.company ?? null, jobId: s.value.jobId, options: body.value.options, confirm: true, provenance: { savedFrom: "extension", sessionId: s.value.id }, actor: "owner (extension)" });
      return json({ ok: true, entry: { id: e.id, scope: e.scope, sensitivity: e.sensitivity, intent: e.intent } });
    } catch (e) {
      return json({ ok: false, code: "invalid", message: e instanceof Error ? e.message : "Could not save." }, 400);
    }
  });
}
