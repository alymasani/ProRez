/**
 * Candidate fit assessment (Section 8D & Section 5B).
 * Evaluates the candidate's underlying verified master evidence against a job
 * description INDEPENDENTLY of any tailored résumé's wording. Rewriting bullets
 * or repeating keywords never changes candidate fit.
 */
import type { Evidence } from "../studio/master";
import { CLAIMED_SKILL_STATES, formatDates } from "../studio/master";
import { matchRequirement, masterIndex } from "./match";
import { extractRequirements, REQUIREMENTS_VERSION, type Requirement } from "./requirements";
import type { DocEducation, DocLine, DocRole, ResumeDoc } from "./resume-doc";
import { parseRange } from "./resume-doc";
import { conceptName, mentions, relatedTo } from "./taxonomy";

export type FitCategory = "verified_match" | "transferable" | "partial" | "unverified" | "missing" | "not_applicable";

export interface FitRequirementItem {
  id: string;
  text: string;
  importance: Requirement["importance"];
  kind: Requirement["kind"];
  category: FitCategory;
  evidenceRefs: string[];
  explanation: string;
}

export interface CandidateFitReport {
  version: number;
  score: number | null;
  counts: Record<FitCategory, number>;
  items: FitRequirementItem[];
  note: string;
}

export const CANDIDATE_FIT_NOTE =
  "Candidate fit assesses your underlying verified master records against the job requirements. It does not change when you reword or reorder a résumé.";

/** Builds a canonical ResumeDoc directly from verified master Evidence (never from a tailored ResumeContent). */
function masterAsDoc(evidence: Evidence, now: Date): ResumeDoc {
  const lines: DocLine[] = [];
  const roles: DocRole[] = [];
  const education: DocEducation[] = [];

  for (const x of evidence.experiences) {
    if (x.source === "project_builder") continue;
    const isEdu = x.kind === "education" || x.kind === "certification" || x.kind === "training";
    const section = isEdu ? "education" : x.kind === "employment" ? "experience" : "projects";
    const dates = formatDates(x, now);
    const range = parseRange(dates, now);
    const head = `${x.role || x.title} ${x.organization ?? ""} ${dates} ${x.technologies.join(", ")}`.trim();
    const verifiedBullets = x.accomplishments.filter((a) => !a.archived && a.verification === "verified").map((a) => a.text);
    const roleText = [head, ...verifiedBullets].join("\n");
    lines.push({ text: head, section, entry: x.id });
    for (const b of verifiedBullets) lines.push({ text: b, section, entry: x.id });
    if (x.kind === "education") {
      education.push({ text: head, start: range.start, end: range.end, inProgress: range.expected || range.current });
    } else if (section === "experience" || section === "projects") {
      roles.push({ title: x.role || x.title, organization: x.organization ?? "", section, start: range.start, end: range.end, text: roleText });
    }
  }
  const claimedSkills = evidence.skills.filter((s) => CLAIMED_SKILL_STATES.includes(s.verification)).map((s) => s.name);
  if (claimedSkills.length) lines.push({ text: claimedSkills.join(", "), section: "skills", entry: null });
  return { lines, roles, education, text: lines.map((l) => l.text).join("\n") };
}

export function assessCandidateFit(
  evidence: Evidence,
  job: { description: string; qualifications?: string[] },
  now = new Date(),
): CandidateFitReport {
  const description = [job.description, ...(job.qualifications ?? []).map((q) => `- ${q}`)].join("\n");
  const requirements = extractRequirements(description);
  const doc = masterAsDoc(evidence, now);
  const master = masterIndex(evidence);

  const items: FitRequirementItem[] = requirements.map((r) => {
    const res = matchRequirement(r, doc, master, now);
    let category: FitCategory;
    if (res.status === "not_applicable") {
      category = "not_applicable";
    } else if (res.status === "unverified") {
      category = "unverified";
    } else if (res.status === "met") {
      category = res.method === "semantic" ? "transferable" : "verified_match";
    } else if (res.status === "partially_met") {
      category = "partial";
    } else {
      // Check if master evidence contains related (transferable) concepts even if exact skill is missing.
      const relatedHit = r.groups.some((g) =>
        g.anyOf.some((c) => relatedTo(c).some((rc) => master?.supported.has(rc))),
      );
      if (relatedHit) {
        const relNames = r.groups.flatMap((g) => g.anyOf.flatMap((c) => relatedTo(c).filter((rc) => master?.supported.has(rc)).map(conceptName)));
        return {
          id: r.id,
          text: r.text,
          importance: r.importance,
          kind: r.kind,
          category: "transferable",
          evidenceRefs: [...new Set(relNames)].slice(0, 3),
          explanation: `Related experience in master records (${[...new Set(relNames)].join(", ")}), not direct ${r.groups.flatMap((g) => g.anyOf.map(conceptName)).join(" / ")} experience.`,
        };
      }
      category = "missing";
    }
    const evidenceRefs = res.resumeEvidence.map((e) => e.text).slice(0, 3);
    // Also detect unverified-only matches in master (marked needs_verification or project_builder)
    if (category === "missing" && r.kind === "skill") {
      const unverifiedMention = evidence.experiences.some((x) =>
        x.accomplishments.some((a) => !a.archived && a.verification !== "verified" && r.groups.some((g) => g.anyOf.some((c) => mentions(a.text).some((m) => m.id === c)))),
      );
      if (unverifiedMention) {
        return {
          id: r.id, text: r.text, importance: r.importance, kind: r.kind, category: "unverified",
          evidenceRefs: [], explanation: "Mentioned only in unverified or [verify] master records; confirm before claiming.",
        };
      }
    }
    return { id: r.id, text: r.text, importance: r.importance, kind: r.kind, category, evidenceRefs, explanation: res.explanation };
  });

  const counts: Record<FitCategory, number> = {
    verified_match: 0, transferable: 0, partial: 0, unverified: 0, missing: 0, not_applicable: 0,
  };
  for (const it of items) counts[it.category]++;

  const scorable = items.filter((i) => i.importance !== "context" && i.category !== "not_applicable" && !["authorization", "location", "availability"].includes(i.kind));
  const credit = (c: FitCategory) => (c === "verified_match" ? 1 : c === "transferable" ? 0.65 : c === "partial" ? 0.5 : 0);
  const score = scorable.length
    ? Math.round((scorable.reduce((s, i) => s + credit(i.category), 0) / scorable.length) * 100)
    : null;

  return { version: REQUIREMENTS_VERSION, score, counts, items, note: CANDIDATE_FIT_NOTE };
}
