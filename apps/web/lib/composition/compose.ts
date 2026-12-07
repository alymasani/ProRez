/**
 * M15E composition: physical cost model, hierarchical entry packages with safe Pareto pruning,
 * and three searches over the same objective and constraints:
 *   - greedy marginal value density (baseline),
 *   - exhaustive exact reference (small fixtures only),
 *   - hierarchical beam search with height-bucket diversity (approximate; no optimality claim).
 * No model calls. Deterministic tie-breaking (ids) so identical inputs give identical output.
 */
import { containsTerm } from "../intelligence/ats-context";
import { buildEducationEntries } from "../intelligence/plan";
import type { ResumeContent, ResumeEntry, ResumeSection } from "../studio/content";
import { estimateHeight, metricsFor } from "../studio/fit";
import { TEMPLATES } from "../studio/render";
import { toFormat, type Layout } from "../studio/format";
import { entryFromExperience, type Evidence } from "../studio/master";
import { objective, type Objective, type RankedSkill, type ScoredCandidate, type ScoringPolicy } from "./scoring";
import type { BulletCandidate, RequirementMatrix } from "./types";

// ---------------------------------------------------------------------------
// Cost model (CSS px; ×0.75 = pt). L0 = calibrated metrics; L1 = DOM line counts per candidate.
// ---------------------------------------------------------------------------

export interface CostModel {
  basePx: number; sectionPx: number; usablePx: number; budgetPx: number;
  entryHeaderPx: Map<string, number>;
  sectionOf: Map<string, "experience" | "projects">;
  lines: Map<string, number>;
  basis: Map<string, "dom" | "estimated">;
  m: ReturnType<typeof metricsFor>;
  /** Fixed sections (education) cost, included in basePx. */
  fixedPx: number;
  pages: 1 | 2;
}

const PAGE_H = 1056;
export function usableHeightPx(layout: Layout): number {
  const f = toFormat(layout);
  const p = TEMPLATES[f.template].margins.resume.trim().split(/\s+/).map((v) => parseFloat(v) * 96);
  return PAGE_H - (p[0] + (p.length >= 3 ? p[2] : p[0])) * f.marginScale;
}

export function techLine(x: Evidence["experiences"][number], matrix: RequirementMatrix, max = 6): string {
  const terms = matrix.requirements.flatMap((r) => [...r.terms, ...r.acceptedAlternatives]);
  const scored = x.technologies.map((t, i) => ({ t, hit: terms.some((q) => containsTerm(q, t) || containsTerm(t, q)) ? 0 : 1, i }));
  return scored.sort((a, b) => a.hit - b.hit || a.i - b.i).slice(0, max).map((s) => s.t).join(", ");
}

function shell(evidence: Evidence, pages: 1 | 2, entries: ResumeEntry[], sectionOrder: ResumeSection[]): ResumeContent {
  return { kind: "resume", header: evidence.header, summary: { text: "", sourceIds: [], origin: "ai" }, skills: [], entries, awards: [], sectionOrder, pageLimit: pages };
}

export function buildCostModel(input: { evidence: Evidence; matrix: RequirementMatrix; layout: Layout; pages: 1 | 2; candidates: readonly BulletCandidate[]; fillMax: number; measuredLines?: Map<string, number> }): CostModel {
  const m = metricsFor(input.layout);
  const order: ResumeSection[] = ["education", "experience", "projects", "skills", "awards"];
  const edu = buildEducationEntries(input.evidence).map((e) => ({ ...e, technologies: "" }));
  const empty = estimateHeight(shell(input.evidence, input.pages, [], order), input.layout);
  const withEdu = estimateHeight(shell(input.evidence, input.pages, edu, order), input.layout);
  const entryHeaderPx = new Map<string, number>();
  const sectionOf = new Map<string, "experience" | "projects">();
  for (const x of input.evidence.experiences) {
    const e = entryFromExperience(x, []);
    if (!e || e.section === "education") continue;
    const h = estimateHeight(shell(input.evidence, input.pages, [{ ...e, technologies: techLine(x, input.matrix) }], order), input.layout) - empty - m.h2;
    entryHeaderPx.set(x.id, h);
    sectionOf.set(x.id, e.section === "experience" ? "experience" : "projects");
  }
  const lines = new Map<string, number>();
  const basis = new Map<string, "dom" | "estimated">();
  for (const c of input.candidates) {
    const dom = input.measuredLines?.get(c.id);
    lines.set(c.id, dom ?? Math.max(1, Math.ceil(c.text.length / m.cpl)));
    basis.set(c.id, dom ? "dom" : "estimated");
  }
  const usablePx = usableHeightPx(input.layout);
  return { basePx: withEdu, fixedPx: withEdu - empty, sectionPx: m.h2, usablePx, budgetPx: usablePx * input.pages * input.fillMax - (input.pages - 1) * 40, entryHeaderPx, sectionOf, lines, basis, m, pages: input.pages };
}

