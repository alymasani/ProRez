import { describe, expect, it } from "vitest";
import { barFill, readProgress, reportingProvider, runKind, sceneState, type LiveRun, type RunStage } from "./run-progress";

const run = (over: Partial<LiveRun>): LiveRun => ({ id: "r", kind: "resume", status: "running", createdAt: "2026-01-01T00:00:00Z", progress: null, error: null, ...over });

describe("writing progress", () => {
  it("covers writing a document and its automatic review, not manual reviews or exports", () => {
    expect(runKind("tailor_resume", { operation: "fresh_generate" })).toBe("resume");
    expect(runKind("tailor_resume", { baseVersionId: "x" })).toBe("changes");
    expect(runKind("cover_letter", {})).toBe("letter");
    expect(runKind("alignment", { kind: "intel_review", auto: true, trigger: "fresh_generation" })).toBe("resume_review");
    expect(runKind("alignment", { kind: "intel_review" })).toBeNull();
    expect(runKind("export", null)).toBeNull();
  });
  it("follows one document from queue to review to ready", () => {
    const review = run({ id: "v", kind: "resume_review", createdAt: "2026-01-01T00:01:00Z" });
    expect(sceneState([], "resume")).toBeNull();
    expect(sceneState([run({ status: "queued" })], "resume")?.phase).toBe("queued");
    expect(sceneState([run({ progress: { stage: "fitting", startedAt: "2026-01-01T00:00:00Z", typicalMs: null } })], "resume")?.phase).toBe("fitting");
    expect(sceneState([run({ status: "succeeded" }), review], "resume")).toMatchObject({ phase: "reviewing", current: { id: "v" } });
    expect(sceneState([run({ status: "succeeded" }), { ...review, status: "failed" }], "resume")?.phase).toBe("done");
    expect(sceneState([run({ status: "failed" })], "resume")?.phase).toBe("failed");
    expect(sceneState([run({})], "letter")).toBeNull();
    // A new run replaces the last one's review.
    expect(sceneState([run({ status: "succeeded" }), review, run({ id: "2", status: "queued", createdAt: "2026-01-01T00:02:00Z" })], "resume")).toMatchObject({ phase: "queued", main: { id: "2" } });
  });
  it("only moves the bar forward, and never fills it before the run ends", () => {
    const at = (stage: RunStage, ms: number) => barFill(sceneState([run({ progress: { stage, startedAt: "x", typicalMs: 45_000 } })], "resume")!, ms);
    const review = (ms: number) => barFill(sceneState([run({ status: "succeeded" }), run({ kind: "resume_review" })], "resume")!, ms);
    const path = [at("reading", 0), at("writing", 0), at("writing", 45_000), at("writing", 9e6), at("checking", 9e6), at("fitting", 9e6), review(0), review(9e6)];
    expect(path).toEqual([...path].sort((a, b) => a - b));
    expect(path.at(-1)).toBeLessThan(1);
  });
  it("reports around each model call, also when it throws, and keeps the provider intact", async () => {
    const seen: string[] = [];
    const provider = { name: "codex", generate: async (x: string) => { seen.push(x); if (x === "bad") throw new Error("no"); return x; } };
    const wrapped = reportingProvider(provider, (s) => seen.push(s));
    expect(wrapped.name).toBe("codex");
    expect(await wrapped.generate("ok")).toBe("ok");
    await expect(wrapped.generate("bad")).rejects.toThrow("no");
    expect(seen).toEqual(["writing", "ok", "checking", "writing", "bad", "checking"]);
  });
  it("ignores a finished run's result", () => {
    expect(readProgress({ proposal: {} })).toBeNull();
    expect(readProgress({ progress: { stage: "nope", startedAt: "x" } })).toBeNull();
  });
});
