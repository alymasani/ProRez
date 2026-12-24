/**
 * Operation 1: Independent Job-Specific Resume Generation (M14B).
 *
 * Constructs a complete, structured résumé directly from:
 *   Master evidence + Job description → Job intelligence → Independent evidence
 *   retrieval & clean-slate planning → Complete-document generation → Deterministic
 *   protected-field assembly & validation → Measured PDF/DOM layout check →
 *   At most one bounded corrective pass → Tailored Résumé V1 (or fresh version).
 *
 * Unlike Operation 2 (`runGeneration` + `toProposal` + `applyDecisions`), this
 * pathway NEVER requires a `baseVersionId`, NEVER seeds from `baseResume()`,
 * NEVER inherits a prior résumé's summary, skills, project list, or section order,
 * and NEVER silently falls back to a generic résumé when model output is invalid.
 */
import { addCourseworkLine, courseworkFrom, type CourseworkDecision } from "../coursework/resume-line";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { resumeContentChecks, type AtsCheck } from "../studio/ats";
import { contentHash, resumeContentSchema, resumeSections, type ResumeContent, type ResumeEntry } from "../studio/content";
import { blocking, guardResume, type GuardIssue } from "../studio/facts";
import { bulletLineCapacity } from "../studio/fit";
import { formatKey, TEMPLATE_CAPABILITIES, toFormat, type Layout } from "../studio/format";
import { inspectLayout, layoutHints, templateCapacity } from "../studio/layout-tools";
import { CLAIMED_SKILL_STATES, entryFromExperience, type Evidence } from "../studio/master";
import { applyResumePresentationRules, summaryRequested } from "../studio/presentation";
import { unifyProjectFormat } from "../studio/project-format";
import type { PdfRenderer } from "../studio/pdf";
import { jobBlock, type Aliases, type JobContext } from "../studio/proposals";
import type { GenerateResult, Usage } from "../studio/providers";
import { loadSkill, withSkill } from "../studio/writing-skills";
import { atsReportV3, contextualAts, type AtsContext } from "./ats-context";
import { buildPreGenAtsContract, formatAtsGuidanceBlock } from "./ats-hint";
import { atsCompatibility } from "./ats-engine";
import { fitStructure, guardedCandidates, masterCandidates, type StructureCandidate, type StructureReport } from "./bullet-structure";
import { COMPOSITION_V2_VERSION, composeV2, valueContext, type CompositionV2Report } from "./composition-v2";
import { fillPage } from "./add-project";
import type { ReserveBullet } from "./reserve-fit";
import type { IntelUsage } from "./cache";
import { compositionFromEnv, pageFillFromEnv, PROMPT_VERSIONS, STRUCTURE_PROMPT_REVISION, structurePromptFromEnv, type CompositionVersion, type FillStatus, type ModelChoice, type PageFillConfig, type QualityMode } from "./config";
import { independentEvidencePack } from "./evidence";
import { DOMAIN_CRITERIA, interpretJob, requirementsBlock, type JobInterpretation } from "./job";
import {
  judgeCorrection, layoutSummary, measurePages, toIntelUsage, type CorrectionReport, type DraftStats, type LayoutSummary, type MakeProvider, type RetentionSummary,
} from "./pipeline";
import { buildEducationEntries, evidenceInventory, freshScaffold, planFreshResume, planLines, retentionLedger } from "./plan";
import { CONDENSE_SYSTEM, EXPAND_SYSTEM, TRUTH_RULES } from "./prompts";
import { layoutMetrics } from "./review";

const SKILL_ROWS_RULE = "\nTechnical Skills format (owner format): use exactly these groups, leaving out empty ones: Languages; Frameworks; Developer Tools; Libraries. Never name other groups. List concrete languages, frameworks, tools and libraries only, not practices such as testing or analysis; show those in bullets. This overrides any other grouping guidance. Certifications are added by code. Code also orders the groups by length and Experience entries most recent first, so choose entries and items by relevance, not position.\nSections (owner format): Education, Experience, Projects and Technical Skills only. There is no Awards section: return \"awards\" as [] and plan no space for it. This overrides any other awards guidance. Projects use one format: every project has exactly one bullet, or every project has 2-4 bullets; never mix them. Prefer 2-4 when the space and verified evidence allow. Aim for 92.5-95% of the page, instead of any other fill range given.";

const ALIAS = z.preprocess((v) => (typeof v === "string" ? (v.match(/\b[AE]\d+\b/)?.[0] ?? v.trim()) : v), z.string().max(12));
const SECTION_NAME = z.enum(resumeSections);

/**
 * Strict, flat complete-document schema (OpenAI strict JSON Schema & Gemini compatible).
 * Every section has explicit inclusion/omission semantics so omitted model output can
 * NEVER accidentally retain content from a generic base résumé (M14B B4).
 */
export const freshResumeOutputSchema = z.object({
  strategy: z.object({
    roleFocus: z.string().min(5).max(500).describe("The candidate's strongest truthful angle for this specific role"),
    lead: z.array(ALIAS).min(1).max(10).describe("Highest-impact evidence aliases the résumé leads with"),
    excluded: z.array(z.object({ entry: ALIAS, why: z.string().min(2).max(240) })).max(15).describe("Eligible records intentionally left out and why"),
    spacePlan: z.string().min(5).max(500).describe("How available page space is allocated across sections and roles"),
    risks: z.array(z.string().max(240)).max(6).describe("Claims needing care (scope, status, verification)"),
  }),
  summary: z.object({
    include: z.boolean().describe("true to include a tailored 1-2 sentence summary; false to omit the summary section"),
    text: z.string().max(900).nullable().describe("Required plain summary text when include=true; null when include=false"),
    sources: z.array(ALIAS).max(16).describe("Evidence aliases supporting the summary when include=true; [] when include=false"),
    reason: z.string().max(240).describe("Why a summary was included or omitted for this role"),
  }),
  sectionOrder: z.array(SECTION_NAME).min(3).max(6).describe("Job-specific section order (e.g. education, experience, projects, skills, awards)"),
  entries: z.array(z.object({
    entry: ALIAS.describe("Experience or project alias (E…)"),
    reason: z.string().min(2).max(240).describe("Why this record earns its space for this role"),
    technologies: z.array(z.string().min(1).max(50)).max(12).describe("Job-relevant verified technologies for this entry; [] to omit the tech sub-line"),
    bullets: z.array(z.object({
      text: z.string().min(10).max(550).describe("Specific, technical, evidence-grounded bullet"),
      sources: z.array(ALIAS).min(1).max(10).describe("Accomplishment (A…) or entry (E…) aliases backing this bullet"),
    })).min(1).max(8),
  })).min(1).max(14),
  skills: z.array(z.object({
    group: z.string().min(1).max(60),
    items: z.array(z.string().min(1).max(60)).min(1).max(20),
  })).max(5).describe("Job-prioritized technical skills grounded in CLAIMED SKILLS or cited evidence; [] to omit"),
  awards: z.array(z.string().min(1).max(200)).max(6).describe("Exact verified awards from AWARDS relevant to this role; [] to omit"),
  gaps: z.array(z.object({
    requirement: z.string().min(1).max(200),
    importance: z.enum(["required", "preferred"]),
    note: z.string().max(240),
  })).max(15).describe("Mandatory or preferred qualifications the candidate's evidence does not support"),
  reserves: z.array(z.object({
    entry: ALIAS.describe("Experience or project alias (E…)"),
    text: z.string().min(10).max(550).describe("Fact-guarded reserve accomplishment for 0-call deterministic fitting"),
    sources: z.array(ALIAS).min(1).max(10),
    priority: z.number().int().min(1).max(10).describe("1 = highest priority reserve"),
    compactText: z.string().min(10).max(260).nullable().optional(),
  })).max(6).optional().describe("Optional bounded pool of reserve accomplishments for deterministic page fitting"),
});