export const bulletPx = (cm: CostModel, id: string, first: boolean) => (first ? cm.m.liFirst : cm.m.li) + ((cm.lines.get(id) ?? 1) - 1) * cm.m.liLine;
export function skillsPx(cm: CostModel, groups: { group: string; items: string[] }[]): number {
  if (!groups.length) return 0;
  return cm.sectionPx + groups.reduce((s, g) => s + cm.m.skill + (Math.max(1, Math.ceil((g.group.length + 2 + g.items.join(", ").length) / cm.m.skillCpl)) - 1) * cm.m.skillLine, 0);
}
export const awardsPx = (cm: CostModel, awards: string[]) => (awards.length ? cm.sectionPx + awards.reduce((s, a, i) => s + (i ? cm.m.li : cm.m.liFirst) + (Math.max(1, Math.ceil(a.length / cm.m.cpl)) - 1) * cm.m.liLine, 0) : 0);

// ---------------------------------------------------------------------------
// Packages (§7.1)
// ---------------------------------------------------------------------------

export type EntryPreference = "required" | "preferred" | "automatic";
export interface EntryPackage { entryId: string; section: "experience" | "projects"; label: string; candidateIds: string[]; heightPx: number; sumU: number; coverage: Map<string, number>; facts: number }

function pkgHeight(cm: CostModel, entryId: string, ids: string[]): number {
  if (!ids.length) return 0;
  return (cm.entryHeaderPx.get(entryId) ?? cm.m.entry2) + ids.reduce((s, id, i) => s + bulletPx(cm, id, i === 0), 0);
}

function noConflict(ids: readonly string[], c: BulletCandidate, byId: ReadonlyMap<string, ScoredCandidate>): boolean {
  return ids.every((id) => !byId.get(id)?.c.sourceEvidenceIds.some((s) => c.sourceEvidenceIds.includes(s)));
}

function makePkg(cm: CostModel, entryId: string, section: EntryPackage["section"], label: string, ids: string[], byId: ReadonlyMap<string, ScoredCandidate>): EntryPackage {
  const ordered = [...ids].sort((a, b) => (byId.get(b)!.U - byId.get(a)!.U) || a.localeCompare(b));
  const coverage = new Map<string, number>();
  for (const id of ordered) for (const [r, v] of byId.get(id)!.credits) coverage.set(r, Math.max(coverage.get(r) ?? 0, v));
  return { entryId, section, label, candidateIds: ordered, heightPx: pkgHeight(cm, entryId, ordered), sumU: ordered.reduce((s, id) => s + byId.get(id)!.U, 0), coverage, facts: ordered.reduce((s, id) => s + byId.get(id)!.c.preservedFactIds.length, 0) };
}

/** Safe dominance: q dominates p only if no taller, covers every requirement at least as well, no less utility or facts, and strictly better somewhere. */
export function dominates(q: EntryPackage, p: EntryPackage): boolean {
  if (q.heightPx > p.heightPx + 1e-6 || q.sumU < p.sumU - 1e-9 || q.facts < p.facts) return false;
  for (const [r, v] of p.coverage) if ((q.coverage.get(r) ?? 0) < v - 1e-9) return false;
  const anyCovBetter = [...q.coverage].some(([r, v]) => v > (p.coverage.get(r) ?? 0) + 1e-9);
  return q.heightPx < p.heightPx - 1e-6 || q.sumU > p.sumU + 1e-9 || q.facts > p.facts || anyCovBetter;
}

