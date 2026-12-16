/**
 * DB steps for the M20 extension e2e, run with tsx (Playwright's loader cannot import the generated Prisma client).
 * Usage: tsx e2e-extension/db-step.ts seed|withdraw|restore|inspect <packageId?>
 * Only touches E2E_DATABASE_URL (…_e2e). Synthetic data only. Prints one JSON line.
 */
import { createHash } from "node:crypto";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "../lib/generated/prisma/client";
import { createLocalStore } from "../lib/documents/store";
import { saveAnswer } from "../lib/autofill/answer-bank";
import { LOCAL_OWNER_ID } from "../lib/auth/accounts";
import { authorizeApplicationSnapshot, buildApplicationSnapshot, readM21State, runPackagePortalPreflight, saveApplicationSnapshot } from "../lib/quick-apply/m21";
import type { FieldDescriptor } from "../lib/autofill/protocol";
import { seedApprovedPackage, seedProfile } from "../tests/db/m20-seed";

const url = process.env.E2E_DATABASE_URL;
if (!url || !/_e2e(\?|$)/.test(url)) throw new Error("E2E_DATABASE_URL (…_e2e) is required");
const storage = process.env.E2E_EXTENSION_STORAGE;
if (!storage) throw new Error("E2E_EXTENSION_STORAGE is required");
const db = new PrismaClient({ adapter: new PrismaPg({ connectionString: url }) });
const [cmd, packageId] = process.argv.slice(2); // seed: argv[3] unused, argv[4] posting id, argv[5] "noletter"

async function main() {
  if (cmd === "seed") {
    await seedProfile(db, LOCAL_OWNER_ID);
    const postingId = process.argv[4] ?? "4200001";
    const s = await seedApprovedPackage(db, createLocalStore(storage!), { userId: LOCAL_OWNER_ID, board: "acmerobotics", postingId, withLetter: process.argv[5] !== "noletter" });
    await saveAnswer(db, LOCAL_OWNER_ID, { question: "Are you willing to relocate?", answer: true, scope: "global", confirm: true });
    await saveAnswer(db, LOCAL_OWNER_ID, { question: "Will you now or in the future require sponsorship to work in Canada?", answer: false, scope: "global", confirm: true });
    return { ...s, resumePdf: undefined, resumeSize: s.resumePdf.length, resumeSha: createHash("sha256").update(s.resumePdf).digest("hex") };
  }
  if (cmd === "withdraw") return db.applicationPackage.update({ where: { id: packageId }, data: { status: "review_ready", revision: { increment: 1 } }, select: { status: true, revision: true } });
  if (cmd === "restore") return db.applicationPackage.update({ where: { id: packageId }, data: { status: "approved", revision: { increment: 1 } }, select: { status: true, revision: true } });
  if (cmd === "m21_authorize") {
    const pkg = await db.applicationPackage.findUniqueOrThrow({ where: { id: packageId } });
    const res = await db.resumeArtifact.findUniqueOrThrow({ where: { id: pkg.approvedResumeId! }, select: { version: true } });
    const field = (id: string, label: string, control: FieldDescriptor["control"] = "text"): FieldDescriptor => ({
      id, control, label, labels: {}, name: null, domId: null, autocomplete: null, section: null, options: [], required: true, maxLength: null, hasValue: false, currentValue: null, providerKey: null, repeat: null, accept: control === "file" ? ".pdf" : null,
    });
    const preflight = await runPackagePortalPreflight(db, LOCAL_OWNER_ID, pkg.jobId, {
      documents: { resume: true, cover_letter: false },
      scannedFields: [field("f0", "First Name"), field("f1", "Last Name"), field("f2", "Email"), field("f3", "Phone"), field("f4", "Resume/CV", "file")],
    });
    if (!preflight) throw new Error("preflight returned null");
    const snap = buildApplicationSnapshot({
      userId: LOCAL_OWNER_ID,
      packageId: pkg.id,
      packageRevision: pkg.revision,
      applicationId: pkg.applicationId,
      jobId: pkg.jobId,
      company: "Acme Robotics",
      preflight,
      documents: { resumeId: pkg.approvedResumeId!, resumeVersion: res.version, resumeHash: pkg.approvedResumeHash!, resumeFileSha256: process.argv[4] ?? null, coverLetterId: null, coverLetterVersion: null, coverLetterHash: null, coverLetterFileSha256: null },
    });
    await saveApplicationSnapshot(db, LOCAL_OWNER_ID, pkg.id, snap);
    const auth = await authorizeApplicationSnapshot(db, LOCAL_OWNER_ID, pkg.id, { snapshotVersion: snap.snapshotVersion, integrityHash: snap.integrityHash, explicitCompleteApplicationApproval: true, channel: "telegram" });
    if (!auth.ok) throw new Error(`authorize failed: ${auth.code} ${auth.message}`);
    return { authorized: true, authorizationId: auth.authorization.authorizationId, snapshotVersion: snap.snapshotVersion };
  }
  if (cmd === "inspect") {
    const pkg = await db.applicationPackage.findUniqueOrThrow({ where: { id: packageId } });
    const sessions = await db.autofillSession.findMany({ where: { packageId }, orderBy: { createdAt: "asc" }, select: { status: true } });
    const app = await db.application.findUniqueOrThrow({ where: { id: pkg.applicationId } });
    const events = await db.applicationEvent.findMany({ where: { applicationId: pkg.applicationId }, select: { type: true } });
    const answers = await db.answerBankEntry.findMany({ where: { userId: LOCAL_OWNER_ID }, select: { questionNormalized: true, scope: true, status: true } });
    const assist = (pkg.handoff as { assist?: { state: string; history: { state: string; event?: string }[] } }).assist ?? null;
    const m21 = readM21State(pkg);
    return { sessions: sessions.map((x) => x.status), submissionStatus: app.submissionStatus, events: events.map((e) => e.type), answers, packageStatus: pkg.status, approvedResumeId: pkg.approvedResumeId, m21Execution: m21?.execution ?? null, assist: assist ? { state: assist.state, history: assist.history.map((h) => `${h.state}${h.event ? `/${h.event}` : ""}`) } : null };
  }
  throw new Error(`unknown step ${cmd}`);
}

main().then((r) => console.log(JSON.stringify(r))).finally(() => db.$disconnect());
