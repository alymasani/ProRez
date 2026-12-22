/**
 * M20 backend for the ProRez browser extension. The backend is authoritative: every call re-authenticates the device,
 * re-reads the session, and re-checks that the package is still approved at the same revision with the same approved
 * artifacts and hashes. Packages are only ever reached through `ownedPackage(db, userId, id)` (the M19 owner boundary)
 * before `packageView(db, pkg)` is used.
 *
 * Nothing here submits an application or changes `applications.submission_status`; it records preparation events only.
 */
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import type { AutofillSession, ExtensionDevice, PrismaClient } from "../generated/prisma/client";
import { readVersion } from "../documents/service";
import type { ObjectStore } from "../documents/store";
import { ownedPackage, packageView } from "../quick-apply/service";
import { NEEDS_YOU, readAssist, recordAssistState, stateFromAccess, type AssistState } from "../quick-apply/assist";
import { isIdentityProviderHost, type AccessState } from "./access";
import type { LetterContent, ResumeContent } from "../studio/content";
import { identityFromUrl, sameIdentity, urlInBinding, WAVE1, type JobIdentity } from "./binding";
import { readApplicationProfile } from "./application-profile";
import { buildFacts } from "./facts";
import { employerKey, normalizeQuestion, extractFacets } from "./intents";
import { MAX_DOCUMENT_BYTES, type AttachResult, type DocumentKind, type FieldDescriptor, type FieldResult, type FillPlan, type SessionDocument, type SessionInfo } from "./protocol";
import type { BankEntry } from "./resolve";
import { resolvePlan, type ResolveDeps } from "./semantic/service";
import { parseMappingKey, recordMappingExecution } from "./semantic/knowledge";

export const PAIRING_TTL_MS = 10 * 60_000;
export const DEVICE_TTL_MS = 30 * 24 * 3600_000;
export const SESSION_TTL_MS = 30 * 60_000;

export type Fail = { ok: false; status: number; code: string; message: string };
export type Ok<T> = { ok: true; value: T };
const fail = (status: number, code: string, message: string): Fail => ({ ok: false, status, code, message });
const sha256 = (s: string | Uint8Array) => createHash("sha256").update(s).digest("hex");

// ---------------------------------------------------------------------------------------------------------------
// Pairing and device authentication
// ---------------------------------------------------------------------------------------------------------------

const CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"; // no 0/O/1/I

/** One-time pairing code shown to the signed-in owner in ProRez (10 chars ≈ 50 bits; 10 minutes; single use). */
export async function createPairingCode(db: PrismaClient, userId: string, now = new Date()) {
  const bytes = randomBytes(10);
  const code = [...bytes].map((b) => CODE_ALPHABET[b % 32]).join("");
  const device = await db.extensionDevice.create({ data: { userId, status: "pending", pairingCodeHash: sha256(code), pairingExpiresAt: new Date(now.getTime() + PAIRING_TTL_MS) } });
  return { deviceId: device.id, code: `${code.slice(0, 5)}-${code.slice(5)}`, expiresAt: device.pairingExpiresAt! };
}

export function parseExtensionOrigin(origin: string | null): string | null {
  const m = /^chrome-extension:\/\/([a-p]{32})$/.exec(origin ?? "");
  return m ? m[1] : null;
}

/** Allow-listed extension IDs (`PROREZ_EXTENSION_IDS`, comma-separated). Empty = ProRez Autofill is OFF (default). */
export function extensionIds(env: Record<string, string | undefined> = process.env): string[] {
  return (env.PROREZ_EXTENSION_IDS ?? "").split(",").map((x) => x.trim()).filter((x) => /^[a-p]{32}$/.test(x));
}
export const autofillEnabled = (env: Record<string, string | undefined> = process.env) => extensionIds(env).length > 0;

/**
 * Bridge (`PROREZ_BRIDGE_API=on` + `PROREZ_BRIDGE_EXTENSION_IDS`): a separate extension that may call only the
 * `/api/extension/bridge/*` routes. Both unset (default) = Bridge OFF and autofill behaves exactly as before.
 */
export function bridgeExtensionIds(env: Record<string, string | undefined> = process.env): string[] {
  return (env.PROREZ_BRIDGE_EXTENSION_IDS ?? "").split(",").map((x) => x.trim()).filter((x) => /^[a-p]{32}$/.test(x));
}
export const bridgeApiEnabled = (env: Record<string, string | undefined> = process.env) => env.PROREZ_BRIDGE_API === "on" && bridgeExtensionIds(env).length > 0;

