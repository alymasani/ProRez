import { describe, expect, it } from "vitest";
import { interpretJob } from "../intelligence/job";
import type { AtsContext } from "../intelligence/ats-context";
import { M12_POSTINGS, richBenchmarkEvidence } from "../studio/benchmark-fixtures";
import { defaultFormat } from "../studio/format";
import type { GenerateRequest, GenerateResult, StudioProvider, Usage } from "../studio/providers";
import type { JobContext } from "../studio/proposals";
import { assembleBank, compactOf, endsCleanly, linkConflicts, masterDrafts, metricViolations, pruneDominated } from "./bank";
import { assemble, beamSearch, buildCostModel, dominates, entryPackages, exactSearch, greedySearch, type EntryPackage, type SearchProblem } from "./compose";
import { evidenceUnits, mapText, matchCredit, metricFacts, preservesFact, retrieve } from "./evidence";
import { localSearch, MeasurementCache, trailingLine } from "./layout";
import { runComposition } from "./pipeline";
import { heuristicQuality, qualityScore, writingQuality } from "./quality";
import { buildMatrix, consolidate, matrixFromInterpretation, requirementWeight, textAlternatives } from "./requirements";
import { DEFAULT_POLICY, distinctOptions, objective, POLICY_V2, POLICY_V3, preservationFactor, rankSkills, SCORING_POLICIES, scoreCandidates, skillsSectionValue, withWeights } from "./scoring";
import { capAiQuality } from "./quality";
import { bankKey } from "./bank";
import { draftsFromLeanOutput, normalizeLeanWriterOutput, WRITER_LEAN_SYSTEM, WRITER_SYSTEM, writerContractSpec, writerLeanOutputSchema } from "./writer";
import type { BulletCandidate, JobRequirement, RequirementMatrix } from "./types";

const ev = richBenchmarkEvidence();
const job = (id: string) => M12_POSTINGS.find((p) => p.id === id)!.job;
const NOW = new Date("2026-12-05T00:00:00Z");

function req(id: string, over: Partial<JobRequirement> = {}): JobRequirement {
  return { id, description: id, sourceText: [id], category: "essential", importance: 5, expectedProficiency: "practical", terms: [], acceptedAlternatives: [], weightShare: 1, years: null, interpretationConfidence: "high", conceptIds: [], ...over };
}
function matrixOf(reqs: JobRequirement[]): RequirementMatrix {
  return { version: "t", source: "deterministic", key: "k", roleFamily: "backend", seniority: "coop", requirements: reqs, eligibility: [], domain: { concepts: [], words: [] }, notes: [] };
}
function cand(id: string, exp: string, credits: Record<string, number>, q = 4, text = `Built component ${id} with measured result`, sources = [id]): BulletCandidate {
  const ratings = { technicalDepth: q, impact: q, ownership: q, specificity: q, professionalContext: q } as BulletCandidate["intrinsicQuality"]["ratings"];
  return {
    id, experienceId: exp, accomplishmentGroupId: sources.join("+"), sourceEvidenceIds: sources, archetype: "feature", variant: "standard", text,
    preservedFactIds: [], omittedFactIds: [],
    requirementMatches: Object.entries(credits).map(([r, c]) => ({ requirementId: r, relationship: c === 1 ? "direct" : c >= 0.8 ? "contextual" : "transferable", proficiency: "advanced", credit: c, basis: "literal", explanation: "" })),
    intrinsicQuality: { ratings, justifications: {}, score: qualityScore(ratings), basis: "heuristic", unknowns: [] },
    writingQuality: { score: 90, dims: { technicalClarity: 90, informationDensity: 90, outcomeCommunication: 90, readability: 90, roleEmphasis: 90, language: 90 }, flags: [], band: "strong" },
    validation: { eligibility: "pass", factualIntegrity: "pass", attribution: "pass", issues: [] }, conflictsWithCandidateIds: [],
    provenance: { origin: "master", provider: null, model: null, effort: null, promptVersion: null, bankKey: "t" },
  };
}

describe("M15B requirement matrix", () => {
  it("splits AND groups with shared weight, keeps OR alternatives and separates eligibility", () => {
    const m = matrixFromInterpretation(interpretJob(job("m12-backend")), ev, NOW);
    const and = m.requirements.filter((r) => r.logicalOperator === "AND");
    expect(and.length).toBeGreaterThan(1);
    const groups = new Map<string, JobRequirement[]>();
    for (const r of and) groups.set(r.logicalGroupId!, [...(groups.get(r.logicalGroupId!) ?? []), r]);
    for (const g of groups.values()) expect(g.reduce((s, r) => s + r.weightShare, 0)).toBeCloseTo(1, 5);
    expect(m.requirements.some((r) => r.logicalOperator === "OR" && r.acceptedAlternatives.length > 1)).toBe(true);
    expect(m.requirements.every((r) => r.category !== "eligibility")).toBe(true);
  });

  it("consolidates repeated requirements keeping the stronger importance, but not different years", () => {
    const a = req("A", { terms: ["Python"], importance: 3, category: "preferred" });
    const b = req("B", { terms: ["python"], importance: 5 });
    const c = req("C", { terms: ["Python"], years: 3 });
    const out = consolidate([a, b, c]);
    expect(out).toHaveLength(2);
    expect(out[0].importance).toBe(5);
    expect(out[0].sourceText).toEqual(["A", "B"]);
  });

  it("maps contextual ATS importance and kinds; ungrounded requirements are excluded with a note", () => {
    const ctx = {
      key: "ctxk", requirements: [
        { id: "R1", text: "Python", importance: "mandatory", kind: "technology", terms: ["Python"], alternatives: [], years: null, known: true, grounded: true, matches: [], gap: null, uncertainty: null, action: null },
        { id: "R2", text: "Build REST services", importance: "context", kind: "responsibility", terms: [], alternatives: [], years: null, known: true, grounded: true, matches: [], gap: null, uncertainty: null, action: null },
        { id: "R3", text: "Legally entitled to work in Canada", importance: "mandatory", kind: "eligibility", terms: [], alternatives: [], years: null, known: true, grounded: true, matches: [], gap: null, uncertainty: null, action: null },
        { id: "R4", text: "Invented", importance: "mandatory", kind: "technology", terms: [], alternatives: [], years: null, known: true, grounded: false, matches: [], gap: null, uncertainty: null, action: null },
      ],
    } as unknown as AtsContext;
    const m = buildMatrix({ interp: interpretJob(job("m12-backend")), context: ctx, evidence: ev, now: NOW });
    expect(m.source).toBe("contextual");
    expect(m.requirements.map((r) => [r.id, r.category, r.importance])).toEqual([["R1", "essential", 5], ["R2", "core_responsibility", 4]]);
    expect(m.eligibility).toEqual([expect.objectContaining({ id: "R3", status: "unknown" })]);
    expect(m.notes.join(" ")).toMatch(/R4 not grounded/);
  });

  it("takes explicit alternatives literally named in the requirement text, and nothing else", () => {
    expect(textAlternatives("Power BI or Tableau")).toEqual(["Power BI", "Tableau"]);
    expect(textAlternatives("Experience with cloud data warehouses such as Snowflake, BigQuery or Redshift")).toEqual(["Snowflake", "BigQuery", "Redshift"]);
    expect(textAlternatives("Python and SQL")).toEqual([]);
    expect(textAlternatives("Strong communication skills")).toEqual([]);
  });

  it("an empty posting yields no requirements and never perfect coverage", () => {
    const m = matrixFromInterpretation(interpretJob({ title: "Intern", company: "X", description: "", qualifications: [], responsibilities: [] }), ev, NOW);
    expect(m.requirements).toHaveLength(0);
    const sc = scoreCandidates([cand("a", "e1", {})], m);
    const o = objective({ candidateIds: ["a"], discoverableText: "" }, sc, m);
    expect(o.coverageDefined).toBe(false);
    expect(o.C).toBe(0);
    expect(Number.isFinite(o.F)).toBe(true);
  });
});

