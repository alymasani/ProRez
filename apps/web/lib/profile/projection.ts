/**
 * M16 projection: turns approved structured rows into (a) per-accomplishment `structured` evidence and
 * synthetic accomplishments for `loadEvidence()`, and (b) a deterministic SEMANTIC hash.
 *
 * Pure (no database, no model). Cache semantics (owner requirement B):
 *  - the hash covers exactly what generation can see: canonical text, ownership, involvement, status,
 *    metrics (with qualifiers), technologies, competencies, detail fields, limitations, suppression;
 *  - it excludes sources (commit SHAs, paths), timestamps, extraction confidence, analysis keys, claim ids and
 *    anything unapproved, so a repository sync or an unapproved extraction never invalidates generation caches;
 *  - approval, rejection, revocation, confidentiality, ownership or metric corrections all change it;
 *  - with no projected items, the legacy hash is returned byte-identical.
 */
import { contentHash } from "../studio/content";
import type { Evidence, EvidenceAccomplishment } from "../studio/master";
import { documentEligibility } from "./attribution";
import type { Disclosure, ImplementationStatus, Involvement, Origin, Ownership, Qualifier, RepoDisclosure, ReviewState, SourceRef, StructuredEvidence, StructuredMetric } from "./types";

export interface ContributionRow {
  id: string; experienceId: string; legacyAccomplishmentId: string | null; title: string; canonicalText: string | null;
  origin: Origin; ownership: Ownership; ownershipBasis: string | null; involvement: Involvement; implementationStatus: ImplementationStatus;
  disclosure: Disclosure; state: ReviewState; enriched: boolean; detail: unknown; repositoryDisclosure: RepoDisclosure | null;
  sourceRemovedUnconfirmed?: boolean;
}
export interface ClaimRow { id: string; contributionId: string; claimType: string; statement: string; verification: ReviewState; verifiedBy: string | null; limitations: string[] }
export interface MetricRow {
  claimId: string; name: string; unit: string; baselineLow: number | null; baselineHigh: number | null; resultLow: number | null; resultHigh: number | null;
  qualifier: Qualifier; originalText: string; context: string | null; methodology: string | null; attribution: "personal" | "team" | "unknown";
}
export interface SkillRow { contributionId: string; skillId: string; name: string; role: string }
export interface CompetencyRow { contributionId: string; competencyId: string; level: string }
export interface SourceLink extends SourceRef { claimId: string }
export interface ProfileRows { contributions: ContributionRow[]; claims: ClaimRow[]; metrics: MetricRow[]; skills: SkillRow[]; competencies: CompetencyRow[]; sources: SourceLink[] }

export interface ProjectedItem {
  contributionId: string; experienceId: string; legacyAccomplishmentId: string | null;
  /** Text of a synthetic accomplishment (non-legacy only). */
  text: string | null;
  structured: StructuredEvidence | null;
  /** Legacy-linked contribution the owner rejected or marked confidential: remove the bullet from evidence. */
  suppress: boolean;
}
export interface Projection { items: ProjectedItem[]; semanticHash: string | null }

const str = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v.trim().slice(0, 1000) : null);
const strs = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string" && !!x.trim()).map((x) => x.trim().slice(0, 300)) : []);
const rec = (v: unknown): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {});