/** Which routes a device may call: autofill/M21 routes, or the Bridge routes. A Bridge ID is never an autofill ID. */
export type DeviceScope = "autofill" | "bridge";

// Fails closed: with no allow-list nothing can pair or authenticate.
function allowedExtension(id: string, scope: DeviceScope = "autofill"): boolean {
  if (scope === "bridge") return bridgeApiEnabled() && bridgeExtensionIds().includes(id);
  return extensionIds().includes(id) && !bridgeExtensionIds().includes(id);
}

/** Exchanges a pairing code for a device token. The token is returned once and stored only as a hash. */
export async function pairDevice(db: PrismaClient, input: { code: string; origin: string | null; label?: string }, now = new Date()): Promise<Ok<{ deviceId: string; token: string; expiresAt: Date }> | Fail> {
  const extensionId = parseExtensionOrigin(input.origin);
  if (!extensionId || !(allowedExtension(extensionId, "autofill") || allowedExtension(extensionId, "bridge"))) return fail(403, "forbidden_origin", "Pairing is only accepted from the ProRez extension.");
  const code = input.code.toUpperCase().replace(/[^A-Z0-9]/g, "");
  if (code.length !== 10) return fail(400, "invalid_code", "Enter the 10-character code shown in ProRez.");
  const token = randomBytes(32).toString("base64url");
  const expiresAt = new Date(now.getTime() + DEVICE_TTL_MS);
  // Single use: the code hash is cleared in the same conditional update that activates the device.
  const r = await db.extensionDevice.updateMany({
    where: { pairingCodeHash: sha256(code), status: "pending", pairingExpiresAt: { gt: now } },
    data: { status: "active", pairingCodeHash: null, pairingExpiresAt: null, tokenHash: sha256(token), extensionId, expiresAt, label: (input.label ?? "Browser extension").slice(0, 80) },
  });
  if (r.count !== 1) return fail(401, "invalid_code", "This code is wrong, expired or already used. Create a new one in ProRez.");
  const device = await db.extensionDevice.findUnique({ where: { tokenHash: sha256(token) }, select: { id: true } });
  return { ok: true, value: { deviceId: device!.id, token, expiresAt } };
}

/** Bearer token + the extension's own origin. Fails closed on anything missing. */
export async function authenticateDevice(db: PrismaClient, headers: { authorization: string | null; origin: string | null }, now = new Date(), scope: DeviceScope = "autofill"): Promise<Ok<ExtensionDevice> | Fail> {
  const extensionId = parseExtensionOrigin(headers.origin);
  if (!extensionId) return fail(403, "forbidden_origin", "Requests must come from the ProRez extension.");
  const m = /^Bearer ([A-Za-z0-9_-]{43})$/.exec(headers.authorization ?? "");
  if (!m) return fail(401, "unauthenticated", "Pair the extension with ProRez first.");
  const device = await db.extensionDevice.findUnique({ where: { tokenHash: sha256(m[1]) } });
  if (!device || device.status !== "active") return fail(401, "unauthenticated", "This extension is not paired (or was revoked). Pair it again from ProRez.");
  if (device.expiresAt && device.expiresAt <= now) return fail(401, "device_expired", "The pairing expired. Pair the extension again from ProRez.");
  const a = Buffer.from(device.extensionId ?? ""), b = Buffer.from(extensionId);
  if (a.length !== b.length || !timingSafeEqual(a, b) || !allowedExtension(extensionId, scope)) return fail(403, "forbidden_origin", "This token belongs to a different extension.");
  if (!device.lastUsedAt || now.getTime() - device.lastUsedAt.getTime() > 60_000) await db.extensionDevice.update({ where: { id: device.id }, data: { lastUsedAt: now } });
  return { ok: true, value: device };
}

export async function revokeDevice(db: PrismaClient, userId: string, deviceId: string, now = new Date()) {
  const r = await db.extensionDevice.updateMany({ where: { id: deviceId, userId, status: { not: "revoked" } }, data: { status: "revoked", revokedAt: now, tokenHash: null, pairingCodeHash: null } });
  await db.autofillSession.updateMany({ where: { deviceId, userId, status: "active" }, data: { status: "revoked", statusReason: "device revoked", closedAt: now } });
  return r.count === 1;
}

export async function listDevices(db: PrismaClient, userId: string) {
  return db.extensionDevice.findMany({ where: { userId, status: { not: "pending" } }, orderBy: { createdAt: "desc" }, select: { id: true, label: true, status: true, extensionId: true, createdAt: true, lastUsedAt: true, expiresAt: true, revokedAt: true } });
}