describe("M15B evidence, facts and mapping", () => {
  it("excludes unverified, Project Builder and archived evidence with reasons", () => {
    const units = evidenceUnits(ev);
    expect(units.find((u) => u.id === "m12-pb-1")).toMatchObject({ eligible: false, ineligibleReason: expect.stringMatching(/Project Builder/) });
    expect(units.find((u) => u.id === "m12-rk-4")).toMatchObject({ eligible: false });
    expect(units.filter((u) => u.eligible).length).toBeGreaterThan(15);
  });

  it("derives metric facts with units and checks preservation literally", () => {
    expect(metricFacts("cutting the p95 dashboard load time from 4.2 s to 0.9 s").map((m) => `${m.number}${m.unit}`)).toEqual(["95", "4.2s", "0.9s"]);
    const u = evidenceUnits(ev).find((x) => x.id === "m12-be-2")!;
    const f = u.facts.find((x) => x.id.includes("metric:4.2s"))!;
    expect(preservesFact("Cut p95 load from 4.2 s to 0.9 s", f)).toBe(true);
    expect(preservesFact("Cut p95 load from 4.2 ms", f)).toBe(false);
  });

  it("rejects altered metrics and units", () => {
    expect(metricViolations("cut load time from 4.2 s to 0.9 s", "from 4.2 s to 0.9 s")).toEqual([]);
    expect(metricViolations("cut load time by 80%", "from 4.2 s to 0.9 s")).toHaveLength(1);
    expect(metricViolations("cut load time from 4.2 ms", "from 4.2 s to 0.9 s")[0]).toMatch(/unit/);
  });

  it("only facts present in the written text earn coverage; responsibilities need the activity", () => {
    const m = matrixFromInterpretation(interpretJob(job("m12-mldata")), ev, NOW);
    const u = evidenceUnits(ev).find((x) => x.id === "m12-ml-2")!;
    const q = heuristicQuality(u.text, { entryKind: u.entryKind, technologies: u.entryTechnologies });
    const full = mapText({ text: u.text, unit: u, matrix: m, quality: q });
    const compact = mapText({ text: "Built the pandas feature pipeline", unit: u, matrix: m, quality: q });
    const sqlReq = m.requirements.find((r) => r.terms.includes("SQL") || r.acceptedAlternatives.includes("SQL"))!;
    expect(full.some((x) => x.requirementId === sqlReq.id)).toBe(true);
    expect(compact.some((x) => x.requirementId === sqlReq.id)).toBe(false);
  });

  it("applies proficiency shortfall to credit, never above the relationship credit", () => {
    expect(matchCredit("direct", "advanced", "practical")).toBe(1);
    expect(matchCredit("direct", "familiarity", "substantial")).toBeCloseTo(0.7, 5);
    expect(matchCredit("transferable", "exposure", "advanced")).toBeCloseTo(0.175, 5);
  });

  it("retrieval protects essential evidence and the best unit of every entry", () => {
    const m = matrixFromInterpretation(interpretJob(job("m12-embedded")), ev, NOW);
    const r = retrieve({ units: evidenceUnits(ev), matrix: m, context: null, pageLimit: 1, limit: 5 });
    const entries = new Set(r.retrieved.map((x) => x.unit.experienceId));
    const eligibleEntries = new Set(evidenceUnits(ev).filter((u) => u.eligible).map((u) => u.experienceId));
    expect(entries).toEqual(eligibleEntries);
    expect(r.retrieved.find((x) => x.unit.id === "m12-fw-1")?.protectedBy.join()).toMatch(/essential/);
    expect(r.excluded.some((x) => /below retrieval bound/.test(x.reason))).toBe(true);
  });
});

