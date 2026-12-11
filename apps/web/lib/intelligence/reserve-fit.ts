/**
 * M18D.4 — Primary & Reserve Accomplishments with Deterministic Measured Page Fitting.
 *
 * Allows Direct V2.1 to return a bounded pool of verified reserve accomplishments
 * in the SAME generation call, then uses the existing Chromium measurement interface
 * to add, compact, or trim bullets deterministically with ZERO extra model calls.
 */
import { z } from "zod";
import type { ResumeContent } from "../studio/content";

export const reserveBulletSchema = z.object({
  entryId: z.string().min(1).max(60).describe("Target experienceId or entry id"),
  text: z.string().min(10).max(550).describe("Fact-guarded reserve accomplishment"),
  sources: z.array(z.string().min(1).max(40)).min(1).max(10),
  priority: z.number().int().min(1).max(10).describe("1 = highest priority reserve"),
  compactText: z.string().min(10).max(260).optional().describe("Optional shorter single-line wording"),
});

export type ReserveBullet = z.infer<typeof reserveBulletSchema>;

export interface PageMeasurement {
  pages: number;
  /** Usable page height utilization (0-1+). */
  fill: number;
}

export interface ReserveFitResult {
  resume: ResumeContent;
  measurement: PageMeasurement;
  actions: string[];
  modelCalls: 0;
}

const cloneResume = (r: ResumeContent): ResumeContent => structuredClone(r);

/**
 * Deterministically fits `resume` to `targetPages` and `[minFill, maxFill]` using
 * pre-validated reserve bullets and the existing `measure()` function (0 model calls).
 * Never alters locked entries/bullets and never inserts filler when reserves run out.
 */
export async function fitWithReserves(
  initial: ResumeContent,
  reserves: readonly ReserveBullet[],
  measure: (doc: ResumeContent) => Promise<PageMeasurement> | PageMeasurement,
  opts: { targetPages?: number; minFill?: number; maxFill?: number; maxSteps?: number } = {},
): Promise<ReserveFitResult> {
  const targetPages = opts.targetPages ?? initial.pageLimit;
  const minFill = opts.minFill ?? 0.88;
  const maxFill = opts.maxFill ?? 0.97;
  const maxSteps = opts.maxSteps ?? 6;

  let current = cloneResume(initial);
  let m = await measure(current);
  const actions: string[] = [];

  // 1. Overflow recovery: trim lowest-priority (last) non-locked bullet from the entry with the most bullets.
  let steps = 0;
  while (m.pages > targetPages && steps < maxSteps) {
    steps++;
    const candidates = current.entries
      .filter((e) => !e.locked && e.bullets.length > 1)
      .sort((a, b) => b.bullets.length - a.bullets.length);
    const target = candidates.find((e) => !e.bullets[e.bullets.length - 1]?.locked);
    if (!target) break;
    const removed = target.bullets.pop()!;
    const nextM = await measure(current);
    actions.push(`trimmed overflow bullet from ${target.title} (${removed.sourceIds.join(",")})`);
    m = nextM;
  }

  // 2. Underfill recovery: add highest-priority verified reserve bullets only while staying within targetPages & maxFill.
  const orderedReserves = [...reserves].sort((a, b) => a.priority - b.priority);
  const usedSources = new Set(current.entries.flatMap((e) => e.bullets.flatMap((b) => b.sourceIds)));
  for (const r of orderedReserves) {
    if (m.pages >= targetPages && m.fill >= minFill) break;
    if (steps >= maxSteps) break;
    if (r.sources.every((s) => usedSources.has(s))) continue;
    const entry = current.entries.find((e) => e.experienceId === r.entryId && !e.locked);
    if (!entry) continue;
    steps++;
    const trial = cloneResume(current);
    const trialEntry = trial.entries.find((e) => e.experienceId === entry.experienceId)!;
    trialEntry.bullets.push({
      id: `reserve-${steps}`,
      text: r.text,
      sourceIds: [...r.sources],
      origin: "ai",
    });
    const trialM = await measure(trial);
    if (trialM.pages <= targetPages && trialM.fill <= maxFill) {
      current = trial;
      m = trialM;
      for (const s of r.sources) usedSources.add(s);
      actions.push(`added reserve bullet to ${entry.title} (priority ${r.priority}, fill ${m.fill.toFixed(2)})`);
    } else if (r.compactText) {
      const compactTrial = cloneResume(current);
      const compactEntry = compactTrial.entries.find((e) => e.experienceId === entry.experienceId)!;
      compactEntry.bullets.push({
        id: `reserve-${steps}-compact`,
        text: r.compactText,
        sourceIds: [...r.sources],
        origin: "ai",
      });
      const compactM = await measure(compactTrial);
      if (compactM.pages <= targetPages && compactM.fill <= maxFill) {
        current = compactTrial;
        m = compactM;
        for (const s of r.sources) usedSources.add(s);
        actions.push(`added compact reserve bullet to ${entry.title} (priority ${r.priority}, fill ${m.fill.toFixed(2)})`);
      }
    }
  }

  return { resume: current, measurement: m, actions, modelCalls: 0 };
}
