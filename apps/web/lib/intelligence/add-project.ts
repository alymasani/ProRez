/**
 * Uses leftover page space for another project (owner request, 2026-12-23) and for spare experience bullets (2026-12-24). Composition can only add bullets to
 * entries the writer chose; this step may add an entry. Model-free: verified master bullets, word for word, each
 * passing the fact guard, in the résumé's existing project format, and only when the rendered page still fits.
 */
import type { ResumeContent, ResumeEntry } from "../studio/content";
import { blocking, guardResume } from "../studio/facts";
import { entryFromExperience, sectionOfExperience, type Evidence } from "../studio/master";
import { BULLET_POLICY } from "./bullet-structure";
import { bulletValue, ENTRY_BOUNDS, redundant, type ValueContext } from "./composition-v2";

const MAX_PROJECTS = 3;
/** One-line projects are short, so a fourth may use space nothing else could. */
export const INLINE_PROJECT_LIMIT = 4;
const MAX_RENDERS = 10;
/** A two-line bullet is taller than the owner's 92.5-95% window: when nothing lands inside it, up to this is better than a gap. */
export const FILL_OVERSHOOT = 0.985;
/** Master notes such as "Unit tests with JUnit" are facts, not résumé bullets. */
const STARTS_WITH_VERB = /^(?:[A-Z][a-z]+(?:ed|ing)|Built|Led|Wrote|Ran|Won|Made|Taught)\b/;

export interface AddProjectOptions {
  evidence: Evidence;
  value: ValueContext;
  measure: (doc: ResumeContent) => Promise<{ pages: number; fill: number }>;
  score?: (doc: ResumeContent) => number;
  targetPages: number;
  maxFill: number;
  /** Project limit when every project shown has one bullet (default: the general limit). */
  inlineLimit?: number;
  /** Stop once the page is this full. */
  minFill?: number;
}
type Spare = { entryId: string; text: string; sources: string[]; compactText?: string };


export async function addProjects(input: ResumeContent, opts: AddProjectOptions): Promise<{ content: ResumeContent; added: string[] }> {
  let cur = input;
  const added: string[] = [];
  const baseBlocks = new Set(blocking(guardResume(input, opts.evidence)).map((i) => i.id));
  const safe = (d: ResumeContent) => !blocking(guardResume(d, opts.evidence)).some((i) => !baseBlocks.has(i.id));
  let renders = 0;
  let fill = opts.minFill === undefined ? 0 : (await opts.measure(input)).fill;

  for (;;) {
    if (fill >= (opts.minFill ?? Infinity)) break;
    const shown = cur.entries.filter((e) => e.section === "projects");
    const limit = shown.length && shown.every((e) => e.bullets.length === 1) ? opts.inlineLimit ?? MAX_PROJECTS : MAX_PROJECTS;
    if (shown.length >= limit) break;
    // One project format per résumé (owner rule): follow the projects already there; with none, prefer two bullets.
    const sizes = shown.length ? [shown.every((e) => e.bullets.length === 1) ? 1 : 2] : [2, 1];
    const used = new Set(cur.entries.map((e) => e.experienceId));
    const options: { doc: ResumeContent; title: string; gain: number; value: number; size: number }[] = [];
    const before = opts.score?.(cur) ?? 0;

    for (const x of opts.evidence.experiences) {
      if (used.has(x.id) || x.source === "project_builder" || sectionOfExperience(x) !== "projects") continue;
      const facts = x.accomplishments
        .filter((a) => !a.archived && a.verification === "verified" && a.text.length <= BULLET_POLICY.maxCandidateChars && STARTS_WITH_VERB.test(a.text))
        .map((a) => ({ a, v: bulletValue(a.text, opts.value) }))
        .sort((p, q) => q.v.value - p.v.value || p.a.position - q.a.position);
      // Space alone is not a reason: the project must touch something this job asks for.
      if (!facts.some((f) => f.v.jobHits > 0)) continue;
      for (const size of sizes) {
        let entry: ResumeEntry | null = entryFromExperience(x, []);
        let doc = cur;
        for (const f of facts) {
          if (!entry || entry.bullets.length >= size) break;
          const bullet = { id: `b-${f.a.id}`, text: f.a.text, sourceIds: [f.a.id], origin: "master" as const };
          if (cur.entries.some((e) => e.bullets.some((b) => redundant(b, bullet)))) continue;
          const next: ResumeEntry = { ...entry, bullets: [...entry.bullets, bullet] };
          const trial: ResumeContent = {
            ...cur, entries: [...cur.entries, next],
            sectionOrder: cur.sectionOrder.includes("projects") ? cur.sectionOrder : cur.sectionOrder.flatMap((s) => (s === "experience" ? [s, "projects" as const] : [s])),
          };
          if (!safe(trial)) continue;
          entry = next; doc = trial;
        }
        if (!entry || entry.bullets.length < size) continue;
        options.push({ doc, title: x.title, size, gain: (opts.score?.(doc) ?? 0) - before, value: entry.bullets.reduce((s, b) => s + bulletValue(b.text, opts.value).value, 0) / size });
      }
    }

    options.sort((a, b) => b.size - a.size || b.gain - a.gain || b.value - a.value);
    let placed = false;
    for (const o of options) {
      if (renders >= MAX_RENDERS) break;
      renders++;
      const m = await opts.measure(o.doc);
      if (m.pages > opts.targetPages || m.fill > opts.maxFill) continue;
      cur = o.doc; fill = m.fill; added.push(o.title); placed = true;
      break;
    }
    if (!placed) break;
  }
  return { content: cur, added };
}