describe("M15C candidate bank and quality", () => {
  const m = matrixFromInterpretation(interpretJob(job("m12-backend")), ev, NOW);
  const retrieved = retrieve({ units: evidenceUnits(ev), matrix: m, context: null, pageLimit: 1 }).retrieved;
  const prov = { origin: "ai" as const, provider: "fixture", model: "f", effort: null, promptVersion: "t", bankKey: "k" };

  it("master bank validates every verified sentence and derives compact variants", () => {
    const bank = assembleBank({ drafts: masterDrafts(retrieved, "k"), retrieved, evidence: ev, matrix: m, context: null, key: "k" });
    expect(bank.rejected).toEqual([]);
    expect(bank.candidates.some((c) => c.variant === "compact")).toBe(true);
    expect(compactOf("Wrote a Python ETL job that validated and loaded 2 million daily meter readings, flagging malformed rows for review")).toBe("Wrote a Python ETL job that validated and loaded 2 million daily meter readings");
    expect(compactOf("Containerized 4 services with Docker and added pipelines")).toBeNull();
  });

  it("rejects invented metrics, technologies, cross-entry merges and unknown sources", () => {
    const bank = assembleBank({
      drafts: [
        { text: "Rewrote reporting queries with composite indexes, cutting p95 load time by 90%", sources: ["m12-be-2"], variant: "standard", provenance: prov },
        { text: "Built FastAPI services on Kubernetes exposing meter-reading data from PostgreSQL", sources: ["m12-be-1"], variant: "standard", provenance: prov },
        { text: "Built FastAPI services and STM32 drivers for meter data", sources: ["m12-be-1", "m12-fw-1"], variant: "detailed", provenance: prov },
        { text: "Implemented SLAM navigation on a ROS rover", sources: ["m12-pb-1"], variant: "standard", provenance: prov },
        { text: "Rewrote slow reporting queries with composite indexes and materialized views, cutting p95 dashboard load from 4.2 s to 0.9 s", sources: ["m12-be-2"], variant: "standard", provenance: prov },
      ], retrieved, evidence: ev, matrix: m, context: null, key: "k",
    });
    expect(bank.candidates.map((c) => c.sourceEvidenceIds.join())).toEqual(["m12-be-2"]);
    expect(bank.rejected).toHaveLength(4);
    expect(bank.rejected[0].reasons.join()).toMatch(/90/);
    expect(bank.rejected[2].reasons.join()).toMatch(/different entries/);
    expect(bank.rejected[3].reasons.join()).toMatch(/unknown|unretrieved/);
  });

  it("links variants and merges as conflicts; prunes only lossless dominated variants", () => {
    const a = cand("x1", "e", { R: 1 }, 4, "Built X with Y reducing latency by 50%", ["s1"]);
    const b = { ...cand("x2", "e", { R: 1 }, 4, "Built X with Y reducing latency by 50% for real", ["s1"]) };
    const merged = cand("x3", "e", { R: 1 }, 4, "Built X and Z", ["s1", "s2"]);
    const linked = linkConflicts([a, b, merged]);
    expect(linked.find((c) => c.id === "x3")!.conflictsWithCandidateIds).toEqual(["x1", "x2"]);
    // a is shorter but drops words ("for real"): not lossless, so b is kept.
    expect(pruneDominated([a, b]).kept).toHaveLength(2);
    const dup = { ...a, id: "x4", text: `${a.text}` , intrinsicQuality: { ...a.intrinsicQuality, score: a.intrinsicQuality.score - 0.1 } };
    expect(pruneDominated([a, dup]).pruned).toEqual(["x4"]);
  });

  it("anchored quality rewards measured outcomes and ownership; writing proxy flags filler", () => {
    const strong = heuristicQuality("Designed a CAN message scheduler with priority queues that removed dropped frames at 1 Mbit/s bus load in bench tests", { entryKind: "employment", technologies: ["CAN"] });
    const weak = heuristicQuality("Helped with various tasks", { entryKind: "project", technologies: [] });
    expect(strong.score).toBeGreaterThan(0.6);
    expect(weak.score).toBeLessThan(0.2);
    expect(writingQuality("Successfully leveraged various tools to help the team").flags.join()).toMatch(/filler/);
  });
});

describe("M15D deterministic scoring (hand-calculated)", () => {
  const m = matrixOf([req("R1", { importance: 5 }), req("R2", { importance: 3, category: "preferred" })]);
  const pol = { ...DEFAULT_POLICY, aggregation: "linear" as const, K: 2, discoverability: 0, penalties: { ...DEFAULT_POLICY.penalties, fragment: 0 } };
  const a = cand("a", "e1", { R1: 1 }), b = cand("b", "e2", { R2: 0.8, R1: 0.35 });
  const sc = scoreCandidates([a, b], m, pol);

  it("R = max weighted credit, U = Q·R", () => {
    expect(sc.get("a")!.R).toBe(1);
    expect(sc.get("b")!.R).toBeCloseTo(Math.max(0.6 * 0.8, 0.35), 6);
    expect(sc.get("a")!.U).toBe(1);
  });

  it("F = 60C + 35A + 5B − P with corroboration from an independent entry", () => {
    const o = objective({ candidateIds: ["a", "b"], discoverableText: "" }, sc, m, pol);
    const C = (5 * 1 + 3 * 0.8) / 8;
    const A = Math.min(1, (1 + 0.48) / 2);
    const B = (5 * 0.35 + 0) / 8;
    expect(o.C).toBeCloseTo(C, 3);
    expect(o.A).toBeCloseTo(A, 3);
    expect(o.B).toBeCloseTo(B, 3);
    expect(o.F).toBeCloseTo(60 * C + 35 * A + 5 * B - o.P, 2);
  });

  it("coverage is monotone and marginal: a duplicate match adds no coverage", () => {
    const c2 = cand("c", "e3", { R1: 1 });
    const s2 = scoreCandidates([a, b, c2], m, pol);
    const o1 = objective({ candidateIds: ["a"], discoverableText: "" }, s2, m, pol);
    const o2 = objective({ candidateIds: ["a", "c"], discoverableText: "" }, s2, m, pol);
    expect(o2.C).toBe(o1.C);
    expect(o2.F).toBeGreaterThanOrEqual(o1.F);
  });

  it("weights normalize to 100 and a skills mention only counts as discoverability", () => {
    expect(Object.values(withWeights(DEFAULT_POLICY, 80, 15, 5).weights).reduce((s, x) => s + x, 0)).toBeCloseTo(100, 6);
    const m2 = matrixOf([req("R1", { terms: ["Kafka"] })]);
    const s = scoreCandidates([cand("z", "e", {})], m2, DEFAULT_POLICY);
    const o = objective({ candidateIds: ["z"], discoverableText: "Kafka, Redis" }, s, m2, DEFAULT_POLICY);
    expect(o.Cdemonstrated).toBe(0);
    expect(o.C).toBeCloseTo(DEFAULT_POLICY.discoverability, 6);
    expect(o.perRequirement[0].status).toBe("gap");
  });

  it("weights requirements by importance × AND share", () => {
    expect(requirementWeight(req("x", { importance: 5, weightShare: 0.5 }))).toBe(2.5);
  });
});

