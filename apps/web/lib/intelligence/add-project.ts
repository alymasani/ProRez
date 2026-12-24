/**
 * Uses leftover page space for another project (owner request, 2026-12-23). Composition can only add bullets to
 * entries the writer chose; this step may add an entry. Model-free: verified master bullets, word for word, each
 * passing the fact guard, in the résumé's existing project format, and only when the rendered page still fits.
 */
import type { ResumeContent, ResumeEntry } from "../studio/content";
import { blocking, guardResume } from "../studio/facts";
import { entryFromExperience, sectionOfExperience, type Evidence } from "../studio/master";
import { BULLET_POLICY } from "./bullet-structure";
import { bulletValue, redundant, type ValueContext } from "./composition-v2";

const MAX_PROJECTS = 3;
const MAX_RENDERS = 10;
/** A whole project may use the last lines that bullet filling leaves white; the page count is measured either way. */
export const PROJECT_MAX_FILL = 0.985;
/** Master notes such as "Unit tests with JUnit" are facts, not résumé bullets. */
const STARTS_WITH_VERB = /^(?:[A-Z][a-z]+(?:ed|ing)|Built|Led|Wrote|Ran|Won|Made|Taught)\b/;

export interface AddProjectOptions {
  evidence: Evidence;
  value: ValueContext;
  measure: (doc: ResumeContent) => Promise<{ pages: number; fill: number }>;
  score?: (doc: ResumeContent) => number;
  targetPages: number;
  maxFill: number;
}

export async function addProjects(input: ResumeContent, opts: AddProjectOptions): Promise<{ content: ResumeContent; added: string[] }> {
  let cur = input;
  const added: string[] = [];
  const baseBlocks = new Set(blocking(guardResume(input, opts.evidence)).map((i) => i.id));
  const safe = (d: ResumeContent) => !blocking(guardResume(d, opts.evidence)).some((i) => !baseBlocks.has(i.id));
  let renders = 0;

  for (;;) {
    const shown = cur.entries.filter((e) => e.section === "projects");
    if (shown.length >= MAX_PROJECTS) break;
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
      cur = o.doc; added.push(o.title); placed = true;
      break;
    }
    if (!placed) break;
  }
  return { content: cur, added };
}