export function projectStructured(rows: ProfileRows): Projection {
  const claimsBy = group(rows.claims.filter((c) => c.verification === "approved"), (c) => c.contributionId);
  const metricsBy = group(rows.metrics, (m) => m.claimId);
  const skillsBy = group(rows.skills, (s) => s.contributionId);
  const compBy = group(rows.competencies, (s) => s.contributionId);
  const sourcesBy = group(rows.sources, (s) => s.claimId);
  const items: ProjectedItem[] = [];

  for (const c of [...rows.contributions].sort((a, b) => a.id.localeCompare(b.id))) {
    const legacy = c.legacyAccomplishmentId !== null;
    if (legacy && (c.state === "rejected" || c.disclosure !== "public")) {
      items.push({ contributionId: c.id, experienceId: c.experienceId, legacyAccomplishmentId: c.legacyAccomplishmentId, text: null, structured: null, suppress: true });
      continue;
    }
    if (legacy && !c.enriched) continue;
    const claims = claimsBy.get(c.id) ?? [];
    if (!legacy) {
      const elig = documentEligibility({ state: c.state, ownership: c.ownership, disclosure: c.disclosure, implementationStatus: c.implementationStatus, origin: c.origin, repositoryDisclosure: c.repositoryDisclosure, sourceRemovedUnconfirmed: c.sourceRemovedUnconfirmed });
      if (!elig.eligible) continue;
    }
    const detail = rec(c.detail);
    const text = legacy ? null : (str(c.canonicalText) ?? claims.find((x) => x.claimType === "action")?.statement.trim() ?? null);
    if (!legacy && !text) continue;
    const metrics: StructuredMetric[] = claims.flatMap((cl) => metricsBy.get(cl.id) ?? []).map((m) => ({
      name: m.name, unit: m.unit, baselineLow: m.baselineLow, baselineHigh: m.baselineHigh, resultLow: m.resultLow, resultHigh: m.resultHigh,
      qualifier: m.qualifier, originalText: m.originalText, context: m.context, methodology: m.methodology, attribution: m.attribution,
    })).sort((a, b) => a.originalText.localeCompare(b.originalText) || a.name.localeCompare(b.name));
    const sources: SourceRef[] = claims.flatMap((cl) => (sourcesBy.get(cl.id) ?? []).map((s) => ({ kind: s.kind, repositoryId: s.repositoryId, commitSha: s.commitSha, path: s.path, role: s.role })));
    const verifiedBy = claims.some((cl) => cl.verifiedBy === "owner") ? "owner" : claims.some((cl) => cl.verifiedBy === "deterministic") ? "deterministic" : claims.some((cl) => cl.verifiedBy === "owner_legacy") ? "owner_legacy" : null;
    const structured: StructuredEvidence = {
      contributionId: c.id, claimIds: claims.map((x) => x.id).sort(), origin: c.origin, ownership: c.ownership, ownershipBasis: c.ownershipBasis,
      involvement: c.involvement, implementationStatus: c.implementationStatus, verifiedBy,
      metrics,
      technologies: (skillsBy.get(c.id) ?? []).map((s) => ({ skillId: s.skillId, name: s.name, role: s.role })).sort((a, b) => a.skillId.localeCompare(b.skillId)),
      competencies: (compBy.get(c.id) ?? []).map((k) => ({ id: k.competencyId, level: k.level })).sort((a, b) => a.id.localeCompare(b.id)),
      problem: str(detail.problem), action: str(detail.action), mechanism: str(detail.mechanism), outcome: str(detail.outcome), validation: str(detail.validation),
      limitations: [...new Set([...claims.flatMap((x) => x.limitations), ...strs(detail.limitations)])].sort(),
      sources,
    };
    items.push({ contributionId: c.id, experienceId: c.experienceId, legacyAccomplishmentId: c.legacyAccomplishmentId, text, structured, suppress: false });
  }
  return { items, semanticHash: items.length ? semanticHash(items) : null };
}

/** Everything generation can see, nothing it cannot (sources, claim ids, timestamps and confidence are excluded). */
export function semanticHash(items: readonly ProjectedItem[]): string {
  return contentHash(items.map((i) => {
    const s = i.structured;
    return {
      id: i.contributionId, legacy: i.legacyAccomplishmentId, text: i.text, suppress: i.suppress,
      s: s && {
        ownership: s.ownership, involvement: s.involvement, status: s.implementationStatus, verifiedBy: s.verifiedBy,
        metrics: s.metrics, technologies: s.technologies, competencies: s.competencies,
        problem: s.problem, action: s.action, mechanism: s.mechanism, outcome: s.outcome, validation: s.validation, limitations: s.limitations,
      },
    };
  }));
}

/** Merges a projection into the legacy evidence. Legacy hash is returned unchanged when nothing is projected. */
export function applyProjection(evidence: Evidence, p: Projection): Evidence {
  if (!p.items.length) return evidence;
  const suppress = new Set(p.items.filter((i) => i.suppress && i.legacyAccomplishmentId).map((i) => i.legacyAccomplishmentId!));
  const decorate = new Map(p.items.filter((i) => !i.suppress && i.legacyAccomplishmentId && i.structured).map((i) => [i.legacyAccomplishmentId!, i.structured!]));
  const synthetic = new Map<string, ProjectedItem[]>();
  for (const i of p.items) if (!i.suppress && !i.legacyAccomplishmentId && i.text && i.structured) synthetic.set(i.experienceId, [...(synthetic.get(i.experienceId) ?? []), i]);
  const experiences = evidence.experiences.map((x) => {
    const kept: EvidenceAccomplishment[] = x.accomplishments.filter((a) => !suppress.has(a.id)).map((a) => (decorate.has(a.id) ? { ...a, structured: decorate.get(a.id)! } : a));
    let position = Math.max(-1, ...kept.map((a) => a.position)) + 1;
    for (const i of synthetic.get(x.id) ?? []) {
      kept.push({ id: i.contributionId, text: i.text!, verification: "verified", note: "", archived: false, position: position++, structured: i.structured! });
    }
    return kept.length === x.accomplishments.length && kept.every((a, n) => a === x.accomplishments[n]) ? x : { ...x, accomplishments: kept };
  });
  return { ...evidence, experiences, hash: contentHash({ legacy: evidence.hash, structured: p.semanticHash }) };
}

function group<T>(xs: readonly T[], key: (x: T) => string): Map<string, T[]> {
  const m = new Map<string, T[]>();
  for (const x of xs) { const k = key(x); const a = m.get(k); if (a) a.push(x); else m.set(k, [x]); }
  return m;
}