describe("M15E packages and search", () => {
  const layout = defaultFormat("jakes");
  const m = matrixOf([req("R1"), req("R2", { importance: 4, category: "core_responsibility" }), req("R3", { importance: 3, category: "preferred" })]);
  const exps = ev.experiences.filter((x) => x.kind !== "education").slice(0, 4);
  const cands = exps.flatMap((x, i) => [0, 1, 2].map((j) => cand(`k${i}${j}`, x.id, j === 0 ? { [`R${(i % 3) + 1}`]: 1 } : { [`R${((i + j) % 3) + 1}`]: 0.35 }, 2 + ((i + j) % 3), `Implemented subsystem ${i}-${j} with a measured result and enough words to wrap a little bit further`)));
  const scored = scoreCandidates(cands, m);
  const cm = buildCostModel({ evidence: ev, matrix: m, layout, pages: 1, candidates: cands, fillMax: 0.97 });
  const problem = (budgetScale = 1): SearchProblem => {
    const c = { ...cm, budgetPx: cm.basePx + (cm.budgetPx - cm.basePx) * budgetScale };
    const entries = exps.map((x) => ({ entryId: x.id, section: cm.sectionOf.get(x.id)!, preference: "automatic" as const, packages: entryPackages({ entryId: x.id, section: cm.sectionOf.get(x.id)!, candidates: [...scored.values()].filter((s) => s.c.experienceId === x.id), cm: c, byId: scored, preference: "automatic", floor: 0 }).packages }));
    return { entries, scored, matrix: m, policy: DEFAULT_POLICY, cm: c, extraPx: 0, discoverableBase: "", techLineOf: new Map() };
  };

  it("safe dominance requires no loss in height, coverage, utility or facts", () => {
    const p: EntryPackage = { entryId: "e", section: "projects", label: "p", candidateIds: ["a"], heightPx: 30, sumU: 0.5, coverage: new Map([["R1", 1]]), facts: 2 };
    expect(dominates({ ...p, heightPx: 25 }, p)).toBe(true);
    expect(dominates({ ...p, heightPx: 25, coverage: new Map([["R2", 1]]) }, p)).toBe(false);
    expect(dominates({ ...p, heightPx: 25, facts: 1 }, p)).toBe(false);
    expect(dominates(p, p)).toBe(false);
  });

  it("every package is feasible (no conflicting candidates) and includes omission for automatic entries", () => {
    const pr = problem();
    for (const e of pr.entries) {
      expect(e.packages[0].label).toBe("omit");
      for (const pk of e.packages) expect(new Set(pk.candidateIds.flatMap((id) => scored.get(id)!.c.sourceEvidenceIds)).size).toBe(pk.candidateIds.length);
    }
  });

  it("beam search matches the exhaustive optimum on a small fixture (gap ≤ 2%) and is deterministic", () => {
    for (const scale of [0.25, 0.45, 1]) {
      const pr = problem(scale);
      const ex = exactSearch(pr);
      const bm = beamSearch(pr, 32);
      expect(ex.stats.exhausted).toBe(false);
      const gap = ex.best!.F > 0 ? (ex.best!.F - bm.best[0].F) / ex.best!.F : 0;
      expect(gap).toBeLessThanOrEqual(0.02);
      expect(bm.best[0].heightPx).toBeLessThanOrEqual(pr.cm.budgetPx);
      expect(beamSearch(pr, 32).best[0].ids).toEqual(bm.best[0].ids);
      const g = greedySearch(pr, [...scored.values()]);
      expect(g.best.heightPx).toBeLessThanOrEqual(pr.cm.budgetPx);
      expect(g.best.F).toBeLessThanOrEqual(ex.best!.F + 1e-6 + 5); // greedy is a baseline; reported, not required to be optimal
    }
  });

  it("assembly keeps protected entry fields and reverse chronology for employment", () => {
    const ids = [...scored.keys()];
    const c = assemble({ evidence: ev, matrix: m, ids: ids.filter((_, i) => i % 3 === 0), scored, skills: [], awards: [], pages: 1 });
    const exp = c.entries.filter((e) => e.section === "experience");
    expect(exp.map((e) => e.title)).toEqual(["Firmware Engineering Intern", "Software Developer Co-op", "Teaching Assistant"]);
    expect(c.entries[0].section).toBe("education");
  });
});

