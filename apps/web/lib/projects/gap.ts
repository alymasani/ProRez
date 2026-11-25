/**
 * Milestone 5A: job-to-project skill-gap analysis.
 *
 * Reuses the recommendation engine's deterministic requirement extraction and
 * evidence matching (lib/recommend/engine.ts), then adds what project planning
 * needs: stable requirement IDs, evidence classes that separate "not recorded"
 * from "known gap", non-project-remediable requirements, and gap priorities.
 * No model calls: job text is untrusted and is only ever matched, never obeyed.
 * Results are cached by (job hash, profile version, evidence hash, schema version).
 */
import { createHash } from "node:crypto";
import type { PrismaClient } from "../generated/prisma/client";
import { analyzeRequirements, rankJob, type RecommendationJob, type RecommendationProfile } from "../recommend/engine";
import { recommendationProfile } from "../recommend/service";
import { skillCatalog, skillRelationships } from "../skills/catalog";
import { fail, type MutationResult } from "../mutations/result";

export const GAP_ANALYSIS_VERSION = 1;

export type EvidenceClass =
  | "direct" | "strong_transfer" | "partial" | "missing_evidence" | "confirmed_gap" | "unknown";

export const EVIDENCE_LABELS: Record<EvidenceClass, string> = {
  direct: "Directly supported",
  strong_transfer: "Strongly transferable",
  partial: "Partially supported",
  missing_evidence: "Missing from evidence",
  confirmed_gap: "Confirmed skill gap",
  unknown: "Unknown or ambiguous",
};

export interface GapRequirement {
  id: string;
  skillId: string;
  name: string;
  category: string;
  priority: "required" | "preferred" | "unknown";
  /** Original wording from the job description (untrusted text, display only). */
  sourceText: string;
  evidence: EvidenceClass;
  /** Why this class was assigned, in plain language. */
  basis: string;
  confidence: number;
  /** Supporting Master Skills evidence (experience excerpts) for direct/transfer classes. */
  supportingEvidence: string[];
  fromSkill: string | null;
}

export interface NonRemediable {
  kind: "experience_years" | "degree" | "certification" | "clearance" | "work_authorization" | "seniority";
  text: string;
  reason: string;
}

export interface GapPriority {
  skillId: string;
  name: string;
  category: string;
  score: number;
  requirementIds: string[];
  factors: { importance: number; demonstrable: number; evidenceGap: number; feasibility: number; interest: number };
  rationale: string;
}

export interface GapReport {
  schemaVersion: number;
  job: { id: string; title: string; company: string; jobType: string; locations: string[]; version: number; hash: string; descriptionPresent: boolean };
  profile: { version: number; evidenceHash: string; skills: number; confirmedSkills: number; experiences: number; incomplete: boolean };
  requirements: GapRequirement[];
  supported: string[];
  transferable: string[];
  missingEvidence: string[];
  nonProjectRemediable: NonRemediable[];
  priorities: GapPriority[];
  developmentAreas: { area: string; skills: string[]; score: number }[];
  warnings: string[];
}

const catalogById = new Map<string, (typeof skillCatalog)[number]>(skillCatalog.map((s) => [s.id, s]));
/** How well a portfolio project can demonstrate a skill category (process skills cannot). */
const DEMONSTRABLE: Record<string, number> = {
  "Engineering methods": 0.3, Automation: 0.7, "Operating systems": 0.75, "Mechanical design": 0.4,
};
const IMPORTANCE = { required: 1, preferred: 0.6, unknown: 0.35 } as const;

export function jobContentHash(job: RecommendationJob): string {
  return createHash("sha256").update(JSON.stringify({
    title: job.title, summary: job.summary, description: job.description, qualifications: job.qualifications,
    responsibilities: job.responsibilities, experienceRequirement: job.experienceRequirement, jobType: job.jobType,
  })).digest("hex");
}

