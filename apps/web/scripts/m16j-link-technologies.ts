/**
 * Links technologies that AI-extracted contributions already name (evidence "used_in_source") to catalogue skills,
 * as ContributionSkill rows at level "exposure". It never creates user_skills (no personal proficiency is asserted),
 * never approves or edits a contribution, and skips names the catalogue does not know.
 * DRY-RUN BY DEFAULT.
 *   DATABASE_URL=<url> OWNER_ID=<uuid> node node_modules/tsx/dist/cli.mjs scripts/m16j-link-technologies.ts [--apply]
 * --apply on a non-local database requires LINK_APPROVED_FOR=<OWNER_ID>. --apply first runs ensureSkillCatalog (additive vocabulary rows).
 */
import "dotenv/config";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "../lib/generated/prisma/client";
import { ensureSkillCatalog } from "../lib/skills/catalog";

const URL_ = process.env.DATABASE_URL ?? "", OWNER = process.env.OWNER_ID ?? "", APPLY = process.argv.includes("--apply");
const isLocal = /@(127\.0\.0\.1|localhost)[:/]/.test(URL_);
async function main() {
  if (!URL_ || !OWNER) { console.error("DATABASE_URL and OWNER_ID are required."); process.exit(2); }
  if (APPLY && !isLocal && process.env.LINK_APPROVED_FOR !== OWNER) { console.error("REFUSED: --apply on a non-local database needs LINK_APPROVED_FOR=<OWNER_ID>."); process.exit(3); }
  const db = new PrismaClient({ adapter: new PrismaPg({ connectionString: URL_ }) });
  if (APPLY) await ensureSkillCatalog(db);
  const skills = await db.skill.findMany({ select: { id: true, name: true, aliases: { select: { alias: true } } } });
  const byName = new Map(skills.flatMap((s) => [[s.name.toLowerCase(), s.id] as const, ...s.aliases.map((a) => [a.alias.toLowerCase(), s.id] as const)]));
  const rows = await db.contribution.findMany({ where: { userId: OWNER, origin: "ai_extracted" }, select: { id: true, title: true, detail: true } });
  let linked = 0, unknown = 0;
  for (const c of rows) {
    const techs = ((c.detail as { technologies?: { name: string; role?: string; evidence?: string }[] } | null)?.technologies ?? []).filter((t) => t.evidence === "used_in_source");
    for (const t of techs) {
      const id = byName.get(t.name.toLowerCase());
      if (!id) { unknown++; console.log(`  no catalogue skill: "${t.name}" (${c.title.slice(0, 50)})`); continue; }
      console.log(`  ${APPLY ? "link" : "would link"}: "${t.name}" -> ${id} (exposure) on "${c.title.slice(0, 50)}"`);
      if (APPLY) await db.contributionSkill.createMany({ data: [{ userId: OWNER, contributionId: c.id, skillId: id, role: t.role === "hardware" ? "hardware" : (t.role ?? "tool"), level: "exposure" }], skipDuplicates: true });
      linked++;
    }
  }
  console.log(`${APPLY ? "applied" : "DRY RUN"}: ${linked} link(s), ${unknown} unknown name(s), ${rows.length} contribution(s)`);
  await db.$disconnect();
}
main().catch((e) => { console.error(e); process.exit(1); });
