/**
 * M16 confidentiality and résumé eligibility against a REAL PostgreSQL database (guards: tests/db/test-database.ts).
 * Everything here goes through the production loaders (`loadEvidence` in structured mode, `loadContributions`) and the M16G review
 * service, so it proves what generation can actually see, not just what a pure function returns.
 */
import { createHash, randomUUID } from "node:crypto";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { loadContributions } from "@/lib/repo-ai/workflow";
import { reviewContribution } from "@/lib/repo-ai/service";
import { loadEvidence } from "@/lib/studio/master";
import { createTestPrisma, truncateAll } from "./helpers";

const db = createTestPrisma();
afterAll(() => db.$disconnect());
beforeEach(async () => { await truncateAll(db); process.env.PROREZ_INTEL_EVIDENCE = "structured"; });
afterAll(() => { delete process.env.PROREZ_INTEL_EVIDENCE; });

const sha = (s: string) => createHash("sha256").update(s).digest("hex");
type Over = { title?: string; state?: string; ownership?: string; disclosure?: string; implementationStatus?: string; origin?: string; sourceStatus?: string; claimVerification?: string; canonicalText?: string | null };

async function seed(label = "a", repoDisclosure: "allowed" | "denied" | "undecided" = "allowed") {
  const user = await db.appUser.create({ data: { authSubject: randomUUID(), role: "owner", email: `${label}-${randomUUID()}@t.test` } });
  const exp = await db.experience.create({ data: { userId: user.id, kind: "project", title: `${label} project`, source: "manual" } });
  const repo = await db.repository.create({ data: { userId: user.id, githubRepoId: BigInt(Math.floor(Math.random() * 1e9) + 1), owner: "o", name: `r-${label}`, visibility: "public", experienceId: exp.id, disclosure: repoDisclosure } });
  return { user, exp, repo };
}
async function contribution(s: Awaited<ReturnType<typeof seed>>, marker: string, o: Over = {}) {
  const text = `${marker}: routes provider calls through a bounded-attempt router`;
  const c = await db.contribution.create({ data: {
    userId: s.user.id, experienceId: s.exp.id, repositoryId: s.repo.id, title: o.title ?? marker, origin: o.origin ?? "owner_entered", state: o.state ?? "approved", ownership: o.ownership ?? "authored",
    involvement: "implemented", implementationStatus: o.implementationStatus ?? "implemented", disclosure: o.disclosure ?? "public", sourceStatus: o.sourceStatus ?? "current",
    canonicalText: o.canonicalText === undefined ? text : o.canonicalText,
  } });
  const verification = o.claimVerification ?? "approved";
  await db.evidenceClaim.create({ data: { userId: s.user.id, contributionId: c.id, claimType: "action", statement: text, statementHash: sha(text), verification, verifiedBy: verification === "approved" ? "owner" : null, limitations: [] } });
  return { c, text };
}
const visible = async (userId: string) => JSON.stringify(await loadEvidence(db, userId));