export function entryPackages(input: { entryId: string; section: EntryPackage["section"]; candidates: readonly ScoredCandidate[]; cm: CostModel; byId: ReadonlyMap<string, ScoredCandidate>; preference: EntryPreference; maxBullets?: number; maxPackages?: number; floor: number }): { packages: EntryPackage[]; generated: number; pruned: number } {
  const maxB = input.maxBullets ?? 6, maxP = input.maxPackages ?? 8;
  const cands = input.candidates.filter((s) => s.U >= input.floor || input.preference === "required").sort((a, b) => b.U - a.U || a.c.id.localeCompare(b.c.id));
  const raw: EntryPackage[] = [];
  const pick = (order: ScoredCandidate[], k: number) => { const ids: string[] = []; for (const s of order) { if (ids.length >= k) break; if (noConflict(ids, s.c, input.byId)) ids.push(s.c.id); } return ids; };
  const compactFirst = [...cands].sort((a, b) => (input.cm.lines.get(a.c.id)! - input.cm.lines.get(b.c.id)!) || b.U - a.U || a.c.id.localeCompare(b.c.id));
  const byQ = [...cands].sort((a, b) => b.Q - a.Q || b.U - a.U || a.c.id.localeCompare(b.c.id));
  const byDensity = [...cands].sort((a, b) => b.U / input.cm.lines.get(b.c.id)! - a.U / input.cm.lines.get(a.c.id)! || a.c.id.localeCompare(b.c.id));
  // Coverage-focused order: greedily add the candidate covering the most uncovered requirement weight.
  const cov: ScoredCandidate[] = [];
  { const covered = new Map<string, number>(); const pool = [...cands];
    while (pool.length) {
      pool.sort((a, b) => gainCov(b, covered) - gainCov(a, covered) || b.U - a.U || a.c.id.localeCompare(b.c.id));
      const s = pool.shift()!; cov.push(s); for (const [r, v] of s.credits) covered.set(r, Math.max(covered.get(r) ?? 0, v));
    } }
  for (let k = 1; k <= maxB; k++) {
    raw.push(makePkg(input.cm, input.entryId, input.section, `results-${k}`, pick(cands, k), input.byId));
    raw.push(makePkg(input.cm, input.entryId, input.section, `compact-${k}`, pick(byDensity, k), input.byId));
    raw.push(makePkg(input.cm, input.entryId, input.section, `coverage-${k}`, pick(cov, k), input.byId));
    raw.push(makePkg(input.cm, input.entryId, input.section, `depth-${k}`, pick(byQ, k), input.byId));
    raw.push(makePkg(input.cm, input.entryId, input.section, `short-${k}`, pick(compactFirst, k), input.byId));
  }
  const uniq = new Map<string, EntryPackage>();
  for (const p of raw) if (p.candidateIds.length) { const k = [...p.candidateIds].sort().join(","); if (!uniq.has(k)) uniq.set(k, p); }
  const all = [...uniq.values()];
  const kept = all.filter((p) => !all.some((q) => q !== p && dominates(q, p)));
  // Budget: keep a spread of sizes (shortest to tallest) rather than only the top scalar values.
  kept.sort((a, b) => a.heightPx - b.heightPx || b.sumU - a.sumU || a.candidateIds.join().localeCompare(b.candidateIds.join()));
  let chosen = kept;
  if (kept.length > maxP) {
    if (maxP <= 1) chosen = [[...kept].sort((a, b) => b.sumU - a.sumU || a.heightPx - b.heightPx)[0]];
    else { chosen = []; for (let i = 0; i < maxP; i++) chosen.push(kept[Math.round((i * (kept.length - 1)) / (maxP - 1))]); chosen = [...new Set(chosen)]; }
  }
  const omit: EntryPackage = { entryId: input.entryId, section: input.section, label: "omit", candidateIds: [], heightPx: 0, sumU: 0, coverage: new Map(), facts: 0 };
  return { packages: input.preference === "required" && chosen.length ? chosen : [omit, ...chosen], generated: raw.length, pruned: all.length - kept.length };
}
const gainCov = (s: ScoredCandidate, covered: Map<string, number>) => [...s.credits].reduce((g, [r, v]) => g + Math.max(0, v - (covered.get(r) ?? 0)), 0);

