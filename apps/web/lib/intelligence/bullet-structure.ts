/**
 * Direct V2.1 bullet structure policy (deterministic, 0 model calls).
 *
 * - Experience: every entry has 2–4 bullets.
 * - Projects: ONE mode for the whole section: "inline" (every project 1 bullet, rendered
 *   "Title: text" when compact projects are on) or "detailed" (every project 2–4 bullets). Never mixed.
 * - Experience comes first: trimming takes project bullets (then whole projects) before experience
 *   bullets; filling adds to experience before projects.
 * - Page fit comes from content selection only (bullets and entries), never from format changes.
 * - Nothing is invented: a short entry is raised only with a fact-guarded reserve bullet from the same
 *   generation call or the entry's own verified master accomplishment (verbatim, origin "master").
 *   When neither exists the entry is left as it is and reported as a violation, never padded.
 *
 * Owner-locked entries are never changed. Project Generator projects become ordinary project entries
 * once verified, so the same policy applies to them.
 */
import type { Bullet, ResumeContent, ResumeEntry } from "../studio/content";
import type { Evidence } from "../studio/master";
import { blocking, guardResume } from "../studio/facts";

export const BULLET_POLICY = {
  experience: { min: 2, max: 4 },
  detailedProject: { min: 2, max: 4 },
  inlineProject: { min: 1, max: 1 },
  /** Longer master text would wrap past ~3 lines: not used to raise an entry. */
  maxCandidateChars: 320,
} as const;

export type ProjectMode = "inline" | "detailed" | "none";

export interface StructureCandidate {
  entryId: string;
  text: string;
  sources: string[];
  /** Lower is better. Reserves keep their model priority (1..10); master accomplishments rank after them. */
  priority: number;
  origin: "ai" | "master";
  compactText?: string;
}

export interface StructureReport {
  projectMode: ProjectMode;
  experienceBullets: number[];
  projectBullets: number[];
  /** Share of experience+project bullets that sit in experience (the adaptive weighting actually chosen). */
  experienceShare: number;
  actions: string[];
  /** Policy breaks left in place because no verified material exists (never padded). */
  violations: string[];
  modelCalls: 0;
}

export interface Measured { pages: number; fill: number }

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

export function bounds(e: ResumeEntry, mode: ProjectMode): { min: number; max: number } {
  if (e.section === "experience") return BULLET_POLICY.experience;
  if (e.section === "projects") return mode === "inline" ? BULLET_POLICY.inlineProject : BULLET_POLICY.detailedProject;
  return { min: 0, max: 12 };
}

/** Verified master accomplishments of the shown entries that the résumé does not cite yet. */
export function masterCandidates(content: ResumeContent, evidence: Evidence, rank?: (accomplishmentId: string) => number): StructureCandidate[] {
  const shown = new Set(content.entries.filter((e) => e.section !== "education").map((e) => e.experienceId));
  const cited = new Set(content.entries.flatMap((e) => e.bullets.flatMap((b) => b.sourceIds)));
  const out: StructureCandidate[] = [];
  for (const x of evidence.experiences) {
    if (!shown.has(x.id)) continue;
    x.accomplishments.forEach((a, i) => {
      if (a.archived || a.verification !== "verified" || cited.has(a.id)) return;
      const text = a.text.trim();
      if (text.length < 20 || text.length > BULLET_POLICY.maxCandidateChars) return;
      out.push({ entryId: x.id, text, sources: [a.id], priority: 100 + (rank ? rank(a.id) : i), origin: "master" });
    });
  }
  return out;
}

/**
 * Keeps only candidates that pass the fact guard where they would be placed (2026-12-13: a verified master
 * accomplishment whose verb overstates the recorded involvement, e.g. "Analyzed" for "implemented", was added to
 * reach a minimum and blocked the document). Same per-bullet check the writer's reserves already get. Model-free.
 */
