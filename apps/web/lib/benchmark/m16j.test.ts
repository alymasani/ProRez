import { describe, expect, it } from "vitest";
import { z } from "zod";
import { richBenchmarkEvidence } from "../studio/benchmark-fixtures";
import type { StudioProvider, Usage } from "../studio/providers";
import type { ProjectedItem, Projection } from "../profile/projection";
import { semanticHash } from "../profile/projection";
import type { StructuredEvidence } from "../profile/types";
import { repairMisfiled, masterTags, normText } from "./m16j0";
import { ARM_IDS, armEvidence, blindPackets, diagnoseArm, FIXED, GATES, guardedStep, leaksIn, PLANNING_CEILINGS, RUBRIC, RunLedger, rubricScore, seededOrder, splitProjection, verifyArmInvariants, type PlannedStep } from "./m16j";
import type { Evidence } from "../studio/master";
import type { ResumeContent } from "../studio/content";
import { parseMasterMarkdown } from "../studio/master";

const st = (id: string, origin: StructuredEvidence["origin"] = "ai_extracted"): StructuredEvidence => ({
  contributionId: id, claimIds: [], origin, ownership: "owner_confirmed", ownershipBasis: null, involvement: "implemented", implementationStatus: "implemented", verifiedBy: "owner",
  metrics: [], technologies: [], competencies: [], problem: null, action: "built it", mechanism: "uses a queue", outcome: null, validation: null, limitations: [], sources: [{ kind: "file", repositoryId: null, commitSha: null, path: "a.ts", role: "supports" }],
});
const item = (id: string, experienceId: string, origin: StructuredEvidence["origin"] = "ai_extracted", legacy: string | null = null): ProjectedItem => ({ contributionId: id, experienceId, legacyAccomplishmentId: legacy, text: legacy ? null : `Built ${id} with a queue and retries for provider failover`, structured: st(id, origin), suppress: false });
const proj = (items: ProjectedItem[]): Projection => ({ items, semanticHash: semanticHash(items) });

describe("arm evidence (C and D differ only by GitHub-derived evidence)", () => {
  const legacy = richBenchmarkEvidence();
  const project = legacy.experiences.find((x) => x.kind === "project")!;
  const legacyAcc = legacy.experiences.flatMap((x) => x.accomplishments)[0];
  const gh = proj([item("g1", project.id), item("g2", project.id)]);

  it("passes when D adds only synthetic GitHub-origin accomplishments to C", () => {
    const arms = armEvidence({ legacy, structured: proj([item("s1", project.id, "owner_entered", legacyAcc.id)]), github: gh });
    expect(verifyArmInvariants(arms)).toEqual([]);
    expect(arms.A).toBe(arms.B);
    expect(arms.C.hash).not.toBe(arms.B.hash);
    expect(arms.D.hash).not.toBe(arms.C.hash);
    expect(arms.D.experiences.flatMap((x) => x.accomplishments).length).toBe(arms.C.experiences.flatMap((x) => x.accomplishments).length + 2);
  });

  it("splits one projection into the enrichment lane and the GitHub lane", () => {
    const s = splitProjection(proj([item("s1", project.id, "owner_entered", legacyAcc.id), item("g1", project.id)]));
    expect(s.structured.items.map((i) => i.contributionId)).toEqual(["s1"]);
    expect(s.github.items.map((i) => i.contributionId)).toEqual(["g1"]);
    expect(s.github.semanticHash).not.toBe(s.structured.semanticHash);
  });

  it("flags a D that changes anything besides GitHub-derived accomplishments", () => {
    const arms = armEvidence({ legacy, structured: null, github: gh });
    const tampered: Evidence = { ...arms.D, summary: "different summary", experiences: arms.D.experiences.map((x, i) => (i === 0 ? { ...x, description: "changed" } : x)) };
    const v = verifyArmInvariants({ ...arms, D: tampered });
    expect(v.some((x) => /summary/.test(x))).toBe(true);
    expect(v.some((x) => /fields/.test(x))).toBe(true);
  });

  it("flags non-GitHub additions to D and shared hashes", () => {
    const owner = proj([item("o1", project.id, "owner_entered")]);
    const arms = armEvidence({ legacy, structured: null, github: owner });
    expect(verifyArmInvariants(arms).some((x) => /not GitHub-derived/.test(x))).toBe(true);
    const same = { ...armEvidence({ legacy, structured: null, github: gh }) };
    expect(verifyArmInvariants({ ...same, D: { ...same.D, hash: same.C.hash } }).some((x) => /hash/.test(x))).toBe(true);
  });
});

