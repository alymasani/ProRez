/**
 * M18C.2 — Pre-Generation ATS Requirement Contract.
 *
 * Supplies structured ATS guidance to Direct V2.1 generation WITHOUT introducing
 * an extra pre-generation LLM call:
 *   1. If a cached `ats-context-v2.1` interpretation already exists for the job,
 *      reuse it directly (0 extra model calls).
 *   2. Otherwise, derive a deterministic preliminary contract from `interpretJob`
 *      and the candidate's verified evidence (0 extra model calls).
 *
 * ATS mappings are strictly guidance, never a hard filter that drops strong
 * contextual engineering evidence.
 */
import type { Evidence } from "../studio/master";
import type { JobContext } from "../studio/proposals";
import type { AtsContext } from "./ats-context";
import { interpretJob } from "./job";

export interface PreGenRequirementItem {
  requirement: string;
  category: "mandatory" | "core_responsibility" | "preferred" | "eligibility";
  terminology: string[];
  aliases: string[];
  support: "direct" | "transferable" | "unrecorded";
  supportingSources: string[];
}

export interface PreGenAtsContract {
  source: "cached_ats_context" | "deterministic_preliminary";
  mandatory: PreGenRequirementItem[];
  preferred: PreGenRequirementItem[];
  responsibilities: PreGenRequirementItem[];
  eligibility: string[];
  importantTerminology: string[];
  recognizedAliases: Record<string, string[]>;
  unrecordedRequirements: string[];
}

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9+#./-]+/g, " ").trim();

function evidenceCorpus(evidence: Evidence): { skills: Set<string>; textBySource: Map<string, string> } {
  const skills = new Set<string>();
  for (const s of evidence.skills) {
    if (s.verification !== "unverified") skills.add(norm(s.name));
  }
  const textBySource = new Map<string, string>();
  for (const exp of evidence.experiences) {
    if (exp.source === "project_builder") continue;
    const expText = norm([exp.title, exp.organization, exp.description, ...exp.technologies].join(" "));
    textBySource.set(`exp:${exp.id}`, expText);
    for (const acc of exp.accomplishments) {
      if (acc.archived || acc.verification === "unverified") continue;
      const tech = acc.structured?.technologies?.join(" ") ?? "";
      const mech = acc.structured?.mechanism ?? "";
      textBySource.set(`acc:${acc.id}`, norm([acc.text, tech, mech, ...exp.technologies].join(" ")));
    }
  }
  return { skills, textBySource };
}

function matchSourcesForTerms(terms: readonly string[], corpus: ReturnType<typeof evidenceCorpus>): { support: "direct" | "transferable" | "unrecorded"; sources: string[] } {
  const cleanTerms = terms.map(norm).filter((t) => t.length >= 2);
  if (!cleanTerms.length) return { support: "unrecorded", sources: [] };
  const direct: string[] = [];
  for (const [src, text] of corpus.textBySource.entries()) {
    if (cleanTerms.some((t) => text.includes(t))) direct.push(src);
  }
  if (direct.length) return { support: "direct", sources: direct.slice(0, 6) };
  if (cleanTerms.some((t) => corpus.skills.has(t))) return { support: "transferable", sources: ["skills"] };
  return { support: "unrecorded", sources: [] };
}

/**
 * Build the pre-generation ATS contract from a cached `AtsContext` if available,
 * falling back to a zero-call deterministic interpretation of the job posting.
 */
