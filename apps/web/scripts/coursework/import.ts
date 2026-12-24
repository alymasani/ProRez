/**
 * Saves completed coursework as pending academic evidence in the master record's preferences: not the skills table, no
 * proficiency, outside the evidence hash. Registered courses are left out. 0 model calls.
 *
 *   npx tsx --env-file=<env> scripts/coursework/import.ts docs/m22/private/coursework.json [--apply]
 */
import { readFileSync } from "node:fs";
import { courseworkManifest, deriveCompetencies } from "../../lib/coursework/coursework";
import { courseworkRecordSchema } from "../../lib/coursework/resume-line";
import { getPrisma } from "../../lib/db/client";

async function main() {
  const [file, ...rest] = process.argv.slice(2);
  if (!file) throw new Error("Usage: import.ts <coursework.json> [--apply]");
  const { courses } = courseworkManifest.parse(JSON.parse(readFileSync(file, "utf8")));
  const records = courses.filter((c) => c.status !== "registered").map((c) => courseworkRecordSchema.parse({
    code: c.code, title: c.topic && c.basis === "academic_record" ? c.topic : c.title, status: c.status,
    onRecord: c.basis === "academic_record", competencies: deriveCompetencies(c).map((x) => x.skillId),
  }));
  console.log(JSON.stringify({ courses: records.length, printable: records.filter((r) => r.onRecord).length, withCompetencies: records.filter((r) => r.competencies.length).length }));
  if (!rest.includes("--apply")) return console.log("Dry run. Re-run with --apply to save.");
  const db = getPrisma();
  const owner = await db.masterResume.findFirst({ orderBy: { updatedAt: "desc" }, select: { userId: true } });
  if (!owner) throw new Error("No master résumé found.");
  // One atomic JSONB merge: every other preference stays as it is.
  const changed = await db.$executeRaw`UPDATE master_resumes SET letter_preferences = jsonb_set(coalesce(letter_preferences, '{}'::jsonb), '{coursework}', ${JSON.stringify(records)}::jsonb, true) WHERE user_id = ${owner.userId}::uuid`;
  console.log(`Saved (${changed} record).`);
  await db.$disconnect();
}

void main().catch((e) => { console.error(e instanceof Error ? e.message : e); process.exit(1); });
