/**
 * Milestone 3E job-level revalidation against real PostgreSQL: claims, leases,
 * crash recovery, closure confirmation, reopening, history, and compatibility
 * with complete-snapshot reconciliation. Pages are in-memory fakes.
 */
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { syncBoard } from "@/lib/ats/sync";
import { fakeSite, fakeWorkday, type FakePage } from "@/lib/careers/__fixtures__/fake";
import { claimRevalidations, DEFAULT_REVALIDATION_CONFIG, requestRevalidation, revalidateObservation, runDueRevalidations, type RevalidateDeps } from "@/lib/careers/revalidate";
import { createTestPrisma, truncateAll } from "./helpers";

const db = createTestPrisma();
afterAll(() => db.$disconnect());
let clock = new Date("2030-06-01T12:00:00Z");
const now = () => new Date(clock);
const advance = (h: number) => (clock = new Date(clock.getTime() + h * 3_600_000));

const DESC = "About the role: you will build backend services. Responsibilities include writing tests and code reviews. Qualifications: TypeScript experience. Apply with your application. ".repeat(3);
const jobLd = (title: string, id: string, url: string) => ({
  "@context": "https://schema.org", "@type": "JobPosting", title, description: DESC, identifier: id, url, hiringOrganization: { "@type": "Organization", name: "Acme" },
  jobLocation: { "@type": "Place", address: { addressLocality: "Toronto", addressRegion: "ON", addressCountry: "CA" } }, employmentType: "INTERN",
});
const listing = (jobs: unknown[], extra = "") => `<html><body><main><h1>Careers</h1>${extra}</main><script type="application/ld+json">${JSON.stringify(jobs)}</script></body></html>`;
const A = "https://acme.ca/careers/a1";
const B = "https://acme.ca/careers/b2";
const pages: Record<string, FakePage> = {};
const site = fakeSite(pages);
const transport = { ...fakeWorkday({}), site: () => site };
const deps = (owner = "w1"): RevalidateDeps => ({ prisma: db, site, config: DEFAULT_REVALIDATION_CONFIG, owner, now, random: () => 0.5 });

let boardId: string;
beforeEach(async () => {
  await truncateAll(db);
  clock = new Date("2030-06-01T12:00:00Z");
  for (const k of Object.keys(pages)) delete pages[k];
  pages["https://acme.ca/careers"] = listing([jobLd("Software Developer Co-op", "A1", A), jobLd("Firmware Intern", "B2", B)], '<button class="pagination">Load more</button>');
  pages[A] = `<html><body><main><h1>Software Developer Co-op</h1>${DESC}</main></body></html>`;
  pages[B] = `<html><body><main><h1>Firmware Intern</h1>${DESC}</main></body></html>`;
  boardId = (await db.employerBoard.create({ data: { provider: "company_site", employerName: "Acme", boardToken: "acme.ca/careers", boardUrl: "https://acme.ca/careers", nextSyncAt: now() } })).id;
  const s = await syncBoard(db, boardId, { transport, now });
  if (!s.ok || s.value.created !== 2 || s.value.complete) throw new Error("setup sync failed");
});

const obsB = () => db.sourceObservation.findFirstOrThrow({ where: { atsPostingId: "id:b2" }, include: { job: true, revalidations: { orderBy: { checkedAt: "asc" } } } });

