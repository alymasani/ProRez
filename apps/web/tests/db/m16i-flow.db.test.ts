/**
 * M16I: approved structured evidence flows from PostgreSQL through the production loader into M15 units and retrieval, with synthetic evidence only.
 * Revocation, confidentiality, rejection, historical sources and cache keys are exercised end to end.
 */
import { createHash, randomUUID } from "node:crypto";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { evidenceUnits, retrieve } from "@/lib/composition/evidence";
import type { RequirementMatrix } from "@/lib/composition/types";
import { provenanceSummary } from "@/lib/profile/provenance";
import { reviewContribution } from "@/lib/repo-ai/service";
import { loadEvidence } from "@/lib/studio/master";
import { createTestPrisma, truncateAll } from "./helpers";

const db = createTestPrisma();
afterAll(() => db.$disconnect());
beforeEach(async () => { await truncateAll(db); process.env.PROREZ_INTEL_EVIDENCE = "structured"; });
afterAll(() => { delete process.env.PROREZ_INTEL_EVIDENCE; });
const sha = (s: string) => createHash("sha256").update(s).digest("hex");
const matrix: RequirementMatrix = { version: "t", source: "deterministic", key: "k", roleFamily: "backend", seniority: "coop", eligibility: [], domain: { concepts: [], words: [] }, notes: [],
  requirements: [{ id: "kafka", description: "Kafka", sourceText: ["Kafka"], category: "preferred", importance: 3, expectedProficiency: "practical", terms: ["Kafka"], acceptedAlternatives: [], conceptIds: [], weightShare: 1, years: null } as never] };

async function seedApproved(label: string, paths: string[], over: { disclosure?: string; state?: string; sourceStatus?: string } = {}) {
  const user = await db.appUser.create({ data: { authSubject: randomUUID(), role: "owner", email: `${label}-${randomUUID()}@t.test` } });
  const exp = await db.experience.create({ data: { userId: user.id, kind: "project", title: `${label} project`, source: "manual" } });
  const repo = await db.repository.create({ data: { userId: user.id, githubRepoId: BigInt(Math.floor(Math.random() * 1e9) + 1), owner: "o", name: `r-${label}`, visibility: "public", experienceId: exp.id, disclosure: "allowed" } });
  await db.skill.upsert({ where: { id: "kafka" }, update: {}, create: { id: "kafka", name: "Kafka", category: "Data" } });
  const text = "Built an ingestion pipeline for telemetry";
  const c = await db.contribution.create({ data: { userId: user.id, experienceId: exp.id, repositoryId: repo.id, title: label, origin: "ai_extracted", state: over.state ?? "approved", ownership: "owner_confirmed", involvement: "implemented", implementationStatus: "implemented", disclosure: over.disclosure ?? "public", sourceStatus: over.sourceStatus ?? "current", canonicalText: text, detail: { mechanism: "consumer-group rebalancing", validation: "replayed 1M events" } } });
  const claim = await db.evidenceClaim.create({ data: { userId: user.id, contributionId: c.id, claimType: "action", statement: text, statementHash: sha(text), verification: "approved", verifiedBy: "owner", limitations: ["single-node benchmark"] } });
  await db.evidenceMetric.create({ data: { userId: user.id, claimId: claim.id, name: "throughput", unit: "events/s", baselineLow: 1000, baselineHigh: 1000, resultLow: 5000, resultHigh: 5000, qualifier: "exact", originalText: "1k to 5k events/s", attribution: "personal" } });
  await db.contributionSkill.create({ data: { userId: user.id, contributionId: c.id, skillId: "kafka", role: "library", level: "direct" } });
  for (const p of paths) {
    const src = await db.evidenceSource.create({ data: { userId: user.id, kind: "file", repositoryId: repo.id, commitSha: "a".repeat(40), path: p, contentHash: sha(p), trust: "deterministic", sourceKey: `${repo.id}:${p}` } });
    await db.claimSource.create({ data: { userId: user.id, claimId: claim.id, sourceId: src.id, role: "supports" } });
  }
  return { user, exp, repo, c };
}
const units = async (userId: string) => evidenceUnits(await loadEvidence(db, userId));

