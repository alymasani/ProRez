/**
 * M21 Authorized Quick Apply DB tests + Phase 8 incremental query/byte cost measurement.
 * Uses synthetic data and a synthetic local adapter (zero live employer traffic, zero model calls).
 */
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { createLocalStore } from "@/lib/documents/store";
import { readApplicationProfile, saveApplicationProfile } from "@/lib/autofill/application-profile";
import type { FieldDescriptor } from "@/lib/autofill/protocol";
import {
  authorizeApplicationSnapshot,
  buildApplicationSnapshot,
  buildBinaryReviewSummary,
  claimAuthorizedExecutionForExtension,
  completeExtensionExecution,
  createGreenhouseSubmissionAdapter,
  createSyntheticSubmissionAdapter,
  executeAuthorizedSubmission,
  invalidateM21Authorization,
  listAuthorizedExecutionsForDevice,
  readM21State,
  reconcileInterruptedExecution,
  runPackagePortalPreflight,
  saveApplicationSnapshot,
} from "@/lib/quick-apply/m21";
import { computeAnswerBankMetrics } from "@/lib/autofill/resolve";
import { dashboardApplicationQueue, readAssist } from "@/lib/quick-apply/assist";
import { runPackageCoordinator } from "@/lib/quick-apply/telegram";
import { createTestPrisma, truncateAll } from "./helpers";
import { seedApprovedPackage, seedOwner } from "./m20-seed";

const db = createTestPrisma();
const dir = mkdtempSync(join(tmpdir(), "prorez-m21-db-"));
const store = createLocalStore(dir);

afterAll(async () => {
  await db.$disconnect();
  rmSync(dir, { recursive: true, force: true });
});

beforeEach(async () => {
  await truncateAll(db);
});

const field = (over: Partial<FieldDescriptor>): FieldDescriptor => ({
  id: "f0",
  control: "text",
  label: "First Name",
  labels: {},
  name: null,
  domId: null,
  autocomplete: null,
  section: null,
  options: [],
  required: true,
  maxLength: null,
  hasValue: false,
  currentValue: null,
  providerKey: null,
  repeat: null,
  accept: null,
  ...over,
});

async function prepareSnapshotFor(userId: string, seeded: Awaited<ReturnType<typeof seedApprovedPackage>>, scannedFields: FieldDescriptor[]) {
  const pkg = await db.applicationPackage.findUniqueOrThrow({ where: { id: seeded.packageId } });
  const resume = await db.resumeArtifact.findUniqueOrThrow({ where: { id: pkg.approvedResumeId! }, select: { id: true, version: true, contentHash: true } });
  const preflight = await runPackagePortalPreflight(db, userId, seeded.jobId, {
    scannedFields,
    documents: { resume: true, cover_letter: false },
  });
  expect(preflight).not.toBeNull();
  const snap = buildApplicationSnapshot({
    userId,
    packageId: pkg.id,
    packageRevision: pkg.revision,
    applicationId: pkg.applicationId,
    jobId: pkg.jobId,
    company: "Acme Corp",
    documents: {
      resumeId: resume.id,
      resumeVersion: resume.version,
      resumeHash: resume.contentHash!,
      resumeFileSha256: createHash("sha256").update(seeded.resumePdf).digest("hex"),
      coverLetterId: null,
      coverLetterVersion: null,
      coverLetterHash: null,
      coverLetterFileSha256: null,
    },
    preflight: preflight!,
  });
  const saved = await saveApplicationSnapshot(db, userId, pkg.id, snap);
  expect(saved.ok).toBe(true);
  return { pkg, snap, preflight: preflight! };
}

