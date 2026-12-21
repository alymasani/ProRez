import { describe, expect, it } from "vitest";
import type { FieldDescriptor } from "../../autofill/protocol";
import { emptyApplicationProfile } from "../../autofill/application-profile";
import { buildFacts } from "../../autofill/facts";
import { m21AuthorizedApplyEnabled, m21AutoSubmitEnabled } from "./config";
import { evaluatePortalPreflight } from "./preflight";
import {
  buildApplicationSnapshot,
  computeSnapshotIntegrityHash,
  verifySubmissionAuthorization,
  type LiveAuthorizationContext,
  type SubmissionAuthorization,
} from "./snapshot";
import { m21PanelLines } from "../messages";
import { packageCallback, parseQuickApplyCallback, REVISION_BOUND } from "../callbacks";
import {
  createAshbySubmissionAdapter,
  createGreenhouseSubmissionAdapter,
  createLeverHumanAssistedAdapter,
  type BrowserSubmitDriver,
} from "./adapters";
import type { SubmissionAdapterContext } from "./executor";
import type { PackageView } from "../service";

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

const syntheticFacts = buildFacts({
  master: {
    fullName: "Sam Rivera",
    email: "sam@example.test",
    phone: "403-555-0199",
    location: "Calgary, AB",
    links: [{ label: "LinkedIn", url: "https://linkedin.com/in/samrivera" }],
  },
  applicationProfile: { ...emptyApplicationProfile(), legalFirstName: "Sam", legalLastName: "Rivera" },
  resumeHeader: null,
  education: [],
  employment: [],
});

const baseDocs = {
  resumeId: "res-1",
  resumeVersion: "1",
  resumeHash: "hash-res-1",
  resumeFileSha256: "file-sha-res-1",
  coverLetterId: null,
  coverLetterVersion: null,
  coverLetterHash: null,
  coverLetterFileSha256: null,
};

const baseLive: LiveAuthorizationContext = {
  userId: "user-1",
  packageId: "pkg-1",
  packageRevision: 1,
  jobId: "job-1",
  provider: "greenhouse",
  boardToken: "acme",
  postingId: "12345",
  destinationOrigin: "https://job-boards.greenhouse.io",
  approvedResumeId: "res-1",
  approvedResumeHash: "hash-res-1",
  approvedCoverLetterId: null,
  approvedCoverLetterHash: null,
};

describe("M21 feature flags", () => {
  it("keeps both authorized apply and auto-submit strictly off by default", () => {
    expect(m21AuthorizedApplyEnabled({})).toBe(false);
    expect(m21AutoSubmitEnabled({})).toBe(false);
    // Auto-submit flag alone cannot enable submission without authorized apply.
    expect(m21AutoSubmitEnabled({ PROREZ_M21_AUTO_SUBMIT: "on" })).toBe(false);
    expect(m21AutoSubmitEnabled({ PROREZ_M21_AUTHORIZED_APPLY: "on", PROREZ_M21_AUTO_SUBMIT: "on" })).toBe(true);
  });
});