describe("M15F layout", () => {
  it("trailing-line diagnostics follow the documented bands", () => {
    const base = { candidateId: "a", formatFingerprint: "f", heightPt: 20, availableWidthPt: 500, horizontalOverflow: false, fontStatus: "verified" as const, measurementBasis: "dom" as const };
    expect(trailingLine({ ...base, lineCount: 2, lastLineFill: 0.1 })).toBe("compress");
    expect(trailingLine({ ...base, lineCount: 2, lastLineFill: 0.3 })).toBe("reword");
    expect(trailingLine({ ...base, lineCount: 2, lastLineFill: 0.5 })).toBe("ok");
    expect(trailingLine({ ...base, lineCount: 2, lastLineFill: 0.9 })).toBe("efficient");
  });

  it("measurement cache keys depend on owner, text, context and format", () => {
    const c = new MeasurementCache();
    const k = c.key("u1", "text", "ctx", "jakes");
    expect(c.key("u2", "text", "ctx", "jakes")).not.toBe(k);
    expect(c.key("u1", "text2", "ctx", "jakes")).not.toBe(k);
    expect(c.key("u1", "text", "ctx", "modern")).not.toBe(k);
    expect(c.key("u1", "text", "ctx", "jakes")).toBe(k);
  });

  it("local search recovers from measured overflow and never returns an overflowing document when a valid one exists", async () => {
    const m = matrixFromInterpretation(interpretJob(job("m12-backend")), ev, NOW);
    const retrieved = retrieve({ units: evidenceUnits(ev), matrix: m, context: null, pageLimit: 1 }).retrieved;
    const bank = assembleBank({ drafts: masterDrafts(retrieved, "k"), retrieved, evidence: ev, matrix: m, context: null, key: "k" });
    const scored = scoreCandidates(bank.candidates, m);
    const cm = buildCostModel({ evidence: ev, matrix: m, layout: "jakes", pages: 1, candidates: bank.candidates, fillMax: 0.97 });
    const groups = new Set<string>(); const ids: string[] = [];
    for (const c of bank.candidates) if (c.variant === "standard" && !groups.has(c.accomplishmentGroupId)) { groups.add(c.accomplishmentGroupId); ids.push(c.id); }
    // Fake renderer: measured height is 8% above the estimate (DOM disagrees with L0).
    let calls = 0;
    const measure = async (content: Parameters<typeof assemble>[0] extends never ? never : import("../studio/content").ResumeContent) => { calls++; const { estimateHeight } = await import("../studio/fit"); return { heightPx: estimateHeight(content, "jakes") * 1.08, basis: "dom" as const, overflowRows: 0 }; };
    const out = await localSearch({ evidence: ev, matrix: m, policy: DEFAULT_POLICY, scored, cm, ids, skills: [], awards: [], pages: 1, measure, fill: { min: 0.9, max: 0.97 }, maxAttempts: 40, required: new Set(), preferred: new Set(), allowedEntries: new Set(bank.candidates.map((c) => c.experienceId)) }, 0);
    expect(out.flags.overflow).toBe(false);
    expect(out.heightPx).toBeLessThanOrEqual(out.capacityPx);
    expect(out.ids.length).toBeLessThan(ids.length);
    expect(calls).toBeLessThanOrEqual(41);
    expect(out.attempts.length).toBeLessThanOrEqual(40);
  });

  it("while underfilled, adds relevant evidence the shortfall term justifies, never zero-relevance content", async () => {
    const m = matrixFromInterpretation(interpretJob(job("m12-backend")), ev, NOW);
    const retrieved = retrieve({ units: evidenceUnits(ev), matrix: m, context: null, pageLimit: 1 }).retrieved;
    const bank = assembleBank({ drafts: masterDrafts(retrieved, "k"), retrieved, evidence: ev, matrix: m, context: null, key: "k" });
    const scored = scoreCandidates(bank.candidates, m);
    const cm = buildCostModel({ evidence: ev, matrix: m, layout: "jakes", pages: 1, candidates: bank.candidates, fillMax: 0.97 });
    const top = [...scored.values()].filter((s) => s.c.variant === "standard").sort((a, b) => b.U - a.U).slice(0, 2).map((s) => s.c.id);
    const run = (fillShortfall: number) => localSearch({ evidence: ev, matrix: m, policy: { ...DEFAULT_POLICY, fillShortfall }, scored, cm, ids: top, skills: [], awards: [], pages: 1, measure: null, fill: { min: 0.9, max: 0.97 }, maxAttempts: 40, required: new Set(), preferred: new Set(), allowedEntries: new Set(bank.candidates.map((c) => c.experienceId)) }, 0);
    const off = await run(0);
    const on = await run(20);
    expect(on.utilization).toBeGreaterThanOrEqual(off.utilization);
    expect(on.ids.every((id) => scored.get(id)!.R > 0)).toBe(true);
    expect(on.heightPx).toBeLessThanOrEqual(on.capacityPx);
    expect(on.G).toBeGreaterThanOrEqual(off.G - 20);
  });
});

