/**
 * Workstream C16–C21: discovery coverage diagnosis and self-improving source discovery on PostgreSQL (synthetic data;
 * no network, no LinkedIn access). LinkedIn jobs whose employer link resolves to Workday are diagnosed against the
 * monitored career sites (reason codes), unmonitored sites are proposed to the existing discovery workflow exactly
 * once, and a later board sync of that site attaches to the same canonical job (no duplicate).
 */
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { parseLinkedInInput } from "@/lib/jobs/linkedin/parse";
import { ingestLinkedIn, linkedinCoverage, LINKEDIN_SOURCE_ID } from "@/lib/jobs/linkedin/service";
import { diagnoseCoverage } from "@/lib/jobs/coverage/diagnose";
import { ingestPosting } from "@/lib/ats/sync";
import { normalizePosting } from "@/lib/ats/normalize";
import { createTestPrisma, truncateAll } from "./helpers";

const db = createTestPrisma();
// The LinkedIn source row is installed by a migration and survives truncation: restore it for other files.
const resetSource = () => db.jobSource.updateMany({ where: { id: LINKEDIN_SOURCE_ID }, data: { integrationStatus: "not_configured", lastCheckedAt: null } });
afterAll(async () => { await resetSource(); await db.$disconnect(); });
beforeEach(async () => { await truncateAll(db); await resetSource(); });

const NOW = new Date("2026-12-18T12:00:00Z");
const WD = "https://acme.wd3.myworkdayjobs.com/en-US/External/job/Toronto-ON/Software-Developer-Intern_R123";
const WD2 = "https://acme.wd3.myworkdayjobs.com/en-US/External/job/Waterloo-ON/Firmware-Intern_R124";
const alert = (id: string, title = "Software Developer Intern", loc = "Toronto, Ontario, Canada") => `${title}
Acme Robotics
${loc}
View job: https://www.linkedin.com/comm/jobs/view/${id}/`;

async function board(token: string, over: Record<string, unknown> = {}) {
  const site = token.split("/")[1];
  const checked = (over.lastSuccessAt as Date | undefined) ? { lastCheckedAt: new Date("2026-12-18T23:00:00Z") } : {};
  return db.employerBoard.create({ data: { provider: "workday", employerName: "Acme Robotics", boardToken: token, boardUrl: `https://acme.wd3.myworkdayjobs.com/${site}`, ...checked, ...over } });
}

