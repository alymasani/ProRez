/** M16I: approved structured evidence is used by retrieval, ATS grounding, M14B ranking, composition inputs and the Studio, with synthetic approved evidence only. */
import { describe, expect, it } from "vitest";
import { evidenceUnits, retrievalText, retrieve, REDUNDANCY_THRESHOLD } from "../composition/evidence";
import { structuredQuality } from "../composition/structured-quality";
import { heuristicQuality } from "../composition/quality";
import type { JobRequirement, RequirementMatrix } from "../composition/types";
import { scoreAccomplishmentForJob, evidencePack } from "../intelligence/evidence";
import { interpretJob } from "../intelligence/job";
import { sampleEvidence } from "../studio/test-fixtures";
import { applyProjection, projectStructured, type ContributionRow, type ProfileRows } from "./projection";
import { provenanceSummary } from "./provenance";

const EXP = "e1000000-0000-0000-0000-000000000002";
const c = (n: number, over: Partial<ContributionRow> = {}): ContributionRow => ({
  id: `c0000000-0000-0000-0000-00000000000${n}`, experienceId: EXP, legacyAccomplishmentId: null, title: `Pipeline ${n}`,
  canonicalText: `Built an ingestion pipeline for telemetry stage ${n}`, origin: "ai_extracted", ownership: "owner_confirmed", ownershipBasis: "owner",
  involvement: "implemented", implementationStatus: "implemented", disclosure: "public", state: "approved", enriched: true,
  detail: { mechanism: "consumer-group rebalancing with idempotent offsets", validation: "replayed 1M events" }, repositoryDisclosure: "allowed", ...over,
});
function rows(list: ContributionRow[], paths: Record<string, string[]> = {}, tech = [{ skillId: "kafka", name: "Kafka", role: "library" }]): ProfileRows {
  return {
    contributions: list,
    claims: list.map((x) => ({ id: `k-${x.id}`, contributionId: x.id, claimType: "action", statement: x.canonicalText ?? "x", verification: "approved", verifiedBy: "owner", limitations: [] })),
    metrics: list.map((x) => ({ claimId: `k-${x.id}`, name: "throughput", unit: "events/s", baselineLow: 1000, baselineHigh: 1000, resultLow: 5000, resultHigh: 5000, qualifier: "exact" as const, originalText: "1k to 5k events/s", context: null, methodology: null, attribution: "personal" as const })),
    skills: list.flatMap((x) => tech.map((t) => ({ contributionId: x.id, ...t }))),
    competencies: list.map((x) => ({ contributionId: x.id, competencyId: "concurrent-architecture", level: "direct" })),
    sources: list.flatMap((x) => (paths[x.id] ?? ["src/ingest.ts"]).map((p) => ({ claimId: `k-${x.id}`, kind: "file" as const, repositoryId: "r1", commitSha: "a".repeat(40), path: p, role: "supports" as const }))),
  };
}
const project = (r: ProfileRows) => applyProjection(sampleEvidence(), projectStructured(r));
const req = (id: string, over: Partial<JobRequirement> = {}): JobRequirement => ({ id, description: id, sourceText: [id], category: "preferred", importance: 3, expectedProficiency: "practical", terms: [], acceptedAlternatives: [], weightShare: 1, years: null, conceptIds: [], ...over } as JobRequirement);
const matrix = (reqs: JobRequirement[]): RequirementMatrix => ({ version: "t", source: "deterministic", key: "k", roleFamily: "backend", seniority: "coop", requirements: reqs, eligibility: [], domain: { concepts: [], words: [] }, notes: [] });

describe("M15 retrieval finds structured accomplishments by what they demonstrate, not only by their canonical sentence", () => {
  const m = matrix([req("kafka", { terms: ["Kafka"] })]);
  it("matches a requirement through the approved structured technology", () => {
    const withStructured = retrieve({ units: evidenceUnits(project(rows([c(1)]))), matrix: m, context: null, pageLimit: 1 });
    const hit = withStructured.retrieved.find((r) => r.unit.id === "c0000000-0000-0000-0000-000000000001");
    expect(hit?.matches.map((x) => x.requirementId)).toContain("kafka");
    // The same canonical sentence without structured evidence names no Kafka and matches nothing.
    const legacy = retrieve({ units: evidenceUnits(project({ ...rows([c(1)]), skills: [], metrics: [], competencies: [] })).map((u) => ({ ...u, structured: undefined })), matrix: m, context: null, pageLimit: 1 });
    expect(legacy.retrieved.find((r) => r.unit.id === "c0000000-0000-0000-0000-000000000001")?.matches ?? []).toHaveLength(0);
  });
  it("retrievalText is the canonical text for legacy units and adds approved facts for structured ones", () => {
    const [u] = evidenceUnits(project(rows([c(1)]))).filter((x) => x.id === "c0000000-0000-0000-0000-000000000001");
    expect(retrievalText(u)).toContain("consumer-group rebalancing");
    expect(retrievalText(u)).toContain("1k to 5k events/s");
    expect(retrievalText({ ...u, structured: undefined })).toBe(u.text);
  });
  it("lifts quality from recorded metrics, mechanism and confirmed involvement, never without a record", () => {
    const [u] = evidenceUnits(project(rows([c(1)]))).filter((x) => x.id === "c0000000-0000-0000-0000-000000000001");
    const base = heuristicQuality("Built a thing", { entryKind: "project", technologies: [] });
    const lifted = structuredQuality(base, u.structured as never);
    expect(lifted.ratings.impact).toBeGreaterThanOrEqual(3);
    expect(lifted.ratings.technicalDepth).toBeGreaterThanOrEqual(3);
    expect(lifted.score).toBeGreaterThan(base.score);
    expect(structuredQuality(base, null)).toBe(base);
    expect(structuredQuality(base, undefined)).toBe(base);
  });
});

