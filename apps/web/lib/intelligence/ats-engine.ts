/**
 * ATS Compatibility Engine (Resume Intelligence 2.0, M3). Deterministic.
 *
 * Reuses the ATS-1 requirement parser and evidence-aware matcher
 * (lib/ats/analyze.ts) and the M6 export checks (lib/studio/ats.ts), and
 * scores them with the versioned ATS_RUBRIC (config.ts):
 *   mandatory 30 · skills/terminology 20 · parsing 20 · structure 10 · preferred 10 · experience/education recognition 10
 *
 * Honesty rules:
 *  - Alternatives are one requirement; an unused alternative is never a gap.
 *  - Repetition never adds credit (sets, not counts); heavy repetition is a risk.
 *  - A claim the master record does not support never counts as satisfied.
 *  - File checks that did not run are "unavailable", never "pass"; without a
 *    rendered file the parsing category is an estimate and says so.
 *  - The score is a local compatibility assessment, not a prediction of any
 *    employer's ATS outcome.
 */
import { analyzeResume, type AtsAnalysis } from "../ats/analyze";
import { masterIndex, type RequirementResult } from "../ats/match";
import { extractRequirements } from "../ats/requirements";
import { fromContent, fromText, type ResumeDoc } from "../ats/resume-doc";
import { conceptName, mentions, satisfiers } from "../ats/taxonomy";
import { resumeContentChecks, type AtsCheck } from "../studio/ats";
import type { ResumeContent } from "../studio/content";
import { TO_CONFIRM, type Evidence } from "../studio/master";
import type { JobContext } from "../studio/proposals";
import { ATS_CATEGORIES, ATS_MATCHING, ATS_RUBRIC, type AtsCategory } from "./config";

export type QualificationStatus = "satisfied" | "partially_satisfied" | "not_demonstrated" | "unsupported" | "not_applicable" | "ambiguous";
export type CheckStatus = "pass" | "warn" | "fail" | "unavailable";

export interface QualificationAssessment {
  id: string; text: string; importance: "required" | "preferred" | "context"; kind: string;
  status: QualificationStatus;
  /** True when the résumé claims it but the master record does not support it. */
  claimedWithoutEvidence: boolean;
  resumeEvidence: string[]; masterEvidence: string[];
  explanation: string; confidence: number;
}
export interface CompatCheck { id: string; label: string; status: CheckStatus; detail: string; group: "parsing" | "structure" | "recognition" }
export interface CategoryScore { score: number | null; weight: number; label: string; detail: string; basis?: string }
export interface AtsFinding { id: string; severity: "critical" | "high" | "medium" | "low"; area: AtsCategory | "integrity" | "eligibility"; title: string; detail: string; action: string | null; requirementId?: string; evidence?: string[] }

export interface AtsCompatibilityReport {
  rubric: { id: string; version: number };
  score: number | null;
  categories: Record<AtsCategory, CategoryScore>;
  checks: CompatCheck[];
  mandatory: QualificationAssessment[];
  preferred: QualificationAssessment[];
  eligibility: QualificationAssessment[];
  missingSupported: QualificationAssessment[];
  genuineGaps: QualificationAssessment[];
  formattingRisks: string[];
  keywords: { matched: string[]; missing: string[]; unsupported: string[] };
  findings: AtsFinding[];
  confidence: "high" | "medium" | "low";
  basis: "exported_file" | "rendered_file" | "structured_content";
  unavailable: string[];
  versions: { documentHash: string; jobHash: string; rubric: string; engine: string };
  note: string;
}

export const ATS_COMPAT_NOTE = "Local ATS compatibility assessment: machine readability of this file and how well it shows the posting's qualifications with your verified evidence. It is not any employer's ATS result and does not predict screening outcomes.";

export interface FileMeasurement {
  /** "exported_file": the saved export; "rendered_file": rendered for this review, same renderer as export. */
  basis: "exported_file" | "rendered_file";
  text: string;
  pages: number;
  checks: AtsCheck[];
}

const pct = (n: number) => Math.round(n * 100);
const QUAL_KINDS = new Set(["skill", "experience_years", "education", "certification", "coop_enrolment"]);
const ELIGIBILITY_KINDS = new Set(["authorization", "location", "availability"]);

