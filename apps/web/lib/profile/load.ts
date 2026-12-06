/**
 * Database access for the Master Profile projection. Only called when `PROREZ_INTEL_EVIDENCE=structured`,
 * so a database that has not applied the M16 migration is never queried (default behaviour is unchanged).
 */
import type { PrismaClient } from "../generated/prisma/client";
import type { ClaimRow, CompetencyRow, ContributionRow, MetricRow, ProfileRows, SkillRow, SourceLink } from "./projection";
import type { Disclosure, ImplementationStatus, Involvement, Origin, Ownership, Qualifier, RepoDisclosure, ReviewState } from "./types";

export type EvidenceMode = "legacy" | "structured";
/** `legacy` (default) never touches the new tables. */
export function evidenceModeFromEnv(env: Readonly<Record<string, string | undefined>> = process.env): EvidenceMode {
  return (env.PROREZ_INTEL_EVIDENCE ?? "").trim().toLowerCase() === "structured" ? "structured" : "legacy";
}

/** Contribution cap per user for one projection (bounded so a large profile cannot produce unbounded prompts). */
export const PROFILE_ROW_LIMIT = 1500;

export async function loadProfileRows(db: PrismaClient, userId: string): Promise<ProfileRows> {
  const found = await db.contribution.findMany({
    where: {
      userId,
      OR: [
        { legacyAccomplishmentId: { not: null }, OR: [{ enriched: true }, { disclosure: { not: "public" } }, { state: "rejected" }] },
        { legacyAccomplishmentId: null, state: "approved" },
      ],
    },
    orderBy: { id: "asc" },
    take: PROFILE_ROW_LIMIT,
    include: {
      repository: { select: { disclosure: true } },
      skills: { include: { skill: { select: { name: true } } } },
      competencies: true,
      claims: {
        where: { verification: "approved" },
        include: { metrics: true, sources: { include: { source: true } } },
      },
    },
  });

  const rows: ProfileRows = { contributions: [], claims: [], metrics: [], skills: [], competencies: [], sources: [] };
  for (const c of found) {
    rows.contributions.push({
      id: c.id, experienceId: c.experienceId, legacyAccomplishmentId: c.legacyAccomplishmentId, title: c.title, canonicalText: c.canonicalText,
      origin: c.origin as Origin, ownership: c.ownership as Ownership, ownershipBasis: c.ownershipBasis, involvement: c.involvement as Involvement,
      implementationStatus: c.implementationStatus as ImplementationStatus, disclosure: c.disclosure as Disclosure, state: c.state as ReviewState,
      enriched: c.enriched, detail: c.detail, repositoryDisclosure: (c.repository?.disclosure ?? null) as RepoDisclosure | null,
      sourceRemovedUnconfirmed: c.sourceStatus === "removed" && !(c.detail && typeof c.detail === "object" && "historicalConfirmedAt" in c.detail),
    } satisfies ContributionRow);
    for (const s of c.skills) rows.skills.push({ contributionId: c.id, skillId: s.skillId, name: s.skill.name, role: s.role } satisfies SkillRow);
    for (const k of c.competencies) rows.competencies.push({ contributionId: c.id, competencyId: k.competencyId, level: k.level } satisfies CompetencyRow);
    for (const cl of c.claims) {
      rows.claims.push({ id: cl.id, contributionId: c.id, claimType: cl.claimType, statement: cl.statement, verification: cl.verification as ReviewState, verifiedBy: cl.verifiedBy, limitations: cl.limitations } satisfies ClaimRow);
      for (const m of cl.metrics) {
        rows.metrics.push({
          claimId: cl.id, name: m.name, unit: m.unit, baselineLow: m.baselineLow, baselineHigh: m.baselineHigh, resultLow: m.resultLow, resultHigh: m.resultHigh,
          qualifier: m.qualifier as Qualifier, originalText: m.originalText, context: m.context, methodology: m.methodology, attribution: m.attribution as MetricRow["attribution"],
        });
      }
      for (const s of cl.sources) {
        rows.sources.push({ claimId: cl.id, kind: s.source.kind, repositoryId: s.source.repositoryId, commitSha: s.source.commitSha, path: s.source.path, role: s.role as SourceLink["role"] });
      }
    }
  }
  return rows;
}