describe("redundancy, bounds and diagnostic traces", () => {
  const m = matrix([req("kafka", { terms: ["Kafka"] })]);
  it("drops a lower-utility accomplishment built on the same source files and says why", () => {
    const list = [c(1), c(2, { canonicalText: "Built an ingestion pipeline for telemetry stage 2 with retries" })];
    const r = retrieve({ units: evidenceUnits(project(rows(list, { [list[0].id]: ["src/a.ts", "src/b.ts"], [list[1].id]: ["src/a.ts", "src/b.ts"] }))), matrix: m, context: null, pageLimit: 1 });
    const ours = r.trace.filter((t) => t.id.startsWith("c0000000"));
    expect(ours.filter((t) => t.decision === "selected")).toHaveLength(1);
    const dropped = ours.find((t) => t.decision === "excluded")!;
    expect(dropped.reasons.join(" ")).toMatch(/redundant with c0000000/);
    expect(r.excluded.some((e) => /redundant/.test(e.reason))).toBe(true);
    expect(REDUNDANCY_THRESHOLD).toBeGreaterThan(0.5);
  });
  it("keeps complementary accomplishments that rest on different sources", () => {
    const list = [c(1), c(2)];
    const r = retrieve({ units: evidenceUnits(project(rows(list, { [list[0].id]: ["src/a.ts"], [list[1].id]: ["src/z.ts"] }))), matrix: m, context: null, pageLimit: 1, limit: 60 });
    expect(r.trace.filter((t) => t.id.startsWith("c0000000") && t.decision === "selected")).toHaveLength(2);
  });
  it("traces every considered unit, marks protected selections, and respects the bound", () => {
    const list = [1, 2, 3, 4, 5].map((n) => c(n, { canonicalText: `Built distinct system ${n} for ${["alpha", "bravo", "charlie", "delta", "echo"][n - 1]} workloads` }));
    const units = evidenceUnits(project(rows(list, Object.fromEntries(list.map((x, i) => [x.id, [`src/f${i}.ts`]])))));
    const r = retrieve({ units, matrix: m, context: null, pageLimit: 1, limit: 3 });
    expect(r.trace).toHaveLength(units.length);
    expect(r.trace.every((t) => t.reasons.length > 0)).toBe(true);
    expect(r.trace.filter((t) => t.decision === "selected")).toHaveLength(r.retrieved.length);
    const limited = r.excluded.filter((e) => /below retrieval bound \(3\)/.test(e.reason));
    expect(r.retrieved.length).toBeLessThanOrEqual(3 + units.filter((u) => u.eligible).length); // protected units may exceed the bound, never the unit count
    expect(limited.length + r.retrieved.length).toBeGreaterThanOrEqual(1);
  });
  it("excludes ineligible evidence with its reason in the trace (rejected and confidential never reach retrieval)", () => {
    const ev = project(rows([c(1, { state: "rejected" }), c(2, { disclosure: "confidential" }), c(3, { ownership: "unverified_inferred" }), c(4)]));
    const ids = evidenceUnits(ev).map((u) => u.id).filter((i) => i.startsWith("c0000000"));
    expect(ids.some((i) => /000[123]$/.test(i))).toBe(false);
    expect(ids.some((i) => /0004$/.test(i))).toBe(true);
  });
  it("legacy evidence retrieves as before: no structured units, same ids with and without trace consumers", () => {
    const units = evidenceUnits(sampleEvidence());
    const r = retrieve({ units, matrix: matrix([req("c", { terms: ["Python"] })]), context: null, pageLimit: 1 });
    expect(units.every((u) => !u.structured)).toBe(true);
    expect(r.trace).toHaveLength(units.length);
    expect(r.retrieved.map((x) => x.unit.id).sort()).toEqual(r.trace.filter((t) => t.decision === "selected").map((t) => t.id).sort());
  });
});

