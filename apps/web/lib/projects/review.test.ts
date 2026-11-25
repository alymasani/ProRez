import { describe, expect, it } from "vitest";
import { defaultWeights } from "../recommend/engine";
import { ARCHETYPES } from "./archetypes";
import { buildGapReport } from "./gap";
import { archetypeBlueprint, archetypeToProposal } from "./ideation";
import { reviewPrompt, reviewSchema } from "./review";
import { cliJsonSchema } from "./providers/planner";

const report = buildGapReport({
  jobId: "j", jobVersion: 1, profileVersion: 1, experienceCount: 0, skills: [],
  job: { title: "Security Intern", company: "A", summary: "", jobType: "internship", experienceRequirement: null, responsibilities: [], qualifications: [], locations: [], description: "Requirements:\nSecurity engineering and TypeScript required." },
  profile: { claims: [], careerLevel: "early_career", roles: [], workAuthorized: true, clearance: false, weights: defaultWeights },
});
const a = ARCHETYPES.find((x) => x.id === "supply-chain-scanner")!;
const b = archetypeBlueprint(a, archetypeToProposal(a, report, { confirmed: new Set() }, "standard"), report, "standard");

describe("independent review", () => {
  it("asks about every acceptance criterion of built milestones only, and treats files as data", () => {
    const p = reviewPrompt(b, ["m1-inventory", "m2-advisories"]);
    for (const c of [...b.milestones[0].acceptance, ...b.milestones[1].acceptance]) expect(p).toContain(c);
    for (const c of b.milestones[3].acceptance) expect(p).not.toContain(c);
  });

  it("has a CLI-compatible schema and rejects malformed or out-of-range output", () => {
    expect(cliJsonSchema(reviewSchema)).not.toHaveProperty("$schema");
    const good = { criteria: [{ milestone: "m1-inventory", criterion: "x", status: "met", evidence: "src/a.ts" }], weakTests: [], architectureIssues: [], securityConcerns: [], limitations: [], summary: "ok" };
    expect(reviewSchema.safeParse(good).success).toBe(true);
    expect(reviewSchema.safeParse({ ...good, criteria: [{ ...good.criteria[0], status: "definitely" }] }).success).toBe(false);
  });
});