describe("run ledger and guarded provider", () => {
  const PLAN: PlannedStep[] = [{ id: "s1", arm: "A", kind: "generate", attempts: 1, note: "" }, { id: "s2", arm: "B", kind: "writer", attempts: 1, note: "" }];
  const usage = (i: number, o: number): Usage => ({ provider: "codex", model: FIXED.model, inputTokens: i, outputTokens: o, costUsd: 0, costNote: "plan" });
  let sentCount = 0;
  const fake = (name = "codex", model: string = FIXED.model, i = 1000, o = 500): StudioProvider => ({ name: name as StudioProvider["name"], model, async generate() { sentCount++; return { ok: true as const, value: {} as never, usage: usage(i, o) }; } });
  const req = { system: "s", prompt: "p", schema: z.object({}) };

  it("allows one attempt per planned step and defers the second", async () => {
    sentCount = 0; const ledger = new RunLedger({ plan: PLAN });
    const p = guardedStep(fake(), ledger, "s1");
    expect((await p.generate(req)).ok).toBe(true);
    const second = await p.generate(req);
    expect(second.ok).toBe(false);
    expect(!second.ok && second.error).toMatch(/deferred/);
    expect(sentCount).toBe(1);
    expect(ledger.attempts.map((a) => a.refused)).toEqual([false, true]);
  });
  it("an owner-approved extra attempt is honoured and counted", async () => {
    sentCount = 0; const ledger = new RunLedger({ plan: PLAN, approvedExtra: { s1: 1 } });
    const p = guardedStep(fake(), ledger, "s1");
    expect((await p.generate(req)).ok).toBe(true); expect((await p.generate(req)).ok).toBe(true); expect((await p.generate(req)).ok).toBe(false);
    expect(sentCount).toBe(2);
  });
  it("refuses unplanned steps, other providers, other models", async () => {
    sentCount = 0; const ledger = new RunLedger({ plan: PLAN });
    expect((await guardedStep(fake(), ledger, "nope").generate(req)).ok).toBe(false);
    expect((await guardedStep(fake("openai"), ledger, "s1").generate(req)).ok).toBe(false);
    expect((await guardedStep(fake("codex", "gpt-other"), ledger, "s1").generate(req)).ok).toBe(false);
    expect(sentCount).toBe(0);
  });
  it("enforces the attempt, input and output ceilings before sending, counting every remaining planned step", async () => {
    sentCount = 0;
    // One attempt cannot cover two planned steps: the FIRST call is refused, so no arm is run half-way.
    const small = new RunLedger({ plan: PLAN, ceilings: { providerAttempts: 1, inputTokens: PLANNING_CEILINGS.inputTokens, outputTokens: PLANNING_CEILINGS.outputTokens } });
    const r = await guardedStep(fake(), small, "s1").generate(req);
    expect(!r.ok && r.error).toMatch(/attempt ceiling/);
    const out = new RunLedger({ plan: PLAN, ceilings: { providerAttempts: 10, inputTokens: 1_000_000, outputTokens: 400 } });
    await guardedStep(fake("codex", FIXED.model, 100, 500), out, "s1").generate(req);
    expect((await guardedStep(fake(), out, "s2").generate(req)).ok).toBe(false);
    const inp = new RunLedger({ plan: PLAN, ceilings: { providerAttempts: 10, inputTokens: 5_000, outputTokens: 60_000 } });
    expect((await guardedStep(fake(), inp, "s1").generate(req)).ok).toBe(false); // Codex overhead alone (9,700) exceeds 5,000
    expect(sentCount).toBe(1);
  });
  it("reserves budget for the remaining arms: a call that would starve a later step is refused before it is sent", async () => {
    sentCount = 0;
    const plan: PlannedStep[] = [
      { id: "s1", arm: "A", kind: "generate", attempts: 1, note: "", reserve: { input: 12_000, output: 30_000 } },
      { id: "s2", arm: "B", kind: "writer", attempts: 1, note: "", reserve: { input: 12_000, output: 30_000 } },
    ];
    // Output: s1 (30k) + s2 (30k) = 60k > 50k: refuse s1 now instead of discovering it at s2.
    const tight = new RunLedger({ plan, ceilings: { providerAttempts: 10, inputTokens: 300_000, outputTokens: 50_000 } });
    const a = await guardedStep(fake(), tight, "s1").generate(req);
    expect(!a.ok && a.error).toMatch(/output-token ceiling.*remaining planned/);
    // Input: two calls of 12k+ cannot fit in 20k.
    const tightIn = new RunLedger({ plan, ceilings: { providerAttempts: 10, inputTokens: 20_000, outputTokens: 70_000 } });
    expect((await guardedStep(fake(), tightIn, "s1").generate(req)).ok).toBe(false);
    // Enough room for both: s1 is sent, and s2 is still allowed afterwards.
    const roomy = new RunLedger({ plan, ceilings: { providerAttempts: 10, inputTokens: 300_000, outputTokens: 70_000 } });
    expect((await guardedStep(fake(), roomy, "s1").generate(req)).ok).toBe(true);
    expect((await guardedStep(fake(), roomy, "s2").generate(req)).ok).toBe(true);
    expect(sentCount).toBe(2);
  });
  it("planning ceilings are the owner's: 10 attempts, 300,000 input, 70,000 output, one job, four arms", () => {
    expect(PLANNING_CEILINGS).toEqual({ jobs: 1, variants: 4, providerAttempts: 10, inputTokens: 300_000, outputTokens: 70_000 });
  });
});

