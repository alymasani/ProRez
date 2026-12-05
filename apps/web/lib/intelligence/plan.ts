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
import type { ResumeContent, ResumeEntry } from "../studio/content";
import type { Layout } from "../studio/format";
import { entryFromExperience, type Evidence } from "../studio/master";
import { bulletLineCapacity } from "../studio/fit";
import { measureBullet } from "../studio/layout-tools";
import type { AtsContext, MatchLevel } from "./ats-context";
import { scoreAccomplishmentForJob, type EvidencePack, type RankedExperience } from "./evidence";
import type { JobInterpretation } from "./job";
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

/** Every verified accomplishment with individual job relevance, strength and estimated line cost. */
export function evidenceInventory(input: {
  evidence: Evidence;
  ranked: RankedExperience[];
  aliases: Aliases;
  context: AtsContext | null;
  layout: Layout;
  /** Optional job interpretation & posting text for individual accomplishment relevance scoring (M14B B5/B7). */
  job?: JobInterpretation;
  jobText?: string;
}): InventoryItem[] {
  const support = new Map<string, InventoryItem["supports"]>();
  for (const r of input.context?.requirements ?? []) {
    if (!r.grounded) continue;
    for (const m of r.matches) {
      const ids = m.ref.type === "accomplishment" ? [m.ref.id] : m.ref.type === "experience" ? (input.evidence.experiences.find((x) => x.id === m.ref.id)?.accomplishments.map((a) => a.id) ?? []) : [];
      for (const id of ids) support.set(id, [...(support.get(id) ?? []), { requirement: r.id, importance: r.importance, level: m.ref.type === "experience" && m.level === "direct" ? "contextual" : m.level }]);
    }
  }
  const maxRank = Math.max(1, ...input.ranked.map((r) => r.score));
  const jobWords = input.jobText
    ? new Set(input.jobText.toLowerCase().match(/[a-z][a-z0-9+#.-]{2,}/g) ?? [])
    : null;
  const rawAccScores = new Map<string, number>();
  let maxAccScore = 1;
  if (input.job && jobWords) {
    for (const x of input.evidence.experiences) {
      if (x.source === "project_builder" || x.kind === "education") continue;
      for (const a of x.accomplishments) {
        if (a.archived || a.verification !== "verified") continue;
        const s = scoreAccomplishmentForJob(a, x, input.job, jobWords, input.context);
        rawAccScores.set(a.id, s);
        if (s > maxAccScore) maxAccScore = s;
      }
    }
  }
  const out: InventoryItem[] = [];
  for (const x of input.evidence.experiences) {
    if (x.source === "project_builder" || x.kind === "education") continue;
    const rank = (input.ranked.find((r) => r.experience.id === x.id)?.score ?? 0) / maxRank;
    for (const a of x.accomplishments) {
      if (a.archived || a.verification !== "verified") continue;
      const sup = (support.get(a.id) ?? []).sort((p, q) => IMPORTANCE_W[q.importance] * LEVEL_W[q.level] - IMPORTANCE_W[p.importance] * LEVEL_W[p.level]);
      const ctx = sup.length ? Math.min(1, IMPORTANCE_W[sup[0].importance] * LEVEL_W[sup[0].level] + 0.1 * (sup.length - 1)) : null;
      const indNorm = rawAccScores.has(a.id) ? rawAccScores.get(a.id)! / maxAccScore : null;
      const baseRelevance = indNorm !== null ? 0.55 * indNorm + 0.45 * rank : rank * 0.85;
      const relevance = ctx === null ? baseRelevance : 0.6 * ctx + 0.4 * baseRelevance;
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

/**
 * Deterministically builds deduplicated education entries from master evidence (M14B B7):
 * drops redundant bullets that merely repeat the graduation date already shown on the entry row.
 */
export function buildEducationEntries(evidence: Evidence): ResumeEntry[] {
  const entries: ResumeEntry[] = [];
  const eduRecords = [...evidence.experiences]
    .filter((x) => x.source !== "project_builder" && ["education", "certification", "training"].includes(x.kind))
    .sort((a, b) => Number(a.kind !== "education") - Number(b.kind !== "education"));
  for (const x of eduRecords) {
    const baseEntry = entryFromExperience(x, []);
    if (!baseEntry) continue;
    const dateYears = [...baseEntry.dates.matchAll(/\b(20\d{2})\b/g)].map((m) => m[1]);
    const usable = x.accomplishments
      .filter((a) => !a.archived && a.verification === "verified")
      .filter((a) => {
        const lower = a.text.toLowerCase();
        // Recover space from redundant graduation-date-only bullets (e.g. "Expected graduation: May 2027").
        if (dateYears.length && /\b(expected\s+graduation|graduat(?:ing|ion)|class of)\b/i.test(lower) && dateYears.some((y) => lower.includes(y)) && a.text.trim().length < 70) {
          return false;
        }
        return true;
      })
      .slice(0, 2);
    const entry = entryFromExperience(x, usable);
    if (entry) entries.push(entry);
  }
  return entries;
}

/** Clean scaffold with header + education + modest skills placeholder (ZERO base-resume entries/summary, M14B B7). */
export function freshScaffold(evidence: Evidence, pageLimit: 1 | 2): ResumeContent {
  return {
    kind: "resume",
    header: evidence.header,
    summary: { text: "", sourceIds: [], origin: "ai" },
    skills: [{ group: "Core Skills", items: ["Skill A", "Skill B", "Skill C", "Skill D"] }, { group: "Tools & Frameworks", items: ["Tool A", "Tool B", "Tool C"] }],
    entries: buildEducationEntries(evidence),
    awards: [],
    sectionOrder: ["education", "experience", "projects", "skills"],
    pageLimit,
  };
}

/**
 * Clean-slate page-space allocation for independent fresh generation (M14B B7):
 * - Computes bullet+entry line capacity from a clean scaffold (never reserves headers for generic base entries).
 * - Every experience and project pays `entryHeaderLines` fairly when first included (`onPage` starts empty).
 * - Rewards marginal coverage of uncovered mandatory/preferred requirements and gives employment gentle decay
 *   so substantial internships keep their strongest accomplishments without arbitrary bullet quotas.
 */
export function planFreshResume(items: InventoryItem[], evidence: Evidence, layout: Layout, pageLimit: 1 | 2, fill = 0.92): ResumePlan {
  const scaffold = freshScaffold(evidence, pageLimit);
  const cap = bulletLineCapacity(scaffold, layout, pageLimit, fill);
  // Account for two section headings ("Experience" + "Projects") not yet populated on the empty scaffold.
  let lines = Math.max(8, cap.lines - 3);
  const onPage = new Set<string>();
  const perEntry = new Map<string, number>();
  const coveredReqs = new Set<string>();
  const selected: InventoryItem[] = [], optional: InventoryItem[] = [], notRelevant: InventoryItem[] = [];
  const pool: InventoryItem[] = [];
  for (const it of items) {
    if (!it.alias || it.relevance < RELEVANCE_FLOOR) notRelevant.push(it);
    else pool.push(it);
  }
  while (pool.length) {
    let best = -1, bestValue = -1;
    pool.forEach((it, i) => {
      const decay = it.kind === "employment" ? 0.93 : 0.86;
      const count = perEntry.get(it.experienceId) ?? 0;
      const uncoveredBonus = it.supports.some((s) => !coveredReqs.has(s.requirement) && (s.importance === "mandatory" || s.importance === "preferred")) ? 0.15 : 0;
      const metricBonus = it.hasMetric ? 0.05 : 0;
      const marginal = (it.score + uncoveredBonus + metricBonus) * decay ** count;
      const cost = it.lineCost + (onPage.has(it.experienceId) ? 0 : cap.entryHeaderLines * 0.5);
      const v = marginal / Math.max(1, Math.pow(cost, 0.35));
      if (v > bestValue) { bestValue = v; best = i; }
    });
    const it = pool.splice(best, 1)[0];
    const cost = it.lineCost + (onPage.has(it.experienceId) ? 0 : cap.entryHeaderLines);
    if (cost <= lines) {
      selected.push(it);
      lines -= cost;
      onPage.add(it.experienceId);
      perEntry.set(it.experienceId, (perEntry.get(it.experienceId) ?? 0) + 1);
      for (const s of it.supports) coveredReqs.add(s.requirement);
    } else {
      optional.push(it);
    }
  }
  // Phase 2: When significant page space remains after all direct matches, admit high-substance
  // transferable engineering proof (especially employment and quantified achievements) strictly
  // below direct matches so strong candidates are not left with half-empty pages.
  if (lines >= 6 && notRelevant.length) {
    const transferable = notRelevant.filter((it) => it.alias && (it.kind === "employment" || (it.hasMetric && it.strength >= 0.55)));
    const remaining: InventoryItem[] = notRelevant.filter((it) => !transferable.includes(it));
    while (lines >= 4 && transferable.length) {
      let best = -1, bestValue = -1;
      transferable.forEach((it, i) => {
        const decay = it.kind === "employment" ? 0.85 : 0.72;
        const count = perEntry.get(it.experienceId) ?? 0;
        const empBoost = it.kind === "employment" ? 0.25 : 0;
        const v = (it.relevance * 1.5 + it.strength * 0.7 + empBoost) * decay ** count;
        if (v > bestValue) { bestValue = v; best = i; }
      });
      const it = transferable.splice(best, 1)[0];
      const cost = it.lineCost + (onPage.has(it.experienceId) ? 0 : cap.entryHeaderLines);
      if (cost <= lines) {
        selected.push(it);
        lines -= cost;
        onPage.add(it.experienceId);
        perEntry.set(it.experienceId, (perEntry.get(it.experienceId) ?? 0) + 1);
      } else {
        remaining.push(it);
      }
    }
    remaining.push(...transferable);
    notRelevant.length = 0;
    notRelevant.push(...remaining);
  }
  return { capacityLines: cap.lines, basis: "estimated", selected, optional, notRelevant };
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
