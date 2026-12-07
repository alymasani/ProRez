/**
 * M15 Resume Composition Intelligence: shared, versioned data contracts.
 *
 *   master evidence + job → requirement matrix (requirements.ts)
 *   → evidence units + retrieval (evidence.ts, retrieval.ts)
 *   → candidate bank (bank.ts, writer.ts) → deterministic scores (scoring.ts)
 *   → packages + search (packages.ts, search.ts) → measured layout search (measure.ts, layout.ts)
 *   → final validation (pipeline.ts)
 *
 * The LLM writes candidate accomplishments; code selects and fits them. Every number
 * computed here is code-derived and reproducible from the inputs and the policy version.
 */

export const COMPOSITION_VERSION = "m15-compose-v1";
export const MATRIX_VERSION = "req-matrix-v2"; // v2: term roles (lib/intelligence/requirement-terms.ts)
export const BANK_SCHEMA_VERSION = "bank-v1";

// ---------------------------------------------------------------------------
// Requirement matrix (M15B §4.1)
// ---------------------------------------------------------------------------

export type RequirementCategory = "essential" | "core_responsibility" | "preferred" | "supporting" | "general" | "eligibility";
export const PROFICIENCY_LEVELS = ["exposure", "familiarity", "practical", "substantial", "advanced"] as const;
export type ProficiencyLevel = typeof PROFICIENCY_LEVELS[number];
export const proficiencyRank = (p: ProficiencyLevel) => PROFICIENCY_LEVELS.indexOf(p);

export interface JobRequirement {
  id: string;
  description: string;
  sourceText: string[];
  category: RequirementCategory;
  importance: 1 | 2 | 3 | 4 | 5;
  expectedProficiency: ProficiencyLevel;
  /** Literal posting terms a reader or keyword search would use. */
  terms: string[];
  /** Explicitly accepted equivalents (OR): any one earns full credit when proficiency suffices. */
  acceptedAlternatives: string[];
  /** AND-groups: requirements sharing a group id are all necessary; weights are split, never duplicated. */
  logicalGroupId?: string;
  logicalOperator?: "AND" | "OR";
  /** Share of the importance weight this requirement carries (1 unless it is one component of an AND group). */
  weightShare: number;
  years: number | null;
  interpretationConfidence: "low" | "medium" | "high";
  /** Taxonomy concept ids (deterministic matching); may be empty for unknown or internal tools. */
  conceptIds: string[];
  /** v2: requirement kind from the interpretation (technology, certification, responsibility …); gates transferable credit. */
  kind?: string;
  /** v2: material constraints the requirement states (scale, production, performance …): direct credit needs the text to show them. */
  constraints?: ("scale" | "production" | "performance" | "realtime" | "reliability")[];
  /** v2: the interpretation's original terms (activities and constraints included), for prompts only; matching uses `terms`. */
  sourceTerms?: string[];
}

export interface EligibilityItem { id: string; description: string; status: "satisfied" | "unsatisfied" | "unknown"; basis: string }

export interface RequirementMatrix {
  version: string;
  source: "contextual" | "deterministic";
  /** Hash of the inputs the matrix was built from (job hash, context key, version). */
  key: string;
  roleFamily: string;
  seniority: string;
  requirements: JobRequirement[];
  eligibility: EligibilityItem[];
  /** Posting concepts and vocabulary for weak domain relevance (never counted as requirement coverage). */
  domain: { concepts: string[]; words: string[] };
  notes: string[];
}

// ---------------------------------------------------------------------------
// Evidence units: stable, extensible interface for M16 (§5.3, appendix)
// ---------------------------------------------------------------------------

export type FactKind = "metric" | "technology" | "core";
export interface EvidenceFact {
  /** Stable: `<accomplishmentId>#<kind>:<normalized surface>`. */
  id: string;
  kind: FactKind;
  /** Surface form as written in the source; a candidate preserves the fact only if this appears in its text. */
  text: string;
  /** Material facts (metrics) must never be altered; core is the accomplishment itself. */
  material: boolean;
}

export type StatusSignal = "completed" | "in_progress" | "simulation" | "course" | "unknown";

export interface EvidenceUnit {
  /** The accomplishment id (source of truth). */
  id: string;
  experienceId: string;
  entryKind: string;
  entryTitle: string;
  organization: string | null;
  /** Entry dates for chronology. */
  start: number | null;
  end: number | null;
  text: string;
  /** Verified technologies of the parent entry (attribution scope). */
  entryTechnologies: string[];
  facts: EvidenceFact[];
  verification: "verified" | "needs_verification" | "unverified";
  eligible: boolean;
  ineligibleReason: string | null;
  status: StatusSignal;
  /** M16 extension point: structured details supplied by a richer evidence source. */
  structured?: Record<string, unknown>;
  /** What the legacy text-only record cannot tell us (recorded for M16). */
  limitations: string[];
}

