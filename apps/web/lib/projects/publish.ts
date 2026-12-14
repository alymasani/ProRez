/**
 * Milestone 5F: review hand-off, portfolio records and GitHub publication.
 * Publication requires an explicit owner approval bound to the exact reviewed
 * commit; the secret scan runs again before any push; private by default.
 */
import type { PrismaClient } from "../generated/prisma/client";
import { fail, type MutationResult } from "../mutations/result";
import { saveUserSkill } from "../skills/service";
import type { GitHub } from "./github";
import { notifyProject } from "./notify";
import { knownSecretValues, scanSecrets } from "./qa";
import type { Blueprint, Proposal } from "./schemas";
import { skillCatalog } from "../skills/catalog";
import { transitionBuild } from "./state";
import { git } from "./workspace";
import { markEvidenceMutated } from "../cache/evidence-cache";

const ok = <T>(value: T) => ({ ok: true as const, value });
const NAME = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/;
const REPO = /^[A-Za-z0-9._-]{1,100}$/;

async function latestSucceeded(db: PrismaClient, buildId: string) {
  return db.projectExecution.findFirst({ where: { buildId, status: "succeeded" }, orderBy: { finishedAt: "desc" }, include: { reviews: { orderBy: { createdAt: "desc" }, take: 1 } } });
}

/**
 * Accepting the review completes the build and records it in the professional
 * profile as AI-assisted. Skill evidence is created UNVERIFIED and proficiency is
 * never changed: the owner confirms personal contribution before résumé use.
 */
export async function acceptProject(db: PrismaClient, userId: string, buildId: string): Promise<MutationResult<{ experienceId: string }>> {
  const build = await db.projectBuild.findFirst({ where: { id: buildId, userId }, include: { currentBlueprint: true, selectedProposal: true, job: { select: { title: true, company: true } } } });
  if (!build) return fail("not_found", "This project no longer exists.");
  const exec = await latestSucceeded(db, buildId);
  if (build.status !== "awaiting_review" || !exec) return fail("invalid_transition", "Only a built project awaiting review can be accepted.");
  const outcome = exec.reviews[0]?.outcome;
  if (!outcome || outcome === "failed" || outcome === "needs_repair") return fail("invalid_transition", "The quality gate did not pass; repair or retry the build first.");
  const experienceId = await recordPortfolio(db, userId, buildId);
  const moved = await transitionBuild(db, buildId, "awaiting_review", "completed");
  return moved.ok ? ok({ experienceId }) : moved;
}

export async function recordPortfolio(db: PrismaClient, userId: string, buildId: string, repoUrl?: string | null): Promise<string> {
  const build = await db.projectBuild.findFirstOrThrow({ where: { id: buildId, userId }, include: { currentBlueprint: true, selectedProposal: true, job: { select: { title: true, company: true } } } });
  const exec = await latestSucceeded(db, buildId);
  const bp = build.currentBlueprint?.content as unknown as Blueprint | undefined;
  const proposal = build.selectedProposal?.content as unknown as Proposal | undefined;
  const review = exec?.reviews[0];
  const checks = (review?.checks ?? {}) as { finalTest?: { passed?: number | null }; verifiedMilestones?: string[] };
  const verified = new Set(checks.verifiedMilestones ?? []);
  const data = {
    kind: "project", title: (bp?.title ?? build.title).slice(0, 200), organization: null, role: "AI-assisted builder (contribution to confirm)",
    description: `${bp?.summary ?? ""}\n\nProvenance: built with ProRez Project Builder (AI-assisted, agent ${exec?.agentProvider ?? "unknown"}). Target job: ${build.job ? `${build.job.title} at ${build.job.company}` : "n/a"}. Quality gate: ${review?.outcome ?? "not run"}; final tests passed: ${checks.finalTest?.passed ?? 0}; commit ${exec?.verifiedCommit?.slice(0, 12) ?? "n/a"}. Personal contribution not yet confirmed.`.slice(0, 10_000),
    achievements: (bp?.milestones ?? []).filter((m) => verified.has(m.key)).map((m) => `Verified milestone: ${m.title}`).slice(0, 40),
    technologies: (bp?.stack ?? []).map((s) => s.technology).slice(0, 40),
    url: repoUrl ?? null, completion: "AI-assisted; tests passed in sandbox", source: "project_builder",
  };
  const row = await db.experience.upsert({
    where: { userId_sourceRef: { userId, sourceRef: `project-build:${buildId}` } },
    create: { userId, sourceRef: `project-build:${buildId}`, ...data }, update: { ...data, ...(repoUrl ? {} : { url: undefined }) }, select: { id: true },
  });
  // Unverified evidence for the targeted skills (creating unverified skill entries when missing).
  const names = new Set((proposal?.skillGapsAddressed ?? []).map((n) => n.toLowerCase()));
  const skillIds = skillCatalog.filter((s) => names.has(s.name.toLowerCase())).map((s) => s.id);
  for (const skillId of skillIds) {
    const existing = await db.userSkill.findUnique({ where: { userId_skillId: { userId, skillId } }, select: { id: true } });
    if (!existing) {
      await saveUserSkill(db, userId, { skillId, selfProficiency: "", evidenceProficiency: "", years: "", firstUsed: "", lastUsed: "", verification: "unverified", interest: 2, learningGoal: true, notes: "Added from an AI-assisted ProRez project. Confirm your personal contribution before relying on it.", version: 0 });
    }
    await db.skillEvidence.upsert({
      where: { userId_skillId_experienceId: { userId, skillId, experienceId: row.id } },
      create: { userId, skillId, experienceId: row.id, evidenceType: "project", verification: "unverified", source: "project_builder", supportingText: `AI-assisted project "${data.title}" with sandbox-verified tests. Personal contribution to confirm.` },
      update: {},
    });
  }
  await db.appUser.update({ where: { id: userId }, data: { skillsVersion: { increment: 1 } } });
  markEvidenceMutated(db, userId);
  return row.id;
}

