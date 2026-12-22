/**
 * Coursework → skill proposals (read-only database, 0 model calls, nothing written to the record).
 *
 * Reads a private course manifest (lib/coursework courseworkManifest), derives competencies from the calendar text,
 * cross-references the record's verified evidence and writes an owner-review report.
 *
 *   npx tsx --env-file=<env> scripts/coursework/propose.ts docs/m22/private/coursework.json [--report docs/m22/private/COURSEWORK.md]
 */
import { readFileSync, writeFileSync } from "node:fs";
import { conceptName } from "../../lib/ats/taxonomy";
import { buildSkillRecords, COURSE_CONCEPTS, courseKey, courseworkManifest, deriveCompetencies } from "../../lib/coursework/coursework";
import { getPrisma } from "../../lib/db/client";
import { CLAIMED_SKILL_STATES } from "../../lib/studio/master";

async function main() {
  const [file, ...rest] = process.argv.slice(2);
  if (!file) throw new Error("Usage: propose.ts <coursework.json> [--report <path>]");
  const report = rest.includes("--report") ? rest[rest.indexOf("--report") + 1] : "docs/m22/private/COURSEWORK.md";
  const { courses } = courseworkManifest.parse(JSON.parse(readFileSync(file, "utf8")));
  const db = getPrisma();
  const owner = await db.masterResume.findFirst({ orderBy: { updatedAt: "desc" }, select: { userId: true } });
  if (!owner) throw new Error("No master résumé found.");
  const userId = owner.userId;
  const claimed = new Set((await db.userSkill.findMany({ where: { userId, verification: { in: CLAIMED_SKILL_STATES as never } }, select: { skillId: true } })).map((s) => s.skillId));
  const links = await db.skillEvidence.findMany({ where: { userId }, select: { skillId: true, verification: true, experience: { select: { title: true, kind: true } } } });
  const support = links.flatMap((l) => (l.experience ? [{ skillId: l.skillId, experienceTitle: l.experience.title, experienceKind: l.experience.kind, verified: CLAIMED_SKILL_STATES.includes(l.verification) }] : []));
  const inventory = (await db.skillInventory.findUnique({ where: { userId }, select: { inventory: true } }))?.inventory as { skills?: { id: string; involvement: string; eligibility: string; evidence: { repo: string }[] }[] } | undefined;
  const repo = (inventory?.skills ?? []).map((s) => ({ skillId: s.id, involvement: s.involvement, eligibility: s.eligibility, repos: s.evidence.map((e) => e.repo) }));
  const proposals = buildSkillRecords(courses, support, claimed, repo);
  const open = proposals.filter((p) => !p.alreadyOnRecord && p.countsTowardCoverage);
  const fresh = open.filter((p) => p.certainty === "supported"), unsure = open.filter((p) => p.certainty === "needs_confirmation");
  const name = (id: string) => COURSE_CONCEPTS[id] ?? conceptName(id);
  const future = proposals.filter((p) => !p.countsTowardCoverage);
  const unmapped = courses.filter((c) => !deriveCompetencies(c).length);
  const row = (p: (typeof proposals)[number]) => `| ${name(p.skillId)} | ${p.depth.replace(/_/g, " ")} | ${p.courses.map((c) => `${c.key}${c.status === "awaiting_results" ? " (awaiting results)" : c.status === "registered" ? " (registered)" : ""}: "${c.phrase}"${c.source === "official_calendar" ? "" : " [unverified text]"}`).join("; ")} | ${p.alsoSupportedBy.join("; ") || "—"} | ${p.repositories.slice(0, 4).join("; ") || "—"} |`;
  const table = (title: string, xs: typeof proposals) => [`## ${title} (${xs.length})`, "", "| Skill | Strongest evidence | Courses (supporting words) | Record entries | Repositories |", "|---|---|---|---|---|", ...xs.map(row), ""];
  writeFileSync(report, [
    "# Unified skill records from coursework (private; nothing applied)", "",
    "Confirm per skill. No proficiency is assigned until you choose one. Registered courses do not count toward coverage.", "",
    ...table("New to your record, supported by official course text or existing work", fresh),
    ...table("Uncertain: please confirm (only unverified course text)", unsure),
    ...table("Already on your record; coursework adds support", proposals.filter((p) => p.alreadyOnRecord && p.countsTowardCoverage)),
    ...table("Registered courses only (not counted)", future),
    "## Courses with no derived skill", "", ...unmapped.map((c) => `- ${courseKey(c)} ${c.title} (${c.descriptionSource})`), "",
  ].join("\n"));
  console.log(JSON.stringify({ courses: courses.length, competencies: proposals.length, new: fresh.map((p) => p.skillId), uncertain: unsure.map((p) => p.skillId), supportsExisting: proposals.filter((p) => p.alreadyOnRecord).map((p) => p.skillId), registeredOnly: future.map((p) => p.skillId), unmapped: unmapped.map(courseKey), report }));
  await db.$disconnect();
}

void main().catch((e) => { console.error(e instanceof Error ? e.message : e); process.exit(1); });
