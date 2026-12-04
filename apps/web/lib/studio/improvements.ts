import type { AtsAnalysis } from "../ats/analyze";
import type { WritingQualityReport } from "../ats/quality";
import type { ResumeContent } from "./content";
import type { EditorSectionId } from "./diff";
import type { Evidence } from "./master";

export interface ImprovementCard {
  id: string;
  key: string;
  severity: "critical" | "high" | "medium" | "low";
  title: string;
  sectionLabel: string;
  editorSection: EditorSectionId;
  detail: string;
  fixReason: string | null;
  safeSkill?: string;
  aiPrompt: string;
  aiScope: string;
}

export interface ResolvedFix {
  key: string;
  title: string;
  sectionLabel: string;
  via: "verified" | "ai";
}

export function sectionForLocation(text: string): { label: string; id: EditorSectionId } {
  const lower = text.toLowerCase();
  if (lower.includes("summary")) return { label: "Professional summary", id: "summary" };
  if (lower.includes("skill")) return { label: "Technical skills", id: "skills" };
  if (lower.includes("education") || lower.includes("degree")) return { label: "Education", id: "education" };
  if (lower.includes("project")) return { label: "Projects", id: "projects" };
  if (lower.includes("award")) return { label: "Certifications & awards", id: "awards" };
  if (lower.includes("contact") || lower.includes("email") || lower.includes("phone")) return { label: "Contact information", id: "contact" };
  if (lower.includes("page") || lower.includes("format") || lower.includes("reading order")) return { label: "Formatting & styles", id: "formatting" };
  return { label: "Work experience", id: "experience" };
}

/** Builds deterministic & AI-backed improvement recommendations from the latest ATS & quality scan. */
export function buildImprovements(input: {
  content: ResumeContent;
  atsAnalysis: AtsAnalysis;
  writingQuality: WritingQualityReport;
  evidence: Evidence;
}): { cards: ImprovementCard[]; safeSkills: string[] } {
  const cards: ImprovementCard[] = [];
  const safeSkills: string[] = [];
  const seen = new Set<string>();

  // 1. Safe deterministic skill fixes: skills missing from résumé that exist in claimed master evidence.
  const inResumeSkills = new Set(input.content.skills.flatMap((g) => g.items.map((i) => i.trim().toLowerCase())));
  for (const req of input.atsAnalysis.requirements) {
    if (req.status === "missing" && req.masterEvidence.length > 0 && req.kind === "skill") {
      const matchedMasterSkill = input.evidence.skills.find(
        (s) => !inResumeSkills.has(s.name.toLowerCase()) && req.text.toLowerCase().includes(s.name.toLowerCase()),
      );
      if (matchedMasterSkill && !seen.has(`safe:${matchedMasterSkill.skillId}`)) {
        const key = `safe:${matchedMasterSkill.skillId}`;
        seen.add(key);
        safeSkills.push(matchedMasterSkill.name);
        cards.push({
          id: `safe-${matchedMasterSkill.skillId}`,
          key,
          severity: req.importance === "required" ? "high" : "low",
          title: `Add verified skill "${matchedMasterSkill.name}"`,
          sectionLabel: "Technical skills",
          editorSection: "skills",
          detail: req.text,
          fixReason: req.recommendation ?? "This skill is verified in your master records but omitted from your Technical skills list.",
          safeSkill: matchedMasterSkill.name,
          aiPrompt: `Highlight my verified ${matchedMasterSkill.name} experience where relevant to "${req.text}".`,
          aiScope: "skills",
        });
      }
    }
  }

  // 2. Hybrid ATS analysis issues (requirements, evidence, parsing, integrity).
  for (let i = 0; i < input.atsAnalysis.issues.length && cards.length < 8; i++) {
    const it = input.atsAnalysis.issues[i];
    const key = `ats:${it.title}:${it.detail.slice(0, 40)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const sec = sectionForLocation(`${it.section ?? ""} ${it.title} ${it.detail}`);
    cards.push({
      id: `ats-${i}`,
      key,
      severity: it.severity,
      title: it.title,
      sectionLabel: sec.label,
      editorSection: sec.id,
      detail: it.detail,
      fixReason: it.fix,
      aiPrompt: `Address this ATS feedback (${it.title}): ${it.detail}${it.fix ? ` Suggestion: ${it.fix}` : ""}`,
      aiScope: sec.id === "summary" ? "summary" : sec.id === "skills" ? "skills" : "all",
    });
  }

  // 3. Writing quality deductions.
  for (let i = 0; i < input.writingQuality.deductions.length && cards.length < 10; i++) {
    const d = input.writingQuality.deductions[i];
    const key = `qual:${d.area}:${d.detail.slice(0, 30)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const sec = d.area === "presentation" ? sectionForLocation(d.detail) : { label: "Work experience", id: "experience" as const };
    cards.push({
      id: `qual-${i}`,
      key,
      severity: d.points >= 25 ? "medium" : "low",
      title: `Writing quality (${d.area})`,
      sectionLabel: sec.label,
      editorSection: sec.id,
      detail: d.detail,
      fixReason: d.fix,
      aiPrompt: `Improve writing quality (${d.area}): ${d.detail} ${d.fix}`,
      aiScope: "all",
    });
  }

  return { cards: cards.slice(0, 8), safeSkills };
}