// ---------------------------------------------------------------------------
// Search (§7.2)
// ---------------------------------------------------------------------------

export interface SearchProblem {
  entries: { entryId: string; section: "experience" | "projects"; packages: EntryPackage[]; preference: EntryPreference }[];
  scored: ReadonlyMap<string, ScoredCandidate>;
  matrix: RequirementMatrix;
  policy: ScoringPolicy;
  cm: CostModel;
  /** Space already committed outside bullets/entries (skills, awards) for this pass. */
  extraPx: number;
  discoverableBase: string;
  techLineOf: ReadonlyMap<string, string>;
}

export interface SearchState { choice: number[]; ids: string[]; heightPx: number; sections: Set<string>; F: number; obj: Objective | null }
export interface SearchStats { algorithm: string; expansions: number; kept: number; prunedByHeight: number; ms: number; width?: number; exhausted: boolean }

const startHeight = (p: SearchProblem) => p.cm.basePx + p.extraPx;
function evalState(p: SearchProblem, ids: string[], entryIds: string[]): Objective {
  const disc = [p.discoverableBase, ...entryIds.map((e) => p.techLineOf.get(e) ?? "")].join(" | ");
  const preferred = p.entries.filter((e) => e.preference === "preferred" && entryIds.includes(e.entryId)).length;
  const protectedEntries = new Set(p.entries.filter((e) => e.preference === "required").map((e) => e.entryId));
  return objective({ candidateIds: ids, discoverableText: disc, preferredEntries: preferred, protectedEntries }, p.scored, p.matrix, p.policy);
}
const activeEntries = (p: SearchProblem, choice: number[]) => choice.map((c, i) => (c >= 0 && p.entries[i].packages[c].candidateIds.length ? p.entries[i].entryId : null)).filter((x): x is string => !!x);

function step(p: SearchProblem, s: SearchState, i: number, k: number): SearchState | null {
  const pkg = p.entries[i].packages[k];
  if (p.entries[i].preference === "required" && !pkg.candidateIds.length) return null;
  const newSection = pkg.candidateIds.length && !s.sections.has(pkg.section);
  const heightPx = s.heightPx + pkg.heightPx + (newSection ? p.cm.sectionPx : 0);
  if (heightPx > p.cm.budgetPx) return null;
  const sections = new Set(s.sections); if (pkg.candidateIds.length) sections.add(pkg.section);
  return { choice: [...s.choice, k], ids: [...s.ids, ...pkg.candidateIds], heightPx, sections, F: 0, obj: null };
}

export function beamSearch(p: SearchProblem, width = 32): { best: SearchState[]; stats: SearchStats } {
  const t0 = Date.now();
  let beam: SearchState[] = [{ choice: [], ids: [], heightPx: startHeight(p), sections: new Set(), F: 0, obj: null }];
  let expansions = 0, prunedByHeight = 0;
  for (let i = 0; i < p.entries.length; i++) {
    const next: SearchState[] = [];
    for (const s of beam) for (let k = 0; k < p.entries[i].packages.length; k++) {
      expansions++;
      const n = step(p, s, i, k);
      if (!n) { prunedByHeight++; continue; }
      n.obj = evalState(p, n.ids, activeEntries(p, n.choice)); n.F = n.obj.F;
      next.push(n);
    }
    if (!next.length) return { best: [], stats: { algorithm: "beam", expansions, kept: 0, prunedByHeight, ms: Date.now() - t0, width, exhausted: false } };
    // Diversity: best states per height bucket first, then by value.
    next.sort((a, b) => b.F - a.F || a.heightPx - b.heightPx || a.ids.join().localeCompare(b.ids.join()));
    const buckets = 4, per = Math.max(1, Math.floor(width / (2 * buckets)));
    const lo = Math.min(...next.map((x) => x.heightPx)), hi = Math.max(...next.map((x) => x.heightPx)) + 1e-6;
    const keep: SearchState[] = [], taken = new Set<SearchState>();
    for (let b = 0; b < buckets; b++) for (const x of next.filter((x) => Math.floor(((x.heightPx - lo) / (hi - lo)) * buckets) === b).slice(0, per)) { keep.push(x); taken.add(x); }
    for (const x of next) { if (keep.length >= width) break; if (!taken.has(x)) keep.push(x); }
    beam = keep;
  }
  beam.sort((a, b) => b.F - a.F || a.heightPx - b.heightPx || a.ids.join().localeCompare(b.ids.join()));
  return { best: beam, stats: { algorithm: `beam-${width}`, expansions, kept: beam.length, prunedByHeight, ms: Date.now() - t0, width, exhausted: false } };
}