describe("M21.1 portal preflight", () => {
  it("blocks document generation on closed postings and refuses automated submission", () => {
    const res = evaluatePortalPreflight({
      jobId: "job-1",
      company: "Acme",
      postingUrl: "https://job-boards.greenhouse.io/acme/jobs/12345",
      discoveryStatus: "expired",
      descriptionText: "Backend role",
    });
    expect(res.postingOpen).toBe(false);
    expect(res.shouldGenerateDocuments).toBe(false);
    expect(res.automatedSubmissionPermitted).toBe(false);
    expect(res.readOnly).toBe(true);
  });

  it("recognises unsupported portals (Workday) and mandatory-CAPTCHA portals (Lever) as non-auto-submittable", () => {
    const wd = evaluatePortalPreflight({
      jobId: "job-wd",
      company: "WorkdayCo",
      postingUrl: "https://acme.wd3.myworkdayjobs.com/en-US/careers/job/123",
      discoveryStatus: "discovered",
      descriptionText: "Please attach your cover letter.",
    });
    expect(wd.portalSupported).toBe(false);
    expect(wd.automatedSubmissionPermitted).toBe(false);
    expect(wd.requiredDocuments.coverLetter).toBe(true);

    const lv = evaluatePortalPreflight({
      jobId: "job-lv",
      company: "LeverCo",
      postingUrl: "https://jobs.lever.co/leverco/11111111-2222-4333-8444-555555555555",
      discoveryStatus: "discovered",
      descriptionText: "Software intern",
      scannedFields: [field({ id: "f0", label: "First Name" })],
      facts: syntheticFacts,
    });
    expect(lv.portalSupported).toBe(true);
    expect(lv.captchaPresent).toBe(true);
    expect(lv.automatedSubmissionPermitted).toBe(false);
  });

  it("permits automated submission only when open, supported, scanned, CAPTCHA-free, with 0 missing required answers and 0 consent fields", () => {
    const ready = evaluatePortalPreflight({
      jobId: "job-1",
      company: "Acme",
      postingUrl: "https://job-boards.greenhouse.io/acme/jobs/12345",
      discoveryStatus: "saved",
      descriptionText: "Backend intern",
      scannedFields: [
        field({ id: "f0", label: "First Name", required: true }),
        field({ id: "f1", label: "Email", control: "email", required: true }),
        field({ id: "f2", label: "Resume/CV", control: "file", required: true }),
      ],
      facts: syntheticFacts,
    });
    expect(ready.postingOpen).toBe(true);
    expect(ready.portalSupported).toBe(true);
    expect(ready.fields.profileCoveredCount).toBe(2);
    expect(ready.fields.missingMaterialAnswers).toHaveLength(0);
    expect(ready.fields.consentAndAttestation).toHaveLength(0);
    expect(ready.automatedSubmissionPermitted).toBe(true);

    const withConsent = evaluatePortalPreflight({
      jobId: "job-1",
      company: "Acme",
      postingUrl: "https://job-boards.greenhouse.io/acme/jobs/12345",
      discoveryStatus: "saved",
      descriptionText: "Backend intern",
      scannedFields: [
        field({ id: "f0", label: "First Name", required: true }),
        field({ id: "f1", label: "Are you legally authorized to work in Canada?", control: "radio_group", options: [{ value: "Yes", label: "Yes" }, { value: "No", label: "No" }], required: true }),
      ],
      facts: syntheticFacts,
    });
    expect(withConsent.fields.consentAndAttestation).toHaveLength(1);
    expect(withConsent.automatedSubmissionPermitted).toBe(false);
  });
});