// ---------------------------------------------------------------------------------------------------------------
// Package discovery and session creation
// ---------------------------------------------------------------------------------------------------------------

async function jobIdentities(db: PrismaClient, jobId: string): Promise<JobIdentity[]> {
  const obs = await db.sourceObservation.findMany({ where: { jobId, atsProvider: { in: [...WAVE1] } }, select: { atsProvider: true, atsBoardToken: true, atsPostingId: true } });
  const ids: JobIdentity[] = obs.filter((o) => o.atsBoardToken && o.atsPostingId).map((o) => ({ provider: o.atsProvider as JobIdentity["provider"], boardToken: o.atsBoardToken!, postingId: o.atsPostingId! }));
  const app = await db.application.findUnique({ where: { jobId }, select: { applicationUrl: true } });
  const job = await db.jobPosting.findUnique({ where: { id: jobId }, select: { postingUrl: true } });
  for (const u of [app?.applicationUrl, job?.postingUrl]) { const id = u ? identityFromUrl(u) : null; if (id) ids.push(id); }
  return ids;
}

/** Approved packages of this owner whose job is exactly the posting open in the tab. */
export async function matchPackages(db: PrismaClient, userId: string, url: string) {
  const id = identityFromUrl(url);
  if (!id) return { supported: false as const, packages: [] };
  const pkgs = await db.applicationPackage.findMany({ where: { userId, status: "approved" }, orderBy: { approvedAt: "desc" }, take: 50 });
  const out: { packageId: string; title: string; company: string; revision: number }[] = [];
  for (const p of pkgs) {
    if (!(await jobIdentities(db, p.jobId)).some((j) => sameIdentity(j, id))) continue;
    const job = await db.jobPosting.findUnique({ where: { id: p.jobId }, select: { title: true, company: true } });
    out.push({ packageId: p.id, title: job?.title ?? "Job", company: job?.company ?? "", revision: p.revision });
  }
  return { supported: true as const, provider: id.provider, packages: out };
}

/** Exported files of an approved artifact (approved format only), newest per format, integrity-checked. */
async function approvedExports(db: PrismaClient, store: ObjectStore, userId: string, kind: DocumentKind, artifactId: string, artifactVersion: string): Promise<SessionDocument[]> {
  const rows = await db.careerDocumentVersion.findMany({
    where: { document: { userId, kind }, structuredContent: { path: ["artifactId"], equals: artifactId } },
    orderBy: { createdAt: "desc" },
    select: { id: true, sha256: true, sizeBytes: true, mimeType: true, originalFilename: true, structuredContent: true },
  });
  const out: SessionDocument[] = [];
  for (const format of ["pdf", "docx"] as const) {
    const row = rows.find((r) => { const s = r.structuredContent as { format?: string; formatOverride?: boolean }; return s.format === format && s.formatOverride !== true; });
    if (!row || row.sizeBytes > MAX_DOCUMENT_BYTES) continue;
    const file = await readVersion(db, store, { userId, versionId: row.id }).catch(() => null); // verifies stored bytes against sha256
    if (!file || sha256(file.bytes) !== row.sha256) continue;
    out.push({ kind, artifactId, artifactVersion, format, versionId: row.id, sha256: row.sha256, sizeBytes: row.sizeBytes, mimeType: row.mimeType, filename: row.originalFilename });
  }
  return out;
}

interface Approved { resume: { id: string; hash: string; version: string; header: ResumeContent["header"] | null }; letter: { id: string; hash: string; version: string; text: string | null } | null }

