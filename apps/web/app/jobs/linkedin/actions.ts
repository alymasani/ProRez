"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { requireOwner } from "@/lib/auth/session";
import { getPrisma } from "@/lib/db/client";
import { linkedinJobId, parseLinkedInInput } from "@/lib/jobs/linkedin/parse";
import { ingestLinkedIn, linkedinDiscoveryEnabled, type IngestResult } from "@/lib/jobs/linkedin/service";

const input = z.object({ text: z.string().min(1).max(400_000), dryRun: z.boolean() });

/** Lines of the form "<LinkedIn job link> <employer application link>" give the verified employer destination. */
function externalPairs(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of text.split(/\r?\n/)) {
    const urls = line.match(/https?:\/\/\S+/g) ?? [];
    if (urls.length !== 2) continue;
    const id = linkedinJobId(urls[0]);
    if (id && !linkedinJobId(urls[1]) && !/linkedin\.com/i.test(urls[1])) out[id] = urls[1];
  }
  return out;
}

export async function importLinkedInAction(raw: unknown): Promise<{ ok: true; result: IngestResult } | { ok: false; message: string }> {
  await requireOwner();
  if (!linkedinDiscoveryEnabled()) return { ok: false, message: "LinkedIn discovery is off (PROREZ_LINKEDIN_DISCOVERY). Nothing was imported." };
  const parsed = input.safeParse(raw);
  if (!parsed.success) return { ok: false, message: "Paste a LinkedIn job-alert email or LinkedIn job links." };
  const items = parseLinkedInInput(parsed.data.text);
  if (!items.length) return { ok: false, message: "No LinkedIn job links were found in what you pasted." };
  const via = /<a\b|job alert|jobs you may be interested in/i.test(parsed.data.text) ? "alert_email" : "pasted_link";
  const result = await ingestLinkedIn(getPrisma(), items, { dryRun: parsed.data.dryRun, via, externalUrls: externalPairs(parsed.data.text) });
  if (!parsed.data.dryRun) { revalidatePath("/jobs"); revalidatePath("/jobs/linkedin"); }
  return { ok: true, result };
}