export type FreshResumeOutput = z.infer<typeof freshResumeOutputSchema>;

export const FRESH_GENERATE_SYSTEM = `You are an experienced technical résumé strategist, writer, and engineering hiring manager. You construct ONE complete, job-specific résumé from scratch directly from the candidate's verified master evidence for ONE target role.
${TRUTH_RULES}

How to build the document (independently for this role, from a clean slate):
1. Strategy first: identify the role's mandatory needs, preferred needs (never treat preferred as mandatory), primary responsibilities, domain expectations, and seniority. Choose the strongest truthful narrative for THIS role.
2. Evidence selection: evaluate individual accomplishments across ALL eligible experiences and projects. Give substantial, relevant professional experience the bullet depth its evidence justifies; select only projects that strengthen the case for this role and omit weak or redundant ones. Do not apply arbitrary per-section bullet quotas.
3. Section order & summary: order sections to put the strongest job-relevant proof first (e.g., education first for intern/new-grad roles when relevant, experience before projects when employment directly proves the core work, skills placed where they add scanning value). Set summary.include=false unless a tight, concrete 1-2 sentence summary genuinely clarifies fit for this role; omit filler summaries.
4. Skills & technologies: list ONLY role-relevant skills supported by CLAIMED SKILLS or verified evidence. Trim unrelated tools instead of stuffing every skill from the master record. For each entry's "technologies", list the role-relevant verified tools for that entry.
5. Page utilization & information density: <document_constraints> gives the clean-slate line budget. Target roughly 85-97% of the page with high-value technical substance when verified evidence supports it; stop when relevant verified evidence runs out (never pad, never repeat points, never repeat graduation dates already shown in Education).
6. Writing quality: lead with what the candidate personally built/owned, technical method/tools/constraints/design choices, and concrete measured or functional outcomes. Use a second line when it carries real engineering depth or outcomes; never compress a strong achievement into a vague one-liner, never use first person, filler, empty adjectives, or keyword stuffing. Preserve exact numbers and prototype/simulation vs production status.`;

/**
 * M17 revised direct-generation instructions (prepared for validation; NOT the default). Differences from v1, from the
 * prompt audit (docs/m17/DIRECT_GENERATION_PROMPT_AUDIT.md): judges direct relevance, transferable significance and
 * accomplishment strength separately instead of ranking by must-have match first; makes room for differentiating work that
 * strengthens the case; keeps mechanisms with the accomplishment they served; keeps supported metrics and mechanisms;
 * states that its selection and length guidance supersedes the skill's counts and one-line preference. Role- and
 * employer-neutral: no company, project or preferred accomplishment is named.
 */
/** v2.1 (2026-12-08): owner Affirm review: industry vs engineering expectations, alternatives, familiarity vs practice, engineering-practice evidence, purpose, proportional space. v2 was never run. */
export const FRESH_PROMPT_VERSION_V2 = "resume-fresh-v2.1";
export const FRESH_GENERATE_SYSTEM_V2 = `You are an experienced engineering hiring manager and technical résumé writer. You build ONE complete résumé for ONE role from the candidate's verified evidence. The goal is the strongest authentic hiring case: evidence that the candidate can do this job, and evidence of how capable an engineer they are.
${TRUTH_RULES}

How to decide what goes on the page:
1. Understand the employer's real engineering expectations from the whole posting: what the team builds, the problems it owns, the seniority, and the constraints that matter for that work (for example scale, latency, reliability, correctness, safety, data volume, hardware limits). Required qualifications are requirements; preferred items are not. Responsibilities describe the work the hire must be able to do, not a keyword list. Separate the employer's industry and mission from the technical expectations of the role: unless the posting asks for domain experience, select for the engineering the role requires, and let domain similarity decide only between otherwise comparable evidence. Alternatives ("X or Y", "such as", "one of") are satisfied by any one of them; never treat every alternative as required.
2. Read every entry and accomplishment before choosing. Judge each accomplishment on three separate questions:
   - Direct relevance: does it show the kind of work this role does?
   - Transferable significance: does it show an engineering capability this role needs, demonstrated in another domain (for example performance or resource optimization, large data, reliability, system or multi-component design, integration, debugging, testing, maintainability, code review, monitoring, collaboration, ownership of a production system)?
   - Strength: technical difficulty, the candidate's ownership, real constraints or users, and a supported outcome.
   A strong accomplishment with real transferable significance can outrank a directly relevant but routine one. Transferable evidence never satisfies a required qualification it does not directly show. Complexity alone is not a reason to include something, and it does not earn extra space: every accomplishment earns space only for what it adds to the case for this role, judged against the whole page.
3. Build one cohesive case, not a list of individually tailored bullets. Lead with the strongest direct evidence of suitability. Include the candidate's most distinctive accomplishments when they strengthen that case, written so their relevance to the role is clear. Avoid two entries or bullets that prove the same thing: bullets that are each relevant but collectively repeat one capability waste space another capability needs.
4. Allocate space by relevance, responsibility and strength. Substantial professional experience is the strongest proof of working as an engineer: give it prominence and the bullets its verified work supports, even when its domain differs from the employer's. No single entry should crowd out other proof the role needs. A project earns space only for what it proves that the experience does not (a required language, stack or capability not shown elsewhere). Prefer fewer, stronger entries to many thin ones. Do not apply per-section bullet quotas.
5. Consolidate where it helps: when several accomplishments of one entry are parts of one result (the system, the technique that made it work, the outcome), write one bullet that states the result with its key mechanism and cites every source it uses. Never present a mechanism without the accomplishment it served.
6. Keep what makes a bullet credible: what was built and why (its purpose or the problem it solved), the concrete mechanism or design choice, the scale or constraint, and every supported metric that matters, copied exactly. A bullet that names a task without its purpose or engineering significance is too thin. A bullet is one or two printed lines: use the second line when it carries mechanism, scale or outcome, never more than two; remove generic words before removing facts.
7. Use the page: aim for about 90-97% of the page with this substance, using the space budget in <document_constraints>. When relevant verified evidence runs out, stop; never pad or repeat.
8. Section order and summary: put the strongest proof for this role first (education first only when it is the strongest proof, for example for early-career roles with little experience). Set summary.include=false unless a concrete 1-2 sentence summary clarifies fit; never write a generic summary.
9. Skills and technologies: role-relevant skills supported by CLAIMED SKILLS or verified evidence, grouped; each entry's "technologies" lists the verified tools that matter for this role. Name what the candidate can defend; do not repeat keywords for their own sake or list everything in the record. Distinguish familiarity from practical experience: a technology that appears only as a claimed skill, a course or a certification may be listed as a skill but is never written as hands-on work, and a required technology shown only that way is reported as a partial gap.
10. Wording: lead with what the candidate built, owned or changed; use the posting's terminology only where the cited evidence supports it; no first person, filler, empty adjectives or keyword stuffing. Preserve status exactly (prototype, simulation, course project, in progress, team work). An entry marked TEAM WORK (personal scope unconfirmed) is written as team work in every bullet ("with a team of…", "as part of a team…", "contributed to…"); never as the candidate's own ownership, leadership or result.
Selection, allocation, ordering and length follow the rules above; the skill below is for wording and style only.`;