/** The package's approval, re-verified against the immutable artifacts (never trust the package row alone). */
async function verifyApproval(db: PrismaClient, pkg: NonNullable<Awaited<ReturnType<typeof ownedPackage>>>): Promise<Ok<Approved> | Fail> {
  if (pkg.status !== "approved" || !pkg.approvedResumeId || !pkg.approvedResumeHash) return fail(409, "not_approved", "This application package is not approved (approve it in ProRez first).");
  if (pkg.resumeId !== pkg.approvedResumeId || (pkg.coverLetterId ?? null) !== (pkg.approvedCoverLetterId ?? null)) return fail(409, "approval_stale", "The package's documents changed after approval. Review and approve again in ProRez.");
  const resume = await db.resumeArtifact.findFirst({ where: { id: pkg.approvedResumeId, userId: pkg.userId, applicationId: pkg.applicationId }, select: { id: true, version: true, contentHash: true, approvedAt: true, content: true } });
  if (!resume || !resume.approvedAt || resume.contentHash !== pkg.approvedResumeHash) return fail(409, "artifact_mismatch", "The approved résumé no longer matches its approval.");
  const newest = await db.resumeArtifact.findFirst({ where: { applicationId: pkg.applicationId, userId: pkg.userId }, orderBy: { createdAt: "desc" }, select: { id: true } });
  if (newest?.id !== resume.id) return fail(409, "approval_stale", "A newer résumé version exists. Review and approve again in ProRez.");
  let letter: Approved["letter"] = null;
  if (pkg.approvedCoverLetterId) {
    const l = await db.coverLetterArtifact.findFirst({ where: { id: pkg.approvedCoverLetterId, userId: pkg.userId, applicationId: pkg.applicationId }, select: { id: true, version: true, contentHash: true, approvedAt: true, content: true } });
    if (!l || !l.approvedAt || l.contentHash !== pkg.approvedCoverLetterHash) return fail(409, "artifact_mismatch", "The approved cover letter no longer matches its approval.");
    const c = l.content as Partial<LetterContent> | null;
    const text = c?.paragraphs?.length ? [c.greeting, ...c.paragraphs.map((x) => x.text), c.closing, c.signature].filter(Boolean).join("\n\n") : null;
    letter = { id: l.id, hash: l.contentHash!, version: l.version, text };
  }
  const header = (resume.content as { header?: ResumeContent["header"] } | null)?.header ?? null;
  return { ok: true, value: { resume: { id: resume.id, hash: resume.contentHash!, version: resume.version, header }, letter } };
}

export async function createSession(db: PrismaClient, store: ObjectStore, device: ExtensionDevice, input: { packageId: string; url: string; tabId: number; frameId: number }, now = new Date()): Promise<Ok<SessionInfo> | Fail> {
  const pkg = await ownedPackage(db, device.userId, input.packageId);
  if (!pkg) return fail(404, "not_found", "No such application package.");
  const approval = await verifyApproval(db, pkg);
  if (!approval.ok) return approval;
  const page = identityFromUrl(input.url);
  if (!page) return fail(422, "unsupported_page", "This page is not a supported Greenhouse, Lever or Ashby application page.");
  const ids = await jobIdentities(db, pkg.jobId);
  if (!ids.some((j) => sameIdentity(j, page))) return fail(409, "job_mismatch", "This page is a different job from the approved package.");
  const view = await packageView(db, pkg);
  const documents = [
    ...(await approvedExports(db, store, device.userId, "resume", approval.value.resume.id, approval.value.resume.version)),
    ...(approval.value.letter ? await approvedExports(db, store, device.userId, "cover_letter", approval.value.letter.id, approval.value.letter.version) : []),
  ];
  const warnings = [...view.blocking, ...view.warnings];
  if (!documents.some((d) => d.kind === "resume" && d.format === "pdf")) warnings.push("No exported PDF of the approved résumé: export it in Resume Studio, or attach it yourself.");
  if (approval.value.letter && !documents.some((d) => d.kind === "cover_letter" && d.format === "pdf")) warnings.push("No exported PDF of the approved cover letter: export it in the Studio, or attach it yourself.");
  // One active session per package and device: a new one closes the previous (tab moved, panel reopened).
  await db.autofillSession.updateMany({ where: { packageId: pkg.id, deviceId: device.id, status: "active" }, data: { status: "closed", statusReason: "replaced by a new session", closedAt: now } });
  const s = await db.autofillSession.create({ data: {
    userId: device.userId, deviceId: device.id, packageId: pkg.id, applicationId: pkg.applicationId, jobId: pkg.jobId, packageRevision: pkg.revision,
    approvedResumeId: approval.value.resume.id, approvedResumeHash: approval.value.resume.hash,
    approvedCoverLetterId: approval.value.letter?.id ?? null, approvedCoverLetterHash: approval.value.letter?.hash ?? null,
    documents: documents as object[], provider: page.provider, boardToken: page.boardToken, postingId: page.postingId,
    allowedOrigin: page.origin, allowedPathPrefix: page.pathPrefix, tabId: input.tabId, frameId: input.frameId, expiresAt: new Date(now.getTime() + SESSION_TTL_MS), lastSeenAt: now,
  } });
  await db.applicationEvent.create({ data: { applicationId: pkg.applicationId, type: "autofill_session_started", source: "manual", message: "Opened ProRez Autofill on the employer's application page (preparation only; nothing is submitted).", metadata: { sessionId: s.id, packageId: pkg.id, revision: pkg.revision, provider: page.provider, observed: true }, occurredAt: now } });
  // M20E resume: the owner is back on the bound application page with the same approved documents (all re-verified
  // above: owner, job identity, approval, artifact hashes). Nothing is regenerated.
  const prev = readAssist(pkg)?.state ?? null;
  await recordAssistState(db, device.userId, pkg.id, { state: "form_ready", event: prev && (NEEDS_YOU.has(prev) || prev === "paused") ? "resumed" : undefined, provider: page.provider, url: input.url }, now).catch(() => undefined);
  return { ok: true, value: sessionInfo(s, view.job, warnings, approval.value.letter?.text ?? null) };
}

