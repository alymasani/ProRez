"use server";
import { refresh } from "next/cache";
import { requireMutationAccess } from "@/lib/auth/server-actor";
import { getPrisma } from "@/lib/db/client";
import { autofillEnabled, bridgeApiEnabled, createPairingCode, revokeDevice } from "@/lib/autofill/service";
import { confirmAnswer, retireAnswer, saveAnswer, type Scope } from "@/lib/autofill/answer-bank";

type Result<T> = { ok: true; value: T } | { ok: false; message: string };
async function owner(): Promise<Result<string>> {
  const a = await requireMutationAccess();
  if (!a.ok || !a.actor.userId) return { ok: false, message: a.ok ? "Sign in to make changes." : a.message };
  return { ok: true, value: a.actor.userId };
}

/** M20: one-time pairing code for the ProRez browser extension (10 minutes, single use). */
export async function createPairingCodeAction(): Promise<Result<{ code: string; expiresAt: string }>> {
  const o = await owner();
  if (!o.ok) return o;
  if (!autofillEnabled() && !bridgeApiEnabled()) return { ok: false, message: "ProRez Autofill is turned off on this server (PROREZ_EXTENSION_IDS is not set)." };
  const r = await createPairingCode(getPrisma(), o.value);
  return { ok: true, value: { code: r.code, expiresAt: r.expiresAt.toISOString() } };
}

export async function revokeDeviceAction(deviceId: string): Promise<Result<null>> {
  const o = await owner();
  if (!o.ok) return o;
  if (!/^[0-9a-f-]{36}$/.test(deviceId)) return { ok: false, message: "Unknown device." };
  await revokeDevice(getPrisma(), o.value, deviceId);
  refresh();
  return { ok: true, value: null };
}

/** Answer (or change) a question; saving here is the owner's confirmation. */
export async function saveAnswerAction(input: { id: string; answer: string; scope: Scope; expiresAt: string | null }): Promise<Result<null>> {
  const o = await owner();
  if (!o.ok) return o;
  const db = getPrisma();
  const e = await db.answerBankEntry.findFirst({ where: { id: input.id, userId: o.value } });
  if (!e) return { ok: false, message: "This question no longer exists." };
  if (!input.answer.trim()) return { ok: false, message: "Enter an answer." };
  const company = e.jobId ? (await db.jobPosting.findUnique({ where: { id: e.jobId }, select: { company: true } }))?.company ?? null : null;
  const options = ((e.provenance as { options?: string[] }).options ?? []).filter(Boolean);
  const answer = e.answerType === "boolean" ? /^(yes|true)$/i.test(input.answer.trim()) : input.answer.trim().slice(0, 2000);
  try {
    if (e.status === "pending" && input.scope !== e.scope) await retireAnswer(db, o.value, e.id);
    await saveAnswer(db, o.value, { question: e.questionOriginal, answer, scope: input.scope, company, jobId: e.jobId, options, confirm: true, expiresAt: input.expiresAt ? new Date(input.expiresAt) : null, provenance: { savedFrom: "prorez" } });
  } catch (err) {
    return { ok: false, message: err instanceof Error ? err.message : "Could not save." };
  }
  refresh();
  return { ok: true, value: null };
}

export async function reconfirmAnswerAction(id: string): Promise<Result<null>> {
  const o = await owner();
  if (!o.ok) return o;
  const r = await confirmAnswer(getPrisma(), o.value, id, null);
  refresh();
  return r ? { ok: true, value: null } : { ok: false, message: "Nothing to confirm." };
}

export async function retireAnswerAction(id: string): Promise<Result<null>> {
  const o = await owner();
  if (!o.ok) return o;
  await retireAnswer(getPrisma(), o.value, id);
  refresh();
  return { ok: true, value: null };
}