export function evidenceHash(profile: RecommendationProfile, extra: { skillId: string; verification: string; learningGoal: boolean }[]): string {
  const claims = profile.claims.map((c) => `${c.skillId}:${c.verification}:${c.evidence.map((e) => e.id).sort().join(",")}`).sort();
  return createHash("sha256").update(JSON.stringify([claims, extra.map((e) => `${e.skillId}:${e.verification}:${e.learningGoal}`).sort()])).digest("hex").slice(0, 32);
}

const CERT = /\b(?:certified|certification|certificate|licen[cs]ed?|p\.?\s?eng|eit\b|cissp|cka|ckad|security\+|pmp)\b/i;

/** Pure: builds the report from a job, the recommendation profile and the full skill list. */
export function buildGapReport(input: {
  jobId: string; jobVersion: number; job: RecommendationJob & { company: string };
  profile: RecommendationProfile; profileVersion: number;
  skills: { skillId: string; verification: string; interest: number; learningGoal: boolean }[];
  experienceCount: number;
}): GapReport {
  const { job, profile } = input;
  const hash = jobContentHash(job);
  const ranked = rankJob(job, profile);
  const analysis = analyzeRequirements(job);
  const listed = new Map(input.skills.map((s) => [s.skillId, s]));
  const claims = new Map(profile.claims.map((c) => [c.skillId, c]));

  const requirements: GapRequirement[] = ranked.requirements.skills.map((m) => {
    const meta = catalogById.get(m.skillId);
    const mine = listed.get(m.skillId);
    let evidence: EvidenceClass;
    let basis: string;
    let confidence: number;
    if (m.status === "direct") {
      evidence = "direct"; confidence = m.evidence.length ? 0.95 : 0.8;
      basis = m.evidence.length ? `Confirmed in Master Skills with ${m.evidence.length} linked evidence item(s).` : "Confirmed in Master Skills (no linked evidence item).";
    } else if (m.status === "strong_transfer") {
      evidence = "strong_transfer"; confidence = 0.75; basis = `Strong transfer from ${m.fromSkill ?? "a related confirmed skill"}.`;
    } else if (m.status === "partial_transfer") {
      evidence = "partial"; confidence = 0.6; basis = `Partial transfer from ${m.fromSkill ?? "a related confirmed skill"}.`;
    } else if (m.status === "gap" || (mine?.learningGoal && !(mine.verification === "user_confirmed"))) {
      evidence = "confirmed_gap"; confidence = 0.85;
      basis = m.status === "gap" ? "You marked this skill as not held (rejected)." : "Listed as a learning goal without confirmed evidence.";
    } else if (m.status === "unknown") {
      evidence = "unknown"; confidence = 0.4; basis = "Mentioned without clear required/preferred context.";
    } else if (mine) {
      evidence = "missing_evidence"; confidence = 0.65;
      basis = `In Master Skills as "${mine.verification}" but without confirmed supporting evidence.`;
    } else {
      evidence = "missing_evidence"; confidence = 0.55;
      basis = "Not recorded in Master Skills. This may be unrecorded experience rather than a true gap.";
    }
    return {
      id: `req-${createHash("sha1").update(`${hash}:${m.skillId}`).digest("hex").slice(0, 10)}`,
      skillId: m.skillId, name: m.name, category: meta?.category ?? "Other", priority: m.priority,
      sourceText: m.excerpt.slice(0, 420), evidence, basis, confidence,
      supportingEvidence: m.evidence.map((e) => e.text).slice(0, 3), fromSkill: m.fromSkill,
    };
  });

  const nonProjectRemediable: NonRemediable[] = [];
  if (analysis.minimum) nonProjectRemediable.push({ kind: "experience_years", text: analysis.minimum.excerpt, reason: `Requires ${analysis.minimum.years}+ years of experience; a portfolio project cannot substitute for professional tenure.` });
  if (analysis.degree) nonProjectRemediable.push({ kind: "degree", text: analysis.degree, reason: "An academic credential; projects do not satisfy it." });
  if (analysis.clearance) nonProjectRemediable.push({ kind: "clearance", text: analysis.clearance, reason: "A security clearance is granted by an authority, not demonstrated." });
  if (analysis.authorization) nonProjectRemediable.push({ kind: "work_authorization", text: analysis.authorization, reason: "Legal work eligibility, unrelated to skills." });
  if (analysis.senior) nonProjectRemediable.push({ kind: "seniority", text: job.title, reason: "Senior or leadership title: implies professional experience a project cannot replace." });
  const text = [job.description ?? "", ...job.qualifications].join("\n");
  for (const line of text.split(/\r?\n|(?<=[.!?])\s+(?=[A-Z])/u)) {
    if (CERT.test(line) && nonProjectRemediable.length < 12 && !nonProjectRemediable.some((n) => n.text === line.trim().slice(0, 300))) {
      nonProjectRemediable.push({ kind: "certification", text: line.trim().slice(0, 300), reason: "A certification or licence must be earned; a related project does not complete it." });
    }
  }

  // Gap priorities: one per skill needing evidence.
  const relatedConfirmed = (skillId: string) => skillRelationships.some(([from, to, , w]) => to === skillId && w > 0.3 && claims.has(from as string));
  const priorities: GapPriority[] = requirements
    .filter((r) => r.evidence === "missing_evidence" || r.evidence === "confirmed_gap" || r.evidence === "partial" || (r.evidence === "unknown" && !claims.has(r.skillId)))
    .map((r) => {
      const mine = listed.get(r.skillId);
      const importance = IMPORTANCE[r.priority];
      const demonstrable = DEMONSTRABLE[r.category] ?? 1;
      const evidenceGap = r.evidence === "partial" ? 0.5 : r.evidence === "unknown" ? 0.6 : 1;
      const feasibility = relatedConfirmed(r.skillId) ? 1 : 0.7;
      const interest = mine ? Math.min(1, (mine.interest + (mine.learningGoal ? 1 : 0)) / 3) : 0.5;
      const factors = { importance, demonstrable, evidenceGap, feasibility, interest };
      const score = Math.round(100 * (0.4 * importance + 0.25 * demonstrable + 0.15 * evidenceGap + 0.1 * feasibility + 0.1 * interest));
      const rationale = `${r.priority === "required" ? "Required" : r.priority === "preferred" ? "Preferred" : "Mentioned"}; ${EVIDENCE_LABELS[r.evidence].toLowerCase()}; ${demonstrable >= 0.9 ? "demonstrable in a project" : "only partly demonstrable in a project"}${feasibility === 1 ? "; builds on a confirmed related skill" : ""}.`;
      return { skillId: r.skillId, name: r.name, category: r.category, score, requirementIds: [r.id], factors, rationale };
    })
    .sort((a, b) => b.score - a.score || a.name.localeCompare(b.name));

  const areas = new Map<string, { skills: string[]; score: number }>();
  for (const p of priorities) {
    const a = areas.get(p.category) ?? { skills: [], score: 0 };
    a.skills.push(p.name);
    a.score = Math.max(a.score, p.score);
    areas.set(p.category, a);
  }
  const confirmedSkills = input.skills.filter((s) => s.verification === "user_confirmed").length;
  const warnings: string[] = [];
  if (!analysis.descriptionPresent) warnings.push("The stored job description is short; requirements may be incomplete.");
  if (requirements.length === 0) warnings.push("No catalogue skills were recognised in this job description.");
  if (confirmedSkills < 5) warnings.push("Master Skills has few confirmed skills, so many requirements will look missing. Add evidence before trusting the gaps.");

  return {
    schemaVersion: GAP_ANALYSIS_VERSION,
    job: {
      id: input.jobId, title: job.title, company: job.company, jobType: job.jobType, version: input.jobVersion, hash,
      locations: job.locations.map((l) => [l.city, l.province, l.arrangement].filter(Boolean).join(", ")),
      descriptionPresent: analysis.descriptionPresent,
    },
    profile: { version: input.profileVersion, evidenceHash: evidenceHash(profile, input.skills), skills: input.skills.length, confirmedSkills, experiences: input.experienceCount, incomplete: confirmedSkills < 5 },
    requirements,
    supported: requirements.filter((r) => r.evidence === "direct").map((r) => r.id),
    transferable: requirements.filter((r) => r.evidence === "strong_transfer" || r.evidence === "partial").map((r) => r.id),
    missingEvidence: requirements.filter((r) => r.evidence === "missing_evidence" || r.evidence === "confirmed_gap").map((r) => r.id),
    nonProjectRemediable,
    priorities,
    developmentAreas: [...areas].map(([area, v]) => ({ area, ...v })).sort((a, b) => b.score - a.score),
    warnings,
  };
}