function sessionInfo(s: AutofillSession, job: { title: string; company: string }, warnings: string[], letterText: string | null): SessionInfo {
  return {
    sessionId: s.id, expiresAt: s.expiresAt.toISOString(), packageId: s.packageId, packageRevision: s.packageRevision,
    job: { title: job.title, company: job.company },
    binding: { provider: s.provider as SessionInfo["binding"]["provider"], boardToken: s.boardToken, postingId: s.postingId, origin: s.allowedOrigin, pathPrefix: s.allowedPathPrefix },
    documents: s.documents as unknown as SessionDocument[], letterText, warnings,
  };
}

/**
 * Loads and re-validates a session for this device: active, unexpired, the page URL still inside the bound posting,
 * the package still approved at the same revision with the same approved artifacts, and (for mutating calls) a
 * strictly increasing sequence number. Any failure ends the session where appropriate.
 */
export async function validateSession(db: PrismaClient, device: ExtensionDevice, sessionId: string, check: { url?: string; seq?: number }, now = new Date()): Promise<Ok<AutofillSession> | Fail> {
  if (!/^[0-9a-f-]{36}$/.test(sessionId)) return fail(404, "not_found", "Unknown session.");
  const s = await db.autofillSession.findFirst({ where: { id: sessionId, userId: device.userId, deviceId: device.id } });
  if (!s) return fail(404, "not_found", "Unknown session.");
  const end = async (status: "expired" | "invalidated", reason: string, code: string) => {
    await db.autofillSession.updateMany({ where: { id: s.id, status: "active" }, data: { status, statusReason: reason, closedAt: now } });
    return fail(409, code, reason);
  };
  if (s.status !== "active") return fail(409, "session_ended", `This autofill session has ended (${s.statusReason ?? s.status}). Start a new one.`);
  if (s.expiresAt <= now) return end("expired", "The autofill session expired. Start a new one.", "session_expired");
  if (check.url !== undefined && !urlInBinding(check.url, { provider: s.provider as JobIdentity["provider"], boardToken: s.boardToken, postingId: s.postingId })) {
    return fail(409, "url_mismatch", "The tab is no longer on the approved job's application page.");
  }
  const pkg = await ownedPackage(db, device.userId, s.packageId);
  if (!pkg) return end("invalidated", "The application package no longer exists.", "package_gone");
  const changed = "The package's approval changed (a document was edited, regenerated or the approval was withdrawn). Review it in ProRez.";
  if (pkg.status !== "approved" || pkg.revision !== s.packageRevision || pkg.approvedResumeId !== s.approvedResumeId || pkg.approvedResumeHash !== s.approvedResumeHash || (pkg.approvedCoverLetterId ?? null) !== s.approvedCoverLetterId || (pkg.approvedCoverLetterHash ?? null) !== s.approvedCoverLetterHash) {
    return end("invalidated", changed, "approval_changed");
  }
  // The package row alone is not trusted: the approved artifacts must still match it (and still be the newest version).
  if (!(await verifyApproval(db, pkg)).ok) return end("invalidated", changed, "approval_changed");
  if (check.seq !== undefined) {
    if (!Number.isInteger(check.seq) || check.seq <= 0) return fail(400, "bad_seq", "Invalid request sequence.");
    const r = await db.autofillSession.updateMany({ where: { id: s.id, lastSeq: { lt: check.seq }, status: "active" }, data: { lastSeq: check.seq, lastSeenAt: now } });
    if (r.count !== 1) return fail(409, "replay", "This request was already processed (replayed or out of order).");
    s.lastSeq = check.seq;
  }
  return { ok: true, value: s };
}

