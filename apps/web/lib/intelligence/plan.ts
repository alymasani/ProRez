/**
 * Template-aware planning and the evidence retention ledger (M13B). Deterministic:
 * no model call (PROREZ_INTEL_PLANNER_MODEL is reserved, not used).
 *
 *   interpret (contextual ATS) → inventory → rank → template capacity → allocate
 *   → generate (the plan is advice in the prompt, not a quota) → render → verify
 *
 * Ranking uses the validated contextual matches when available (requirement
 * importance × match level) and the job-interpretation relevance otherwise, plus
 * evidence strength (measurable results, technical specifics). Allocation is a
 * greedy fill of the estimated bullet-line capacity: no per-section quotas, and
 * projects compete on the same score as jobs. The ledger records, for every
 * verified accomplishment, whether it was planned, included, omitted (relevance
 * or space) or lost in revision or rendering.
 */
import type { ResumeContent } from "../studio/content";
import type { Layout } from "../studio/format";
import type { Evidence } from "../studio/master";
import { bulletLineCapacity } from "../studio/fit";
import { measureBullet } from "../studio/layout-tools";
import type { AtsContext, MatchLevel } from "./ats-context";
import type { EvidencePack, RankedExperience } from "./evidence";
type Aliases = EvidencePack["aliases"];

export interface InventoryItem {
  id: string; alias: string | null; experienceId: string; experience: string; kind: string; text: string;
  relevance: number; strength: number; score: number;
  /** Requirements this accomplishment supports (contextual ATS), strongest first. */
  supports: { requirement: string; importance: string; level: MatchLevel }[];
  hasMetric: boolean; lineCost: number;
}

const LEVEL_W: Record<MatchLevel, number> = { direct: 1, contextual: 0.75, transferable: 0.35, mention_only: 0.15 };
const IMPORTANCE_W: Record<string, number> = { mandatory: 1, preferred: 0.6, context: 0.3 };
const METRIC = /\b\d[\d,.]*\s*(%|x|×|ms|s|sec|seconds|minutes|hours|days|weeks|k|m|b|users|teams|tests|requests|rps|qps|gb|tb|mb)?\b|\$\s?\d/i;

/** Evidence strength from the text: measurable results and technical specifics (0–1). */
export function evidenceStrength(text: string, technologies: string[]): number {
  const metric = METRIC.test(text) ? 0.45 : 0;
  const tech = technologies.some((t) => t && text.toLowerCase().includes(t.toLowerCase())) ? 0.2 : 0;
  const length = Math.min(0.25, text.length / 600);
  const verb = /^(built|designed|led|cut|reduced|improved|automated|implemented|developed|rewrote|migrated|optimized|created|delivered|shipped|architected)/i.test(text.trim()) ? 0.1 : 0;
  return Math.min(1, metric + tech + length + verb);
}