/** Loads persisted inputs, reuses a cached analysis for identical inputs, or computes and stores one. */
export async function analyzeJobForProject(db: PrismaClient, userId: string, jobId: string): Promise<MutationResult<{ id: string; report: GapReport; cached: boolean }>> {
  const job = await db.jobPosting.findFirst({ where: { id: jobId, isDemo: false }, include: { locations: { orderBy: { position: "asc" } } } });
  if (!job) return fail("not_found", "That job is not available for project planning.");
  const loaded = await recommendationProfile(db, userId);
  if (!loaded) return fail("not_found", "Your account was not found.");
  const [skills, experienceCount] = await Promise.all([
    db.userSkill.findMany({ where: { userId }, select: { skillId: true, verification: true, interest: true, learningGoal: true } }),
    db.experience.count({ where: { userId } }),
  ]);
  const rjob = {
    title: job.title, summary: job.summary, description: job.description, qualifications: job.qualifications,
    responsibilities: job.responsibilities, experienceRequirement: job.experienceRequirement, jobType: job.jobType, company: job.company,
    locations: job.locations.map(({ city, province, arrangement, arrangementStated }) => ({ city, province, arrangement, arrangementStated })),
  };
  const key = { userId, jobId, jobHash: jobContentHash(rjob), profileVersion: loaded.version, evidenceHash: evidenceHash(loaded.profile, skills), analysisVersion: GAP_ANALYSIS_VERSION };
  const existing = await db.projectGapAnalysis.findFirst({ where: key });
  if (existing) return { ok: true, value: { id: existing.id, report: existing.result as unknown as GapReport, cached: true } };
  const report = buildGapReport({ jobId, jobVersion: job.version, job: rjob, profile: loaded.profile, profileVersion: loaded.version, skills, experienceCount });
  await db.projectGapAnalysis.createMany({ data: [{ ...key, jobVersion: job.version, result: report as object }], skipDuplicates: true });
  const row = await db.projectGapAnalysis.findFirstOrThrow({ where: key, select: { id: true } });
  return { ok: true, value: { id: row.id, report, cached: false } };
}

/** True when the build's analysis no longer matches current inputs (job, skills or evidence changed). */
export async function isGapAnalysisStale(db: PrismaClient, userId: string, analysisId: string): Promise<boolean> {
  const row = await db.projectGapAnalysis.findUnique({ where: { id: analysisId } });
  if (!row) return true;
  const job = await db.jobPosting.findUnique({ where: { id: row.jobId } });
  const loaded = await recommendationProfile(db, userId);
  if (!job || !loaded) return true;
  const skills = await db.userSkill.findMany({ where: { userId }, select: { skillId: true, verification: true, interest: true, learningGoal: true } });
  return row.profileVersion !== loaded.version || row.evidenceHash !== evidenceHash(loaded.profile, skills) ||
    row.analysisVersion !== GAP_ANALYSIS_VERSION || row.jobHash !== jobContentHash({
      title: job.title, summary: job.summary, description: job.description, qualifications: job.qualifications,
      responsibilities: job.responsibilities, experienceRequirement: job.experienceRequirement, jobType: job.jobType, locations: [],
    });
}