describe("M15 pipeline", () => {
  it("estimate-only master composition is deterministic, independent of any previous résumé and passes the fact guard", async () => {
    const run = () => runComposition({ evidence: ev, job: job("m12-embedded"), layout: defaultFormat("jakes"), pageLimit: 1, atsContext: null, bankSource: "master", estimateOnly: true, now: NOW });
    const [a, b] = await Promise.all([run(), run()]);
    if (!a.ok || !b.ok) throw new Error("composition failed");
    expect(a.diagnostics.selected.candidateIds).toEqual(b.diagnostics.selected.candidateIds);
    expect(a.blockingIssues).toEqual([]);
    expect(a.content.summary.text).toBe("");
    expect(a.diagnostics.status.flags).toContain("estimated_only");
    const fw = a.content.entries.find((e) => e.title === "Firmware Engineering Intern")!;
    expect(fw.bullets.length).toBeGreaterThanOrEqual(3);
    expect(a.content.entries.some((e) => e.bullets.some((x) => x.sourceIds.includes("m12-pb-1")))).toBe(false);
    // Two full compositions (~3.3 s alone) exceed Vitest's 5 s default when the whole suite shares the CPU (measured
    // 5.2–5.3 s, 2026-12-21). The engine is unchanged; only this test's time budget is raised.
  }, 20_000);

  it("AI bank path: one writer call, invalid candidates rejected, bounded repair, master floor kept", async () => {
    const calls: string[] = [];
    const usage: Usage = { provider: "fixture", model: "fixture-1", inputTokens: 100, outputTokens: 50, costUsd: 0, costNote: "" };
    const provider: StudioProvider = {
      name: "fixture", model: "fixture-1",
      async generate<T>(r: GenerateRequest<T>): Promise<GenerateResult<T>> {
        calls.push(r.prompt.includes("failed deterministic validation") ? "repair" : "write");
        const alias = r.prompt.match(/<unit id="(U\d+)"[^>]*>Wrote DMA-driven/)![1];
        const rating = { rating: 4, why: "states drivers and measured CPU savings" };
        const value = { candidates: [
          { sources: [alias], variant: "standard", archetype: "performance", text: "Wrote DMA-driven SPI and I2C drivers in C for STM32F4 sensor boards under FreeRTOS, freeing about 18% of CPU time previously spent polling", ratings: { technicalDepth: rating, impact: rating, ownership: rating, specificity: rating, professionalContext: rating } },
          { sources: [alias], variant: "compact", archetype: "performance", text: "Wrote DMA drivers in C that freed 40% of CPU time", ratings: { technicalDepth: rating, impact: rating, ownership: rating, specificity: rating, professionalContext: rating } },
        ] };
        return { ok: true, value: value as T, usage };
      },
    };
    const r = await runComposition({ evidence: ev, job: job("m12-embedded"), layout: "jakes", pageLimit: 1, atsContext: null, bankSource: "ai", provider, providerMeta: { provider: "fixture", model: "fixture-1", effort: null }, estimateOnly: true, now: NOW });
    if (!r.ok) throw new Error(r.error);
    expect(calls).toEqual(["write", "repair"]);
    expect(r.bank.rejected.some((x) => x.reasons.join().includes("40"))).toBe(true);
    expect(r.bank.candidates.some((c) => c.provenance.origin === "ai" && c.intrinsicQuality.basis === "ai_capped")).toBe(true);
    expect(r.bank.candidates.some((c) => c.provenance.origin === "master")).toBe(true);
    expect(r.usages).toHaveLength(2);
    expect(r.diagnostics.bank.repair).toEqual({ status: "sent", repairable: expect.any(Number) });
  });

  it("repair: false makes exactly one writer call; the would-be repair is counted, not sent (Affirm run 1)", async () => {
    const calls: string[] = [];
    const usage: Usage = { provider: "fixture", model: "fixture-1", inputTokens: 100, outputTokens: 50, costUsd: 0, costNote: "" };
    const provider: StudioProvider = {
      name: "fixture", model: "fixture-1",
      async generate<T>(r: GenerateRequest<T>): Promise<GenerateResult<T>> {
        calls.push(r.prompt.includes("failed deterministic validation") ? "repair" : "write");
        const alias = r.prompt.match(/<unit id="(U\d+)"[^>]*>Wrote DMA-driven/)![1];
        const rating = { rating: 4, why: "states drivers and measured CPU savings" };
        // Only an invalid candidate (wrong metric) for an essential unit: exactly the case that triggers repair.
        const value = { candidates: [{ sources: [alias], variant: "compact", archetype: "performance", text: "Wrote DMA drivers in C that freed 40% of CPU time", ratings: { technicalDepth: rating, impact: rating, ownership: rating, specificity: rating, professionalContext: rating } }] };
        return { ok: true, value: value as T, usage };
      },
    };
    const r = await runComposition({ evidence: ev, job: job("m12-embedded"), layout: "jakes", pageLimit: 1, atsContext: null, bankSource: "ai", repair: false, provider, providerMeta: { provider: "fixture", model: "fixture-1", effort: null }, estimateOnly: true, now: NOW });
    if (!r.ok) throw new Error(r.error);
    expect(calls).toEqual(["write"]);
    expect(r.usages).toHaveLength(1);
    expect(r.diagnostics.bank.repair?.status).toBe("disabled");
    expect(r.diagnostics.bank.repair?.repairable).toBeGreaterThan(0);
    expect(r.bank.candidates.some((c) => c.provenance.origin === "master")).toBe(true); // master floor still composes a résumé
  });

  it("cached bank is reused without model calls", async () => {
    const store = new Map<string, unknown>();
    const bankStore = { get: async (k: string) => (store.get(k) as never) ?? null, put: async (k: string, b: unknown) => { store.set(k, b); } };
    const a = await runComposition({ evidence: ev, job: job("m12-devops"), layout: "jakes", pageLimit: 1, atsContext: null, bankSource: "master", estimateOnly: true, bankStore, now: NOW });
    const b = await runComposition({ evidence: ev, job: job("m12-devops"), layout: "jakes", pageLimit: 1, atsContext: null, bankSource: "master", estimateOnly: true, bankStore, now: NOW });
    if (!a.ok || !b.ok) throw new Error("failed");
    expect(a.diagnostics.bank.cached).toBe(false);
    expect(b.diagnostics.bank.cached).toBe(true);
    expect(b.diagnostics.selected.candidateIds).toEqual(a.diagnostics.selected.candidateIds);
  });

  it("required entries appear; an unknown required entry is reported infeasible", async () => {
    const ta = "22222222-0000-0000-0000-000000000003";
    const r = await runComposition({ evidence: ev, job: job("m12-devops"), layout: "jakes", pageLimit: 1, atsContext: null, bankSource: "master", estimateOnly: true, entryPreferences: { [ta]: "required", missing: "required" }, now: NOW });
    if (!r.ok) throw new Error(r.error);
    expect(r.content.entries.some((e) => e.experienceId === ta)).toBe(true);
    expect(r.diagnostics.matrix.notes.join()).toMatch(/missing has no eligible/);
  });

  it("refuses to generate without eligible evidence (no generic fallback)", async () => {
    const empty = { ...ev, experiences: ev.experiences.filter((x) => x.kind === "education") };
    const r = await runComposition({ evidence: empty, job: job("m12-devops") as JobContext, layout: "jakes", pageLimit: 1, atsContext: null, bankSource: "master", estimateOnly: true });
    expect(r.ok).toBe(false);
  });
});

describe("rehearsal defect fixes (Affirm, 2026-12-06)", () => {
  it("compact variants end as complete clauses, never at a dangling word or a cut participial clause", () => {
    expect(compactOf("Built a locally hosted simulation pipeline in Go, Python, and Svelte on an on-premises server, letting propulsion and simulation teams replay historical flight data and run validation tests")).toBeNull();
    expect(endsCleanly("Built a Flask backend for load-cell calibration that exchanges real-time data with the")).toBe(false);
    expect(endsCleanly("Built a Flask backend for load-cell calibration that exchanges real-time data")).toBe(true);
    expect(endsCleanly("Built a pipeline on a server, letting propulsion")).toBe(false);
  });

  it("equal-scoring skills are ordered by verified evidence, not alphabetically", () => {
    const m = matrixFromInterpretation(interpretJob(job("m12-backend")), ev, NOW);
    const ranked = rankSkills({ evidence: ev, matrix: m, candidates: [], eligibleEntryIds: new Set(ev.experiences.map((x) => x.id)) });
    for (let i = 1; i < ranked.length; i++) {
      if (ranked[i - 1].score === ranked[i].score) expect((ranked[i - 1].evidence ?? 0) >= (ranked[i].evidence ?? 0)).toBe(true);
    }
  });
});

