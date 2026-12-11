/**
 * M18E.1 — Accepted-Decision Ledger for Critique Oscillation Prevention.
 *
 * Records compact owner edit decisions so `hiring-review-v3.1` reassessments do not
 * repeatedly suggest undoing an accepted trade-off due to 4-point evaluation noise,
 * while still allowing reconsideration when substantive new justification exists.
 */

export interface AcceptedDecision {
  recommendationId: string;
  versionId: string;
  affectedSources: string[];
  action: "accepted" | "rejected";
  tradeOff: string;
  coverageDelta?: number | null;
  recordedAt: string;
}

export interface ReviewRecommendationLike {
  id: string;
  title: string;
  rationale: string;
  affectedSources?: string[];
  substantiveOverride?: boolean;
}

const MAX_LEDGER_ENTRIES = 12;

export function recordDecision(
  ledger: readonly AcceptedDecision[],
  decision: Omit<AcceptedDecision, "recordedAt"> & { recordedAt?: string },
): AcceptedDecision[] {
  const next: AcceptedDecision = {
    ...decision,
    affectedSources: [...new Set(decision.affectedSources)],
    recordedAt: decision.recordedAt ?? new Date().toISOString(),
  };
  const deduped = ledger.filter((d) => d.recommendationId !== next.recommendationId);
  return [...deduped, next].slice(-MAX_LEDGER_ENTRIES);
}

/**
 * Filters out low-signal recommendations that directly reverse an accepted decision
 * on the same evidence sources, unless `substantiveOverride` is explicitly set.
 */
export function filterOscillatingRecommendations<T extends ReviewRecommendationLike>(
  recommendations: readonly T[],
  ledger: readonly AcceptedDecision[],
): { kept: T[]; suppressed: { recommendation: T; priorDecision: AcceptedDecision }[] } {
  const accepted = ledger.filter((d) => d.action === "accepted" && d.affectedSources.length > 0);
  const kept: T[] = [];
  const suppressed: { recommendation: T; priorDecision: AcceptedDecision }[] = [];

  for (const rec of recommendations) {
    if (rec.substantiveOverride || !rec.affectedSources?.length) {
      kept.push(rec);
      continue;
    }
    const recSet = new Set(rec.affectedSources);
    const conflict = accepted.find((d) => d.affectedSources.some((s) => recSet.has(s)));
    if (conflict) suppressed.push({ recommendation: rec, priorDecision: conflict });
    else kept.push(rec);
  }
  return { kept, suppressed };
}

/**
 * Compact prompt block (bounded to recent decisions) passed to `hiring-review-v3.1`
 * during reassessment so it respects accepted trade-offs without bloating context.
 */
export function formatDecisionLedgerForPrompt(ledger: readonly AcceptedDecision[]): string {
  if (!ledger.length) return "";
  const lines = [
    "<accepted_decisions>",
    "The owner already made the following trade-off decisions on earlier versions. Do NOT recommend undoing them due to minor wording/scoring noise; reconsider only if there is a substantive factual or requirement defect:",
  ];
  for (const d of ledger.slice(-6)) {
    lines.push(`- [${d.action}] (${d.affectedSources.join(", ") || "general"}): ${d.tradeOff}${typeof d.coverageDelta === "number" ? ` (coverage delta: ${d.coverageDelta >= 0 ? "+" : ""}${d.coverageDelta})` : ""}`);
  }
  lines.push("</accepted_decisions>");
  return lines.join("\n");
}