export function guardedCandidates(content: ResumeContent, candidates: StructureCandidate[], evidence: Evidence): StructureCandidate[] {
  const base = new Set(blocking(guardResume(content, evidence)).map((i) => i.id));
  return candidates.filter((c, n) => {
    const trial = structuredClone(content);
    const entry = trial.entries.find((e) => e.experienceId === c.entryId);
    if (!entry) return false;
    entry.bullets.push({ id: `cand-check-${n}`, text: c.text, sourceIds: c.sources, origin: c.origin });
    return !blocking(guardResume(trial, evidence)).some((i) => !base.has(i.id));
  });
}

export class Pool {
  private used = new Set<string>();
  private texts: Set<string>;
  constructor(private readonly items: StructureCandidate[], content: ResumeContent) {
    this.items = [...items].sort((a, b) => a.priority - b.priority);
    for (const e of content.entries) for (const b of e.bullets) for (const s of b.sourceIds) this.used.add(s);
    this.texts = new Set(content.entries.flatMap((e) => e.bullets.map((b) => norm(b.text))));
  }
  /** Best unused candidate for the entry (its sources not all already shown, text not a duplicate). */
  peek(entryId: string, skip = new Set<StructureCandidate>()): StructureCandidate | null {
    return this.items.find((c) => c.entryId === entryId && !skip.has(c) && !c.sources.every((s) => this.used.has(s)) && !this.texts.has(norm(c.text))) ?? null;
  }
  take(c: StructureCandidate, text = c.text) {
    for (const s of c.sources) this.used.add(s);
    this.texts.add(norm(text));
  }
  count(entryId: string): number {
    const skip = new Set<StructureCandidate>();
    let n = 0;
    for (let c = this.peek(entryId, skip); c; c = this.peek(entryId, skip)) { skip.add(c); n++; }
    return n;
  }
}

let seq = 0;
const bulletOf = (c: StructureCandidate, text = c.text): Bullet => ({ id: `st-${(++seq).toString(36)}`, text, sourceIds: c.sources.slice(0, 8), origin: c.origin });

function mixedMode(projects: ResumeEntry[], pool: Pool): Exclude<ProjectMode, "none"> {
  const singles = projects.filter((p) => p.bullets.length < 2);
  const multis = projects.filter((p) => p.bullets.length >= 2);
  if (!multis.length) return "inline";
  if (!singles.length) return "detailed";
  // A locked multi-bullet project cannot be shortened; a locked single cannot be raised.
  if (multis.some((p) => p.locked)) return "detailed";
  if (singles.some((p) => p.locked)) return "inline";
  // Detailed keeps every project's technology line and depth; use it only when each single can be raised with verified material.
  return singles.every((p) => pool.count(p.experienceId) >= 2 - p.bullets.length) ? "detailed" : "inline";
}

/** Brings every entry within its bounds and makes the Projects section one mode. Pure: returns a new document. */
export function normalizeStructure(input: ResumeContent, candidates: readonly StructureCandidate[]): { content: ResumeContent; mode: ProjectMode; actions: string[]; violations: string[]; pool: Pool } {
  const content: ResumeContent = structuredClone(input);
  const pool = new Pool([...candidates], content);
  const actions: string[] = [];
  const violations: string[] = [];
  const projects = content.entries.filter((e) => e.section === "projects");
  const mode: ProjectMode = projects.length ? mixedMode(projects, pool) : "none";

  for (const e of content.entries) {
    if (e.section === "education") continue;
    const { min, max } = bounds(e, mode);
    if (e.locked) {
      if (e.bullets.length < min || e.bullets.length > max) violations.push(`${e.title}: ${e.bullets.length} bullet(s), locked by you`);
      continue;
    }
    while (e.bullets.length > max) {
      const i = e.bullets.map((b) => !b.locked).lastIndexOf(true);
      if (i < 0) break;
      const [gone] = e.bullets.splice(i, 1);
      actions.push(`${e.title}: removed bullet ${i + 1} (${e.section === "projects" && mode === "inline" ? "inline project mode" : `max ${max}`}): "${gone.text.slice(0, 60)}"`);
    }
    while (e.bullets.length < min) {
      const c = pool.peek(e.experienceId);
      if (!c) break;
      pool.take(c);
      e.bullets.push(bulletOf(c));
      actions.push(`${e.title}: added ${c.origin === "ai" ? "reserve" : "verified master"} bullet to reach ${min}`);
    }
    if (e.bullets.length < min) violations.push(`${e.title}: ${e.bullets.length} bullet(s); no further verified material for this entry`);
    if (e.bullets.length > max) violations.push(`${e.title}: ${e.bullets.length} bullet(s), locked bullets exceed ${max}`);
  }
  return { content, mode, actions, violations, pool };
}

