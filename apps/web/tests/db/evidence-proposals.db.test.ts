/**
 * Owner-review evidence proposals on PostgreSQL (synthetic data, 0 model calls): applying creates needs_review
 * contributions only, is idempotent, never touches an owner-reviewed proposal, skips entries the owner has not created,
 * and leaves résumé evidence (and its hash) unchanged until the owner approves.
 */
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { applyProposals, planProposals, proposalKey, type ProposalManifest } from "@/lib/profile/evidence-proposals";
import { loadEvidenceAuthoritative } from "@/lib/studio/master";
import { createTestPrisma, truncateAll } from "./helpers";
import { seedOwner } from "./m20-seed";

const db = createTestPrisma();
afterAll(async () => { await db.$disconnect(); });

async function setup() {
  await truncateAll(db);
  const userId = await seedOwner(db);
  const exp = await db.experience.create({ data: { userId, kind: "project", title: "Example Platform", description: "", technologies: ["TypeScript"] } });
  await db.resumeAccomplishment.create({ data: { userId, experienceId: exp.id, text: "Built an example service in TypeScript", verification: "verified", position: 0 } });
  return { userId, expId: exp.id };
}
const manifest = (expId: string): ProposalManifest => ({
  version: 1, generatedAt: "2026-12-21", source: "synthetic",
  proposals: [
    { key: "owner-tests", experienceId: expId, experienceHint: "Example Platform", repository: null, title: "Wrote an end-to-end test suite for the example service", attribution: "owner_authored", involvement: "tested", implementationStatus: "tested", basis: "The owner's own commits (git authorship).", technologies: ["Playwright"], limitations: [], questions: [] },
    { key: "team-deploy", experienceId: expId, experienceHint: "Example Platform", repository: null, title: "Worked on the team deployment pipeline", attribution: "teammate_authored", involvement: "collaborated", implementationStatus: "implemented", basis: "Git credits a teammate for every deploy file.", technologies: ["Terraform"], limitations: [], questions: ["What did you personally do?"] },
    { key: "no-entry", experienceId: null, experienceHint: "New course project", repository: null, title: "Built a classifier comparison pipeline", attribution: "owner_authored", involvement: "implemented", implementationStatus: "experimental", basis: "The owner's own initial commit.", technologies: [], limitations: [], questions: [] },
  ],
});

describe("owner-review evidence proposals", () => {
  let ctx: { userId: string; expId: string };
  beforeEach(async () => { ctx = await setup(); });

  it("a dry run writes nothing", async () => {
    const before = await db.contribution.count();
    const plan = await planProposals(db, ctx.userId, manifest(ctx.expId));
    expect(plan.map((s) => s.action)).toEqual(["create", "create", "skip"]);
    expect(await db.contribution.count()).toBe(before);
  });

  it("creates needs_review contributions only, with team ownership for teammate-authored work, and never changes evidence", async () => {
    const evBefore = await loadEvidenceAuthoritative(db, ctx.userId);
    const r = await applyProposals(db, ctx.userId, manifest(ctx.expId));
    expect(r).toMatchObject({ created: 2, skipped: 1 });
    const rows = await db.contribution.findMany({ where: { userId: ctx.userId, proposalKey: { startsWith: "owner-proposal:" } }, orderBy: { title: "asc" } });
    expect(rows.every((c) => c.state === "needs_review" && c.origin === "github_deterministic")).toBe(true);
    expect(rows.some((c) => c.ownership === "owner_confirmed")).toBe(false);
    expect(rows.find((c) => c.proposalKey === proposalKey("team-deploy"))).toMatchObject({ ownership: "team", involvement: "collaborated" });
    expect(await db.evidenceClaim.count({ where: { userId: ctx.userId, verification: { not: "needs_review" } } })).toBe(0);
    const evAfter = await loadEvidenceAuthoritative(db, ctx.userId);
    expect(evAfter.hash).toBe(evBefore.hash); // unapproved proposals are invisible to résumé generation
    expect(evAfter.experiences.flatMap((x) => x.accomplishments).map((a) => a.text)).toEqual(evBefore.experiences.flatMap((x) => x.accomplishments).map((a) => a.text));
  });

  it("is idempotent and never touches a proposal the owner reviewed", async () => {
    await applyProposals(db, ctx.userId, manifest(ctx.expId));
    await db.contribution.updateMany({ where: { userId: ctx.userId, proposalKey: proposalKey("owner-tests") }, data: { state: "rejected", ownerEditedAt: new Date() } });
    const again = await applyProposals(db, ctx.userId, manifest(ctx.expId));
    expect(again).toMatchObject({ created: 0, existing: 2, skipped: 1 });
    expect((await db.contribution.findFirst({ where: { proposalKey: proposalKey("owner-tests") } }))!.state).toBe("rejected");
    expect(await db.contribution.count({ where: { userId: ctx.userId, proposalKey: { startsWith: "owner-proposal:" } } })).toBe(2);
  });

  it("refuses a manifest that breaks an attribution rule, writing nothing", async () => {
    const bad = manifest(ctx.expId);
    bad.proposals[1] = { ...bad.proposals[1], involvement: "implemented" };
    await expect(applyProposals(db, ctx.userId, bad)).rejects.toThrow(/teammate-authored/);
    expect(await db.contribution.count({ where: { userId: ctx.userId, proposalKey: { startsWith: "owner-proposal:" } } })).toBe(0);
  });
});
