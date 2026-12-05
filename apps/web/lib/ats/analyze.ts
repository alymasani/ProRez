/**
 * ProRez hybrid ATS analysis (ATS-1): one versioned result per (résumé, job,
 * engine version, scoring policy). Deterministic; no model call.
 *
 *  - ProRez requirement extraction and evidence-aware matching (requirements.ts, match.ts)
 *  - VeriWorkly ats-engine (MIT, pinned 0.22.0) for parsing, structure, format and
 *    integrity rules (hidden text, keyword stuffing, injected instructions) and parsed fields
 *  - ProRez scoring policy (policy.ts) for the alignment index
 *  - Platform profiles (profiles.ts): advice only, never the score
 */
import { check, DEFAULT_POLICY as VW_POLICY, type AtsLayoutSignals, type AtsReport } from "@veriworkly/ats-engine";
import type { ResumeContent } from "../studio/content";
import type { Evidence } from "../studio/master";
import { blocksText, resumeBlocks } from "../studio/render";
import { masterIndex, matchRequirement, type RequirementResult } from "./match";
import { DEFAULT_POLICY, type ScoringPolicy } from "./policy";
import { detectPlatform, PROFILES, type AtsPlatform, type PlatformProfile } from "./profiles";
import { extractRequirements, REQUIREMENTS_VERSION, type Requirement } from "./requirements";
import { fromContent, fromText, type ResumeDoc } from "./resume-doc";
import { conceptName, mentions } from "./taxonomy";

/** 2: keyword slots respect OR-groups; degree alternatives (REQUIREMENTS_VERSION 2). */
export const ATS_ENGINE_VERSION = 2;
export const VERIWORKLY_VERSION = "0.22.0";
/** Stored in document_checks.schema_version: changes whenever extraction, matching or policy changes. */
export const atsSchemaVersion = (policy: ScoringPolicy = DEFAULT_POLICY) => 1000 * ATS_ENGINE_VERSION + 100 * REQUIREMENTS_VERSION + policy.version;

export interface MetricScore { score: number | null; detail: string }
export interface AtsIssue { severity: "critical" | "high" | "medium" | "low"; area: "requirements" | "evidence" | "keywords" | "parsing" | "integrity" | "eligibility"; title: string; detail: string; fix: string | null; requirementId?: string; section?: string }
export interface AtsAnalysis {
  version: { engine: number; requirements: number; policy: string; veriworkly: string };
  index: number | null;
  metrics: { parsing: MetricScore; required: MetricScore; preferred: MetricScore; keywords: MetricScore; evidence: MetricScore };
  requirements: RequirementResult[];
  eligibility: RequirementResult[];
  criticalParsing: string[];
  issues: AtsIssue[];
  keywords: { matched: string[]; missing: string[]; unsupported: string[] };
  parsed: { name: string | null; email: string | null; phone: string | null; roles: number; education: number };
  platform: PlatformProfile;
  counts: { required: number; preferred: number; met: number; partial: number; missing: number; unverified: number };
  note: string;
}

export const INDEX_NOTE = "ProRez alignment index: an internal estimate of how well this résumé shows the posting's requirements with your verified evidence. It is not an employer's ATS score or a chance of an interview.";

export interface AnalyzeInput {
  resume: { content: ResumeContent } | { text: string };
  job: { description: string; qualifications?: string[]; company?: string; urls?: (string | null | undefined)[] };
  evidence: Evidence | null;
  /** Results of a real exported file (worker): extraction recall, layout signals, failed file checks. */
  file?: { text: string; layout?: AtsLayoutSignals; recall?: number; problems?: string[] } | null;
  platform?: AtsPlatform;
  policy?: ScoringPolicy;
  now?: Date;
}

const pct = (n: number) => Math.round(n * 100);
const avg = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);
const SCORED_KINDS = new Set(["skill", "experience_years", "education", "certification"]);