export function buildPreGenAtsContract(input: {
  job: JobContext;
  evidence: Evidence;
  cachedContext?: AtsContext | null;
}): PreGenAtsContract {
  const corpus = evidenceCorpus(input.evidence);
  const mandatory: PreGenRequirementItem[] = [];
  const preferred: PreGenRequirementItem[] = [];
  const responsibilities: PreGenRequirementItem[] = [];
  const eligibility: string[] = [];
  const termSet = new Set<string>();
  const recognizedAliases: Record<string, string[]> = {};
  const unrecordedRequirements: string[] = [];

  if (input.cachedContext?.requirements?.length) {
    for (const req of input.cachedContext.requirements) {
      const cat = req.category ?? (req.importance === "mandatory" ? "mandatory_qualification" : "preferred");
      if (cat === "background" || cat === "professional_behaviour") continue;
      if (cat === "eligibility") {
        eligibility.push(req.text);
        continue;
      }
      const terms = [...new Set([...(req.terms ?? []), ...(req.alternatives?.flat() ?? [])])].filter(Boolean);
      for (const t of terms) termSet.add(t);
      if (req.alternatives?.length) {
        for (const group of req.alternatives) {
          if (group.length > 1) recognizedAliases[group[0]] = group.slice(1);
        }
      }
      const matched = matchSourcesForTerms(terms, corpus);
      if (matched.support === "unrecorded") unrecordedRequirements.push(req.text);
      const item: PreGenRequirementItem = {
        requirement: req.text,
        category: cat === "core_responsibility" ? "core_responsibility" : cat === "preferred" ? "preferred" : "mandatory",
        terminology: terms.slice(0, 8),
        aliases: req.alternatives?.flat().slice(0, 8) ?? [],
        support: matched.support,
        supportingSources: matched.sources,
      };
      if (item.category === "core_responsibility") responsibilities.push(item);
      else if (item.category === "preferred") preferred.push(item);
      else mandatory.push(item);
    }
    return {
      source: "cached_ats_context",
      mandatory,
      preferred,
      responsibilities,
      eligibility,
      importantTerminology: [...termSet].slice(0, 25),
      recognizedAliases,
      unrecordedRequirements: unrecordedRequirements.slice(0, 12),
    };
  }

  // Zero-call deterministic fallback using existing interpretJob()
  const interp = interpretJob({
    title: input.job.title,
    company: input.job.company,
    description: input.job.description,
    qualifications: input.job.qualifications ?? [],
    responsibilities: input.job.responsibilities ?? [],
  });
  for (const req of interp.requirements) {
    if (req.negated) continue;
    const flatTerms = [...new Set(req.groups.flat())].filter(Boolean);
    for (const t of flatTerms) termSet.add(t);
    for (const g of req.groups) {
      if (g.length > 1) recognizedAliases[g[0]] = g.slice(1);
    }
    const matched = matchSourcesForTerms(flatTerms.length ? flatTerms : [req.text], corpus);
    if (req.importance === "required" && matched.support === "unrecorded") unrecordedRequirements.push(req.text);
    const item: PreGenRequirementItem = {
      requirement: req.text,
      category: req.importance === "required" ? "mandatory" : "preferred",
      terminology: flatTerms.slice(0, 8),
      aliases: flatTerms.slice(0, 8),
      support: matched.support,
      supportingSources: matched.sources,
    };
    if (item.category === "mandatory") mandatory.push(item);
    else preferred.push(item);
  }
  for (const resp of (input.job.responsibilities ?? []).slice(0, 8)) {
    const words = resp.split(/\s+/).filter((w) => w.length >= 4).slice(0, 5);
    const matched = matchSourcesForTerms(words, corpus);
    responsibilities.push({
      requirement: resp,
      category: "core_responsibility",
      terminology: words,
      aliases: [],
      support: matched.support,
      supportingSources: matched.sources,
    });
  }
  return {
    source: "deterministic_preliminary",
    mandatory,
    preferred,
    responsibilities,
    eligibility,
    importantTerminology: [...termSet].slice(0, 25),
    recognizedAliases,
    unrecordedRequirements: unrecordedRequirements.slice(0, 12),
  };
}

/**
 * Formats the pre-generation contract as a compact prompt block for Direct V2.1.
 * Explicitly framed as guidance, never a hard filter that drops strong engineering evidence.
 */
export function formatAtsGuidanceBlock(contract: PreGenAtsContract): string {
  const lines: string[] = [
    `<ats_guidance source="${contract.source}" role="guidance_only">`,
    "Use this ATS requirement map to ensure supported terminology and core competencies are clearly represented.",
    "GUIDANCE ONLY — NEVER treat this as a hard filter: preserve strong engineering accomplishments even when a requirement link is uncertain, and NEVER claim unrecorded requirements.",
  ];
  if (contract.mandatory.length) {
    lines.push("MANDATORY / CORE COMPETENCIES:");
    for (const m of contract.mandatory.slice(0, 12)) {
      lines.push(`- [${m.support}] ${m.requirement}${m.terminology.length ? ` (terms: ${m.terminology.join(", ")})` : ""}`);
    }
  }
  if (contract.preferred.length) {
    lines.push("PREFERRED COMPETENCIES:");
    for (const p of contract.preferred.slice(0, 10)) {
      lines.push(`- [${p.support}] ${p.requirement}${p.terminology.length ? ` (terms: ${p.terminology.join(", ")})` : ""}`);
    }
  }
  if (contract.responsibilities.length) {
    lines.push("KEY RESPONSIBILITIES:");
    for (const r of contract.responsibilities.slice(0, 8)) {
      lines.push(`- [${r.support}] ${r.requirement}`);
    }
  }
  if (contract.importantTerminology.length) {
    lines.push(`IMPORTANT TERMINOLOGY: ${contract.importantTerminology.join(", ")}`);
  }
  if (contract.unrecordedRequirements.length) {
    lines.push(`UNRECORDED (DO NOT FABRICATE): ${contract.unrecordedRequirements.join("; ")}`);
  }
  if (contract.eligibility.length) {
    lines.push(`ELIGIBILITY CONSIDERATIONS: ${contract.eligibility.join("; ")}`);
  }
  lines.push("</ats_guidance>");
  return lines.join("\n");
}