describe("M21.2 & M21.3 complete application snapshot and approval-bound authorization", () => {
  const readyPreflight = evaluatePortalPreflight({
    jobId: "job-1",
    company: "Acme",
    postingUrl: "https://job-boards.greenhouse.io/acme/jobs/12345",
    discoveryStatus: "saved",
    descriptionText: "Backend intern",
    scannedFields: [
      field({ id: "f0", label: "First Name", required: true }),
      field({ id: "f1", label: "Email", control: "email", required: true }),
    ],
    facts: syntheticFacts,
    now: new Date("2026-12-14T12:00:00Z"),
  });

  const snap = buildApplicationSnapshot({
    userId: "user-1",
    packageId: "pkg-1",
    packageRevision: 1,
    applicationId: "app-1",
    jobId: "job-1",
    company: "Acme",
    documents: baseDocs,
    preflight: readyPreflight,
    now: new Date("2026-12-14T12:00:00Z"),
  });

  it("A3: inferred answers carry their resolution into the hash-bound snapshot; overflow goes back to the owner", () => {
    const items = Array.from({ length: 14 }, (_, i) => ({ fieldId: `g${String(i).padStart(2, "0")}`, kind: "fill" as const, intent: "name.preferred", value: { kind: "text" as const, text: `v${i}` }, display: `v${i}`, provenance: { source: "profile" as const, ref: null, label: "x" }, reason: "x", resolution: { stage: "ai" as const, canonicalId: "name.preferred", confidence: 0.9, mappingKey: `q${i}|text|` } }));
    const pre = { ...readyPreflight, plan: { sessionId: "s", items, counts: { fill: 14, sensitive: 0, abstain: 0, existing: 0, document: 0, manual: 0 } }, fieldLabels: Object.fromEntries(items.map((i) => [i.fieldId, `Inferred ${i.fieldId}`])), fieldRequired: Object.fromEntries(items.map((i) => [i.fieldId, false])) };
    const s2 = buildApplicationSnapshot({ userId: "user-1", packageId: "pkg-1", packageRevision: 1, applicationId: "app-1", jobId: "job-1", company: "Acme", documents: baseDocs, preflight: pre, now: new Date("2026-12-14T12:00:00Z") });
    expect(s2.answers).toHaveLength(12);
    expect(s2.answers[0].resolution).toEqual({ stage: "ai", canonicalId: "name.preferred", mappingKey: "q0|text|" });
    expect(s2.unresolvedQuestions.map((q) => q.fieldId)).toEqual(["g12", "g13"]);
    expect(s2.unresolvedQuestions[0]).toMatchObject({ required: false, reason: expect.stringMatching(/Too many inferred answers/) });
    // The resolution is part of the integrity hash: changing what the owner was told changes the hash.
    const tampered = { ...s2, answers: s2.answers.map((a, i) => (i === 0 ? { ...a, resolution: { ...a.resolution!, canonicalId: "name.full" } } : a)) };
    expect(computeSnapshotIntegrityHash(tampered)).not.toBe(s2.integrityHash);
    // Deterministic answers keep the old snapshot shape (no resolution key), so older hashes recompute identically.
    expect(snap.answers.every((a) => !("resolution" in a))).toBe(true);
  });

  it("snapshot answers carry the exact proposed text, never a serialized object", () => {
    expect(snap.answers.length).toBe(2);
    for (const a of snap.answers) expect(String(a.value)).not.toMatch(/\[object Object\]/);
    expect(snap.answers.map((a) => a.value)).toEqual(expect.arrayContaining([syntheticFacts["email"]!.value]));
  });

  const validAuth: SubmissionAuthorization = {
    authorizationId: "auth-1",
    nonce: "nonce-1",
    status: "authorized",
    userId: "user-1",
    packageId: "pkg-1",
    packageRevision: 1,
    jobId: "job-1",
    employer: snap.employer,
    destinationOrigin: "https://job-boards.greenhouse.io",
    snapshotVersion: snap.snapshotVersion,
    integrityHash: snap.integrityHash,
    channel: "web",
    authorizedAt: "2026-12-14T12:05:00Z",
    expiresAt: "2026-12-15T12:05:00Z",
    usedAt: null,
    invalidatedAt: null,
    invalidatedReason: null,
  };

  it("verifies a valid bound authorization and rejects every tamper, replay, expiry, cross-user, wrong-employer or wrong-document mutation", () => {
    const now = new Date("2026-12-14T12:10:00Z");
    expect(verifySubmissionAuthorization(snap, validAuth, baseLive, now)).toEqual({ ok: true });

    // Expired
    expect(verifySubmissionAuthorization(snap, validAuth, baseLive, new Date("2026-12-16T00:00:00Z"))).toMatchObject({ ok: false, code: "expired" });
    // Replayed
    expect(verifySubmissionAuthorization(snap, { ...validAuth, usedAt: "2026-12-14T12:06:00Z" }, baseLive, now)).toMatchObject({ ok: false, code: "replayed" });
    // Cross-user
    expect(verifySubmissionAuthorization(snap, validAuth, { ...baseLive, userId: "user-2" }, now)).toMatchObject({ ok: false, code: "cross_user" });
    // Wrong employer / origin / posting
    expect(verifySubmissionAuthorization(snap, validAuth, { ...baseLive, boardToken: "evil" }, now)).toMatchObject({ ok: false, code: "wrong_employer" });
    expect(verifySubmissionAuthorization(snap, validAuth, { ...baseLive, destinationOrigin: "https://evil.example" }, now)).toMatchObject({ ok: false, code: "wrong_employer" });
    // Wrong document
    expect(verifySubmissionAuthorization(snap, validAuth, { ...baseLive, approvedResumeHash: "hash-res-2" }, now)).toMatchObject({ ok: false, code: "wrong_document" });
    // Material answer change after authorization
    const tampered = { ...snap, answers: snap.answers.map((a, i) => (i === 0 ? { ...a, value: "Different" } : a)) };
    expect(computeSnapshotIntegrityHash(tampered)).not.toBe(snap.integrityHash);
    expect(verifySubmissionAuthorization(tampered, validAuth, baseLive, now)).toMatchObject({ ok: false, code: "tampered_or_changed" });
  });

  it("renders compact Telegram panel lines only when M21 state is present", () => {
    expect(m21PanelLines({ handoff: {} } as unknown as PackageView["package"])).toEqual([]);
    const lines = m21PanelLines({
      handoff: {
        m21: {
          snapshot: snap,
          authorization: validAuth,
          execution: {
            attemptId: "att-1",
            authorizationId: "auth-1",
            provider: "greenhouse",
            outcome: "outcome_unknown",
            reason: "Gateway timeout",
            receiptRef: null,
            retryAllowed: false,
            recordedAt: "2026-12-14T12:15:00Z",
          },
        },
      },
    } as unknown as PackageView["package"]);
    expect(lines.join("\n")).toContain("Employer preflight: portal ready.");
    expect(lines.join("\n")).toContain("Application snapshot v1: authorized");
    expect(lines.join("\n")).toContain("Submission outcome uncertain");
  });

  it("Greenhouse, Ashby, and Lever adapters enforce provider-specific confirmation, origin checks, ambiguous outcome lock, and CAPTCHA human-assist", async () => {
    const ghUrl = `https://job-boards.greenhouse.io/${snap.employer.boardToken}/jobs/${snap.employer.postingId}`;
    const ghCtx: SubmissionAdapterContext = {
      attemptId: "att-gh-1",
      snapshot: snap,
      authorization: validAuth,
      postingUrl: ghUrl,
    };
    const makeDriver = (over: Partial<BrowserSubmitDriver> = {}): BrowserSubmitDriver => ({
      getUrl: async () => ghUrl,
      detectBlocker: async () => null,
      listRequiredQuestions: async () => ["First Name"],
      clickSubmit: async () => ({ clicked: true }),
      waitForObservation: async () => ({
        url: `${ghUrl}/confirmation`,
        confirmationSelectorMatched: true,
        confirmationText: "Thank you for applying!",
        receiptRef: "GH-9912",
      }),
      ...over,
    });

    // 1. Greenhouse verified confirmation -> submitted
    const ghOk = createGreenhouseSubmissionAdapter(makeDriver());
    expect(await ghOk.preflightCheck(ghCtx)).toMatchObject({ ok: true });
    expect(await ghOk.executeSubmit(ghCtx)).toMatchObject({ outcome: "submitted", receiptRef: "GH-9912" });

    // 2. Greenhouse click without confirmation (e.g. silent HTTP 200) -> outcome_unknown (locks blind retry!)
    const ghAmbiguous = createGreenhouseSubmissionAdapter(
      makeDriver({
        waitForObservation: async () => ({ url: ghUrl, confirmationText: null }),
      }),
    );
    expect(await ghAmbiguous.executeSubmit(ghCtx)).toMatchObject({ outcome: "outcome_unknown" });

    // 3. Greenhouse form validation rejection -> not_submitted (safe to fix & re-authorize)
    const ghValidation = createGreenhouseSubmissionAdapter(
      makeDriver({
        waitForObservation: async () => ({
          url: ghUrl,
          validationErrors: ["Province is required"],
        }),
      }),
    );
    expect(await ghValidation.executeSubmit(ghCtx)).toMatchObject({ outcome: "not_submitted" });

    // 4. Greenhouse unexpected navigation to another employer -> preflight fails & submit aborts as not_submitted
    const ghWrongOrigin = createGreenhouseSubmissionAdapter(
      makeDriver({ getUrl: async () => "https://job-boards.greenhouse.io/otherco/jobs/9999" }),
    );
    expect(await ghWrongOrigin.preflightCheck(ghCtx)).toMatchObject({ ok: false });
    expect(await ghWrongOrigin.executeSubmit(ghCtx)).toMatchObject({ outcome: "not_submitted" });

    // 5. Ashby verified confirmation vs MFA blocker
    const ashbyId = "11111111-2222-4333-8444-555555555555";
    const ashbySnap = {
      ...snap,
      employer: { company: "Feathery", provider: "ashby" as const, boardToken: "feathery", postingId: ashbyId },
      destinationOrigin: "https://jobs.ashbyhq.com",
    };
    const ashbyCtx: SubmissionAdapterContext = {
      attemptId: "att-ashby-1",
      snapshot: ashbySnap,
      authorization: { ...validAuth, employer: ashbySnap.employer, destinationOrigin: "https://jobs.ashbyhq.com" },
      postingUrl: `https://jobs.ashbyhq.com/feathery/${ashbyId}/application`,
    };
    const ashbyOk = createAshbySubmissionAdapter(
      makeDriver({
        getUrl: async () => `https://jobs.ashbyhq.com/feathery/${ashbyId}/application`,
        waitForObservation: async () => ({
          url: `https://jobs.ashbyhq.com/feathery/${ashbyId}/submitted`,
          confirmationText: "Your application has been submitted.",
        }),
      }),
    );
    expect(await ashbyOk.executeSubmit(ashbyCtx)).toMatchObject({ outcome: "submitted" });

    const ashbyAuthBlocker = createAshbySubmissionAdapter(
      makeDriver({
        getUrl: async () => `https://jobs.ashbyhq.com/feathery/${ashbyId}/application`,
        detectBlocker: async () => ({ kind: "mfa", detail: "Email verification code required" }),
      }),
    );
    expect(await ashbyAuthBlocker.preflightCheck(ashbyCtx)).toMatchObject({ ok: false, requiresHuman: true });
    expect(await ashbyAuthBlocker.executeSubmit(ashbyCtx)).toMatchObject({ outcome: "human_intervention_required" });

    // 6. Lever remains human-assisted (hCaptcha / anti-bot)
    const lever = createLeverHumanAssistedAdapter(makeDriver({ getUrl: async () => "https://jobs.lever.co/eqbank/1234/apply" }));
    expect(lever.supportsAutomatedSubmit).toBe(false);
    expect(await lever.executeSubmit(ghCtx)).toMatchObject({ outcome: "human_intervention_required" });
  });

  it("signs and verifies revision-bound Telegram binary approval callbacks (m21_approve / m21_needs_improvement)", () => {
    const secret = Buffer.from("0123456789abcdef0123456789abcdef");
    const pkgId = "6e01b91c-659e-4afa-9322-451040ba279a";
    expect(REVISION_BOUND.has("m21_approve")).toBe(true);
    expect(REVISION_BOUND.has("m21_needs_improvement")).toBe(true);

    const approveData = packageCallback("m21_approve", pkgId, 3, secret);
    const improveData = packageCallback("m21_needs_improvement", pkgId, 3, secret);
    expect(approveData.length).toBeLessThanOrEqual(64);
    expect(parseQuickApplyCallback(approveData, secret)).toEqual({ kind: "package", action: "m21_approve", packageId: pkgId, revision: 3 });
    expect(parseQuickApplyCallback(improveData, secret)).toEqual({ kind: "package", action: "m21_needs_improvement", packageId: pkgId, revision: 3 });
    // Tampered callback fails closed:
    expect(parseQuickApplyCallback(`${approveData.slice(0, -1)}X`, secret)).toBeNull();
  });
});
