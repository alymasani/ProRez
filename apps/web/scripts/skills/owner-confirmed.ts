/**
 * Owner-confirmed skills → Master Skills (`user_skills`, verification user_confirmed) and Evidence (`skill_evidence`
 * linking the skill to an existing experience). Independent of GitHub commit authorship: the owner's statement is the
 * evidence, and every note says what kind of involvement it is (personal familiarity, direct implementation, team
 * participation, professional use) so a writer never upgrades "used in a team project" into sole authorship.
 *
 * Uses the same service functions as the Skills page (saveUserSkill / saveSkillEvidence): optimistic versions, the
 * evidence revision bump and the catalogue seeding all apply. Never creates experiences: a link to a missing entry is
 * reported and skipped. Dry run by default.
 *
 *   npx tsx --env-file=<env> scripts/skills/owner-confirmed.ts --manifest docs/m22/private/owner-confirmed-skills.json [--apply]
 */
import { readFileSync } from "node:fs";
import { z } from "zod";
import { getPrisma } from "../../lib/db/client";
import { ensureSkillCatalog } from "../../lib/skills/catalog";
import { saveSkillEvidence, saveUserSkill } from "../../lib/skills/service";

export const ownerSkillManifest = z.object({
  confirmedAt: z.string(),
  skills: z.array(z.object({
    skillId: z.string().min(1).max(80),
    /** 1 exposure · 2 foundational · 3 hands-on practical · 4 strong · 5 expert (the Skills page's 1–5 scale). */
    selfProficiency: z.number().int().min(1).max(5),
    involvement: z.enum(["personal_familiarity", "direct_implementation", "team_participation", "professional_use", "coursework"]),
    notes: z.string().min(10).max(1800),
    links: z.array(z.object({
      /** Exact experience title in the master record. */
      experience: z.string().min(2),
      evidenceType: z.enum(["employment", "project", "education", "document", "hackathon", "open_source", "research", "training", "work_sample"]),
      supportingText: z.string().min(10).max(2000),
    })).default([]),
  })).min(1),
});

async function main() {
  const args = process.argv.slice(2);
  const manifestPath = args[args.indexOf("--manifest") + 1];
  const apply = args.includes("--apply");
  const m = ownerSkillManifest.parse(JSON.parse(readFileSync(manifestPath, "utf8")));
  const db = getPrisma();
  const owner = await db.masterResume.findFirst({ orderBy: { updatedAt: "desc" }, select: { userId: true } });
  if (!owner) throw new Error("No master résumé owner found.");
  const userId = owner.userId;
  if (apply) await ensureSkillCatalog(db);
  const catalog = new Set((await db.skill.findMany({ select: { id: true } })).map((s) => s.id));
  const experiences = await db.experience.findMany({ where: { userId }, select: { id: true, title: true } });
  const existing = new Map((await db.userSkill.findMany({ where: { userId }, select: { skillId: true, version: true, notes: true, verification: true, selfProficiency: true, interest: true, learningGoal: true, years: true, firstUsed: true, lastUsed: true, evidenceProficiency: true } })).map((s) => [s.skillId, s]));
  for (const s of m.skills) {
    const prev = existing.get(s.skillId);
    const inCatalog = catalog.has(s.skillId) || apply;
    const added = `Owner-confirmed ${m.confirmedAt} · involvement: ${s.involvement.replace(/_/g, " ")} · proficiency ${s.selfProficiency}/5. ${s.notes}`;
    // Keep earlier notes; a re-run of the same manifest adds nothing.
    const notes = !prev?.notes || prev.notes.includes(added) ? (prev?.notes || added) : `${prev.notes}\n${added}`.slice(-2000);
    const line = `${s.skillId.padEnd(10)} ${prev ? `update (${prev.verification} → user_confirmed)` : "create"}${inCatalog ? "" : " [catalogue row added on --apply]"}`;
    const links = s.links.map((l) => ({ ...l, exp: experiences.find((e) => e.title === l.experience) }));
    console.log(line, links.map((l) => (l.exp ? `→ ${l.experience}` : `→ MISSING "${l.experience}" (skipped)`)).join(" "));
    if (!apply) continue;
    const r = await saveUserSkill(db, userId, {
      skillId: s.skillId, selfProficiency: s.selfProficiency, evidenceProficiency: prev?.evidenceProficiency ?? "", years: prev?.years ?? "",
      firstUsed: prev?.firstUsed ? prev.firstUsed.toISOString().slice(0, 10) : "", lastUsed: prev?.lastUsed ? prev.lastUsed.toISOString().slice(0, 10) : "",
      verification: "user_confirmed", interest: prev?.interest ?? 2, learningGoal: prev?.learningGoal ?? false, notes, version: prev?.version ?? 0,
    });
    if (!r.ok) { console.log(`  ✗ ${s.skillId}: ${r.message}`); continue; }
    for (const l of links) {
      if (!l.exp) continue;
      const e = await saveSkillEvidence(db, userId, { skillId: s.skillId, experienceId: l.exp.id, evidenceType: l.evidenceType, supportingText: l.supportingText, verification: "user_confirmed" });
      if (!e.ok) console.log(`  ✗ evidence ${s.skillId} → ${l.experience}: ${e.message}`);
    }
  }
  console.log(apply ? "Applied." : "DRY RUN: nothing written. Re-run with --apply to save.");
  await db.$disconnect();
}

if (process.argv[1]?.includes("owner-confirmed")) void main().catch((e) => { console.error(e); process.exit(1); });