describe("revalidation", () => {
  it("claims eligible sightings atomically: concurrent workers get disjoint sets; leases are recovered after a crash", async () => {
    const [a, b] = await Promise.all([claimRevalidations(db, { owner: "w1", now: now(), limit: 1, leaseMs: 60_000, staleSnapshotDays: 7 }), claimRevalidations(db, { owner: "w2", now: now(), limit: 5, leaseMs: 60_000, staleSnapshotDays: 7 })]);
    expect(a.length + b.length).toBe(2);
    expect(new Set([...a, ...b]).size).toBe(2);
    // w1 "crashes": nothing is claimable until its lease expires, then w3 recovers it.
    expect(await claimRevalidations(db, { owner: "w3", now: now(), limit: 5, leaseMs: 60_000, staleSnapshotDays: 7 })).toEqual([]);
    advance(1);
    expect(await claimRevalidations(db, { owner: "w3", now: now(), limit: 5, leaseMs: 60_000, staleSnapshotDays: 7 })).toHaveLength(2);
  });

  it("active postings stay active and are rescheduled at the normal interval", async () => {
    const r = await runDueRevalidations(deps());
    expect(r.map((x) => [x.outcome, x.after])).toEqual([["active", "active"], ["active", "active"]]);
    const o = await obsB();
    expect(o.nextRevalidationAt!.getTime() - now().getTime()).toBe(72 * 3_600_000);
    expect(await runDueRevalidations(deps())).toEqual([]); // not due again
  });

  it("explicit closure needs independent confirmation; then the sighting and job close, with history kept", async () => {
    pages[B] = "<html><body><main><h1>Firmware Intern</h1><p>This position has been filled.</p></main></body></html>";
    await requestRevalidation(db, (await obsB()).jobId, now());
    await runDueRevalidations(deps());
    expect(await obsB()).toMatchObject({ freshness: "suspected_closed", closedAt: null, job: { discoveryStatus: "discovered" } });
    advance(26);
    await runDueRevalidations(deps());
    const o = await obsB();
    expect(o).toMatchObject({ freshness: "confirmed_closed", closedBy: "revalidation", job: { discoveryStatus: "expired" } });
    expect(o.closedAt).not.toBeNull();
    expect(o.revalidations.map((r) => [r.outcome, r.evidence, r.freshnessAfter])).toEqual([
      ["active", "title_present", "active"],
      ["closure_signal", "closed_message", "suspected_closed"],
      ["closure_signal", "closed_message", "confirmed_closed"],
    ].slice(-o.revalidations.length));
    const ev = await db.jobEvent.findFirstOrThrow({ where: { jobId: o.jobId, toValue: "expired" } });
    expect(ev.message).toMatch(/^Closed on the source: closed message/);
    // The other posting is untouched.
    expect(await db.sourceObservation.findFirstOrThrow({ where: { atsPostingId: "id:a1" } })).toMatchObject({ freshness: "active", closedAt: null });
  });

  it("repeated 404s and blocked pages leave postings uncertain, never closed", async () => {
    delete pages[B];
    for (let i = 0; i < 6; i++) {
      await requestRevalidation(db, (await obsB()).jobId, now());
      await runDueRevalidations(deps());
      advance(30);
    }
    const o = await obsB();
    expect(o).toMatchObject({ freshness: "uncertain", closedAt: null, job: { discoveryStatus: "discovered" } });
    expect(o.revalidations.filter((r) => r.outcome === "ambiguous").length).toBeGreaterThanOrEqual(5);
  });

  it("a closed posting that is listed again by a sync is reactivated (job reopened); revalidation can also reopen it", async () => {
    pages[B] = "<html><body><main><p>This job is no longer available.</p></main></body></html>";
    for (const h of [0, 26]) {
      advance(h);
      await requestRevalidation(db, (await obsB()).jobId, now());
      await runDueRevalidations(deps());
    }
    expect((await obsB()).job.discoveryStatus).toBe("expired");
    // Re-listed: the next sync sees it again.
    advance(1);
    const s = await syncBoard(db, boardId, { transport, now });
    expect(s.ok && s.value.reactivated).toBe(1);
    expect(await obsB()).toMatchObject({ freshness: "active", closedAt: null, closedBy: null, job: { discoveryStatus: "discovered" } });

    // Closed again, then reopened by revalidation evidence alone.
    for (const h of [1, 26]) {
      advance(h);
      await requestRevalidation(db, (await obsB()).jobId, now());
      await runDueRevalidations(deps());
    }
    expect((await obsB()).job.discoveryStatus).toBe("expired");
    pages[B] = `<html><body><main><h1>Firmware Intern</h1>${DESC}</main></body></html>`;
    advance(400);
    const r = await runDueRevalidations(deps());
    expect(r.find((x) => x.reopened)).toBeTruthy();
    expect(await obsB()).toMatchObject({ freshness: "active", closedAt: null, job: { discoveryStatus: "discovered" } });
  });

  it("complete-snapshot sources are authoritative: not revalidated while their snapshots are recent", async () => {
    const gh = await db.employerBoard.create({ data: { provider: "greenhouse", employerName: "G", boardToken: "g", boardUrl: "https://job-boards.greenhouse.io/g", lastCompleteSnapshotAt: now(), lastCheckedAt: now(), lastSuccessAt: now() } });
    const job = await db.jobPosting.findFirstOrThrow();
    await db.sourceObservation.create({ data: { jobId: job.id, sourceId: "src-greenhouse", boardId: gh.id, externalId: "g-1", sourceUrl: "https://job-boards.greenhouse.io/g/jobs/1", atsProvider: "greenhouse", atsBoardToken: "g", atsPostingId: "1", firstSeenAt: now(), lastSeenAt: now() } });
    const ids = await claimRevalidations(db, { owner: "w1", now: now(), limit: 10, leaseMs: 60_000, staleSnapshotDays: 7 });
    const claimed = await db.sourceObservation.findMany({ where: { id: { in: ids } }, select: { atsProvider: true } });
    expect(claimed.every((c) => c.atsProvider === "company_site")).toBe(true);
    // Stale snapshot (> 7 days): now eligible.
    advance(24 * 8);
    const later = await claimRevalidations(db, { owner: "w2", now: now(), limit: 10, leaseMs: 60_000, staleSnapshotDays: 7 });
    expect((await db.sourceObservation.findMany({ where: { id: { in: later } }, select: { atsProvider: true } })).some((c) => c.atsProvider === "greenhouse")).toBe(true);
  });

  it("a lost lease never overwrites another worker's result", async () => {
    const [id] = await claimRevalidations(db, { owner: "w1", now: now(), limit: 1, leaseMs: 60_000, staleSnapshotDays: 7 });
    await db.sourceObservation.update({ where: { id }, data: { revalidationLeaseOwner: "w2" } });
    expect(await revalidateObservation(deps("w1"), id)).toBeNull();
    expect(await db.jobRevalidation.count()).toBe(0);
  });
});
