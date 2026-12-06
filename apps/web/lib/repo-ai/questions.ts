/**
 * Owner clarification (M16G). Questions are generated ONLY for gaps that block a truthful résumé claim, are specific to the
 * evidence, grouped to limit review fatigue, and capped. Dependency or tool-presence observations never produce a question.
 * An answer becomes traceable evidence (an owner_statement source plus a contribution patch), not temporary model context.
 */
import { createHash } from "node:crypto";
import type { ImplementationStatus } from "../profile/types";
import { CONTRIBUTION_KINDS, KIND_SEMANTICS, type AttributionAssessment, type ContributionKind } from "./ownership";

export interface QuestionInput {
  id: string; title: string; subsystem: string; status: ImplementationStatus; ownership: string; state: string;
  attribution: Pick<AttributionAssessment, "suggestedKind" | "confidence" | "signals" | "conflicts"> | null;
  metrics: { name: string; originalText: string; provenance: "recorded" | "documented" }[];
  validation: "recorded" | "present" | "none" | null;
  confidence: number; evidenceCount: number;
}
export type QuestionKind = "ownership" | "completion_status" | "benchmark_executed" | "responsibilities";
export interface Question {
  id: string; kind: QuestionKind; subsystem: string; contributionIds: string[]; prompt: string;
  /** Closed choices when the answer is categorical; free text is always accepted as the owner's own words. */
  options: { value: string; label: string }[]; freeText: "optional" | "required" | "none"; priority: number; suggestion: string | null;
}

const qid = (kind: string, ids: readonly string[]) => createHash("sha256").update(`${kind}\n${[...ids].sort().join(",")}`).digest("hex").slice(0, 16);
const short = (s: string) => (s.length > 70 ? `${s.slice(0, 67)}…` : s);

/** Open (not yet decided) contributions only; approved-with-confirmed-ownership contributions generate nothing. */
export function generateQuestions(list: readonly QuestionInput[], opts: { max?: number } = {}): Question[] {
  const live = list.filter((c) => c.state === "needs_review" || c.state === "extracted" || c.state === "approved");
  const out: Question[] = [];
  const weight = (c: QuestionInput) => c.confidence * 2 + Math.min(3, c.evidenceCount) * 0.5 + (c.metrics.length ? 1 : 0);

  // 1. Ownership: one grouped question per subsystem. Every ownership gap blocks eligibility, so this is first.
  const unowned = live.filter((c) => c.ownership === "unverified_inferred" || c.ownership === "repo_capability");
  for (const [sub, group] of groupBy(unowned, (c) => c.subsystem)) {
    const sug = group[0].attribution;
    const hint = sug && sug.confidence !== "none" ? `${KIND_SEMANTICS[sug.suggestedKind].label} (repository history suggests this, ${sug.confidence} confidence${sug.conflicts[0] ? `; note: ${sug.conflicts[0]}` : ""})` : null;
    out.push({
      id: qid("ownership", group.map((g) => g.id)), kind: "ownership", subsystem: sub, contributionIds: group.map((g) => g.id), freeText: "optional", suggestion: hint,
      prompt: group.length === 1 ? `What was your role in "${short(group[0].title)}"? For example, did you design it, implement it, or integrate an existing component?` : `What was your role in these ${group.length} items from ${sub}: ${group.map((g) => `"${short(g.title)}"`).join("; ")}?`,
      options: CONTRIBUTION_KINDS.map((k) => ({ value: k, label: KIND_SEMANTICS[k].label })), priority: 100 + Math.max(...group.map(weight)),
    });
  }
  // 2. Completion status where code alone cannot say whether it was finished.
  for (const c of live.filter((x) => x.status === "unknown" || x.status === "experimental")) {
    out.push({ id: qid("completion_status", [c.id]), kind: "completion_status", subsystem: c.subsystem, contributionIds: [c.id], freeText: "optional", suggestion: null, priority: 50 + weight(c),
      prompt: `Was "${short(c.title)}" completed, experimental, or only proposed?`, options: [{ value: "implemented", label: "Completed and working" }, { value: "experimental", label: "Experimental / prototype" }, { value: "planned", label: "Only proposed or planned" }, { value: "abandoned", label: "Started but abandoned" }] });
  }
  // 3. Metrics found only in prose: ask whether they were measured.
  for (const c of live) {
    const prose = c.metrics.filter((m) => m.provenance === "documented");
    if (!prose.length || c.validation === "recorded") continue;
    out.push({ id: qid("benchmark_executed", [c.id]), kind: "benchmark_executed", subsystem: c.subsystem, contributionIds: [c.id], freeText: "required", suggestion: null, priority: 40 + weight(c),
      prompt: `The repository states ${prose.map((m) => `"${m.originalText}"`).join(", ")} for "${short(c.title)}". Was this measured by you or your team, and what did you observe (method, conditions)?`, options: [{ value: "measured_by_me", label: "Yes, I measured it" }, { value: "measured_by_team", label: "Measured by my team" }, { value: "not_measured", label: "Not measured / aspirational" }, { value: "unknown", label: "I don't know" }] });
  }
  // 4. Responsibilities where the history shows shared work.
  for (const c of live.filter((x) => x.ownership !== "unverified_inferred" && x.attribution && (x.attribution.suggestedKind === "collaborative_implementation" || x.attribution.suggestedKind === "team_level"))) {
    out.push({ id: qid("responsibilities", [c.id]), kind: "responsibilities", subsystem: c.subsystem, contributionIds: [c.id], freeText: "required", suggestion: null, priority: 30 + weight(c), options: [],
      prompt: `Several people worked on "${short(c.title)}". Which parts were your responsibility?` });
  }
  return out.sort((a, b) => b.priority - a.priority || a.id.localeCompare(b.id)).slice(0, opts.max ?? 8);
}

