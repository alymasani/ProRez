/**
 * Owner-review evidence proposals (2026-12-21 ATS scoring audit, docs/m22/ATS_SCORING_AUDIT.md §6).
 *
 * Deterministic evidence found on GitHub (commit authorship, pull-request reviews, file history) that the master record
 * lacks, prepared for the owner to confirm. A proposal becomes a `needs_review` contribution: it is never approved here,
 * never `owner_confirmed`, and an unapproved contribution never reaches résumé generation (projection.ts), so applying
 * proposals cannot change any score or document until the owner approves them in Master Profile → Evidence.
 *
 * Attribution is explicit on every proposal and decides ownership and the verbs a bullet may later use:
 *   owner_authored      the owner's own commits implement it (git authorship)            → ownership "authored"
 *   ai_assisted         owner-directed, AI-assisted implementation in the owner's repo   → ownership "authored" (basis says so)
 *   owner_decision      a design or product decision the owner made and documented       → ownership "authored", involvement "designed"
 *   teammate_authored   git credits a teammate; the owner's part is unconfirmed          → ownership "team", never a personal verb
 */
import { createHash } from "node:crypto";
import { z } from "zod";
import type { Prisma, PrismaClient } from "../generated/prisma/client";
import { INVOLVEMENT, type Involvement, type Ownership } from "./types";

export const ATTRIBUTION = ["owner_authored", "ai_assisted", "owner_decision", "teammate_authored"] as const;
export type Attribution = (typeof ATTRIBUTION)[number];

/** Verbs that claim personal authorship or leadership: never allowed on teammate-authored work. */
const PERSONAL_INVOLVEMENT: readonly Involvement[] = ["led", "implemented", "designed", "integrated"];
const SOLE = /\b(?:solely|single-handedly|sole (?:developer|author|engineer)|by myself|alone)\b/i;

export const proposalSchema = z.object({
  key: z.string().regex(/^[a-z0-9][a-z0-9-]{2,80}$/),
  /** Target entry; null when the owner must create it first (the proposal is then skipped, never auto-created). */
  experienceId: z.string().uuid().nullable(),
  experienceHint: z.string().min(2).max(160),
  repository: z.string().regex(/^[\w.-]+\/[\w.-]+$/).nullable(),
  /** The proposed sentence, factual, in the owner's record voice. */
  title: z.string().min(10).max(240),
  attribution: z.enum(ATTRIBUTION),
  involvement: z.enum(INVOLVEMENT),
  implementationStatus: z.enum(["implemented", "tested", "experimental", "planned", "unknown"]),
  /** The deterministic evidence: commit counts, paths, PR numbers (never secrets or private content). */
  basis: z.string().min(10).max(600),
  technologies: z.array(z.string().min(1).max(60)).max(12).default([]),
  limitations: z.array(z.string().min(3).max(240)).max(6).default([]),
  /** What the owner must confirm before approving. */
  questions: z.array(z.string().min(5).max(300)).max(6).default([]),
});
export type EvidenceProposal = z.infer<typeof proposalSchema>;
export const manifestSchema = z.object({ version: z.literal(1), generatedAt: z.string(), source: z.string().max(200), proposals: z.array(proposalSchema).max(80) });
export type ProposalManifest = z.infer<typeof manifestSchema>;

export interface ProposalIssue { key: string; problem: string }
/** Attribution rules a manifest must satisfy before anything is written. */
export function proposalIssues(m: ProposalManifest): ProposalIssue[] {
  const out: ProposalIssue[] = [];
  const keys = new Set<string>();
  for (const p of m.proposals) {
    if (keys.has(p.key)) out.push({ key: p.key, problem: "duplicate key" });
    keys.add(p.key);
    if (SOLE.test(p.title)) out.push({ key: p.key, problem: "sole-authorship wording is never proposed" });
    if (p.attribution === "teammate_authored") {
      if (PERSONAL_INVOLVEMENT.includes(p.involvement)) out.push({ key: p.key, problem: `teammate-authored work cannot carry the personal involvement "${p.involvement}"` });
      if (!p.questions.length) out.push({ key: p.key, problem: "teammate-authored work needs a question for the owner" });
    }
    if (p.attribution === "owner_decision" && p.involvement !== "designed") out.push({ key: p.key, problem: "an owner decision is proposed as \"designed\"" });
    if (p.attribution === "ai_assisted" && !/ai-assisted/i.test(p.basis)) out.push({ key: p.key, problem: "AI-assisted work must say so in its basis" });
  }
  return out;
}

/** Ownership the proposal is stored with. Never "owner_confirmed": only the owner's own action sets that. */
export function ownershipOf(a: Attribution): Ownership {
  return a === "teammate_authored" ? "team" : "authored";
}

export const proposalKey = (key: string) => `owner-proposal:${key}`;
const statementHash = (t: string) => createHash("sha256").update(t.normalize("NFKC").trim().toLowerCase().replace(/\s+/g, " ")).digest("hex");