describe("rubric, gates and blind packets", () => {
  it("weights sum to 100% and a failed gate disqualifies", () => {
    expect(RUBRIC.reduce((s, r) => s + r.weight, 0)).toBeCloseTo(1, 9);
    expect(RUBRIC.map((r) => r.weight)).toEqual([0.25, 0.2, 0.2, 0.15, 0.1, 0.1]);
    const all = Object.fromEntries(RUBRIC.map((r) => [r.id, 5])) as Record<(typeof RUBRIC)[number]["id"], number>;
    const gates = Object.fromEntries(GATES.map((g) => [g.id, true])) as Record<(typeof GATES)[number]["id"], boolean>;
    expect(rubricScore(all, gates).score).toBe(100);
    expect(rubricScore({ ...all, relevance: 1 }, gates).score).toBeLessThan(100);
    expect(rubricScore(all, { ...gates, factual: false })).toEqual({ score: null, failedGates: ["factual"] });
  });
  it("packets carry only the résumé: deterministic order, key kept apart, no leaks", () => {
    const ev = richBenchmarkEvidence();
    const mk = (summary: string) => ({ kind: "resume" as const, header: ev.header, summary: { text: summary, sourceIds: [], origin: "master" as const }, skills: [], awards: [], entries: [], sectionOrder: ["summary" as const], pageLimit: 1 as const });
    const arms = ARM_IDS.map((arm) => ({ arm, content: mk(`Summary text ${arm}`) }));
    const a = blindPackets(arms, "seed-1"), b = blindPackets(arms, "seed-1"), c = blindPackets(arms, "seed-2");
    expect(a.key).toEqual(b.key);
    expect(Object.keys(a.key).sort()).toEqual(["Résumé 1", "Résumé 2", "Résumé 3", "Résumé 4"]);
    expect(new Set(Object.values(a.key))).toEqual(new Set(ARM_IDS));
    for (const p of a.packets) expect(leaksIn(p.text)).toEqual([]);
    expect(JSON.stringify(a.key)).not.toBe(JSON.stringify(c.key));
    expect(leaksIn("Built with M15 composition, score 80")).not.toEqual([]);
    expect(seededOrder([1, 2, 3, 4], "x")).toEqual(seededOrder([1, 2, 3, 4], "x"));
  });
});