/** Every verified accomplishment with relevance, strength and estimated line cost. */
export function evidenceInventory(input: { evidence: Evidence; ranked: RankedExperience[]; aliases: Aliases; context: AtsContext | null; layout: Layout }): InventoryItem[] {
  const support = new Map<string, InventoryItem["supports"]>();
  for (const r of input.context?.requirements ?? []) {
    if (!r.grounded) continue;
    for (const m of r.matches) {
      const ids = m.ref.type === "accomplishment" ? [m.ref.id] : m.ref.type === "experience" ? (input.evidence.experiences.find((x) => x.id === m.ref.id)?.accomplishments.map((a) => a.id) ?? []) : [];
      for (const id of ids) support.set(id, [...(support.get(id) ?? []), { requirement: r.id, importance: r.importance, level: m.ref.type === "experience" && m.level === "direct" ? "contextual" : m.level }]);
    }
  }
  const maxRank = Math.max(1, ...input.ranked.map((r) => r.score));
  const out: InventoryItem[] = [];
  for (const x of input.evidence.experiences) {
    if (x.source === "project_builder" || x.kind === "education") continue;
    const rank = (input.ranked.find((r) => r.experience.id === x.id)?.score ?? 0) / maxRank;
    for (const a of x.accomplishments) {
      if (a.archived || a.verification !== "verified") continue;
      const sup = (support.get(a.id) ?? []).sort((p, q) => IMPORTANCE_W[q.importance] * LEVEL_W[q.level] - IMPORTANCE_W[p.importance] * LEVEL_W[p.level]);
      // Contextual relevance: the best supported requirement plus a little for breadth; job-ranking otherwise.
      const ctx = sup.length ? Math.min(1, IMPORTANCE_W[sup[0].importance] * LEVEL_W[sup[0].level] + 0.1 * (sup.length - 1)) : null;
      const relevance = ctx === null ? rank * 0.8 : 0.6 * ctx + 0.4 * rank;
      const strength = evidenceStrength(a.text, x.technologies);
      out.push({
        id: a.id, alias: input.aliases.toAlias.get(a.id) ?? null, experienceId: x.id, experience: x.role || x.title, kind: x.kind, text: a.text,
        relevance: Math.round(relevance * 100) / 100, strength: Math.round(strength * 100) / 100, score: Math.round((0.7 * relevance + 0.3 * strength) * 100) / 100,
        supports: sup.slice(0, 3), hasMetric: METRIC.test(a.text), lineCost: measureBullet(a.text, input.layout).lines,
      });
    }
  }
  return out.sort((a, b) => b.score - a.score);
}

export interface ResumePlan {
  capacityLines: number; basis: "estimated";
  selected: InventoryItem[]; optional: InventoryItem[]; notRelevant: InventoryItem[];
}

/** Relevance below this is "not relevant to this role" (kept out unless space is plentiful). */
export const RELEVANCE_FLOOR = 0.25;

/** Each further bullet from the same role or project is worth a little less (diminishing returns, not a quota). */
export const SAME_ENTRY_DECAY = 0.85;

/**
 * Greedy allocation of the bullet-line capacity by marginal value; no per-section quotas.
 * Capacity comes from bulletLineCapacity, which already reserves the title rows of the
 * entries in `base`; only an entry not yet on the résumé costs its title row here.
 */
export function planResume(items: InventoryItem[], base: ResumeContent, layout: Layout, fill: number): ResumePlan {
  const cap = bulletLineCapacity(base, layout, base.pageLimit, fill);
  let lines = cap.lines;
  const onPage = new Set(base.entries.map((e) => e.experienceId).filter(Boolean) as string[]);
  const perEntry = new Map<string, number>();
  const selected: InventoryItem[] = [], optional: InventoryItem[] = [], notRelevant: InventoryItem[] = [];
  const pool: InventoryItem[] = [];
  for (const it of items) {
    // Not in the evidence pack (ranked out before generation) or below the floor: not relevant to this role.
    if (!it.alias || it.relevance < RELEVANCE_FLOOR) notRelevant.push(it); else pool.push(it);
  }
  while (pool.length) {
    let best = -1, bestValue = -1;
    pool.forEach((it, i) => { const v = it.score * SAME_ENTRY_DECAY ** (perEntry.get(it.experienceId) ?? 0); if (v > bestValue) { bestValue = v; best = i; } });
    const it = pool.splice(best, 1)[0];
    const cost = it.lineCost + (onPage.has(it.experienceId) ? 0 : cap.entryHeaderLines);
    if (cost <= lines) { selected.push(it); lines -= cost; onPage.add(it.experienceId); perEntry.set(it.experienceId, (perEntry.get(it.experienceId) ?? 0) + 1); }
    else optional.push(it);
  }
  return { capacityLines: cap.lines, basis: "estimated", selected, optional, notRelevant };
}

