/**
 * PostgreSQL adapter for the M16F/G evidence operations. NOT YET EXECUTED against a database (none available): type-checked only.
 * Behaviour is covered by the pure tests (lifecycle, ownership, questions, planMaterialization) and by
 * tests/db/m16-ai-evidence.db.test.ts, which is BLOCKED until an isolated PostgreSQL exists.
 *
 * Every query is scoped by user_id; composite foreign keys (id, user_id) in the schema stop cross-user links even on a bug here.
 */
import { createHash } from "node:crypto";
import { Prisma, type PrismaClient } from "../generated/prisma/client";
import { revokeAnalysis } from "../github/consent";
import { parseIdentities } from "../github/identity";
import { statementHash } from "../profile/backfill";
import type { Disclosure, ImplementationStatus, Involvement, Ownership, ReviewState } from "../profile/types";
import { collectAttributionEvidence, type AttributionReader } from "./collect";
import { applyAction, classifySources, planMaterialization, reconcileSourceStatus, type Action, type ContributionSnapshot, type EventDraft, type ExistingContribution } from "./lifecycle";
import { assessAttribution, type AttributionAssessment } from "./ownership";
import { answerToEffect, generateQuestions, type Answer, type Question, type QuestionInput } from "./questions";
import { PROMPT_VERSION, SCHEMA_VERSION, type ValidProposal, type ValidRef } from "./types";
import { invalidateLocalEvidenceCache, markEvidenceMutated } from "../cache/evidence-cache";

type Tx = Prisma.TransactionClient;
const sha = (s: string) => createHash("sha256").update(s).digest("hex");
const norm = (s: string) => s.replace(/\s+/g, " ").trim();
const STATUS: Record<ValidProposal["status"], ImplementationStatus> = { implemented: "implemented", experimental: "experimental", planned: "planned", documented_only: "unknown" };
const json = (v: unknown) => v as Prisma.InputJsonValue;

export function sourceKey(repositoryId: string, commit: string, r: Pick<ValidRef, "path" | "blobSha" | "lineStart" | "lineEnd">): string {
  return sha(`file\n${repositoryId}\n${commit}\n${r.path}\n${r.blobSha}\n${r.lineStart ?? ""}-${r.lineEnd ?? ""}`);
}

export interface MaterializeResult { created: number; refreshed: number; kept: number; duplicates: number; skippedRejected: number; conflicts: number; note: string | null }

