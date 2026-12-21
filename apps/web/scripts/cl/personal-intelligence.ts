/**
 * Cover Letter Studio V2: import Personal Intelligence into the owner's Voice Profile.
 *
 *   npx tsx --env-file=<env> scripts/cl/personal-intelligence.ts [--seed <json>] [--profile <ProRez_Personal_Intelligence_Profile.md>]
 *                                                                [--owner-confirmed] [--apply]
 *
 * Default is a DRY RUN: reads the current profile, prints refs added / updated / kept (never the personal text) and
 * writes nothing. --apply writes master_resumes.letter_preferences.voiceProfile in one locked transaction.
 * --owner-confirmed marks imported markdown entries owner-confirmed (the owner states the file is theirs); seed items
 * are owner context and always confirmed. Interpretations and inferences are never confirmed by import.
 * Owner edits made in Settings → Voice win over a re-import (merge by ref).
 */
import { readFileSync } from "node:fs";
import { getPrisma } from "../../lib/db/client";
import { addPersonalItem, mergePersonalItems, parsePersonalProfileMarkdown } from "../../lib/studio/personal-intelligence";
import { readVoiceProfile, voiceProfileSchema, type VoiceProfile } from "../../lib/studio/voice-profile";

const arg = (name: string) => { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] : undefined; };
const has = (name: string) => process.argv.includes(name);

interface Seed { source: string; items: { ref: string; kind: never; certainty: never; title: string; tags: string[]; text: string }[]; attribution: { id: string; subjects: string[]; rule: string }[] }

export function applyImports(current: VoiceProfile, seed: Seed | null, md: string | null, ownerConfirmed: boolean, now = new Date()) {
  let p = current;
  const report: string[] = [];
  if (seed) {
    for (const it of seed.items) {
      const existing = p.items.find((x) => x.ref === it.ref);
      if (existing && existing.source !== seed.source) { report.push(`kept ${it.ref} (owner-edited)`); continue; }
      p = addPersonalItem(p, { ...it }, now);
      p = { ...p, items: p.items.map((x) => (x.ref === it.ref ? { ...x, source: seed.source } : x)) };
      report.push(`${existing ? "updated" : "added"} ${it.ref}`);
    }
    const byId = new Map((p.attribution ?? []).map((r) => [r.id, r]));
    for (const r of seed.attribution) byId.set(r.id, r);
    p = { ...p, attribution: [...byId.values()] };
    report.push(`attribution rules: ${seed.attribution.map((r) => r.id).join(", ")}`);
  }
  if (md) {
    const parsed = parsePersonalProfileMarkdown(md);
    const r = mergePersonalItems(p, parsed, { source: "personal-intelligence-profile", ownerConfirmed, now });
    p = r.profile;
    report.push(`profile: parsed ${parsed.map((x) => `${x.ref}(${x.kind}/${x.certainty})`).join(" ")}`, `added ${r.added.join(",") || "-"}; updated ${r.updated.join(",") || "-"}; kept ${r.kept.join(",") || "-"}`);
    const missing = [...Array.from({ length: 13 }, (_, i) => `P${String(i + 1).padStart(2, "0")}`), ...Array.from({ length: 7 }, (_, i) => `A${String(i + 1).padStart(2, "0")}`)].filter((ref) => !parsed.some((x) => x.ref === ref));
    if (missing.length) report.push(`not found in the profile: ${missing.join(", ")}`);
  }
  return { profile: voiceProfileSchema.parse(p), report };
}

async function main() {
  const seedPath = arg("--seed"), mdPath = arg("--profile");
  if (!seedPath && !mdPath) throw new Error("Give --seed <json> and/or --profile <md>.");
  const seed = seedPath ? (JSON.parse(readFileSync(seedPath, "utf8")) as Seed) : null;
  const md = mdPath ? readFileSync(mdPath, "utf8") : null;
  const db = getPrisma();
  const owner = await db.masterResume.findFirst({ select: { userId: true, letterPreferences: true } });
  if (!owner) throw new Error("No master_resumes row.");
  const { profile, report } = applyImports(readVoiceProfile(owner.letterPreferences), seed, md, has("--owner-confirmed"));
  console.log(report.join("\n"));
  console.log(`items: ${profile.items.length} (${profile.items.filter((i) => i.status === "owner_confirmed").length} confirmed)`);
  if (!has("--apply")) { console.log("DRY RUN: nothing written. Re-run with --apply to save."); return; }
  await db.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT user_id FROM master_resumes WHERE user_id = ${owner.userId} FOR UPDATE`;
    const row = await tx.masterResume.findUnique({ where: { userId: owner.userId }, select: { letterPreferences: true } });
    const prefs = (row?.letterPreferences && typeof row.letterPreferences === "object" ? row.letterPreferences : {}) as Record<string, unknown>;
    const fresh = applyImports(readVoiceProfile(prefs), seed, md, has("--owner-confirmed")).profile;
    await tx.masterResume.update({ where: { userId: owner.userId }, data: { letterPreferences: { ...prefs, voiceProfile: fresh } as object } });
  });
  console.log("Saved.");
}

if (process.argv[1]?.endsWith("personal-intelligence.ts")) main().then(() => process.exit(0), (e) => { console.error(e instanceof Error ? e.message : e); process.exit(1); });