export interface Answer { questionId: string; value: string | null; text: string | null; contributionIds?: string[] }
export interface AnswerEffect {
  /** Contribution patches (applied through the lifecycle so each is evented). */
  actions: { contributionId: string; action: "confirm_ownership"; kind: ContributionKind; note: string }[];
  status: { contributionId: string; implementationStatus: ImplementationStatus }[];
  context: { contributionId: string; text: string }[];
  /** Always produced: the owner's words as a traceable evidence source. */
  evidence: { kind: "owner_statement"; text: string; questionId: string; contributionIds: string[]; summary: string };
  error?: string;
}

export function answerToEffect(q: Question, a: Answer): AnswerEffect {
  const ids = (a.contributionIds?.length ? a.contributionIds.filter((i) => q.contributionIds.includes(i)) : q.contributionIds);
  const text = (a.text ?? "").trim().slice(0, 1200);
  const empty = { actions: [], status: [], context: [], evidence: { kind: "owner_statement" as const, text, questionId: q.id, contributionIds: ids, summary: "" } };
  if (q.freeText === "required" && text.length < 5 && !a.value) return { ...empty, error: "This question needs your own description." };
  if (!ids.length) return { ...empty, error: "The answer does not apply to any item in this question." };
  const label = q.options.find((o) => o.value === a.value)?.label ?? a.value ?? "";
  const effect: AnswerEffect = { ...empty, evidence: { ...empty.evidence, summary: `${q.prompt} → ${label}${text ? `: ${text}` : ""}`.slice(0, 600) } };
  if (q.kind === "ownership") {
    if (!a.value || !CONTRIBUTION_KINDS.includes(a.value as ContributionKind)) return { ...effect, error: "Choose one of the listed roles." };
    effect.actions = ids.map((id) => ({ contributionId: id, action: "confirm_ownership" as const, kind: a.value as ContributionKind, note: text }));
  } else if (q.kind === "completion_status") {
    if (!["implemented", "experimental", "planned", "abandoned"].includes(a.value ?? "")) return { ...effect, error: "Choose a status." };
    effect.status = ids.map((id) => ({ contributionId: id, implementationStatus: a.value as ImplementationStatus }));
  } else {
    if (text) effect.context = ids.map((id) => ({ contributionId: id, text: q.kind === "benchmark_executed" ? `Owner statement on measurement (${label}): ${text}` : `Owner-stated responsibility: ${text}` }));
  }
  return effect;
}

function groupBy<T, K>(xs: readonly T[], key: (x: T) => K): Map<K, T[]> {
  const m = new Map<K, T[]>(); for (const x of xs) { const k = key(x); const a = m.get(k); if (a) a.push(x); else m.set(k, [x]); }
  return m;
}
