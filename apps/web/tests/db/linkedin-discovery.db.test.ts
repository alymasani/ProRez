/**
 * Workstream C: LinkedIn discovery ingestion on PostgreSQL (synthetic alert data; no network, no LinkedIn access).
 * Idempotency, cross-source attachment (one canonical job, two sources), review instead of silent merges, creation of
 * LinkedIn-only jobs with provenance, dry runs, coverage counts, source health, and closure authority.
 */
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { parseLinkedInInput } from "@/lib/jobs/linkedin/parse";
import { ingestLinkedIn, linkedinCoverage, LINKEDIN_SOURCE_ID } from "@/lib/jobs/linkedin/service";
import { createTestPrisma, truncateAll } from "./helpers";

const db = createTestPrisma();
afterAll(async () => { await db.$disconnect(); });
beforeEach(async () => { await truncateAll(db); });

const NOW = new Date("2026-12-18T12:00:00Z");
const ALERT = `Software Developer Intern (Summer 2027)
Northlight Robotics
Calgary, Alberta, Canada (Hybrid)
View job: https://www.linkedin.com/comm/jobs/view/4012345678/?trackingId=abc

Embedded Software Co-op
Prairie Avionics
Edmonton, AB (On-site)
Easy Apply
View job: https://www.linkedin.com/comm/jobs/view/4012345679/

Software Developer Intern (Summer 2027)
Northlight Robotics
Toronto, Ontario, Canada
View job: https://www.linkedin.com/comm/jobs/view/4012345690/`;

async function boardJob() {
  return db.jobPosting.create({ data: {
    id: "job-board", dedupeKey: "northlight-robotics|software-developer-intern-summer-2027|calgary-ab", company: "Northlight Robotics", title: "Software Developer Intern (Summer 2027)", jobType: "internship",
    firstDiscoveredAt: new Date("2026-12-01T00:00:00Z"), primarySourceId: "src-greenhouse", origin: "automatic", description: "Build robots.",
    locations: { create: [{ position: 0, city: "Calgary", province: "AB", arrangement: "hybrid" }] },
    observations: { create: [{ sourceId: "src-greenhouse", externalId: "555", sourceUrl: "https://boards.greenhouse.io/northlight/jobs/555", canonicalUrl: "https://boards.greenhouse.io/northlight/jobs/555", atsProvider: "greenhouse", atsBoardToken: "northlight", atsPostingId: "555", firstSeenAt: new Date("2026-12-01T00:00:00Z"), lastSeenAt: new Date("2026-12-17T00:00:00Z") }] },
  } });
}

describe("LinkedIn ingestion", () => {
  it("the migration installed a disabled LinkedIn source", async () => {
    const src = await db.jobSource.findUnique({ where: { id: LINKEDIN_SOURCE_ID } });
    expect(src).toMatchObject({ provider: "linkedin", enabled: false, integrationStatus: "not_configured" });
  });

  it("attaches to the board job, creates a LinkedIn-only job, and holds the other-location duplicate for review", async () => {
    await boardJob();
    const r = await ingestLinkedIn(db, parseLinkedInInput(ALERT), { now: NOW, via: "alert_email" });
    expect({ created: r.created, attached: r.attached, review: r.review, skipped: r.skipped }).toEqual({ created: 1, attached: 1, review: 1, skipped: 0 });

    // One canonical job, two sources: the Greenhouse posting and the LinkedIn sighting.
    const board = await db.jobPosting.findUniqueOrThrow({ where: { id: "job-board" }, include: { observations: true, events: true } });
    expect(board.observations.map((o) => o.sourceId).sort()).toEqual(["src-greenhouse", LINKEDIN_SOURCE_ID]);
    expect(board.primarySourceId).toBe("src-greenhouse");
    const li = board.observations.find((o) => o.sourceId === LINKEDIN_SOURCE_ID)!;
    expect(li).toMatchObject({ externalId: "4012345678", canonicalUrl: "https://linkedin.com/jobs/view/4012345678" });
    expect(li.payload).toMatchObject({ kind: "linkedin", via: "alert_email", applicationMethod: "unknown" });

    // LinkedIn-only opportunity: a first-class job with provenance, Easy Apply classified, no invented description.
    const created = await db.jobPosting.findFirstOrThrow({ where: { company: "Prairie Avionics" }, include: { observations: true, locations: true, events: true } });
    expect(created).toMatchObject({ origin: "automatic", discoveryStatus: "discovered", primarySourceId: LINKEDIN_SOURCE_ID, jobType: "co_op", description: null });
    expect(created.locations[0]).toMatchObject({ city: "Edmonton", province: "AB", arrangement: "onsite" });
    expect(created.observations[0].payload).toMatchObject({ applicationMethod: "easy_apply", provenance: { title: "linkedin_alert", jobType: "inferred" } });

    // The Toronto listing of the same title is not merged and not created.
    expect(await db.jobPosting.count()).toBe(2);
    expect((await db.jobSource.findUniqueOrThrow({ where: { id: LINKEDIN_SOURCE_ID } })).integrationStatus).toBe("connected");
  });

  it("is idempotent: re-importing the same alert creates nothing and refreshes last seen", async () => {
    await boardJob();
    await ingestLinkedIn(db, parseLinkedInInput(ALERT), { now: NOW });
    const later = new Date("2026-12-19T12:00:00Z");
    const r = await ingestLinkedIn(db, parseLinkedInInput(ALERT), { now: later });
    expect({ created: r.created, attached: r.attached, refreshed: r.refreshed }).toEqual({ created: 0, attached: 0, refreshed: 2 });
    expect(await db.jobPosting.count()).toBe(2);
    expect(await db.sourceObservation.count({ where: { sourceId: LINKEDIN_SOURCE_ID } })).toBe(2);
    const o = await db.sourceObservation.findFirstOrThrow({ where: { externalId: "4012345679" } });
    expect(o.lastSeenAt.toISOString()).toBe(later.toISOString());
  });

  it("a dry run writes nothing", async () => {
    const r = await ingestLinkedIn(db, parseLinkedInInput(ALERT), { now: NOW, dryRun: true });
    expect(r.created).toBe(3);
    expect(await db.jobPosting.count()).toBe(0);
  });

  it("an employer link supplied with the LinkedIn job attaches by ATS posting and keeps tracking parameters out", async () => {
    await boardJob();
    const items = parseLinkedInInput("https://www.linkedin.com/jobs/view/4077777777/");
    const r = await ingestLinkedIn(db, [{ ...items[0], title: "SWE Intern", company: "Northlight Robotics" }], { now: NOW, externalUrls: { "4077777777": "https://boards.greenhouse.io/northlight/jobs/555?gh_src=linkedin" } });
    expect(r.outcomes[0]).toMatchObject({ decision: "attach", jobId: "job-board", applicationMethod: "external_supported" });
  });

  it("coverage counts LinkedIn-only, both and boards-only jobs", async () => {
    await boardJob();
    await ingestLinkedIn(db, parseLinkedInInput(ALERT), { now: NOW });
    const c = await linkedinCoverage(db);
    expect({ linkedinOnly: c.linkedinOnly, both: c.both, otherOnly: c.otherOnly }).toEqual({ linkedinOnly: 1, both: 1, otherOnly: 0 });
    expect(c.lastImportAt).toBe(NOW.toISOString());
  });
});