describe("diagnostics", () => {
  it("counts provenance lanes and lost facts from the produced résumé", () => {
    const legacy = richBenchmarkEvidence();
    const project = legacy.experiences.find((x) => x.kind === "project")!;
    const arms = armEvidence({ legacy, structured: null, github: proj([item("g1", project.id)]) });
    const ghText = arms.D.experiences.flatMap((x) => x.accomplishments).find((a) => a.id === "g1")!.text;
    const legacyAcc = project.accomplishments[0];
    const content = { kind: "resume" as const, header: arms.D.header, summary: { text: "", sourceIds: [], origin: "master" as const }, skills: [{ group: "Languages", items: ["TypeScript"] }], awards: [], sectionOrder: ["projects" as const], pageLimit: 1 as const,
      entries: [{ experienceId: project.id, section: "projects" as const, title: project.title, bullets: [{ id: "b1", text: legacyAcc.text, sourceIds: [legacyAcc.id], origin: "master" as const }, { id: "b2", text: ghText, sourceIds: ["g1"], origin: "ai" as const }] }] } as unknown as ResumeContent;
    const d = diagnoseArm({ arm: "D", evidence: arms.D, content, pages: 1, fill: 0.9, attempts: [{ n: 1, step: "D:writer", ok: true, error: null, refused: false, requestedModel: null, servedModel: null, modelVerified: null, effort: null, inputTokens: 100, cachedInputTokens: 0, outputTokens: 50, reasoningTokens: 5, latencyMs: 1, promptChars: 1, estimatedInput: 1 }] });
    expect(d.provenance.githubDerived).toBe(1);
    expect(d.provenance.legacy).toBe(1);
    expect(d.tokens).toMatchObject({ calls: 1, input: 100, output: 50, reasoning: 5 });
    expect(d.accomplishments.retained.sort()).toEqual([legacyAcc.id, "g1"].sort());
    expect(d.accomplishments.discarded.every((x) => !["g1", legacyAcc.id].includes(x.id))).toBe(true);
  });
});

describe("M16J0 helpers", () => {
  it("reads the owner's category tags from master markdown", () => {
    const tags = masterTags("- Built a **Flask** backend [x](y) for load cells `[BACK, EMB]`\n- Plain bullet without tags");
    expect(tags.get(normText("Built a Flask backend x for load cells"))).toEqual(["BACK", "EMB"]);
    expect(tags.size).toBe(1);
  });
  it("moves a role misfiled under education into its own employment entry", () => {
    const md = "# N\n\n## Education\n\n### University of Calgary — Calgary, AB\n*BSc* | Sep. 2022 – Jan. 2028\n\n- Expected 2028 | GPA 3.6\n\n## Experience\n\n### Avionics Engineer — Student Organization, University of Calgary\nCalgary, AB | Oct. 2023 – Present\n\n- Built a Kalman filter for rocket altitude estimation from flight sensor data\n- Wrote drivers for flight sensors over SPI on an STM32\n";
    const parsed = parseMasterMarkdown(md);
    const ev = richBenchmarkEvidence();
    const edu = { ...ev.experiences[0], id: "edu", kind: "education", title: "BSc", organization: "University of Calgary", accomplishments: [
      { id: "e1", text: "Expected 2028 | GPA 3.6", verification: "verified" as const, note: "", archived: false, position: 0 },
      { id: "k1", text: "Built a Kalman filter for rocket altitude estimation from flight sensor data", verification: "verified" as const, note: "", archived: false, position: 1 },
      { id: "k2", text: "Wrote drivers for flight sensors over SPI on an STM32", verification: "verified" as const, note: "", archived: false, position: 2 },
    ] };
    const r = repairMisfiled({ ...ev, experiences: [edu] }, parsed);
    expect(r.moved).toEqual([{ entry: "Avionics Engineer", bullets: 2, from: "BSc" }]);
    expect(r.evidence.experiences.find((x) => x.id === "edu")!.accomplishments.map((a) => a.id)).toEqual(["e1"]);
    const moved = r.evidence.experiences.find((x) => x.kind === "employment")!;
    expect(moved.accomplishments.map((a) => a.id)).toEqual(["k1", "k2"]);
    expect(moved.isCurrent).toBe(true);
  });
});