/** Idempotent. Needs the repository linked to an experience (M16H); otherwise nothing is created and the reason is returned. */
export async function materializeProposals(tx: Tx, input: { userId: string; repo: { id: string; experienceId: string | null }; commit: string; proposals: readonly ValidProposal[]; provider: string; model: string; now: Date }): Promise<MaterializeResult> {
  const out: MaterializeResult = { created: 0, refreshed: 0, kept: 0, duplicates: 0, skippedRejected: 0, conflicts: 0, note: null };
  if (!input.proposals.length) return out;
  if (!input.repo.experienceId) { out.note = "Link this repository to an experience to review its proposed contributions."; return out; }
  const { userId, repo } = input; const experienceId: string = input.repo.experienceId;
  const rows = await tx.contribution.findMany({ where: { userId, repositoryId: repo.id, origin: "ai_extracted" }, select: { id: true, proposalKey: true, state: true, ownerEditedAt: true, title: true, detail: true, disclosure: true, subsystem: { select: { name: true } } } });
  const existing: ExistingContribution[] = rows.map((r) => ({ id: r.id, proposalKey: r.proposalKey, state: r.state as ReviewState, ownerEditedAt: r.ownerEditedAt?.toISOString() ?? null, subsystem: r.subsystem?.name ?? null, title: r.title, implementation: String((r.detail as Record<string, unknown>)?.action ?? ""), disclosure: r.disclosure as Disclosure }));
  const subs = new Map((await tx.repositorySubsystem.findMany({ where: { userId, repositoryId: repo.id }, select: { id: true, name: true } })).map((s) => [s.name, s.id]));
  const skills = await tx.skill.findMany({ select: { id: true, name: true, aliases: { select: { alias: true } } } }); const skillByName = new Map(skills.flatMap((s) => [[s.name.toLowerCase(), s.id] as const, ...s.aliases.map((a) => [a.alias.toLowerCase(), s.id] as const)]));
  const events: Prisma.EvidenceEventCreateManyInput[] = [];

  for (const step of planMaterialization(existing, input.proposals)) {
    const p = step.proposal;
    if (step.kind === "keep") { out.kept++; continue; }
    if (step.kind === "skip_duplicate") { out.duplicates++; continue; }
    if (step.kind === "skip_rejected") { out.skippedRejected++; continue; }
    const detail = {
      problem: p.problem, action: p.implementation, mechanism: p.decisions.join("; ") || null, decisions: p.decisions, outcome: p.outcome, validation: p.validation?.method ?? null,
      validationExecuted: p.validation?.executed ?? null, limitations: p.limitations, technologies: p.technologies.map((t) => ({ name: t.name, role: t.role, evidence: t.evidence })),
      inferences: p.inferences, extraction: { promptVersion: PROMPT_VERSION, schemaVersion: SCHEMA_VERSION, provider: input.provider, model: input.model, commit: input.commit, confidence: p.confidence },
      ...(step.kind === "create" && step.conflictsWith ? { conflictsWith: step.conflictsWith } : {}),
    };
    let contributionId: string;
    if (step.kind === "refresh") {
      contributionId = step.existingId;
      await tx.contribution.updateMany({ where: { id: contributionId, userId, ownerEditedAt: null, state: { in: ["extracted", "needs_review", "stale"] } }, data: { detail: json(detail), implementationStatus: STATUS[p.status], sourceStatus: "current", version: { increment: 1 } } });
      out.refreshed++;
    } else {
      const c = await tx.contribution.create({ data: {
        userId, experienceId, repositoryId: repo.id, subsystemId: subs.get(p.subsystem) ?? null, title: p.title.slice(0, 160), detail: json(detail),
        implementationStatus: STATUS[p.status], ownership: "unverified_inferred", involvement: "unknown", disclosure: "public", state: "needs_review", origin: "ai_extracted", proposalKey: step.key,
      } });
      contributionId = c.id; out.created++; if (step.conflictsWith) out.conflicts++;
      events.push({ userId, entityType: "contribution", entityId: c.id, action: step.conflictsWith ? "proposed_conflicting" : "proposed", toState: "needs_review", actor: "ai", diff: json({ proposalKey: step.key, commit: input.commit, ...(step.conflictsWith ? { conflictsWith: step.conflictsWith } : {}) }) });
      for (const t of p.technologies.filter((x) => x.evidence === "used_in_source")) { const id = skillByName.get(t.name.toLowerCase()); if (id) await tx.contributionSkill.createMany({ data: [{ userId, contributionId: c.id, skillId: id, role: t.role === "hardware" ? "hardware" : t.role, level: "exposure" }], skipDuplicates: true }); }
      for (const k of p.competencies) await tx.contributionCompetency.createMany({ data: [{ userId, contributionId: c.id, competencyId: k.id, level: "inferred" }], skipDuplicates: true });
    }
    // Claims: separate, individually reviewable statements. Extraction confidence is stored; it never decides eligibility.
    const claimTexts: { type: string; text: string }[] = [{ type: "action", text: p.implementation }];
    if (p.decisions.length) claimTexts.push({ type: "mechanism", text: p.decisions.join("; ") });
    const outcomeText = p.outcome ?? (p.metrics.length ? p.metrics.map((m) => `${m.name}: ${m.originalText}`).join("; ") : null);
    if (outcomeText) claimTexts.push({ type: "outcome", text: outcomeText });
    if (p.validation) claimTexts.push({ type: "validation", text: `${p.validation.method} (${p.validation.executed === "recorded" ? "result recorded" : p.validation.executed === "present" ? "tests/benchmarks exist; no recorded result" : "no validation found"})` });
    claimTexts.push({ type: "status", text: `Implementation status as evidenced by the repository: ${p.status.replace("_", " ")}.` });
    const claimIds = new Map<string, string>();
    for (const ct of claimTexts) {
      const h = statementHash(ct.text);
      const found = await tx.evidenceClaim.findFirst({ where: { userId, contributionId, statementHash: h }, select: { id: true } });
      const id = found?.id ?? (await tx.evidenceClaim.create({ data: { userId, contributionId, claimType: ct.type, statement: norm(ct.text).slice(0, 1000), statementHash: h, verification: "needs_review", extractionConfidence: p.confidence, limitations: p.limitations, structured: {} } })).id;
      claimIds.set(ct.type, id);
    }
    const metricClaim = claimIds.get("outcome");
    if (metricClaim && step.kind === "create") for (const m of p.metrics) await tx.evidenceMetric.create({ data: { userId, claimId: metricClaim, name: m.name, unit: m.unit, resultLow: m.low, resultHigh: m.high, qualifier: m.qualifier, originalText: m.originalText, context: m.context, methodology: m.provenance === "recorded" ? "recorded result artefact" : "stated in documentation; not independently verified", attribution: "unknown" } });
    // Provenance: one immutable source per cited range, linked to every claim of this contribution as supporting context.
    const refs = [...p.refs, ...p.facts.flatMap((f) => f.refs), ...p.metrics.map((m) => m.ref)];
    const seen = new Set<string>(); const sources: Prisma.EvidenceSourceCreateManyInput[] = [];
    for (const r of refs) { const k = sourceKey(repo.id, input.commit, r); if (seen.has(k)) continue; seen.add(k); sources.push({ userId, kind: "file", repositoryId: repo.id, commitSha: input.commit, path: r.path, lineStart: r.lineStart, lineEnd: r.lineEnd, contentHash: r.blobSha, locator: json({ blobSha: r.blobSha, evidence: r.evidence }), trust: "ai_extracted", sourceKey: k }); }
    if (sources.length) {
      await tx.evidenceSource.createMany({ data: sources, skipDuplicates: true });
      const stored = await tx.evidenceSource.findMany({ where: { userId, sourceKey: { in: [...seen] } }, select: { id: true } });
      await tx.claimSource.createMany({ data: [...claimIds.values()].flatMap((claimId) => stored.map((s) => ({ userId, claimId, sourceId: s.id, role: "supports" }))), skipDuplicates: true });
    }
  }
  if (events.length) await tx.evidenceEvent.createMany({ data: events });
  return out;
}

