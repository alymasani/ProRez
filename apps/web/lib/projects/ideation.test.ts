import { describe, expect, it } from "vitest";
import { defaultWeights } from "../recommend/engine";
import { skillCatalog } from "../skills/catalog";
import { ARCHETYPES } from "./archetypes";
import { buildGapReport } from "./gap";
import { archetypeBlueprint, archetypeToProposal, localProposals, noveltyCheck, scoreProposal, validateBlueprint } from "./ideation";
import { buildConstraintsSchema } from "./schemas";

const claim = (skillId: string) => ({ id: skillId, skillId, verification: "user_confirmed", interest: 2, learningGoal: false, evidence: [{ id: `${skillId}-e`, experienceId: "x", text: skillId }] });
const confirmed = ["python", "c", "cpp", "stm32", "freertos", "kalman", "sensor-fusion", "embedded", "spi", "flask", "power-automate", "react", "java"];
const networkingJob = {
  title: "Backend Developer Co-op", company: "Acme", summary: "", jobType: "co_op", experienceRequirement: null, responsibilities: [],
  locations: [{ city: "Calgary", province: "AB", arrangement: "hybrid", arrangementStated: true }], qualifications: [],
  description: "Requirements:\nStrong networking fundamentals and TCP/IP are required.\nExperience with Go and concurrency required.\nMust know Docker.\nPreferred: Kubernetes.",
};
const report = buildGapReport({
  jobId: "job-n", jobVersion: 1, job: networkingJob, profileVersion: 1, experienceCount: 10,
  profile: { claims: confirmed.map(claim), careerLevel: "early_career", roles: [], workAuthorized: true, clearance: false, weights: defaultWeights },
  skills: confirmed.map((s) => ({ skillId: s, verification: "user_confirmed", interest: 2, learningGoal: false })),
});
const profile = { confirmed: new Set(confirmed) };
const existing = [
  { title: "SOAR flight software", technologies: ["C++", "STM32H7", "FreeRTOS", "SPI"], text: "Unscented Kalman Filter apogee prediction sensor calibration embedded drivers" },
  { title: "ParaGuardian", technologies: ["STM32H7", "FreeRTOS", "Sensor fusion"], text: "embedded sensor acquisition pipeline IMU barometer" },
];
const c = buildConstraintsSchema.parse({});

describe("5B proposals", () => {
  it("archetype skills all exist in the catalogue", () => {
    const ids = new Set<string>(skillCatalog.map((s) => s.id));
    for (const a of ARCHETYPES) {
      for (const s of a.skills) expect(ids.has(s.id), `${a.id}:${s.id}`).toBe(true);
      for (const m of a.milestones) for (const s of m.skills) expect(ids.has(s), `${a.id}/${m.key}:${s}`).toBe(true);
    }
  });

  it("generates the requested number of distinct proposals that reference real requirement IDs", () => {
    const out = localProposals(report, profile, existing, c, "advanced");
    expect(out).toHaveLength(3);
    expect(new Set(out.map((o) => o.proposal.archetypeId)).size).toBe(3);
    const reqIds = new Set(report.requirements.map((r) => r.id));
    for (const o of out) {
      expect(o.proposal.targetRequirementIds.length).toBeGreaterThan(0);
      for (const id of o.proposal.targetRequirementIds) expect(reqIds.has(id)).toBe(true);
    }
    // A networking/Go job ranks a networking or distributed-systems project first, not the embedded HIL project.
    expect(["raft-kv", "packet-analyzer", "k8s-operator", "api-gateway"]).toContain(out[0].proposal.archetypeId);
    expect(out.map((o) => o.proposal.archetypeId)).not.toContain("hil-harness");
  });

  it("penalises near-duplicates of existing work unless the owner allows reuse", () => {
    const hil = ARCHETYPES.find((a) => a.id === "hil-harness")!;
    const prefer = scoreProposal(hil, report, profile, existing, c, "advanced");
    const reuse = scoreProposal(hil, report, profile, existing, buildConstraintsSchema.parse({ novelty: "allow_reuse" }), "advanced");
    expect(prefer.explanation.alreadyDemonstratedShare).toBeGreaterThan(0.3);
    expect(reuse.scores.differentiation).toBeGreaterThan(prefer.scores.differentiation);
    expect(noveltyCheck({ title: "Kalman filter flight software for STM32", newTechnologies: ["FreeRTOS"], challenges: ["sensor calibration"], techIds: ["stm32"] }, existing).nearDuplicate).toBe(true);
  });

  it("feasibility and constraints change the ranking; weights are configurable; scores are not probabilities", () => {
    const raft = ARCHETYPES.find((a) => a.id === "raft-kv")!;
    const base = scoreProposal(raft, report, profile, existing, c, "advanced");
    const avoid = scoreProposal(raft, report, profile, existing, buildConstraintsSchema.parse({ avoidTechnologies: ["Go"] }), "advanced");
    expect(avoid.scores.feasibility).toBeLessThan(base.scores.feasibility);
    expect(avoid.feasibility.issues.join(" ")).toMatch(/avoid/);
    const depthOnly = scoreProposal(raft, report, profile, existing, buildConstraintsSchema.parse({ weights: { jobRelevance: 0, gapCoverage: 0, engineeringDepth: 100, differentiation: 0, feasibility: 0, learningValue: 0 } }), "advanced");
    expect(depthOnly.total).toBeCloseTo(raft.depth * 100, 0);
    expect(base.total).toBeLessThanOrEqual(100);
  });
});