export type PlanStep =
  | { key: string; action: "create"; experienceId: string; repositoryId: string | null }
  | { key: string; action: "exists"; contributionId: string; state: string }
  | { key: string; action: "skip"; reason: string };

type Db = PrismaClient | Prisma.TransactionClient;

/** Dry run: what applying would do (no write). */
export async function planProposals(db: Db, userId: string, m: ProposalManifest): Promise<PlanStep[]> {
  const exps = new Set((await db.experience.findMany({ where: { userId, id: { in: m.proposals.flatMap((p) => (p.experienceId ? [p.experienceId] : [])) } }, select: { id: true } })).map((x) => x.id));
  const existing = new Map((await db.contribution.findMany({ where: { userId, proposalKey: { in: m.proposals.map((p) => proposalKey(p.key)) } }, select: { id: true, proposalKey: true, state: true } })).map((c) => [c.proposalKey!, c]));
  const repos = await db.repository.findMany({ where: { userId }, select: { id: true, owner: true, name: true } });
  const repoId = (full: string | null) => (full ? repos.find((r) => `${r.owner}/${r.name}`.toLowerCase() === full.toLowerCase())?.id ?? null : null);
  return m.proposals.map((p): PlanStep => {
    const found = existing.get(proposalKey(p.key));
    if (found) return { key: p.key, action: "exists", contributionId: found.id, state: found.state };
    if (!p.experienceId) return { key: p.key, action: "skip", reason: `create the entry "${p.experienceHint}" in Master Profile first, then add its id` };
    if (!exps.has(p.experienceId)) return { key: p.key, action: "skip", reason: `entry ${p.experienceId} not found for this user` };
    return { key: p.key, action: "create", experienceId: p.experienceId, repositoryId: repoId(p.repository) };
  });
}

export interface ApplyResult { created: number; existing: number; skipped: number; steps: PlanStep[] }

/**
 * Creates the proposals as `needs_review` contributions with reviewable claims (idempotent by proposal key; a proposal
 * the owner already approved, rejected or edited is never touched). Writes nothing when the manifest breaks a rule.
 */
export async function applyProposals(db: PrismaClient, userId: string, m: ProposalManifest): Promise<ApplyResult> {
  const issues = proposalIssues(m);
  if (issues.length) throw new Error(`Proposal manifest rejected: ${issues.map((i) => `${i.key}: ${i.problem}`).join("; ")}`);
  return db.$transaction(async (tx) => {
    const steps = await planProposals(tx, userId, m);
    const byKey = new Map(m.proposals.map((p) => [p.key, p]));
    const skills = await tx.skill.findMany({ select: { id: true, name: true, aliases: { select: { alias: true } } } });
    const skillByName = new Map(skills.flatMap((s) => [[s.name.toLowerCase(), s.id] as const, ...s.aliases.map((a) => [a.alias.toLowerCase(), s.id] as const)]));
    let created = 0;
    for (const s of steps) {
      if (s.action !== "create") continue;
      const p = byKey.get(s.key)!;
      const basis = `${p.attribution.replace("_", " ")}: ${p.basis}`;
      const c = await tx.contribution.create({ data: {
        userId, experienceId: s.experienceId, repositoryId: s.repositoryId, title: p.title,
        detail: { action: p.title, limitations: p.limitations, technologies: p.technologies.map((name) => ({ name, role: "tool", evidence: "used_in_source" })), proposal: { attribution: p.attribution, questions: p.questions, source: m.source, generatedAt: m.generatedAt } } as Prisma.InputJsonValue,
        implementationStatus: p.implementationStatus, ownership: ownershipOf(p.attribution), ownershipBasis: basis.slice(0, 600),
        involvement: p.attribution === "teammate_authored" ? (PERSONAL_INVOLVEMENT.includes(p.involvement) ? "unknown" : p.involvement) : p.involvement,
        disclosure: "public", state: "needs_review", origin: "github_deterministic", proposalKey: proposalKey(p.key),
      } });
      created++;
      const claims = [{ type: "action", text: p.title }, { type: "ownership", text: basis }, { type: "status", text: `Implementation status as evidenced: ${p.implementationStatus}.` }];
      for (const cl of claims) await tx.evidenceClaim.create({ data: { userId, contributionId: c.id, claimType: cl.type, statement: cl.text.slice(0, 1000), statementHash: statementHash(cl.text), verification: "needs_review", limitations: p.limitations, structured: {} } });
      const skillIds = [...new Set(p.technologies.map((t) => skillByName.get(t.toLowerCase())).filter((x): x is string => !!x))];
      if (skillIds.length) await tx.contributionSkill.createMany({ data: skillIds.map((skillId) => ({ userId, contributionId: c.id, skillId, role: "tool", level: "exposure" })), skipDuplicates: true });
      await tx.evidenceEvent.create({ data: { userId, entityType: "contribution", entityId: c.id, action: "proposed", toState: "needs_review", actor: "system", diff: { proposalKey: proposalKey(p.key), attribution: p.attribution } } });
    }
    return { created, existing: steps.filter((s) => s.action === "exists").length, skipped: steps.filter((s) => s.action === "skip").length, steps };
  });
}
