/**
 * M16G personal contribution attribution: a stage SEPARATE from extraction. Extraction says what the code does; this decides what
 * the owner may truthfully claim about it. Three independent judgements are never merged:
 *   extraction confidence (how well the model read the code) · factual verification (claim approval) · personal ownership (here).
 *
 * Deterministic evidence can only SUGGEST a contribution kind with at most "moderate" confidence. Commit counts, blame and matching
 * names are not proof (squashed imports, pair work, vendored copies, shared accounts), so the persisted ownership stays
 * `unverified_inferred` (not résumé-eligible) until the owner confirms. Confirmation maps the kind to the verbs a bullet may use.
 */
import type { CommitInfo } from "../github/client";
import { isOwnCommit, type Identity } from "../github/identity";
import type { Involvement, Ownership } from "../profile/types";

export const CONTRIBUTION_KINDS = [
  "authored_implementation", "collaborative_implementation", "architecture_design", "maintenance", "integration",
  "testing_validation", "code_review", "technical_leadership", "team_level", "unknown",
] as const;
export type ContributionKind = (typeof CONTRIBUTION_KINDS)[number];

export interface KindSemantics {
  label: string;
  involvement: Involvement;
  /** Ownership recorded when the owner confirms this kind. */
  ownership: Ownership;
  /** What a bullet may say / must not say. Enforced for wording by profile/attribution.ts `checkAttribution`. */
  mayClaim: string;
  mustNotClaim: string;
  /** Can this kind ever be established from repository evidence alone (as a suggestion)? Leadership never can. */
  inferable: boolean;
}
export const KIND_SEMANTICS: Record<ContributionKind, KindSemantics> = {
  authored_implementation: { label: "I implemented this", involvement: "implemented", ownership: "authored", mayClaim: "built, implemented, developed", mustNotClaim: "led a team, designed alone if others designed it", inferable: true },
  collaborative_implementation: { label: "I implemented part of this with others", involvement: "collaborated", ownership: "team", mayClaim: "contributed to, co-developed, collaborated on", mustNotClaim: "sole ownership (built, led, architected)", inferable: true },
  architecture_design: { label: "I designed the architecture", involvement: "designed", ownership: "authored", mayClaim: "designed, architected, specified", mustNotClaim: "implemented it unless also confirmed", inferable: false },
  maintenance: { label: "I maintained it", involvement: "maintained", ownership: "reviewed_maintained", mayClaim: "maintained, fixed, updated, supported", mustNotClaim: "built or originally implemented it", inferable: true },
  integration: { label: "I integrated an existing component", involvement: "integrated", ownership: "authored", mayClaim: "integrated, connected, configured, ported", mustNotClaim: "built the component itself", inferable: false },
  testing_validation: { label: "I tested or validated it", involvement: "tested", ownership: "authored", mayClaim: "tested, validated, benchmarked, verified", mustNotClaim: "implemented the code under test", inferable: false },
  code_review: { label: "I reviewed it", involvement: "reviewed", ownership: "reviewed_maintained", mayClaim: "reviewed, vetted, triaged", mustNotClaim: "implemented, built or authored it", inferable: true },
  technical_leadership: { label: "I led the technical work", involvement: "led", ownership: "owner_confirmed", mayClaim: "led, directed, owned", mustNotClaim: "anything the owner has not stated; never inferred", inferable: false },
  team_level: { label: "A team accomplishment I was part of", involvement: "collaborated", ownership: "team", mayClaim: "worked on a team that…, participated in", mustNotClaim: "personal sole ownership", inferable: true },
  unknown: { label: "I am not sure / not mine", involvement: "unknown", ownership: "unverified_inferred", mayClaim: "nothing yet", mustNotClaim: "any personal claim", inferable: false },
};

export type Confidence = "none" | "weak" | "moderate";
export interface PullFact { number: number; authorLogin: string | null; merged: boolean; reviewers: string[] }
export interface AttributionInput {
  identities: readonly Identity[];
  /** Commits that touched each cited path (already bounded by the collector). */
  commitsByPath: Record<string, readonly CommitInfo[]>;
  pulls?: readonly PullFact[];
  /** Free-text evidence the owner supplied manually (listed as a signal; never upgrades a suggestion by itself). */
  manual?: readonly string[];
}
export interface AttributionAssessment {
  suggestedKind: ContributionKind; confidence: Confidence; signals: string[]; conflicts: string[];
  stats: { commits: number; own: number; others: number; authors: number; ownShare: number; matchedByNameOnly: number; prAuthoredMerged: number; prReviewed: number };
  /** Always true: deterministic evidence is never conclusive. */
  needsOwnerConfirmation: true;
  /** What is stored until the owner decides. Never résumé-eligible. */
  persisted: { ownership: "unverified_inferred"; involvement: "unknown" };
}

const MAINT = /^(fix|bump|chore|update|merge|revert|docs|typo|rename|format|lint)\b/i;
const BULK = /\b(initial|import|squash|vendor|copy|migrate|move|mirror|bulk)\b/i;