/** Exhaustive DFS over all package combinations (height-feasible only). Use for small fixtures. */
export function exactSearch(p: SearchProblem, maxStates = 400_000): { best: SearchState | null; stats: SearchStats } {
  const t0 = Date.now();
  let best: SearchState | null = null, expansions = 0, prunedByHeight = 0, exhausted = false;
  const rec = (s: SearchState, i: number) => {
    if (exhausted) return;
    if (i === p.entries.length) {
      const obj = evalState(p, s.ids, activeEntries(p, s.choice));
      if (!best || obj.F > best.F + 1e-9 || (Math.abs(obj.F - best.F) <= 1e-9 && s.ids.join() < best.ids.join())) best = { ...s, F: obj.F, obj };
      return;
    }
    for (let k = 0; k < p.entries[i].packages.length; k++) {
      if (++expansions > maxStates) { exhausted = true; return; }
      const n = step(p, s, i, k);
      if (!n) { prunedByHeight++; continue; }
      rec(n, i + 1);
    }
  };
  rec({ choice: [], ids: [], heightPx: startHeight(p), sections: new Set(), F: 0, obj: null }, 0);
  return { best, stats: { algorithm: "exact", expansions, kept: best ? 1 : 0, prunedByHeight, ms: Date.now() - t0, exhausted } };
}

/** Greedy baseline over individual candidates: highest marginal value per px until nothing positive fits. */
export function greedySearch(p: SearchProblem, all: readonly ScoredCandidate[]): { best: SearchState; stats: SearchStats } {
  const t0 = Date.now();
  const sectionOf = new Map(p.entries.map((e) => [e.entryId, e.section]));
  const required = p.entries.filter((e) => e.preference === "required").map((e) => e.entryId);
  let ids: string[] = [], heightPx = startHeight(p), expansions = 0, prunedByHeight = 0;
  const sections = new Set<string>(), perEntry = new Map<string, number>();
  const pool = all.filter((s) => sectionOf.has(s.c.experienceId)).sort((a, b) => a.c.id.localeCompare(b.c.id));
  const entries = () => [...perEntry.keys()];
  let cur = evalState(p, ids, entries()).F;
  for (;;) {
    let bestPick: { s: ScoredCandidate; d: number; px: number; F: number } | null = null;
    for (const s of pool) {
      if (ids.includes(s.c.id) || !noConflict(ids, s.c, p.scored)) continue;
      const isReq = required.includes(s.c.experienceId) && !perEntry.has(s.c.experienceId);
      if (s.U < p.policy.utilityFloor && !isReq) continue;
      const e = s.c.experienceId, sec = sectionOf.get(e)!;
      const px = bulletPx(p.cm, s.c.id, !perEntry.has(e)) + (perEntry.has(e) ? 0 : p.cm.entryHeaderPx.get(e) ?? p.cm.m.entry2) + (sections.has(sec) ? 0 : p.cm.sectionPx);
      expansions++;
      if (heightPx + px > p.cm.budgetPx) { prunedByHeight++; continue; }
      const F = evalState(p, [...ids, s.c.id], [...new Set([...entries(), e])]).F;
      const d = isReq ? Number.POSITIVE_INFINITY : (F - cur) / px;
      if ((F - cur > 1e-9 || isReq) && (!bestPick || d > bestPick.d || (d === bestPick.d && s.c.id < bestPick.s.c.id))) bestPick = { s, d, px, F };
    }
    if (!bestPick) break;
    ids = [...ids, bestPick.s.c.id]; heightPx += bestPick.px; cur = bestPick.F;
    perEntry.set(bestPick.s.c.experienceId, (perEntry.get(bestPick.s.c.experienceId) ?? 0) + 1); sections.add(sectionOf.get(bestPick.s.c.experienceId)!);
  }
  const obj = evalState(p, ids, entries());
  return { best: { choice: [], ids, heightPx, sections, F: obj.F, obj }, stats: { algorithm: "greedy", expansions, kept: 1, prunedByHeight, ms: Date.now() - t0, exhausted: false } };
}