/**
 * Puts the writer's own spare bullets (reserves, or bullets composition cut) back while the page has room. Composition
 * stops refilling at the lower fill bound, which left up to 15% of the page empty with good bullets unused.
 * The writer chose these for this job, so the most job-relevant go first but none needs a keyword match. At most the
 * owner's four bullets per entry; each must repeat nothing shown and pass the fact guard.
 */
export async function restoreExperienceBullets(
  input: ResumeContent,
  spare: readonly Spare[],
  opts: AddProjectOptions,
): Promise<{ content: ResumeContent; added: string[] }> {
  let cur = input;
  const added: string[] = [];
  const baseBlocks = new Set(blocking(guardResume(input, opts.evidence)).map((i) => i.id));
  const ordered = [...spare].sort((a, b) => bulletValue(b.text, opts.value).value - bulletValue(a.text, opts.value).value);
  let renders = 0;
  let fill = opts.minFill === undefined ? 0 : (await opts.measure(input)).fill;
  for (const [n, s] of ordered.entries()) {
    if (fill >= (opts.minFill ?? Infinity)) break;
    const entry = cur.entries.find((e) => e.experienceId === s.entryId);
    if (!entry || entry.section !== "experience" || entry.locked || entry.bullets.length >= ENTRY_BOUNDS.experience.max) continue;
    for (const text of [s.text, s.compactText]) {
      if (!text || renders >= MAX_RENDERS) continue;
      const bullet = { id: `restored-${n}`, text, sourceIds: s.sources.slice(0, 8), origin: "ai" as const };
      if (cur.entries.some((e) => e.bullets.some((b) => redundant(b, bullet)))) break;
      const trial: ResumeContent = { ...cur, entries: cur.entries.map((e) => (e === entry ? { ...e, bullets: [...e.bullets, bullet] } : e)) };
      if (blocking(guardResume(trial, opts.evidence)).some((i) => !baseBlocks.has(i.id))) continue;
      renders++;
      const m = await opts.measure(trial);
      if (m.pages > opts.targetPages || m.fill > opts.maxFill) continue;
      cur = trial; fill = m.fill; added.push(entry.title);
      break;
    }
  }
  return { content: cur, added };
}

/**
 * One-line projects become two-bullet projects, all of them or none (owner rule: the two formats never mix). The added
 * bullet comes from the writer's spares or the master record, and only from facts the résumé does not already use.
 */