export async function preparePublication(db: PrismaClient, userId: string, buildId: string, input: { owner: string; repoName: string; visibility: "private" | "public" }): Promise<MutationResult<{ id: string }>> {
  const build = await db.projectBuild.findFirst({ where: { id: buildId, userId } });
  if (!build || !["awaiting_review", "completed"].includes(build.status)) return fail("invalid_transition", "Publish after the build passes review.");
  const exec = await latestSucceeded(db, buildId);
  if (!exec?.verifiedCommit) return fail("validation", "There is no verified build to publish.");
  if (!NAME.test(input.owner) || !REPO.test(input.repoName)) return fail("validation", "Enter a valid GitHub owner and repository name.");
  const existing = await db.projectPublication.findUnique({ where: { buildId } });
  if (existing && ["publishing", "published"].includes(existing.status)) return fail("invalid_transition", "This project is already being published or was published.");
  const data = { executionId: exec.id, owner: input.owner, repoName: input.repoName, visibility: input.visibility === "public" ? "public" : "private", status: "awaiting_approval", approvedAt: null, approvedCommit: null, error: null };
  const row = existing
    ? await db.projectPublication.update({ where: { id: existing.id }, data, select: { id: true } })
    : await db.projectPublication.create({ data: { buildId, userId, ...data }, select: { id: true } });
  await notifyProject(db, { userId, buildId, title: build.title, event: "publication_awaiting_approval", discriminator: `${input.owner}/${input.repoName}@${exec.verifiedCommit}`, detail: `GitHub publication of commit ${exec.verifiedCommit.slice(0, 10)} to ${input.owner}/${input.repoName} (${data.visibility}) awaits your approval in ProRez.` });
  return ok({ id: row.id });
}