// ---------------------------------------------------------------------------
// Skills / awards options and document assembly
// ---------------------------------------------------------------------------

const LABEL: Record<string, string> = { languages: "Languages", language: "Languages", embedded: "Embedded", databases: "Databases", devops: "DevOps & Cloud", cloud: "DevOps & Cloud", ml: "ML & Data", data: "ML & Data", frameworks: "Frameworks", tools: "Tools", technical: "Technologies", backend: "Backend", frontend: "Frontend", testing: "Testing" };
export function skillGroups(skills: readonly RankedSkill[], n: number): { group: string; items: string[] }[] {
  const chosen = skills.filter((s) => s.score > 0.2).slice(0, n);
  const groups = new Map<string, string[]>();
  for (const s of chosen) { const g = LABEL[s.category.toLowerCase()] ?? "Technologies"; groups.set(g, [...(groups.get(g) ?? []), s.name]); }
  const out = [...groups].map(([group, items]) => ({ group, items }));
  // At most four rows: fold the smallest rows into "Technologies".
  while (out.length > 4) { out.sort((a, b) => b.items.length - a.items.length); const small = out.pop()!; const t = out.find((g) => g.group === "Technologies") ?? out[out.length - 1]; t.items.push(...small.items); }
  return out;
}

export function assemble(input: { evidence: Evidence; matrix: RequirementMatrix; ids: readonly string[]; scored: ReadonlyMap<string, ScoredCandidate>; skills: { group: string; items: string[] }[]; awards: string[]; pages: 1 | 2; sectionOrder?: ResumeSection[] }): ResumeContent {
  const byEntry = new Map<string, ScoredCandidate[]>();
  for (const id of input.ids) { const s = input.scored.get(id); if (s) byEntry.set(s.c.experienceId, [...(byEntry.get(s.c.experienceId) ?? []), s]); }
  const entries: ResumeEntry[] = [];
  for (const [expId, list] of byEntry) {
    const x = input.evidence.experiences.find((e) => e.id === expId);
    const base = x && entryFromExperience(x, []);
    if (!x || !base) continue;
    list.sort((a, b) => b.U - a.U || a.c.id.localeCompare(b.c.id));
    entries.push({ ...base, technologies: base.section === "education" ? "" : techLine(x, input.matrix), bullets: list.map((s) => ({ id: `b-${s.c.sourceEvidenceIds.join("-")}`.slice(0, 120), text: s.c.text, sourceIds: s.c.sourceEvidenceIds, origin: s.c.provenance.origin === "ai" ? "ai" as const : "master" as const })) });
  }
  const when = (id: string) => { const x = input.evidence.experiences.find((e) => e.id === id); return x?.isCurrent ? Date.now() : x?.endDate?.getTime() ?? x?.startDate?.getTime() ?? 0; };
  const value = (e: ResumeEntry) => (byEntry.get(e.experienceId) ?? []).reduce((s, x) => s + x.U, 0);
  const exp = entries.filter((e) => e.section === "experience").sort((a, b) => when(b.experienceId) - when(a.experienceId) || a.experienceId.localeCompare(b.experienceId));
  const proj = entries.filter((e) => e.section === "projects").sort((a, b) => value(b) - value(a) || a.experienceId.localeCompare(b.experienceId));
  const order = (input.sectionOrder ?? ["education", "experience", "projects", "skills", "awards"]).filter((s) => s !== "summary");
  const all = [...buildEducationEntries(input.evidence).map((e) => ({ ...e, technologies: "" })), ...exp, ...proj];
  const present = order.filter((s) => s === "skills" ? input.skills.length > 0 : s === "awards" ? input.awards.length > 0 : all.some((e) => e.section === s));
  return { kind: "resume", header: input.evidence.header, summary: { text: "", sourceIds: [], origin: "ai" }, skills: input.skills, entries: all, awards: input.awards, sectionOrder: present.length ? present : ["experience"], pageLimit: input.pages };
}