// ---- review operations -------------------------------------------------------------------------------------------------

async function loadSnapshot(tx: Tx | PrismaClient, userId: string, id: string): Promise<ContributionSnapshot | null> {
  const c = await tx.contribution.findFirst({ where: { id, userId }, include: { claims: { select: { id: true, claimType: true, verification: true, statement: true } }, repository: { select: { disclosure: true } } } });
  if (!c) return null;
  return {
    id: c.id, userId: c.userId, state: c.state as ReviewState, ownership: c.ownership as Ownership, involvement: c.involvement as Involvement, implementationStatus: c.implementationStatus as ImplementationStatus,
    disclosure: c.disclosure as Disclosure, origin: c.origin, version: c.version, ownerEditedAt: c.ownerEditedAt?.toISOString() ?? null, sourceStatus: c.sourceStatus as ContributionSnapshot["sourceStatus"],
    title: c.title, canonicalText: c.canonicalText, detail: (c.detail && typeof c.detail === "object" && !Array.isArray(c.detail) ? c.detail : {}) as Record<string, unknown>,
    claims: c.claims.map((x) => ({ id: x.id, claimType: x.claimType, verification: x.verification as ReviewState, statement: x.statement })), proposalKey: c.proposalKey,
    repositoryDisclosure: (c.repository?.disclosure ?? null) as ContributionSnapshot["repositoryDisclosure"],
  };
}

export type ReviewResult = { ok: true; contribution: ContributionSnapshot; invalidateCaches: boolean } | { ok: false; error: string; conflict?: boolean };