/** The plan as prompt lines (advice: the writer may deviate and must say why in spacePlan). */
export function planLines(plan: ResumePlan, limit = 18): string[] {
  const fmt = (i: InventoryItem) => `${i.alias}${i.supports.length ? ` [${i.supports.map((s) => `${s.requirement} ${s.importance} ${s.level.replace("_", " ")}`).join("; ")}]` : ""}${i.hasMetric ? " [metric]" : ""} ~${i.lineCost} line(s)`;
  const lines = [`Estimated capacity: about ${plan.capacityLines} bullet lines. Planned evidence, highest value first (advice, not a quota; deviate when you see a better use of the space and say so in spacePlan):`];
  lines.push(...plan.selected.filter((i) => i.alias).slice(0, limit).map((i) => `- ${fmt(i)}`));
  const opt = plan.optional.filter((i) => i.alias).slice(0, 8);
  if (opt.length) lines.push(`If space remains: ${opt.map((i) => i.alias).join(", ")}.`);
  const metricsAtRisk = plan.selected.filter((i) => i.hasMetric && i.alias).map((i) => i.alias);
  if (metricsAtRisk.length) lines.push(`Keep the measured results of ${metricsAtRisk.slice(0, 10).join(", ")} when you condense their wording.`);
  return lines;
}

// ---------------------------------------------------------------------------
// Retention ledger
// ---------------------------------------------------------------------------

export type RetentionStatus = "included" | "omitted_relevance" | "omitted_space" | "lost_in_revision" | "lost_in_rendering" | "not_planned_included";
export interface LedgerEntry { id: string; alias: string | null; experience: string; text: string; planned: boolean; status: RetentionStatus; hasMetric: boolean; relevance: number }
export interface RetentionLedger {
  entries: LedgerEntry[];
  counts: Record<RetentionStatus, number> & { planned: number; inventory: number };
  /** Planned accomplishments with a measured result that the final draft does not show. */
  strongDropped: string[];
}

const cited = (c: ResumeContent) => new Set(c.entries.flatMap((e) => e.bullets.flatMap((b) => b.sourceIds)));
const words = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, " ").split(" ").filter((w) => w.length >= 3);

/**
 * Where each accomplishment ended up. `first` is the first draft (before a corrective pass),
 * `renderedText` the extracted text of the final render (null when not rendered).
 */
export function retentionLedger(input: { plan: ResumePlan; first: ResumeContent; final: ResumeContent; renderedText: string | null }): RetentionLedger {
  const planned = new Set(input.plan.selected.map((i) => i.id));
  const inFirst = cited(input.first), inFinal = cited(input.final);
  const visible = input.renderedText ? new Set(words(input.renderedText)) : null;
  const bulletText = new Map<string, string>();
  for (const e of input.final.entries) for (const b of e.bullets) for (const s of b.sourceIds) bulletText.set(s, b.text);
  const all = [...input.plan.selected, ...input.plan.optional, ...input.plan.notRelevant];
  const entries: LedgerEntry[] = all.map((i) => {
    let status: RetentionStatus;
    if (inFinal.has(i.id)) {
      const t = bulletText.get(i.id) ?? "";
      const w = words(t);
      const readable = !visible || !w.length || w.filter((x) => visible.has(x)).length / w.length >= 0.85;
      status = !readable ? "lost_in_rendering" : planned.has(i.id) ? "included" : "not_planned_included";
    } else if (inFirst.has(i.id)) status = "lost_in_revision";
    else status = input.plan.notRelevant.includes(i) ? "omitted_relevance" : "omitted_space";
    return { id: i.id, alias: i.alias, experience: i.experience, text: i.text.slice(0, 160), planned: planned.has(i.id), status, hasMetric: i.hasMetric, relevance: i.relevance };
  });
  const counts = { included: 0, omitted_relevance: 0, omitted_space: 0, lost_in_revision: 0, lost_in_rendering: 0, not_planned_included: 0, planned: planned.size, inventory: all.length };
  for (const e of entries) counts[e.status]++;
  return { entries, counts, strongDropped: entries.filter((e) => e.planned && e.hasMetric && e.status !== "included").map((e) => e.alias ?? e.id) };
}