describe("coverage diagnosis through LinkedIn ingestion", () => {
  it("an unmonitored employer is diagnosed and its career site proposed to discovery once (idempotent)", async () => {
    const r = await ingestLinkedIn(db, parseLinkedInInput(alert("4100000001")), { now: NOW, externalUrls: { "4100000001": WD } });
    expect(r.created).toBe(1);
    expect(r.outcomes[0].coverage).toMatchObject({ reason: "EMPLOYER_NOT_MONITORED", area: "source_coverage", sourceProposed: true });
    expect(r.sourcesProposed).toBe(1);

    const cands = await db.discoveryCandidate.findMany({ include: { evidence: true } });
    expect(cands).toHaveLength(1);
    expect(cands[0]).toMatchObject({ provider: "workday", boardToken: "acme.wd3/external", source: "manual", status: "discovered" });
    expect(cands[0].evidence[0]).toMatchObject({ type: "routed_to_ats", status: "unvalidated" });

    // A second LinkedIn job on the same career site: same candidate, new evidence, nothing re-proposed.
    const r2 = await ingestLinkedIn(db, parseLinkedInInput(alert("4100000002", "Firmware Intern", "Waterloo, Ontario, Canada")), { now: NOW, externalUrls: { "4100000002": WD2 } });
    expect(r2.sourcesProposed).toBe(0);
    expect(r2.outcomes[0].coverage?.sourceProposed).toBe(true);
    expect(await db.discoveryCandidate.count()).toBe(1);
    expect(await db.discoveryEvidence.count()).toBe(2);

    // Re-importing the first job: already linked, no new diagnosis or evidence.
    const r3 = await ingestLinkedIn(db, parseLinkedInInput(alert("4100000001")), { now: NOW, externalUrls: { "4100000001": WD } });
    expect(r3.outcomes[0]).toMatchObject({ decision: "already_linked" });
    expect(r3.outcomes[0].coverage).toBeUndefined();
    expect(await db.discoveryEvidence.count()).toBe(2);

    // The diagnosis is kept as provenance and aggregated for diagnostics.
    const li = await db.sourceObservation.findFirstOrThrow({ where: { sourceId: LINKEDIN_SOURCE_ID, externalId: "4100000001" } });
    expect(li.payload).toMatchObject({ coverage: { reason: "EMPLOYER_NOT_MONITORED", sourceProposed: true } });
    expect((await linkedinCoverage(db)).missReasons).toEqual({ EMPLOYER_NOT_MONITORED: 2 });
  });

  it("dry runs diagnose without proposing or writing anything", async () => {
    const r = await ingestLinkedIn(db, parseLinkedInInput(alert("4100000001")), { now: NOW, dryRun: true, externalUrls: { "4100000001": WD } });
    expect(r.outcomes[0].coverage).toMatchObject({ reason: "EMPLOYER_NOT_MONITORED", sourceProposed: false });
    expect(await db.discoveryCandidate.count()).toBe(0);
    expect(await db.jobPosting.count()).toBe(0);
  });

  it("another career site of the same Workday tenant is monitored: CAREER_SITE_NOT_MONITORED, and the new site is proposed", async () => {
    await board("acme.wd3/students");
    const r = await ingestLinkedIn(db, parseLinkedInInput(alert("4100000001")), { now: NOW, externalUrls: { "4100000001": WD } });
    expect(r.outcomes[0].coverage).toMatchObject({ reason: "CAREER_SITE_NOT_MONITORED", sourceProposed: true });
    expect(r.outcomes[0].coverage?.detail).toMatch(/acme\.wd3\/students/);
    expect(await db.discoveryCandidate.count()).toBe(1);
  });

  it("a monitored site behind a bot challenge is SOURCE_UNAVAILABLE (not re-proposed); a recorded filter is reported as such", async () => {
    const b = await board("acme.wd3/external", { lastErrorCode: "bot_challenge", lastErrorMessage: "challenge", lastSuccessAt: new Date("2026-12-05T00:00:00Z") });
    const r = await ingestLinkedIn(db, parseLinkedInInput(alert("4100000001")), { now: NOW, externalUrls: { "4100000001": WD } });
    expect(r.outcomes[0].coverage).toMatchObject({ reason: "SOURCE_UNAVAILABLE", sourceProposed: false });
    expect(await db.discoveryCandidate.count()).toBe(0);

    await db.employerBoard.update({ where: { id: b.id }, data: { lastErrorCode: null, lastErrorMessage: null, lastSuccessAt: new Date("2026-12-18T18:00:00Z"), lastCheckedAt: new Date("2026-12-18T18:00:00Z") } });
    await db.boardSyncRun.create({ data: { boardId: b.id, status: "succeeded", complete: true, startedAt: new Date("2026-12-18T18:00:00Z"), finishedAt: new Date("2026-12-18T18:01:00Z"), durationMs: 60000, details: [
      { postingId: "other_r1", kind: "skipped", message: "Senior or leadership role" },
      { postingId: "firmware-intern_r124", kind: "skipped", message: "Mentions Canada without a province or remote eligibility" },
    ] } });
    const d = await diagnoseCoverage(db, { externalUrl: WD2, title: "Firmware Intern", company: "Acme Robotics", locationText: "Waterloo, ON", seenAt: NOW });
    expect(d).toMatchObject({ reason: "LOCATION_FILTER_EXCLUDED", predicted: false, postingId: "firmware-intern_r124" });
  });

  it("a later sync of the proposed career site attaches to the LinkedIn-created job: one canonical job, three sightings", async () => {
    const r = await ingestLinkedIn(db, parseLinkedInInput(alert("4100000001")), { now: NOW, externalUrls: { "4100000001": WD } });
    const jobId = r.outcomes[0].jobId!;
    const b = await board("acme.wd3/external", { lastSuccessAt: NOW });
    const posting = {
      postingId: "software-developer-intern_r123", title: "Software Developer Intern", url: WD, descriptionText: "Build robot software in TypeScript. ".repeat(20), descriptionFetched: true,
      locationTexts: ["Toronto, ON"], structuredLocations: [], workplace: null, employmentType: "Full time", department: null, metadata: { requisitionId: "R123" },
    };
    const n = normalizePosting(posting as never, "Acme Robotics");
    expect(n.ok).toBe(true);
    if (!n.ok) return;
    const out = await ingestPosting(db, { boardId: b.id, provider: "workday", boardToken: "acme.wd3/external", posting: posting as never, job: n.job, now: new Date("2026-12-18T18:00:00Z") });
    expect(out.jobId).toBe(jobId);
    expect(await db.jobPosting.count()).toBe(1);
    const d = await diagnoseCoverage(db, { externalUrl: WD, title: "Software Developer Intern", company: "Acme Robotics", locationText: "Toronto, ON", seenAt: NOW });
    expect(d).toMatchObject({ jobId });
    expect(["FOUND", "RECOMMENDATION_FILTERED"]).toContain(d.reason);
  });
});
