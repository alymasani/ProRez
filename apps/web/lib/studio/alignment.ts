/**
 * Deterministic requirement coverage (Milestone 6A): the job's extracted
 * requirements (same extraction as recommendations) against the document text
 * and the owner's evidence. Free, instant, cached per document/job version.
 * The score is a keyword-coverage heuristic, not a prediction of anything.
 */
import { analyzeRequirements, skillMentions } from "../recommend/engine";
import { extractRequirements } from "../ats/requirements";
import { mentions } from "../ats/taxonomy";
import { CLAIMED_SKILL_STATES, evidenceCorpus, type Evidence } from "./master";
import type { JobContext } from "./proposals";

/** 2: alternatives ("Python, Java or Kotlin") are one requirement; an unused alternative is not a gap. */
export const ALIGNMENT_SCHEMA_VERSION = 2;
export const HEURISTIC_NOTE = "Heuristic keyword coverage of the posting's extracted requirements. It does not predict ATS ranking or interview chances.";

export interface LocalRequirement { skillId: string; name: string; priority: "required" | "preferred" | "unknown"; excerpt: string; inDocument: boolean; hasEvidence: boolean; status: "covered" | "available" | "gap" | "alternative"; alternativeTo?: string }
export interface LocalAlignment { requirements: LocalRequirement[]; gates: { label: string; excerpt: string }[]; score: number | null; note: string; descriptionPresent: boolean }

export function localAlignment(job: JobContext, documentText: string, evidence: Evidence): LocalAlignment {
  const analysis = analyzeRequirements({
    title: job.title, summary: "", description: job.description, responsibilities: job.responsibilities, qualifications: job.qualifications,
    experienceRequirement: null, jobType: "", locations: [],
  });
  const inDoc = new Set(skillMentions(documentText).map((m) => m.skillId));
  const claimed = new Set(evidence.skills.filter((s) => CLAIMED_SKILL_STATES.includes(s.verification)).map((s) => s.skillId));
  for (const m of skillMentions(evidenceCorpus(evidence))) claimed.add(m.skillId);
  const requirements = analysis.skills.map((r): LocalRequirement => {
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
  resolveAlternatives(requirements, [job.description, ...job.qualifications.map((q) => `- ${q}`)].join("\n"), documentText);
  const weight = (p: LocalRequirement["priority"]) => (p === "required" ? 2 : 1);
  const scored = requirements.filter((r) => r.status !== "alternative");
  const total = scored.reduce((s, r) => s + weight(r.priority), 0);
  const got = scored.filter((r) => r.status === "covered").reduce((s, r) => s + weight(r.priority), 0);
  return { requirements, gates, score: total ? Math.round((got / total) * 100) : null, note: HEURISTIC_NOTE, descriptionPresent: analysis.descriptionPresent };
}

/**
 * The keyword extractor lists every named skill on its own. The structured
 * requirement parser knows which ones are alternatives (OR groups, "such as"
 * examples): when one member of a group is in the document, the other members
 * are marked "alternative" (not a gap, not scored); when none is, only the
 * best-supported member keeps its status and the rest become alternatives.
 * Preferred-only requirements are re-labelled preferred.
 */
export function resolveAlternatives(requirements: LocalRequirement[], description: string, documentText: string): void {
  const docConcepts = new Set(mentions(documentText).map((m) => m.id));
  const byId = new Map(requirements.map((r) => [r.skillId, r]));
  const strongest = new Map<string, "required" | "preferred" | "context">();
  const rank = { required: 2, preferred: 1, context: 0 } as const;
  for (const req of extractRequirements(description)) {
    if (req.kind !== "skill" && req.kind !== "experience_years") continue;
    for (const g of req.groups) for (const id of g.anyOf) {
      const prev = strongest.get(id);
      if (!prev || rank[req.importance] > rank[prev]) strongest.set(id, req.importance);
    }
    for (const g of req.groups) {
      const members = g.anyOf.map((id) => byId.get(id)).filter((r): r is LocalRequirement => !!r);
      if (members.length < 2) continue;
      const order = { covered: 0, available: 1, gap: 2, alternative: 3 } as const;
      const best = [...members].sort((a, b) => order[a.status] - order[b.status] || Number(docConcepts.has(b.skillId)) - Number(docConcepts.has(a.skillId)))[0];
      for (const m of members) if (m !== best && m.status !== "covered") { m.status = "alternative"; m.alternativeTo = best.name; }
    }
  }
  for (const r of requirements) if (r.priority === "required" && strongest.get(r.skillId) === "preferred") r.priority = "preferred";
}