export function assessAttribution(input: AttributionInput): AttributionAssessment {
  const base = (kind: ContributionKind, confidence: Confidence, signals: string[], conflicts: string[], stats: AttributionAssessment["stats"]): AttributionAssessment =>
    ({ suggestedKind: kind, confidence, signals, conflicts, stats, needsOwnerConfirmation: true, persisted: { ownership: "unverified_inferred", involvement: "unknown" } });
  const zero = { commits: 0, own: 0, others: 0, authors: 0, ownShare: 0, matchedByNameOnly: 0, prAuthoredMerged: 0, prReviewed: 0 };
  const confirmed = input.identities.filter((i) => i.status === "confirmed");
  if (!confirmed.length) return base("unknown", "none", [], ["No confirmed identity: repository authorship cannot be attributed to you yet."], zero);

  const unique = new Map<string, CommitInfo>();
  for (const list of Object.values(input.commitsByPath)) for (const c of list) unique.set(c.sha, c);
  const commits = [...unique.values()];
  const own = commits.filter((c) => isOwnCommit(input.identities, c));
  const others = commits.length - own.length;
  const nameOnly = own.filter((c) => !isOwnCommit(input.identities.filter((i) => i.kind !== "name"), c)).length;
  const authors = new Set(commits.map((c) => (c.authorLogin ?? c.authorEmail ?? c.authorName ?? "?").toLowerCase())).size;
  const ownLogins = new Set(confirmed.filter((i) => i.kind === "github").map((i) => i.value.toLowerCase()));
  const pulls = input.pulls ?? [];
  const prAuthored = pulls.filter((p) => p.merged && p.authorLogin && ownLogins.has(p.authorLogin.toLowerCase())).length;
  const prReviewed = pulls.filter((p) => !(p.authorLogin && ownLogins.has(p.authorLogin.toLowerCase())) && p.reviewers.some((r) => ownLogins.has(r.toLowerCase()))).length;
  const stats = { commits: commits.length, own: own.length, others, authors, ownShare: commits.length ? Math.round((own.length / commits.length) * 100) / 100 : 0, matchedByNameOnly: nameOnly, prAuthoredMerged: prAuthored, prReviewed };

  const signals: string[] = []; const conflicts: string[] = [];
  if (input.manual?.length) signals.push(`${input.manual.length} manually supplied note(s) (context only; they do not change the suggestion).`);
  if (nameOnly) conflicts.push(`${nameOnly} commit(s) matched your name only, not an email or GitHub login; shared names are not proof.`);
  if (!commits.length) return base("unknown", "none", signals, [...conflicts, "No commit history was available for the cited files."], stats);

  if (!own.length) {
    if (prReviewed > 0) return base("code_review", "weak", [...signals, `You reviewed ${prReviewed} pull request(s) touching this area; no commits by you were found.`], conflicts, stats);
    return base("unknown", "none", signals, [...conflicts, "No commits by a confirmed identity touch the cited files."], stats);
  }

  const bulk = commits.length <= 2 || own.some((c) => BULK.test(c.message));
  if (bulk) conflicts.push("History is a single or bulk commit; it may be an import, squash or vendored copy of code written elsewhere.");
  const minorOnly = own.every((c) => MAINT.test(c.message)) && own.length <= 4 && others > 0;
  if (minorOnly) return base("maintenance", "weak", [...signals, `${own.length} small change(s) (fixes/updates) by a confirmed identity; the code was written by others.`], conflicts, stats);

  signals.push(`${own.length} of ${commits.length} commits touching the cited files are by a confirmed identity (${Math.round(stats.ownShare * 100)}%).`);
  if (prAuthored) signals.push(`${prAuthored} merged pull request(s) authored by you.`);
  const supported = prAuthored > 0;
  if (stats.ownShare >= 0.7) return base("authored_implementation", bulk && !supported ? "weak" : "moderate", signals, others > 0 ? [...conflicts, `${others} commit(s) by others also touch these files.`] : conflicts, stats);
  if (authors >= 3 && stats.ownShare < 0.4) return base("team_level", "weak", [...signals, `${authors} distinct authors contributed.`], conflicts, stats);
  if (stats.ownShare >= 0.2) return base("collaborative_implementation", "moderate", [...signals, `Shared work: ${authors} distinct authors.`], conflicts, stats);
  return base("collaborative_implementation", "weak", signals, [...conflicts, "Your share of the history is small."], stats);
}

/** Fields written when the owner confirms a kind. Never called without an owner action. */
export interface ConfirmedAttribution { kind: ContributionKind; ownership: Ownership; involvement: Involvement; basis: string }
export function confirmAttribution(kind: ContributionKind, ownerNote: string, suggestion?: Pick<AttributionAssessment, "suggestedKind" | "confidence" | "signals">): { ok: true; value: ConfirmedAttribution } | { ok: false; error: string } {
  const note = ownerNote.trim();
  const sem = KIND_SEMANTICS[kind];
  if (kind === "technical_leadership" && note.length < 10) return { ok: false, error: "Technical leadership can only be recorded with your own description of what you led." };
  const agrees = !!suggestion && suggestion.suggestedKind === kind && suggestion.confidence !== "none";
  // owner_confirmed is the strongest label: use it when the owner supplied the basis themselves; `authored` when they accepted matching repository evidence.
  const ownership: Ownership = sem.ownership === "authored" && !agrees ? "owner_confirmed" : sem.ownership;
  const parts = [`Owner confirmed: ${sem.label}.`];
  if (agrees) parts.push(`Repository evidence agreed (${suggestion!.confidence}): ${suggestion!.signals.slice(0, 2).join(" ")}`);
  if (note) parts.push(`Owner note: ${note.slice(0, 400)}`);
  return { ok: true, value: { kind, ownership, involvement: sem.involvement, basis: parts.join(" ").slice(0, 900) } };
}
