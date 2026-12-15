/**
 * M20 synthetic fixtures: an owner with a master profile, a Greenhouse job with its ATS identity, and an approved M19
 * package whose résumé (and optionally letter) were exported as stored files. Synthetic data only.
 * Used by tests/db/m20-autofill.db.test.ts and by the extension e2e seed (e2e-extension/seed.ts).
 */
import { createHash, randomUUID } from "node:crypto";
import type { PrismaClient } from "@/lib/generated/prisma/client";
import { uploadDocument } from "@/lib/documents/service";
import type { ObjectStore } from "@/lib/documents/store";
import type { LetterContent, ResumeContent } from "@/lib/studio/content";

export const SYNTHETIC_PERSON = { name: "Sam Rivera", email: "sam.rivera@example.test", phone: "+1 403 555 0100", location: "Calgary, AB", linkedin: "linkedin.com/in/sam-rivera-example", github: "github.com/sam-rivera-example" };

/** A tiny valid PDF (synthetic text only). */
export function syntheticPdf(label: string): Uint8Array {
  const body = `BT /F1 12 Tf 72 720 Td (${label.replace(/[()\\]/g, "")}) Tj ET`;
  const objs = ["<< /Type /Catalog /Pages 2 0 R >>", "<< /Type /Pages /Kids [3 0 R] /Count 1 >>", "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>", `<< /Length ${body.length} >>\nstream\n${body}\nendstream`, "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>"];
  let pdf = "%PDF-1.4\n";
  const offsets: number[] = [];
  objs.forEach((o, i) => { offsets.push(pdf.length); pdf += `${i + 1} 0 obj\n${o}\nendobj\n`; });
  const xref = pdf.length;
  pdf += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, "0")} 00000 n \n`).join("")}trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return new TextEncoder().encode(pdf);
}

const header = { name: SYNTHETIC_PERSON.name, headline: "", email: SYNTHETIC_PERSON.email, phone: SYNTHETIC_PERSON.phone, location: SYNTHETIC_PERSON.location, links: [{ label: "LinkedIn", url: SYNTHETIC_PERSON.linkedin }, { label: "GitHub", url: SYNTHETIC_PERSON.github }] };
export function resumeContent(): ResumeContent {
  return { kind: "resume", header, summary: { text: "", sourceIds: [], origin: "master" }, skills: [{ group: "Languages", items: ["Python", "TypeScript"] }], entries: [{ experienceId: "exp:e1", section: "education", title: "BSc Software Engineering", organization: "Example University", location: "Calgary, AB", dates: "Sep. 2022 – May 2027", technologies: "", bullets: [] }], awards: [], sectionOrder: ["education", "skills"], pageLimit: 1 };
}
export function letterContent(resumeVersionId: string): LetterContent {
  return { kind: "cover_letter", header, date: "December 12, 2026", recipient: { company: "Acme Robotics", lines: [] }, greeting: "Dear Hiring Team,", paragraphs: [{ id: "p1", text: "I am applying for the Software Engineering Intern role (synthetic test letter).", sourceIds: [], origin: "ai" }], closing: "Sincerely,", signature: SYNTHETIC_PERSON.name, tone: "formal", length: "short", basis: { resumeVersionId, resumeContentHash: "x" } } as LetterContent;
}
const hash = (o: unknown) => createHash("sha256").update(JSON.stringify(o)).digest("hex");

export interface Seeded { userId: string; jobId: string; applicationId: string; packageId: string; resumeId: string; letterId: string | null; url: string; resumePdf: Uint8Array }

export async function seedOwner(db: PrismaClient) {
  const user = await db.appUser.create({ data: { authSubject: randomUUID(), role: "owner", email: `${randomUUID()}@example.test` } });
  await seedProfile(db, user.id);
  return user.id;
}

/** Synthetic master profile + one current education record for an existing user (idempotent for the profile row). */
export async function seedProfile(db: PrismaClient, userId: string) {
  const profile = {
    fullName: SYNTHETIC_PERSON.name,
    email: SYNTHETIC_PERSON.email,
    phone: SYNTHETIC_PERSON.phone,
    location: SYNTHETIC_PERSON.location,
    links: [{ label: "LinkedIn", url: SYNTHETIC_PERSON.linkedin }, { label: "GitHub", url: SYNTHETIC_PERSON.github }],
    letterPreferences: { applicationProfile: { legalFirstName: "Sam", legalLastName: "Rivera" } },
  };
  await db.masterResume.upsert({ where: { userId }, create: { userId, ...profile }, update: profile });
  await db.experience.deleteMany({ where: { userId, kind: "education" } });
  await db.experience.create({ data: { userId, kind: "education", title: "BSc Software Engineering", organization: "Example University", location: "Calgary, AB", startDate: new Date("2022-09-01"), endDate: new Date("2027-05-01"), isCurrent: true } });
}

export async function seedApprovedPackage(db: PrismaClient, store: ObjectStore, opts: { userId: string; board?: string; postingId?: string; company?: string; withLetter?: boolean; exportFiles?: boolean }): Promise<Seeded> {
  const board = opts.board ?? "acmerobotics", postingId = opts.postingId ?? String(4_000_000 + Math.floor(Math.random() * 999_999));
  const company = opts.company ?? "Acme Robotics";
  const jobId = `job-m20-${randomUUID().slice(0, 8)}`;
  const url = `https://job-boards.greenhouse.io/${board}/jobs/${postingId}`;
  await db.jobPosting.create({ data: { id: jobId, dedupeKey: `${company}|intern|${jobId}`, company, title: "Software Engineering Intern", jobType: "internship", firstDiscoveredAt: new Date("2026-12-01T00:00:00Z"), primarySourceId: "src-greenhouse", postingUrl: url, description: "Synthetic posting for M20 tests." } });
  await db.sourceObservation.create({ data: { jobId, sourceId: "src-greenhouse", externalId: `${board}-${postingId}`, sourceUrl: url, canonicalUrl: url, atsProvider: "greenhouse", atsBoardToken: board, atsPostingId: postingId, firstSeenAt: new Date(), lastSeenAt: new Date() } });
  const applicationId = `app-m20-${randomUUID().slice(0, 8)}`;
  await db.application.create({ data: { id: applicationId, jobId, mode: "quick_apply", userId: opts.userId, applicationUrl: url } });
  const rc = resumeContent();
  const resumeId = `res-m20-${randomUUID().slice(0, 8)}`;
  await db.resumeArtifact.create({ data: { id: resumeId, applicationId, jobId, version: "1", title: "Résumé", generationStatus: "ready", baseTemplate: "studio-v1", highlightedSkills: [], userId: opts.userId, content: rc as object, contentHash: hash(rc), source: "ai_proposal", approvedAt: new Date(), approval: { format: {} } } });
  let letterId: string | null = null;
  let letterHash: string | null = null;
  if (opts.withLetter) {
    const lc = letterContent(resumeId);
    letterId = `cl-m20-${randomUUID().slice(0, 8)}`;
    letterHash = hash(lc);
    await db.coverLetterArtifact.create({ data: { id: letterId, applicationId, jobId, version: "1", title: "Cover letter", generationStatus: "ready", baseTemplate: "studio-v1", tone: "formal", userId: opts.userId, content: lc as object, contentHash: letterHash, source: "ai", approvedAt: new Date(), approval: { format: {} } } });
  }
  const pkg = await db.applicationPackage.create({ data: {
    userId: opts.userId, applicationId, jobId, generation: 1, status: "approved", letterMode: opts.withLetter ? "with_letter" : "resume_only", source: "web",
    resumeId, coverLetterId: letterId, approvedResumeId: resumeId, approvedResumeHash: hash(rc), approvedCoverLetterId: letterId, approvedCoverLetterHash: letterHash, approvedAt: new Date(), approvedBy: opts.userId,
  } });
  const resumePdf = syntheticPdf(`Synthetic resume ${resumeId}`);
  if (opts.exportFiles !== false) {
    const up = async (kind: "resume" | "cover_letter", artifactId: string, bytes: Uint8Array, filename: string) => {
      const r = await uploadDocument(db, store, { userId: opts.userId, kind, title: `${kind} — ${company}`, jobId, applicationId, filename, declaredType: "application/pdf", bytes, status: "saved", source: "generated", structured: { artifactId, artifactVersion: "1", format: "pdf", formatKey: "k", formatOverride: false } });
      if (!r.ok) throw new Error(`seed upload failed: ${r.message}`);
    };
    await up("resume", resumeId, resumePdf, "Sam_Rivera_Resume_Acme_Robotics.pdf");
    if (letterId) await up("cover_letter", letterId, syntheticPdf(`Synthetic letter ${letterId}`), "Sam_Rivera_Cover_Letter_Acme_Robotics.pdf");
  }
  return { userId: opts.userId, jobId, applicationId, packageId: pkg.id, resumeId, letterId, url, resumePdf };
}