export async function expandProjects(input: ResumeContent, spare: readonly Spare[], opts: AddProjectOptions): Promise<ResumeContent | null> {
  const projects = input.entries.filter((e) => e.section === "projects");
  if (!projects.length || projects.some((e) => e.locked || e.bullets.length !== 1)) return null;
  const baseBlocks = new Set(blocking(guardResume(input, opts.evidence)).map((i) => i.id));
  const used = new Set(input.entries.flatMap((e) => e.bullets.flatMap((b) => b.sourceIds)));
  let cur = input;
  for (const p of projects) {
    const facts = opts.evidence.experiences.find((x) => x.id === p.experienceId)?.accomplishments ?? [];
    const options = [
      ...spare.filter((s) => s.entryId === p.experienceId).map((s) => ({ text: s.text, sources: s.sources, origin: "ai" as const })),
      ...facts.filter((a) => !a.archived && a.verification === "verified" && a.text.length <= BULLET_POLICY.maxCandidateChars && STARTS_WITH_VERB.test(a.text))
        .map((a) => ({ text: a.text, sources: [a.id], origin: "master" as const })),
    ].filter((o) => o.sources.some((id) => !id.startsWith("exp:") && !used.has(id)))
      .sort((a, b) => bulletValue(b.text, opts.value).value - bulletValue(a.text, opts.value).value);
    let next: ResumeContent | null = null;
    for (const [n, o] of options.entries()) {
      const bullet = { id: `expanded-${p.experienceId}-${n}`, text: o.text, sourceIds: o.sources.slice(0, 8), origin: o.origin };
      if (cur.entries.some((e) => e.bullets.some((b) => redundant(b, bullet)))) continue;
      const trial: ResumeContent = { ...cur, entries: cur.entries.map((e) => (e.experienceId === p.experienceId ? { ...e, bullets: [...e.bullets, bullet] } : e)) };
      if (blocking(guardResume(trial, opts.evidence)).some((i) => !baseBlocks.has(i.id))) continue;
      next = trial;
      break;
    }
    if (!next) return null;
    cur = next;
  }
  const m = await opts.measure(cur);
  return m.pages <= opts.targetPages && m.fill <= opts.maxFill ? cur : null;
}

/**
 * Brings a page below `minFill` into the owner's range by choosing content, never by padding (0 model calls): two-bullet
 * projects if they all have the material, then another project, then spare experience bullets, then a fourth one-line
 * project. The second round may pass `maxFill` slightly, only when the first could not reach the range.
 */
export async function fillPage(input: ResumeContent, spare: readonly Spare[], opts: AddProjectOptions & { minFill: number }): Promise<{ content: ResumeContent; actions: string[] }> {
  const seen = new Map<string, Promise<{ pages: number; fill: number }>>();
  const measure = (d: ResumeContent) => {
    const key = JSON.stringify([d.sectionOrder, d.entries.map((e) => [e.experienceId, e.bullets.map((b) => b.text)])]);
    const known = seen.get(key) ?? opts.measure(d);
    seen.set(key, known);
    return known;
  };
  let cur = input;
  const actions: string[] = [];
  for (const maxFill of [opts.maxFill, Math.max(opts.maxFill, FILL_OVERSHOOT)]) {
    const m = await measure(cur);
    if (m.pages > opts.targetPages || m.fill >= opts.minFill) break;
    const o = { ...opts, measure, maxFill };
    const expanded = await expandProjects(cur, spare, o);
    if (expanded) { cur = expanded; actions.push("fit: projects switched to two bullets each (space was free)"); }
    const first = await addProjects(cur, o);
    const bullets = await restoreExperienceBullets(first.content, spare, o);
    const last = await addProjects(bullets.content, { ...o, inlineLimit: INLINE_PROJECT_LIMIT });
    cur = last.content;
    actions.push(...[...first.added, ...last.added].map((t) => `fit: added project ${t} (space was free)`), ...bullets.added.map((t) => `fit: restored bullet to ${t} (space was free)`));
  }
  return { content: cur, actions };
}