describe("structured evidence from the database reaches M15 retrieval", () => {
  it("is loaded with its metrics, technologies, mechanism, limits and sources, and found by its structured technology", async () => {
    const s = await seedApproved("a", ["src/ingest.ts", "src/queue.ts"]);
    const u = (await units(s.user.id)).find((x) => x.id === s.c.id)!;
    expect(u.structured).toBeTruthy();
    expect(u.facts.some((f) => f.kind === "metric" && f.text.includes("5k"))).toBe(true);
    expect(u.limitations).toContain("single-node benchmark");
    const r = retrieve({ units: await units(s.user.id), matrix, context: null, pageLimit: 1 });
    expect(r.retrieved.find((x) => x.unit.id === s.c.id)?.matches.map((m) => m.requirementId)).toContain("kafka");
    const ev = await loadEvidence(db, s.user.id);
    const prov = provenanceSummary(ev.experiences[0].accomplishments.find((a) => a.id === s.c.id)!.structured);
    expect(prov).toContain("2 source files");
    expect(prov).toContain("owner approved");
  });
  it("attributes the accomplishment only to its own experience and user", async () => {
    const a = await seedApproved("a", ["src/a.ts"]); const b = await seedApproved("b", ["src/b.ts"]);
    const eva = await loadEvidence(db, a.user.id);
    expect(eva.experiences.flatMap((x) => x.accomplishments).map((x) => x.id)).toEqual([a.c.id]);
    expect(eva.experiences.find((x) => x.id === a.exp.id)!.accomplishments.some((x) => x.id === b.c.id)).toBe(false);
  });
  it("revocation and confidentiality remove it from units and retrieval on the very next read, and change the cache hash", async () => {
    const s = await seedApproved("a", ["src/a.ts"]);
    const before = (await loadEvidence(db, s.user.id)).hash;
    expect((await units(s.user.id)).some((x) => x.id === s.c.id)).toBe(true);
    const r = await reviewContribution(db, s.user.id, s.c.id, { type: "set_disclosure", disclosure: "confidential" } as never);
    expect(r.ok).toBe(true);
    expect((await units(s.user.id)).some((x) => x.id === s.c.id)).toBe(false);
    expect(retrieve({ units: await units(s.user.id), matrix, context: null, pageLimit: 1 }).retrieved.some((x) => x.unit.id === s.c.id)).toBe(false);
    expect((await loadEvidence(db, s.user.id)).hash).not.toBe(before);
  });
  it("rejected and unapproved evidence never becomes a unit; changed sources keep approved work available (historical)", async () => {
    const rej = await seedApproved("r", ["x.ts"], { state: "rejected" }); const pend = await seedApproved("p", ["y.ts"], { state: "needs_review" });
    expect((await units(rej.user.id)).some((x) => x.id === rej.c.id)).toBe(false);
    expect((await units(pend.user.id)).some((x) => x.id === pend.c.id)).toBe(false);
    const hist = await seedApproved("h", ["z.ts"], { sourceStatus: "changed" });
    expect((await units(hist.user.id)).some((x) => x.id === hist.c.id)).toBe(true);
  });
  it("a repository re-sync alone (new commit on a source) does not change the generation hash, a corrected metric does", async () => {
    const s = await seedApproved("a", ["src/a.ts"]);
    const h0 = (await loadEvidence(db, s.user.id)).hash;
    const claim = await db.evidenceClaim.findFirstOrThrow({ where: { userId: s.user.id } });
    const src = await db.evidenceSource.create({ data: { userId: s.user.id, kind: "file", repositoryId: s.repo.id, commitSha: "b".repeat(40), path: "src/a.ts", contentHash: sha("src/a.ts v2"), trust: "deterministic", sourceKey: `${s.repo.id}:src/a.ts:v2` } });
    await db.claimSource.create({ data: { userId: s.user.id, claimId: claim.id, sourceId: src.id, role: "supports" } });
    expect((await loadEvidence(db, s.user.id)).hash).toBe(h0);
    await db.evidenceMetric.updateMany({ where: { userId: s.user.id }, data: { resultLow: 6000, resultHigh: 6000, originalText: "1k to 6k events/s" } });
    expect((await loadEvidence(db, s.user.id)).hash).not.toBe(h0);
  });
});
