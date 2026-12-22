/** Owner-review evidence proposals: attribution rules (pure, synthetic, 0 model calls). */
import { describe, expect, it } from "vitest";
import { manifestSchema, ownershipOf, proposalIssues, type ProposalManifest } from "./evidence-proposals";

const base = { experienceId: "00000000-0000-4000-8000-000000000001", experienceHint: "Example project", repository: "example/repo", implementationStatus: "implemented" as const, basis: "The owner's own commits (git authorship).", technologies: [], limitations: [], questions: [] };
const manifest = (proposals: ProposalManifest["proposals"]): ProposalManifest => ({ version: 1, generatedAt: "2026-12-21", source: "synthetic", proposals });

describe("evidence proposal rules", () => {
  it("never stores owner_confirmed: only the owner's action sets it", () => {
    expect(ownershipOf("owner_authored")).toBe("authored");
    expect(ownershipOf("ai_assisted")).toBe("authored");
    expect(ownershipOf("owner_decision")).toBe("authored");
    expect(ownershipOf("teammate_authored")).toBe("team");
  });
  it("rejects personal verbs on teammate-authored work and requires a question for the owner", () => {
    const issues = proposalIssues(manifest([{ ...base, key: "team-pipeline", title: "Built the team deployment pipeline", attribution: "teammate_authored", involvement: "implemented" }]));
    expect(issues.map((i) => i.problem).join(" ")).toMatch(/personal involvement "implemented"/);
    expect(issues.map((i) => i.problem).join(" ")).toMatch(/needs a question/);
    expect(proposalIssues(manifest([{ ...base, key: "team-pipeline", title: "Worked on the team deployment pipeline", attribution: "teammate_authored", involvement: "collaborated", questions: ["What did you personally do?"] }]))).toEqual([]);
  });
  it("rejects sole-authorship wording, unlabelled AI-assisted work and duplicate keys", () => {
    expect(proposalIssues(manifest([{ ...base, key: "sole", title: "Single-handedly built the worker service", attribution: "owner_authored", involvement: "implemented" }]))[0].problem).toMatch(/sole-authorship/);
    expect(proposalIssues(manifest([{ ...base, key: "ai", title: "Built the worker service end to end", attribution: "ai_assisted", involvement: "designed" }]))[0].problem).toMatch(/AI-assisted/);
    const p = { ...base, key: "dup", title: "Wrote the end-to-end test suite", attribution: "owner_authored" as const, involvement: "tested" as const };
    expect(proposalIssues(manifest([p, p]))[0].problem).toBe("duplicate key");
  });
  it("the schema refuses unknown attribution classes and ownership shortcuts", () => {
    expect(manifestSchema.safeParse({ version: 1, generatedAt: "x", source: "x", proposals: [{ ...base, key: "x-1", title: "Wrote the test suite for it", attribution: "owner_confirmed", involvement: "tested" }] }).success).toBe(false);
  });
});
