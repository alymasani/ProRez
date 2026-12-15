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
});