/** Sections of the resume-writer skill that V2 keeps: wording and style only (no selection rules, counts or one-line preference). */
const V2_SKILL_SECTIONS = ["Non-negotiables", "Writing bullets", "Summary", "Skills", "Before you answer"];
/** The skill as V2 sends it: the wording sections, without the one-line length preference that conflicts with rule 6. */
export function v2SkillBody(body: string): string {
  const parts = body.split(/^(?=## )/m);
  return parts.filter((p) => V2_SKILL_SECTIONS.some((h) => p.startsWith(`## ${h}`)))
    .map((p) => p.split(/\r?\n/).filter((l) => !/^- One line is ideal/.test(l) && !/^\s+anything longer\.?$/.test(l)).join("\n"))
    .join("").trim();
}
/** V2 system prompt: rules, then the wording-only skill. */
export function freshSystemV2(skill: string): string {
  const body = skill ? v2SkillBody(skill) : "";
  return body ? `${FRESH_GENERATE_SYSTEM_V2}\n\n<skill name="resume-writer" use="wording and style">\n${body}\n</skill>\nUse the skill above for wording and style. Where it conflicts with the rules above, the rules win.` : FRESH_GENERATE_SYSTEM_V2;
}

/**
 * Direct generation switches (M17 cross-role validation, owner decision 2026-12-09): the whole eligible record, no
 * code-ranked plan, no relevance labels; `v1` = original instructions, `v2` = resume-fresh-v2.1. Same as the benchmark arms.
 */
export const directSwitches = (prompt: "v1" | "v2", opts: { atsGuidance?: boolean } = {}) => ({
  allEvidence: true,
  plan: false,
  relevanceLabels: false,
  prompt,
  ...(opts.atsGuidance ? { atsGuidance: true } : {}),
}) as const;

/** Soft structure preferences (STRUCTURE_PROMPT_VERSION): presentation preferences only; quality and truth come first. */
export const STRUCTURE_PREFERENCES = "Structure preferences (soft; quality first): each experience entry carries 2–4 bullets, the most relevant roles usually 3–4. Use ONE format for the whole Projects section: every project as one strong inline accomplishment, or every project with 2–4 bullets; never mix the two. Choose by what this job rewards: 2–4 bullets each when one to three projects are strong evidence and deserve depth (design, trade-offs, results); one bullet each when showing a wider range of technologies or problem types covers more of the posting. A bullet may run longer than two lines when its mechanism, scope or measured result needs the words: one specific accomplishment beats two vague ones. Never pad, split one achievement into two bullets, or drop a technical mechanism or measured outcome to meet these numbers. Put strong accomplishments that do not fit into \"reserves\" (with their sources) instead of leaving them out.";

export function freshGeneratePrompt(input: {
  evidenceText: string;
  job: JobContext;
  interp: JobInterpretation;
  educationSummary: string;
  pageTarget: number;
  instruction?: string;
  preferences?: string[];
  space: { lines: number; entryHeaderLines: number; charsPerLine: number };
  plan: string[];
  /** false (v2): omit the deterministic <job_requirements> digest; the model reads the full posting itself. */
  requirementsDigest?: boolean;
  /** M18C.2: optional pre-generation ATS guidance block (guidance only, never a hard filter). */
  atsGuidanceBlock?: string | null;
  /** STRUCTURE_PROMPT_VERSION: soft structure preferences that match deterministic composition (flagged). */
  structurePreferences?: boolean;
}): string {
  const allocation = input.structurePreferences
    ? "Allocate bullets by evidence strength, within the structure preferences below."
    : "Prefer adaptive allocation (~4–5 bullets for a flagship experience, 3–4 for highly relevant, 2–3 for supporting, 1 inline accomplishment for a compact project, 2–3 for a featured project) based on evidence strength rather than fixed quotas.";
  const noSummary = summaryRequested(input.instruction) ? "" : "\nNo summary section (owner format): set summary.include=false, text null and sources []. This overrides any other summary guidance.";
  const internGuidance = input.interp.seniority === "intern" || input.interp.seniority === "coop"
    ? `\nInternship/co-op default: ${allocation} Sponsored engineering capstones and student engineering design teams are eligible under Engineering Experience when clearly attributed (never misrepresented as conventional employment).`
    : "";
  const structure = input.structurePreferences ? `\n${STRUCTURE_PREFERENCES}` : "";
  return `<evidence>
${input.evidenceText}
</evidence>
${input.atsGuidanceBlock ? `\n${input.atsGuidanceBlock}\n` : ""}${input.requirementsDigest === false ? "" : `
<job_requirements>
${requirementsBlock(input.interp)}
Domain expectations a senior engineer looks for: ${DOMAIN_CRITERIA[input.interp.roleFamily].join("; ")}.
</job_requirements>
`}
${jobBlock(input.job)}

<document_constraints>
Page target: ${input.pageTarget} page${input.pageTarget === 1 ? "" : "s"} (US Letter, measured after rendering).
Clean-slate space budget (calibrated for this template, excluding header and education): about ${input.space.lines} bullet lines total (about ${input.space.charsPerLine} characters per line); each experience/project entry header costs about ${input.space.entryHeaderLines} lines.
Education (assembled deterministically from verified records — do not include E# education records in "entries" and do not repeat graduation dates elsewhere): ${input.educationSummary || "(none)"}${noSummary}${SKILL_ROWS_RULE}${internGuidance}${structure}
</document_constraints>${input.plan.length ? `\n\n<evidence_plan source="code: clean-slate marginal value ranking, validated requirement support, estimated line cost">\n${input.plan.join("\n")}\n</evidence_plan>` : ""}${input.preferences?.length ? `\n\n<style_preferences>\n${input.preferences.join("\n")}\nStyle preferences guide phrasing only and never authorize unverified claims.\n</style_preferences>` : ""}${input.instruction?.trim() ? `\n\n<owner_request>\n${input.instruction.trim().slice(0, 1500)}\n</owner_request>\nApply the owner's request within the truth rules; if any part is unsupported by <evidence>, omit it and add a gap.` : ""}

Task: construct the complete, independent résumé JSON for this role from scratch:
- "strategy": roleFocus, lead aliases, excluded entries with reasons, spacePlan, risks.
- "summary": explicit { include, text, sources, reason }. If include=false, text must be null and sources must be [].
- "sectionOrder": complete ordered list of sections for this role.
- "entries": every included employment/project alias (E…) in exact display order within its section, with job-relevant verified "technologies", ordered evidence-grounded "bullets" (each citing only its own A…/E… aliases), and a concise "reason".
- "skills": the groups Languages, Frameworks, Developer Tools and Libraries, drawn strictly from CLAIMED SKILLS or verified entry technologies, most job-relevant first (no irrelevant bloat; [] to omit).
- "awards": exact verified strings from AWARDS that add value for this role ([] to omit).
- "gaps": mandatory or preferred requirements unsupported by <evidence>.
- "reserves" (optional, up to 6): strong omitted accomplishments (with entry alias, text, sources, priority 1..10, optional compactText) that deterministic page fitting may add without another model call if space remains.
Respond only with JSON matching the schema.`;
}

function freshDraftJson(out: FreshResumeOutput): string {
  return JSON.stringify({
    summary: out.summary,
    sectionOrder: out.sectionOrder,
    skills: out.skills,
    awards: out.awards,
    entries: out.entries.map((e) => ({ entry: e.entry, technologies: e.technologies, bullets: e.bullets })),
  });
}

function freshRepairPrompt(input: { evidenceText: string; interp: JobInterpretation; draft: string; errors: string[] }): string {
  return `<evidence>\n${input.evidenceText}\n</evidence>\n\n<job_requirements>\n${requirementsBlock(input.interp)}\n</job_requirements>\n\n<invalid_draft>\n${input.draft}\n</invalid_draft>\n\n<validation_errors>\n${input.errors.map((e) => `- ${e}`).join("\n")}\n</validation_errors>\n\nFix every validation error while obeying all truth rules and schema constraints. Cite only valid A#/E# aliases from the same experience. Return the complete corrected résumé JSON.`;
}

function freshCondensePrompt(input: { evidenceText: string; interp: JobInterpretation; draft: string; overBy: string; pageTarget: number; layout: string[] }): string {
  return `<evidence>\n${input.evidenceText}\n</evidence>\n\n<job_requirements>\n${requirementsBlock(input.interp)}\n</job_requirements>\n\n<draft_resume>\n${input.draft}\n</draft_resume>\n\n<layout>\n${input.layout.join("\n")}\n</layout>\n\nThe draft renders ${input.overBy} over the ${input.pageTarget}-page target. Trim redundant wording, irrelevant skills, or lowest-value bullets first while preserving the strongest technical evidence and measured metrics. Return the complete revised résumé JSON (same schema) and record what you cut in strategy.spacePlan.`;
}

function freshExpandPrompt(input: { evidenceText: string; interp: JobInterpretation; draft: string; freeLines: number; fillPct: number; basis: string; pageTarget: number; unused: string[]; layout: string[] }): string {
  return `<evidence>\n${input.evidenceText}\n</evidence>\n\n<job_requirements>\n${requirementsBlock(input.interp)}\n</job_requirements>\n\n<draft_resume>\n${input.draft}\n</draft_resume>\n\n<unused_evidence>\n${input.unused.length ? input.unused.join("\n") : "(all accomplishments of currently shown entries are used; consider additional relevant projects in <evidence>)"}\n</unused_evidence>\n\n<layout>\n${input.layout.join("\n")}\n</layout>\n\nThe draft fills about ${input.fillPct}% of its ${input.pageTarget}-page target (${input.basis}) with about ${input.freeLines} free line(s). Use available space for high-value omitted verified accomplishments or deeper technical substance from <unused_evidence> (prioritizing substantial professional experience and uncovered job requirements). Keep existing strong bullets, stay within ${input.pageTarget} page(s), and never pad. Return the complete revised résumé JSON (same schema).`;
}

// ---------------------------------------------------------------------------
// Deterministic protected-field assembly & strict validation (M14B B4, B9)
// ---------------------------------------------------------------------------

export type AssembleResult =
  | { ok: true; content: ResumeContent; dropped: string[]; warnings: string[] }
  | { ok: false; errors: string[]; dropped: string[] };

const norm = (s: string) => s.trim().replace(/\s+/g, " ").toLowerCase();

function resolveSources(raw: readonly string[], aliases: Aliases, experienceId: string | null, evidence: Evidence): { ids: string[]; errors: string[] } {
  const ids: string[] = [];
  const errors: string[] = [];
  const own = experienceId ? evidence.experiences.find((x) => x.id === experienceId) : null;
  const eligibleOwnAcc = new Set(
    (own?.accomplishments ?? []).filter((a) => !a.archived && a.verification !== "unverified").map((a) => a.id),
  );
  const allEligibleAcc = new Set(
    evidence.experiences
      .filter((x) => x.source !== "project_builder")
      .flatMap((x) => x.accomplishments.filter((a) => !a.archived && a.verification !== "unverified").map((a) => a.id)),
  );
  const allEligibleExp = new Set(evidence.experiences.filter((x) => x.source !== "project_builder").map((x) => x.id));

  for (const alias of raw) {
    const key = alias.trim().toUpperCase();
    const id = aliases.toId.get(key);
    if (!id) { errors.push(`unknown alias "${alias}"`); continue; }
    if (key.startsWith("E")) {
      if (!allEligibleExp.has(id)) { errors.push(`ineligible experience alias "${alias}"`); continue; }
      if (experienceId && id !== experienceId) { errors.push(`cross-entry citation "${alias}"`); continue; }
      const ref = `exp:${id}`;
      if (!ids.includes(ref)) ids.push(ref);
    } else {
      if (experienceId ? !eligibleOwnAcc.has(id) : !allEligibleAcc.has(id)) {
        errors.push(`alias "${alias}" does not belong to this experience's eligible evidence`);
        continue;
      }
      if (!ids.includes(id)) ids.push(id);
    }
  }
  return { ids, errors };
}

/**
 * Deterministically assembles a complete `ResumeContent` from validated `FreshResumeOutput`
 * and master `Evidence`. Protected factual fields (header, titles, employers, dates, locations,
 * education) come strictly from master evidence; invalid/incomplete output fails explicitly
 * instead of silently falling back to `baseResume()` (M14B B4).
 */
export function assembleFreshResume(
  out: FreshResumeOutput,
  evidence: Evidence,
  aliases: Aliases,
  pageLimit: 1 | 2,
  allowSummary = false,
): AssembleResult {
  const errors: string[] = [];
  const dropped: string[] = [];
  const warnings: string[] = [];
  const expById = new Map(evidence.experiences.filter((x) => x.source !== "project_builder").map((x) => [x.id, x]));

  // 1. Summary: the owner's format has none, so the model's choice counts only when the owner asked for one
  let summary: ResumeContent["summary"] = { text: "", sourceIds: [], origin: "ai" };
  if (allowSummary && out.summary.include) {
    const text = (out.summary.text ?? "").trim();
    if (text.length < 15) {
      errors.push("summary.include is true but summary.text is missing or too short.");
    } else {
      const src = resolveSources(out.summary.sources, aliases, null, evidence);
      if (!src.ids.length) {
        errors.push(`summary cites no valid evidence (${src.errors.join("; ") || "empty sources"}).`);
      } else {
        if (src.errors.length) warnings.push(`Dropped invalid summary citation(s): ${src.errors.join(", ")}`);
        summary = { text: text.slice(0, 1200), sourceIds: src.ids.slice(0, 12), origin: "ai" };
      }
    }
  }

  // 2. Deterministic education entries (deduplicated)
  const educationEntries = buildEducationEntries(evidence);

  // 3. Experience & Project entries (deterministic protected fields, strict evidence checks)
  const seenExpIds = new Set<string>();
  const builtEntries: ResumeEntry[] = [];
  let totalProposedBullets = 0;
  let totalDroppedBullets = 0;
  const globalBulletTexts = new Set<string>();

  for (const item of out.entries) {
    const expId = aliases.toId.get(item.entry.trim().toUpperCase());
    const record = expId ? expById.get(expId) : undefined;
    if (!record) {
      errors.push(`Entry "${item.entry}" does not map to an eligible master record.`);
      continue;
    }
    if (["education", "certification", "training"].includes(record.kind)) {
      dropped.push(`Ignored education record "${item.entry}" in AI entries (assembled deterministically).`);
      continue;
    }
    if (seenExpIds.has(record.id)) {
      errors.push(`Duplicate entry "${item.entry}" (${record.title}).`);
      continue;
    }
    seenExpIds.add(record.id);

    const baseEntry = entryFromExperience(record, []);
    if (!baseEntry) continue;

    // Validate entry technologies against record's own technologies or terms appearing in its verified accomplishments/description
    const allowedTechCorpus = `${record.technologies.join(" ")} ${record.description} ${record.accomplishments.filter((a) => !a.archived && a.verification !== "unverified").map((a) => a.text).join(" ")}`.toLowerCase();
    const recordTechMap = new Map(record.technologies.map((t) => [t.trim().toLowerCase(), t.trim()]));
    const cleanTechs: string[] = [];
    for (const t of item.technologies) {
      const trimmed = t.trim();
      if (!trimmed) continue;
      const lower = trimmed.toLowerCase();
      const canonical = recordTechMap.get(lower) ?? (allowedTechCorpus.includes(lower) ? trimmed : null);
      if (canonical && !cleanTechs.some((x) => x.toLowerCase() === canonical.toLowerCase())) {
        cleanTechs.push(canonical);
      } else if (!canonical) {
        dropped.push(`Dropped unsupported entry technology "${trimmed}" from ${record.title}.`);
      }
    }

    const bullets: ResumeEntry["bullets"] = [];
    for (const b of item.bullets) {
      totalProposedBullets++;
      const text = b.text.trim();
      const key = norm(text);
      if (!text || text.length < 10) { totalDroppedBullets++; continue; }
      if (globalBulletTexts.has(key)) {
        dropped.push(`Dropped duplicate bullet in ${record.title}: "${text.slice(0, 70)}"`);
        totalDroppedBullets++;
        continue;
      }
      const src = resolveSources(b.sources, aliases, record.id, evidence);
      if (src.errors.length || !src.ids.length) {
        totalDroppedBullets++;
        dropped.push(`Dropped bullet in ${record.title} (${src.errors.join("; ") || "no valid sources"}): "${text.slice(0, 70)}"`);
        continue;
      }
      globalBulletTexts.add(key);
      bullets.push({
        id: `b-${randomUUID().slice(0, 8)}`,
        text: text.slice(0, 600),
        sourceIds: src.ids.slice(0, 8),
        origin: "ai",
      });
    }

    if (!bullets.length) {
      errors.push(`Entry "${record.title}" (${item.entry}) had zero valid grounded bullets after validation.`);
      continue;
    }

    builtEntries.push({
      ...baseEntry,
      technologies: cleanTechs.join(", ").slice(0, 240),
      bullets,
    });
  }

  if (!builtEntries.length) {
    errors.push("Generated résumé contains zero valid experience or project entries.");
  }
  if (totalProposedBullets > 0 && totalDroppedBullets / totalProposedBullets > 0.4) {
    errors.push(`Too many generated bullets failed evidence validation (${totalDroppedBullets}/${totalProposedBullets} dropped).`);
  }

  // 4. Skills (strictly grounded in CLAIMED SKILLS or verified experience technologies; [] stays omitted!)
  const supportedSkillPool = new Map<string, string>();
  for (const s of evidence.skills) {
    if (CLAIMED_SKILL_STATES.includes(s.verification)) supportedSkillPool.set(norm(s.name), s.name.trim());
  }
  for (const x of evidence.experiences) {
    if (x.source === "project_builder") continue;
    for (const t of x.technologies) if (t.trim()) supportedSkillPool.set(norm(t), t.trim());
  }
  const seenSkills = new Set<string>();
  const skills: ResumeContent["skills"] = [];
  for (const g of out.skills) {
    const group = g.group.trim().slice(0, 60);
    if (!group) continue;
    const validItems: string[] = [];
    for (const rawItem of g.items) {
      const k = norm(rawItem);
      if (!k || seenSkills.has(k)) continue;
      const canonical = supportedSkillPool.get(k);
      if (canonical) {
        seenSkills.add(k);
        validItems.push(canonical.slice(0, 60));
      } else {
        dropped.push(`Dropped unsupported skill "${rawItem.trim()}".`);
      }
    }
    if (validItems.length) skills.push({ group, items: validItems.slice(0, 30) });
  }

  // 5. Awards (strictly verified awards from master evidence; [] stays omitted!)
  const verifiedAwards = evidence.awards.filter((a) => a.verification === "verified");
  const awards: string[] = [];
  for (const rawAward of out.awards) {
    const k = norm(rawAward);
    const match = verifiedAwards.find((a) => norm(a.text) === k || norm(a.text).includes(k) || k.includes(norm(a.text)));
    if (match && !awards.includes(match.text)) awards.push(match.text.slice(0, 200));
    else if (!match) dropped.push(`Dropped unverified/unknown award "${rawAward.slice(0, 80)}".`);
  }

  // 6. Job-specific section order (preserves AI ordering, omits empty sections, never falls back to base order)
  const hasSection: Record<typeof resumeSections[number], boolean> = {
    summary: Boolean(summary.text),
    education: educationEntries.length > 0,
    experience: builtEntries.some((e) => e.section === "experience"),
    projects: builtEntries.some((e) => e.section === "projects"),
    skills: skills.length > 0,
    awards: awards.length > 0,
  };
  const sectionOrder: ResumeContent["sectionOrder"] = [];
  for (const sec of out.sectionOrder) {
    if (hasSection[sec] && !sectionOrder.includes(sec)) sectionOrder.push(sec);
  }
  // Append any populated non-empty section the model populated in content but forgot in sectionOrder
  for (const sec of resumeSections) {
    if (hasSection[sec] && !sectionOrder.includes(sec)) sectionOrder.push(sec);
  }

  if (errors.length) return { ok: false, errors, dropped };

  const candidate: ResumeContent = applyResumePresentationRules({
    kind: "resume",
    header: evidence.header,
    summary,
    skills,
    entries: [...educationEntries, ...builtEntries],
    awards,
    sectionOrder,
    pageLimit,
  }, evidence);
  const parsed = resumeContentSchema.safeParse(candidate);
  if (!parsed.success) {
    return {
      ok: false,
      errors: parsed.error.issues.map((i) => `${i.path.join(".") || "root"}: ${i.message}`),
      dropped,
    };
  }
  return { ok: true, content: parsed.data, dropped, warnings };
}

// ---------------------------------------------------------------------------
// Complete independent generation pipeline (M14B B1, B4–B10)
// ---------------------------------------------------------------------------

export interface GenerationInputsMeta {
  jobHash: string;
  evidenceHash: string;
  formatKey: string;
  pageLimit: 1 | 2;
  mode: QualityMode;
  model: ModelChoice;
  promptVersion: string;
  atsContextKey: string | null;
  instructionHash: string | null;
  generatedAt: string;
}

export interface FreshGenerationResult {
  ok: true;
  content: ResumeContent;
  strategy: FreshResumeOutput["strategy"];
  gaps: FreshResumeOutput["gaps"];
  dropped: string[];
  warnings: string[];
  blockingIssues: GuardIssue[];
  extractionChecks: AtsCheck[];
  pages: {
    initial: number;
    final: number;
    target: number;
    basis: "measured" | "estimated";
    condensed: boolean;
    unresolved: string | null;
    fill: number;
    fillBasis: "measured" | "estimated";
    fillStatus: FillStatus;
  };
  correction: CorrectionReport;
  layout: LayoutSummary;
  retention: RetentionSummary;
  inputs: GenerationInputsMeta;
  usage: IntelUsage;
  model: ModelChoice;
  promptVersion: string;
  interpretation: Pick<JobInterpretation, "roleFamily" | "seniority" | "hash">;
  evidence: { included: number; omitted: number };
  repairs: number;
  /** Bullet structure policy outcome (experience 2–4, one Projects mode); 0 model calls. */
  structure?: StructureReport | CompositionV2Report;
  /** Composition version applied after the writer call. */
  compositionVersion?: string;
  /** Fact-guarded reserve bullets from the writer call, plus bullets composition removed (kept for later use, never lost). */
  reserves?: { entryId: string; text: string; sources: string[]; priority: number; compactText?: string; origin: "reserve" | "removed" }[];
}

const jobText = (job: JobContext) => [job.title, job.description, ...job.responsibilities, ...job.qualifications].join("\n");
const citedIds = (c: ResumeContent) => new Set(c.entries.flatMap((e) => e.bullets.flatMap((b) => b.sourceIds)));

function dropLastFreshAddition(cand: FreshResumeOutput, keepCited: Set<string>, aliases: Aliases): FreshResumeOutput | null {
  const isAdded = (sources: string[]) => sources.length > 0 && sources.every((a) => { const id = aliases.toId.get(a.trim().toUpperCase()); return !!id && !keepCited.has(id); });
  for (let ei = cand.entries.length - 1; ei >= 0; ei--) {
    const e = cand.entries[ei];
    for (let bi = e.bullets.length - 1; bi >= 0; bi--) {
      if (!isAdded(e.bullets[bi].sources)) continue;
      const bullets = e.bullets.filter((_, j) => j !== bi);
      const entries = bullets.length ? cand.entries.map((x, k) => (k === ei ? { ...x, bullets } : x)) : cand.entries.filter((_, k) => k !== ei);
      if (!entries.length) return null;
      return { ...cand, entries };
    }
  }
  return null;
}

export async function runFreshGeneration(input: {
  evidence: Evidence;
  job: JobContext;
  mode: QualityMode;
  choice: ModelChoice;
  makeProvider: MakeProvider;
  template: Layout;
  pageLimit?: 1 | 2;
  instruction?: string;
  signal?: AbortSignal;
  pseudonyms?: readonly (readonly [string, string])[];
  renderer?: (() => Promise<PdfRenderer>) | null;
  record?: (u: Usage) => Promise<void>;
  fill?: PageFillConfig;
  atsContext?: AtsContext | null;
  /**
   * Benchmark only (M17 direct-generation experiment; defaults = production behaviour):
   * allEvidence: send every eligible entry and accomplishment instead of the job-ranked pack (7 projects / 55 accomplishments);
   * plan: false omits the code-ranked <evidence_plan> advice so the model alone selects, prioritizes and allocates;
   * relevanceLabels: false omits the code-computed relevance score on each entry line.
   */
  direct?: { allEvidence?: boolean; plan?: boolean; relevanceLabels?: boolean; /** "v2" = FRESH_GENERATE_SYSTEM_V2 without the deterministic requirements digest. */ prompt?: "v1" | "v2"; /** M18C.2: inject pre-generation ATS guidance (0 extra model calls). */ atsGuidance?: boolean };
  /** Composition after the writer call (default: PROREZ_INTEL_COMPOSITION, else structure-v1). */
  composition?: CompositionVersion;
  /** Writer structure preferences (default: PROREZ_INTEL_STRUCTURE_PROMPT === STRUCTURE_PROMPT_VERSION). */
  structurePrompt?: boolean;
}): Promise<FreshGenerationResult | { ok: false; error: string; cancelled?: boolean; usage?: IntelUsage; errors?: string[] }> {
  const t0 = Date.now();
  const fillCfg = input.fill ?? pageFillFromEnv();
  const composition: CompositionVersion = input.composition ?? compositionFromEnv();
  const structurePrompt = input.structurePrompt ?? structurePromptFromEnv();
  const target: 1 | 2 = input.pageLimit === 2 ? 2 : 1;
  const allowSummary = summaryRequested(input.instruction);
  const fullJobText = jobText(input.job);
  const interp = interpretJob(input.job);
  const pack = independentEvidencePack(input.evidence, interp, fullJobText, { atsContext: input.atsContext ?? null, pageLimit: target, ...(input.direct?.allEvidence ? { maxProjects: 1_000, maxAccomplishments: 10_000 } : {}), ...(input.direct?.relevanceLabels === false ? { relevanceLabels: false } : {}) });
  if (!pack.selected.experiences.some((x) => !["education", "certification", "training"].includes(x.kind))) {
    return { ok: false, error: "Add at least one experience or project with verified accomplishments to your master résumé before generating." };
  }

  const skill = await loadSkill("resume-writer");
  const prefs = input.evidence.letterPreferences.resumePreferences;
  const preferences = prefs ? [prefs.terminology ? `Preferred terminology: ${prefs.terminology.slice(0, 200)}` : "", prefs.detailLevel ? `Detail level: ${prefs.detailLevel}` : "", prefs.bulletLength ? `Bullet length: ${prefs.bulletLength}` : ""].filter(Boolean) : [];
  const provider = input.makeProvider(input.choice);
  const usages: Usage[] = [];
  const call = async <T,>(system: string, prompt: string, schema: z.ZodType<T>): Promise<GenerateResult<T>> => {
    const r = await provider.generate({ system, prompt, schema, signal: input.signal, pseudonyms: input.choice.provider === "auto" ? input.pseudonyms : undefined });
    usages.push(r.usage);
    await input.record?.(r.usage).catch(() => undefined);
    return r;
  };

  const measure = async (content: ResumeContent) => {
    const m = await measurePages(content, input.template, input.renderer ?? null, input.job.company);
    const lay = layoutMetrics(content, input.template, m.basis === "measured" ? m.pages : null, m.layout, fillCfg);
    const guardIssues = guardResume(content, input.evidence);
    const atsReport = input.atsContext
      ? contextualAts({ content, documentHash: contentHash(content), job: input.job, evidence: input.evidence, file: m.rendered?.measurement ?? null }, input.atsContext)
      : atsCompatibility({ content, documentHash: contentHash(content), job: input.job, evidence: input.evidence, file: m.rendered?.measurement ?? null });
    const stats: DraftStats = {
      pages: m.pages, fill: lay.targetFill, fillBasis: lay.fillBasis, fillStatus: lay.fillStatus, freeLines: lay.freeLines, bullets: lay.bullets,
      blocking: blocking(guardIssues).length,
      ats: atsReport.score,
    };
    const inspection = inspectLayout(content, input.template, { dom: m.rendered?.dom ?? null, pdf: m.layout, pages: m.basis === "measured" ? m.pages : null }, fillCfg.min);
    return { content, m, stats, inspection, guardIssues, extractionChecks: m.rendered?.measurement.checks ?? resumeContentChecks(content) };
  };

  const cpl = templateCapacity(input.template, 1).charsPerLine;
  const locator = (draft: FreshResumeOutput) => {
    const key = (t: string) => t.toLowerCase().replace(/[^a-z0-9]+/g, "").slice(0, 80);
    const map = new Map<string, string>();
    for (const e of draft.entries) e.bullets.forEach((b, j) => map.set(key(b.text), `${e.entry} bullet ${j + 1}`));
    return (text: string) => map.get(key(text)) ?? null;
  };

  const scaffold = freshScaffold(input.evidence, target);
  const space = bulletLineCapacity(scaffold, input.template, target, (fillCfg.min + fillCfg.max) / 2);
  const inventory = evidenceInventory({ evidence: input.evidence, ranked: pack.ranked, aliases: pack.aliases, context: input.atsContext ?? null, layout: input.template, job: interp, jobText: fullJobText });
  const plan = planFreshResume(inventory, input.evidence, input.template, target, (fillCfg.min + fillCfg.max) / 2);
  const eduSummary = buildEducationEntries(input.evidence).map((e) => `${e.title}${e.organization ? `, ${e.organization}` : ""}${e.dates ? ` (${e.dates})` : ""}`).join("; ");
  const v2 = input.direct?.prompt === "v2";
  const system = v2 ? freshSystemV2(skill) : withSkill(FRESH_GENERATE_SYSTEM, "resume-writer", skill);
  const atsGuidanceBlock = input.direct?.atsGuidance
    ? formatAtsGuidanceBlock(buildPreGenAtsContract({ job: input.job, evidence: input.evidence, cachedContext: input.atsContext ?? null }))
    : null;

  // Call 1: Independent complete-document generation
  const r = await call(
    system,
    freshGeneratePrompt({ evidenceText: pack.text, job: input.job, interp, educationSummary: eduSummary, pageTarget: target, instruction: input.instruction, preferences, space, plan: input.direct?.plan === false ? [] : planLines(plan, 22), ...(v2 ? { requirementsDigest: false } : {}), atsGuidanceBlock, structurePreferences: structurePrompt }),
    freshResumeOutputSchema,
  );
  if (!r.ok) {
    return { ok: false, error: `${input.choice.label} could not generate the résumé: ${r.error}`, cancelled: r.cancelled, usage: toIntelUsage(usages, input.choice, input.mode, t0) };
  }

  let out: FreshResumeOutput = r.value;
  let assembled = assembleFreshResume(out, input.evidence, pack.aliases, target, allowSummary);
  let repairs = 0;

  // Bounded repair (at most 1 repair call if initial structured assembly failed validation; NEVER falls back to baseResume)
  if (!assembled.ok) {
    repairs = 1;
    const repaired = await call(
      system,
      freshRepairPrompt({ evidenceText: pack.text, interp, draft: freshDraftJson(out), errors: assembled.errors }),
      freshResumeOutputSchema,
    );
    if (!repaired.ok) {
      return { ok: false, error: `Generated résumé failed validation (${assembled.errors.slice(0, 2).join(" ")}) and repair failed: ${repaired.error}`, cancelled: repaired.cancelled, usage: toIntelUsage(usages, input.choice, input.mode, t0), errors: assembled.errors };
    }
    out = repaired.value;
    assembled = assembleFreshResume(out, input.evidence, pack.aliases, target, allowSummary);
    if (!assembled.ok) {
      return { ok: false, error: `Generated résumé could not be validated after bounded repair: ${assembled.errors.slice(0, 3).join(" ")}`, usage: toIntelUsage(usages, input.choice, input.mode, t0), errors: assembled.errors };
    }
  }

  // Validate deterministic structural checks (missing email/phone/placeholders)
  const structureFailures = resumeContentChecks(assembled.content).filter((c) => c.status === "fail");
  if (structureFailures.length) {
    return {
      ok: false,
      error: `Generated résumé failed structural checks: ${structureFailures.map((c) => `${c.label} (${c.detail})`).join("; ")}`,
      usage: toIntelUsage(usages, input.choice, input.mode, t0),
    };
  }

  const first = await measure(assembled.content);
  let final = first;
  let finalAssembled = assembled;
  let condensed = false;
  let unresolved: string | null = null;
  const correction: CorrectionReport = { kind: null, status: "not_needed", reasons: [], before: first.stats, after: null };
  const budget = Math.max(0, fillCfg.maxCorrectivePasses - repairs);

  // M18D.4 reserves + bullet structure policy: zero-call deterministic fitting by content selection
  // (experience 2–4 bullets, one Projects mode, experience first; see bullet-structure.ts).
  const cleanReserves: ReserveBullet[] = [];
  if (out.reserves?.length) {
    const baseBlocking = new Set(blocking(first.guardIssues).map((i) => i.id));
    for (const rv of out.reserves) {
      const expId = pack.aliases.toId.get(rv.entry.trim().toUpperCase());
      if (!expId) continue;
      const src = resolveSources(rv.sources, pack.aliases, expId, input.evidence);
      if (!src.ids.length) continue;
      // Fact-guard each reserve bullet individually before allowing it into deterministic fitting.
      const trial = structuredClone(first.content);
      const targetEntry = trial.entries.find((e) => e.experienceId === expId);
      if (!targetEntry) continue;
      targetEntry.bullets.push({ id: `rv-check-${cleanReserves.length}`, text: rv.text.trim(), sourceIds: src.ids, origin: "ai" });
      const newBlocks = blocking(guardResume(trial, input.evidence)).filter((i) => !baseBlocking.has(i.id));
      if (newBlocks.length) continue;
      cleanReserves.push({
        entryId: expId,
        text: rv.text.trim(),
        sources: src.ids,
        priority: rv.priority,
        ...(rv.compactText ? { compactText: rv.compactText.trim() } : {}),
      });
    }
  }
  const rankOf = new Map([...inventory].sort((a, b) => b.score - a.score).map((it, i) => [it.id, i]));
  const candidatesFor = (doc: ResumeContent): StructureCandidate[] => [
    ...cleanReserves.map((r) => ({ entryId: r.entryId, text: r.text, sources: r.sources, priority: r.priority, origin: "ai" as const, ...(r.compactText ? { compactText: r.compactText } : {}) })),
    ...guardedCandidates(doc, masterCandidates(doc, input.evidence, (id) => rankOf.get(id) ?? 999), input.evidence),
  ];
  const measured = async (d: ResumeContent) => { const meas = await measure(d); return { pages: meas.stats.pages, fill: meas.stats.fill }; };
  // Choose cuts by the job coverage they keep (deterministic; same rubric as the ATS report).
  const coverage = input.atsContext ? { score: (d: ResumeContent) => atsReportV3({ content: d, documentHash: contentHash(d), job: input.job, evidence: input.evidence, file: null }, input.atsContext!).qualification.score ?? 0 } : {};
  // composition v2.1: without a cached ATS interpretation, cuts and profiles still see job coverage, through the
  // deterministic v1 ATS score (found 2026-12-13: live runs without a context composed coverage-blind). v1 is unchanged.
  const deterministicCoverage = { score: (d: ResumeContent) => atsCompatibility({ content: d, documentHash: contentHash(d), job: input.job, evidence: input.evidence, file: null }).score ?? 0, profileFromScore: false };
  const caps = TEMPLATE_CAPABILITIES[toFormat(input.template).template];
  const valueCtx = valueContext(fullJobText, input.evidence.experiences.flatMap((x) => x.technologies), interp.concepts);
  const structureFit = async (doc: ResumeContent) => composition === "structure-v2"
    ? composeV2(doc, candidatesFor(doc), measured, { targetPages: target, minFill: fillCfg.min, maxFill: fillCfg.max, ...(input.atsContext ? coverage : deterministicCoverage), value: valueCtx, template: caps })
    : fitStructure(doc, candidatesFor(doc), measured, { targetPages: target, minFill: fillCfg.min, maxFill: fillCfg.max, ...coverage });
  let structure: StructureReport | CompositionV2Report;
  let llmCorrected = false;
  {
    const fitted = await structureFit(first.content);
    structure = fitted.report;
    if (fitted.changed) {
      final = await measure(fitted.resume);
      finalAssembled = { ...assembled, content: fitted.resume };
      correction.kind = first.stats.pages > target ? "condense" : "expand";
      correction.status = "accepted";
      correction.after = final.stats;
      correction.reasons.push(...fitted.report.actions);
      if (first.stats.pages > target && final.stats.pages <= target) condensed = true;
    }
  }

  // Bounded layout corrective pass (measured results take precedence over estimates)
  const needsExpand = final.stats.pages <= target && (final.stats.fillStatus === "underfilled" || (final.stats.fillBasis === "measured" && (final.inspection.freeLines ?? 0) >= 4 && final.stats.fill < fillCfg.max - 0.04));
  if (final.stats.pages > target) {
    correction.kind = "condense";
    if (budget < 1) {
      correction.status = "skipped";
      correction.reasons.push(repairs > 0 ? "corrective budget used by validation repair" : "corrective passes are disabled (PROREZ_INTEL_CORRECTIVE_PASSES=0)");
    } else {
      const c = await call(
        withSkill(CONDENSE_SYSTEM, "resume-writer", skill),
        freshCondensePrompt({ evidenceText: pack.text, interp, draft: freshDraftJson(out), overBy: `${first.stats.pages} pages (${first.m.basis})`, pageTarget: target, layout: layoutHints(first.inspection, "condense", locator(out), cpl) }),
        freshResumeOutputSchema,
      );
      if (!c.ok) { correction.status = "failed"; correction.reasons.push(c.error.slice(0, 200)); }
      else {
        const a2 = assembleFreshResume(c.value, input.evidence, pack.aliases, target, allowSummary);
        if (!a2.ok) { correction.status = "rejected"; correction.reasons.push(...a2.errors.slice(0, 2)); }
        else {
          const cand = await measure(a2.content);
          correction.after = cand.stats;
          const why = judgeCorrection("condense", first.stats, cand.stats, 1, target);
          if (!why.length) {
            out = { ...c.value, strategy: { ...out.strategy, spacePlan: `${out.strategy.spacePlan} Condensed: ${c.value.strategy.spacePlan}`.slice(0, 500) } };
            finalAssembled = a2;
            llmCorrected = true;
            final = cand;
            condensed = true;
            correction.status = "accepted";
          } else {
            correction.status = "rejected";
            correction.reasons.push(...why);
          }
        }
      }
    }
    if (final.stats.pages > target) {
      unresolved = `Still ${final.stats.pages} pages against a ${target}-page target after ${condensed ? "one condensation pass" : "generation"}.`;
    }
  } else if (needsExpand) {
    correction.kind = "expand";
    const cited = citedIds(first.content);
    const unused: string[] = [];
    for (const x of pack.selected.experiences) {
      if (["education", "certification", "training"].includes(x.kind)) continue;
      for (const a of x.accomplishments) {
        if (a.archived || a.verification !== "verified" || cited.has(a.id)) continue;
        const alias = pack.aliases.toAlias.get(a.id), ea = pack.aliases.toAlias.get(x.id);
        if (alias && ea) unused.push(`${alias} (${ea} ${x.role || x.title}): ${a.text.slice(0, 260)}`);
      }
    }
    const scoreOf = new Map(inventory.map((i) => [i.alias, i.score]));
    unused.sort((x, y) => (scoreOf.get(y.split(" ")[0]) ?? 0) - (scoreOf.get(x.split(" ")[0]) ?? 0));
    if (budget < 1) {
      correction.status = "skipped";
      correction.reasons.push(repairs > 0 ? "corrective budget used by validation repair" : "corrective passes are disabled");
    } else if (!unused.length) {
      correction.status = "skipped";
      correction.reasons.push("no further verified evidence to add: remaining space stays white rather than padded");
    } else {
      const e = await call(
        withSkill(EXPAND_SYSTEM, "resume-writer", skill),
        freshExpandPrompt({
          evidenceText: pack.text, interp, draft: freshDraftJson(out),
          freeLines: first.stats.freeLines ?? first.inspection.freeLines ?? Math.max(1, Math.round((fillCfg.min - first.stats.fill) * 50)),
          fillPct: Math.round(first.stats.fill * 100),
          basis: first.stats.fillBasis === "measured" ? "measured on the rendered PDF" : "estimated",
          pageTarget: target, unused: unused.slice(0, 16),
          layout: layoutHints(first.inspection, "expand", locator(out), cpl),
        }),
        freshResumeOutputSchema,
      );
      if (!e.ok) { correction.status = "failed"; correction.reasons.push(e.error.slice(0, 200)); }
      else {
        let candOut = e.value;
        let a2 = assembleFreshResume(candOut, input.evidence, pack.aliases, target, allowSummary);
        if (!a2.ok) {
          correction.status = "rejected";
          correction.reasons.push(...a2.errors.slice(0, 2));
        } else {
          let cand = await measure(a2.content);
          for (let i = 0; i < 6 && cand.stats.pages > target; i++) {
            const trimmed = dropLastFreshAddition(candOut, cited, pack.aliases);
            if (!trimmed) break;
            const at = assembleFreshResume(trimmed, input.evidence, pack.aliases, target, allowSummary);
            if (!at.ok) break;
            candOut = trimmed;
            a2 = at;
            cand = await measure(at.content);
          }
          const afterCited = citedIds(cand.content);
          const retained = cited.size ? [...cited].filter((id) => afterCited.has(id)).length / cited.size : 1;
          correction.after = cand.stats;
          const why = judgeCorrection("expand", first.stats, cand.stats, retained, target);
          if (!why.length) {
            out = { ...candOut, strategy: { ...out.strategy, spacePlan: `${out.strategy.spacePlan} Expanded: ${candOut.strategy.spacePlan}`.slice(0, 500) } };
            finalAssembled = a2;
            llmCorrected = true;
            final = cand;
            correction.status = "accepted";
          } else {
            correction.status = "rejected";
            correction.reasons.push(...why);
          }
        }
      }
    }
  }

  // A corrective model pass writes a new draft: hold it to the same structure policy (0 calls).
  if (llmCorrected) {
    const fitted = await structureFit(final.content);
    structure = fitted.report;
    if (fitted.changed) {
      final = await measure(fitted.resume);
      finalAssembled = { ...finalAssembled, content: fitted.resume };
      correction.after = final.stats;
      correction.reasons.push(...fitted.report.actions);
    }
  }

  // Room left: composition only adds bullets to entries the writer chose, so bring the page into the owner's range here (0 calls).
  if (final.stats.pages <= target) {
    const filled = await fillPage(final.content, [
      ...((structure as Partial<CompositionV2Report>).removed ?? []).map((r) => ({ entryId: r.entryId, text: r.text, sources: r.sourceIds })),
      ...cleanReserves,
    ], {
      evidence: input.evidence, value: valueCtx, measure: measured, targetPages: target, minFill: fillCfg.min, maxFill: fillCfg.max,
      score: (input.atsContext ? coverage.score : undefined) ?? deterministicCoverage.score,
    });
    if (filled.actions.length) {
      final = await measure(filled.content);
      finalAssembled = { ...finalAssembled, content: filled.content };
      const projects = filled.content.entries.filter((e) => e.section === "projects").map((e) => e.bullets.length);
      structure = {
        ...structure, projectBullets: projects, projectMode: !projects.length ? "none" : projects.every((n) => n === 1) ? "inline" : "detailed",
        experienceBullets: filled.content.entries.filter((e) => e.section === "experience").map((e) => e.bullets.length),
        actions: [...structure.actions, ...filled.actions],
      };
    }
  }

  const ledger = retentionLedger({
    plan,
    first: first.content,
    final: final.content,
    renderedText: final.m.rendered?.measurement.text ?? null,
  });

  const promptVersion = `${v2 ? FRESH_PROMPT_VERSION_V2 : PROMPT_VERSIONS.freshGenerate}${structurePrompt ? `+${STRUCTURE_PROMPT_REVISION}` : ""}`;
  const inputsMeta: GenerationInputsMeta = {
    jobHash: input.job.hash,
    evidenceHash: input.evidence.hash,
    formatKey: formatKey(toFormat(input.template)),
    pageLimit: target,
    mode: input.mode,
    model: input.choice,
    promptVersion: promptVersion,
    atsContextKey: input.atsContext?.key ?? null,
    instructionHash: input.instruction?.trim() ? contentHash({ instruction: input.instruction.trim() }) : null,
    generatedAt: new Date().toISOString(),
  };

  let normalizedFinal = unifyProjectFormat(applyResumePresentationRules(final.content, input.evidence), { evidence: input.evidence });
  // Optional, after composition and with no model call: a coursework line only where it helps and the page still fits.
  let coursework: CourseworkDecision | undefined;
  if (process.env.PROREZ_RESUME_COURSEWORK === "on") {
    const added = await addCourseworkLine(normalizedFinal, { records: courseworkFrom(input.evidence.letterPreferences), jobText: fullJobText, targetPages: target, pages: async (d) => (await measure(d)).stats.pages });
    normalizedFinal = added.content;
    coursework = added.decision;
  }
  return {
    ok: true,
    content: normalizedFinal,
    ...(coursework ? { coursework } : {}),
    strategy: out.strategy,
    gaps: out.gaps.slice(0, 15),
    dropped: finalAssembled.dropped,
    warnings: finalAssembled.warnings,
    blockingIssues: blocking(final.guardIssues),
    extractionChecks: final.extractionChecks,
    pages: {
      initial: first.stats.pages,
      final: final.stats.pages,
      target,
      basis: final.m.basis,
      condensed,
      unresolved,
      fill: final.stats.fill,
      fillBasis: final.stats.fillBasis,
      fillStatus: final.stats.fillStatus,
    },
    correction,
    layout: layoutSummary(final.inspection),
    retention: { counts: ledger.counts, strongDropped: ledger.strongDropped, entries: ledger.entries.slice(0, 60), capacityLines: plan.capacityLines, contextual: !!input.atsContext },
    inputs: inputsMeta,
    usage: toIntelUsage(usages, input.choice, input.mode, t0),
    model: input.choice,
    promptVersion: promptVersion,
    interpretation: { roleFamily: interp.roleFamily, seniority: interp.seniority, hash: interp.hash },
    evidence: { included: pack.selected.experiences.length, omitted: pack.omitted.length },
    repairs,
    structure,
    compositionVersion: composition === "structure-v2" ? COMPOSITION_V2_VERSION : "structure-v1",
    reserves: [
      ...cleanReserves.map((r) => ({ entryId: r.entryId, text: r.text, sources: r.sources, priority: r.priority, ...(r.compactText ? { compactText: r.compactText } : {}), origin: "reserve" as const })),
      ...((structure as Partial<CompositionV2Report>).removed ?? []).map((r) => ({ entryId: r.entryId, text: r.text, sources: r.sourceIds, priority: 50, origin: "removed" as const })),
    ].slice(0, 24),
  };
}