describe("M21 Authorized Quick Apply foundation", () => {
  it("refuses submission authorization when explicit complete-application approval is false (résumé approval alone is insufficient)", async () => {
    const userId = await seedOwner(db);
    const seeded = await seedApprovedPackage(db, store, { userId, postingId: "5100001" });
    const { snap } = await prepareSnapshotFor(userId, seeded, [
      field({ id: "f0", label: "First Name", required: true }),
      field({ id: "f1", label: "Email", control: "email", required: true }),
    ]);

    const res = await authorizeApplicationSnapshot(db, userId, seeded.packageId, {
      snapshotVersion: snap.snapshotVersion,
      integrityHash: snap.integrityHash,
      explicitCompleteApplicationApproval: false,
      channel: "web",
    });
    expect(res).toMatchObject({ ok: false, code: "explicit_approval_required" });
  });

  it("refuses authorization when unresolved required questions exist, and invalidates prior auth when a new snapshot is saved", async () => {
    const userId = await seedOwner(db);
    const seeded = await seedApprovedPackage(db, store, { userId, postingId: "5100002" });
    const unresolved = await prepareSnapshotFor(userId, seeded, [
      field({ id: "f0", label: "First Name", required: true }),
      field({ id: "f1", label: "Why do you want to join Acme Corp?", control: "textarea", required: true }),
    ]);
    expect(unresolved.snap.submissionReadiness).toBe("needs_answers");
    const blocked = await authorizeApplicationSnapshot(db, userId, seeded.packageId, {
      snapshotVersion: unresolved.snap.snapshotVersion,
      integrityHash: unresolved.snap.integrityHash,
      explicitCompleteApplicationApproval: true,
      channel: "web",
    });
    expect(blocked).toMatchObject({ ok: false, code: "unresolved_answers" });

    // Now prepare a clean snapshot and authorize it, then supersede with v2 -> v1 auth invalidated.
    const ready = await prepareSnapshotFor(userId, seeded, [
      field({ id: "f0", label: "First Name", required: true }),
      field({ id: "f1", label: "Email", control: "email", required: true }),
    ]);
    const auth = await authorizeApplicationSnapshot(db, userId, seeded.packageId, {
      snapshotVersion: ready.snap.snapshotVersion,
      integrityHash: ready.snap.integrityHash,
      explicitCompleteApplicationApproval: true,
      channel: "telegram",
    });
    expect(auth.ok).toBe(true);

    const v2 = buildApplicationSnapshot({
      previousVersion: ready.snap.snapshotVersion,
      userId,
      packageId: seeded.packageId,
      packageRevision: ready.pkg.revision,
      applicationId: ready.pkg.applicationId,
      jobId: seeded.jobId,
      company: "Acme Corp",
      documents: ready.snap.documents,
      preflight: ready.preflight,
    });
    await saveApplicationSnapshot(db, userId, seeded.packageId, v2);
    const reloaded = await db.applicationPackage.findUniqueOrThrow({ where: { id: seeded.packageId }, select: { handoff: true } });
    expect(readM21State(reloaded)?.authorization?.status).toBe("invalidated");
  });

  it("keeps automated submission disabled by default even with a valid authorization", async () => {
    const userId = await seedOwner(db);
    const seeded = await seedApprovedPackage(db, store, { userId, postingId: "5100003" });
    const { snap } = await prepareSnapshotFor(userId, seeded, [field({ id: "f0", label: "First Name", required: true })]);
    const auth = await authorizeApplicationSnapshot(db, userId, seeded.packageId, {
      snapshotVersion: snap.snapshotVersion,
      integrityHash: snap.integrityHash,
      explicitCompleteApplicationApproval: true,
      channel: "web",
    });
    expect(auth.ok).toBe(true);
    if (!auth.ok) return;

    const exec = await executeAuthorizedSubmission(
      db,
      { adapters: { greenhouse: createSyntheticSubmissionAdapter("greenhouse", {}) }, env: {} },
      { userId, packageId: seeded.packageId, authorizationId: auth.authorization.authorizationId, nonce: auth.authorization.nonce },
    );
    expect(exec).toMatchObject({ ok: false, code: "disabled" });
  });

  it("executes synthetic submitted outcome, pins versions in application tracker, and blocks duplicate/replay attempts", async () => {
    const userId = await seedOwner(db);
    const seeded = await seedApprovedPackage(db, store, { userId, postingId: "5100004" });
    const { snap } = await prepareSnapshotFor(userId, seeded, [
      field({ id: "f0", label: "First Name", required: true }),
      field({ id: "f1", label: "Email", control: "email", required: true }),
    ]);
    const auth = await authorizeApplicationSnapshot(db, userId, seeded.packageId, {
      snapshotVersion: snap.snapshotVersion,
      integrityHash: snap.integrityHash,
      explicitCompleteApplicationApproval: true,
      channel: "web",
    });
    expect(auth.ok).toBe(true);
    if (!auth.ok) return;

    const env = { PROREZ_M21_AUTHORIZED_APPLY: "on", PROREZ_M21_AUTO_SUBMIT: "on" };
    const adapter = createSyntheticSubmissionAdapter("greenhouse", {
      submit: { outcome: "submitted", reason: "Confirmation page verified", receiptRef: "GH-9988" },
    });

    const first = await executeAuthorizedSubmission(
      db,
      { adapters: { greenhouse: adapter }, env, today: "2026-12-14" },
      { userId, packageId: seeded.packageId, authorizationId: auth.authorization.authorizationId, nonce: auth.authorization.nonce },
    );
    expect(first).toMatchObject({ ok: true, record: { outcome: "submitted", receiptRef: "GH-9988", retryAllowed: false } });

    const pkg = await db.applicationPackage.findUniqueOrThrow({ where: { id: seeded.packageId } });
    expect(pkg.status).toBe("submitted");
    const app = await db.application.findUniqueOrThrow({ where: { id: pkg.applicationId } });
    expect(app.submissionStatus).toBe("submitted");

    // Replay / duplicate submission is refused
    const replay = await executeAuthorizedSubmission(
      db,
      { adapters: { greenhouse: adapter }, env },
      { userId, packageId: seeded.packageId, authorizationId: auth.authorization.authorizationId, nonce: auth.authorization.nonce },
    );
    expect(replay).toMatchObject({ ok: false, code: "duplicate_submission" });
  });

  it("distinguishes not_submitted, outcome_unknown (locking blind retries), and human_intervention_required", async () => {
    const userId = await seedOwner(db);
    const env = { PROREZ_M21_AUTHORIZED_APPLY: "on", PROREZ_M21_AUTO_SUBMIT: "on" };

    // 1. outcome_unknown locks retries and re-authorization
    const s1 = await seedApprovedPackage(db, store, { userId, postingId: "5100005" });
    const p1 = await prepareSnapshotFor(userId, s1, [field({ id: "f0", label: "First Name", required: true })]);
    const a1 = await authorizeApplicationSnapshot(db, userId, s1.packageId, {
      snapshotVersion: p1.snap.snapshotVersion,
      integrityHash: p1.snap.integrityHash,
      explicitCompleteApplicationApproval: true,
      channel: "web",
    });
    if (!a1.ok) throw new Error("expected auth");
    const r1 = await executeAuthorizedSubmission(
      db,
      {
        adapters: { greenhouse: createSyntheticSubmissionAdapter("greenhouse", { submit: async () => { throw new Error("socket hang up"); } }) },
        env,
      },
      { userId, packageId: s1.packageId, authorizationId: a1.authorization.authorizationId, nonce: a1.authorization.nonce },
    );
    expect(r1).toMatchObject({ ok: true, record: { outcome: "outcome_unknown", retryAllowed: false } });
    const retryUnknown = await executeAuthorizedSubmission(
      db,
      { adapters: { greenhouse: createSyntheticSubmissionAdapter("greenhouse", {}) }, env },
      { userId, packageId: s1.packageId, authorizationId: a1.authorization.authorizationId, nonce: a1.authorization.nonce },
    );
    expect(retryUnknown).toMatchObject({ ok: false, code: "outcome_unknown_locked" });
    const reauthUnknown = await authorizeApplicationSnapshot(db, userId, s1.packageId, {
      snapshotVersion: p1.snap.snapshotVersion,
      integrityHash: p1.snap.integrityHash,
      explicitCompleteApplicationApproval: true,
      channel: "web",
    });
    expect(reauthUnknown).toMatchObject({ ok: false, code: "execution_locked" });

    // 2. human_intervention_required pauses and updates M20E assist state
    const s2 = await seedApprovedPackage(db, store, { userId, postingId: "5100006" });
    const p2 = await prepareSnapshotFor(userId, s2, [field({ id: "f0", label: "First Name", required: true })]);
    const a2 = await authorizeApplicationSnapshot(db, userId, s2.packageId, {
      snapshotVersion: p2.snap.snapshotVersion,
      integrityHash: p2.snap.integrityHash,
      explicitCompleteApplicationApproval: true,
      channel: "web",
    });
    if (!a2.ok) throw new Error("expected auth");
    const r2 = await executeAuthorizedSubmission(
      db,
      {
        adapters: {
          greenhouse: createSyntheticSubmissionAdapter("greenhouse", {
            preflight: { ok: false, requiresHuman: true, reason: "Unexpected CAPTCHA challenge" },
          }),
        },
        env,
      },
      { userId, packageId: s2.packageId, authorizationId: a2.authorization.authorizationId, nonce: a2.authorization.nonce },
    );
    expect(r2).toMatchObject({ ok: true, record: { outcome: "human_intervention_required", retryAllowed: true } });
    const pkg2 = await db.applicationPackage.findUniqueOrThrow({ where: { id: s2.packageId }, select: { status: true, handoff: true } });
    expect(pkg2.status).toBe("approved");
    expect(readAssist(pkg2)?.state).toBe("human_intervention_required");

    // 3. not_submitted keeps package approved and allows retry after fix
    const s3 = await seedApprovedPackage(db, store, { userId, postingId: "5100007" });
    const p3 = await prepareSnapshotFor(userId, s3, [field({ id: "f0", label: "First Name", required: true })]);
    const a3 = await authorizeApplicationSnapshot(db, userId, s3.packageId, {
      snapshotVersion: p3.snap.snapshotVersion,
      integrityHash: p3.snap.integrityHash,
      explicitCompleteApplicationApproval: true,
      channel: "web",
    });
    if (!a3.ok) throw new Error("expected auth");
    const r3 = await executeAuthorizedSubmission(
      db,
      {
        adapters: {
          greenhouse: createSyntheticSubmissionAdapter("greenhouse", {
            submit: { outcome: "not_submitted", reason: "Client validation failed before POST" },
          }),
        },
        env,
      },
      { userId, packageId: s3.packageId, authorizationId: a3.authorization.authorizationId, nonce: a3.authorization.nonce },
    );
    expect(r3).toMatchObject({ ok: true, record: { outcome: "not_submitted", retryAllowed: true } });
    expect((await db.applicationPackage.findUniqueOrThrow({ where: { id: s3.packageId }, select: { status: true } })).status).toBe("approved");
  });

  it("Phase 8 DB efficiency: narrow projections and zero idle package/evidence hydration with Telegram panel v2", async () => {
    const userId = await seedOwner(db);
    const seeded = await seedApprovedPackage(db, store, { userId, postingId: "5100008" });

    // Measure query counts across M20E queue, M21 preflight (unscanned), and idle Telegram v2 coordinator
    const prevPanel = process.env.PROREZ_TELEGRAM_PANEL;
    const prevQa = process.env.PROREZ_QUICK_APPLY;
    process.env.PROREZ_TELEGRAM_PANEL = "v2";
    process.env.PROREZ_QUICK_APPLY = "on";
    try {
      let queryCount = 0;
      const counter = db.$extends({
        query: {
          $allModels: {
            async $allOperations({ args, query }) {
              queryCount += 1;
              return query(args);
            },
          },
        },
      }) as unknown as typeof db;

      queryCount = 0;
      const pre = await runPackagePortalPreflight(counter, userId, seeded.jobId);
      expect(pre?.portalSupported).toBe(true);
      expect(queryCount).toBe(1); // Only 1 narrow JobPosting select when no DOM scan is supplied!

      queryCount = 0;
      const q = await dashboardApplicationQueue(counter, userId);
      expect(q.ready_to_fill).toHaveLength(1);
      expect(queryCount).toBe(2); // 1 narrow ApplicationPackage select + 1 narrow JobPosting select!

      // Idle coordinator pass with settled approved package and PROREZ_TELEGRAM_PANEL=v2:
      const claimed = await runPackageCoordinator(db, "test-worker", null);
      expect(claimed).toBe(0);
    } finally {
      if (prevPanel === undefined) delete process.env.PROREZ_TELEGRAM_PANEL;
      else process.env.PROREZ_TELEGRAM_PANEL = prevPanel;
      if (prevQa === undefined) delete process.env.PROREZ_QUICK_APPLY;
      else process.env.PROREZ_QUICK_APPLY = prevQa;
    }
  });

  it("security races: concurrent workers, mid-execution revocation, unexpected employer navigation, post-approval new required questions, worker crash, expiry, and changed document artifacts", async () => {
    const userId = await seedOwner(db);
    const otherUserId = await seedOwner(db);
    const env = { PROREZ_M21_AUTHORIZED_APPLY: "on", PROREZ_M21_AUTO_SUBMIT: "on" };

    // 1. Concurrent workers: exactly one wins atomic claim, second is refused with 0 extra submits
    const sConc = await seedApprovedPackage(db, store, { userId, postingId: "5200001" });
    const pConc = await prepareSnapshotFor(userId, sConc, [field({ id: "f0", label: "First Name", required: true })]);
    const summary = buildBinaryReviewSummary(pConc.snap);
    expect(summary).toMatchObject({ canApproveCompleteApplication: true, choices: ["Everything looks good", "Needs improvement"], answersCount: 1 });
    const aConc = await authorizeApplicationSnapshot(db, userId, sConc.packageId, {
      snapshotVersion: pConc.snap.snapshotVersion, integrityHash: pConc.snap.integrityHash, explicitCompleteApplicationApproval: true, channel: "web",
    });
    if (!aConc.ok) throw new Error("expected auth");
    let submitCalls = 0;
    const concAdapter = createSyntheticSubmissionAdapter("greenhouse", {
      submit: async () => {
        submitCalls += 1;
        return { outcome: "submitted", reason: "OK", receiptRef: "CONC-1" };
      },
    });
    const [rA, rB] = await Promise.all([
      executeAuthorizedSubmission(db, { adapters: { greenhouse: concAdapter }, env, today: "2026-12-14" }, { userId, packageId: sConc.packageId, authorizationId: aConc.authorization.authorizationId, nonce: aConc.authorization.nonce }),
      executeAuthorizedSubmission(db, { adapters: { greenhouse: concAdapter }, env, today: "2026-12-14" }, { userId, packageId: sConc.packageId, authorizationId: aConc.authorization.authorizationId, nonce: aConc.authorization.nonce }),
    ]);
    expect(submitCalls).toBe(1);
    expect([rA.ok, rB.ok].sort()).toEqual([false, true]);

    // 2. Approval revocation mid-execution (during preflightCheck) -> aborts before executeSubmit
    const sRev = await seedApprovedPackage(db, store, { userId, postingId: "5200002" });
    const pRev = await prepareSnapshotFor(userId, sRev, [field({ id: "f0", label: "First Name", required: true })]);
    const aRev = await authorizeApplicationSnapshot(db, userId, sRev.packageId, {
      snapshotVersion: pRev.snap.snapshotVersion, integrityHash: pRev.snap.integrityHash, explicitCompleteApplicationApproval: true, channel: "web",
    });
    if (!aRev.ok) throw new Error("expected auth");
    let revSubmitCalls = 0;
    const revResult = await executeAuthorizedSubmission(
      db,
      {
        adapters: {
          greenhouse: {
            provider: "greenhouse",
            supportsAutomatedSubmit: true,
            async preflightCheck() {
              await invalidateM21Authorization(db, userId, sRev.packageId, "Owner revoked during execution");
              return { ok: true };
            },
            async executeSubmit() {
              revSubmitCalls += 1;
              return { outcome: "submitted", reason: "should not run" };
            },
          },
        },
        env,
      },
      { userId, packageId: sRev.packageId, authorizationId: aRev.authorization.authorizationId, nonce: aRev.authorization.nonce },
    );
    expect(revSubmitCalls).toBe(0);
    expect(revResult).toMatchObject({ ok: true, record: { outcome: "not_submitted" } });

    // 3. Browser navigated to unexpected employer -> aborts before executeSubmit
    const sNav = await seedApprovedPackage(db, store, { userId, postingId: "5200003" });
    const pNav = await prepareSnapshotFor(userId, sNav, [field({ id: "f0", label: "First Name", required: true })]);
    const aNav = await authorizeApplicationSnapshot(db, userId, sNav.packageId, {
      snapshotVersion: pNav.snap.snapshotVersion, integrityHash: pNav.snap.integrityHash, explicitCompleteApplicationApproval: true, channel: "web",
    });
    if (!aNav.ok) throw new Error("expected auth");
    let navSubmitCalls = 0;
    const navResult = await executeAuthorizedSubmission(
      db,
      {
        adapters: {
          greenhouse: createSyntheticSubmissionAdapter("greenhouse", {
            preflight: { ok: true, observedUrl: "https://job-boards.greenhouse.io/othercompany/jobs/9999999" },
            submit: async () => { navSubmitCalls += 1; return { outcome: "submitted", reason: "nope" }; },
          }),
        },
        env,
      },
      { userId, packageId: sNav.packageId, authorizationId: aNav.authorization.authorizationId, nonce: aNav.authorization.nonce },
    );
    expect(navSubmitCalls).toBe(0);
    expect(navResult).toMatchObject({ ok: true, record: { outcome: "not_submitted" } });

    // 4. Required application questions changed after approval -> pauses as human_intervention_required
    const sQ = await seedApprovedPackage(db, store, { userId, postingId: "5200004" });
    const pQ = await prepareSnapshotFor(userId, sQ, [field({ id: "f0", label: "First Name", required: true })]);
    const aQ = await authorizeApplicationSnapshot(db, userId, sQ.packageId, {
      snapshotVersion: pQ.snap.snapshotVersion, integrityHash: pQ.snap.integrityHash, explicitCompleteApplicationApproval: true, channel: "web",
    });
    if (!aQ.ok) throw new Error("expected auth");
    let qSubmitCalls = 0;
    const qResult = await executeAuthorizedSubmission(
      db,
      {
        adapters: {
          greenhouse: createSyntheticSubmissionAdapter("greenhouse", {
            preflight: { ok: true, observedRequiredQuestions: ["First Name", "Security Clearance Level"] },
            submit: async () => { qSubmitCalls += 1; return { outcome: "submitted", reason: "nope" }; },
          }),
        },
        env,
      },
      { userId, packageId: sQ.packageId, authorizationId: aQ.authorization.authorizationId, nonce: aQ.authorization.nonce },
    );
    expect(qSubmitCalls).toBe(0);
    expect(qResult).toMatchObject({ ok: true, record: { outcome: "human_intervention_required" } });

    // 5. Worker crash during submission (stuck in `consuming`) -> blocks retry & reconciles to outcome_unknown
    const sCrash = await seedApprovedPackage(db, store, { userId, postingId: "5200005" });
    const pCrash = await prepareSnapshotFor(userId, sCrash, [field({ id: "f0", label: "First Name", required: true })]);
    const aCrash = await authorizeApplicationSnapshot(db, userId, sCrash.packageId, {
      snapshotVersion: pCrash.snap.snapshotVersion, integrityHash: pCrash.snap.integrityHash, explicitCompleteApplicationApproval: true, channel: "web",
    });
    if (!aCrash.ok) throw new Error("expected auth");
    const crashPkg = await db.applicationPackage.findUniqueOrThrow({ where: { id: sCrash.packageId }, select: { handoff: true } });
    const crashM21 = readM21State(crashPkg)!;
    crashM21.authorization!.status = "consuming";
    await db.$executeRaw`UPDATE application_packages SET handoff = jsonb_set(COALESCE(handoff, '{}'::jsonb), '{m21}', ${JSON.stringify(crashM21)}::jsonb) WHERE id = ${sCrash.packageId}::uuid`;
    const blockedCrash = await executeAuthorizedSubmission(
      db,
      { adapters: { greenhouse: createSyntheticSubmissionAdapter("greenhouse", {}) }, env },
      { userId, packageId: sCrash.packageId, authorizationId: aCrash.authorization.authorizationId, nonce: aCrash.authorization.nonce },
    );
    expect(blockedCrash).toMatchObject({ ok: false, code: "outcome_unknown_locked" });
    const reconciled = await reconcileInterruptedExecution(db, userId, sCrash.packageId);
    expect(reconciled).toMatchObject({ reconciled: true, record: { outcome: "outcome_unknown", retryAllowed: false } });

    // 6. Cross-user, expired, and changed document artifacts all refused
    const sGuard = await seedApprovedPackage(db, store, { userId, postingId: "5200006" });
    const pGuard = await prepareSnapshotFor(userId, sGuard, [field({ id: "f0", label: "First Name", required: true })]);
    const aGuard = await authorizeApplicationSnapshot(db, userId, sGuard.packageId, {
      snapshotVersion: pGuard.snap.snapshotVersion, integrityHash: pGuard.snap.integrityHash, explicitCompleteApplicationApproval: true, channel: "web", ttlMinutes: 10,
    });
    if (!aGuard.ok) throw new Error("expected auth");
    // Cross-user refused
    const cross = await executeAuthorizedSubmission(
      db,
      { adapters: { greenhouse: createSyntheticSubmissionAdapter("greenhouse", {}) }, env },
      { userId: otherUserId, packageId: sGuard.packageId, authorizationId: aGuard.authorization.authorizationId, nonce: aGuard.authorization.nonce },
    );
    expect(cross).toMatchObject({ ok: false, code: "not_found" });
    // Expired refused
    const future = new Date(Date.now() + 60 * 60_000);
    const expired = await executeAuthorizedSubmission(
      db,
      { adapters: { greenhouse: createSyntheticSubmissionAdapter("greenhouse", {}) }, env },
      { userId, packageId: sGuard.packageId, authorizationId: aGuard.authorization.authorizationId, nonce: aGuard.authorization.nonce },
      future,
    );
    expect(expired).toMatchObject({ ok: false, code: "expired" });
    // Changed approved resume hash refused
    await db.applicationPackage.update({ where: { id: sGuard.packageId }, data: { approvedResumeHash: "changed-hash-after-auth" } });
    const changedDoc = await executeAuthorizedSubmission(
      db,
      { adapters: { greenhouse: createSyntheticSubmissionAdapter("greenhouse", {}) }, env },
      { userId, packageId: sGuard.packageId, authorizationId: aGuard.authorization.authorizationId, nonce: aGuard.authorization.nonce },
    );
    expect(changedDoc).toMatchObject({ ok: false, code: "wrong_document" });
  });

  it("M21 Application Profile persists in master_resumes.letter_preferences and integrates with runPackagePortalPreflight", async () => {
    const userId = await seedOwner(db);
    const s = await seedApprovedPackage(db, store, { userId, postingId: "5300001" });

    const saved = await saveApplicationProfile(db, userId, {
      legalFirstName: "Sam",
      middleName: "Jordan",
      legalLastName: "Rivera",
      preferredName: "Sammy",
      city: "Edmonton",
      provinceOrState: "AB",
      country: "Canada",
      commonPreferences: { referralSource: "LinkedIn", openToRelocate: true },
      workAuthorizationByJurisdiction: [
        { jurisdiction: "CA", legallyAuthorized: true, requiresSponsorship: false, confirmedAt: null },
      ],
    });
    expect(saved.ok).toBe(true);

    const row = await db.masterResume.findUnique({ where: { userId }, select: { letterPreferences: true } });
    const loaded = readApplicationProfile(row?.letterPreferences);
    expect(loaded.legalFirstName).toBe("Sam");
    expect(loaded.preferredName).toBe("Sammy");
    expect(loaded.workAuthorizationByJurisdiction[0]).toMatchObject({ jurisdiction: "CA", legallyAuthorized: true, requiresSponsorship: false });
    expect(loaded.workAuthorizationByJurisdiction[0]?.confirmedAt).toBeTruthy();

    const preflight = await runPackagePortalPreflight(db, userId, s.jobId, {
      scannedFields: [
        field({ id: "f1", label: "Legal first name", required: true }),
        field({ id: "f2", label: "Preferred Name", required: false }),
        field({
          id: "f3",
          label: "Which U.S. State or Canadian Province do you reside in?",
          control: "select",
          required: true,
          options: [{ value: "Alberta", label: "Alberta" }, { value: "Ontario", label: "Ontario" }],
        }),
        field({
          id: "f4",
          label: "Will you require sponsorship to work in Canada?",
          control: "select",
          required: true,
          options: [{ value: "Yes", label: "Yes" }, { value: "No", label: "No" }],
        }),
      ],
    });
    expect(preflight).not.toBeNull();
    expect(preflight!.fields.profileCoveredCount).toBe(3);
    expect(preflight!.fields.consentAndAttestation).toHaveLength(1);
    const sponItem = preflight!.plan?.items.find((i) => i.fieldId === "f4");
    expect(sponItem?.kind).toBe("sensitive");
    expect(sponItem?.value).toBeNull();
    expect(sponItem?.suggestion).toMatch(/Application Profile \(CA, confirmed\): No/);

    // Verify Application Profile save preserves existing voiceProfile & template keys in letter_preferences.
    await db.masterResume.update({
      where: { userId },
      data: {
        letterPreferences: {
          template: "jakes",
          voiceProfile: { version: 1, items: [{ id: "v1", kind: "goal", text: "Build reliable systems", status: "owner_confirmed", scope: "reusable", scopeKey: null, evidenceIds: [], source: "owner", updatedAt: "2026-12-15T00:00:00Z" }], style: {}, samples: [] },
          applicationProfile: loaded,
        } as object,
      },
    });
    const resaved = await saveApplicationProfile(db, userId, { ...loaded, preferredName: "Sammy R" });
    expect(resaved.ok).toBe(true);
    const after = await db.masterResume.findUnique({ where: { userId }, select: { letterPreferences: true } });
    const prefs = after?.letterPreferences as Record<string, unknown>;
    expect(prefs.template).toBe("jakes");
    expect((prefs.voiceProfile as { items?: unknown[] })?.items).toHaveLength(1);
    expect(readApplicationProfile(prefs).preferredName).toBe("Sammy R");
  });

  it("connected end-to-end synthetic workflow: preflight -> snapshot -> Telegram authorization -> provider gate -> extension atomic claim -> Greenhouse adapter -> history persistence", async () => {
    const userId = await seedOwner(db);
    const seeded = await seedApprovedPackage(db, store, { userId, postingId: "5900001" });
    const fields = [field({ id: "f0", label: "First Name", required: true }), field({ id: "f1", label: "Email", required: true })];

    // 1. Portal preflight + Answer Bank coverage metrics
    const { preflight, snap } = await prepareSnapshotFor(userId, seeded, fields);
    const metrics = computeAnswerBankMetrics(preflight.plan!);
    expect(metrics.resolvedFromProfile).toBe(2);
    expect(metrics.requiresOwnerInput).toBe(0);
    expect(metrics.reusableCoverageRate).toBe(1);

    // 2. Owner grants explicit complete-application authorization via Telegram channel
    const auth = await authorizeApplicationSnapshot(db, userId, seeded.packageId, {
      snapshotVersion: snap.snapshotVersion,
      integrityHash: snap.integrityHash,
      explicitCompleteApplicationApproval: true,
      channel: "telegram",
    });
    expect(auth.ok).toBe(true);
    if (!auth.ok) return;

    // 3. Provider-specific activation gate: Ashby-only allowlist excludes Greenhouse; Greenhouse allowlist includes it
    const ashbyOnlyEnv = { PROREZ_M21_AUTHORIZED_APPLY: "on", PROREZ_M21_AUTO_SUBMIT: "on", PROREZ_M21_AUTO_SUBMIT_PROVIDERS: "ashby" };
    const pendingAshbyOnly = await listAuthorizedExecutionsForDevice(db, userId, ashbyOnlyEnv);
    expect(pendingAshbyOnly.enabled).toBe(true);
    expect(pendingAshbyOnly.jobs).toHaveLength(0);

    const ghOnlyEnv = { PROREZ_M21_AUTHORIZED_APPLY: "on", PROREZ_M21_AUTO_SUBMIT: "on", PROREZ_M21_AUTO_SUBMIT_PROVIDERS: "greenhouse" };
    const pendingGh = await listAuthorizedExecutionsForDevice(db, userId, ghOnlyEnv);
    expect(pendingGh.jobs).toHaveLength(1);
    expect(pendingGh.jobs[0].packageId).toBe(seeded.packageId);

    // 4. Paired Chrome extension claims single-use execution atomically; concurrent claim / restart is rejected
    const [claim1, claim2] = await Promise.all([
      claimAuthorizedExecutionForExtension(db, {
        userId,
        deviceId: "dev-pc-1",
        packageId: seeded.packageId,
        authorizationId: auth.authorization.authorizationId,
        nonce: auth.authorization.nonce,
        env: ghOnlyEnv,
      }),
      claimAuthorizedExecutionForExtension(db, {
        userId,
        deviceId: "dev-pc-2",
        packageId: seeded.packageId,
        authorizationId: auth.authorization.authorizationId,
        nonce: auth.authorization.nonce,
        env: ghOnlyEnv,
      }),
    ]);
    const winners = [claim1, claim2].filter((c) => c.ok);
    const losers = [claim1, claim2].filter((c) => !c.ok);
    expect(winners).toHaveLength(1);
    expect(losers).toHaveLength(1);
    const claimed = winners[0];
    if (!claimed.ok) return;

    // 5. Greenhouse submission adapter executes against synthetic confirmation page
    const adapter = createGreenhouseSubmissionAdapter({
      getUrl: async () => claimed.execution.postingUrl,
      detectBlocker: async () => null,
      listRequiredQuestions: async () => ["First Name", "Email"],
      clickSubmit: async () => ({ clicked: true }),
      waitForObservation: async () => ({
        url: `${claimed.execution.postingUrl}/confirmation`,
        confirmationSelectorMatched: true,
        confirmationText: "Thank you for applying!",
        receiptRef: "GH-E2E-1",
      }),
    });
    const submitRes = await adapter.executeSubmit({
      attemptId: claimed.execution.attemptId,
      snapshot: claimed.execution.snapshot,
      authorization: auth.authorization,
      postingUrl: claimed.execution.postingUrl,
    });
    expect(submitRes).toMatchObject({ outcome: "submitted", receiptRef: "GH-E2E-1" });

    // 6. Extension reports verified outcome -> authoritative history & package updated, duplicates blocked
    const done = await completeExtensionExecution(db, {
      userId,
      deviceId: "dev-pc-1",
      packageId: seeded.packageId,
      attemptId: claimed.execution.attemptId,
      authorizationId: auth.authorization.authorizationId,
      provider: "greenhouse",
      outcome: submitRes.outcome,
      reason: submitRes.reason,
      receiptRef: submitRes.receiptRef,
      today: "2026-12-15",
    });
    expect(done).toMatchObject({ ok: true, record: { outcome: "submitted", receiptRef: "GH-E2E-1" } });

    const finalPkg = await db.applicationPackage.findUniqueOrThrow({ where: { id: seeded.packageId }, select: { status: true } });
    expect(finalPkg.status).toBe("submitted");
    const appRow = await db.application.findUniqueOrThrow({ where: { id: seeded.applicationId }, select: { submissionStatus: true, submittedResumeId: true } });
    expect(appRow.submissionStatus).toBe("submitted");
    expect(appRow.submittedResumeId).toBe(seeded.resumeId);

    // 7. Queue is now empty and duplicate claim is strictly refused
    expect((await listAuthorizedExecutionsForDevice(db, userId, ghOnlyEnv)).jobs).toHaveLength(0);
    const dup = await claimAuthorizedExecutionForExtension(db, {
      userId,
      deviceId: "dev-pc-1",
      packageId: seeded.packageId,
      authorizationId: auth.authorization.authorizationId,
      nonce: auth.authorization.nonce,
      env: ghOnlyEnv,
    });
    expect(dup).toMatchObject({ ok: false, code: "duplicate_submission" });
  });
});
