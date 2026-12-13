/**
 * Template-aware résumé composition v2 (deterministic, 0 model calls). Selected by PROREZ_INTEL_COMPOSITION=structure-v2;
 * structure-v1 (bullet-structure.ts) stays the default until v2 passes its acceptance criteria.
 *
 * "Constrain presentation without unnecessarily constraining intelligence":
 *  - HARD: nothing invented (only the writer's own bullets, fact-guarded reserves, or verbatim verified master text),
 *    the page target, and one Projects format per document (all inline or all multi-bullet).
 *  - SOFT (yield to a stronger document): bullets per entry, experience/project weighting, page utilization.
 *  - Cuts remove the LOWEST-VALUE content, never "the last bullet": a quantified, mechanism-bearing accomplishment
 *    outranks a vague one wherever it sits. Duplicated claims go first. Bullets are never shortened or rewritten here.
 *  - Free space is filled only with distinct, valuable material; modest white space beats filler.
 *  - Structural profiles come from measured coverage contributions (no employer- or owner-specific rules).
 * Template knowledge comes only from TemplateCapabilities (lib/studio/format.ts).
 */
import type { Bullet, ResumeContent, ResumeEntry } from "../studio/content";
import type { TemplateCapabilities } from "../studio/format";
import { Pool, type Measured, type ProjectMode, type StructureCandidate, type StructureReport } from "./bullet-structure";

export const COMPOSITION_V2_VERSION = "composition-v2.2";

// ---------------------------------------------------------------------------------------------------------------
// Information value of a bullet (higher = keep)
// ---------------------------------------------------------------------------------------------------------------

