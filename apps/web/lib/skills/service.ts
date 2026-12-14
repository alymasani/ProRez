import { z } from "zod";
import type { Prisma, PrismaClient } from "../generated/prisma/client";
import { markEvidenceMutated } from "../cache/evidence-cache";
import { fail, type MutationResult } from "../mutations/result";
import { ensureSkillCatalog } from "./catalog";

export const verifications = ["user_confirmed", "document_supported", "project_supported", "inferred", "unverified", "rejected"] as const;
export const experienceKinds = ["employment", "project", "education", "certification", "hackathon", "open_source", "research", "training", "work_sample"] as const;
export const supportedSkill = (verification: string) => ["user_confirmed", "document_supported", "project_supported"].includes(verification);
const optionalText = z.string().trim().max(200).transform((s) => s || null);
const optionalDate = z.union([z.literal(""), z.iso.date()]).transform((s) => s ? new Date(`${s}T00:00:00Z`) : null);
const optionalNumber = (max: number) => z.union([z.literal(""), z.coerce.number().min(0).max(max)]).transform((n) => n === "" ? null : n);
const lines = z.string().max(5000).transform((s) => s.split(/\r?\n/).map((line) => line.trim()).filter(Boolean).slice(0, 40));
const safeUrl = z.string().trim().max(2048).refine((s) => {
  if (!s) return true;
  try {
    const url = new URL(s);
    return url.protocol === "https:" && !url.username && !url.password;
  } catch { return false; }
}, "Enter a public HTTPS link.").transform((s) => s || null);

const skillInput = z.object({
  skillId: z.string().min(1).max(80),
  selfProficiency: optionalNumber(5).refine((n) => n === null || Number.isInteger(n) && n > 0),
  evidenceProficiency: optionalNumber(5).refine((n) => n === null || Number.isInteger(n) && n > 0),
  years: optionalNumber(60),
  firstUsed: optionalDate,
  lastUsed: optionalDate,
  verification: z.enum(verifications),
  interest: z.coerce.number().int().min(0).max(3),
  learningGoal: z.boolean(),
  notes: z.string().trim().max(2000),
  version: z.coerce.number().int().nonnegative(),
}).refine((v) => !v.firstUsed || !v.lastUsed || v.firstUsed <= v.lastUsed, "Last used must follow first used.");

const experienceInput = z.object({
  kind: z.enum(experienceKinds),
  title: z.string().trim().min(1).max(200),
  organization: optionalText, role: optionalText, location: optionalText,
  startDate: optionalDate, endDate: optionalDate, isCurrent: z.boolean(),
  description: z.string().trim().max(10_000),
  achievements: lines, technologies: lines,
  url: safeUrl, completion: optionalText,
}).refine((v) => (!v.startDate || !v.endDate || v.startDate <= v.endDate) && (!v.isCurrent || !v.endDate), "Check the experience dates.");

const changed = (tx: Prisma.TransactionClient, userId: string) => tx.appUser.update({ where: { id: userId }, data: { skillsVersion: { increment: 1 } } });
const ok = (id: string) => ({ ok: true as const, value: { id } });

export async function loadSkills(db: PrismaClient, userId: string, query = "", category = "", verification = "") {
  if (process.env.PROREZ_WRITE_FREEZE !== "true") await ensureSkillCatalog(db);
  return Promise.all([
    db.skill.findMany({ where: { deprecated: false }, select: { id: true, name: true, category: true }, orderBy: { name: "asc" } }),
    db.userSkill.findMany({
      where: {
        userId, ...(verification ? { verification } : {}),
        skill: {
          ...(category ? { category } : {}),
          ...(query ? { OR: [{ name: { contains: query, mode: "insensitive" } }, { aliases: { some: { alias: { contains: query.toLowerCase() } } } }] } : {}),
        },
      },
      include: { skill: true }, orderBy: { skill: { name: "asc" } }, take: 300,
    }),
    db.experience.findMany({ where: { userId }, orderBy: { updatedAt: "desc" }, take: 300 }),
    db.skillEvidence.findMany({ where: { userId }, include: { skill: true }, orderBy: { createdAt: "desc" }, take: 600 }),
  ]);
}

export async function saveUserSkill(db: PrismaClient, userId: string, input: unknown): Promise<MutationResult<{ id: string }>> {
  const parsed = skillInput.safeParse(input);
  if (!parsed.success) return fail("validation", parsed.error.issues[0].message);
  const { skillId, version, ...fields } = parsed.data;
  await ensureSkillCatalog(db);
  const res = await db.$transaction(async (tx) => {
    if (!(await tx.skill.findFirst({ where: { id: skillId, deprecated: false }, select: { id: true } }))) return fail("validation", "Select an active catalogue skill.");
    if (["document_supported", "project_supported"].includes(fields.verification)) {
      const support = await tx.skillEvidence.findFirst({
        where: { userId, skillId, evidenceType: fields.verification === "project_supported" ? "project" : "document", verification: "user_confirmed" }, select: { id: true },
      });
      if (!support) return fail("validation", "Confirm matching evidence before using this verification status.");
    }
    if (version > 0) {
      const result = await tx.userSkill.updateMany({ where: { userId, skillId, version }, data: { ...fields, version: { increment: 1 } } });
      if (!result.count) return fail("version_conflict", "This skill changed in another session. Refresh and try again.");
    } else {
      const result = await tx.userSkill.createMany({ data: { userId, skillId, ...fields }, skipDuplicates: true });
      if (!result.count) return fail("duplicate", "This skill is already on your profile.");
    }
    await changed(tx, userId);
    return ok(skillId);
  });
  if (res.ok) markEvidenceMutated(db, userId);
  return res;
}

