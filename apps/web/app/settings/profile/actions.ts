"use server";

import { revalidatePath } from "next/cache";
import { requireOwner } from "@/lib/auth/session";
import { getPrisma } from "@/lib/db/client";
import { saveApplicationProfile, type ApplicationProfile } from "@/lib/autofill/application-profile";

export async function saveApplicationProfileAction(
  input: unknown,
): Promise<{ ok: true; profile: ApplicationProfile } | { ok: false; message: string }> {
  const { userId } = await requireOwner();
  const result = await saveApplicationProfile(getPrisma(), userId, input);
  if (result.ok) {
    revalidatePath("/settings/profile");
    revalidatePath("/settings");
  }
  return result;
}
