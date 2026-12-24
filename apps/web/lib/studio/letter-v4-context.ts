/**
 * Cover Letter Studio V2 (v4 writer/reviewer) context: the selective Personal Intelligence block, the writing-style
 * block, the employer sources and the owner's recent openings. Pure assembly plus one narrow query (first paragraph
 * of the five most recent letters to other applications; ~1 KB of egress).
 */
import type { PrismaClient } from "../generated/prisma/client";
import { employerSources, employerSourcesBlock, type EmployerSource } from "../intelligence/employer-sources";
import { letterPosting } from "../intelligence/letter-context";
import type { RecentOpening } from "../intelligence/letter-v4";
import type { LetterSettings } from "./letter-settings";
import type { Evidence } from "./master";
import { applicableAttribution, personalBlock, selectPersonalContext } from "./personal-intelligence";
import type { JobContext } from "./proposals";
import { voiceBlock } from "./voice-profile";

export interface LetterV4Context { personal: string; style: string; employerSources: string; sources: EmployerSource[]; allowedRefs: string[]; recentOpenings: RecentOpening[]; selectedRefs: string[]; /** Selected Personal Intelligence texts: the letter guard accepts them as confirmed motivation (v4 only). */ motivations: string[] }

export function buildLetterV4Context(ls: LetterSettings, job: JobContext, evidence: Pick<Evidence, "experiences">, recentOpenings: RecentOpening[], now = new Date()): LetterV4Context {
  const selected = selectPersonalContext(ls.profile, ls.target, job);
  const evidenceNames = evidence.experiences.map((x) => `${x.title} ${x.organization ?? ""} ${x.technologies.join(" ")}`).join(" ");
  const attribution = applicableAttribution(ls.profile, `${job.title} ${job.company} ${job.description} ${evidenceNames} ${selected.map((s) => s.item.text).join(" ")}`);
  const sources = employerSources({ description: letterPosting(job.description) }, ls.employerNotes, now);
  const allowedRefs = selected.map((s) => s.item.ref ?? s.item.id);
  return {
    personal: personalBlock(selected, attribution),
    style: voiceBlock(ls.profile, ls.target, ls.notes, { items: false }),
    employerSources: employerSourcesBlock(sources), sources, allowedRefs, recentOpenings, selectedRefs: allowedRefs,
    motivations: selected.filter((s) => s.item.kind !== "identity").map((s) => s.item.text),
  };
}

/** First sentence of the most recent letter for each of the last five other applications. */
export async function recentOpenings(db: PrismaClient, userId: string, applicationId: string): Promise<RecentOpening[]> {
  const rows = await db.$queryRaw<{ first: string | null }[]>`
    SELECT first FROM (
      SELECT DISTINCT ON (application_id) application_id, created_at, content->'paragraphs'->0->>'text' AS first
      FROM cover_letter_artifacts
      WHERE user_id = ${userId}::uuid AND application_id IS NOT NULL AND application_id <> ${applicationId} AND content IS NOT NULL
      ORDER BY application_id, created_at DESC
    ) latest ORDER BY created_at DESC LIMIT 5`;
  return rows.filter((r) => r.first).map((r) => ({ strategy: null, firstSentence: (r.first ?? "").trim().split(/(?<=[.!?])\s+/)[0]?.slice(0, 300) ?? "" }));
}
