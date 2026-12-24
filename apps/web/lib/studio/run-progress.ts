/**
 * Progress of a writing run (owner request, 2026-12-24). The worker reports the step it is really on; nothing is timed or
 * guessed except the "usually about" figure, which is the median of earlier runs. Pure: shared by the worker, the status
 * endpoint and the browser. Stored in workflow_runs.result while the run is active and replaced by its result at the end.
 */
export const RUN_STAGES = ["reading", "writing", "checking", "fitting"] as const;
export type RunStage = (typeof RUN_STAGES)[number];
export interface RunProgress { stage: RunStage; startedAt: string; typicalMs: number | null }
export type RunKind = "resume" | "letter" | "changes" | "resume_review" | "letter_review";
export interface LiveRun { id: string; kind: RunKind | null; status: string; createdAt: string; progress: RunProgress | null; error: string | null }

/** What a run writes, or null when it is not part of writing a document (exports, manual reviews, single paragraphs). */
export function runKind(task: string | null, payload: unknown): RunKind | null {
  const p = (payload ?? {}) as { operation?: unknown; kind?: unknown; auto?: unknown; trigger?: unknown };
  if (task === "cover_letter") return "letter";
  if (task === "tailor_resume") return p.operation === "fresh_generate" ? "resume" : "changes";
  if (task === "alignment" && p.auto && p.kind === "intel_review" && p.trigger === "fresh_generation") return "resume_review";
  if (task === "alignment" && p.auto && p.kind === "intel_letter_review" && p.trigger === "letter_generation") return "letter_review";
  return null;
}

export function readProgress(result: unknown): RunProgress | null {
  const p = (result as { progress?: Partial<RunProgress> } | null)?.progress;
  if (!p || !RUN_STAGES.includes(p.stage as RunStage) || typeof p.startedAt !== "string") return null;
  return { stage: p.stage as RunStage, startedAt: p.startedAt, typicalMs: typeof p.typicalMs === "number" ? p.typicalMs : null };
}

/** The same provider, reporting when a model call starts and when its answer arrives. */
export function reportingProvider<P extends { generate: (...args: never[]) => Promise<unknown> }>(provider: P, report: (s: RunStage) => void): P {
  const generate = async (...args: never[]) => {
    report("writing");
    try { return await provider.generate(...args); } finally { report("checking"); }
  };
  return Object.assign(Object.create(provider) as P, { generate });
}

const ACTIVE = new Set(["queued", "running"]);
const newest = (runs: LiveRun[], kinds: RunKind[]) => runs.filter((r) => r.kind && kinds.includes(r.kind)).sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0] ?? null;

export interface SceneState { phase: "queued" | RunStage | "reviewing" | "done" | "failed" | "cancelled"; main: LiveRun | null; current: LiveRun }

/** What the scene for one document shows, from the runs this page has seen; null when nothing was written while it was open. */
export function sceneState(runs: LiveRun[], doc: "resume" | "letter"): SceneState | null {
  const main = newest(runs, doc === "resume" ? ["resume", "changes"] : ["letter"]);
  const review = newest(runs, [doc === "resume" ? "resume_review" : "letter_review"]);
  if (main && ACTIVE.has(main.status)) return { phase: main.status === "queued" ? "queued" : main.progress?.stage ?? "reading", main, current: main };
  if (main && main.status !== "succeeded") return { phase: main.status === "cancelled" ? "cancelled" : "failed", main, current: main };
  if (review && ACTIVE.has(review.status) && (!main || review.createdAt >= main.createdAt)) return { phase: "reviewing", main, current: review };
  return main ? { phase: "done", main, current: main } : null;
}

/** How full the bar is. Steps set its range; within a model call it eases towards the end without ever reaching it. */
export function barFill(state: SceneState, elapsedMs: number): number {
  const eased = 1 - Math.exp((-1.8 * Math.max(0, elapsedMs)) / (state.current.progress?.typicalMs ?? 60_000));
  const share = state.main?.kind === "changes" ? 1 : 0.6;
  switch (state.phase) {
    case "queued": return 0.03;
    case "reading": return 0.08 * share;
    case "writing": return (0.1 + 0.72 * eased) * share;
    case "checking": return 0.88 * share;
    case "fitting": return 0.94 * share;
    case "reviewing": return 0.6 + 0.37 * eased;
    case "done": return 1;
    default: return 0;
  }
}