export async function closeSession(db: PrismaClient, s: AutofillSession, reason: string, now = new Date()) {
  const r = await db.autofillSession.updateMany({ where: { id: s.id, status: "active" }, data: { status: "closed", statusReason: reason.slice(0, 200), closedAt: now } });
  if (r.count) await db.applicationEvent.create({ data: { applicationId: s.applicationId, type: "autofill_session_ended", source: "manual", message: "Closed ProRez Autofill (this is not a submission).", metadata: { sessionId: s.id, reason: reason.slice(0, 200), telemetry: s.telemetry as object, observed: true }, occurredAt: now } });
}

// ---------------------------------------------------------------------------------------------------------------
// Resolution
// ---------------------------------------------------------------------------------------------------------------

export async function loadFactsAndProfile(db: PrismaClient, userId: string, resumeId: string) {
  const [master, exps, resume] = await Promise.all([
    db.masterResume.findUnique({ where: { userId }, select: { fullName: true, email: true, phone: true, location: true, links: true, letterPreferences: true } }),
    db.experience.findMany({ where: { userId, kind: { in: ["education", "employment"] } }, select: { id: true, kind: true, organization: true, title: true, role: true, endDate: true, isCurrent: true } }),
    db.resumeArtifact.findFirst({ where: { id: resumeId, userId }, select: { content: true, version: true } }),
  ]);
  const header = (resume?.content as { header?: ResumeContent["header"] } | null)?.header ?? null;
  const applicationProfile = readApplicationProfile(master?.letterPreferences);
  const facts = buildFacts({
    master: master ? { fullName: master.fullName, email: master.email, phone: master.phone, location: master.location, links: Array.isArray(master.links) ? (master.links as { label: string; url: string }[]) : [] } : null,
    applicationProfile,
    resumeHeader: header, resumeLabel: resume ? `Approved résumé v${resume.version}` : undefined,
    education: exps.filter((e) => e.kind === "education").map((e) => ({ id: e.id, organization: e.organization, title: e.title, endDate: e.endDate, isCurrent: e.isCurrent })),
    employment: exps.filter((e) => e.kind === "employment").map((e) => ({ id: e.id, organization: e.organization, title: e.title, role: e.role, isCurrent: e.isCurrent })),
  });
  return { facts, applicationProfile };
}

export async function loadFacts(db: PrismaClient, userId: string, resumeId: string) {
  return (await loadFactsAndProfile(db, userId, resumeId)).facts;
}

/** Candidate Answer Bank rows: always filtered by owner AND applicable scope in the query itself. */
export async function bankFor(db: PrismaClient, userId: string, employer: string, jobId: string): Promise<BankEntry[]> {
  const rows = await db.answerBankEntry.findMany({
    where: { userId, status: { in: ["confirmed"] }, OR: [{ scope: "global" }, { scope: "employer", employerKey: employer }, { scope: "job", jobId }] },
    select: { id: true, intent: true, questionNormalized: true, answerType: true, answer: true, status: true, sensitivity: true, scope: true, employerKey: true, jobId: true, jurisdiction: true, temporal: true, polarity: true, confirmedAt: true, expiresAt: true },
  });
  return rows.map((r) => ({ ...r, answer: (r.answer as { value: unknown } | null) ?? null }));
}

