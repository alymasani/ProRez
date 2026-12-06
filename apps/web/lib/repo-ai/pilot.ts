/**
 * Pilot scoring (M16H). Compares owner-reviewed proposals with an owner-confirmed gold set and reports the calibration metrics.
 * Pure arithmetic; no I/O. Results carry their provenance: numbers from scripted models are labelled `scripted` and are never live
 * extraction quality. A gold set containing any unconfirmed item produces a `draft` report.
 */
import type { QualityLabel } from "./lifecycle";

export interface GoldItem { id: string; title: string; /** Primary implementation paths that must support the accomplishment. */ paths: string[]; confirmedByOwner: boolean }
export interface ReviewedProposal {
  id: string; title: string; paths: string[]; label: QualityLabel | null;
  /** Source-ref spot check: how many cited refs the reviewer opened and how many really support the claim. */
  refsChecked: number; refsAccurate: number;
  ownershipCorrect: boolean | null; correctAssociation: boolean | null; unsupportedClaims: number;
}
export interface PilotUsage { calls: number; inputTokens: number; outputTokens: number; costUsd: number; latencyMs: number; cacheHits: number; cacheMisses: number }
export type Provenance = "live" | "scripted";

export interface PilotReport {
  provenance: Provenance; status: "draft" | "scored"; gold: number; proposals: number;
  precision: number | null; recall: number | null; unsupportedClaims: number; incorrectAssociations: number; incorrectOwnership: number; duplicates: number;
  reviewBurden: number | null; refAccuracy: number | null; usage: PilotUsage & { cacheReuse: number | null }; notes: string[];
}

const ratio = (a: number, b: number) => (b > 0 ? a / b : null);
export const matches = (g: GoldItem, p: ReviewedProposal) => g.paths.some((x) => p.paths.includes(x));

export function scorePilot(gold: readonly GoldItem[], proposals: readonly ReviewedProposal[], usage: PilotUsage, provenance: Provenance): PilotReport {
  const unconfirmed = gold.filter((g) => !g.confirmedByOwner).length;
  const valuable = proposals.filter((p) => p.label === "valuable_accomplishment");
  const found = gold.filter((g) => valuable.some((p) => matches(g, p)));
  const labelled = proposals.filter((p) => p.label !== null);
  const checked = proposals.reduce((n, p) => n + p.refsChecked, 0);
  const notes: string[] = [];
  if (provenance === "scripted") notes.push("Scripted model: validates the pipeline, not live extraction quality.");
  if (unconfirmed) notes.push(`${unconfirmed} gold item(s) are not yet confirmed by the owner; treat the scores as draft.`);
  if (labelled.length < proposals.length) notes.push(`${proposals.length - labelled.length} proposal(s) have no quality label and count as not valuable.`);
  if (proposals.length < 20) notes.push("Fewer than 20 reviewed proposals: too few to tune prompts or scoring from.");
  return {
    provenance, status: unconfirmed || !gold.length ? "draft" : "scored", gold: gold.length, proposals: proposals.length,
    precision: ratio(valuable.length, proposals.length), recall: ratio(found.length, gold.length),
    unsupportedClaims: proposals.reduce((n, p) => n + p.unsupportedClaims, 0) + proposals.filter((p) => p.label === "unsupported_or_misleading").length,
    incorrectAssociations: proposals.filter((p) => p.correctAssociation === false).length,
    incorrectOwnership: proposals.filter((p) => p.ownershipCorrect === false || p.label === "incorrect_ownership").length,
    duplicates: proposals.filter((p) => p.label === "duplicate").length,
    reviewBurden: ratio(proposals.length, Math.max(1, valuable.length)),
    refAccuracy: ratio(proposals.reduce((n, p) => n + p.refsAccurate, 0), checked),
    usage: { ...usage, cacheReuse: ratio(usage.cacheHits, usage.cacheHits + usage.cacheMisses) }, notes,
  };
}