const METRIC = /(\d[\d,.]*\s*(?:%|x\b|×|ms\b|s\b|sec|seconds?|min(?:utes?)?\b|hours?|hrs?\b|days?|weeks?|gb\b|mb\b|kb\b|tb\b|k\b|fps|hz|khz|mhz|ghz|users?|requests?|rps|qps|lines|records|rows|files|tests|pages|devices|nodes|endpoints|countries|teams?|people)|[$€£]\s?\d|\b\d+(?:\.\d+)?\s*(?:to|→|->)\s*(?:~|under |below )?\d|\b\d{2,}[\d,]*\+?(?=\s|$|[,.;)]))/i;
const CONNECTOR = /\b(?:by|using|via|through|into|with|across|on)\b/i;
const STOP = new Set(["the", "a", "an", "and", "or", "of", "to", "in", "for", "on", "with", "by", "using", "via", "from", "into", "across", "that", "this", "as", "at", "its", "their", "over", "under", "per"]);
const words = (s: string) => s.toLowerCase().normalize("NFKD").replace(/[^a-z0-9+#./ -]+/g, " ").split(/\s+/).filter((w) => w.length > 1 && !STOP.has(w));

export interface ValueContext { jobTerms: ReadonlySet<string>; techTerms: ReadonlySet<string> }

export function valueContext(jobText: string, technologies: readonly string[], concepts: readonly string[] = []): ValueContext {
  const jobTerms = new Set([...concepts.flatMap((c) => words(c)), ...words(jobText).filter((w) => w.length > 2)]);
  const techTerms = new Set(technologies.flatMap((t) => words(t)));
  return { jobTerms, techTerms };
}

export interface BulletValue { value: number; metric: boolean; mechanism: boolean; jobHits: number; techHits: number }

/** Deterministic information value: measurable outcome, technical mechanism, job relevance, specificity. */
export function bulletValue(text: string, ctx: ValueContext): BulletValue {
  const ws = words(text);
  const uniq = new Set(ws);
  const techHits = [...uniq].filter((w) => ctx.techTerms.has(w) || /\d/.test(w) && /[a-z]/.test(w) || /[+#.]/.test(w) && w.length > 1).length;
  const jobHits = [...uniq].filter((w) => ctx.jobTerms.has(w)).length;
  const metric = METRIC.test(text);
  const mechanism = CONNECTOR.test(text) && techHits > 0;
  const specificity = Math.min(2, Math.floor((text.match(/\b[A-Z][A-Za-z0-9+#.]*[A-Z0-9][A-Za-z0-9+#.]*\b|\b[A-Z][a-z]+[A-Z]\w*\b/g) ?? []).length / 2));
  const value = (metric ? 3 : 0) + (mechanism ? 2 : 0) + Math.min(3, jobHits * 0.5) + Math.min(2, techHits * 0.5) + specificity;
  return { value: Math.round(value * 100) / 100, metric, mechanism, jobHits, techHits };
}

/** Same claim told twice: high content-word overlap, or the same cited sources with overlapping wording. */
export function redundant(a: Pick<Bullet, "text" | "sourceIds">, b: Pick<Bullet, "text" | "sourceIds">): boolean {
  const A = new Set(words(a.text)), B = new Set(words(b.text));
  if (!A.size || !B.size) return false;
  const inter = [...A].filter((w) => B.has(w)).length;
  const jaccard = inter / (A.size + B.size - inter);
  const sameSources = a.sourceIds.length > 0 && a.sourceIds.length === b.sourceIds.length && a.sourceIds.every((s) => b.sourceIds.includes(s));
  return jaccard >= 0.6 || (sameSources && jaccard >= 0.35);
}

// ---------------------------------------------------------------------------------------------------------------
// Structural profiles (soft allocations inside hard bounds)
// ---------------------------------------------------------------------------------------------------------------

/** Hard bounds (owner rule, 2026-12-12): 2–4 bullets per experience entry; detailed projects 2–4; inline projects 1. */
export const ENTRY_BOUNDS = { experience: { min: 2, max: 4 }, detailedProject: { min: 2, max: 4 } } as const;

/**
 * A profile is a PREFERRED allocation by rank, not a quota. Rank 0 is the entry that carries the most job coverage
 * (ties keep document order); entries past the list prefer the bound minimum. Display order never changes.
 * Preferences only steer which bullets are cut first on overflow and which reserves are added first to free space;
 * a strong bullet above its preference stays when the page has room, and nothing is padded to reach one.
 */
export interface ProfileDefinition {
  id: string;
  label: string;
  /** Preferred bullets per experience entry, by coverage rank. */
  experience: readonly number[];
  /** Preferred bullets per detailed project, by coverage rank; "optional": projects are kept only when they add value. */
  projects: readonly number[] | "optional";
  projectMode: "auto" | "prefer-inline" | "prefer-detailed";
}

/** Signals a profile rule reads. Shares are marginal: coverage lost when the part is removed, over the full score. */
/** Distinct job-requirement terms a bullet must name to count as relevant (v2.2). */
export const RELEVANCE_HITS = 2;

export interface ProfileSignals {
  projectShare: number;
  experienceShares: { id: string; share: number }[];
  projectShares: { id: string; share: number }[];
  /** Top two experience shares over all experience shares (1 when one or two entries carry everything). */
  topTwoConcentration: number;
  experienceCount: number;
  projectCount: number;
}
export interface ProfileRule { id: string; describe: string; matches: (s: ProfileSignals) => string | null }

/**
 * Selection thresholds, calibrated 2026-12-13 on the nine frozen benchmark résumés (backend, ML/data, embedded × 3 writers);
 * see apps/web/docs/benchmarks/composition-v2.1-2026-12-13.md. Nine examples over three jobs: still [H], revisit with more jobs.
 */
export const PROFILE_THRESHOLDS = { projectFocused: 0.3, specialistMaxProjectShare: 0.25, specialistConcentration: 0.75, experienceFocused: 0.1 } as const;

const pct = (n: number) => `${Math.round(n * 100)}%`;
const T = PROFILE_THRESHOLDS;

const registry = new Map<string, ProfileDefinition>();
const rules: ProfileRule[] = [];

/** Register a profile (and optionally its selection rule, checked before the built-in fallback). The writer is untouched. */
export function registerProfile(def: ProfileDefinition, rule?: Omit<ProfileRule, "id">, opts: { before?: string } = {}): void {
  registry.set(def.id, def);
  if (!rule) return;
  const r = { id: def.id, ...rule };
  const i = opts.before ? rules.findIndex((x) => x.id === opts.before) : -1;
  if (i >= 0) rules.splice(i, 0, r); else rules.push(r);
}
/** Remove a registered profile and its rule (built-ins included: callers own the consequences). */
export function unregisterProfile(id: string): void {
  registry.delete(id);
  for (let i = rules.length - 1; i >= 0; i--) if (rules[i].id === id) rules.splice(i, 1);
}
export const profileDefinition = (id: string): ProfileDefinition => registry.get(id) ?? registry.get("balanced")!;
export const registeredProfiles = (): ProfileDefinition[] => [...registry.values()];
export const profileRules = (): readonly ProfileRule[] => rules;

registerProfile({ id: "balanced", label: "Balanced", experience: [3, 3, 3], projects: [2, 2], projectMode: "auto" });
registerProfile(
  { id: "project-focused", label: "Project-focused", experience: [3, 2], projects: [3, 3, 3], projectMode: "prefer-detailed" },
  { describe: `projects carry at least ${pct(T.projectFocused)} of the job coverage`, matches: (s) => (s.projectCount && s.projectShare >= T.projectFocused ? `projects carry ${pct(s.projectShare)} of the job coverage` : null) },
);
registerProfile(
  { id: "specialist", label: "Specialist experience-focused", experience: [4, 4, 3], projects: "optional", projectMode: "prefer-inline" },
  {
    describe: `projects add under ${pct(T.specialistMaxProjectShare)} and the top two experiences carry at least ${pct(T.specialistConcentration)} of the experience coverage`,
    matches: (s) => (s.experienceCount >= 2 && s.projectShare < T.specialistMaxProjectShare && s.topTwoConcentration >= T.specialistConcentration
      ? `two experiences carry ${pct(s.topTwoConcentration)} of the experience coverage; projects add ${pct(s.projectShare)}` : null),
  },
);
registerProfile(
  { id: "experience-focused", label: "Experience-focused", experience: [4, 3, 3, 2], projects: [2], projectMode: "auto" },
  { describe: `projects add at most ${pct(T.experienceFocused)} of the job coverage`, matches: (s) => (s.projectShare <= T.experienceFocused ? `projects add ${pct(s.projectShare)} of the job coverage` : null) },
);

export type ProfileId = string;
export interface ProfileChoice {
  id: ProfileId;
  flagshipId: string | null;
  projectShare: number | null;
  flagshipShare: number | null;
  topTwoConcentration?: number | null;
  /** Entry id → coverage rank (0 = most coverage) per section. */
  ranks?: Record<string, number>;
  /** Entry id → marginal coverage share (only when a trusted coverage scorer chose the profile). */
  shares?: Record<string, number>;
  reason: string;
}

export function profileSignals(doc: ResumeContent, score: (d: ResumeContent) => number): ProfileSignals | null {
  const full = score(doc);
  if (full <= 0) return null;
  const without = (pred: (e: ResumeEntry) => boolean): ResumeContent => ({ ...doc, entries: doc.entries.filter((e) => !pred(e)) });
  const share = (pred: (e: ResumeEntry) => boolean) => Math.max(0, (full - score(without(pred))) / full);
  const exp = doc.entries.filter((e) => e.section === "experience");
  const projs = doc.entries.filter((e) => e.section === "projects");
  const r2 = (n: number) => Math.round(n * 100) / 100;
  const experienceShares = exp.map((e) => ({ id: e.experienceId, share: r2(share((x) => x.experienceId === e.experienceId)) }));
  const projectShares = projs.map((e) => ({ id: e.experienceId, share: r2(share((x) => x.experienceId === e.experienceId)) }));
  const sorted = [...experienceShares].map((x) => x.share).sort((a, b) => b - a);
  const total = sorted.reduce((a, b) => a + b, 0);
  return {
    projectShare: projs.length ? r2(share((e) => e.section === "projects")) : 0,
    experienceShares, projectShares,
    topTwoConcentration: total > 0 ? r2((sorted[0] + (sorted[1] ?? 0)) / total) : exp.length <= 2 ? 1 : 0,
    experienceCount: exp.length, projectCount: projs.length,
  };
}

const rankOf = (xs: { id: string; share: number }[]) => {
  const out: Record<string, number> = {};
  xs.map((x, i) => ({ ...x, i })).sort((a, b) => b.share - a.share || a.i - b.i).forEach((x, r) => { out[x.id] = r; });
  return out;
};

export function chooseProfile(doc: ResumeContent, score?: (d: ResumeContent) => number): ProfileChoice {
  const docOrder = () => {
    const out: Record<string, number> = {};
    for (const sec of ["experience", "projects"] as const) doc.entries.filter((e) => e.section === sec).forEach((e, i) => { out[e.experienceId] = i; });
    return out;
  };
  if (!score) return { id: "balanced", flagshipId: null, projectShare: null, flagshipShare: null, ranks: docOrder(), reason: "no coverage scorer: balanced" };
  const s = profileSignals(doc, score);
  if (!s) return { id: "balanced", flagshipId: null, projectShare: null, flagshipShare: null, ranks: docOrder(), reason: "no measurable coverage: balanced" };
  const ranks = { ...rankOf(s.experienceShares), ...rankOf(s.projectShares) };
  const shares = Object.fromEntries([...s.experienceShares, ...s.projectShares].map((x) => [x.id, x.share]));
  const top = [...s.experienceShares].sort((a, b) => b.share - a.share)[0];
  const base = { flagshipId: top && top.share > 0 ? top.id : null, projectShare: s.projectShare, flagshipShare: top?.share ?? 0, topTwoConcentration: s.topTwoConcentration, ranks, shares };
  for (const r of rules) {
    const why = r.matches(s);
    if (why && registry.has(r.id)) return { id: r.id, ...base, reason: why };
  }
  return { id: "balanced", ...base, reason: `coverage spread across experience and projects (projects ${pct(s.projectShare)}, top two experiences ${pct(s.topTwoConcentration)})` };
}

// ---------------------------------------------------------------------------------------------------------------
// Composition
// ---------------------------------------------------------------------------------------------------------------

export interface CompositionV2Report extends StructureReport {
  version: string;
  template: { id: string; version: string };
  profile: ProfileChoice;
  /** The profile's preferred allocation for the final entries (display order), for comparison with what was shown. */
  preferred: { experience: number[]; projects: number[] };
  /** Soft preferences that yielded (kept rather than padded or cut), e.g. an entry with one verified accomplishment. */
  soft: string[];
  /** Total information value shown, and the removed bullets kept as reserves for later use (never lost). */
  valueShown: number;
  removed: { entryId: string; text: string; sourceIds: string[]; value: number; reason: string }[];
  redundantPairs: number;
}

let seq = 0;
const bulletOf = (c: StructureCandidate, text = c.text): Bullet => ({ id: `c2-${(++seq).toString(36)}`, text, sourceIds: c.sources.slice(0, 8), origin: c.origin });

export interface ComposeOptions {
  targetPages: number;
  minFill: number;
  maxFill: number;
  maxSteps?: number;
  fillOrigins?: readonly StructureCandidate["origin"][];
  score?: (doc: ResumeContent) => number;
  /** false: the scorer is too coarse to choose a profile (deterministic v1 fallback); it still guides cuts. Default true. */
  profileFromScore?: boolean;
  value: ValueContext;
  template: TemplateCapabilities;
}

export async function composeV2(
  input: ResumeContent,
  candidates: readonly StructureCandidate[],
  measure: (doc: ResumeContent) => Promise<Measured> | Measured,
  opts: ComposeOptions,
): Promise<{ resume: ResumeContent; measurement: Measured; report: CompositionV2Report; changed: boolean }> {
  const v = (b: Pick<Bullet, "text">) => bulletValue(b.text, opts.value).value;
  const profile = opts.profileFromScore === false
    ? { ...chooseProfile(input), reason: "no cached job interpretation: balanced (cuts still use the deterministic coverage score)" }
    : chooseProfile(input, opts.score);
  const P = profileDefinition(profile.id);
  const ranks = profile.ranks ?? {};
  const clamp = (n: number, b: { min: number; max: number }) => Math.max(b.min, Math.min(b.max, n));
  // v2.2 relevance: a bullet is relevant when it names job requirements (lexical hits) or adds measured coverage.
  // Structural minimums are never met with off-topic material; an entry that adds no job coverage and has nothing
  // relevant to show is omitted rather than padded (only when a trusted coverage scorer is available).
  const trusted = !!opts.score && opts.profileFromScore !== false;
  const shares = profile.shares ?? {};
  const relevantText = (text: string) => bulletValue(text, opts.value).jobHits >= RELEVANCE_HITS;
  const irrelevantEntry = (e: ResumeEntry) => trusted && e.section === "experience" && !e.locked && !e.bullets.some((b) => b.locked)
    && (shares[e.experienceId] ?? 1) === 0 && !e.bullets.some((b) => relevantText(b.text));
  const actions: string[] = [`profile: ${profile.id} (${profile.reason})`];
  const soft: string[] = [];
  const removed: CompositionV2Report["removed"] = [];
  let cur: ResumeContent = structuredClone(input);
  const pool = new Pool([...candidates], cur);
  const reserves: StructureCandidate[] = [];

  const B = ENTRY_BOUNDS;
  const maxFor = (e: ResumeEntry) => e.section === "experience" ? B.experience.max : e.section === "projects" ? (mode === "inline" ? 1 : B.detailedProject.max) : 12;
  const minFor = (e: ResumeEntry) => e.section === "experience" ? B.experience.min : e.section === "projects" ? (mode === "inline" ? 1 : B.detailedProject.min) : 0;
  /** The profile's preferred count for this entry (by coverage rank), inside the hard bounds. */
  const preferredFor = (e: ResumeEntry) => {
    const r = ranks[e.experienceId] ?? 99;
    if (e.section === "experience") return clamp(P.experience[r] ?? B.experience.min, B.experience);
    if (e.section === "projects") return mode === "inline" ? 1 : clamp(P.projects === "optional" ? B.detailedProject.min : (P.projects[r] ?? B.detailedProject.min), B.detailedProject);
    return 12;
  };
  /** Index of the lowest-value unlocked bullet (ties: the later one). */
  const weakest = (e: ResumeEntry) => {
    let idx = -1, best = Infinity;
    e.bullets.forEach((b, i) => { if (b.locked) return; const val = v(b); if (val <= best) { best = val; idx = i; } });
    return idx;
  };
  const drop = (doc: ResumeContent, entryId: string, i: number, reason: string) => {
    const e = doc.entries.find((x) => x.experienceId === entryId)!;
    const [gone] = e.bullets.splice(i, 1);
    return { gone, e, reason };
  };
  const record = (gone: Bullet, entryId: string, reason: string) => {
    removed.push({ entryId, text: gone.text, sourceIds: gone.sourceIds, value: v(gone), reason });
    if (gone.origin !== "master") reserves.push({ entryId, text: gone.text, sources: gone.sourceIds, priority: 50 - v(gone), origin: "ai" });
  };

  const omitted: string[] = [];

  // 1. One Projects format (hard), chosen from the profile and the material available.
  const projects = cur.entries.filter((e) => e.section === "projects");
  let mode: ProjectMode = "none";
  if (projects.length) {
    const singles = projects.filter((p) => p.bullets.length < 2), multis = projects.filter((p) => p.bullets.length >= 2);
    const raisable = singles.every((p) => pool.count(p.experienceId) >= 2 - p.bullets.length);
    if (multis.some((p) => p.locked)) mode = "detailed";
    else if (singles.some((p) => p.locked)) mode = "inline";
    else if (!singles.length) mode = "detailed"; // already consistent: overflow fitting may still switch to inline
    else if (!multis.length) mode = P.projectMode === "prefer-detailed" && raisable ? "detailed" : "inline";
    else mode = P.projectMode === "prefer-inline" ? "inline" : raisable ? "detailed" : "inline";
    if (mode === "inline") for (const p of projects) {
      if (p.locked) continue;
      while (p.bullets.length > 1) { const i = weakest(p); if (i < 0) break; const { gone } = drop(cur, p.experienceId, i, "inline project format"); record(gone, p.experienceId, "inline project format"); }
    }
  }

  // 2. Entry bounds (soft): over the profile's max → remove the weakest; under its min → raise with verified material only.
  for (const e of cur.entries) {
    if (e.section === "education") continue;
    if (e.locked) continue;
    const max = maxFor(e), min = minFor(e);
    while (e.bullets.length > max) {
      const i = weakest(e); if (i < 0) break;
      const { gone } = drop(cur, e.experienceId, i, `above ${max}`);
      record(gone, e.experienceId, `above the ${profile.id} preference of ${max}`);
      actions.push(`${e.title}: kept the ${max} strongest bullets; "${gone.text.slice(0, 50)}" kept as a reserve`);
    }
    while (e.bullets.length < min) {
      // Only distinct, relevant verified material, strongest first (never the next item merely to reach a count).
      const skip = new Set<StructureCandidate>();
      const options: StructureCandidate[] = [];
      for (let c = pool.peek(e.experienceId, skip); c; c = pool.peek(e.experienceId, skip)) { skip.add(c); options.push(c); }
      const before = opts.score ? opts.score(cur) : 0;
      const ok = options.filter((c) => !cur.entries.flatMap((x) => x.bullets).some((b) => redundant(b, { text: c.text, sourceIds: c.sources })))
        .filter((c) => relevantText(c.text) || (!!opts.score && opts.score({ ...cur, entries: cur.entries.map((x) => x === e ? { ...x, bullets: [...x.bullets, bulletOf(c)] } : x) }) > before))
        .sort((a, b) => bulletValue(b.text, opts.value).value - bulletValue(a.text, opts.value).value);
      const c = ok[0];
      if (!c) break;
      pool.take(c);
      e.bullets.push(bulletOf(c));
      actions.push(`${e.title}: added a relevant ${c.origin === "ai" ? "reserve" : "verified master"} bullet to reach ${min}`);
    }
    if (e.bullets.length < min) {
      if (irrelevantEntry(e)) {
        omitted.push(e.experienceId);
        for (const b of e.bullets) record(b, e.experienceId, "entry omitted: adds no job coverage and has no relevant verified material");
        actions.push(`${e.title}: omitted (adds no job coverage; not padded to reach ${min})`);
      } else soft.push(`${e.title}: ${e.bullets.length} bullet(s); no further relevant verified material (kept, not padded)`);
    }
  }
  if (omitted.length) cur.entries = cur.entries.filter((x) => !omitted.includes(x.experienceId));

  // 3. Overflow: duplicates first, then the cut that keeps the most coverage, then the most information value.
  let m = await measure(cur);
  let steps = 0;
  const maxSteps = opts.maxSteps ?? 12;
  const totalValue = (d: ResumeContent) => d.entries.reduce((s, e) => s + e.bullets.reduce((t, b) => t + v(b), 0), 0);
  const scoreOf = (d: ResumeContent) => (opts.score ? opts.score(d) : 0);
  while (m.pages > opts.targetPages && steps < maxSteps) {
    steps++;
    type Opt = { label: string; doc: ResumeContent; mode: ProjectMode; gone: { b: Bullet; entryId: string }[]; tier: number };
    const options: Opt[] = [];
    const cut = (e: ResumeEntry, tier: number, label: string) => {
      const i = weakest(e); if (i < 0) return;
      const doc = structuredClone(cur);
      const { gone } = drop(doc, e.experienceId, i, label);
      options.push({ label: `${label} ${e.title}: "${gone.text.slice(0, 50)}"`, doc, mode, gone: [{ b: gone, entryId: e.experienceId }], tier });
    };
    // Tier 0: a claim told twice (remove the weaker telling).
    const all = cur.entries.flatMap((e) => e.bullets.map((b, i) => ({ e, b, i })));
    for (let a = 0; a < all.length; a++) for (let b = a + 1; b < all.length; b++) {
      const x = all[a], y = all[b];
      if (!redundant(x.b, y.b)) continue;
      const lose = v(x.b) < v(y.b) ? x : y;
      if (lose.b.locked || lose.e.locked || lose.e.bullets.length <= 1) continue;
      const doc = structuredClone(cur);
      const { gone } = drop(doc, lose.e.experienceId, lose.i, "duplicate");
      options.push({ label: `fit: removed a repeated claim from ${lose.e.title}: "${gone.text.slice(0, 50)}"`, doc, mode, gone: [{ b: gone, entryId: lose.e.experienceId }], tier: 0 });
    }
    // Tier 0 (v2.2): an experience entry that adds no job coverage and nothing relevant goes before any relevant bullet.
    for (const e of cur.entries.filter(irrelevantEntry)) {
      const doc = structuredClone(cur);
      doc.entries = doc.entries.filter((x) => x.experienceId !== e.experienceId);
      options.push({ label: `fit: omitted ${e.title} (adds no job coverage)`, doc, mode, gone: e.bullets.map((b) => ({ b, entryId: e.experienceId })), tier: 0 });
    }
    const unlocked = (e: ResumeEntry) => !e.locked && e.bullets.some((b) => !b.locked);
    const projs = cur.entries.filter((e) => e.section === "projects" && unlocked(e));
    const exps = cur.entries.filter((e) => e.section === "experience" && unlocked(e));
    // Tier 1: low-value content above the soft preferences.
    for (const e of projs) if (e.bullets.length > preferredFor(e)) cut(e, 1, "fit: removed the weakest bullet from project");
    for (const e of exps) if (e.bullets.length > preferredFor(e)) cut(e, 1, "fit: removed the weakest bullet from");
    // Tier 2: reallocate (detailed → inline keeps each project's strongest bullet), remove a whole project.
    if (mode === "detailed" && projs.length && projs.length === cur.entries.filter((e) => e.section === "projects").length) {
      const doc = structuredClone(cur);
      const gone: Opt["gone"] = [];
      for (const e of doc.entries) if (e.section === "projects") {
        const keep = e.bullets.reduce((bi, b, i) => (v(b) > v(e.bullets[bi]) ? i : bi), 0);
        e.bullets.forEach((b, i) => { if (i !== keep) gone.push({ b, entryId: e.experienceId }); });
        e.bullets = [e.bullets[keep]];
      }
      options.push({ label: "fit: projects switched to inline (each keeps its strongest bullet)", doc, mode: "inline", gone, tier: 2 });
    }
    for (const e of projs) {
      const doc = structuredClone(cur);
      doc.entries = doc.entries.filter((x) => x.experienceId !== e.experienceId);
      if (!doc.entries.some((x) => x.section === "projects")) doc.sectionOrder = doc.sectionOrder.filter((s) => s !== "projects");
      options.push({ label: `fit: removed project ${e.title}`, doc, mode, gone: e.bullets.map((b) => ({ b, entryId: e.experienceId })), tier: 2 });
    }
    // Tier 3: experience below the preference, down to the minimum (soft floor).
    for (const e of projs) if (e.bullets.length > minFor(e) && e.bullets.length <= preferredFor(e)) cut(e, 3, "fit: removed the weakest bullet from project");
    for (const e of exps) if (e.bullets.length > minFor(e) && e.bullets.length <= preferredFor(e)) cut(e, 3, "fit: removed the weakest bullet from");
    if (!options.length) break;
    // Coverage first, then information value kept, then the gentlest tier.
    let pick = options[0], best = [-Infinity, -Infinity, -Infinity];
    for (const o of options) {
      const key = [scoreOf(o.doc), Math.round(totalValue(o.doc) * 100) / 100, -o.tier];
      if (key[0] > best[0] || (key[0] === best[0] && (key[1] > best[1] || (key[1] === best[1] && key[2] > best[2])))) { best = key; pick = o; }
    }
    // A duplicate removal that keeps coverage is always taken first.
    const dup = options.filter((o) => o.tier === 0 && scoreOf(o.doc) >= scoreOf(cur));
    if (dup.length) pick = dup.reduce((a, b) => (totalValue(b.doc) > totalValue(a.doc) ? b : a));
    cur = pick.doc; mode = pick.mode;
    for (const g of pick.gone) record(g.b, g.entryId, pick.label);
    actions.push(pick.label);
    m = await measure(cur);
  }

  // 4. Free space: only distinct, valuable verified material; never filler.
  const VALUE_FLOOR = 2;
  if (m.pages <= opts.targetPages && m.fill < opts.minFill) {
    const fillPool = new Pool([...candidates, ...reserves], cur);
    const shown = () => cur.entries.flatMap((e) => e.bullets);
    const order = cur.entries.filter((e) => !e.locked && (e.section === "experience" || (e.section === "projects" && mode === "detailed")))
      .sort((a, b) => (a.section === b.section ? (ranks[a.experienceId] ?? 99) - (ranks[b.experienceId] ?? 99) : a.section === "experience" ? -1 : 1));
    // Pass 1 brings entries up to the profile's preference (highest coverage first); pass 2 may go to the hard maximum.
    for (const cap of [preferredFor, maxFor]) {
    let added = true;
    while (added && m.fill < opts.minFill && steps < maxSteps) {
      added = false;
      for (const e of order) {
        if (m.fill >= opts.minFill || steps >= maxSteps) break;
        const live = cur.entries.find((x) => x.experienceId === e.experienceId)!;
        if (live.bullets.length >= cap(live)) continue;
        const skip = new Set<StructureCandidate>();
        const queue: StructureCandidate[] = [];
        for (let c = fillPool.peek(e.experienceId, skip); c; c = fillPool.peek(e.experienceId, skip)) { skip.add(c); queue.push(c); }
        // Strongest, most job-relevant first (not the writer's or the master record's order).
        queue.sort((a, b) => bulletValue(b.text, opts.value).value - bulletValue(a.text, opts.value).value);
        for (const c of queue) {
          if (!(opts.fillOrigins ?? ["ai"]).includes(c.origin)) continue;
          if (shown().some((b) => redundant(b, { text: c.text, sourceIds: c.sources }))) continue;
          const before = scoreOf(cur);
          steps++;
          let placed = false;
          for (const text of [c.text, c.compactText].filter((t): t is string => !!t)) {
            const trial = structuredClone(cur);
            trial.entries.find((x) => x.experienceId === e.experienceId)!.bullets.push(bulletOf(c, text));
            // Space alone never justifies a bullet: it must add coverage, or be both valuable and job-relevant.
            if (scoreOf(trial) <= before && (bulletValue(text, opts.value).value < VALUE_FLOOR || !relevantText(text))) continue;
            const tm = await measure(trial);
            if (tm.pages <= opts.targetPages && tm.fill <= opts.maxFill) {
              fillPool.take(c, text);
              cur = trial; m = tm; placed = true; added = true;
              actions.push(`fit: added ${c.origin === "ai" ? "reserve" : "verified master"} bullet to ${e.title} (fill ${tm.fill.toFixed(2)})`);
              break;
            }
          }
          if (placed || steps >= maxSteps) break;
        }
      }
    }
    }
  }

  const exp = cur.entries.filter((e) => e.section === "experience").map((e) => e.bullets.length);
  const proj = cur.entries.filter((e) => e.section === "projects").map((e) => e.bullets.length);
  const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);
  const violations: string[] = [];
  if (proj.length && !(proj.every((n) => n === 1) || proj.every((n) => n >= 2))) violations.push(`projects mix formats (${proj.join(", ")} bullets)`);
  for (const e of cur.entries.filter((x) => x.locked && x.section !== "education")) {
    if (e.bullets.length > maxFor(e) || e.bullets.length < minFor(e)) soft.push(`${e.title}: ${e.bullets.length} bullet(s), locked by you`);
  }
  const preferred = { experience: cur.entries.filter((e) => e.section === "experience").map(preferredFor), projects: cur.entries.filter((e) => e.section === "projects").map(preferredFor) };
  for (const e of cur.entries) {
    if (e.section === "education" || e.locked) continue;
    const want = preferredFor(e), n = e.bullets.length;
    if (n > want) soft.push(`${e.title}: ${n} bullets kept (preference ${want}); each adds distinct value and the page has room`);
    else if (n < want && n >= minFor(e)) soft.push(`${e.title}: ${n} bullet(s) (preference ${want}); no distinct, valuable verified material fitted`);
  }
  const allBullets = cur.entries.flatMap((e) => e.bullets);
  let redundantPairs = 0;
  for (let a = 0; a < allBullets.length; a++) for (let b = a + 1; b < allBullets.length; b++) if (redundant(allBullets[a], allBullets[b])) redundantPairs++;
  const report: CompositionV2Report = {
    projectMode: proj.length ? mode : "none",
    experienceBullets: exp,
    projectBullets: proj,
    experienceShare: sum(exp) + sum(proj) ? Math.round((sum(exp) / (sum(exp) + sum(proj))) * 100) / 100 : 0,
    actions,
    violations,
    modelCalls: 0,
    version: COMPOSITION_V2_VERSION,
    template: { id: opts.template.id, version: opts.template.version },
    profile,
    preferred,
    soft,
    valueShown: Math.round(totalValue(cur) * 100) / 100,
    removed,
    redundantPairs,
  };
  return { resume: cur, measurement: m, report, changed: actions.length > 1 };
}