export function analyzeResume(input: AnalyzeInput): AtsAnalysis {
  const policy = input.policy ?? DEFAULT_POLICY;
  const now = input.now ?? new Date();
  const description = [input.job.description, ...(input.job.qualifications ?? []).map((q) => `- ${q}`)].join("\n");
  const requirements: Requirement[] = extractRequirements(description);
  const doc: ResumeDoc = "content" in input.resume ? fromContent(input.resume.content, now) : fromText(input.resume.text, now);
  const resumeText = input.file?.text ?? ("content" in input.resume ? blocksText(resumeBlocks(input.resume.content)) : input.resume.text);
  const master = masterIndex(input.evidence);
  const results = requirements.map((r) => matchRequirement(r, doc, master, now));

  let vw: AtsReport | null = null;
  try {
    vw = check(resumeText, VW_POLICY, { jobDescription: description, jobCompany: input.job.company, layout: input.file?.layout, now });
  } catch { vw = null; }

  // --- metrics ------------------------------------------------------------------------------
  const scored = results.filter((r) => SCORED_KINDS.has(r.kind) && r.status !== "not_applicable");
  const coverage = (importance: "required" | "preferred"): MetricScore => {
    const rs = scored.filter((r) => r.importance === importance);
    if (!rs.length) return { score: null, detail: `No ${importance} qualifications found in the posting.` };
    const s = avg(rs.map((r) => policy.credit[r.status as keyof ScoringPolicy["credit"]] ?? 0))!;
    return { score: pct(s), detail: `${rs.filter((r) => r.status === "met").length} of ${rs.length} met${rs.some((r) => r.status === "partially_met") ? `, ${rs.filter((r) => r.status === "partially_met").length} partly` : ""}.` };
  };

  // Keyword searchability: literal presence of the posting's skill terms (recruiter search is literal); unsupported claims do not count.
  // Each OR-group is one term slot: "Python, Java or Kotlin" is satisfied by any one of them, so an
  // unused alternative is neither missing nor a penalty. Repetition never counts (sets, not counts).
  const inResume = new Set(mentions(resumeText).map((m) => m.id));
  const unsupportedIds = new Set(master ? [...inResume].filter((c) => !master.supported.has(c)) : []);
  const slots = [...new Map(requirements.flatMap((r) => r.groups).map((g) => [[...g.anyOf].sort().join("|"), g.anyOf])).values()];
  const slotHit = (g: string[]) => g.find((c) => inResume.has(c) && !unsupportedIds.has(c));
  const matched = [...new Set(slots.map(slotHit).filter((c): c is string => !!c))];
  const metSlots = slots.filter((g) => slotHit(g)).length;
  const keywordScore: MetricScore = slots.length
    ? { score: pct(metSlots / slots.length), detail: `${metSlots} of ${slots.length} posting skill terms (alternatives count once) appear as written.` }
    : { score: null, detail: "The posting names no recognisable skill terms." };

  const shown = scored.filter((r) => r.kind === "skill" && (r.status === "met" || r.status === "partially_met"));
  const claims = results.filter((r) => r.status === "unverified" && !r.eligibility);
  const evidenceRaw = avg(shown.map((r) => (r.listedOnly ? policy.listedOnlyCredit : 1)));
  const evidenceScore: MetricScore = evidenceRaw === null && !claims.length
    ? { score: null, detail: "No matched skills to assess." }
    : { score: pct(Math.max(0, (evidenceRaw ?? 0) - 0.15 * claims.length)), detail: `${shown.filter((r) => !r.listedOnly).length} of ${shown.length} matched skills are shown in experience or projects${claims.length ? `; ${claims.length} unsupported claim(s)` : ""}.` };

  const criticalParsing: string[] = [];
  const parseCats = vw ? vw.categories.filter((c) => ["parse", "contact", "structure", "format"].includes(c.category) && c.total > 0) : [];
  let parsingScore: number | null = parseCats.length ? avg(parseCats.map((c) => c.score / 100)) : null;
  if (input.file) {
    const recall = input.file.recall ?? null;
    if (recall !== null) {
      parsingScore = parsingScore === null ? recall : (parsingScore + recall) / 2;
      if (recall < policy.criticalRecall) criticalParsing.push(`Only ${pct(recall)}% of the résumé's text was recovered from the exported file.`);
    }
    for (const p of input.file.problems ?? []) criticalParsing.push(p);
    if (input.file.layout?.imageOnlyPages) criticalParsing.push("The file has image-only pages: an ATS reads no text from them.");
  }
  if (vw && !vw.parsed.email) criticalParsing.push("No email address could be read from the résumé.");
  const parsing: MetricScore = parsingScore === null ? { score: null, detail: "Not assessed." } : { score: pct(parsingScore), detail: input.file ? "Measured on the exported file." : "Measured on the résumé text (export to verify the file itself)." };

  const metrics = { parsing, required: coverage("required"), preferred: coverage("preferred"), keywords: keywordScore, evidence: evidenceScore };
  const w = policy.weights;
  const parts: [number | null, number][] = [[metrics.parsing.score, w.parsing], [metrics.required.score, w.required], [metrics.preferred.score, w.preferred], [metrics.keywords.score, w.keywords], [metrics.evidence.score, w.evidence]];
  const live = parts.filter(([s]) => s !== null) as [number, number][];
  const index = live.length && (metrics.required.score !== null || metrics.keywords.score !== null)
    ? Math.round(live.reduce((s, [v, wt]) => s + v * wt, 0) / live.reduce((s, [, wt]) => s + wt, 0)) : null;

  // --- issues: why points were lost, most important first ----------------------------------------
  const issues: AtsIssue[] = [];
  for (const c of criticalParsing) issues.push({ severity: "critical", area: "parsing", title: "Parsing problem", detail: c, fix: "Fix the layout or export again; a high score cannot make up for text an ATS cannot read." });
  for (const r of results) {
    if (r.eligibility) continue;
    if (r.status === "unverified") issues.push({ severity: "high", area: "evidence", title: "Claim not supported by your records", detail: r.explanation, fix: r.recommendation, requirementId: r.id });
    else if (r.status === "missing" && r.importance === "required" && SCORED_KINDS.has(r.kind)) issues.push({ severity: r.masterEvidence.length ? "high" : "medium", area: "requirements", title: r.masterEvidence.length ? "Required qualification left out" : "Required qualification not shown", detail: `${r.text} ${r.explanation}`, fix: r.recommendation, requirementId: r.id });
    else if (r.status === "partially_met" && r.importance === "required") issues.push({ severity: "medium", area: "requirements", title: "Required qualification only partly shown", detail: `${r.text} ${r.explanation}`, fix: r.recommendation, requirementId: r.id });
    else if (r.status === "missing" && r.importance === "preferred" && r.masterEvidence.length) issues.push({ severity: "low", area: "requirements", title: "Preferred qualification you could add", detail: `${r.text} ${r.explanation}`, fix: r.recommendation, requirementId: r.id });
    else if (r.status === "met" && r.listedOnly && r.importance !== "context") issues.push({ severity: "low", area: "evidence", title: "Only in the skills list", detail: `${r.text} ${r.explanation}`, fix: r.recommendation, requirementId: r.id, section: "skills" });
  }
  for (const f of vw?.failedChecks ?? []) {
    const area = f.category === "integrity" ? "integrity" : f.category === "parse" || f.category === "format" || f.category === "structure" || f.category === "contact" ? "parsing" : null;
    if (!area || (area === "parsing" && !input.file && f.category === "format")) continue;
    issues.push({ severity: f.category === "integrity" || f.severity === "error" ? "high" : "low", area, title: area === "integrity" ? "Integrity check failed" : "Readability check", detail: f.evidence, fix: f.fix });
  }
  const missingTerms = [...new Set(slots.filter((g) => !slotHit(g)).flatMap((g) => (g.length === 1 ? g : [g[0]])))];
  const order = { critical: 0, high: 1, medium: 2, low: 3 };
  issues.sort((a, b) => order[a.severity] - order[b.severity]);

  const eligibility = results.filter((r) => r.eligibility);
  const scoredForCounts = results.filter((r) => SCORED_KINDS.has(r.kind) && r.importance !== "context");
  const platformId = input.platform ?? detectPlatform(input.job.urls ?? []);
  return {
    version: { engine: ATS_ENGINE_VERSION, requirements: REQUIREMENTS_VERSION, policy: policy.id, veriworkly: VERIWORKLY_VERSION },
    index, metrics, requirements: results.filter((r) => !r.eligibility), eligibility, criticalParsing, issues: issues.slice(0, 30),
    keywords: { matched: matched.map(nameOf), missing: missingTerms.map(nameOf), unsupported: [...unsupportedIds].map(nameOf) },
    parsed: { name: vw?.parsed.name ?? null, email: vw?.parsed.email ?? null, phone: vw?.parsed.phone ?? null, roles: vw?.parsed.roles?.length ?? doc.roles.length, education: vw?.parsed.education?.length ?? doc.education.length },
    platform: PROFILES[platformId],
    counts: {
      required: scoredForCounts.filter((r) => r.importance === "required").length, preferred: scoredForCounts.filter((r) => r.importance === "preferred").length,
      met: scoredForCounts.filter((r) => r.status === "met").length, partial: scoredForCounts.filter((r) => r.status === "partially_met").length,
      missing: scoredForCounts.filter((r) => r.status === "missing").length, unverified: scoredForCounts.filter((r) => r.status === "unverified").length,
    },
    note: INDEX_NOTE,
  };
}

const nameOf = (id: string) => conceptName(id);

/** Index and per-metric change between two analyses of the same job (e.g. a version and its parent). */
export function compareAnalyses(before: AtsAnalysis, after: AtsAnalysis) {
  const d = (a: number | null, b: number | null) => (a === null || b === null ? null : b - a);
  return {
    index: d(before.index, after.index),
    metrics: Object.fromEntries(Object.keys(after.metrics).map((k) => [k, d(before.metrics[k as keyof AtsAnalysis["metrics"]].score, after.metrics[k as keyof AtsAnalysis["metrics"]].score)])) as Record<keyof AtsAnalysis["metrics"], number | null>,
    newlyMet: after.requirements.filter((r) => r.status === "met" && before.requirements.find((x) => x.id === r.id)?.status !== "met").map((r) => r.text),
    lost: after.requirements.filter((r) => r.status !== "met" && before.requirements.find((x) => x.id === r.id)?.status === "met").map((r) => r.text),
  };
}
