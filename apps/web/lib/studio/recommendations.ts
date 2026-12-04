/**
 * Recommended fixes written by GPT-6 Luna for one résumé version, stored in
 * document_checks as kind "alignment" with provider REVIEW_PROVIDER (the kind
 * column is constrained to ats/alignment; no migration), cached per version +
 * job hash.
 * Targets and evidence are stored as ids, not prompt aliases, so a later
 * "Improve with AI" can hand the fix to the writer as a ready-made plan item
 * (re-aliased against that call's evidence block).
 */
import { createHash } from "node:crypto";
import type { ResumeContent } from "./content";
import type { EditorSectionId } from "./diff";
import type { Evidence } from "./master";
import type { Aliases, PlanOutput, RecommendOutput } from "./proposals";

/** document_checks.provider tag for Luna's reviews (keeps them apart from AI alignment rows). */
export const REVIEW_PROVIDER = "luna-review";

export interface PlanItem { target: string; action: "rewrite" | "include" | "exclude"; directive: string; evidenceIds: string[] }

export interface LunaRecommendation {
  key: string;
  title: string;
  severity: "high" | "medium" | "low";
  /** AI scope: "all" | "summary" | "skills" | "entry:<experienceId>". */
  scope: string;
  sectionLabel: string;
  editorSection: EditorSectionId;
  problem: string;
  fix: string;
  planItem: PlanItem;
}
export interface StoredRecommendations { recommendations: LunaRecommendation[]; gaps: { requirement: string; note: string }[] }

const keyOf = (title: string, fix: string) => `luna:${createHash("sha256").update(`${title}\n${fix}`).digest("hex").slice(0, 16)}`;

/** Replaces prompt aliases (E3, A12) in model text with the entry title or a short quote of the accomplishment. */
export function dealias(text: string, aliases: Aliases, evidence: Evidence): string {
  const name = (a: string) => {
    const id = aliases.toId.get(a);
    if (!id) return a;
    const x = evidence.experiences.find((e) => e.id === id);
    if (x) return x.role || x.title;
    for (const e of evidence.experiences) {
      const acc = e.accomplishments.find((y) => y.id === id);
      if (acc) return `“${acc.text.length > 48 ? `${acc.text.slice(0, 45).trimEnd()}…` : acc.text}”`;
    }
    return a;
  };
  return text
    .replace(/\(?\b(?:cite|use|using|citing)\s+((?:[AE]\d+(?:,\s*(?:and\s+)?|\s+and\s+|\s*&\s*)?)+)\)?\.?/gi, "")
    .replace(/\b[AE]\d+\b/g, name)
    .replace(/\s{2,}/g, " ").replace(/\s+([.,;])/g, "$1").trim();
}

export function toStoredRecommendations(out: RecommendOutput, current: ResumeContent, aliases: Aliases, evidence: Evidence): StoredRecommendations {
  const recommendations: LunaRecommendation[] = [];
  for (const raw of out.recommendations) {
    const r = { ...raw, title: dealias(raw.title, aliases, evidence), problem: dealias(raw.problem, aliases, evidence), fix: dealias(raw.fix, aliases, evidence) };
    const t = r.target.trim();
    const evidenceIds = r.evidence.map((a) => aliases.toId.get(a)).filter((x): x is string => !!x);
    let scope = "all", sectionLabel = "Whole résumé", editorSection: EditorSectionId = "experience", planTarget = "all";
    if (/^summary$/i.test(t)) { scope = "summary"; sectionLabel = "Professional summary"; editorSection = "summary"; planTarget = "summary"; }
    else if (/^skills$/i.test(t)) { scope = "skills"; sectionLabel = "Technical skills"; editorSection = "skills"; planTarget = "skills"; }
    else if (/^order$/i.test(t)) { sectionLabel = "Section and entry order"; editorSection = "formatting"; planTarget = "order"; }
    else {
      const id = aliases.toId.get(t.match(/\bE\d+\b/)?.[0] ?? "");
      const entry = id ? current.entries.find((e) => e.experienceId === id) : undefined;
      if (id) planTarget = `entry:${id}`;
      if (entry) {
        sectionLabel = entry.title;
        editorSection = entry.section === "projects" ? "projects" : entry.section === "education" ? "education" : "experience";
        // Locked entries are never edited by AI; the card still explains the issue.
        if (entry.section !== "education" && !entry.locked) scope = `entry:${id}`;
      }
    }
    recommendations.push({
      key: keyOf(r.title, r.fix), title: r.title, severity: r.severity, scope, sectionLabel, editorSection, problem: r.problem, fix: r.fix,
      planItem: { target: planTarget, action: "rewrite", directive: r.fix, evidenceIds },
    });
  }
  return { recommendations, gaps: out.gaps.map((g) => ({ requirement: dealias(g.requirement, aliases, evidence), note: dealias(g.note, aliases, evidence) })) };
}

/** Turns stored plan items back into a plan with this call's aliases (unknown ids are dropped). */
export function planFromItems(items: readonly PlanItem[], aliases: Aliases): PlanOutput {
  const alias = (target: string) => (target.startsWith("entry:") ? aliases.toAlias.get(target.slice(6)) ?? null : target);
  return {
    order: [],
    edits: items.flatMap((i) => {
      const target = alias(i.target);
      if (!target) return [];
      return [{ target: target === "all" || target === "order" ? "summary, skills and entries as needed" : target, action: i.action, directive: i.directive, evidence: i.evidenceIds.map((id) => aliases.toAlias.get(id)).filter((x): x is string => !!x) }];
    }),
    gaps: [],
  };
}