/** One owner action on one contribution, atomic, optimistic-concurrency checked, every change evented. */
export async function reviewContribution(db: PrismaClient, userId: string, contributionId: string, action: Action, now: Date = new Date()): Promise<ReviewResult> {
  const res = await db.$transaction(async (tx) => {
    const snap = await loadSnapshot(tx, userId, contributionId);
    if (!snap) return { ok: false as const, error: "Contribution not found." };
    const r = applyAction(snap, action, now);
    if (!r.ok) return { ok: false as const, error: r.error };
    const p = r.patch;
    const updated = await tx.contribution.updateMany({
      where: { id: contributionId, userId, version: snap.version },
      data: {
        ...(p.state ? { state: p.state } : {}), ...(p.ownership ? { ownership: p.ownership } : {}), ...(p.involvement ? { involvement: p.involvement } : {}), ...(p.ownershipBasis !== undefined ? { ownershipBasis: p.ownershipBasis } : {}),
        ...(p.implementationStatus ? { implementationStatus: p.implementationStatus } : {}), ...(p.disclosure ? { disclosure: p.disclosure } : {}), ...(p.title ? { title: p.title } : {}),
        ...(p.canonicalText !== undefined ? { canonicalText: p.canonicalText } : {}), ...(p.detail ? { detail: json(p.detail), enriched: true } : {}), ...(p.sourceStatus ? { sourceStatus: p.sourceStatus } : {}),
        ...(p.ownerEditedAt ? { ownerEditedAt: new Date(p.ownerEditedAt) } : {}), version: { increment: 1 },
      },
    });
    if (updated.count !== 1) return { ok: false as const, error: "This contribution changed while you were editing it. Reload and try again.", conflict: true };
    for (const cp of r.claimPatches) await tx.evidenceClaim.updateMany({ where: { id: cp.id, userId, contributionId }, data: { verification: cp.verification, verifiedBy: cp.verifiedBy, ...(cp.statement ? { statement: cp.statement, statementHash: statementHash(cp.statement) } : {}) } });
    if (r.context) {
      const text = r.context.text; const key = sha(`owner_statement\n${contributionId}\n${statementHash(text)}`);
      await tx.evidenceSource.createMany({ data: [{ userId, kind: "owner_statement", contentHash: statementHash(text), locator: json({ contributionId, text }), trust: "owner_entered", sourceKey: key }], skipDuplicates: true });
      const src = await tx.evidenceSource.findFirst({ where: { userId, sourceKey: key }, select: { id: true } });
      const action0 = snap.claims.find((x) => x.claimType === "action");
      if (src && action0) await tx.claimSource.createMany({ data: [{ userId, claimId: action0.id, sourceId: src.id, role: "context" }], skipDuplicates: true });
    }
    await writeEvents(tx, userId, r.events);
    const fresh = await loadSnapshot(tx, userId, contributionId);
    return { ok: true as const, contribution: fresh!, invalidateCaches: r.invalidateCaches };
  });
  if (res.ok) markEvidenceMutated(db, userId);
  return res;
}
const writeEvents = (tx: Tx, userId: string, events: readonly EventDraft[]) => events.length ? tx.evidenceEvent.createMany({ data: events.map((e) => ({ userId, entityType: e.entityType, entityId: e.entityId, action: e.action, fromState: e.fromState, toState: e.toState, actor: e.actor, ...(e.diff ? { diff: json(e.diff) } : {}) })) }) : Promise.resolve();

/** Reconciles every contribution of a repository against the files of a snapshot. Approved evidence is flagged, never demoted. */
export async function refreshSourceStatus(db: PrismaClient | Tx, userId: string, repositoryId: string, files: ReadonlyMap<string, string>): Promise<{ changed: number }> {
  const rows = await db.contribution.findMany({ where: { userId, repositoryId, origin: "ai_extracted", state: { notIn: ["rejected", "superseded"] } }, select: { id: true, state: true, sourceStatus: true, claims: { select: { sources: { select: { source: { select: { path: true, contentHash: true, kind: true } } } } } } } });
  let changed = 0; const events: EventDraft[] = [];
  for (const c of rows) {
    const refs = c.claims.flatMap((cl) => cl.sources.map((s) => s.source)).filter((s) => s.kind === "file" && s.path).map((s) => ({ path: s.path!, blobSha: s.contentHash }));
    const r = reconcileSourceStatus({ id: c.id, state: c.state as ReviewState, sourceStatus: c.sourceStatus as ContributionSnapshot["sourceStatus"] }, classifySources(refs, files));
    if (!r.event) continue;
    await db.contribution.updateMany({ where: { id: c.id, userId }, data: { ...(r.patch.sourceStatus ? { sourceStatus: r.patch.sourceStatus } : {}), ...(r.patch.state ? { state: r.patch.state } : {}) } });
    events.push(r.event); changed++;
  }
  if (events.length) await db.evidenceEvent.createMany({ data: events.map((e) => ({ userId, entityType: e.entityType, entityId: e.entityId, action: e.action, fromState: e.fromState, toState: e.toState, actor: e.actor, ...(e.diff ? { diff: json(e.diff) } : {}) })) });
  if (changed > 0) invalidateLocalEvidenceCache(userId);
  return { changed };
}

// ---- attribution -----------------------------------------------------------------------------------------------------

