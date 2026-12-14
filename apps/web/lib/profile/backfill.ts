/**
 * Legacy reconcile and backfill. Every existing résumé bullet gets exactly one contribution (and one `action`
 * claim) linked by `legacy_accomplishment_id`. Idempotent: repeated runs create nothing and change only what
 * drifted. The legacy bullet stays authoritative for its wording and its trust status; the owner is never asked
 * to re-approve anything. Imported bullets are labelled `owner_legacy`, never "independently verified".
 */
import { createHash, randomUUID } from "node:crypto";
import type { PrismaClient } from "../generated/prisma/client";
import { markEvidenceMutated } from "../cache/evidence-cache";
import type { ReviewState } from "./types";

export interface LegacyAccomplishment { id: string; userId: string; experienceId: string; text: string; verification: string; archived: boolean; source: string; experienceSource: string }
export interface ExistingLegacyLink { id: string; legacyAccomplishmentId: string; state: string; claimId: string | null; statementHash: string | null }

const normalise = (s: string) => s.replace(/\s+/g, " ").trim();
export const statementHash = (text: string) => createHash("sha256").update(normalise(text).toLowerCase()).digest("hex");

export function legacyState(a: Pick<LegacyAccomplishment, "verification" | "archived" | "experienceSource">): ReviewState {
  if (a.archived) return "superseded";
  if (a.experienceSource === "project_builder") return "needs_review";
  return a.verification === "verified" ? "approved" : "needs_review";
}
const legacyOrigin = (a: LegacyAccomplishment) => (a.experienceSource === "project_builder" ? "ai_extracted" : a.source === "manual" ? "owner_entered" : "owner_imported");

export interface BackfillPlan {
  insert: { contributionId: string; claimId: string; a: LegacyAccomplishment }[];
  stateUpdates: { contributionId: string; state: ReviewState }[];
  claimUpdates: { claimId: string; statement: string; statementHash: string }[];
}

/** Pure planner (ids are supplied so tests are deterministic). */
export function planLegacyBackfill(accs: readonly LegacyAccomplishment[], existing: readonly ExistingLegacyLink[], newId: () => string = randomUUID): BackfillPlan {
  const byLegacy = new Map(existing.map((e) => [e.legacyAccomplishmentId, e]));
  const plan: BackfillPlan = { insert: [], stateUpdates: [], claimUpdates: [] };
  for (const a of accs) {
    const link = byLegacy.get(a.id);
    if (!link) { plan.insert.push({ contributionId: newId(), claimId: newId(), a }); continue; }
    const state = legacyState(a);
    if (link.state !== state) plan.stateUpdates.push({ contributionId: link.id, state });
    const h = statementHash(a.text);
    if (link.claimId && link.statementHash !== h) plan.claimUpdates.push({ claimId: link.claimId, statement: normalise(a.text).slice(0, 1000), statementHash: h });
  }
  return plan;
}

export interface BackfillResult { created: number; stateUpdated: number; claimsUpdated: number }

/** Reconciles one owner's legacy bullets with their contributions. Safe to run repeatedly and concurrently (unique link; a lost race retries as a no-op). */
export async function reconcileLegacyContributions(db: PrismaClient, userId: string): Promise<BackfillResult> {
  const [accs, links] = await Promise.all([
    db.resumeAccomplishment.findMany({ where: { userId }, select: { id: true, userId: true, experienceId: true, text: true, verification: true, archived: true, source: true, experience: { select: { source: true } } } }),
    db.contribution.findMany({ where: { userId, legacyAccomplishmentId: { not: null } }, select: { id: true, legacyAccomplishmentId: true, state: true, claims: { where: { claimType: "action" }, select: { id: true, statementHash: true }, take: 1 } } }),
  ]);
  const plan = planLegacyBackfill(
    accs.map((a) => ({ id: a.id, userId: a.userId, experienceId: a.experienceId, text: a.text, verification: a.verification, archived: a.archived, source: a.source, experienceSource: a.experience.source })),
    links.map((l) => ({ id: l.id, legacyAccomplishmentId: l.legacyAccomplishmentId!, state: l.state, claimId: l.claims[0]?.id ?? null, statementHash: l.claims[0]?.statementHash ?? null })),
  );
  if (!plan.insert.length && !plan.stateUpdates.length && !plan.claimUpdates.length) return { created: 0, stateUpdated: 0, claimsUpdated: 0 };
  await db.$transaction(async (tx) => {
    if (plan.insert.length) {
      await tx.contribution.createMany({
        skipDuplicates: true,
        data: plan.insert.map(({ contributionId, a }) => ({
          id: contributionId, userId, experienceId: a.experienceId, legacyAccomplishmentId: a.id, title: normalise(a.text).slice(0, 160),
          origin: legacyOrigin(a), state: legacyState(a), ownership: "unverified_inferred", involvement: "unknown", implementationStatus: "unknown", disclosure: "public", enriched: false,
        })),
      });
      // Only claim rows for contributions that were actually inserted (a concurrent run may have won).
      const inserted = new Set((await tx.contribution.findMany({ where: { userId, id: { in: plan.insert.map((p) => p.contributionId) } }, select: { id: true } })).map((r) => r.id));
      const fresh = plan.insert.filter((p) => inserted.has(p.contributionId));
      await tx.evidenceClaim.createMany({
        skipDuplicates: true,
        data: fresh.map(({ contributionId, claimId, a }) => ({
          id: claimId, userId, contributionId, claimType: "action", statement: normalise(a.text).slice(0, 1000), statementHash: statementHash(a.text),
          verification: legacyState(a), verifiedBy: a.verification === "verified" && a.experienceSource !== "project_builder" ? "owner_legacy" : null, limitations: [],
        })),
      });
      await tx.evidenceEvent.createMany({ data: fresh.map(({ contributionId }) => ({ userId, entityType: "contribution", entityId: contributionId, action: "backfilled", toState: "legacy", actor: "system" })) });
    }
    for (const u of plan.stateUpdates) {
      await tx.contribution.updateMany({ where: { id: u.contributionId, userId }, data: { state: u.state } });
      // The DB requires a verifier on approved claims; a legacy bullet the owner marked verified is `owner_legacy`.
      await tx.evidenceClaim.updateMany({ where: { contributionId: u.contributionId, userId, claimType: "action" }, data: { verification: u.state, ...(u.state === "approved" ? { verifiedBy: "owner_legacy" } : {}) } });
    }
    for (const u of plan.claimUpdates) await tx.evidenceClaim.updateMany({ where: { id: u.claimId, userId }, data: { statement: u.statement, statementHash: u.statementHash } });
  }, { timeout: 60_000 });
  markEvidenceMutated(db, userId);
  return { created: plan.insert.length, stateUpdated: plan.stateUpdates.length, claimsUpdated: plan.claimUpdates.length };
}
