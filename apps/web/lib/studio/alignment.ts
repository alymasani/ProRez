/**
 * Deterministic requirement coverage (Milestone 6A): the job's extracted
 * requirements (same extraction as recommendations) against the document text
 * and the owner's evidence. Free, instant, cached per document/job version.
 * The score is a keyword-coverage heuristic, not a prediction of anything.
 */
import { analyzeRequirements, skillMentions } from "../recommend/engine";
import { CLAIMED_SKILL_STATES, evidenceCorpus, type Evidence } from "./master";
import type { JobContext } from "./proposals";

export const ALIGNMENT_SCHEMA_VERSION = 1;
export const HEURISTIC_NOTE = "Heuristic keyword coverage of the posting's extracted requirements. It does not predict ATS ranking or interview chances.";

export interface LocalRequirement { skillId: string; name: string; priority: "required" | "preferred" | "unknown"; excerpt: string; inDocument: boolean; hasEvidence: boolean; status: "covered" | "available" | "gap" }
export interface LocalAlignment { requirements: LocalRequirement[]; gates: { label: string; excerpt: string }[]; score: number | null; note: string; descriptionPresent: boolean }

export function localAlignment(job: JobContext, documentText: string, evidence: Evidence): LocalAlignment {
  const analysis = analyzeRequirements({
    title: job.title, summary: "", description: job.description, responsibilities: job.responsibilities, qualifications: job.qualifications,
    experienceRequirement: null, jobType: "", locations: [],
  });
  const inDoc = new Set(skillMentions(documentText).map((m) => m.skillId));
  const claimed = new Set(evidence.skills.filter((s) => CLAIMED_SKILL_STATES.includes(s.verification)).map((s) => s.skillId));
  for (const m of skillMentions(evidenceCorpus(evidence))) claimed.add(m.skillId);
  const requirements = analysis.skills.map((r) => {
    const inDocument = inDoc.has(r.skillId), hasEvidence = claimed.has(r.skillId);
    return { skillId: r.skillId, name: r.name, priority: r.priority, excerpt: r.excerpt.slice(0, 240), inDocument, hasEvidence,
      status: inDocument && hasEvidence ? "covered" as const : hasEvidence ? "available" as const : "gap" as const };
  });
  const gates = [
    analysis.degree && { label: "Degree requirement", excerpt: analysis.degree },
    analysis.minimum && { label: `Minimum ${analysis.minimum.years} years`, excerpt: analysis.minimum.excerpt },
    analysis.authorization && { label: "Work authorization", excerpt: analysis.authorization },
    analysis.clearance && { label: "Security clearance", excerpt: analysis.clearance },
  ].filter((g): g is { label: string; excerpt: string } => !!g).map((g) => ({ label: g.label, excerpt: g.excerpt.slice(0, 240) }));
  const weight = (p: LocalRequirement["priority"]) => (p === "required" ? 2 : 1);
  const total = requirements.reduce((s, r) => s + weight(r.priority), 0);
  const got = requirements.filter((r) => r.status === "covered").reduce((s, r) => s + weight(r.priority), 0);
  return { requirements, gates, score: total ? Math.round((got / total) * 100) : null, note: HEURISTIC_NOTE, descriptionPresent: analysis.descriptionPresent };
}
