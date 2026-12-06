"use server";

/** Evidence review mutations (M16H). Owner session + same-origin; every write is scoped to the signed-in user inside the service. */
import { refresh } from "next/cache";
import { requireMutationAccess } from "@/lib/auth/server-actor";
import { getPrisma } from "@/lib/db/client";
import { fail, type MutationResult } from "@/lib/mutations/result";
import { parseBulkForm, parseReviewForm } from "@/lib/repo-ai/forms";
import { reviewContribution, answerQuestion, listReviewQueue } from "@/lib/repo-ai/service";
import { classifyProposal } from "@/lib/repo-ai/workflow";

async function gate(): Promise<{ userId: string } | MutationResult<never>> {
  const g = await requireMutationAccess();
  if (!g.ok) return fail(g.code, g.message);
  if (!g.actor.userId) return fail("forbidden", "Sign in to review evidence.");
  return { userId: g.actor.userId };
}
const denied = (x: unknown): x is MutationResult<never> => typeof x === "object" && x !== null && "ok" in x;

export async function reviewAction(form: FormData): Promise<MutationResult<Record<string, unknown>>> {
  const g = await gate(); if (denied(g)) return g;
  const p = parseReviewForm(form); if (!p.ok) return fail("validation", p.error);
  const r = await reviewContribution(getPrisma(), g.userId, p.contributionId, p.action);
  if (!r.ok) return fail(r.conflict ? "version_conflict" : "invalid_transition", r.error);
  refresh();
  return { ok: true, value: { state: r.contribution.state } };
}

export async function answerAction(form: FormData): Promise<MutationResult<Record<string, unknown>>> {
  const g = await gate(); if (denied(g)) return g;
  const db = getPrisma(); const qid = String(form.get("questionId") ?? "");
  // The question is regenerated server-side from current data: the browser can only answer a question that exists now.
  const q = (await listReviewQueue(db, g.userId)).questions.find((x) => x.id === qid);
  if (!q) return fail("not_found", "That question is no longer relevant. Reload to see current questions.");
  const r = await answerQuestion(db, g.userId, q, { questionId: qid, value: String(form.get("value") ?? "") || null, text: String(form.get("text") ?? "") || null });
  if (!r.ok) return fail("validation", r.error);
  refresh();
  return { ok: true, value: { applied: r.applied } };
}

/** Bulk is limited to factual claim approval, rejection and quality labels; each item still passes its own checks and reports why it did not change. */
export async function bulkAction(form: FormData): Promise<MutationResult<Record<string, unknown>>> {
  const g = await gate(); if (denied(g)) return g;
  const p = parseBulkForm(form); if (!p.ok) return fail("validation", p.error);
  const db = getPrisma(); let done = 0; const skipped: string[] = [];
  for (const id of p.ids) {
    if (p.intent === "classify") { const r = await classifyProposal(db, g.userId, id, p.label ?? ""); if (r.ok) done++; else skipped.push("invalid label or item"); continue; }
    const c = await db.contribution.findFirst({ where: { id, userId: g.userId }, select: { disclosure: true, claims: { select: { id: true, verification: true } } } });
    if (!c) { skipped.push("not found"); continue; }
    if (p.intent === "approve_claims" && c.disclosure !== "public") { skipped.push("confidential items must be reviewed individually"); continue; }
    const open = c.claims.filter((x) => x.verification === "needs_review" || x.verification === "extracted").map((x) => x.id);
    const r = p.intent === "reject" ? await reviewContribution(db, g.userId, id, { type: "reject", reason: "bulk rejected by owner" }) : open.length ? await reviewContribution(db, g.userId, id, { type: "approve_claims", claimIds: open }) : { ok: false as const, error: "no open claims" };
    if (r.ok) done++; else skipped.push(r.error);
  }
  refresh();
  const note = p.intent === "approve_claims" ? " Approving claims is factual only: items still need your role confirmed before they can appear in a résumé." : "";
  return { ok: true, value: { done, skipped: skipped.length, message: `${done} updated, ${skipped.length} skipped.${note}` } };
}

export async function classifyAction(form: FormData): Promise<MutationResult<Record<string, unknown>>> {
  const g = await gate(); if (denied(g)) return g;
  const r = await classifyProposal(getPrisma(), g.userId, String(form.get("contributionId") ?? ""), String(form.get("label") ?? ""), String(form.get("note") ?? ""));
  if (!r.ok) return fail("validation", "Could not record that judgement.");
  refresh();
  return { ok: true, value: {} };
}