describe("M15 quality remediation (Affirm run 2 traces, 2026-12-07)", () => {
  const ctx = { entryKind: "employment", technologies: ["Power Automate"] };

  it("hands-on verb forms count as implementation; nouns do not", () => {
    for (const v of ["Reworked", "Delivered", "Optimized", "Calibrated", "Configured", "Developing"]) {
      expect(heuristicQuality(`${v} Power Automate workflows for the team`, ctx).ratings.ownership).toBe(2);
    }
    expect(heuristicQuality("Power Automate workflows for engineers with a deployment profile", ctx).ratings.ownership).toBe(0);
  });

  it("a compact never cuts inside an enumeration", () => {
    expect(compactOf("Built and tuned an Unscented Kalman Filter to estimate rocket altitude, velocity, and acceleration from flight sensor data and predict apogee before peak altitude to support recovery decisions")).toBeNull();
    expect(compactOf("Reworked Power Automate workflows, cutting memory use from 2–3 GB to under 600 MB and processing time from about 2 minutes to 15 seconds")).toBe("Reworked Power Automate workflows, cutting memory use from 2–3 GB to under 600 MB");
  });

  it("preservation discounts U in proportion to dropped metrics only", () => {
    const c = { preservedFactIds: ["u#metric:600 mb", "u#metric:2–3 gb", "u#tech:x"], omittedFactIds: ["u#metric:2 minutes", "u#metric:15 seconds"] };
    expect(preservationFactor(c, { preservation: 0.3 })).toBeCloseTo(1 - 0.3 * 0.5, 6);
    expect(preservationFactor({ preservedFactIds: ["u#tech:x"], omittedFactIds: ["u#tech:y"] }, { preservation: 0.3 })).toBe(1);
    expect(preservationFactor(c, POLICY_V2)).toBe(1);
  });

  it("professional floor: employment entries with technical depth ≥ 3 only, never counted as coverage", () => {
    const m = matrixOf([req("R1")]);
    const deep = cand("p", "emp", {}, 3), shallow = cand("s", "emp", {}, 2), proj = cand("x", "proj", {}, 4);
    const kinds = new Map([["emp", "employment"], ["proj", "project"]]);
    const s = scoreCandidates([deep, shallow, proj], m, POLICY_V3, { entryKinds: kinds });
    expect(s.get("p")!.R).toBe(POLICY_V3.professionalCredit);
    expect(s.get("s")!.R).toBeLessThan(POLICY_V3.professionalCredit);
    expect(s.get("x")!.R).toBeLessThan(POLICY_V3.professionalCredit);
    expect(s.get("p")!.credits.size).toBe(0);
    expect(objective({ candidateIds: ["p"], discoverableText: "" }, s, m, POLICY_V3).Cdemonstrated).toBe(0);
    expect(scoreCandidates([deep], m, POLICY_V2, { entryKinds: kinds }).get("p")!.R).toBeLessThan(POLICY_V3.professionalCredit);
  });

  it("a posting's catalog alias credits a claimed skill (Amazon Web Services = AWS)", () => {
    const m = matrixOf([req("R1", { terms: ["Amazon Web Services"] })]);
    const ranked = rankSkills({ evidence: ev, matrix: m, candidates: [], eligibleEntryIds: new Set(ev.experiences.map((x) => x.id)) });
    expect(ranked.find((s) => s.name === "AWS")!.requirementIds).toEqual(["R1"]);
  });

  it("POLICY_V2 keeps the run-2 behaviour switches off and stays the default; V3 is selectable by version", () => {
    expect([POLICY_V2.preservation, POLICY_V2.professionalCredit, POLICY_V2.skillValue]).toEqual([0, 0, 0]);
    expect(POLICY_V2.version).toBe("score-m15-v2");
    expect(DEFAULT_POLICY).toBe(POLICY_V2);
    expect(SCORING_POLICIES["score-m15-v3"]).toBe(POLICY_V3);
    expect([POLICY_V3.preservation, POLICY_V3.professionalCredit, POLICY_V3.skillValue]).toEqual([0.3, 0.35, 0.05]);
  });
});

describe("M17 regression coverage (owner acceptance, 2026-12-07)", () => {
  it("AWS and Amazon Web Services are one skill in both directions", () => {
    const posting = matrixOf([req("R1", { terms: ["AWS"] })]);
    const evAlt = { ...ev, skills: [], experiences: [{ ...ev.experiences[0], technologies: ["Amazon Web Services"] }] };
    const ranked = rankSkills({ evidence: evAlt, matrix: posting, candidates: [], eligibleEntryIds: new Set([evAlt.experiences[0].id]) });
    expect(ranked.find((s) => s.name === "Amazon Web Services")!.requirementIds).toEqual(["R1"]);
  });

  it("skills configurations are deduplicated by their actual contents, not by row counts", () => {
    const o = (ids: string[], items: string[]) => ({ ids, skills: [{ group: "Languages", items }], awards: 0 });
    const opts = [o(["a"], ["Python", "Go"]), o(["a"], ["Python", "SQL"]), o(["a"], ["Python", "Go"]), o(["b"], ["Python", "Go"])];
    const kept = distinctOptions(opts, (x) => x);
    expect(kept).toHaveLength(3);
    expect(kept.map((k) => k.skills[0].items.join("+"))).toEqual(["Python+Go", "Python+SQL", "Python+Go"]);
  });

  it("a tie between skills configurations is broken by relevant skills, never by irrelevant ones (v2 keeps the tie)", () => {
    const ranked = [
      { name: "PostgreSQL", category: "databases", score: 0.9, requirementIds: ["R1"], basis: "accomplishment" as const },
      { name: "Docker", category: "devops", score: 0.7, requirementIds: [], basis: "accomplishment" as const, affinity: 1 },
      { name: "Photoshop", category: "tools", score: 0.6, requirementIds: [], basis: "claimed" as const, affinity: 0 },
    ];
    const small = [{ items: ["PostgreSQL"] }], relevant = [{ items: ["PostgreSQL", "Docker"] }], padded = [{ items: ["PostgreSQL", "Photoshop"] }];
    expect(skillsSectionValue(relevant, ranked, POLICY_V3)).toBeGreaterThan(skillsSectionValue(small, ranked, POLICY_V3));
    expect(skillsSectionValue(padded, ranked, POLICY_V3)).toBe(skillsSectionValue(small, ranked, POLICY_V3));
    expect(skillsSectionValue(relevant, ranked, POLICY_V2)).toBe(0);
  });

  it("compacts keep complete lists and refuse incomplete ones", () => {
    expect(compactOf("Built ingestion services in Python, Go, and Rust for sensor telemetry, reducing parsing time from 9 s to 2 s")).toBe("Built ingestion services in Python, Go, and Rust for sensor telemetry");
    expect(compactOf("Built ingestion services that parse raw telemetry, logs, and traces")).toBeNull();
    expect(endsCleanly("Built ingestion services that parse raw telemetry, logs,")).toBe(true); // endsCleanly alone is not enough: compactOf's enumeration check is
  });

  it("meaningful metric preservation: the full variant outranks a compact that drops the runtime result (v3 only); unrelated facts are not counted", () => {
    const m = matrixOf([req("R1")]);
    const full = { ...cand("full", "atco", { R1: 0.8 }, 3), accomplishmentGroupId: "u", preservedFactIds: ["u#metric:2–3 gb", "u#metric:600 mb", "u#metric:2 minutes", "u#metric:15 seconds"], omittedFactIds: [] };
    const compact = { ...cand("cmp", "atco", { R1: 0.8 }, 3), accomplishmentGroupId: "u", preservedFactIds: ["u#metric:2–3 gb", "u#metric:600 mb"], omittedFactIds: ["u#metric:2 minutes", "u#metric:15 seconds"] };
    const techOnly = { ...cand("tech", "atco", { R1: 0.8 }, 3), preservedFactIds: [], omittedFactIds: ["t#tech:power automate"] };
    const v3 = scoreCandidates([full, compact, techOnly], m, POLICY_V3), v2 = scoreCandidates([full, compact], m, POLICY_V2);
    expect(v3.get("full")!.U).toBeGreaterThan(v3.get("cmp")!.U);
    expect(v3.get("cmp")!.U / v3.get("full")!.U).toBeCloseTo(0.85, 6);
    expect(v3.get("tech")!.U).toBeCloseTo(v3.get("full")!.U, 6);
    expect(v2.get("full")!.U).toBe(v2.get("cmp")!.U);
  });

  it("a relevant project stays competitive against unrelated employment under the v3 professional floor", () => {
    const m = matrixOf([req("R1", { importance: 5 }), req("R2", { importance: 3, category: "preferred" })]);
    const kinds = new Map([["emp", "employment"], ["proj", "project"]]);
    const emp = cand("emp1", "emp", {}, 3); // deep but cites no requirement
    const proj = cand("proj1", "proj", { R1: 0.8 }, 3); // contextual match on an essential requirement
    const projT = cand("proj2", "proj", { R1: 0.35 }, 3); // transferable match only
    const s = scoreCandidates([emp, proj, projT], m, POLICY_V3, { entryKinds: kinds });
    expect(s.get("emp1")!.R).toBe(POLICY_V3.professionalCredit);
    expect(s.get("proj1")!.U).toBeGreaterThan(s.get("emp1")!.U);
    expect(s.get("proj2")!.U).toBeGreaterThanOrEqual(s.get("emp1")!.U);
    const F = (ids: string[]) => objective({ candidateIds: ids, discoverableText: "" }, s, m, POLICY_V3).F;
    expect(F(["proj1"])).toBeGreaterThan(F(["emp1"]));
  });
});

