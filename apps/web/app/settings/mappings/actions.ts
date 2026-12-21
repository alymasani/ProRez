"use server";
import { refresh } from "next/cache";
import { z } from "zod";
import { requireMutationAccess } from "@/lib/auth/server-actor";
import { getPrisma } from "@/lib/db/client";
import { applyOwnerAction } from "@/lib/autofill/semantic/knowledge";

type Result = { ok: true } | { ok: false; message: string };

const input = z.object({
  id: z.string().uuid(),
  action: z.discriminatedUnion("action", [
    z.object({ action: z.literal("correct"), canonicalId: z.string().min(1).max(60) }),
    z.object({ action: z.literal("reject") }),
    z.object({ action: z.literal("disable") }),
    z.object({ action: z.literal("enable") }),
    z.object({ action: z.literal("confirm") }),
    z.object({ action: z.literal("scope"), scope: z.string().min(1).max(220) }),
  ]),
});

/** A7: owner correction, rejection, confirmation, disabling or re-scoping of one saved field mapping. */
export async function fieldMappingAction(raw: unknown): Promise<Result> {
  const a = await requireMutationAccess();
  if (!a.ok || !a.actor.userId) return { ok: false, message: a.ok ? "Sign in to make changes." : a.message };
  const parsed = input.safeParse(raw);
  if (!parsed.success) return { ok: false, message: "Invalid request." };
  const r = await applyOwnerAction(getPrisma(), a.actor.userId, parsed.data.id, parsed.data.action);
  if (r.ok) refresh();
  return r;
}
