"use server";

import { revalidatePath } from "next/cache";
import { requireOwner } from "@/lib/auth/session";
import { getPrisma } from "@/lib/db/client";
import { z } from "zod";
import { addPersonalItem, applyPersonalAction } from "@/lib/studio/personal-intelligence";
import { readVoiceProfile, VOICE_KINDS, voiceProfileSchema, type VoiceProfile } from "@/lib/studio/voice-profile";

export async function saveVoiceProfileV2Action(input: {
  formality: "formal" | "balanced" | "conversational" | null;
  technicalDepthCap: "light" | "moderate" | "deep" | null;
  naturalRegister: string | null;
  dislikedPhrases: string[];
  dislikedPatterns: string[];
  newExemplar?: {
    label: string;
    text: string;
    verdict: "approved" | "rejected";
    reason: string;
    origin: "owner_written" | "ai_rejected";
  } | null;
  removeExemplarId?: string | null;
}): Promise<{ ok: true; profile: VoiceProfile } | { ok: false; message: string }> {
  const { userId } = await requireOwner();
  const db = getPrisma();

  let saved: VoiceProfile | null = null;
  await db.$transaction(async (tx) => {
    await tx.masterResume.createMany({ data: [{ userId, letterPreferences: {} }], skipDuplicates: true });
    await tx.$queryRaw`SELECT user_id FROM master_resumes WHERE user_id = ${userId} FOR UPDATE`;
    const row = await tx.masterResume.findUnique({ where: { userId }, select: { letterPreferences: true } });
    const basePrefs = (row?.letterPreferences && typeof row.letterPreferences === "object"
      ? (row.letterPreferences as Record<string, unknown>)
      : {});
    const current = readVoiceProfile(basePrefs);

    let exemplars = [...(current.styleExemplars ?? [])];
    if (input.removeExemplarId) {
      exemplars = exemplars.filter((e) => e.id !== input.removeExemplarId);
    }
    if (input.newExemplar && input.newExemplar.text.trim()) {
      exemplars.push({
        id: `ex-${Date.now()}`,
        label: input.newExemplar.label.trim() || "Writing sample",
        text: input.newExemplar.text.trim().slice(0, 1800),
        verdict: input.newExemplar.verdict,
        reason: input.newExemplar.reason.trim().slice(0, 300),
        origin: input.newExemplar.verdict === "rejected" ? "ai_rejected" : input.newExemplar.origin,
        status: "owner_confirmed",
      });
    }

    const nextRegister = input.naturalRegister?.trim() || null;
    const nextDepthCap = input.technicalDepthCap ?? "moderate";
    const candidate = voiceProfileSchema.parse({
      ...current,
      version: 2,
      style: {
        ...current.style,
        formality: input.formality,
        // Sync legacy technicalDetail so v1 "deep" never persists alongside a v2 cap.
        technicalDetail: nextDepthCap,
        technicalDepthCap: nextDepthCap,
        naturalRegister: nextRegister,
        // Clear legacy reflective v1 fields when naturalRegister is explicitly configured.
        sentenceStyle: nextRegister ? null : current.style.sentenceStyle,
        vocabulary: nextRegister ? null : current.style.vocabulary,
        openingStyle: nextRegister ? null : current.style.openingStyle,
        closingStyle: nextRegister ? null : current.style.closingStyle,
        dislikedPhrases: input.dislikedPhrases.map((s) => s.trim()).filter(Boolean).slice(0, 60),
        dislikedPatterns: input.dislikedPatterns.map((s) => s.trim()).filter(Boolean).slice(0, 40),
      },
      styleExemplars: exemplars.slice(0, 8),
    });

    await tx.masterResume.update({
      where: { userId },
      data: { letterPreferences: { ...basePrefs, voiceProfile: candidate } as object },
    });
    saved = candidate;
  });

  revalidatePath("/settings/voice");
  revalidatePath("/settings");
  return { ok: true, profile: saved! };
}

// ---------------------------------------------------------------------------
// Cover Letter Studio V2: Personal Intelligence items (review, promote, edit, add, remove)
// ---------------------------------------------------------------------------

const personalActionSchema = z.discriminatedUnion("op", [
  z.object({ op: z.literal("promote"), id: z.string().min(1).max(80), certainty: z.enum(["confirmed_fact", "confirmed_aspiration", "documented_evidence"]) }),
  z.object({ op: z.literal("unconfirm"), id: z.string().min(1).max(80) }),
  z.object({ op: z.literal("remove"), id: z.string().min(1).max(80) }),
  z.object({ op: z.literal("edit"), id: z.string().min(1).max(80), text: z.string().min(1).max(1500), title: z.string().max(120).optional(), tags: z.array(z.string().max(40)).max(16).optional() }),
  z.object({ op: z.literal("add"), kind: z.enum(VOICE_KINDS), text: z.string().min(1).max(1500), title: z.string().max(120).optional(), tags: z.array(z.string().max(40)).max(16).optional() }),
]);

export async function personalItemAction(raw: unknown): Promise<{ ok: true; profile: VoiceProfile } | { ok: false; message: string }> {
  const parsed = personalActionSchema.safeParse(raw);
  if (!parsed.success) return { ok: false, message: "That change is not valid." };
  const input = parsed.data;
  const { userId } = await requireOwner();
  const db = getPrisma();
  let saved: VoiceProfile | null = null;
  let message: string | null = null;
  await db.$transaction(async (tx) => {
    await tx.masterResume.createMany({ data: [{ userId, letterPreferences: {} }], skipDuplicates: true });
    await tx.$queryRaw`SELECT user_id FROM master_resumes WHERE user_id = ${userId} FOR UPDATE`;
    const row = await tx.masterResume.findUnique({ where: { userId }, select: { letterPreferences: true } });
    const prefs = (row?.letterPreferences && typeof row.letterPreferences === "object" ? row.letterPreferences : {}) as Record<string, unknown>;
    const current = readVoiceProfile(prefs);
    const next = input.op === "add"
      ? addPersonalItem(current, { kind: input.kind, text: input.text, title: input.title, tags: input.tags })
      : applyPersonalAction(current, input.id, input.op === "promote" ? { op: "promote", certainty: input.certainty } : input.op === "edit" ? { op: "edit", text: input.text, title: input.title, tags: input.tags } : { op: input.op });
    if (!next) { message = "That item no longer exists."; return; }
    const candidate = voiceProfileSchema.parse(next);
    await tx.masterResume.update({ where: { userId }, data: { letterPreferences: { ...prefs, voiceProfile: candidate } as object } });
    saved = candidate;
  });
  if (!saved) return { ok: false, message: message ?? "Not saved." };
  revalidatePath("/settings/voice");
  return { ok: true, profile: saved };
}