export async function resolveForSession(db: PrismaClient, s: AutofillSession, descriptors: FieldDescriptor[], now = new Date(), deps: ResolveDeps = {}): Promise<FillPlan> {
  const job = await db.jobPosting.findUnique({ where: { id: s.jobId }, select: { company: true } });
  const company = job?.company ?? "";
  const key = employerKey(company);
  const docs = s.documents as unknown as SessionDocument[];
  const [{ facts, applicationProfile }, bank] = await Promise.all([loadFactsAndProfile(db, s.userId, s.approvedResumeId), bankFor(db, s.userId, key, s.jobId)]);
  let host: string | null = null;
  try { host = new URL(s.allowedOrigin).hostname; } catch { /* no usable origin */ }
  const { plan, version, stats } = await resolvePlan(db, s.userId, s.id, descriptors, facts, bank, { company, employerKey: key, jobId: s.jobId, now, applicationProfile, scope: { provider: s.provider, host }, documents: { resume: docs.some((d) => d.kind === "resume"), cover_letter: docs.some((d) => d.kind === "cover_letter") } }, deps);
  // Resolver v2: fields whose meaning came from a mapping; a read-back later records execution evidence only.
  const mappingKeys = Object.fromEntries(plan.items.filter((i) => i.kind === "fill" && i.resolution?.mappingKey && i.resolution.stage !== "deterministic").map((i) => [i.fieldId, i.resolution!.mappingKey!]));
  // Unresolved new questions are queued (question text only, job scope) so the owner can answer them in ProRez.
  const learn = plan.items.filter((i) => i.kind === "abstain" && i.learnable && !i.intent);
  for (const it of learn.slice(0, 40)) {
    const d = descriptors.find((x) => x.id === it.fieldId)!;
    const normalized = normalizeQuestion(d.label, company);
    if (!normalized || normalized.length < 4) continue;
    const exists = await db.answerBankEntry.findFirst({ where: { userId: s.userId, questionNormalized: normalized, OR: [{ scope: "job", jobId: s.jobId }, { status: { in: ["confirmed", "draft"] } }] }, select: { id: true } });
    if (exists) continue;
    const f = extractFacets(d.label);
    await db.answerBankEntry.create({ data: { userId: s.userId, intent: "custom", questionOriginal: d.label.slice(0, 500), questionNormalized: normalized, answerType: d.options.length ? "choice" : "text", status: "pending", source: "owner", scope: "job", jobId: s.jobId, jurisdiction: f.jurisdiction, temporal: f.temporal, polarity: f.polarity, provenance: { capturedFrom: s.provider, sessionId: s.id, options: d.options.slice(0, 30).map((o) => o.label) } } });
  }
  const resolver = stats ? { version, filledBy: stats.filledBy, exceptions: stats.exceptions, aiCalls: stats.aiCalls, aiFieldsSent: stats.aiFieldsSent, aiAccepted: stats.aiAccepted, mappingKeys } : { version };
  await db.autofillSession.update({ where: { id: s.id }, data: { telemetry: { ...(s.telemetry as object), scanned: descriptors.length, plan: plan.counts, resolver, resolvedAt: now.toISOString() } } });
  return plan;
}

// ---------------------------------------------------------------------------------------------------------------
// Documents and reporting
// ---------------------------------------------------------------------------------------------------------------

/** The exact approved file bound to the session, re-read and integrity-checked at request time. */
export async function sessionDocument(db: PrismaClient, store: ObjectStore, s: AutofillSession, kind: DocumentKind, format: "pdf" | "docx"): Promise<Ok<{ doc: SessionDocument; bytes: Uint8Array }> | Fail> {
  const doc = (s.documents as unknown as SessionDocument[]).find((d) => d.kind === kind && d.format === format);
  if (!doc) return fail(404, "no_document", "No exported approved file of this kind is bound to the session.");
  const expectedArtifact = kind === "resume" ? s.approvedResumeId : s.approvedCoverLetterId;
  if (doc.artifactId !== expectedArtifact) return fail(409, "artifact_mismatch", "Bound file does not belong to the approved artifact.");
  // The stored version must itself be an export of the approved artifact (not just any file of this owner).
  const row = await db.careerDocumentVersion.findFirst({ where: { id: doc.versionId, document: { userId: s.userId, kind } }, select: { structuredContent: true } }).catch(() => null);
  if ((row?.structuredContent as { artifactId?: string } | null)?.artifactId !== expectedArtifact) return fail(409, "artifact_mismatch", "Bound file does not belong to the approved artifact.");
  const file = await readVersion(db, store, { userId: s.userId, versionId: doc.versionId }).catch(() => null);
  if (!file) return fail(410, "document_gone", "The exported file is no longer available or failed its integrity check.");
  if (sha256(file.bytes) !== doc.sha256 || file.bytes.length !== doc.sizeBytes) return fail(409, "hash_mismatch", "The stored file does not match the hash bound to this session.");
  return { ok: true, value: { doc, bytes: file.bytes } };
}

