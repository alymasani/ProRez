/**
 * Versioned scoring policies for the ProRez alignment index (ATS-1). Weights
 * live here only; a result records the policy id it was computed with, and a
 * cached result is invalid once the policy version changes.
 *
 * The index is a ProRez internal assessment: not an employer's ATS score, not a
 * probability of an interview. Eligibility issues and critical parsing failures
 * are reported beside it and are never averaged away.
 */
export interface ScoringPolicy {
  id: string;
  version: number;
  weights: { parsing: number; required: number; preferred: number; keywords: number; evidence: number };
  /** Credit per status inside a coverage metric. */
  credit: { met: number; partially_met: number; missing: number; unverified: number };
  /** Evidence credit for a skill named only in the skills list vs. shown in experience. */
  listedOnlyCredit: number;
  /** Below this text recall the export is a critical parsing failure. */
  criticalRecall: number;
}

export const POLICY_V1: ScoringPolicy = {
  id: "prorez-alignment-v1",
  version: 1,
  // Provisional weights from the ATS-1 brief; kept after the benchmark (docs/ATS_ENGINE.md, "Weights").
  weights: { parsing: 20, required: 35, preferred: 10, keywords: 15, evidence: 20 },
  credit: { met: 1, partially_met: 0.5, missing: 0, unverified: 0 },
  listedOnlyCredit: 0.5,
  criticalRecall: 0.97,
};

export const POLICIES: Record<string, ScoringPolicy> = { [POLICY_V1.id]: POLICY_V1 };
export const DEFAULT_POLICY = POLICY_V1;