describe("planner robustness (live-test regressions)", () => {
  it("never proposes a project that touches no job requirement, even to fill the count", () => {
    const narrow = buildGapReport({
      jobId: "job-x", jobVersion: 1, profileVersion: 1, experienceCount: 0,
      job: { ...networkingJob, description: "Requirements:\nKubernetes experience is required." },
      profile: { claims: [], careerLevel: "early_career", roles: [], workAuthorized: true, clearance: false, weights: defaultWeights },
      skills: [],
    });
    const out = localProposals(narrow, { confirmed: new Set() }, [], buildConstraintsSchema.parse({ proposalCount: 5 }), "advanced");
    expect(out.length).toBeGreaterThan(0);
    expect(out.length).toBeLessThan(5);
    for (const o of out) expect(o.proposal.targetRequirementIds.length).toBeGreaterThan(0);
  });

  it("flags multi-runtime blueprints that the single-runtime sandbox cannot build", async () => {
    const { sandboxCompatibility } = await import("./ideation");
    const a = ARCHETYPES.find((x) => x.id === "model-serving")!;
    const b = archetypeBlueprint(a, archetypeToProposal(a, report, profile, "advanced"), report, "advanced");
    expect(sandboxCompatibility(b)).toEqual([]);
    const mixed = { ...b, stack: [...b.stack, { technology: "Java 17", purpose: "Spark listener" }, { technology: "Gradle 8.x", purpose: "build" }] };
    expect(sandboxCompatibility(mixed).join(" ")).toMatch(/python sandbox: the stack needs JDK\/JVM/);
    expect(validateBlueprint(mixed).warnings.join(" ")).toMatch(/Not executable/);
    for (const x of ARCHETYPES) expect(sandboxCompatibility(archetypeBlueprint(x, archetypeToProposal(x, report, profile, "advanced"), report, "advanced")), x.id).toEqual([]);
  });

  it("penalises infrastructure the offline sandbox cannot run", async () => {
    const { feasibilityChecks } = await import("./ideation");
    const heavy = feasibilityChecks({ paidServices: [], hardware: [], newTechnologies: ["Spark Structured Streaming"], skills: [], externalDeps: ["Apache Kafka", "Ollama with a tool-calling model", "kind"] }, c);
    expect(heavy.score).toBeLessThanOrEqual(0.55);
    expect(heavy.issues.join(" ")).toMatch(/Spark cluster, Kafka, Kubernetes cluster, local LLM/);
    const light = feasibilityChecks({ paidServices: [], hardware: [], newTechnologies: ["Raft"], skills: [], externalDeps: ["Go standard library"] }, c);
    expect(light.score).toBe(1);
  });

  it("emits a draft-07 JSON Schema without a $schema header for the Claude Code CLI", async () => {
    const { cliJsonSchema } = await import("./providers/planner");
    const { blueprintSchema, proposalSchema } = await import("./schemas");
    const { z } = await import("zod");
    for (const s of [cliJsonSchema(blueprintSchema), cliJsonSchema(z.object({ proposals: z.array(proposalSchema) }))]) {
      const text = JSON.stringify(s);
      expect(s).not.toHaveProperty("$schema");
      expect(text).not.toMatch(/2020-12|\$defs|prefixItems/);
      expect(s).toMatchObject({ type: "object" });
    }
  });
});

describe("5C blueprints", () => {
  it("every archetype produces a valid, traceable blueprint at every tier", () => {
    for (const a of ARCHETYPES) for (const tier of ["standard", "advanced", "flagship"] as const) {
      const proposal = archetypeToProposal(a, report, profile, tier);
      const v = validateBlueprint(archetypeBlueprint(a, proposal, report, tier), proposal.targetRequirementIds);
      expect(v.errors, `${a.id}/${tier}`).toEqual([]);
      expect(v.blueprint!.milestones.every((m) => m.tests.length && m.acceptance.length)).toBe(true);
      if (tier === "flagship") expect(v.blueprint!.milestones.at(-1)!.key).toBe("m-hardening");
    }
  });

  it("rejects cycles, unknown dependencies, untestable milestones and bad schemas", () => {
    const a = ARCHETYPES[0];
    const p = localProposals(report, profile, [], c, "advanced")[0].proposal;
    const b = archetypeBlueprint(a, p, report, "advanced");
    const cyclic = structuredClone(b);
    cyclic.milestones[0].dependsOn = [cyclic.milestones[1].key];
    expect(validateBlueprint(cyclic).errors.join(" ")).toMatch(/not an earlier milestone/);
    const untested = structuredClone(b);
    untested.milestones[1].tests = [];
    expect(validateBlueprint(untested).ok).toBe(false);
    expect(validateBlueprint({ ...b, commands: { test: "" } }).ok).toBe(false);
    expect(validateBlueprint("not a blueprint").ok).toBe(false);
  });

  it("warns when a targeted requirement has no implementing milestone", () => {
    const a = ARCHETYPES[0];
    const p = localProposals(report, profile, [], c, "advanced")[0].proposal;
    const b = archetypeBlueprint(a, p, report, "advanced");
    expect(validateBlueprint(b, ["req-0000000000"]).warnings.join(" ")).toMatch(/no milestone implements it/);
  });
});