export async function saveExperience(db: PrismaClient, userId: string, id: string | null, input: unknown): Promise<MutationResult<{ id: string }>> {
  const parsed = experienceInput.safeParse(input);
  if (!parsed.success) return fail("validation", parsed.error.issues[0].message);
  const res = await db.$transaction(async (tx) => {
    if (id) {
      const updated = await tx.experience.updateMany({ where: { id, userId }, data: parsed.data });
      if (!updated.count) return fail("not_found", "Experience not found.");
      await changed(tx, userId);
      return ok(id);
    }
    const created = await tx.experience.create({ data: { ...parsed.data, userId }, select: { id: true } });
    await changed(tx, userId);
    return ok(created.id);
  });
  if (res.ok) markEvidenceMutated(db, userId);
  return res;
}

const evidenceInput = z.object({
  skillId: z.string().min(1).max(80), experienceId: z.uuid(),
  evidenceType: z.enum(["employment", "project", "education", "document", "certification", "hackathon", "open_source", "research", "training", "work_sample"]),
  supportingText: z.string().trim().min(1).max(2000),
  verification: z.enum(["user_confirmed", "inferred", "unverified", "rejected"]),
});

export async function saveSkillEvidence(db: PrismaClient, userId: string, input: unknown): Promise<MutationResult<{ id: string }>> {
  const parsed = evidenceInput.safeParse(input);
  if (!parsed.success) return fail("validation", parsed.error.issues[0].message);
  const { skillId, experienceId, ...fields } = parsed.data;
  const res = await db.$transaction(async (tx) => {
    const experience = await tx.experience.findFirst({ where: { id: experienceId, userId }, select: { kind: true } });
    if (!experience || !await tx.userSkill.findUnique({ where: { userId_skillId: { userId, skillId } }, select: { id: true } })) {
      return fail("not_found", "Choose a skill and experience from your own profile.");
    }
    if (fields.evidenceType === "project" && experience.kind !== "project") return fail("validation", "Project evidence needs a project experience.");
    const data = { ...fields, reviewedAt: fields.verification === "user_confirmed" || fields.verification === "rejected" ? new Date() : null };
    const row = await tx.skillEvidence.upsert({
      where: { userId_skillId_experienceId: { userId, skillId, experienceId } },
      create: { userId, skillId, experienceId, ...data }, update: data,
    });
    await changed(tx, userId);
    return ok(row.id);
  });
  if (res.ok) markEvidenceMutated(db, userId);
  return res;
}

export async function removeProfileRecord(db: PrismaClient, userId: string, type: "skill" | "experience" | "evidence", id: string): Promise<MutationResult<{ id: string }>> {
  const res = await db.$transaction(async (tx) => {
    const { count } = type === "skill" ? await tx.userSkill.deleteMany({ where: { userId, skillId: id } })
      : type === "experience" ? await tx.experience.deleteMany({ where: { userId, id } })
        : await tx.skillEvidence.deleteMany({ where: { userId, id } });
    if (!count) return fail("not_found", "Profile record not found.");
    if (type === "skill") await tx.skillEvidence.deleteMany({ where: { userId, skillId: id } });
    await changed(tx, userId);
    return ok(id);
  });
  if (res.ok) markEvidenceMutated(db, userId);
  return res;
}

/** Copy existing real projects as reviewable experiences, without confirming inferred skills. */
export async function importProjectHistory(db: PrismaClient, userId: string): Promise<MutationResult<{ id: string }>> {
  const res = await db.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM app_users WHERE id = ${userId}::uuid FOR UPDATE`;
    const projects = await tx.project.findMany({ where: { isDemo: false }, take: 300, orderBy: { createdAt: "desc" } });
    const present = await tx.experience.findMany({ where: { userId, source: "imported" }, select: { sourceRef: true } });
    const refs = new Set(present.map((row) => row.sourceRef));
    const { count } = await tx.experience.createMany({ data: projects.filter((project) => !refs.has(`projects:${project.id}`)).map((project) => ({
      userId, kind: "project", source: "imported", sourceRef: `projects:${project.id}`,
      title: project.name, description: project.description, technologies: project.technologies, url: project.repoUrl,
      completion: project.testStatus === "passing" ? "Tests passed" : null,
    })) });
    if (count) await changed(tx, userId);
    return ok(String(count));
  });
  if (res.ok && Number(res.value.id) > 0) markEvidenceMutated(db, userId);
  return res;
}
