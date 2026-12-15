/**
 * M20 autofill backend on PostgreSQL (synthetic data, 0 model calls): pairing, device authentication, application-bound
 * sessions, approval/revision revalidation, replay protection, exact approved documents, deterministic resolution with
 * the Answer Bank, preparation events (never a submission).
 */
import { mkdtempSync, rmSync, writeFileSync, readdirSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { createLocalStore } from "@/lib/documents/store";
import { authenticateDevice, autofillEnabled, closeSession, createPairingCode, createSession, matchPackages, pairDevice, recordReport, reportAccess, resolveForSession, revokeDevice, sessionDocument, validateSession } from "@/lib/autofill/service";
import { assistQueue, dashboardApplicationQueue, readAssist, recordAssistState } from "@/lib/quick-apply/assist";
import { confirmAnswer, retireAnswer, saveAnswer } from "@/lib/autofill/answer-bank";
import type { FieldDescriptor } from "@/lib/autofill/protocol";
import type { ExtensionDevice } from "@/lib/generated/prisma/client";
import { createTestPrisma, truncateAll } from "./helpers";
import { seedApprovedPackage, seedOwner } from "./m20-seed";

const db = createTestPrisma();
const dir = mkdtempSync(join(tmpdir(), "prorez-m20-db-"));
const store = createLocalStore(dir);
const EXT = "bckkegajekbejppafailgbclppmfmbnl";
const ORIGIN = `chrome-extension://${EXT}`;
afterAll(async () => { await db.$disconnect(); rmSync(dir, { recursive: true, force: true }); });
beforeEach(async () => { await truncateAll(db); process.env.PROREZ_EXTENSION_IDS = EXT; });
afterAll(() => { delete process.env.PROREZ_EXTENSION_IDS; });

async function paired(userId: string, origin = ORIGIN) {
  const { code } = await createPairingCode(db, userId);
  const r = await pairDevice(db, { code, origin });
  if (!r.ok) throw new Error(r.message);
  const a = await authenticateDevice(db, { authorization: `Bearer ${r.value.token}`, origin });
  if (!a.ok) throw new Error(a.message);
  return { device: a.value, token: r.value.token };
}
let n = 0;
const field = (label: string, extra: Partial<FieldDescriptor> = {}): FieldDescriptor => ({ id: `f${n++}`, control: "text", label, labels: {}, name: null, domId: null, autocomplete: null, section: null, options: [], required: false, maxLength: null, hasValue: false, currentValue: null, providerKey: null, repeat: null, accept: null, ...extra });
async function start(device: ExtensionDevice, s: { packageId: string; url: string }) {
  const r = await createSession(db, store, device, { packageId: s.packageId, url: `${s.url}#app`, tabId: 7, frameId: 0 });
  if (!r.ok) throw new Error(`${r.code}: ${r.message}`);
  return r.value;
}

describe("pairing and device authentication", () => {
  it("pairs once from the extension origin and authenticates by token + origin", async () => {
    const userId = await seedOwner(db);
    const { code } = await createPairingCode(db, userId);
    expect((await pairDevice(db, { code, origin: "https://evil.example" })).ok).toBe(false);
    const ok = await pairDevice(db, { code: code.toLowerCase(), origin: ORIGIN });
    expect(ok.ok).toBe(true);
    expect((await pairDevice(db, { code, origin: ORIGIN })).ok).toBe(false); // single use
    const token = ok.ok ? ok.value.token : "";
    const row = await db.extensionDevice.findFirstOrThrow({ where: { userId } });
    expect(row.tokenHash).not.toContain(token); // only the hash is stored
    expect((await authenticateDevice(db, { authorization: `Bearer ${token}`, origin: ORIGIN })).ok).toBe(true);
    expect((await authenticateDevice(db, { authorization: `Bearer ${token}`, origin: null })).ok).toBe(false);
    expect((await authenticateDevice(db, { authorization: `Bearer ${token}`, origin: "chrome-extension://aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" })).ok).toBe(false);
    expect((await authenticateDevice(db, { authorization: `Bearer ${"x".repeat(43)}`, origin: ORIGIN })).ok).toBe(false);
    await revokeDevice(db, userId, row.id);
    expect((await authenticateDevice(db, { authorization: `Bearer ${token}`, origin: ORIGIN })).ok).toBe(false);
  });
  it("refuses expired codes and extensions outside the allow-list", async () => {
    const userId = await seedOwner(db);
    const old = await createPairingCode(db, userId, new Date(Date.now() - 11 * 60_000));
    expect((await pairDevice(db, { code: old.code, origin: ORIGIN })).ok).toBe(false);
    process.env.PROREZ_EXTENSION_IDS = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
    const fresh = await createPairingCode(db, userId);
    expect((await pairDevice(db, { code: fresh.code, origin: ORIGIN })).ok).toBe(false);
  });
});

describe("application-bound sessions", () => {
  it("binds to the exact posting, not the ATS host", async () => {
    const userId = await seedOwner(db);
    const { device } = await paired(userId);
    const a = await seedApprovedPackage(db, store, { userId, board: "acmerobotics", postingId: "4100001" });
    await seedApprovedPackage(db, store, { userId, board: "globex", postingId: "4100002", company: "Globex" });
    const m = await matchPackages(db, userId, `${a.url}?gh_src=x`);
    expect(m.packages.map((p) => p.packageId)).toEqual([a.packageId]);
    // Same host, other employer's posting / other job of the same employer.
    for (const url of ["https://job-boards.greenhouse.io/globex/jobs/4100002", "https://job-boards.greenhouse.io/acmerobotics/jobs/4100003", "https://jobs.lever.co/acmerobotics/11111111-1111-1111-1111-111111111111", "https://job-boards.greenhouse.io.evil.example/acmerobotics/jobs/4100001"]) {
      const r = await createSession(db, store, device, { packageId: a.packageId, url, tabId: 1, frameId: 0 });
      expect(r.ok, url).toBe(false);
    }
    const info = await start(device, a);
    expect(info.binding).toMatchObject({ provider: "greenhouse", boardToken: "acmerobotics", postingId: "4100001" });
    expect(info.documents.find((d) => d.kind === "resume" && d.format === "pdf")?.artifactId).toBe(a.resumeId);
    const s = await validateSession(db, device, info.sessionId, { url: "https://job-boards.greenhouse.io/acmerobotics/jobs/4100009" });
    expect(s.ok).toBe(false);
  });
  it("never reaches another owner's package", async () => {
    const owner = await seedOwner(db), other = await seedOwner(db);
    const a = await seedApprovedPackage(db, store, { userId: owner });
    const { device: foreign } = await paired(other);
    const r = await createSession(db, store, foreign, { packageId: a.packageId, url: a.url, tabId: 1, frameId: 0 });
    expect(r).toMatchObject({ ok: false, status: 404 });
    expect((await matchPackages(db, other, a.url)).packages).toEqual([]);
    const { device } = await paired(owner);
    const info = await start(device, a);
    expect((await validateSession(db, foreign, info.sessionId, {})).ok).toBe(false);
  });
  it("refuses unapproved, stale or mismatched approvals", async () => {
    const userId = await seedOwner(db);
    const { device } = await paired(userId);
    const a = await seedApprovedPackage(db, store, { userId });
    await db.applicationPackage.update({ where: { id: a.packageId }, data: { status: "review_ready" } });
    expect(await createSession(db, store, device, { packageId: a.packageId, url: a.url, tabId: 1, frameId: 0 })).toMatchObject({ ok: false, code: "not_approved" });
    await db.applicationPackage.update({ where: { id: a.packageId }, data: { status: "approved", approvedResumeHash: "0".repeat(64) } });
    expect(await createSession(db, store, device, { packageId: a.packageId, url: a.url, tabId: 1, frameId: 0 })).toMatchObject({ ok: false, code: "artifact_mismatch" });
  });
  it("ends the session when the approval changes mid-session, and on expiry", async () => {
    const userId = await seedOwner(db);
    const { device } = await paired(userId);
    const a = await seedApprovedPackage(db, store, { userId });
    const info = await start(device, a);
    expect((await validateSession(db, device, info.sessionId, { url: a.url })).ok).toBe(true);
    // M19 withdraws approval when a document is edited: status back to review_ready, revision bumped.
    await db.applicationPackage.update({ where: { id: a.packageId }, data: { status: "review_ready", revision: 2 } });
    expect(await validateSession(db, device, info.sessionId, { url: a.url })).toMatchObject({ ok: false, code: "approval_changed" });
    expect((await db.autofillSession.findUniqueOrThrow({ where: { id: info.sessionId } })).status).toBe("invalidated");
    // Re-approved at revision 2: the old session stays ended; a new one is needed.
    await db.applicationPackage.update({ where: { id: a.packageId }, data: { status: "approved" } });
    expect((await validateSession(db, device, info.sessionId, { url: a.url })).ok).toBe(false);
    const again = await start(device, a);
    expect((await validateSession(db, device, again.sessionId, {}, new Date(Date.now() + 31 * 60_000)))).toMatchObject({ ok: false, code: "session_expired" });
  });
  it("rejects replayed and out-of-order mutating requests", async () => {
    const userId = await seedOwner(db);
    const { device } = await paired(userId);
    const a = await seedApprovedPackage(db, store, { userId });
    const info = await start(device, a);
    expect((await validateSession(db, device, info.sessionId, { url: a.url, seq: 1 })).ok).toBe(true);
    expect(await validateSession(db, device, info.sessionId, { url: a.url, seq: 1 })).toMatchObject({ ok: false, code: "replay" });
    expect((await validateSession(db, device, info.sessionId, { url: a.url, seq: 5 })).ok).toBe(true);
    expect(await validateSession(db, device, info.sessionId, { url: a.url, seq: 3 })).toMatchObject({ ok: false, code: "replay" });
  });
  it("a revoked device ends its sessions", async () => {
    const userId = await seedOwner(db);
    const { device } = await paired(userId);
    const a = await seedApprovedPackage(db, store, { userId });
    const info = await start(device, a);
    await revokeDevice(db, userId, device.id);
    expect((await db.autofillSession.findUniqueOrThrow({ where: { id: info.sessionId } })).status).toBe("revoked");
  });
});

describe("exact approved documents", () => {
  it("serves the bound bytes and detects tampering", async () => {
    const userId = await seedOwner(db);
    const { device } = await paired(userId);
    const a = await seedApprovedPackage(db, store, { userId, withLetter: true });
    const info = await start(device, a);
    expect(info.letterText).toContain("synthetic test letter");
    const s = (await validateSession(db, device, info.sessionId, {})) as { ok: true; value: Awaited<ReturnType<typeof db.autofillSession.findUniqueOrThrow>> };
    const d = await sessionDocument(db, store, s.value, "resume", "pdf");
    expect(d.ok && Buffer.from(d.value.bytes).equals(Buffer.from(a.resumePdf))).toBe(true);
    expect((await sessionDocument(db, store, s.value, "resume", "docx")).ok).toBe(false); // no DOCX export bound
    expect((await sessionDocument(db, store, s.value, "cover_letter", "pdf")).ok).toBe(true);
    // Corrupt the stored object behind ProRez's back.
    const files: string[] = [];
    const walk = (p: string) => { for (const f of readdirSync(p)) { const q = join(p, f); if (statSync(q).isDirectory()) walk(q); else files.push(q); } };
    walk(dir);
    for (const f of files) writeFileSync(f, Buffer.from("%PDF-1.4 tampered"));
    expect((await sessionDocument(db, store, s.value, "resume", "pdf")).ok).toBe(false);
  });
  it("warns (manual fallback) when the approved résumé was never exported", async () => {
    const userId = await seedOwner(db);
    const { device } = await paired(userId);
    const a = await seedApprovedPackage(db, store, { userId, exportFiles: false });
    const info = await start(device, a);
    expect(info.documents).toEqual([]);
    expect(info.warnings.join(" ")).toMatch(/No exported PDF/);
  });
});

describe("resolution, Answer Bank and preparation events", () => {
  it("fills facts, keeps sensitive fields manual, captures new questions, never submits", async () => {
    const userId = await seedOwner(db);
    const { device } = await paired(userId);
    const a = await seedApprovedPackage(db, store, { userId });
    const info = await start(device, a);
    const s = await validateSession(db, device, info.sessionId, { url: a.url, seq: 1 });
    if (!s.ok) throw new Error(s.message);
    await saveAnswer(db, userId, { question: "Are you willing to relocate?", answer: true, scope: "global", confirm: true });
    await saveAnswer(db, userId, { question: "Will you now or in the future require sponsorship to work in Canada?", answer: false, scope: "global", confirm: true });
    const fields = [
      field("First Name", { name: "first_name" }), field("Email", { control: "email" }), field("Phone", { control: "tel" }),
      field("Resume/CV", { control: "file" }), field("Are you willing to relocate?", { control: "radio_group", options: [{ value: "1", label: "Yes" }, { value: "0", label: "No" }] }),
      field("Will you now or in the future require sponsorship to work in Canada?", { control: "select", options: [{ value: "", label: "Select" }, { value: "y", label: "Yes" }, { value: "n", label: "No" }] }),
      field("What excites you about robotics?", { control: "textarea" }),
    ];
    const plan = await resolveForSession(db, s.value, fields);
    const kinds = Object.fromEntries(plan.items.map((i) => [fields.find((f) => f.id === i.fieldId)!.label, i.kind]));
    expect(kinds).toMatchObject({ "First Name": "fill", Email: "fill", Phone: "fill", "Resume/CV": "document", "Are you willing to relocate?": "fill", "What excites you about robotics?": "abstain" });
    const sponsorship = plan.items[5];
    expect(sponsorship.kind).toBe("sensitive");
    expect(sponsorship.value).toBeNull();
    expect(sponsorship.suggestion).toMatch(/No$/);
    const pending = await db.answerBankEntry.findMany({ where: { userId, status: "pending" } });
    expect(pending.map((p) => p.questionOriginal)).toEqual(["What excites you about robotics?"]);
    await recordReport(db, s.value, { fields: [{ fieldId: "f1", status: "filled_verified" }], attachments: [{ fieldId: "f3", document: "resume", status: "selected" }] });
    await closeSession(db, s.value, "done");
    const events = await db.applicationEvent.findMany({ where: { applicationId: a.applicationId }, orderBy: { occurredAt: "asc" } });
    expect(events.map((e) => e.type)).toEqual(expect.arrayContaining(["autofill_session_started", "autofill_fields_filled", "autofill_document_attached", "autofill_session_ended"]));
    expect(JSON.stringify(events.map((e) => e.metadata))).not.toContain("example.test"); // no field values in history
    const app = await db.application.findUniqueOrThrow({ where: { id: a.applicationId } });
    expect(app.submissionStatus).toBe("not_submitted");
    expect((await db.applicationPackage.findUniqueOrThrow({ where: { id: a.packageId } })).status).toBe("approved");
  });
  it("keeps version history, scopes and expiry", async () => {
    const userId = await seedOwner(db);
    const e1 = await saveAnswer(db, userId, { question: "How did you hear about us?", answer: "University career fair", scope: "global", confirm: false });
    expect(e1.status).toBe("draft");
    const e2 = await confirmAnswer(db, userId, e1.id, new Date("2027-06-01"));
    expect(e2?.status).toBe("confirmed");
    const e3 = await saveAnswer(db, userId, { question: "How did you hear about us?", answer: "Company website", scope: "global", confirm: true });
    expect(e3.id).toBe(e1.id);
    expect(e3.version).toBe(3);
    await retireAnswer(db, userId, e1.id);
    const revs = await db.answerBankRevision.findMany({ where: { entryId: e1.id }, orderBy: { version: "asc" } });
    expect(revs.map((r) => r.change)).toEqual(["created", "confirmed", "updated", "retired"]);
    await expect(saveAnswer(db, userId, { question: "Why do you want to work at Acme Robotics?", company: "Acme Robotics", answer: "…", scope: "global", confirm: true })).rejects.toThrow(/names the employer/);
    const s = await saveAnswer(db, userId, { question: "Do you have a criminal record?", answer: false, scope: "global", confirm: true });
    expect(s.sensitivity).toBe("sensitive");
    // Another owner never sees these.
    const other = await seedOwner(db);
    expect(await db.answerBankEntry.count({ where: { userId: other } })).toBe(0);
    await expect(confirmAnswer(db, other, e1.id, null)).resolves.toBeNull();
  });
});

describe("adversarial (M20 release candidate)", () => {
  it("is off by default: no allow-list means no pairing and no authentication, even with a valid token", async () => {
    const userId = await seedOwner(db);
    const { token } = await paired(userId);
    delete process.env.PROREZ_EXTENSION_IDS;
    expect(autofillEnabled()).toBe(false);
    expect(autofillEnabled({ PROREZ_EXTENSION_IDS: "not-an-id" })).toBe(false);
    const { code } = await createPairingCode(db, userId);
    expect(await pairDevice(db, { code, origin: ORIGIN })).toMatchObject({ ok: false, code: "forbidden_origin" });
    expect(await authenticateDevice(db, { authorization: `Bearer ${token}`, origin: ORIGIN })).toMatchObject({ ok: false, code: "forbidden_origin" });
  });
  it("refuses an expired device token and a token presented by a web page origin", async () => {
    const userId = await seedOwner(db);
    const { device, token } = await paired(userId);
    for (const origin of ["https://job-boards.greenhouse.io", "null", "chrome-extension://bckkegajekbejppafailgbclppmfmbnl/panel.html"]) {
      expect((await authenticateDevice(db, { authorization: `Bearer ${token}`, origin })).ok).toBe(false);
    }
    await db.extensionDevice.update({ where: { id: device.id }, data: { expiresAt: new Date(Date.now() - 1000) } });
    expect(await authenticateDevice(db, { authorization: `Bearer ${token}`, origin: ORIGIN })).toMatchObject({ ok: false, code: "device_expired" });
  });
  it("a session id is only usable by the device that created it (same owner or not)", async () => {
    const userId = await seedOwner(db);
    const { device } = await paired(userId);
    const other = (await paired(userId)).device;
    const stranger = (await paired(await seedOwner(db))).device;
    const a = await seedApprovedPackage(db, store, { userId });
    const info = await start(device, a);
    expect(await validateSession(db, other, info.sessionId, { url: a.url })).toMatchObject({ ok: false, code: "not_found" });
    expect(await validateSession(db, stranger, info.sessionId, { url: a.url })).toMatchObject({ ok: false, code: "not_found" });
    expect(await validateSession(db, device, "../../etc/passwd", {})).toMatchObject({ ok: false, code: "not_found" });
    // Another owner's package id, presented with a valid device and the right URL: refused before anything is read.
    expect(await createSession(db, store, stranger, { packageId: a.packageId, url: a.url, tabId: 1, frameId: 0 })).toMatchObject({ ok: false, code: "not_found" });
    expect((await matchPackages(db, (await db.extensionDevice.findUniqueOrThrow({ where: { id: stranger.id } })).userId, a.url)).packages).toEqual([]);
  });
  it("concurrent requests: exactly one of two identical sequence numbers wins; distinct sessions do not interfere", async () => {
    const userId = await seedOwner(db);
    const { device } = await paired(userId);
    const a = await seedApprovedPackage(db, store, { userId });
    const b = await seedApprovedPackage(db, store, { userId });
    const sa = await start(device, a), sb = await start(device, b);
    const same = await Promise.all([1, 2, 3, 4].map(() => validateSession(db, device, sa.sessionId, { url: a.url, seq: 7 })));
    expect(same.filter((r) => r.ok).length).toBe(1);
    const both = await Promise.all([validateSession(db, device, sa.sessionId, { url: a.url, seq: 8 }), validateSession(db, device, sb.sessionId, { url: b.url, seq: 1 })]);
    expect(both.every((r) => r.ok)).toBe(true);
  });
  it("approval goes stale during an active fill: the artifact no longer matches, so the report is refused and the session ends", async () => {
    const userId = await seedOwner(db);
    const { device } = await paired(userId);
    const a = await seedApprovedPackage(db, store, { userId });
    const info = await start(device, a);
    const s1 = await validateSession(db, device, info.sessionId, { url: a.url, seq: 1 });
    expect(s1.ok).toBe(true);
    if (s1.ok) await resolveForSession(db, s1.value, [field("First name")]);
    // A newer résumé version appears while the package row still says "approved" (edit racing the fill).
    await db.resumeArtifact.create({ data: { id: `res-newer-${Date.now()}`, applicationId: a.applicationId, jobId: a.jobId, version: "2", title: "Résumé", generationStatus: "ready", baseTemplate: "studio-v1", highlightedSkills: [], userId, content: {}, contentHash: "f".repeat(64), source: "manual" } });
    expect(await validateSession(db, device, info.sessionId, { url: a.url, seq: 2 })).toMatchObject({ ok: false, code: "approval_changed" });
    expect((await db.autofillSession.findUniqueOrThrow({ where: { id: info.sessionId } })).status).toBe("invalidated");
  });
  it("another posting on the same ATS host, and look-alike hosts, are outside the binding", async () => {
    const userId = await seedOwner(db);
    const { device } = await paired(userId);
    const a = await seedApprovedPackage(db, store, { userId, board: "acmerobotics", postingId: "4200001" });
    const info = await start(device, a);
    for (const url of [
      "https://job-boards.greenhouse.io/acmerobotics/jobs/4200002",
      "https://job-boards.greenhouse.io/otherco/jobs/4200001",
      "https://job-boards.greenhouse.io.evil.example/acmerobotics/jobs/4200001",
      "http://job-boards.greenhouse.io/acmerobotics/jobs/4200001",
      "https://evil.example/?u=https://job-boards.greenhouse.io/acmerobotics/jobs/4200001",
    ]) expect(await validateSession(db, device, info.sessionId, { url })).toMatchObject({ ok: false, code: "url_mismatch" });
  });
  it("documents: only the session's bound kinds and formats exist; nothing else can be requested", async () => {
    const userId = await seedOwner(db);
    const { device } = await paired(userId);
    const a = await seedApprovedPackage(db, store, { userId }); // résumé only, PDF only
    const info = await start(device, a);
    const s = await validateSession(db, device, info.sessionId, {});
    if (!s.ok) throw new Error(s.message);
    expect((await sessionDocument(db, store, s.value, "cover_letter", "pdf")).ok).toBe(false);
    expect((await sessionDocument(db, store, s.value, "resume", "docx")).ok).toBe(false);
    // A tampered session row pointing at a version id that is not this artifact's export is not served either.
    const docs = (s.value.documents as { versionId: string }[]).map((d) => ({ ...d, versionId: "00000000-0000-0000-0000-000000000000" }));
    await db.autofillSession.update({ where: { id: s.value.id }, data: { documents: docs } });
    const s2 = await validateSession(db, device, info.sessionId, {});
    expect(s2.ok && (await sessionDocument(db, store, s2.value, "resume", "pdf")).ok).toBe(false);
  });
});

describe("M20E resumable applications (no migration: state in the package's handoff JSON)", () => {
  const seqOf = (() => { let n = 100; return () => ++n; })();
  const access = async (device: ExtensionDevice, sessionId: string, body: Parameters<typeof reportAccess>[2]) => {
    const s = await validateSession(db, device, sessionId, { seq: seqOf() });
    if (!s.ok) return s;
    return reportAccess(db, s.value, body);
  };

  it("sign-in pause and resume: same approved documents, nothing regenerated, never submitted", async () => {
    const userId = await seedOwner(db);
    const { device } = await paired(userId);
    const a = await seedApprovedPackage(db, store, { userId });
    const artifactsBefore = await db.resumeArtifact.count({ where: { userId } });
    const tasksBefore = await db.workflowRun.count({ where: { userId } });
    const first = await start(device, a);
    expect(readAssist(await db.applicationPackage.findUniqueOrThrow({ where: { id: a.packageId } }))?.state).toBe("form_ready");
    // The employer's sign-in page on the same origin: only an access state may be claimed there.
    expect(await access(device, first.sessionId, { url: "https://job-boards.greenhouse.io/acmerobotics/login?token=SECRET", state: "authentication_required", reasons: ["password field"] })).toMatchObject({ ok: true, value: { state: "authentication_required", changed: true } });
    expect(await access(device, first.sessionId, { url: "https://job-boards.greenhouse.io/acmerobotics/login", state: "form_ready" })).toMatchObject({ ok: false, code: "url_mismatch" });
    // Left the page (e.g. to an identity provider): paused.
    expect(await access(device, first.sessionId, { state: "paused" })).toMatchObject({ ok: true });
    // Back on the posting: a new session resumes with the same approved artifacts.
    const second = await start(device, a);
    expect(second.documents.find((d) => d.kind === "resume" && d.format === "pdf")?.artifactId).toBe(a.resumeId);
    const pkg = await db.applicationPackage.findUniqueOrThrow({ where: { id: a.packageId } });
    const assist = readAssist(pkg)!;
    expect(assist.state).toBe("form_ready");
    expect(assist.history.map((h) => `${h.state}${h.event ? `/${h.event}` : ""}`)).toEqual(["form_ready", "authentication_required", "paused/paused", "form_ready/resumed"]);
    // No query strings (tokens) are kept; paths are masked patterns.
    expect(JSON.stringify(assist)).not.toMatch(/SECRET|token=/);
    expect(pkg.status).toBe("approved");
    expect(pkg.approvedResumeId).toBe(a.resumeId);
    expect(await db.resumeArtifact.count({ where: { userId } })).toBe(artifactsBefore);
    expect(await db.workflowRun.count({ where: { userId } })).toBe(tasksBefore);
    expect(await db.applicationEvent.count({ where: { applicationId: a.applicationId, type: "submission_recorded" } })).toBe(0);
  });

  it("identity providers may only report an access state; foreign origins and other owners are refused", async () => {
    const userId = await seedOwner(db), other = await seedOwner(db);
    const { device } = await paired(userId);
    const { device: foreign } = await paired(other);
    const a = await seedApprovedPackage(db, store, { userId });
    const info = await start(device, a);
    expect(await access(device, info.sessionId, { url: "https://accounts.google.com/signin/v2?continue=x", state: "authentication_required" })).toMatchObject({ ok: true });
    expect(readAssist(await db.applicationPackage.findUniqueOrThrow({ where: { id: a.packageId } }))?.history.at(-1)).toMatchObject({ provider: "identity_provider", path: "accounts.google.com/" });
    expect(await access(device, info.sessionId, { url: "https://accounts.google.com/", state: "form_ready" })).toMatchObject({ ok: false, code: "url_mismatch" });
    expect(await access(device, info.sessionId, { url: "https://evil.example/login", state: "authentication_required" })).toMatchObject({ ok: false, code: "url_mismatch" });
    expect(await access(device, info.sessionId, { url: "https://accounts.google.com.evil.example/", state: "authentication_required" })).toMatchObject({ ok: false });
    expect((await validateSession(db, foreign, info.sessionId, { seq: seqOf() })).ok).toBe(false);
    expect(await recordAssistState(db, other, a.packageId, { state: "paused" })).toMatchObject({ ok: false, code: "not_found" });
  });

  it("a stale approval ends the session: resuming is refused until the owner re-approves", async () => {
    const userId = await seedOwner(db);
    const { device } = await paired(userId);
    const a = await seedApprovedPackage(db, store, { userId });
    const info = await start(device, a);
    await db.applicationPackage.update({ where: { id: a.packageId }, data: { revision: { increment: 1 } } });
    expect(await access(device, info.sessionId, { state: "paused" })).toMatchObject({ ok: false, code: "approval_changed" });
    // Approval withdrawn (a document was edited): no new session, no state change, until the owner re-approves.
    await db.applicationPackage.update({ where: { id: a.packageId }, data: { status: "review_ready", approvedAt: null, approvedResumeId: null, approvedResumeHash: null, approvedCoverLetterId: null, approvedCoverLetterHash: null, approvedBy: null } });
    expect((await createSession(db, store, device, { packageId: a.packageId, url: a.url, tabId: 1, frameId: 0 })).ok).toBe(false);
    expect(await recordAssistState(db, userId, a.packageId, { state: "form_ready" })).toMatchObject({ ok: false, code: "invalid_transition" });
  });

  it("never moves a submitted package; the queue groups packages by what they need", async () => {
    const userId = await seedOwner(db);
    const { device } = await paired(userId);
    const ready = await seedApprovedPackage(db, store, { userId, postingId: "4200001" });
    const blocked = await seedApprovedPackage(db, store, { userId, postingId: "4200002" });
    const done = await seedApprovedPackage(db, store, { userId, postingId: "4200003" });
    const b = await start(device, blocked);
    await access(device, b.sessionId, { url: blocked.url, state: "verification_required" });
    await db.applicationPackage.update({ where: { id: done.packageId }, data: { status: "submitted" } });
    expect(await recordAssistState(db, userId, done.packageId, { state: "form_ready" })).toMatchObject({ ok: false, code: "invalid_transition" });
    const q = await assistQueue(db, userId);
    expect(q.ready_to_fill.map((i) => i.packageId)).toEqual([ready.packageId]);
    expect(q.needs_you.map((i) => [i.packageId, i.state])).toEqual([[blocked.packageId, "verification_required"]]);
    expect(q.submitted.map((i) => [i.packageId, i.state])).toEqual([[done.packageId, "manually_submitted"]]);
  });

  it("Telegram: no blocker ping by default; with notifyBlockers on, exactly one per state, never with a password or code", async () => {
    const userId = await seedOwner(db);
    const a = await seedApprovedPackage(db, store, { userId });
    await db.telegramConnection.create({ data: { userId, chatId: BigInt(77), telegramUserId: BigInt(77), linkedAt: new Date() } });
    await db.applicationPackage.update({ where: { id: a.packageId }, data: { telegramChatId: BigInt(77) } });
    await recordAssistState(db, userId, a.packageId, { state: "authentication_required" });
    expect(await db.notificationOutbox.count({ where: { userId } })).toBe(0);
    await db.masterResume.upsert({ where: { userId }, update: { letterPreferences: { quickApply: { notifyBlockers: true } } }, create: { userId, letterPreferences: { quickApply: { notifyBlockers: true } } } });
    await recordAssistState(db, userId, a.packageId, { state: "verification_required" });
    await recordAssistState(db, userId, a.packageId, { state: "verification_required" });
    const rows = await db.notificationOutbox.findMany({ where: { userId } });
    expect(rows).toHaveLength(1);
    expect((rows[0].payload as { text: string }).text).toMatch(/^Needs you on the employer's site/);
    expect((rows[0].payload as { text: string }).text).not.toMatch(/enter (?:your )?(?:code|password) here/i);
  });

  it("dashboardApplicationQueue separates awaiting_approval, paused, needs_you, ready_to_fill, review_before_submitting and submitted", async () => {
    const userId = await seedOwner(db);
    const awaiting = await seedApprovedPackage(db, store, { userId, postingId: "4300001" });
    const paused = await seedApprovedPackage(db, store, { userId, postingId: "4300002" });
    const blocked = await seedApprovedPackage(db, store, { userId, postingId: "4300003" });
    const ready = await seedApprovedPackage(db, store, { userId, postingId: "4300004" });
    const review = await seedApprovedPackage(db, store, { userId, postingId: "4300005" });
    const submitted = await seedApprovedPackage(db, store, { userId, postingId: "4300006" });

    await db.applicationPackage.update({ where: { id: awaiting.packageId }, data: { status: "review_ready" } });
    await recordAssistState(db, userId, paused.packageId, { state: "paused", event: "paused" });
    await recordAssistState(db, userId, blocked.packageId, { state: "authentication_required", reason: "SSO login" });
    await recordAssistState(db, userId, review.packageId, { state: "review_required" });
    await db.applicationPackage.update({ where: { id: submitted.packageId }, data: { status: "submitted" } });

    const q = await dashboardApplicationQueue(db, userId);
    expect(q.awaiting_approval.map((i) => i.packageId)).toEqual([awaiting.packageId]);
    expect(q.paused.map((i) => i.packageId)).toEqual([paused.packageId]);
    expect(q.needs_you.map((i) => [i.packageId, i.reason])).toEqual([[blocked.packageId, "SSO login"]]);
    expect(q.ready_to_fill.map((i) => i.packageId)).toEqual([ready.packageId]);
    expect(q.review_before_submitting.map((i) => i.packageId)).toEqual([review.packageId]);
    expect(q.submitted.map((i) => i.packageId)).toEqual([submitted.packageId]);
  });
});