/** Collects bounded GitHub evidence and stores a SUGGESTION on the contribution. Ownership is untouched until the owner confirms. */
export async function assessContributionAttribution(db: PrismaClient, reader: AttributionReader, userId: string, contributionId: string, repo: { owner: string; name: string }, commit: string, now: Date = new Date()): Promise<AttributionAssessment | { error: string }> {
  const c = await db.contribution.findFirst({ where: { id: contributionId, userId }, select: { id: true, detail: true, claims: { select: { sources: { select: { source: { select: { path: true, kind: true } } } } } } } });
  if (!c) return { error: "Contribution not found." };
  const mr = await db.masterResume.findFirst({ where: { userId }, select: { identities: true } });
  const identities = parseIdentities(mr?.identities);
  const paths = [...new Set(c.claims.flatMap((cl) => cl.sources.map((s) => s.source)).filter((s) => s.kind === "file" && s.path).map((s) => s.path!))];
  const ev = await collectAttributionEvidence(reader, repo, commit, paths, identities);
  const a = assessAttribution(ev);
  if (ev.truncated) a.conflicts.push("Evidence collection was bounded; some files or pull requests were not examined.");
  const detail = { ...(c.detail as Record<string, unknown>), attributionSuggestion: { ...a, assessedAt: now.toISOString(), commit, requests: ev.requests } };
  await db.contribution.updateMany({ where: { id: c.id, userId }, data: { detail: json(detail) } });
  await db.evidenceEvent.create({ data: { userId, entityType: "contribution", entityId: c.id, action: "attribution_assessed", actor: "system", diff: json({ suggestedKind: a.suggestedKind, confidence: a.confidence }) } });
  markEvidenceMutated(db, userId);
  return a;
}

// ---- review queue and questions ----------------------------------------------------------------------------------------

export interface ReviewItem { id: string; title: string; subsystem: string | null; state: ReviewState; sourceStatus: string; ownership: Ownership; implementationStatus: ImplementationStatus; confidence: number | null; claims: number; openClaims: number; attribution: AttributionAssessment | null; needs: string[] }
export interface ReviewQueue { items: ReviewItem[]; questions: Question[]; staleHistorical: string[] }

/** Contract M16H renders: what needs the owner, in priority order, with the fewest questions that unblock it. */
export async function listReviewQueue(db: PrismaClient, userId: string, repositoryId?: string, maxQuestions = 8): Promise<ReviewQueue> {
  const rows = await db.contribution.findMany({
    where: { userId, origin: "ai_extracted", ...(repositoryId ? { repositoryId } : {}), state: { in: ["extracted", "needs_review", "stale", "approved"] } },
    include: { subsystem: { select: { name: true } }, claims: { select: { id: true, claimType: true, verification: true, extractionConfidence: true, metrics: { select: { name: true, originalText: true, methodology: true } } } } },
    orderBy: { createdAt: "desc" }, take: 300,
  });
  const items: ReviewItem[] = []; const qin: QuestionInput[] = []; const stale: string[] = [];
  for (const c of rows) {
    const d = (c.detail ?? {}) as Record<string, unknown>; const att = (d.attributionSuggestion ?? null) as AttributionAssessment | null;
    const open = c.claims.filter((x) => x.verification === "needs_review" || x.verification === "extracted").length;
    const needs: string[] = [];
    if (open) needs.push(`${open} claim(s) to approve or reject`);
    if (c.ownership === "unverified_inferred" || c.ownership === "repo_capability") needs.push("your role must be confirmed before this can appear in a résumé");
    if (c.state === "stale") needs.push("sources changed; decide whether this still describes your work");
    if (c.state === "approved" && c.sourceStatus !== "current") stale.push(c.id);
    const conf = c.claims.find((x) => x.claimType === "action")?.extractionConfidence ?? null;
    items.push({ id: c.id, title: c.title, subsystem: c.subsystem?.name ?? null, state: c.state as ReviewState, sourceStatus: c.sourceStatus, ownership: c.ownership as Ownership, implementationStatus: c.implementationStatus as ImplementationStatus, confidence: conf, claims: c.claims.length, openClaims: open, attribution: att, needs });
    const validation = (d.validationExecuted as "recorded" | "present" | "none" | null) ?? null;
    qin.push({ id: c.id, title: c.title, subsystem: c.subsystem?.name ?? "(repository)", status: c.implementationStatus as ImplementationStatus, ownership: c.ownership, state: c.state, attribution: att, validation, confidence: conf ?? 0.5, evidenceCount: c.claims.length,
      metrics: c.claims.flatMap((x) => x.metrics).map((m) => ({ name: m.name, originalText: m.originalText, provenance: (m.methodology ?? "").startsWith("recorded") ? "recorded" as const : "documented" as const })) });
  }
  items.sort((a, b) => b.needs.length - a.needs.length || a.title.localeCompare(b.title));
  return { items, questions: generateQuestions(qin, { max: maxQuestions }), staleHistorical: stale };
}