export function structureStats(c: ResumeContent, mode: ProjectMode, actions: string[], violations: string[]): StructureReport {
  const exp = c.entries.filter((e) => e.section === "experience").map((e) => e.bullets.length);
  const proj = c.entries.filter((e) => e.section === "projects").map((e) => e.bullets.length);
  const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);
  const total = sum(exp) + sum(proj);
  return { projectMode: proj.length ? mode : "none", experienceBullets: exp, projectBullets: proj, experienceShare: total ? Math.round((sum(exp) / total) * 100) / 100 : 0, actions, violations, modelCalls: 0 };
}

/** The single policy check used by tests and benchmarks. */
export function structureViolations(c: ResumeContent): string[] {
  const out: string[] = [];
  for (const e of c.entries.filter((x) => x.section === "experience")) {
    if (e.bullets.length < 2 || e.bullets.length > 4) out.push(`experience "${e.title}" has ${e.bullets.length} bullet(s)`);
  }
  const proj = c.entries.filter((x) => x.section === "projects").map((e) => e.bullets.length);
  if (proj.length) {
    const inline = proj.every((n) => n === 1), detailed = proj.every((n) => n >= 2 && n <= 4);
    if (!inline && !detailed) out.push(`projects mix formats (${proj.join(", ")} bullets)`);
  }
  return out;
}

/**
 * Normalizes, then fits the page by content selection with the measured renderer (0 model calls):
 * overflow cuts project bullets above their minimum, then 4th experience bullets, then switches detailed
 * projects to inline, then whole projects (last first), then experience bullets above 2 — or, given a
 * qualification scorer, whichever of those cuts keeps the most job coverage; underfill adds candidates to experience first, then to detailed projects, never past 4.
 */