// ---------------------------------------------------------------------------
// Semantic mapping and quality (§4.2, §4.3)
// ---------------------------------------------------------------------------

export type MatchRelationship = "direct" | "accepted_alternative" | "contextual" | "transferable" | "mention_only";
export interface RequirementMatch {
  requirementId: string;
  relationship: MatchRelationship;
  /** Proficiency the evidence demonstrates for this requirement. */
  proficiency: ProficiencyLevel;
  /** Code-applied credit in [0,1] (relationship credit × proficiency adjustment). */
  credit: number;
  basis: "ai_validated" | "literal" | "taxonomy" | "ai_downgraded" | "constraint";
  explanation: string;
  /** v2: constraints of the requirement the text does not show (a match with unmet constraints is never "satisfied"). */
  unmet?: string[];
}

export const QUALITY_DIMENSIONS = ["technicalDepth", "impact", "ownership", "specificity", "professionalContext"] as const;
export type QualityDimension = typeof QUALITY_DIMENSIONS[number];
export interface QualityAssessment {
  ratings: Record<QualityDimension, 0 | 1 | 2 | 3 | 4>;
  justifications: Partial<Record<QualityDimension, string>>;
  /** Q in [0,1]. */
  score: number;
  basis: "heuristic" | "ai_capped";
  unknowns: string[];
}

export const WRITING_DIMENSIONS = ["technicalClarity", "informationDensity", "outcomeCommunication", "readability", "roleEmphasis", "language"] as const;
export type WritingDimension = typeof WRITING_DIMENSIONS[number];
export interface WritingAssessment { score: number; dims: Record<WritingDimension, number>; flags: string[]; band: "strong" | "inspect" | "repair" }

// ---------------------------------------------------------------------------
// Candidate bank (§5.2, §5.3)
// ---------------------------------------------------------------------------

export type AccomplishmentArchetype = "performance" | "architecture" | "feature" | "algorithm" | "testing" | "infrastructure" | "research" | "leadership" | "problem_solving" | "operations" | "data" | "other";
export type ValidationStatus = "pass" | "fail" | "unknown";
export type Variant = "compact" | "standard" | "detailed";

export interface GenerationProvenance {
  origin: "master" | "ai" | "derived";
  provider: string | null;
  model: string | null;
  effort: string | null;
  promptVersion: string | null;
  bankKey: string;
}

export interface BulletCandidate {
  id: string;
  experienceId: string;
  /** Variants (and merges) of the same material accomplishments share a group: at most one per document. */
  accomplishmentGroupId: string;
  sourceEvidenceIds: string[];
  archetype: AccomplishmentArchetype;
  variant: Variant;
  text: string;
  preservedFactIds: string[];
  omittedFactIds: string[];
  requirementMatches: RequirementMatch[];
  intrinsicQuality: QualityAssessment;
  writingQuality: WritingAssessment;
  validation: { eligibility: ValidationStatus; factualIntegrity: ValidationStatus; attribution: ValidationStatus; issues: string[] };
  conflictsWithCandidateIds: string[];
  provenance: GenerationProvenance;
  /** 1 when the text or its entry's technologies touch the posting's concepts/vocabulary (weak relevance signal). */
  domainRelevance?: number;
}

export interface CandidateBank {
  version: string;
  key: string;
  matrixKey: string;
  evidenceHash: string;
  candidates: BulletCandidate[];
  rejected: { text: string; sources: string[]; reasons: string[] }[];
  /** Focused evidence questions for valuable but underspecified accomplishments (never auto-verified). */
  questions: { evidenceId: string; question: string }[];
  usage: { calls: number; inputTokens: number; outputTokens: number; ms: number };
}

// ---------------------------------------------------------------------------
// Physical measurement (§8.2)
// ---------------------------------------------------------------------------

export interface ComponentMeasurement {
  candidateId: string;
  formatFingerprint: string;
  heightPt: number;
  lineCount: number;
  lastLineFill: number;
  availableWidthPt: number;
  horizontalOverflow: boolean;
  fontStatus: "verified" | "fallback" | "unknown";
  measurementBasis: "dom" | "estimated";
}

export const pxToPt = (px: number) => px * 0.75;
export const ptToPx = (pt: number) => pt / 0.75;
