/**
 * M16 Master Profile: shared vocabularies and the structured-evidence shape that travels from the database
 * through `loadEvidence()` into the fact guard and the M14B/M15 generators (docs/m16/02-evidence-architecture.md).
 * Everything here is data-only and has no database or model dependency.
 */

/** Authority of the personal attribution (strongest first). */
export const OWNERSHIP = ["owner_confirmed", "authored", "reviewed_maintained", "team", "repo_capability", "unverified_inferred"] as const;
export type Ownership = (typeof OWNERSHIP)[number];

/** What the owner actually did. Decides which verbs a bullet may use (see attribution.ts). */
export const INVOLVEMENT = ["led", "implemented", "designed", "integrated", "tested", "audited", "reviewed", "maintained", "collaborated", "unknown"] as const;
export type Involvement = (typeof INVOLVEMENT)[number];

export const IMPLEMENTATION_STATUS = ["implemented", "tested", "experimental", "planned", "abandoned", "unknown"] as const;
export type ImplementationStatus = (typeof IMPLEMENTATION_STATUS)[number];

export const DISCLOSURE = ["public", "confidential", "redacted"] as const;
export type Disclosure = (typeof DISCLOSURE)[number];

/** Used for both contributions (state) and claims (verification). */
export const REVIEW_STATE = ["extracted", "needs_review", "approved", "rejected", "superseded", "stale"] as const;
export type ReviewState = (typeof REVIEW_STATE)[number];

export const ORIGIN = ["owner_entered", "owner_imported", "github_deterministic", "ai_extracted"] as const;
export type Origin = (typeof ORIGIN)[number];

export const QUALIFIER = ["exact", "approx", "at_least", "at_most", "range"] as const;
export type Qualifier = (typeof QUALIFIER)[number];

export const REPO_DISCLOSURE = ["undecided", "allowed", "denied"] as const;
export type RepoDisclosure = (typeof REPO_DISCLOSURE)[number];

/** A measured result exactly as recorded: ranges and approximations are never collapsed into a precise number. */
export interface StructuredMetric {
  name: string;
  unit: string;
  baselineLow: number | null;
  baselineHigh: number | null;
  resultLow: number | null;
  resultHigh: number | null;
  qualifier: Qualifier;
  /** Verbatim, e.g. "~2-3 GB to 600 MB". This is what the fact guard and the writers see. */
  originalText: string;
  context: string | null;
  methodology: string | null;
  attribution: "personal" | "team" | "unknown";
}

export interface SourceRef { kind: string; repositoryId: string | null; commitSha: string | null; path: string | null; role: "supports" | "contradicts" | "context" }

/**
 * The approved, structured facts about one contribution. Carried on `EvidenceAccomplishment.structured`
 * and `EvidenceUnit.structured`. Only approved, disclosable, attribution-eligible content is ever placed here.
 */
export interface StructuredEvidence {
  contributionId: string;
  claimIds: string[];
  origin: Origin;
  ownership: Ownership;
  ownershipBasis: string | null;
  involvement: Involvement;
  implementationStatus: ImplementationStatus;
  verifiedBy: "owner" | "owner_legacy" | "deterministic" | null;
  metrics: StructuredMetric[];
  /** Technologies this specific contribution used (experience-specific attribution, not repository presence). */
  technologies: { skillId: string; name: string; role: string }[];
  competencies: { id: string; level: string }[];
  problem: string | null;
  action: string | null;
  mechanism: string | null;
  outcome: string | null;
  validation: string | null;
  limitations: string[];
  sources: SourceRef[];
}

/** Reads `structured` back from an opaque carrier (e.g. `EvidenceUnit.structured`). */
export function asStructured(x: unknown): StructuredEvidence | null {
  return x && typeof x === "object" && "contributionId" in x && "involvement" in x ? (x as StructuredEvidence) : null;
}

/** Plain text of the structured facts, for corpora that must contain every number and technology a claim may use. */
export function structuredText(s: StructuredEvidence | null | undefined): string {
  if (!s) return "";
  return [
    ...s.metrics.flatMap((m) => [m.originalText, m.context ?? "", m.name]),
    s.problem, s.action, s.mechanism, s.outcome, s.validation,
    s.technologies.map((t) => t.name).join(", "),
  ].filter(Boolean).join("\n");
}