export async function fitStructure(
  input: ResumeContent,
  candidates: readonly StructureCandidate[],
  measure: (doc: ResumeContent) => Promise<Measured> | Measured,
  /** fillOrigins: which candidates may fill free space (default reserves only; master text only ever raises an entry to its minimum). */
  opts: { targetPages: number; minFill: number; maxFill: number; maxSteps?: number; fillOrigins?: readonly StructureCandidate["origin"][]; /** Deterministic job-coverage score (higher is better) used to choose between cuts. */ score?: (doc: ResumeContent) => number },
): Promise<{ resume: ResumeContent; measurement: Measured; report: StructureReport; changed: boolean }> {
  const n = normalizeStructure(input, candidates);
  let cur = n.content;
  const { pool } = n;
  let mode = n.mode;
  const actions = [...n.actions];
  let m = await measure(cur);
  let steps = 0;
  const maxSteps = opts.maxSteps ?? 10;
  const unlocked = (e: ResumeEntry) => !e.locked;
  const lastFree = (e: ResumeEntry) => e.bullets.map((b) => !b.locked).lastIndexOf(true);

  // Overflow: candidate cuts in policy order (project bullets, 4th experience bullets, detailed→inline,
  // whole projects, experience bullets above 2). With a qualification scorer the cut that keeps the most
  // job coverage wins (ties keep policy order); without one the first cut is taken.
  while (m.pages > opts.targetPages && steps < maxSteps) {
    steps++;
    const options: { label: string; doc: ResumeContent; mode: ProjectMode }[] = [];
    const cutBullet = (id: string, label: string) => {
      const doc: ResumeContent = structuredClone(cur);
      const e = doc.entries.find((x) => x.experienceId === id)!;
      const [gone] = e.bullets.splice(lastFree(e), 1);
      options.push({ label: `${label} ${e.title}: "${gone.text.slice(0, 50)}"`, doc, mode });
    };
    const projects = cur.entries.filter((e) => e.section === "projects" && unlocked(e));
    const experience = cur.entries.filter((e) => e.section === "experience" && unlocked(e));
    const over = (e: ResumeEntry, floor = bounds(e, mode).min) => e.bullets.length > floor && lastFree(e) >= 0;
    const most = (xs: ResumeEntry[]) => [...xs].sort((x, y) => y.bullets.length - x.bullets.length);
    for (const e of most(projects.filter((x) => over(x)))) cutBullet(e.experienceId, "fit: removed a bullet from project");
    for (const e of most(experience.filter((x) => over(x, 3)))) cutBullet(e.experienceId, "fit: removed a bullet from");
    if (mode === "detailed" && projects.length && projects.length === cur.entries.filter((e) => e.section === "projects").length) {
      const doc: ResumeContent = structuredClone(cur);
      for (const e of doc.entries) if (e.section === "projects") e.bullets = e.bullets.slice(0, 1);
      options.push({ label: "fit: projects switched to inline mode (one bullet each)", doc, mode: "inline" });
    }
    for (const e of [...projects].reverse()) {
      const doc: ResumeContent = structuredClone(cur);
      doc.entries = doc.entries.filter((x) => x.experienceId !== e.experienceId);
      if (!doc.entries.some((x) => x.section === "projects")) doc.sectionOrder = doc.sectionOrder.filter((sec) => sec !== "projects");
      options.push({ label: `fit: removed project ${e.title}`, doc, mode });
    }
    for (const e of most(experience.filter((x) => over(x)))) cutBullet(e.experienceId, "fit: removed a bullet from");
    if (!options.length) break;
    let pick = options[0];
    if (opts.score) {
      let best = -Infinity;
      for (const o of options) { const sc = opts.score(o.doc); if (sc > best) { best = sc; pick = o; } }
    }
    cur = pick.doc;
    mode = pick.mode;
    actions.push(pick.label);
    m = await measure(cur);
  }

  if (m.pages <= opts.targetPages && m.fill < opts.minFill) {
    const order = cur.entries.filter((e) => unlocked(e) && (e.section === "experience" || (e.section === "projects" && mode === "detailed")));
    let added = true;
    while (added && m.fill < opts.minFill && steps < maxSteps) {
      added = false;
      for (const e of order.sort((a, b) => (a.section === b.section ? 0 : a.section === "experience" ? -1 : 1))) {
        if (m.fill >= opts.minFill || steps >= maxSteps) break;
        const live = cur.entries.find((x) => x.experienceId === e.experienceId)!;
        if (live.bullets.length >= bounds(live, mode).max) continue;
        const skip = new Set<StructureCandidate>();
        for (let c = pool.peek(e.experienceId, skip); c; c = pool.peek(e.experienceId, skip)) {
          skip.add(c);
          if (!(opts.fillOrigins ?? ["ai"]).includes(c.origin)) continue;
          steps++;
          let placed = false;
          for (const text of [c.text, c.compactText].filter((t): t is string => !!t)) {
            const trial: ResumeContent = structuredClone(cur);
            trial.entries.find((x) => x.experienceId === e.experienceId)!.bullets.push(bulletOf(c, text));
            const tm = await measure(trial);
            if (tm.pages <= opts.targetPages && tm.fill <= opts.maxFill) {
              pool.take(c, text);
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

  // What still breaks the policy after fitting (no verified material left), plus entries you locked.
  const violations = [...new Set([...structureViolations(cur), ...n.violations.filter((v) => v.endsWith("locked by you"))])];
  const report = structureStats(cur, mode, actions, violations);
  return { resume: cur, measurement: m, report, changed: actions.length > 0 };
}
