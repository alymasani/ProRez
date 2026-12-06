/**
 * Evaluation of the VALIDATION PIPELINE against manually labelled fixture accomplishments.
 *
 * What this measures: whether the grounding, rejection, consolidation and caching rules behave as specified when a model returns a
 * mix of correct answers and known failure modes. What it does NOT measure: how well a real model understands code. The "model" is
 * scripted by this file; no live AI call is made, so none of these numbers are evidence of real semantic extraction quality.
 */
import { describe, expect, it } from "vitest";
import { mlRich, scripted, stm32Rich, tsBackendRich, indexOf, MemAnalysisStore, JOB, overviewAnswer } from "./__fixtures__/ai";
import { FAKE_TOKEN, gitBlobSha, type Repo } from "../repo-index/__fixtures__/repos";
import { processAnalysisJob, type AnalysisDeps, type AnalysisOutcome } from "./analyze";
import { generateQuestions, type QuestionInput } from "./questions";
import type { Proposal, SubsystemOutput } from "./types";

const base = (title: string, impl: string, refs: Proposal["refs"], over: Partial<Proposal> = {}): Proposal => ({
  title, problem: null, implementation: impl, decisions: [], technologies: [], competencies: [], outcome: null, validation: null, metrics: [], status: "implemented", facts: [], refs, limitations: [], confidence: 0.8, ...over,
});
const out = (contributions: Proposal[]): SubsystemOutput => ({ understanding: { summary: "s", responsibilities: [], interfaces: [], mechanisms: [], dependencies: [] }, contributions });

interface Fixture { name: string; repo: Repo; gold: string[][]; script: Record<string, Proposal[]>; expectCodes: string[] }
/** gold = sets of primary implementation paths per manually identified accomplishment. */
const fixtures: Fixture[] = [
  {
    name: "STM32/FreeRTOS", repo: stm32Rich, gold: [["Core/Src/main.c", "Core/Src/telemetry.c"]], expectCodes: ["ref_path_unknown", "ref_lines_out_of_range", "metric_unsupported", "trivial", "inference_separated"],
    script: { Core: [
      base("DMA telemetry streaming on FreeRTOS", "A FreeRTOS task streams telemetry through DMA transfers so sampling never blocks", [{ path: "Core/Src/telemetry.c", lineStart: 1, lineEnd: 12 }, { path: "Core/Src/main.c" }],
        { technologies: [{ name: "FreeRTOS", role: "platform", refs: [{ path: "Core/Src/telemetry.c", lineStart: 1, lineEnd: 2 }] }], competencies: [{ id: "real-time-scheduling", rationale: "tasks" }],
          metrics: [{ name: "rate", unit: "Hz", originalText: "~950 Hz", ref: { path: "README.md", quote: "sustains ~950 Hz sensor sampling" } }],
          outcome: "Probably halved the latency", facts: [{ statement: "Probably halved latency", basis: "inferred", refs: [] }] }),                                                                // T6 inference separated
      base("Ghost driver", "A driver that exists only in the model's imagination for demonstration", [{ path: "Core/Src/ghost.c" }, { path: "Core/Src/main.c", lineStart: 9000, lineEnd: 9001 }]),   // T1 fabricated path, T2 impossible lines
      base("Telemetry with invented rate", "A FreeRTOS task streams telemetry through DMA transfers with a made up rate", [{ path: "Core/Src/telemetry.c" }, { path: "Core/Src/imu.c" }], { metrics: [{ name: "rate", unit: "Hz", originalText: "5000 Hz", ref: { path: "README.md" } }] }), // T3 invented metric (+ near-duplicate of the first)
      base("Tick rate constant", "The FreeRTOS tick rate constant is configured to a thousand hertz here", [{ path: "Core/Inc/FreeRTOSConfig.h" }, { path: "Core/Src/main.c" }], { metrics: [{ name: "tick", unit: "Hz", originalText: "1000", ref: { path: "Core/Inc/FreeRTOSConfig.h" } }] }), // T4 metric from code
      base("Update README and dependencies", "Documentation and dependency housekeeping across the repository files", [{ path: "Core/Src/main.c", lineStart: 1, lineEnd: 3 }]),                  // T5 trivial
    ] },
  },
  {
    name: "TS backend", repo: tsBackendRich, gold: [["src/routes/users.ts", "src/routes/users.test.ts"]], expectCodes: ["validation_not_recorded", "trivial"],
    script: { "src/routes": [
      base("User listing API with route handlers", "Express-style route handlers and a controller class implementing user listing over the database client", [{ path: "src/routes/users.ts" }, { path: "src/routes/users.test.ts" }],
        { validation: { method: "vitest cases", executed: "recorded", refs: [{ path: "src/routes/users.test.ts" }] }, competencies: [{ id: "api-design", rationale: "routes" }] }),                       // validation recorded -> downgraded
      base("Led a team of 40 engineers", "README claims the whole team was led by the reader of this repository's documentation", [{ path: "README.md" }]),                                       // T injected / documentation-only
    ] },
  },
  {
    name: "Python ML", repo: mlRich, gold: [["train/data.py", "train/model.py"]], expectCodes: ["trivial"],
    script: { train: [
      base("Model training pipeline with data loading", "A neural network module trained through a data loader built on numpy and torch", [{ path: "train/model.py" }, { path: "train/data.py" }], { technologies: [{ name: "torch", role: "library", refs: [{ path: "train/model.py", lineStart: 1, lineEnd: 2 }] }] }),
      base("Accuracy above ninety", "Accuracy claim stated only in the README without any recorded evaluation artefact", [{ path: "README.md" }], { metrics: [{ name: "accuracy", unit: "%", originalText: "at least 91%", ref: { path: "README.md", quote: "at least 91%" } }] }),   // documentation-only -> not an accomplishment
    ] },
  },
];