function classify(r: RequirementResult): QualificationAssessment {
  const base = {
    id: r.id, text: r.text, importance: r.importance, kind: r.kind, claimedWithoutEvidence: false,
    resumeEvidence: r.resumeEvidence.map((e) => e.text), masterEvidence: r.masterEvidence.map((e) => `${e.text} (${e.section})`),
    explanation: r.explanation, confidence: r.confidence,
  };
  const status: QualificationStatus =
    r.status === "not_applicable" ? "not_applicable"
    : r.status === "met" ? (r.confidence < 0.6 ? "ambiguous" : "satisfied")
    : r.status === "partially_met" ? (r.confidence < 0.5 ? "ambiguous" : "partially_satisfied")
    : r.status === "unverified" ? "unsupported"
    : r.masterEvidence.length ? "not_demonstrated" : r.kind === "other" ? "ambiguous" : "unsupported";
  return { ...base, status, claimedWithoutEvidence: r.status === "unverified" };
}

const checkScore = (s: CheckStatus) => (s === "pass" ? 1 : s === "warn" ? 0.6 : s === "fail" ? 0 : null);
const avg = (xs: (number | null)[]) => { const v = xs.filter((x): x is number => x !== null); return v.length ? v.reduce((a, b) => a + b, 0) / v.length : null; };

function qualificationScore(items: QualificationAssessment[]): number | null {
  const scored = items.filter((q) => q.status !== "not_applicable");
  if (!scored.length) return null;
  return pct(scored.reduce((s, q) => s + (ATS_RUBRIC.credit[q.status as keyof typeof ATS_RUBRIC.credit] ?? 0), 0) / scored.length);
}

function recognitionChecks(doc: ResumeDoc, content: ResumeContent, basis: AtsCompatibilityReport["basis"]): CompatCheck[] {
  const exp = content.entries.filter((e) => e.section === "experience");
  const roles = doc.roles.filter((r) => r.section === "experience");
  const source = basis === "structured_content" ? "structured content" : "text extracted from the file";
  const out: CompatCheck[] = [];
  const titled = exp.filter((e) => roles.some((r) => r.title && e.title && r.text.toLowerCase().includes(e.title.toLowerCase().slice(0, 30))) || (basis === "structured_content" && !!e.title)).length;
  out.push({ id: "employment_titles", group: "recognition", label: "Employment titles", status: !exp.length ? "unavailable" : titled === exp.length ? "pass" : titled ? "warn" : "fail", detail: exp.length ? `${titled} of ${exp.length} job titles recognized in the ${source}.` : "No employment entries to check." });
  const orgs = exp.filter((e) => !!e.organization && doc.text.toLowerCase().includes(e.organization.toLowerCase())).length;
  out.push({ id: "employers", group: "recognition", label: "Employers", status: !exp.length ? "unavailable" : orgs === exp.length ? "pass" : orgs ? "warn" : "fail", detail: exp.length ? `${orgs} of ${exp.length} employers found in the ${source}.` : "No employment entries to check." });
  const dated = roles.filter((r) => r.start).length;
  out.push({ id: "employment_dates", group: "recognition", label: "Employment dates", status: !exp.length ? "unavailable" : dated >= exp.length ? "pass" : dated ? "warn" : "fail", detail: exp.length ? `${dated} of ${exp.length} roles have a date range a parser can read.` : "No employment entries to check." });
  const edu = content.entries.filter((e) => e.section === "education");
  out.push({ id: "education", group: "recognition", label: "Education", status: !edu.length ? "fail" : doc.education.length ? "pass" : "warn", detail: !edu.length ? "No education entry." : doc.education.length ? `${doc.education.length} education entr${doc.education.length === 1 ? "y" : "ies"} recognized.` : "Education present but not recognized as a section." });
  const skillsSection = content.skills.some((g) => g.items.length);
  out.push({ id: "skills_section", group: "recognition", label: "Skills section", status: skillsSection ? "pass" : "warn", detail: skillsSection ? "A skills section is present." : "No skills section; many ATS search on it." });
  return out;
}

export interface AtsInput {
  content: ResumeContent;
  documentHash: string;
  job: Pick<JobContext, "description" | "qualifications" | "company" | "postingUrl" | "hash">;
  evidence: Evidence | null;
  file?: FileMeasurement | null;
  now?: Date;
}

