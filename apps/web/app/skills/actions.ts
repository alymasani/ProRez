"use server";

import { refresh } from "next/cache";
import { z } from "zod";
import { requireMutationAccess } from "@/lib/auth/server-actor";
import { getPrisma } from "@/lib/db/client";
import { fail, type MutationResult } from "@/lib/mutations/result";
import { importProjectHistory, removeProfileRecord, saveExperience, saveSkillEvidence, saveUserSkill } from "@/lib/skills/service";

export async function updateSkillsAction(form: FormData): Promise<MutationResult<{ id: string }>> {
  const gate = await requireMutationAccess();
  if (!gate.ok) return fail(gate.code, gate.message);
  const userId = gate.actor.userId;
  if (!userId) return fail("forbidden", "Sign in to update your profile.");
  const input = Object.fromEntries(form);
  const db = getPrisma();
  let result: MutationResult<{ id: string }>;
  switch (input.intent) {
    case "skill":
      result = await saveUserSkill(db, userId, { ...input, learningGoal: input.learningGoal === "on" });
      break;
    case "experience": {
      const id = z.uuid().or(z.literal("")).safeParse(input.id);
      if (!id.success) return fail("validation", "Invalid experience ID.");
      result = await saveExperience(db, userId, id.data || null, { ...input, isCurrent: input.isCurrent === "on" });
      break;
    }
    case "evidence":
      result = await saveSkillEvidence(db, userId, input);
      break;
    case "remove": {
      const parsed = z.object({ type: z.enum(["skill", "experience", "evidence"]), id: z.string().max(80) }).safeParse(input);
      if (!parsed.success || (parsed.data.type !== "skill" && !z.uuid().safeParse(parsed.data.id).success)) return fail("validation", "Invalid profile record.");
      result = await removeProfileRecord(db, userId, parsed.data.type, parsed.data.id);
      break;
    }
    case "import":
      result = await importProjectHistory(db, userId);
      break;
    default:
      return fail("validation", "Unknown profile action.");
  }
  if (result.ok) refresh();
  return result;
}
