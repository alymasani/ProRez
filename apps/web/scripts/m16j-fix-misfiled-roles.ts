/**
 * Moves accomplishments that the old importer filed under an Education record back to their own Experience/Project entry.
 * DRY-RUN BY DEFAULT: prints the plan, writes nothing.
 *   DATABASE_URL=<url> OWNER_ID=<uuid> node node_modules/tsx/dist/cli.mjs scripts/m16j-fix-misfiled-roles.ts [--master <file.md>] [--apply]
 * --apply on a non-local database additionally requires FIX_APPROVED_FOR=<OWNER_ID> (explicit owner approval, after a backup).
 * Never deletes, never rewrites text, never changes verification; one transaction; re-running is a no-op.
 */
import "dotenv/config";
import { readFileSync } from "node:fs";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "../lib/generated/prisma/client";
import { loadEvidence, parseMasterMarkdown, syncAchievements } from "../lib/studio/master";
import { importRef, planMisfiledRoleFix } from "../lib/studio/master-repair";

const arg = (k: string, d = "") => (process.argv.includes(k) ? process.argv[process.argv.indexOf(k) + 1] : d);
const URL_ = process.env.DATABASE_URL ?? "";
const OWNER = process.env.OWNER_ID ?? "";
const APPLY = process.argv.includes("--apply");
const MASTER = arg("--master", "C:/Users/amrm2/Downloads/master_resume.md");
const isLocal = /@(127\.0\.0\.1|localhost)[:/]/.test(URL_);

async function main() {
  if (!URL_ || !OWNER) { console.error("DATABASE_URL and OWNER_ID are required."); process.exit(2); }
  if (APPLY && !isLocal && process.env.FIX_APPROVED_FOR !== OWNER) { console.error("REFUSED: --apply on a non-local database needs FIX_APPROVED_FOR=<OWNER_ID> (owner approval, after a backup)."); process.exit(3); }
  const db = new PrismaClient({ adapter: new PrismaPg({ connectionString: URL_ }) });
  const parsed = parseMasterMarkdown(readFileSync(MASTER, "utf8"));
  const evidence = await loadEvidence(db, OWNER);
  const plan = planMisfiledRoleFix(parsed, evidence.experiences);
  console.log(`${APPLY ? "APPLY" : "DRY RUN"} on ${isLocal ? "local" : "NON-LOCAL"} database`);
  for (const it of plan.items) console.log(`- "${it.entry.title}" (${it.entry.section}): move ${it.moves.length} accomplishment(s) from "${[...new Set(it.moves.map((m) => m.fromTitle))].join('", "')}" to ${it.targetExperienceId ? `existing ${it.targetExperienceId}` : "a NEW record"}`);
  if (!plan.items.length) console.log("nothing misfiled; no change needed");
  if (!APPLY || !plan.items.length) { await db.$disconnect(); return; }
  await db.$transaction(async (tx) => {
    for (const it of plan.items) {
      let target = it.targetExperienceId;
      if (!target) {
        const kind = it.entry.section === "experience" ? "employment" : "project";
        const created = await tx.experience.upsert({
          where: { userId_sourceRef: { userId: OWNER, sourceRef: importRef(it.entry) } },
          create: { userId: OWNER, kind, title: it.entry.title.slice(0, 200), organization: it.entry.organization || null, location: it.entry.location || null, description: it.entry.dates ? `Dates: ${it.entry.dates}` : "", technologies: it.entry.technologies.slice(0, 20), source: "imported", sourceRef: importRef(it.entry) },
          update: {},
        });
        target = created.id;
      }
      const max = await tx.resumeAccomplishment.aggregate({ where: { userId: OWNER, experienceId: target }, _max: { position: true } });
      let position = (max._max.position ?? -1) + 1;
      for (const m of it.moves) await tx.resumeAccomplishment.update({ where: { id: m.accomplishmentId }, data: { experienceId: target, position: position++ } });
      for (const from of new Set(it.moves.map((m) => m.fromExperienceId))) await syncAchievements(tx as unknown as PrismaClient, OWNER, from);
      await syncAchievements(tx as unknown as PrismaClient, OWNER, target);
    }
    await tx.appUser.update({ where: { id: OWNER }, data: { skillsVersion: { increment: 1 } } });
  }, { timeout: 60_000 });
  console.log("applied");
  await db.$disconnect();
}
main().catch((e) => { console.error(e); process.exit(1); });