export function atsCompatibility(input: AtsInput): AtsCompatibilityReport {
  const now = input.now ?? new Date();
  const file = input.file ?? null;
  const analysis: AtsAnalysis = analyzeResume({
    resume: { content: input.content },
    job: { description: input.job.description, qualifications: input.job.qualifications, company: input.job.company, urls: [input.job.postingUrl] },
    evidence: input.evidence,
    file: file ? { text: file.text, recall: undefined, problems: file.checks.filter((c) => c.status === "fail").map((c) => `${c.label}: ${c.detail}`) } : null,
    now,
  });
  const basis: AtsCompatibilityReport["basis"] = file ? file.basis : "structured_content";
  const assessed = [...analysis.requirements, ...analysis.eligibility].map(classify);
  const mandatory = assessed.filter((q) => q.importance === "required" && QUAL_KINDS.has(q.kind));
  const preferred = assessed.filter((q) => q.importance === "preferred" && QUAL_KINDS.has(q.kind));
  const eligibility = assessed.filter((q) => ELIGIBILITY_KINDS.has(q.kind));

  // --- checks -------------------------------------------------------------------------------------
  const checks: CompatCheck[] = [];
  const FILE_CHECKS: [string, string][] = [["pdf_text", "PDF text extraction"], ["docx_text", "DOCX text extraction"], ["reading_order", "Reading order"], ["pdf_contact", "Contact details readable"], ["ligatures", "Character encoding"], ["pdf_cross_check", "Independent PDF cross-check"], ["docx_cross_check", "Independent DOCX cross-check"], ["metadata", "File metadata"]];
  for (const [id, label] of FILE_CHECKS) {
    const c = file?.checks.find((x) => x.id === id);
    checks.push(c ? { id, label, group: "parsing", status: c.status, detail: `${c.detail}${file!.basis === "rendered_file" ? " (rendered for this analysis with the export renderer)" : ""}` }
      : { id, label, group: "parsing", status: "unavailable", detail: "Not run: no rendered file for this version yet." });
  }
  const content = resumeContentChecks(input.content);
  for (const c of content) checks.push({ id: `content_${c.id}`, label: c.label, group: "structure", status: c.status, detail: c.detail });
  const doc = file ? fromText(file.text, now) : fromContent(input.content, now);
  checks.push(...recognitionChecks(doc, input.content, basis));

  // --- categories ---------------------------------------------------------------------------------
  const W = ATS_RUBRIC.weights, L = ATS_RUBRIC.labels;
  const parsingFile = avg(checks.filter((c) => c.group === "parsing").map((c) => checkScore(c.status)));
  const parsing: CategoryScore = parsingFile !== null
    ? { score: pct(parsingFile), weight: W.parsing, label: L.parsing, detail: `${checks.filter((c) => c.group === "parsing" && c.status === "pass").length} of ${checks.filter((c) => c.group === "parsing" && c.status !== "unavailable").length} file checks passed.`, basis }
    : { score: analysis.metrics.parsing.score, weight: W.parsing, label: L.parsing, detail: "Estimated from the document text; render or export the file to measure extraction.", basis: "estimate" };

  // Skills/terminology: one slot per OR-group; any supported alternative fills it; skills-list-only counts 0.75.
  const resumeConcepts = new Set(mentions(file?.text ?? doc.text).map((m) => m.id));
  const demonstrated = new Set(doc.lines.filter((l) => l.section === "experience" || l.section === "projects" || l.section === "summary").flatMap((l) => mentions(l.text).map((m) => m.id)));
  const master = masterIndex(input.evidence);
  // Evidence counts by meaning (owner rule, 2026-12-24): a curated equivalent (Python → programming languages, Power Automate →
  // automation) supports or fills a requirement, and so does the owner's own description of the work.
  const equivalents = (c: string) => satisfiers(c).filter((s) => s.confidence >= 0.85).map((s) => s.id);
  const described = new Set((input.evidence?.experiences ?? []).filter((x) => !TO_CONFIRM.test(x.description)).flatMap((x) => mentions(x.description).map((m) => m.id)));
  const recorded = (c: string) => master!.supported.has(c) || described.has(c);
  const unsupported = new Set(master ? [...resumeConcepts].filter((c) => !recorded(c) && !equivalents(c).some(recorded)) : []);
  const unsupportedNames = new Set([...unsupported].map(conceptName));
  const slots = new Map<string, string[]>();
  const reqDesc = [input.job.description, ...input.job.qualifications.map((q) => `- ${q}`)].join("\n");
  for (const g of requirementGroups(reqDesc)) slots.set([...g].sort().join("|"), g);
  let slotCredit = 0; const matchedNames: string[] = []; const missingNames: string[] = [];
  for (const g of slots.values()) {
    const hits = g.flatMap((c) => [c, ...equivalents(c)]).filter((c) => resumeConcepts.has(c) && !unsupported.has(c));
    const hit = hits.find((c) => demonstrated.has(c)) ?? hits[0];
    if (hit) { slotCredit += demonstrated.has(hit) ? 1 : 0.75; matchedNames.push(g.includes(hit) ? hit : g[0]); } else missingNames.push(g[0]);
  }
  const unsupportedPenalty = Math.min(0.3, 0.1 * unsupportedNames.size);
  const skills: CategoryScore = slots.size
    ? { score: Math.max(0, pct(slotCredit / slots.size - unsupportedPenalty)), weight: W.skills, label: L.skills, detail: `${matchedNames.length} of ${slots.size} posting skill requirements shown (alternatives count once)${unsupportedNames.size ? `; ${unsupportedNames.size} unsupported skill claim(s) deducted` : ""}.` }
    : { score: null, weight: W.skills, label: L.skills, detail: "The posting names no recognizable skills." };

  const structure: CategoryScore = { score: pct(avg(checks.filter((c) => c.group === "structure").map((c) => checkScore(c.status))) ?? 0), weight: W.structure, label: L.structure, detail: `${checks.filter((c) => c.group === "structure" && c.status === "pass").length} of ${checks.filter((c) => c.group === "structure").length} structure checks passed.` };
  const recog = avg(checks.filter((c) => c.group === "recognition").map((c) => checkScore(c.status)));
  const experienceEducation: CategoryScore = { score: recog === null ? null : pct(recog), weight: W.experienceEducation, label: L.experienceEducation, detail: `Titles, employers, dates, education and skills recognition (${basis === "structured_content" ? "from structured content" : "from the file's text"}).` };
  const mScore = qualificationScore(mandatory), pScore = qualificationScore(preferred);
  const categories: Record<AtsCategory, CategoryScore> = {
    mandatory: { score: mScore, weight: W.mandatory, label: L.mandatory, detail: mandatory.length ? `${mandatory.filter((q) => q.status === "satisfied").length} of ${mandatory.length} satisfied, ${mandatory.filter((q) => q.status === "partially_satisfied").length} partly.` : "No mandatory qualifications parsed from the posting." },
    skills, parsing, structure,
    preferred: { score: pScore, weight: W.preferred, label: L.preferred, detail: preferred.length ? `${preferred.filter((q) => q.status === "satisfied").length} of ${preferred.length} satisfied.` : "No preferred qualifications parsed from the posting." },
    experienceEducation,
    terminology: { score: null, weight: W.terminology, label: L.terminology, detail: "Not part of ats-compat-v1 (added by the contextual rubric)." },
  };
  const live = ATS_CATEGORIES.filter((k) => categories[k].score !== null);
  const unavailable = [...ATS_CATEGORIES.filter((k) => categories[k].score === null && categories[k].weight > 0).map((k) => L[k]), ...checks.filter((c) => c.status === "unavailable").map((c) => c.label)];
  const qualificationsKnown = categories.mandatory.score !== null || categories.skills.score !== null;
  const score = live.length && qualificationsKnown ? Math.round(live.reduce((s, k) => s + categories[k].score! * categories[k].weight, 0) / live.reduce((s, k) => s + categories[k].weight, 0)) : null;

  // --- risks and findings -------------------------------------------------------------------------
  const formattingRisks: string[] = [];
  const counts = new Map<string, number>();
  for (const m of mentions(doc.text)) counts.set(m.id, (counts.get(m.id) ?? 0) + 1);
  const stuffed = [...counts.entries()].filter(([, n]) => n >= 6).map(([id]) => id);
  if (stuffed.length) formattingRisks.push(`Heavy repetition of ${stuffed.slice(0, 4).join(", ")} (repetition adds no credit and reads as keyword stuffing).`);
  for (const c of checks) if (c.status === "fail" && c.group !== "recognition") formattingRisks.push(`${c.label}: ${c.detail}`);

  const findings: AtsFinding[] = [];
  const fid = (s: string) => `ats-${s.replace(/[^a-z0-9]+/gi, "-").toLowerCase().slice(0, 48)}`;
  for (const c of checks.filter((x) => x.status === "fail" && x.group === "parsing")) findings.push({ id: fid(`parse-${c.id}`), severity: "critical", area: "parsing", title: `${c.label} failed`, detail: c.detail, action: "Fix the layout or template and re-render; no score can compensate for text an ATS cannot read." });
  const missingSupported = assessed.filter((q) => q.status === "not_demonstrated" && q.importance !== "context");
  const genuineGaps = assessed.filter((q) => q.status === "unsupported" && !q.claimedWithoutEvidence && q.importance !== "context" && !ELIGIBILITY_KINDS.has(q.kind));
  for (const q of missingSupported) findings.push({ id: fid(`missing-${q.id}`), severity: q.importance === "required" ? "high" : "low", area: q.importance === "required" ? "mandatory" : "preferred", title: `${q.importance === "required" ? "Mandatory" : "Preferred"} qualification you have but do not show`, detail: q.text, action: `Show it where your records support it: ${q.masterEvidence.slice(0, 2).join(" / ")}`, requirementId: q.id, evidence: q.masterEvidence });
  for (const q of assessed.filter((x) => x.claimedWithoutEvidence)) findings.push({ id: fid(`claim-${q.id}`), severity: "high", area: "integrity", title: "Claim not supported by your records", detail: `${q.text} — ${q.explanation}`, action: "Remove the claim or add supporting evidence to your master résumé first.", requirementId: q.id });
  for (const q of mandatory.filter((x) => x.status === "partially_satisfied")) findings.push({ id: fid(`partial-${q.id}`), severity: "medium", area: "mandatory", title: "Mandatory qualification only partly shown", detail: `${q.text} — ${q.explanation}`, action: null, requirementId: q.id });
  for (const c of checks.filter((x) => (x.status === "fail" || x.status === "warn") && x.group !== "parsing")) findings.push({ id: fid(`check-${c.id}`), severity: c.status === "fail" ? "high" : "low", area: c.group === "structure" ? "structure" : "experienceEducation", title: c.label, detail: c.detail, action: null });
  if (stuffed.length) findings.push({ id: fid("repetition"), severity: "low", area: "skills", title: "Repeated keywords", detail: formattingRisks[0], action: "Name each skill where it is demonstrated once or twice; remove repeats." });
  const order = { critical: 0, high: 1, medium: 2, low: 3 };
  findings.sort((a, b) => order[a.severity] - order[b.severity]);

  const reqCount = mandatory.length + preferred.length;
  const confidence: AtsCompatibilityReport["confidence"] = !input.job.description.trim() || reqCount === 0 ? "low" : file && reqCount >= 3 ? "high" : "medium";
  return {
    rubric: { id: ATS_RUBRIC.id, version: ATS_RUBRIC.version }, score, categories, checks, mandatory, preferred, eligibility, missingSupported, genuineGaps, formattingRisks,
    keywords: { matched: [...new Set(matchedNames)].map(nameOf), missing: [...new Set(missingNames)].map(nameOf), unsupported: [...unsupportedNames] },
    findings: findings.slice(0, 25), confidence, basis, unavailable,
    versions: { documentHash: input.documentHash, jobHash: input.job.hash, rubric: ATS_RUBRIC.id, engine: `${analysis.version.engine}.${analysis.version.requirements}` },
    note: ATS_COMPAT_NOTE,
  };
}