/** Turns an owner's answer into lifecycle actions plus a traceable owner_statement source. */
export async function answerQuestion(db: PrismaClient, userId: string, q: Question, answer: Answer, now: Date = new Date()): Promise<{ ok: true; applied: number } | { ok: false; error: string }> {
  const e = answerToEffect(q, answer);
  if (e.error) return { ok: false, error: e.error };
  let applied = 0;
  for (const a of e.actions) { const r = await reviewContribution(db, userId, a.contributionId, { type: "confirm_ownership", kind: a.kind, note: a.note, suggestion: undefined }, now); if (!r.ok) return { ok: false, error: r.error }; applied++; }
  for (const s of e.status) { const r = await reviewContribution(db, userId, s.contributionId, { type: "correct", fields: { implementationStatus: s.implementationStatus }, reason: `Owner answered: ${q.prompt}`.slice(0, 280) }, now); if (!r.ok) return { ok: false, error: r.error }; applied++; }
  for (const c of e.context) { const r = await reviewContribution(db, userId, c.contributionId, { type: "add_context", text: c.text }, now); if (!r.ok) return { ok: false, error: r.error }; applied++; }
  // The answer itself is evidence even when it changed nothing else (e.g. "not measured").
  const key = sha(`owner_answer\n${q.id}\n${statementHash(e.evidence.summary)}`);
  await db.evidenceSource.createMany({ data: [{ userId, kind: "owner_statement", contentHash: statementHash(e.evidence.summary), locator: json({ questionId: q.id, contributionIds: e.evidence.contributionIds, summary: e.evidence.summary }), trust: "owner_confirmed", sourceKey: key }], skipDuplicates: true });
  await db.evidenceEvent.createMany({ data: e.evidence.contributionIds.map((id) => ({ userId, entityType: "contribution", entityId: id, action: "question_answered", actor: "owner", diff: json({ questionId: q.id, kind: q.kind }) })) });
  markEvidenceMutated(db, userId);
  return { ok: true, applied };
}

// ---- consent changes and cache semantics ------------------------------------------------------------------------------------

/** Marks cached semantic results unusable. Called on revocation, exclusion, disconnection or an owner request. */
export async function invalidateAnalysisCache(db: PrismaClient, userId: string, repositoryId: string, reason: string, provider?: string, now: Date = new Date()): Promise<number> {
  const r = await db.repositoryAnalysis.updateMany({ where: { userId, repositoryId, status: "valid", ...(provider ? { provider } : {}) }, data: { status: "invalidated", invalidatedReason: reason.slice(0, 200), invalidatedAt: now } });
  return r.count;
}

/** Revokes one provider's authorisation: takes effect for the next request of any running job, invalidates what that provider produced, and cancels queued/running analysis. */
export async function revokeProviderConsent(db: PrismaClient, userId: string, repositoryId: string, provider: string, now: Date = new Date()): Promise<{ ok: boolean; invalidated: number; cancelled: number }> {
  const repo = await db.repository.findFirst({ where: { id: repositoryId, userId }, select: { aiAuthorization: true } });
  if (!repo) return { ok: false, invalidated: 0, cancelled: 0 };
  await db.repository.updateMany({ where: { id: repositoryId, userId }, data: { aiAuthorization: json(revokeAnalysis(repo.aiAuthorization, provider)) } });
  const invalidated = await invalidateAnalysisCache(db, userId, repositoryId, `consent for "${provider}" revoked`, provider, now);
  const cancelled = (await db.repositorySyncJob.updateMany({ where: { userId, repositoryId, kind: "analyze", status: { in: ["queued", "running"] } }, data: { cancelRequested: true } })).count;
  await db.evidenceEvent.create({ data: { userId, entityType: "repository", entityId: repositoryId, action: "ai_consent_revoked", actor: "owner", diff: json({ provider }) } });
  return { ok: true, invalidated, cancelled };
}