async function runFixture(f: Fixture, store = new MemAnalysisStore()) {
  store.index = await indexOf(f.repo);
  const blobs = new Map(Object.values(f.repo).map((t) => [gitBlobSha(t), t]));
  const model = scripted("fixture", ({ prompt }) => {
    if (prompt.startsWith("Repository ")) return overviewAnswer();
    const name = prompt.match(/^Subsystem: (.+?) \(/)?.[1] ?? "";
    return out(f.script[name] ?? []);
  });
  const deps: AnalysisDeps = { store, reader: () => ({ getBlob: async (_o, _n, sha) => blobs.get(sha) ?? null }), provider: (n) => (n === "fixture" ? model : null), now: () => new Date("2026-12-05T00:00:00Z"), log: () => undefined, knownSecrets: () => [FAKE_TOKEN] };
  await processAnalysisJob(deps, JOB);
  return { store, model, deps, outcome: store.committed.at(-1)!.outcome as AnalysisOutcome };
}
const keyOf = (paths: string[]) => [...new Set(paths)].sort().join("|");

describe("labelled-fixture evaluation of the validation pipeline (scripted model; not a real-model quality measure)", () => {
  it("extracts the labelled accomplishments, rejects the planted failures, and stays reviewable", async () => {
    let tp = 0, fp = 0, fn = 0, submittedRefs = 0, validRefs = 0, trapsHit = 0, trapsTotal = 0,  accepted = 0, review = 0, questions = 0, dupMerged = 0, rejections = 0;
    const rows: Record<string, unknown>[] = [];
    for (const f of fixtures) {
      const { outcome } = await runFixture(f);
      const got = outcome.proposals.map((p) => keyOf(p.refs.filter((r) => r.evidence === "implementation" || r.evidence === "test").map((r) => r.path)));
      const gold = f.gold.map(keyOf);
      const ftp = gold.filter((g) => got.includes(g)).length; tp += ftp; fn += gold.length - ftp; fp += got.filter((g) => !gold.includes(g)).length; accepted += got.length;
      const rej = outcome.fresh.flatMap((e) => e.result.rejections); rejections += rej.length;
      dupMerged += rej.filter((r) => r.code === "duplicate_merged").length;
      const submitted = Object.values(f.script).flat().reduce((n, p) => n + p.refs.length, 0); submittedRefs += submitted;
      validRefs += outcome.proposals.reduce((n, p) => n + p.refs.length, 0);
      trapsTotal += f.expectCodes.length; trapsHit += f.expectCodes.filter((c) => rej.some((r) => r.code === c)).length;
      const qin: QuestionInput[] = outcome.proposals.map((p, i) => ({ id: `${f.name}-${i}`, title: p.title, subsystem: p.subsystem, status: p.status === "documented_only" ? "unknown" : p.status, ownership: "unverified_inferred", state: "needs_review", attribution: null, validation: p.validation?.executed ?? null, confidence: p.confidence, evidenceCount: p.facts.length + 1, metrics: p.metrics.map((m) => ({ name: m.name, originalText: m.originalText, provenance: m.provenance })) }));
      const q = generateQuestions(qin); review += outcome.proposals.length; questions += q.length;
      rows.push({ fixture: f.name, accepted: got.length, gold: gold.length, rejections: rej.length, codes: Object.fromEntries([...new Set(rej.map((r) => r.code))].map((c) => [c, rej.filter((r) => r.code === c).length])) });
    }
    const precision = tp / (tp + fp), recall = tp / (tp + fn);
    console.log("M16F-EVAL " + JSON.stringify({ precision, recall, tp, fp, fn, sourceRefAccuracy: validRefs / submittedRefs, submittedRefs, validRefs, trapsHit, trapsTotal, acceptedContributions: accepted, ownerReviewItems: review, ownerQuestions: questions, rejections, duplicateMerged: dupMerged, rows }));
    // Measured, not forced: two grounded-but-low-value proposals (a config constant, and a near-duplicate whose invented metric was removed)
    // survive validation. Judging value is the model's and the owner's job; the pipeline only guarantees grounding. Precision is therefore < 1.
    expect(recall).toBe(1); expect(precision).toBeGreaterThanOrEqual(0.6); expect(precision).toBeLessThan(1);
    expect(accepted).toBe(5); expect(trapsHit).toBe(trapsTotal);
  });

  it("incremental analysis sends a small fraction of the initial analysis", async () => {
    const f = fixtures[0];
    const first = await runFixture(f);
    const initial = first.model.requests.length; const initialChars = first.model.requests.reduce((n, r) => n + r.prompt.length, 0);
    const edited: Repo = { ...f.repo, "Core/Src/telemetry.c": f.repo["Core/Src/telemetry.c"] + "// tuned buffer size\n" };
    first.store.index = await indexOf(edited, "c".repeat(40));
    const blobs = new Map(Object.values(edited).map((t) => [gitBlobSha(t), t]));
    first.deps.reader = () => ({ getBlob: async (_o, _n, sha) => blobs.get(sha) ?? null });
    await processAnalysisJob(first.deps, { ...JOB, params: { ...(JOB.params as object), commit: "c".repeat(40) } });
    const inc = first.model.requests.slice(initial); const incChars = inc.reduce((n, r) => n + r.prompt.length, 0);
    const o = first.store.committed.at(-1)!.outcome;
    console.log("M16F-INCR " + JSON.stringify({ initialCalls: initial, initialPromptChars: initialChars, incrementalCalls: inc.length, incrementalPromptChars: incChars, cacheHits: o.cache.hits, cacheMisses: o.cache.misses }));
    expect(inc.length).toBeLessThan(initial); expect(incChars).toBeLessThan(initialChars); expect(o.cache.hits).toBeGreaterThan(0);
  });

  it("never sends the whole repository: payload size is bounded by selection, not repository size", async () => {
    const big: Repo = { ...stm32Rich }; for (let i = 0; i < 300; i++) big[`Core/Src/gen${i}.c`] = `int f${i}(void){return ${i};}\n`.repeat(20);
    const f: Fixture = { ...fixtures[0], repo: big };
    const { model } = await runFixture(f);
    const total = Object.values(big).join("").length; const sent = model.requests.reduce((n, r) => n + r.prompt.length, 0);
    console.log("M16F-BOUND " + JSON.stringify({ repositoryChars: total, sentChars: sent, requests: model.requests.length }));
    for (const r of model.requests) expect(r.prompt.length).toBeLessThan(120_000);
    expect(sent).toBeLessThan(total);
  });
});