describe("M17 lean writer contract", () => {
  it("uses the same writing instructions; only the rating format line differs", () => {
    const strip = (t: string) => t.split("\n").filter((l) => !/^- (ratings|r):/.test(l) && !/^Output keys:/.test(l)).join("\n");
    expect(strip(WRITER_LEAN_SYSTEM)).toBe(strip(WRITER_SYSTEM));
    expect(WRITER_LEAN_SYSTEM).not.toMatch(/one-line reason/);
    expect(WRITER_LEAN_SYSTEM).toMatch(/technicalDepth: generic → tool use/); // anchors kept
  });

  it("numeric ratings are used (capped) without written reasons; the production contract still requires a reason", () => {
    const proxy = heuristicQuality("Reworked Power Automate workflows, cutting memory use from 2–3 GB to under 600 MB", { entryKind: "employment", technologies: ["Power Automate"] });
    const ai = { technicalDepth: { rating: 4 }, impact: { rating: 4 }, ownership: { rating: 3 }, specificity: { rating: 4 }, professionalContext: { rating: 3 } };
    const lean = capAiQuality(proxy, ai, "numeric");
    expect(lean.basis).toBe("ai_capped");
    for (const d of ["technicalDepth", "impact", "ownership", "specificity", "professionalContext"] as const) expect(lean.ratings[d]).toBe(Math.min(ai[d].rating, proxy.ratings[d] + 1));
    expect(capAiQuality(proxy, ai, "explained")).toEqual(proxy);
  });

  it("lean output keeps text, sources, variant identity and ratings; a malformed rating array falls back for that candidate only", () => {
    const raw = { c: [
      { s: ["U1"], v: "s", a: "performance", t: "Reworked workflows, cutting memory from 2–3 GB to under 600 MB", r: [3, 4, 3, 4, 3] },
      { s: ["U1", "U2"], v: "d", a: "data", t: "Merged bullet", r: [3, 2, 1] },
      { s: ["U2"], v: "c", a: "other", t: "Compact", r: [2.6, 1, 1, 0, 9] },
    ] };
    const parsed = writerLeanOutputSchema.safeParse(normalizeLeanWriterOutput(structuredClone(raw)));
    expect(parsed.success).toBe(true);
    const drafts = draftsFromLeanOutput(parsed.data!, new Map([["U1", "acc-1"], ["U2", "acc-2"]]), { origin: "ai", provider: "codex", model: "m", effort: "medium", promptVersion: "x", bankKey: "k" });
    expect(drafts.map((d) => [d.variant, d.sources.join("+"), d.ratingContract])).toEqual([["standard", "acc-1", "numeric"], ["detailed", "acc-1+acc-2", "numeric"], ["compact", "acc-2", "numeric"]]);
    expect(drafts[0].ratings!.impact!.rating).toBe(4);
    expect(drafts[1].ratings).toBeNull();
    expect(Object.values(drafts[2].ratings!).map((r) => r!.rating)).toEqual([3, 1, 1, 0, 4]);
  });

  it("the lean contract has its own cache key", () => {
    const base = { evidenceHash: "e", matrixKey: "m", unitIds: ["a"], source: "ai", model: "gpt-6.2-sol", effort: "medium" };
    expect(bankKey({ ...base, promptVersion: writerContractSpec("lean").version })).not.toBe(bankKey({ ...base, promptVersion: writerContractSpec("full").version }));
    expect(writerContractSpec("full").version).toBe("m15-writer-v1");
  });
});