/** Explicit approval: typed repository name, the reviewed commit, and a separate confirmation for public visibility. */
export async function approvePublication(db: PrismaClient, userId: string, buildId: string, input: { typedName: string; confirmPublic: boolean }): Promise<MutationResult<{ taskId: string }>> {
  const pub = await db.projectPublication.findFirst({ where: { buildId, userId } });
  if (!pub || !["awaiting_approval", "failed"].includes(pub.status)) return fail("invalid_transition", "There is no publication awaiting approval.");
  if (input.typedName !== `${pub.owner}/${pub.repoName}`) return fail("validation", `Type ${pub.owner}/${pub.repoName} to confirm.`);
  if (pub.visibility === "public" && !input.confirmPublic) return fail("validation", "Confirm that the repository will be public.");
  const exec = await db.projectExecution.findUniqueOrThrow({ where: { id: pub.executionId }, include: { reviews: { orderBy: { createdAt: "desc" }, take: 1 } } });
  const outcome = exec.reviews[0]?.outcome;
  if (!exec.verifiedCommit || !outcome || outcome === "failed" || outcome === "needs_repair") return fail("invalid_transition", "Only builds that passed the quality gate can be published.");
  if (((exec.reviews[0].findings as { secrets?: { severity: string }[] }).secrets ?? []).some((s) => s.severity === "high")) return fail("invalid_transition", "The secret scan found credentials; publication is blocked.");
  return db.$transaction(async (tx) => {
    await tx.projectPublication.update({ where: { id: pub.id }, data: { status: "approved", approvedAt: new Date(), approvedCommit: exec.verifiedCommit, error: null } });
    const rows = await tx.$queryRaw<{ id: string }[]>`
      INSERT INTO project_tasks (id, build_id, user_id, kind, payload) VALUES (gen_random_uuid(), ${buildId}::uuid, ${userId}::uuid, 'publish', ${JSON.stringify({ publicationId: pub.id })}::jsonb)
      ON CONFLICT (build_id, kind) WHERE status IN ('queued', 'running') DO NOTHING RETURNING id`;
    if (!rows.length) return fail("duplicate", "Publication is already queued.");
    return ok({ taskId: rows[0].id });
  });
}

/** Worker: performs an approved publication. Idempotent and resumable after partial failure. */
export async function runPublication(db: PrismaClient, publicationId: string, github: GitHub, secrets = knownSecretValues()): Promise<MutationResult<{ url: string }>> {
  const pub = await db.projectPublication.findUnique({ where: { id: publicationId }, include: { build: true, execution: true } });
  if (!pub) return fail("not_found", "Publication not found.");
  if (pub.status === "published" && pub.repoUrl) return ok({ url: pub.repoUrl });
  if (!["approved", "publishing"].includes(pub.status) || !pub.approvedCommit || !pub.approvedAt) return fail("invalid_transition", "Publication is not approved.");
  const failWith = async (message: string) => {
    await db.projectPublication.update({ where: { id: pub.id }, data: { status: "failed", error: message.slice(0, 1000) } });
    return fail("unexpected", message);
  };
  await db.projectPublication.update({ where: { id: pub.id }, data: { status: "publishing", attempts: { increment: 1 } } });
  const dir = pub.execution.workspacePath;
  if (!dir) return failWith("The build workspace is missing.");
  try {
    const head = await git(dir, ["rev-parse", "HEAD"]);
    const dirty = await git(dir, ["status", "--porcelain"]);
    if (head !== pub.approvedCommit || dirty) return failWith("The workspace changed after approval; review and approve again.");
    const found = await scanSecrets(dir, secrets);
    if (found.some((f) => f.severity === "high")) return failWith(`Secret scan blocked publication (${found.length} finding(s)).`);
    const login = await github.whoami();
    if (!login) return failWith("GitHub is not authorised on this desktop (run `gh auth login`).");
    if (!(await github.canPublishTo(pub.owner, login))) return failWith(`${login} cannot publish to ${pub.owner}.`);
    let url = pub.repoUrl;
    const exists = await github.repoExists(pub.owner, pub.repoName);
    if (exists && !url) return failWith(`${pub.owner}/${pub.repoName} already exists and was not created by ProRez. Choose another name.`);
    if (!exists) {
      url = await github.createRepo(pub.owner, pub.repoName, pub.visibility as "private" | "public", pub.build.title);
      // Record immediately: a retry after a failed push resumes instead of refusing the now-existing repo.
      await db.projectPublication.update({ where: { id: pub.id }, data: { repoUrl: url } });
    }
    await github.push(dir, pub.owner, pub.repoName, pub.approvedCommit);
    await db.projectPublication.update({ where: { id: pub.id }, data: { status: "published", pushedCommit: pub.approvedCommit, error: null } });
    await recordPortfolio(db, pub.userId, pub.buildId, url);
    await notifyProject(db, { userId: pub.userId, buildId: pub.buildId, title: pub.build.title, event: "published", detail: `Published to GitHub (${pub.visibility}).`, url, discriminator: pub.approvedCommit });
    return ok({ url: url! });
  } catch (e) {
    return failWith(e instanceof Error ? e.message : String(e));
  }
}