const nameOf = (id: string) => conceptName(id);
/** OR-groups of every non-negated qualification and responsibility. */
function requirementGroups(description: string): string[][] {
  return extractRequirements(description).filter((r) => !r.negated && r.kind !== "authorization").flatMap((r) => r.groups.map((g) => g.anyOf));
}

export interface DeterministicAts { /** ATS_MATCHING of the score; absent before 2026-12-24 (exact words only). */ matching?: string; rubric: string; score: number | null; basis: AtsCompatibilityReport["basis"]; categories: Record<string, number | null> }
export function deterministicAtsOf(report: AtsCompatibilityReport): DeterministicAts {
  return { matching: ATS_MATCHING, rubric: report.rubric.id, score: report.score, basis: report.basis, categories: Object.fromEntries(Object.entries(report.categories).map(([k, v]) => [k, v.score])) };
}

/**
 * A stored ATS score under today's matching: the skills part is recomputed from the same page and record, and the file
 * measurements (parsing, structure, recognition) stay those of the review. The stored review is unchanged; 0 model calls.
 */
export function rescoredAts(stored: DeterministicAts, fresh: AtsCompatibilityReport): DeterministicAts & { rescoredFrom?: number | null } {
  if (stored.matching === ATS_MATCHING || !stored.categories) return stored;
  const categories: Record<string, number | null> = { ...stored.categories, skills: fresh.categories.skills.score };
  const live = ATS_CATEGORIES.filter((k) => typeof categories[k] === "number" && ATS_RUBRIC.weights[k] > 0);
  const score = stored.score === null || !live.length ? stored.score : Math.round(live.reduce((s, k) => s + categories[k]! * ATS_RUBRIC.weights[k], 0) / live.reduce((s, k) => s + ATS_RUBRIC.weights[k], 0));
  return { ...stored, matching: ATS_MATCHING, categories, score, rescoredFrom: stored.score };
}