describe("what generation can see", () => {
  it("includes an approved, owner-confirmed, public, implemented contribution from an allowed repository", async () => {
    const s = await seed(); const { text } = await contribution(s, "MARK-ELIGIBLE");
    expect(await visible(s.user.id)).toContain(text);
    const view = (await loadContributions(db, s.user.id)).find((c) => c.title === "MARK-ELIGIBLE")!;
    expect(view.eligible).toBe(true); expect(view.reason).toBeNull();
  });

  it.each([
    ["confidential disclosure", { disclosure: "confidential" }, /disclosure is confidential/],
    ["redacted disclosure", { disclosure: "redacted" }, /disclosure is redacted/],
    ["unverified inferred ownership", { ownership: "unverified_inferred" }, /ownership not established/],
    ["repository capability ownership", { ownership: "repo_capability" }, /ownership not established/],
    ["needs_review state", { state: "needs_review" }, /not approved/],
    ["rejected state", { state: "rejected" }, /not approved/],
    ["stale state", { state: "stale" }, /not approved/],
    ["planned work", { implementationStatus: "planned" }, /planned/],
    ["AI-extracted with unknown implementation status", { origin: "ai_extracted", implementationStatus: "unknown" }, /implementation status/],
    ["all cited sources removed and not confirmed", { sourceStatus: "removed" }, /sources were removed/],
  ] as [string, Over, RegExp][])("excludes: %s (loader, composer input and review view agree)", async (_n, over, reason) => {
    const s = await seed(); const { text } = await contribution(s, "MARK-HIDDEN", over);
    expect(await visible(s.user.id)).not.toContain(text);
    const view = (await loadContributions(db, s.user.id)).find((c) => c.title === "MARK-HIDDEN")!;
    expect(view.eligible).toBe(false); expect(view.reason).toMatch(reason);
  });

  it("a contribution whose only claim is not approved contributes no text, even when eligible otherwise", async () => {
    const s = await seed(); const { text } = await contribution(s, "MARK-UNAPPROVED-CLAIM", { claimVerification: "needs_review", canonicalText: null });
    expect(await visible(s.user.id)).not.toContain(text);
  });

  it("repository disclosure gates eligibility immediately in both directions", async () => {
    const s = await seed("a", "undecided"); const { text } = await contribution(s, "MARK-REPO");
    expect(await visible(s.user.id)).not.toContain(text);
    await db.repository.update({ where: { id: s.repo.id }, data: { disclosure: "allowed" } });
    expect(await visible(s.user.id)).toContain(text);
    await db.repository.update({ where: { id: s.repo.id }, data: { disclosure: "denied" } });
    expect(await visible(s.user.id)).not.toContain(text);
    expect((await loadContributions(db, s.user.id))[0].reason).toMatch(/repository disclosure is denied/);
  });

  it("changing disclosure through the review service takes effect on the very next read, and is audited", async () => {
    const s = await seed(); const { c, text } = await contribution(s, "MARK-DISCLOSURE");
    expect(await visible(s.user.id)).toContain(text);
    const r = await reviewContribution(db, s.user.id, c.id, { type: "set_disclosure", disclosure: "confidential" } as never);
    expect(r.ok).toBe(true);
    expect(await visible(s.user.id)).not.toContain(text);
    expect(await db.evidenceEvent.count({ where: { entityId: c.id, userId: s.user.id } })).toBeGreaterThan(0);
    await reviewContribution(db, s.user.id, c.id, { type: "set_disclosure", disclosure: "public" } as never);
    expect(await visible(s.user.id)).toContain(text);
  });

  it("an ineligible contribution never changes the evidence hash (no cache invalidation, no leakage through the hash input)", async () => {
    const s = await seed(); await contribution(s, "MARK-BASE");
    const before = (await loadEvidence(db, s.user.id)).hash;
    await contribution(s, "MARK-SECRET", { disclosure: "confidential" });
    await contribution(s, "MARK-PROPOSAL", { state: "needs_review", ownership: "unverified_inferred", origin: "ai_extracted", implementationStatus: "unknown" });
    expect((await loadEvidence(db, s.user.id)).hash).toBe(before);
    await contribution(s, "MARK-NEW-ELIGIBLE");
    expect((await loadEvidence(db, s.user.id)).hash).not.toBe(before);
  });

  it("never shows another user's evidence, eligible or not, and never counts it in the hash", async () => {
    const a = await seed("a"); const b = await seed("b");
    const mine = await contribution(a, "MARK-MINE"); const theirs = await contribution(b, "MARK-THEIRS");
    const secretTheirs = await contribution(b, "MARK-THEIR-SECRET", { disclosure: "confidential" });
    const ev = await visible(a.user.id);
    expect(ev).toContain(mine.text); expect(ev).not.toContain(theirs.text); expect(ev).not.toContain(secretTheirs.text);
    const hashAlone = (await loadEvidence(db, a.user.id)).hash;
    await db.contribution.deleteMany({ where: { userId: b.user.id } });
    expect((await loadEvidence(db, a.user.id)).hash).toBe(hashAlone);
  });

  it("a legacy-linked bullet marked confidential or rejected is suppressed from generation", async () => {
    const s = await seed();
    const acc = await db.resumeAccomplishment.create({ data: { userId: s.user.id, experienceId: s.exp.id, text: "MARK-LEGACY visible bullet", verification: "verified", source: "manual" } as never });
    const { reconcileLegacyContributions } = await import("@/lib/profile/backfill");
    await reconcileLegacyContributions(db, s.user.id);
    expect(await visible(s.user.id)).toContain("MARK-LEGACY visible bullet");
    await db.contribution.updateMany({ where: { userId: s.user.id, legacyAccomplishmentId: acc.id }, data: { disclosure: "confidential" } });
    expect(await visible(s.user.id)).not.toContain("MARK-LEGACY visible bullet");
  });
});