export async function recordReport(db: PrismaClient, s: AutofillSession, report: { fields?: FieldResult[]; attachments?: AttachResult[]; contamination?: number; blockedSubmits?: number }, now = new Date()) {
  const tally = <T extends { status: string }>(xs: T[] | undefined) => (xs ?? []).reduce<Record<string, number>>((a, x) => { a[x.status] = (a[x.status] ?? 0) + 1; return a; }, {});
  const fields = tally(report.fields), attachments = tally(report.attachments);
  const t = s.telemetry as Record<string, unknown>;
  await db.autofillSession.update({ where: { id: s.id }, data: { telemetry: { ...t, fields, attachments, contamination: report.contamination ?? 0, blockedSubmits: ((t.blockedSubmits as number) ?? 0) + (report.blockedSubmits ?? 0), reportedAt: now.toISOString() } } });
  // Resolver v2 (A3): a read-back proves the value was entered, not that the field was understood. It is recorded as
  // execution evidence on the mapping and never confirms it (confirmation comes only from an owner-approved review).
  const mappingKeys = ((t.resolver as { mappingKeys?: Record<string, string> } | undefined)?.mappingKeys) ?? {};
  const verifiedKeys = (report.fields ?? []).filter((f) => f.status === "filled_verified" && mappingKeys[f.fieldId]).map((f) => parseMappingKey(mappingKeys[f.fieldId])).filter((k): k is NonNullable<typeof k> => k !== null);
  if (verifiedKeys.length) await recordMappingExecution(db, s.userId, verifiedKeys, now).catch(() => 0);
  if (report.fields?.length) await db.applicationEvent.create({ data: { applicationId: s.applicationId, type: "autofill_fields_filled", source: "manual", message: `ProRez Autofill filled ${fields.filled_verified ?? 0} field(s) on your request (verified by read-back; not submitted).`, metadata: { sessionId: s.id, counts: fields, contamination: report.contamination ?? 0, observed: true }, occurredAt: now } });
  for (const a of report.attachments ?? []) {
    const doc = (s.documents as unknown as SessionDocument[]).find((d) => d.kind === a.document && d.format === "pdf");
    await db.applicationEvent.create({ data: { applicationId: s.applicationId, type: "autofill_document_attached", source: "manual", message: `Approved ${a.document === "resume" ? "résumé" : "cover letter"} attachment: ${a.status.replace(/_/g, " ")} (not submitted).`, metadata: { sessionId: s.id, document: a.document, status: a.status, artifactId: doc?.artifactId ?? null, sha256: a.sha256 ?? null, expectedSha256: doc?.sha256 ?? null, observed: true }, occurredAt: now } });
  }
}

// ---------------------------------------------------------------------------------------------------------------
// M20E: employer-site access state (sign-in, registration, verification, challenge, paused)
// ---------------------------------------------------------------------------------------------------------------

const ACCESS_ONLY: ReadonlySet<AccessState> = new Set(["authentication_required", "registration_required", "verification_required", "human_intervention_required"]);

/**
 * Records what the extension recognised on the bound tab. The server decides what the URL may claim:
 * - the bound posting may report any state (form ready, or an auth step shown on the posting itself);
 * - another page on the same employer origin (an ATS tenant's sign-in page) may report only an access state;
 * - an identity-provider host may report only an access state and is never bound;
 * - anything else is refused. "paused" (the owner left the page) needs no URL.
 */
export async function reportAccess(db: PrismaClient, s: AutofillSession, input: { url?: string; state: AccessState | "paused"; reasons?: string[] }, now = new Date()): Promise<Ok<{ state: AssistState | null; changed: boolean }> | Fail> {
  if (input.state === "paused") {
    const r = await recordAssistState(db, s.userId, s.packageId, { state: "paused", event: "paused", provider: s.provider, reason: "left the application page" }, now);
    return r.ok ? { ok: true, value: { state: "paused", changed: r.changed } } : fail(409, r.code, r.message);
  }
  const next = stateFromAccess(input.state);
  if (!next) return { ok: true, value: { state: null, changed: false } };
  let host = "";
  let origin = "";
  try { const u = new URL(input.url ?? ""); host = u.hostname; origin = u.origin; } catch { return fail(400, "validation", "A page URL is required."); }
  const bound = urlInBinding(input.url!, { provider: s.provider as JobIdentity["provider"], boardToken: s.boardToken, postingId: s.postingId });
  const idp = isIdentityProviderHost(host);
  if (!bound) {
    if (!ACCESS_ONLY.has(input.state)) return fail(409, "url_mismatch", "Only the approved job's application page can be reported as ready.");
    if (!idp && origin !== s.allowedOrigin) return fail(409, "url_mismatch", "This page is not the employer's site for the approved job.");
  }
  const r = await recordAssistState(db, s.userId, s.packageId, { state: next, provider: idp ? "identity_provider" : s.provider, url: idp ? `https://${host}/` : input.url, reason: (input.reasons ?? []).join("; ").slice(0, 160) || null }, now);
  return r.ok ? { ok: true, value: { state: next, changed: r.changed } } : fail(409, r.code, r.message);
}