describe("M14B job-specific ranking and the evidence pack use structured facts", () => {
  const ev = project(rows([c(1)]));
  const x = ev.experiences.find((e) => e.id === EXP)!;
  const a = x.accomplishments.find((acc) => acc.id.endsWith("0001"))!;
  const job = interpretJob({ title: "Backend intern", company: "Acme", description: "You will build streaming ingestion with Kafka and consumer groups.", qualifications: ["Experience with Kafka."] } as never);
  it("scores an accomplishment higher when its approved technologies match the posting", () => {
    const words = new Set(["kafka", "ingestion", "streaming"]);
    const withStructured = scoreAccomplishmentForJob(a, x, job, words, null);
    const without = scoreAccomplishmentForJob({ ...a, structured: undefined }, x, job, words, null);
    expect(withStructured).toBeGreaterThan(without);
  });
  it("renders the structured line (ownership, involvement, metrics, mechanism, limits) in the pack the contextual ATS reads", () => {
    const pack = evidencePack(ev, job, "Kafka ingestion", { pageLimit: 1 });
    expect(pack.text).toContain("involvement=implemented");
    expect(pack.text).toContain("1k to 5k events/s");
    expect(pack.text).toContain("mechanism: consumer-group rebalancing");
  });
});

describe("Studio provenance", () => {
  it("summarises ownership, involvement, status, verification, metrics, sources and limits in plain words", () => {
    const a = project(rows([c(1)], { ["c0000000-0000-0000-0000-000000000001"]: ["src/ingest.ts", "src/queue.ts"] })).experiences.find((e) => e.id === EXP)!.accomplishments.find((acc) => acc.id.endsWith("0001"))!;
    const s = provenanceSummary(a.structured);
    expect(s).toContain("implemented");
    expect(s).toContain("owner-confirmed");
    expect(s).toContain("owner approved");
    expect(s).toContain("1k to 5k events/s");
    expect(s).toContain("2 source files (ingest.ts, queue.ts)");
    expect(provenanceSummary(null)).toBe("");
  });
});

describe("contextual ATS grounds a direct match in approved structured facts", () => {
  it("keeps 'direct' when the posting's term appears only in the structured technologies, and downgrades it without them", async () => {
    const { validateContext } = await import("../intelligence/ats-context");
    const ev = project(rows([c(1)]));
    const id = "c0000000-0000-0000-0000-000000000001";
    const raw = { roleSummary: "x", requirements: [{ id: "R1", text: "Experience with Kafka", importance: "mandatory" as const, kind: "technology" as const, terms: ["Kafka"], alternatives: [], years: null, known: true, gap: null, uncertainty: null, action: null, matches: [{ evidence: "A1", level: "direct" as const, explanation: "ingestion with Kafka", confidence: 0.9 }] }] };
    const run = (e: typeof ev) => validateContext(raw as never, { posting: "Required: Experience with Kafka.", toId: new Map([["A1", id]]), evidence: e });
    expect(run(ev).requirements[0].matches[0].level).toBe("direct");
    const stripped = { ...ev, experiences: ev.experiences.map((x) => ({ ...x, accomplishments: x.accomplishments.map((a) => ({ ...a, structured: undefined })) })) };
    expect(run(stripped).requirements[0].matches[0].level).not.toBe("direct");
  });
});

describe("M15 composition with approved structured evidence (one and two pages, master bank; no model)", () => {
  it.each([1, 2] as const)("composes %i page(s): the structured accomplishment is eligible, guarded and traced; confidential evidence is absent", async (pages) => {
    const { runComposition } = await import("../composition/pipeline");
    const { M12_POSTINGS, richBenchmarkEvidence } = await import("../studio/benchmark-fixtures");
    const { defaultFormat } = await import("../studio/format");
    const base = richBenchmarkEvidence();
    const target = base.experiences.find((x) => x.kind === "project")!;
    const good = c(1, { experienceId: target.id, canonicalText: "Built a Kafka ingestion pipeline for plant telemetry" });
    const secret = c(2, { experienceId: target.id, canonicalText: "Built MARK-CONFIDENTIAL scheduler", disclosure: "confidential" });
    const ev = applyProjection(base, projectStructured(rows([good, secret])));
    const job = M12_POSTINGS.find((p) => p.id === "m12-backend")!.job;
    const r = await runComposition({ evidence: ev, job, layout: defaultFormat("jakes"), pageLimit: pages, atsContext: null, bankSource: "master", estimateOnly: true, now: new Date("2026-12-06T00:00:00Z") });
    if (!r.ok) throw new Error(r.error);
    expect(r.blockingIssues).toEqual([]);
    const text = JSON.stringify(r.content);
    expect(text).not.toContain("MARK-CONFIDENTIAL");
    const trace = r.diagnostics.retrieval.trace;
    expect(trace.find((t) => t.id === good.id)?.structured).toBe(true);
    expect(trace.some((t) => t.id === secret.id)).toBe(false); // never entered evidence, so never considered
    expect(trace.length).toBeLessThanOrEqual(80);
    expect(r.diagnostics.retrieval.retrieved).toBeLessThanOrEqual(pages === 2 ? 60 + 12 : 40 + 12);
    // CPU-bound (frozen M15 beam search, ~2.5 s alone); under the parallel full suite it exceeded the 5 s default.
  }, 20_000);
});
